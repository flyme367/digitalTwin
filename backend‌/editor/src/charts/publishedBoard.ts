import { Builder, ByteBuffer } from "flatbuffers"
import {
  applyFluidBoardLayout,
  applyFluidGroupLayouts,
  hasFluidGroupLayouts,
  applyResponsiveBoardLayout,
  resolvePreviewDisplayMode,
} from "@/lib/boardResponsiveLayout"
import { normalizeSceneCharts } from "@/lib/chartDocuments"
import {
  filterNonChartRowsByLinkage,
  propagateSelectionTransfer,
  resolveLinkedImageLayer,
  resolveLinkedTableLayer,
} from "@/lib/linkageSelectionRuntime"
import { applyWidgetConfigRowFilter, evaluateOptionRoleOverrides } from "@/lib/optionRoleRuntime"
import type {
  DataConditionDef,
  DataSourceDef,
  ProjectParamItem,
  ProjectSettings,
} from "@/lib/api"
import {
  CatalogMessageKind,
  CloudSessionAction,
  CloudSessionReqMsg,
  ProjectCatalogEnvelope,
} from "@/lib/generated/project-catalog/project_catalog"
import {
  DataRefreshManager,
  applyColumnSchemasToTable,
  boardHasRowCarousel,
  boardHasTwinBindings,
  buildConditionContext,
  evaluateDataCondition,
  evaluateStateConditions,
  extractLinkageBroadcastInfo,
  findResolvedTableByIdOrName,
  normalizeRequestConcurrency,
  parsePayloadToTables,
  resolveLayerChartState,
  resolveSceneWithTwinDataBindings,
  resolveStateLayer,
  resolveStaticSourceTables,
  resolveTwinSelectionPassParams,
  type ActiveLinkageSelection,
  type DataSourceExecutionResult,
  type ResolvedTable,
  type Row,
  type TwinBindingTweenState,
} from "@/lib/dataEngine"
import {
  buildAutoSwitchConfigList,
  extractLayerRowsForStateEval,
  resolveBoardStateView,
  resolveLayerWithStateAndHydration,
  type BoardStateOverridesMap,
  type StateConfigEntry as UnifiedStateConfigEntry,
} from "@/lib/componentStates"
import {
  createMountedCesiumBridge,
  createShanhaibiBoardScriptRegistry,
} from "@/lib/cesiumCompatBridge"
import {
  LuaScriptWorkerHost,
  collectChangedBoundRowsLuaTelemetry,
  collectLua54ExtensionScriptsFromScenes,
  collectLuaNodeSnapshotsFromScenes,
  extractLuaTelemetryFromRows,
  type LuaScriptWorkerLike,
} from "@/lib/luaScriptHost"
import { JsExtensionHost, detectScriptLanguage } from "@/lib/jsExtensionRuntime"
import { LuaExtensionBridge, wrapLuaWorkerHostDispatch } from "@/lib/luaExtensionBridge"
import {
  buildBasicLayerPropPatch,
  buildClonedLayerEntry,
  buildLayerTextPatch,
  buildLuaSceneNodesSnapshot,
  createLayerEchartsProxy,
  applyChartOptionWriteWithAliases,
  readExtendedLayerOption,
  readExtensionFileContent,
  resolveDataSlotRowsForLayer,
  resolveExtensionDataForLayer,
  resolveExtensionFieldDataForLayer,
  writeNestedOptionPreservingArrays,
} from "@/lib/luaExtensionAdapterHelpers"
import { normalizeLinkageConditions } from "@/lib/shanhaibiScriptRuntime"
import type { LuaTelemetrySample } from "@/lib/luaScriptWire"
import {
  installShanhaibiIframeBridge,
  type InstalledShanhaibiIframeBridge,
} from "@/lib/shanhaibiIframeBridge"
import {
  collectBoardEnterRules,
  collectBoardLeaveRules,
  collectComponentEnterRules,
  collectComponentLeaveRules,
  evaluateBoardDataConditionRules,
  resolveMap2dInteractionTriggers,
  resolveMap2dLinkageBindingForDrill,
  resolveMap2dLinkageBindingForRegion,
} from "@/lib/boardLifecycleTriggers"
import { isBoardGroupPanel } from "@/lib/layerHierarchy"
import {
  createMap2dDrillTracker,
  extractWhaleMap2dEffectiveRows,
  hydrateWhaleMap2dLayerData,
  isSearchControlLayer,
  readWhaleMap2dConfig,
  resolveSearchToMapLinkage,
} from "@/lib/whaleMap2dRuntime"
import {
  apply2dElevatorCommandToBoard,
  hasPracticeBuildingElevatorTemplate,
  isPractice2dElevatorControlLayer,
} from "@/lib/twinPracticeTemplates"
import {
  createShanhaibiRemoteChannel,
  resolvePresenterLaserKeyDelta,
  type RemoteRoomTransport,
  type ShanhaibiRemoteChannelHandle,
} from "@/lib/shanhaibiRemoteControlBridge"
import { DEFAULT_BOARD_SETTINGS, isWhaleTwinLayer } from "@/lib/boardRuntimeDefaults"
import type {
  BoardDisplayMode,
  EditableLayer,
  EditorStateItem,
  InteractionRule,
} from "@/lib/editorTypes"
import { findInteractionNode } from "@/lib/twinTargets"
import { acknowledgeAlarms, needsReadingClock, type AlarmBook } from "@/lib/twinMeasurements"
import { readAlarmHistory, recoverAlarmEvents, writeAlarmHistory } from "@/lib/twinAlarmHistory"
import { applyViewNodes, sceneViewForRule, VIEW_ACTION } from "@/lib/twinSceneViews"
import {
  MEDIA_INTERACTION_TRIGGERS,
  applyTwin3dFxActionToBoardScene,
  applyTwinNodeStateOverridesToScene,
  isMediaInteractionAction,
  isTwin3dFxAction,
  parseWidgetCustomMediaCommand,
  pointerInteractionTrigger,
  twinInteractionRuleToLayerRule,
  type Twin3dFxAction,
} from "@/lib/layerInteractions"
export { twinInteractionRuleToLayerRule } from "@/lib/layerInteractions"
import type { Cuboid, ProjectBoard, Scene } from "@/lib/projects"
import {
  applyKitRuntimeToLayers,
  collectPopupRevealDescendantIds,
  handleKitLayerClick,
  hydrateKitLayerPublicData,
  kitTabLabels,
  resolveKitStateLayer,
  type KitClickOptions,
} from "@/kits/runtime"
import type { KitRuntimeOverrides } from "@/kits/types"
import {
  decodePublishedProject,
  publishedDocument,
  type DeploymentSettingsConfig,
  type PublishedProjectPayload,
} from "@/lib/publishedProject"
import {
  TwinCanvasHost,
  createKitClickDeduper,
  executeChartInteractionAction,
  executeInteractionRulesWithOrder,
  matchChartElementRules,
  resolveKitWidgetClickOptions,
  type ChartElementEventPayload,
  type ChartInteractionCallbacks,
  type EngineTelemetry,
  type TwinAssetProgress,
  type TwinBoardInput,
  type TwinCanvasEvent,
  type TwinDocumentInput,
  type TwinHostStatus,
} from "@/lib/twinRenderer"
import type {
  TwinInteractionRule,
  TwinNodePopup,
  TwinSceneDocumentFields,
  TwinSceneNode,
} from "@/lib/twinSceneTypes"
import {
  applyMap3dDrillDownInScene,
  collectMap3dTimelinePlans,
  collectMap3dTourPlans,
  extractMap3dLinkageBroadcast,
  findMap3dRegionByCategoryName,
  findMap3dRootForNode,
  getMap3dDrillStack,
  isMap3dMeshNode,
  isMap3dRootNode,
  isMap3dSubGroupNode,
  loadMap3dDrillDownGeoPack,
  resolveAdminRegionAdcode,
  resolveMap3dAdcode,
  resolveMap3dPoiClickPopupMeta,
  syncShowcaseForeboardWithMap3d,
} from "@/lib/twinMap3dAuthoring"

export { normalizeSceneCharts } from "@/lib/chartDocuments"
export { decodePublishedProject, FLATBUFFERS_CONTENT_TYPE } from "@/lib/publishedProject"
export async function openOfflineProject(file: File) {
  const offline = await import("@/lib/portableProject")
  return offline.openOfflineProject(file)
}
export { encodeWorkspaceScene } from "@/lib/workspaceSceneWire"
export { TwinCanvasHost } from "@/lib/twinRenderer"
export {
  detectPlatformProfile,
  evaluateLight3dPolicy,
  probeRuntimeCapabilities,
  type Light3dPolicyDecision,
  type RuntimeCapabilityReport,
} from "@/lib/gpuCapabilities"
import {
  syncCamerasFast3dSnapshotForPreset,
  type RuntimeCapabilityReport,
} from "@/lib/gpuCapabilities"
export {
  evaluateTelemetryThresholds,
  TELEMETRY_THRESHOLDS,
  type TelemetryEvaluation,
} from "@/lib/telemetryDiagnostics"

type PlainRecord = Record<string, unknown>

const MEDIA_TRIGGER_SET = new Set<string>(MEDIA_INTERACTION_TRIGGERS)
const EMPTY_PUBLISHED_LINKED_MAP: ReadonlyMap<string, number[]> = new Map()

function sameBoardSettingsShallow(
  a: TwinBoardInput["settings"] | undefined,
  b: TwinBoardInput["settings"] | undefined,
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  const recA = a as unknown as Record<string, unknown>
  const recB = b as unknown as Record<string, unknown>
  for (const k of Object.keys(recA)) {
    const va = recA[k]
    const vb = recB[k]
    if (Object.is(va, vb)) continue
    if (Array.isArray(va) && Array.isArray(vb) && va.length === vb.length) {
      let same = true
      for (let i = 0; i < va.length; i += 1) {
        if (!Object.is(va[i], vb[i])) {
          same = false
          break
        }
      }
      if (same) continue
    }
    return false
  }
  for (const k of Object.keys(recB)) {
    if (!(k in recA) && recB[k] !== undefined) return false
  }
  return true
}

function isPlainRecord(value: unknown): value is PlainRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function decodeBase64ToArrayBuffer(b64: string): ArrayBuffer {
  const clean = b64.trim()
  if (typeof atob === "function") {
    const binary = atob(clean)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i)
    }
    return bytes.buffer
  }
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(clean, "base64")
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  }
  throw new Error("当前环境不支持 Base64 解码。")
}

function normalizeBoardScene(rawScene: unknown): Scene {
  const base: Scene = isPlainRecord(rawScene)
    ? ({
        ...(rawScene as unknown as Scene),
        view: rawScene.view === "scene" ? "scene" : "board",
        cuboids: Array.isArray(rawScene.cuboids) ? (rawScene.cuboids as Cuboid[]) : [],
      })
    : { view: "board", cuboids: [] }
  const normalized = normalizeSceneCharts(base)
  if (normalized.foreboard) {
    normalized.foreboard = normalizeBoardScene(normalized.foreboard)
  }
  if (normalized.backboard) {
    normalized.backboard = normalizeBoardScene(normalized.backboard)
  }
  return normalized
}

export type CloudSessionActionType = "acquire" | "heartbeat" | "release"

export type CloudSessionState = {
  allowed: boolean
  activeCount: number
  maxConcurrency: number
  overflowUrl?: string
  stunTurnUrls?: string[]
  sessionId?: string
  ttlSec: number
  cloudRenderEnabled: boolean
}

export function encodeCloudSessionRequest(
  sessionId: string,
  action: CloudSessionActionType = "acquire",
): Uint8Array {
  const builder = new Builder(256)
  const sidOffset = builder.createString(sessionId.trim() || "session")
  const actionEnum =
    action === "release"
      ? CloudSessionAction.Release
      : action === "heartbeat"
        ? CloudSessionAction.Heartbeat
        : CloudSessionAction.Acquire
  const reqOffset = CloudSessionReqMsg.createCloudSessionReqMsg(builder, sidOffset, actionEnum)
  ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
  ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.CloudSessionRequest)
  ProjectCatalogEnvelope.addCloudSessionReq(builder, reqOffset)
  ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
    builder,
    ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder),
  )
  return builder.asUint8Array()
}

export function decodeCloudSessionResponse(bytes: ArrayBuffer): CloudSessionState {
  const buf = new ByteBuffer(new Uint8Array(bytes))
  if (bytes.byteLength < 8 || !ProjectCatalogEnvelope.bufferHasIdentifier(buf)) {
    throw new Error("云渲染会话响应缺少 DTPC 文件标识。")
  }
  const env = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(buf)
  if (env.kind() === CatalogMessageKind.Error) {
    throw new Error(env.errorMessage() || "云渲染会话请求失败。")
  }
  if (env.kind() !== CatalogMessageKind.CloudSessionResponse) {
    throw new Error("云渲染会话响应类型不正确。")
  }
  const resp = env.cloudSessionResp()
  if (!resp) {
    throw new Error("云渲染会话响应缺少有效载荷。")
  }
  const stunTurnUrls: string[] = []
  for (let i = 0; i < resp.stunTurnUrlsLength(); i += 1) {
    const uri = resp.stunTurnUrls(i)
    if (uri) stunTurnUrls.push(uri)
  }
  return {
    allowed: resp.allowed(),
    activeCount: resp.activeCount(),
    maxConcurrency: resp.maxConcurrency(),
    ...(resp.overflowUrl() ? { overflowUrl: resp.overflowUrl()! } : {}),
    ...(stunTurnUrls.length > 0 ? { stunTurnUrls } : {}),
    ...(resp.sessionId() ? { sessionId: resp.sessionId()! } : {}),
    ttlSec: resp.ttlSec(),
    cloudRenderEnabled: resp.cloudRenderEnabled(),
  }
}

/**
 * Normalize DTPJ-decoded payloads and plain project snapshots while
 * preserving explicit non-UUID board IDs and deployment settings.
 */
export function normalizePublishedPayload(raw: unknown): PublishedProjectPayload {
  if (!isPlainRecord(raw)) {
    throw new Error("发布项目数据格式不正确。")
  }

  const projectId = nonEmptyString(raw.id) ?? nonEmptyString(raw.projectId)
  const publishedSlug = nonEmptyString(raw.publishedSlug)
  const name = nonEmptyString(raw.name) ?? "未命名项目"
  const rawBoards = Array.isArray(raw.boards) ? raw.boards : []
  const usedIds = new Set<string>()

  const boards: ProjectBoard[] =
    rawBoards.length > 0
      ? rawBoards
          .filter((item): item is PlainRecord => isPlainRecord(item))
          .map((item, index) => {
            let id = nonEmptyString(item.id) ?? `board-${index + 1}`
            while (usedIds.has(id)) {
              id = `${id}-${index + 1}`
            }
            usedIds.add(id)
            const boardName = nonEmptyString(item.name) ?? `看板 ${index + 1}`
            const scene = normalizeBoardScene(item.scene)
            return { id, name: boardName, scene }
          })
      : [
          {
            id: projectId ?? "board-1",
            name,
            scene: normalizeBoardScene(raw.scene),
          },
        ]

  const firstScene = boards[0]?.scene as (Scene & PlainRecord) | undefined
  const sceneSettings = isPlainRecord(firstScene?.projectSettings)
    ? (firstScene.projectSettings as ProjectSettings)
    : undefined
  const legacySettings = isPlainRecord(raw.settings) ? (raw.settings as ProjectSettings) : undefined
  const explicitSettings = isPlainRecord(raw.projectSettings)
    ? (raw.projectSettings as ProjectSettings)
    : undefined

  const mergedSettings: ProjectSettings | undefined =
    sceneSettings || legacySettings || explicitSettings
      ? {
          ...sceneSettings,
          ...legacySettings,
          ...explicitSettings,
        }
      : undefined

  const dataSources = Array.isArray(raw.dataSources)
    ? (raw.dataSources as DataSourceDef[])
    : Array.isArray(mergedSettings?.dataSources)
      ? mergedSettings.dataSources
      : Array.isArray(firstScene?.dataSources)
        ? (firstScene.dataSources as DataSourceDef[])
        : undefined

  const dataConditions = Array.isArray(raw.dataConditions)
    ? (raw.dataConditions as DataConditionDef[])
    : Array.isArray(mergedSettings?.dataConditions)
      ? mergedSettings.dataConditions
      : Array.isArray(firstScene?.dataConditions)
        ? (firstScene.dataConditions as DataConditionDef[])
        : undefined

  const interactions = Array.isArray(raw.interactions)
    ? (raw.interactions as InteractionRule[])
    : Array.isArray(mergedSettings?.interactions)
      ? mergedSettings.interactions
      : Array.isArray(firstScene?.interactions)
        ? (firstScene.interactions as InteractionRule[])
        : undefined

  const states = Array.isArray(raw.states)
    ? (raw.states as EditorStateItem[])
    : Array.isArray(mergedSettings?.states)
      ? mergedSettings.states
      : Array.isArray(firstScene?.states)
        ? (firstScene.states as EditorStateItem[])
        : undefined

  const activeBoardId =
    nonEmptyString(raw.activeBoardId) ??
    nonEmptyString(mergedSettings?.activeBoardId) ??
    nonEmptyString(firstScene?.activeBoardId)

  const wires =
    raw.wires instanceof Map ? (raw.wires as PublishedProjectPayload["wires"]) : undefined

  const deployment = isPlainRecord(raw.deployment)
    ? (raw.deployment as DeploymentSettingsConfig)
    : mergedSettings?.deployment

  return {
    ...(projectId ? { id: projectId, projectId } : {}),
    ...(publishedSlug ? { publishedSlug } : {}),
    name,
    scene: raw.scene && isPlainRecord(raw.scene) ? normalizeBoardScene(raw.scene) : boards[0]?.scene,
    boards,
    ...(wires ? { wires } : {}),
    ...(activeBoardId ? { activeBoardId } : {}),
    ...(dataSources ? { dataSources } : {}),
    ...(dataConditions ? { dataConditions } : {}),
    ...(interactions ? { interactions } : {}),
    ...(states ? { states } : {}),
    ...(mergedSettings ? { projectSettings: mergedSettings } : {}),
    ...(deployment ? { deployment } : {}),
  }
}

/**
 * Decode a standalone `DeploymentManifest` (legacy compatibility adapter or
 * `/api/projects/{id}/deployment` DTPJ wrapper) into a `PublishedProjectPayload`.
 */
export function decodeDeploymentManifest(raw: unknown): PublishedProjectPayload {
  if (!isPlainRecord(raw)) {
    throw new Error("部署清单格式不正确。")
  }

  const projectId = nonEmptyString(raw.projectId) ?? nonEmptyString(raw.id)
  const manifestSettings = isPlainRecord(raw.settings)
    ? (raw.settings as ProjectSettings)
    : undefined

  if (typeof raw.dtpjBase64 === "string" && raw.dtpjBase64.trim().length > 0) {
    const decoded = decodePublishedProject(decodeBase64ToArrayBuffer(raw.dtpjBase64))
    const mergedSettings: ProjectSettings | undefined =
      manifestSettings || decoded.projectSettings
        ? {
            ...manifestSettings,
            ...decoded.projectSettings,
          }
        : undefined

    return normalizePublishedPayload({
      ...decoded,
      ...(projectId ? { id: projectId } : {}),
      ...(nonEmptyString(raw.name) && !decoded.name ? { name: raw.name } : {}),
      ...(mergedSettings ? { projectSettings: mergedSettings } : {}),
      ...(decoded.activeBoardId
        ? { activeBoardId: decoded.activeBoardId }
        : manifestSettings?.activeBoardId
          ? { activeBoardId: manifestSettings.activeBoardId }
          : {}),
      ...(decoded.dataSources
        ? { dataSources: decoded.dataSources }
        : manifestSettings?.dataSources
          ? { dataSources: manifestSettings.dataSources }
          : {}),
      ...(decoded.dataConditions
        ? { dataConditions: decoded.dataConditions }
        : manifestSettings?.dataConditions
          ? { dataConditions: manifestSettings.dataConditions }
          : {}),
      ...(decoded.interactions
        ? { interactions: decoded.interactions }
        : manifestSettings?.interactions
          ? { interactions: manifestSettings.interactions }
          : {}),
      ...(decoded.states
        ? { states: decoded.states }
        : manifestSettings?.states
          ? { states: manifestSettings.states }
          : {}),
    })
  }

  if (!Array.isArray(raw.boards) && !isPlainRecord(raw.scene)) {
    throw new Error("部署清单缺少 boards 或 dtpjBase64。")
  }

  return normalizePublishedPayload({
    ...raw,
    ...(projectId ? { id: projectId } : {}),
  })
}

export type MountPublishedProjectOptions = {
  capabilities?: RuntimeCapabilityReport
  initialParams?: Record<string, string>
  onBoardChange?: (board: ProjectBoard) => void
  onStatus?: (status: TwinHostStatus) => void
  onAssetProgress?: (progress: TwinAssetProgress) => void
  onAllAssetsReady?: (progress: TwinAssetProgress) => void
  onCanvasReplaced?: (nextCanvas: HTMLCanvasElement, prevCanvas: HTMLCanvasElement) => void
  onTelemetry?: (telemetry: EngineTelemetry) => void
  onGuestLogout?: () => void
  onParamsChange?: (params: ProjectParamItem[]) => void
  onCarouselChange?: (playing: boolean) => void
  onMissingSlotsChange?: (missingLayerIds: ReadonlySet<string>) => void
  onWidgetInteraction?: (event: Extract<TwinCanvasEvent, { type: "widgetInteraction" }>) => void
  onFullscreenControl?: (mode?: string) => void
  onScriptError?: (error: unknown, info: { layerId: string; scriptName: string }) => void
  onScriptLog?: (log: { scriptId: string; level: string; message: string }) => void
  luaWorkerFactory?: () => LuaScriptWorkerLike
  /** Publish-only opt-in: skip browser polling for server-managed remote connectors. */
  realtimeManaged?: boolean
  /** Publish-only optional cross-device remote room transport (`PublishRealtimeClient`). */
  remoteTransport?: RemoteRoomTransport
  /** Publish-only optional room ID override for remote control pairing. */
  remoteRoomId?: string
  /** Publish-only hook invoked when a manual refresh is requested while realtime-managed. */
  onRealtimeRefresh?: () => void
}

function stripBoardNonMediaInteractions(board: TwinBoardInput): TwinBoardInput {
  let changed = false
  const cuboids = (board.scene.cuboids ?? []).map((layer) => {
    if (!Array.isArray(layer.interactions) || layer.interactions.length === 0) return layer
    const mediaOnly = layer.interactions.filter((rule) => MEDIA_TRIGGER_SET.has(rule.trigger))
    if (mediaOnly.length === layer.interactions.length) return layer
    changed = true
    return {
      ...layer,
      interactions: mediaOnly.length > 0 ? mediaOnly : undefined,
    }
  })
  return changed ? { ...board, scene: { ...board.scene, cuboids } } : board
}

function stripDocNonMediaInteractions(doc: TwinDocumentInput): TwinDocumentInput {
  const activeBoard = stripBoardNonMediaInteractions(doc.activeBoard)
  const foreboard = doc.foreboard ? stripBoardNonMediaInteractions(doc.foreboard) : doc.foreboard
  const backboard = doc.backboard ? stripBoardNonMediaInteractions(doc.backboard) : doc.backboard
  if (
    activeBoard === doc.activeBoard &&
    foreboard === doc.foreboard &&
    backboard === doc.backboard
  ) {
    return doc
  }
  return { ...doc, activeBoard, foreboard, backboard }
}

function boardHasEnabledScripts(scene?: Scene | null): boolean {
  if (!scene) return false
  if (
    Array.isArray(scene.extensions) &&
    scene.extensions.some((s) => isPlainRecord(s) && s.enabled !== false)
  ) {
    return true
  }
  for (const layer of scene.cuboids ?? []) {
    const chartScripts = (layer.chart?.data as PlainRecord | undefined)?.tBarScripts
    if (Array.isArray(chartScripts) && chartScripts.some((s) => isPlainRecord(s) && s.enabled !== false)) {
      return true
    }
    const widgetScripts = (layer.widgetConfig as PlainRecord | undefined)?.tBarScripts
    if (Array.isArray(widgetScripts) && widgetScripts.some((s) => isPlainRecord(s) && s.enabled !== false)) {
      return true
    }
    const twinExts = (layer as EditableLayer).twinScene?.extensions
    if (Array.isArray(twinExts) && twinExts.some((s) => isPlainRecord(s) && s.enabled !== false)) {
      return true
    }
  }
  return false
}

function boardHasRunScriptInteractions(scene?: Scene | null): boolean {
  if (!scene) return false
  const hasRule = (rules?: readonly InteractionRule[]) =>
    Array.isArray(rules) && rules.some((r) => r.enabled !== false && r.action === "run-script")
  if (hasRule(scene.interactions as readonly InteractionRule[] | undefined)) return true
  for (const layer of scene.cuboids ?? []) {
    if (hasRule(layer.interactions as readonly InteractionRule[] | undefined)) return true
    if (hasRule((layer as EditableLayer).twinScene?.interactions as readonly InteractionRule[] | undefined)) {
      return true
    }
  }
  return false
}

function buildResolvedTablesMap(
  sources: readonly DataSourceDef[],
  liveCache: ReadonlyMap<string, DataSourceExecutionResult>,
): Map<string, ResolvedTable[]> {
  const map = new Map<string, ResolvedTable[]>()
  for (const ds of sources) {
    const live = liveCache.get(ds.id)
    if (live?.tables?.length) {
      map.set(ds.id, live.tables)
      continue
    }
    map.set(ds.id, resolveStaticSourceTables(ds))
  }
  return map
}

function getLayerRows(
  layer: EditableLayer,
  fallback: Record<string, unknown>[],
): Record<string, unknown>[] {
  const raw = layer.chart?.data
  if (!isPlainRecord(raw) || !Array.isArray(raw.rows)) return fallback
  return raw.rows.filter(isPlainRecord)
}

const KIT_CLICK_TRIGGERS = new Set(["click", "select", "itemClick"])
const KIT_CLICK_DIRECT_ACTIONS = new Set([
  "switch-state",
  "control-popup",
  "show-layer",
  "hide-layer",
  "toggle-layer",
])

function isRuleHandledByKitClick(rule: InteractionRule): boolean {
  if (!rule.enabled || !KIT_CLICK_TRIGGERS.has(rule.trigger)) return false
  if (rule.target === "__board__") return false
  if (KIT_CLICK_DIRECT_ACTIONS.has(rule.action)) return true
  if (
    (rule.action === "widget-custom" || rule.action === "componentCustom") &&
    typeof rule.actionPayload === "string" &&
    rule.actionPayload.startsWith("switchTab:")
  ) {
    return true
  }
  return false
}

export type Twin3dDtevEvent = Extract<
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
      | "cameraFocusNearVertical"
      | "cameraFocusFarVertical"
  }
>

const DTEV_EVENT_TYPES = new Set<string>([
  "layerSelected",
  "objectClicked",
  "objectHoverEnter",
  "objectHoverLeave",
  "markerClicked",
  "markerSelected",
  "markerDeselected",
  "distanceNear",
  "distanceFar",
  "frustumEnter",
  "frustumExit",
  "shallowWaterUpdate",
  "cameraFocusNearVertical",
  "cameraFocusFarVertical",
])

export function isTwin3dDtevEvent(event: TwinCanvasEvent): event is Twin3dDtevEvent {
  return DTEV_EVENT_TYPES.has(event.type)
}

export const DTEV_TRIGGER_ALIASES: Record<Twin3dDtevEvent["type"], readonly string[]> = {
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

function getAcceptedDtevTriggers(
  event: Twin3dDtevEvent,
  nodes?: readonly TwinSceneNode[],
): readonly string[] {
  const nodeId = "nodeId" in event ? (event.nodeId ?? "") : ""
  if (
    event.type === "objectClicked" &&
    nodeId &&
    nodes?.some((n) => n.id === nodeId && n.kind === "marker")
  ) {
    return Array.from(
      new Set([...DTEV_TRIGGER_ALIASES.objectClicked, ...DTEV_TRIGGER_ALIASES.markerClicked]),
    )
  }
  return DTEV_TRIGGER_ALIASES[event.type]
}

const DTEV_CUSTOM_EVENT_NAMES: Record<Twin3dDtevEvent["type"], string> = {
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
  cameraFocusNearVertical: "dt:camera-focus-near-vertical",
  cameraFocusFarVertical: "dt:camera-focus-far-vertical",
}

export function matchTwin3dInteractionRules(
  rules: readonly TwinInteractionRule[] | undefined,
  event: Twin3dDtevEvent,
  nodes?: readonly TwinSceneNode[],
  deselectedIds?: ReadonlySet<string>,
): TwinInteractionRule[] {
  if (!Array.isArray(rules) || rules.length === 0) return []
  const accepted = getAcceptedDtevTriggers(event, nodes)
  const nodeId = "nodeId" in event ? (event.nodeId ?? "") : ""
  const cameraId = "cameraId" in event ? (event.cameraId ?? "") : ""
  const markerId = "markerId" in event ? event.markerId : ""
  const markerKey = "markerKey" in event ? (event.markerKey ?? "") : ""
  const selectedIds = event.type === "layerSelected" ? event.ids : []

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
    if (!accepted.includes(rule.trigger)) return false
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
    if (
      targetNode === nodeId ||
      (cameraId && targetNode === cameraId) ||
      (markerId && targetNode === markerId) ||
      (markerKey && targetNode === markerKey)
    ) {
      return true
    }
    if (selectedIds.includes(targetNode)) return true
    return false
  })
}

export type TwinPopupTransition = {
  panelUid: string
  open: boolean
  mode: "3dFollow" | "2dFollow" | "2dFixed"
  showMode: "all" | "carousel" | "hover" | "click"
  nodeId: string
  markerKey?: string
  size: [number, number]
  offset: [number, number, number]
}

function normalizePopupMode(raw?: string): TwinPopupTransition["mode"] {
  if (raw === "3dFollow" || raw === "threeDFollow" || raw === "3D") return "3dFollow"
  if (raw === "2dFixed" || raw === "twoDFixed" || raw === "2D_static") return "2dFixed"
  return "2dFollow"
}

function normalizePopupShowMode(raw?: string): TwinPopupTransition["showMode"] {
  if (raw === "all" || raw === "all-show" || raw === "default-show") return "all"
  if (raw === "carousel" || raw === "carousel-show") return "carousel"
  if (raw === "hover" || raw === "hover-show") return "hover"
  return "click"
}

export function resolveTwinPopupTransition(
  nodes: readonly TwinSceneNode[] | undefined,
  event: Twin3dDtevEvent,
  _currentlyOpenByPanel: ReadonlyMap<string, boolean>,
  activeMarkerByPanel?: Map<string, string>,
  deselectedIds?: ReadonlySet<string>,
): TwinPopupTransition | null {
  if (!Array.isArray(nodes) || nodes.length === 0) return null
  let nodeId = "nodeId" in event ? (event.nodeId ?? "") : ""
  let closingFromDeselect = false
  if (event.type === "layerSelected" && deselectedIds && deselectedIds.size > 0) {
    const selectedNode = nodeId ? nodes.find((n) => n.id === nodeId) : undefined
    const selectedHasPopup = Boolean(
      selectedNode &&
        selectedNode.popup?.enabled !== false &&
        (selectedNode.popup?.panelUid?.trim() ||
          (isPlainRecord(selectedNode.props) &&
            (selectedNode.props["mark-panel-uid"] || selectedNode.props["panel-uid"]))),
    )
    if (!selectedHasPopup) {
      for (const did of deselectedIds) {
        const prevNode = nodes.find((n) => n.id === did)
        if (!prevNode || prevNode.popup?.enabled === false) continue
        const prevUid =
          prevNode.popup?.panelUid?.trim() ||
          (isPlainRecord(prevNode.props)
            ? String(prevNode.props["mark-panel-uid"] ?? prevNode.props["panel-uid"] ?? "").trim()
            : "")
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

  let panelUid = node.popup?.panelUid?.trim()
  const markerKey =
    ("markerKey" in event ? event.markerKey : undefined) ??
    ("markerId" in event ? event.markerId : undefined)
  if (markerKey && isPlainRecord(node.props) && Array.isArray(node.props.items)) {
    const matchedItem = (node.props.items as unknown[]).find(
      (item): item is PlainRecord =>
        isPlainRecord(item) && (item.key === markerKey || item.id === markerKey),
    )
    if (matchedItem && typeof matchedItem.popupPanelUid === "string" && matchedItem.popupPanelUid.trim()) {
      panelUid = matchedItem.popupPanelUid.trim()
    }
  }
  if (!panelUid && isPlainRecord(node.props)) {
    const rawPanelUid = node.props["mark-panel-uid"] ?? node.props["panel-uid"]
    if (typeof rawPanelUid === "string" && rawPanelUid.trim()) {
      panelUid = rawPanelUid.trim()
    }
  }
  const popup: TwinNodePopup | undefined = node.popup
  if (!panelUid || (popup && popup.enabled === false)) return null

  const rawMode =
    popup?.mode ??
    (isPlainRecord(node.props) && typeof node.props["mark-panel-way"] === "string"
      ? node.props["mark-panel-way"]
      : undefined)
  const rawShow =
    popup?.showMode ??
    (isPlainRecord(node.props) && typeof node.props["mark-panel-show-mode"] === "string"
      ? node.props["mark-panel-show-mode"]
      : undefined)
  const mode = normalizePopupMode(rawMode)
  const showMode = normalizePopupShowMode(rawShow)
  const syncHoverClick = Boolean(popup?.syncHoverClick)

  let open: boolean | null = null
  if (showMode === "all") {
    open = true
  } else if (showMode === "hover") {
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
    open,
    mode,
    showMode,
    nodeId,
    ...(markerKey ? { markerKey } : {}),
    size: popup?.size ?? [280, 160],
    offset: popup?.offset ?? [0, 1.5, 0],
  }
}

export type Published3dDtevDispatchDeps = {
  getSceneContext: (
    layerId: string,
    nodeId?: string,
  ) => {
    twinScene?: TwinSceneDocumentFields | null
    unstrippedLayer?: EditableLayer
    layerRows: Record<string, unknown>[]
  }
  runLayerRules: (
    rules: readonly InteractionRule[],
    payload: ChartElementEventPayload,
    rows: Record<string, unknown>[],
  ) => void
  runTwinRule: (
    rule: InteractionRule,
    payload: ChartElementEventPayload,
    rows?: Record<string, unknown>[],
  ) => void
  controlPopup: (targetId: string, payload?: string) => void
  runClickScripts?: (layerId: string, event: Twin3dDtevEvent) => void
  onPopupTransition?: (transition: TwinPopupTransition) => void
  dispatchWindowEvent?: (name: string, detail: unknown) => void
  onEventDispatched?: (
    event: Twin3dDtevEvent,
    twinScene?: TwinSceneDocumentFields | null,
  ) => void
}

export function createPublished3dDtevDispatcher(deps: Published3dDtevDispatchDeps) {
  const popupOpenByPanel = new Map<string, boolean>()
  const activeMarkerByPanel = new Map<string, string>()
  const lastSelectedBySlot = new Map<string, Set<string>>()
  const objectClickTwinRulesInBatch = new Map<string, Set<string>>()
  const objectClickLayerRulesInBatch = new Map<string, Set<string>>()
  const objectClickScriptsInBatch = new Set<string>()

  return function dispatch3dDtevEvent(event: Twin3dDtevEvent): {
    matchedTwinRules: number
    matchedLayerRules: number
    popupTransition: TwinPopupTransition | null
  } {
    const layerId = "layerId" in event ? (event.layerId ?? "") : ""
    const nodeId = "nodeId" in event ? (event.nodeId ?? "") : ""
    const cameraId = "cameraId" in event ? (event.cameraId ?? "") : ""
    let deselectedIds: Set<string> | undefined
    if (event.type === "layerSelected") {
      const slotKey = layerId || "__scene__"
      const nextIdSet = new Set(event.ids.length > 0 ? event.ids : nodeId ? [nodeId] : [])
      const prevIdSet = lastSelectedBySlot.get(slotKey)
      if (prevIdSet && prevIdSet.size > 0) {
        deselectedIds = new Set<string>()
        for (const prevId of prevIdSet) {
          if (!nextIdSet.has(prevId)) deselectedIds.add(prevId)
        }
      }
      lastSelectedBySlot.set(slotKey, nextIdSet)
    }
    const markerLookupKey =
      ("markerKey" in event ? event.markerKey : undefined) ??
      ("markerId" in event ? event.markerId : undefined)
    const category = markerLookupKey ?? (nodeId || cameraId || layerId)

    const ctx = deps.getSceneContext(layerId, nodeId || cameraId)
    const matchedNode = nodeId ? ctx.twinScene?.nodes?.find((n) => n.id === nodeId) : undefined
    const matchedBoundRow =
      ctx.layerRows.length > 0
        ? (markerLookupKey
            ? ctx.layerRows.find(
                (r) =>
                  String(r.key ?? r.id ?? r.name ?? r["mark-key"] ?? "") === markerLookupKey,
              )
            : undefined) ?? ctx.layerRows[0]
        : undefined
    const matchedItemRow =
      !matchedBoundRow &&
      matchedNode &&
      isPlainRecord(matchedNode.props) &&
      Array.isArray(matchedNode.props.items)
        ? (matchedNode.props.items as unknown[]).find(
            (item): item is PlainRecord =>
              isPlainRecord(item) &&
              (markerLookupKey ? item.key === markerLookupKey || item.id === markerLookupKey : true),
          )
        : undefined
    const baseRow = matchedBoundRow ?? matchedItemRow
    const eventRow: Record<string, unknown> = {
      ...baseRow,
      ...(nodeId ? { nodeId } : {}),
      ...(cameraId ? { cameraId } : {}),
      ...(markerLookupKey ? { markerKey: markerLookupKey } : {}),
      ...("markerId" in event && event.markerId ? { markerId: event.markerId } : {}),
      ...("markerState" in event && event.markerState !== undefined
        ? { markerState: event.markerState }
        : {}),
      ...("monomerId" in event && event.monomerId !== undefined
        ? { monomerId: event.monomerId }
        : {}),
      ...("distanceM" in event && event.distanceM !== undefined
        ? { distanceM: event.distanceM }
        : {}),
      ...("updateCount" in event && event.updateCount !== undefined
        ? { updateCount: event.updateCount }
        : {}),
    }
    const eventPayload: ChartElementEventPayload = {
      layerId: layerId || nodeId || cameraId,
      seriesIndex: 0,
      dataIndex: matchedBoundRow ? Math.max(0, ctx.layerRows.indexOf(matchedBoundRow)) : 0,
      category,
      ...("distanceM" in event
        ? { numericValue: event.distanceM }
        : "updateCount" in event
          ? { numericValue: event.updateCount }
          : {}),
      ...(Object.keys(eventRow).length > 0 ? { row: eventRow } : {}),
    }

    const slotLayerId = ctx.unstrippedLayer?.twinScene
      ? layerId
      : !ctx.unstrippedLayer && layerId && layerId !== "__scene__" && layerId !== "__board__"
        ? layerId
        : undefined
    const batchKey = nodeId ? `${layerId}::${nodeId}` : ""
    const rawTwinRules = matchTwin3dInteractionRules(
      ctx.twinScene?.interactions,
      event,
      ctx.twinScene?.nodes,
      deselectedIds,
    )
    const twinRules =
      event.type === "markerClicked" && batchKey && objectClickTwinRulesInBatch.has(batchKey)
        ? rawTwinRules.filter((r) => {
            const set = objectClickTwinRulesInBatch.get(batchKey)
            if (set?.has(r.id)) {
              set.delete(r.id)
              return false
            }
            return true
          })
        : rawTwinRules
    if (event.type === "objectClicked" && matchedNode?.kind === "marker" && batchKey && twinRules.length > 0) {
      let set = objectClickTwinRulesInBatch.get(batchKey)
      if (!set) {
        set = new Set<string>()
        objectClickTwinRulesInBatch.set(batchKey, set)
        queueMicrotask(() => objectClickTwinRulesInBatch.delete(batchKey))
      }
      for (const r of twinRules) set.add(r.id)
    }
    for (const r of twinRules) {
      deps.runTwinRule(
        twinInteractionRuleToLayerRule(
          r,
          slotLayerId,
          ctx.twinScene?.nodes,
          ctx.twinScene?.cameras,
        ),
        eventPayload,
        ctx.layerRows,
      )
    }

    const acceptedTriggers = getAcceptedDtevTriggers(event, ctx.twinScene?.nodes)
    const rawLayerRules = (ctx.unstrippedLayer?.interactions ?? []).filter(
      (r) => r && r.enabled && acceptedTriggers.includes(r.trigger),
    )
    const layerRules =
      event.type === "markerClicked" && batchKey && objectClickLayerRulesInBatch.has(batchKey)
        ? rawLayerRules.filter((r) => {
            const set = objectClickLayerRulesInBatch.get(batchKey)
            if (set?.has(r.id)) {
              set.delete(r.id)
              return false
            }
            return true
          })
        : rawLayerRules
    if (event.type === "objectClicked" && matchedNode?.kind === "marker" && batchKey && layerRules.length > 0) {
      let set = objectClickLayerRulesInBatch.get(batchKey)
      if (!set) {
        set = new Set<string>()
        objectClickLayerRulesInBatch.set(batchKey, set)
        queueMicrotask(() => objectClickLayerRulesInBatch.delete(batchKey))
      }
      for (const r of layerRules) set.add(r.id)
    }
    if (layerRules.length > 0) {
      deps.runLayerRules(layerRules, eventPayload, ctx.layerRows)
    }

    if (
      (event.type === "objectClicked" || event.type === "markerClicked") &&
      deps.runClickScripts
    ) {
      const alreadyRanScript =
        event.type === "markerClicked" && batchKey && objectClickScriptsInBatch.delete(batchKey)
      const scriptTargetId = layerId || (ctx.twinScene ? "__scene__" : "")
      if (scriptTargetId && !alreadyRanScript) {
        if (event.type === "objectClicked" && matchedNode?.kind === "marker" && batchKey) {
          objectClickScriptsInBatch.add(batchKey)
          queueMicrotask(() => objectClickScriptsInBatch.delete(batchKey))
        }
        deps.runClickScripts(scriptTargetId, event)
      }
    }

    const popupTransition = resolveTwinPopupTransition(
      ctx.twinScene?.nodes,
      event,
      popupOpenByPanel,
      activeMarkerByPanel,
      deselectedIds,
    )
    if (popupTransition) {
      popupOpenByPanel.set(popupTransition.panelUid, popupTransition.open)
      deps.controlPopup(popupTransition.panelUid, popupTransition.open ? "open" : "close")
      deps.onPopupTransition?.(popupTransition)
    }

    deps.onEventDispatched?.(event, ctx.twinScene)

    const customName = DTEV_CUSTOM_EVENT_NAMES[event.type]
    if (deps.dispatchWindowEvent) {
      deps.dispatchWindowEvent(customName, { ...event, popupTransition })
    } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(new CustomEvent(customName, { detail: { ...event, popupTransition } }))
    }

    return {
      matchedTwinRules: twinRules.length,
      matchedLayerRules: layerRules.length,
      popupTransition,
    }
  }
}

function boardHasKitTabPanels(scene?: Scene | null): boolean {
  if (!scene?.cuboids) return false
  return scene.cuboids.some(
    (layer) =>
      layer.kit?.widgetType === "widget.group.panel-tab" ||
      layer.kit?.widgetType === "widget.group.tab",
  )
}

function resolveKitBoardStateForLayer(
  layer: EditableLayer,
  stateMode: string,
  overrides: KitRuntimeOverrides,
  conditionContext?: ReturnType<typeof buildConditionContext>,
): EditableLayer {
  if (!layer.kit || stateMode === "default") return layer
  if (overrides.stateByLayerId?.[layer.id] !== undefined) return layer
  const source = layer.kit.source
  const hasBoardState =
    Boolean(source.statesOptions?.[stateMode]) ||
    Boolean(source.states?.some((s) => s.uid === stateMode))
  return hasBoardState ? resolveKitStateLayer(layer, stateMode, conditionContext) : layer
}

/** Unified Bevy published project player with full data, state, linkage, interaction & script runtime. */
export function mountPublishedProject(
  canvas: HTMLCanvasElement,
  rawProject: PublishedProjectPayload | PlainRecord,
  initialBoardId?: string | null,
  options?: MountPublishedProjectOptions,
) {
  const project = normalizePublishedPayload(rawProject)
  const rawBoards: ProjectBoard[] = project.boards?.length
    ? project.boards
    : [{ id: project.id ?? "board-1", name: project.name, scene: normalizeBoardScene(project.scene) }]
  const homeBoard = rawBoards[0]!

  const projectSettings = project.projectSettings ?? {}
  const projectTheme: "dark" | "light" =
    projectSettings.otherSettings?.theme === "light" ? "light" : "dark"

  const demoOrder = projectSettings.demoOrder
  const validBoardIds = new Set(rawBoards.map((b) => b.id))
  const configuredDemoIds = Array.isArray(demoOrder?.boardIds)
    ? Array.from(new Set(demoOrder.boardIds.filter((id) => typeof id === "string" && validBoardIds.has(id))))
    : []

  const boards: ProjectBoard[] = (() => {
    if (configuredDemoIds.length === 0) return rawBoards
    const byId = new Map(rawBoards.map((b) => [b.id, b]))
    const ordered = configuredDemoIds.map((id) => byId.get(id)!).filter(Boolean)
    for (const b of rawBoards) {
      if (!configuredDemoIds.includes(b.id)) ordered.push(b)
    }
    return ordered
  })()

  const demoSequence =
    configuredDemoIds.length > 0 ? configuredDemoIds : boards.map((b) => b.id)

  const isAutoOrSeqDemo =
    (demoOrder?.mode === "auto" || demoOrder?.mode === "sequence") &&
    configuredDemoIds.length > 0

  const resolvedInitialBoardId =
    (initialBoardId && boards.some((b) => b.id === initialBoardId) ? initialBoardId : undefined) ??
    (isAutoOrSeqDemo ? demoSequence[0] : undefined) ??
    (project.activeBoardId && boards.some((b) => b.id === project.activeBoardId)
      ? project.activeBoardId
      : undefined) ??
    (projectSettings.activeBoardId && boards.some((b) => b.id === projectSettings.activeBoardId)
      ? projectSettings.activeBoardId
      : undefined) ??
    boards[0]!.id

  let currentIndex = Math.max(
    0,
    boards.findIndex((b) => b.id === resolvedInitialBoardId),
  )

  let runtimeSources: DataSourceDef[] = structuredClone(project.dataSources ?? [])
  const runtimeDataConditions: DataConditionDef[] = structuredClone(project.dataConditions ?? [])
  const projectInteractions: InteractionRule[] = structuredClone(project.interactions ?? [])
  const runtimeStates: EditorStateItem[] = structuredClone(
    project.states?.length ? project.states : [{ id: "default", name: "默认状态", builtin: true }],
  )

  const runtimeParams: ProjectParamItem[] = structuredClone(projectSettings.params ?? [])
  if (options?.initialParams) {
    for (const [key, value] of Object.entries(options.initialParams)) {
      if (!key) continue
      const idx = runtimeParams.findIndex((p) => p.key === key)
      if (idx >= 0) {
        if (!runtimeParams[idx]!.locked) {
          runtimeParams[idx] = { ...runtimeParams[idx]!, value }
        }
      } else {
        runtimeParams.push({ key, value, type: "string" })
      }
    }
  }

  const liveSourceCache = new Map<string, DataSourceExecutionResult>()
  const payloadWrittenSourceIds = new Set<string>()
  let linkageSelections: ActiveLinkageSelection[] = []
  let manualStateMode = "default"
  let manualBoardStateActive = false
  const layerStateOverrides = new Map<string, string>()
  const nodeStateOverridesByBoard = new Map<string, Record<string, string>>()
  const recordPublishedNodeStateOverride = (
    boardId: string,
    slotId: string,
    nodeId: string,
    stateName: string,
  ) => {
    if (stateName.trim().toLowerCase().startsWith("toggle:") || nodeId.endsWith("*")) return
    const key = `${slotId}::${nodeId}`
    const prev = nodeStateOverridesByBoard.get(boardId) ?? {}
    if (prev[key] === stateName) return
    nodeStateOverridesByBoard.set(boardId, { ...prev, [key]: stateName })
    runtimeDirty = true
  }
  let currentEffectiveStateMode = "default"
  let currentResolvedLayerStateModes = new Map<string, string>()
  let currentMissingSlotLayerIds = new Set<string>()
  let displayModeOverride: BoardDisplayMode | null = null
  let activeCanvas = canvas
  let disposed = false
  let runtimeDirty = false
  let boardEpoch = 0
  let rowCarouselTick = 0
  let rowCarouselTimer: ReturnType<typeof setInterval> | null = null
  const linkageAnimTimers = new Set<ReturnType<typeof setInterval>>()
  const linkageAnimIndices = new Map<string, number>()

  // Per-board layer patches (from update-setting, show/hide/toggle-layer, control-popup, control-carousel, Element.setProp, tBarScripts setOption, etc.)
  const layerPatchesByBoard = new Map<string, Map<string, Partial<EditableLayer>>>()
  // Per-board kit runtime overrides (panel-tab, popup, button-v2/image selection, buttons-v2, statesOptions)
  const kitOverridesByBoard = new Map<string, KitRuntimeOverrides>()
  let lastActive3dNodeId: string | undefined
  type Published3dPopupEntry = {
    panelUid: string
    nodeId: string
    title: string
    subtitle?: string
    metricText?: string
    summary?: string
    drillTarget?: { slotLayerId: string; rootId: string; regionNodeId: string }
    mode: string
    size: [number, number]
  }
  const active3dPopups = new Map<string, Published3dPopupEntry>()
  const open3dPopupState = new Map<string, boolean>()
  let popupOverlayHost: HTMLDivElement | null = null
  let map3dBreadcrumbHost: HTMLDivElement | null = null
  const map3dBoardSceneOverrides = new Map<string, Scene>()
  let map3dDrillBusy = false
  let lastMap3dRegionClick: { key: string; at: number } | null = null
  let lastMap3dBroadcastSig = ""
  let selectedPublishedMap3dRegion: string | null = null
  let map3dTourTimer: ReturnType<typeof setInterval> | null = null
  let lastMap3dUserInputAt = 0

  function clearPublishedMap3dTour() {
    if (map3dTourTimer !== null) {
      clearInterval(map3dTourTimer)
      map3dTourTimer = null
    }
  }

  function broadcastPublishedMap3dLinkage(
    slotLayerId: string,
    nodes: readonly TwinSceneNode[],
    nodeId: string,
    source: "click" | "drillDown" | "drillUp" | "tour",
  ): boolean {
    const broadcast = extractMap3dLinkageBroadcast(nodes, nodeId)
    if (!broadcast || !broadcast.broadcastEnabled) return false
    const sig = `${slotLayerId}:${broadcast.shortName}:${broadcast.adcode ?? ""}:${broadcast.drillLevel}`
    if (sig === lastMap3dBroadcastSig && source === "click") return false
    lastMap3dBroadcastSig = sig
    const srcId = slotLayerId || broadcast.root.id
    linkageSelections = [
      ...linkageSelections.filter((s) => s.sourceLayerId !== srcId),
      {
        sourceLayerId: srcId,
        sourceMode: "local",
        categoryField: broadcast.categoryField,
        categoryValue: broadcast.shortName,
        seriesIndex: 0,
        dataIndex: 0,
      },
    ]
    updateParamValue(broadcast.regionParamKey, broadcast.shortName)
    if (broadcast.adcode) {
      updateParamValue(broadcast.adcodeParamKey, String(broadcast.adcode))
    }
    updateParamValue(broadcast.levelParamKey, String(broadcast.drillLevel))
    if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
      window.dispatchEvent(
        new CustomEvent("dt:map3d-region-selected", {
          detail: {
            layerId: slotLayerId,
            rootId: broadcast.root.id,
            nodeId: broadcast.regionNode.id,
            regionName: broadcast.shortName,
            adcode: broadcast.adcode,
            drillLevel: broadcast.drillLevel,
            source,
          },
        }),
      )
    }
    runtimeDirty = true
    return true
  }

  function schedulePublishedMap3dTour() {
    clearPublishedMap3dTour()
    if (disposed || !hostReady || !host) return
    const activeBoard = boards[currentIndex] ?? boards[0]
    const activeScene = activeBoard
      ? getActiveBoardSceneForMap3d(activeBoard)
      : currentState?.doc?.activeBoard?.scene
    if (!activeScene) return
    const plans = [
      ...collectMap3dTourPlans(activeScene.nodes ?? [], ""),
      ...(activeScene.cuboids ?? []).flatMap((c) => {
        const editable = c as EditableLayer
        return editable.twinScene?.nodes?.length
          ? collectMap3dTourPlans(editable.twinScene.nodes, editable.id)
          : []
      }),
    ]
    const plan = plans[0]
    if (!plan || plan.targets.length === 0) return
    let cursor = -1
    map3dTourTimer = setInterval(() => {
      if (disposed || !host) return
      if (lastMap3dUserInputAt > 0 && Date.now() - lastMap3dUserInputAt < plan.idleResumeMs) return
      cursor = (cursor + 1) % plan.targets.length
      const target = plan.targets[cursor]
      if (!target) return
      host.select3dNodes(target.slotLayerId, [target.regionNodeId])
      if (plan.focusCamera) {
        host.focusMarkerView(target.slotLayerId, target.regionNodeId, 0.9)
      }
      active3dPopups.set("__map3d_region_popup__", {
        panelUid: "__map3d_region_popup__",
        nodeId: target.regionNodeId,
        title: target.shortName,
        ...(target.metricValue !== undefined
          ? { metricText: `${target.metricLabel ?? "指标"}: ${target.metricValue}` }
          : {}),
        ...(target.summary ? { summary: target.summary } : {}),
        ...(target.adcode
          ? {
              drillTarget: {
                slotLayerId: target.slotLayerId,
                rootId: target.rootId,
                regionNodeId: target.regionNodeId,
              },
            }
          : {}),
        mode: "fixed",
        size: [240, 140],
      })
      renderPublished3dPopups()
    }, plan.intervalMs)
  }

  const makePublishMap3dId = () =>
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)

  function getActiveBoardSceneForMap3d(board: ProjectBoard): Scene {
    return map3dBoardSceneOverrides.get(board.id) ?? board.scene
  }

  function resolveMap3dContextForSlot(slotLayerId: string): {
    board: ProjectBoard
    scene: Scene
    isEmbeddedLayer: boolean
    nodes: TwinSceneNode[]
  } {
    const board = boards[currentIndex] ?? boards[0]!
    if (slotLayerId) {
      const found = getUnstrippedLayer(slotLayerId)
      const twin = found?.layer.twinScene
      if (twin) {
        const subScene: Scene = {
          ...twin,
          cuboids: [],
          view: "scene",
          nodes: twin.nodes ?? [],
          materials: twin.materials ?? [],
          cameras: twin.cameras ?? [],
        }
        return {
          board,
          scene: subScene,
          isEmbeddedLayer: true,
          nodes: twin.nodes ?? [],
        }
      }
    }
    const boardScene = getActiveBoardSceneForMap3d(board)
    return {
      board,
      scene: boardScene,
      isEmbeddedLayer: false,
      nodes: boardScene.nodes ?? [],
    }
  }

  function resolveEvaluatedMap3dNode(slotLayerId: string, nodeId: string): TwinSceneNode | undefined {
    const activeBoard = boards[currentIndex] ?? boards[0]
    const activeScene = activeBoard
      ? getActiveBoardSceneForMap3d(activeBoard)
      : currentState?.doc?.activeBoard?.scene
    if (!activeScene) return undefined
    if (slotLayerId) {
      const layer = (activeScene.cuboids ?? []).find((c) => c.id === slotLayerId) as EditableLayer | undefined
      return layer?.twinScene?.nodes?.find((n) => n.id === nodeId)
    }
    return activeScene.nodes?.find((n) => n.id === nodeId)
  }

  function applyPublished2dTo3dMapLinkage(
    category: string | undefined,
    cancelled: boolean,
    fromUserInteraction: boolean,
  ): void {
    if (!host) return
    if (fromUserInteraction) {
      lastMap3dUserInputAt = Date.now()
    }
    const activeBoard = boards[currentIndex] ?? boards[0]
    const activeScene = activeBoard
      ? getActiveBoardSceneForMap3d(activeBoard)
      : currentState?.doc?.activeBoard?.scene
    if (!activeScene) return
    if (cancelled || !category) {
      selectedPublishedMap3dRegion = null
      host.select3dNodes("", [])
      for (const c of activeScene.cuboids ?? []) {
        const ed = c as EditableLayer
        if (ed.twinScene?.nodes?.some((n) => isMap3dRootNode(n))) {
          host.select3dNodes(ed.id, [])
        }
      }
      if (active3dPopups.delete("__map3d_region_popup__")) {
        renderPublished3dPopups()
      }
      recomputeAndSync()
      return
    }
    let matched = activeScene.nodes
      ? findMap3dRegionByCategoryName(activeScene.nodes, category)
      : null
    let matchedSlot = ""
    if (!matched) {
      for (const c of activeScene.cuboids ?? []) {
        const ed = c as EditableLayer
        if (!ed.twinScene?.nodes?.length) continue
        const m = findMap3dRegionByCategoryName(ed.twinScene.nodes, category)
        if (m) {
          matched = m
          matchedSlot = ed.id
          break
        }
      }
    }
    if (!matched) return
    selectedPublishedMap3dRegion = matched.shortName
    host.select3dNodes(matchedSlot, [matched.regionNode.id])
    if (matched.focusCamera) {
      host.focusMarkerView(matchedSlot, matched.regionNode.id, 0.8)
    }
    recomputeAndSync()
    const meta = buildMap3dRegionPopupMeta(matchedSlot, matched.regionNode.id)
    if (meta.title && (meta.metricText || meta.summary || meta.drillTarget)) {
      active3dPopups.set("__map3d_region_popup__", {
        panelUid: "__map3d_region_popup__",
        nodeId: matched.regionNode.id,
        title: meta.title,
        ...(meta.metricText ? { metricText: meta.metricText } : {}),
        ...(meta.summary ? { summary: meta.summary } : {}),
        ...(meta.drillTarget ? { drillTarget: meta.drillTarget } : {}),
        mode: "fixed",
        size: [240, 140],
      })
      renderPublished3dPopups()
    }
  }

  function formatPublishedMapRegionShortName(node: TwinSceneNode): string {
    const raw =
      typeof node.props?.mapSubRegionName === "string" && node.props.mapSubRegionName.trim()
        ? node.props.mapSubRegionName.trim()
        : node.name
    return raw.includes("_") ? raw.slice(raw.lastIndexOf("_") + 1).trim() || raw : raw
  }

  function buildMap3dRegionPopupMeta(slotLayerId: string, nodeId: string): {
    title?: string
    metricText?: string
    summary?: string
    drillTarget?: { slotLayerId: string; rootId: string; regionNodeId: string }
  } {
    const ctx = resolveMap3dContextForSlot(slotLayerId)
    const rawNode = ctx.nodes.find((n) => n.id === nodeId)
    if (!rawNode) return {}
    const root = findMap3dRootForNode(rawNode, ctx.nodes)
    if (!root || root.id === rawNode.id) return {}
    const regionGroup = isMap3dSubGroupNode(rawNode)
      ? rawNode
      : isMap3dMeshNode(rawNode) && rawNode.parentId
        ? ctx.nodes.find((n) => n.id === rawNode.parentId && isMap3dSubGroupNode(n)) ?? rawNode
        : rawNode
    const evalNode = resolveEvaluatedMap3dNode(slotLayerId, regionGroup.id) ?? regionGroup
    const shortName = formatPublishedMapRegionShortName(evalNode)
    const metricVal = evalNode.props?.dataMetricValue
    const metricLabel =
      typeof evalNode.props?.dataMetricLabel === "string" && evalNode.props.dataMetricLabel.trim()
        ? evalNode.props.dataMetricLabel.trim()
        : "指标"
    const metricText =
      metricVal !== undefined && metricVal !== null && String(metricVal).trim() !== ""
        ? `${metricLabel}: ${String(metricVal)}`
        : undefined
    const summary =
      typeof evalNode.props?.dataPopupSummary === "string" && evalNode.props.dataPopupSummary.trim()
        ? evalNode.props.dataPopupSummary.trim()
        : undefined
    const parentAdcode = resolveMap3dAdcode(root)
    const targetAdcode = resolveAdminRegionAdcode(shortName, parentAdcode)
    const canDrill =
      root.props?.drillDownEnabled !== false &&
      Boolean(targetAdcode && targetAdcode !== parentAdcode)
    return {
      title: shortName,
      metricText,
      summary,
      ...(canDrill
        ? {
            drillTarget: {
              slotLayerId,
              rootId: root.id,
              regionNodeId: regionGroup.id,
            },
          }
        : {}),
    }
  }

  async function executePublishedMap3dDrillDown(
    slotLayerId: string,
    rootId: string,
    regionNodeId: string,
  ) {
    if (disposed || map3dDrillBusy) return
    const ctx = resolveMap3dContextForSlot(slotLayerId)
    const root = ctx.nodes.find((n) => n.id === rootId && isMap3dRootNode(n))
    const regionNode = ctx.nodes.find((n) => n.id === regionNodeId)
    if (!root || !regionNode || root.props?.drillDownEnabled === false) return
    const shortName = formatPublishedMapRegionShortName(regionNode)
    const parentAdcode = resolveMap3dAdcode(root)
    const targetAdcode = resolveAdminRegionAdcode(shortName, parentAdcode)
    if (!targetAdcode || targetAdcode === parentAdcode) return

    map3dDrillBusy = true
    try {
      const geoPack = await loadMap3dDrillDownGeoPack({
        adcode: targetAdcode,
        regionName: shortName,
        allNodes: ctx.nodes,
        regionNode,
        parentAdcode,
      })
      if (!geoPack || disposed) return
      const curStack = getMap3dDrillStack(root)
      const nextStack = [
        ...curStack,
        {
          adcode: targetAdcode,
          name: shortName,
          regionKey: geoPack.regionKey || shortName,
          ...(geoPack.albedoTextureUrl ? { albedoTextureUrl: geoPack.albedoTextureUrl } : {}),
          ...(geoPack.normalTextureUrl ? { normalTextureUrl: geoPack.normalTextureUrl } : {}),
          ...(geoPack.demTextureUrl ? { demTextureUrl: geoPack.demTextureUrl } : {}),
        },
      ]
      const applied = applyMap3dDrillDownInScene({
        scene: ctx.scene as Parameters<typeof applyMap3dDrillDownInScene>[0]["scene"],
        rootId: root.id,
        targetAdcode,
        targetName: shortName,
        geoPack,
        nextStack,
        makeId: makePublishMap3dId,
      })
      if (ctx.isEmbeddedLayer && slotLayerId) {
        const found = getUnstrippedLayer(slotLayerId)
        if (found?.layer.twinScene) {
          setLayerPatch(found.boardId, slotLayerId, {
            twinScene: {
              ...found.layer.twinScene,
              nodes: applied.scene.nodes ?? [],
              materials: applied.scene.materials ?? [],
              cameras: applied.scene.cameras ?? found.layer.twinScene.cameras,
            },
          })
        }
      } else {
        map3dBoardSceneOverrides.set(ctx.board.id, applied.scene as Scene)
      }
      runtimeDirty = true
      selectedPublishedMap3dRegion = null
      clearPublished3dPopups()
      broadcastPublishedMap3dLinkage(slotLayerId, applied.scene.nodes ?? [], root.id, "drillDown")
      recomputeAndSync()
      renderPublishedMap3dBreadcrumbs()
      schedulePublishedMap3dTour()
      host?.focusMarkerView(slotLayerId, root.id, 0.7)
    } finally {
      map3dDrillBusy = false
    }
  }

  async function executePublishedMap3dDrillUp(
    slotLayerId: string,
    rootId: string,
    targetIdx: number,
  ) {
    if (disposed || map3dDrillBusy) return
    const ctx = resolveMap3dContextForSlot(slotLayerId)
    const root = ctx.nodes.find((n) => n.id === rootId && isMap3dRootNode(n))
    if (!root) return
    const curStack = getMap3dDrillStack(root)
    if (curStack.length <= 1) return
    const clampedIdx = Math.max(0, Math.min(curStack.length - 2, targetIdx))
    const targetEntry = curStack[clampedIdx]
    if (!targetEntry) return
    const parentEntry = clampedIdx > 0 ? curStack[clampedIdx - 1] : undefined

    map3dDrillBusy = true
    try {
      const geoPack = await loadMap3dDrillDownGeoPack({
        adcode: targetEntry.adcode,
        regionName: targetEntry.name,
        parentAdcode: parentEntry?.adcode,
      })
      if (!geoPack || disposed) return
      const nextStack = curStack.slice(0, clampedIdx + 1)
      const applied = applyMap3dDrillDownInScene({
        scene: ctx.scene as Parameters<typeof applyMap3dDrillDownInScene>[0]["scene"],
        rootId: root.id,
        targetAdcode: targetEntry.adcode,
        targetName: targetEntry.name,
        geoPack,
        nextStack,
        makeId: makePublishMap3dId,
      })
      if (ctx.isEmbeddedLayer && slotLayerId) {
        const found = getUnstrippedLayer(slotLayerId)
        if (found?.layer.twinScene) {
          setLayerPatch(found.boardId, slotLayerId, {
            twinScene: {
              ...found.layer.twinScene,
              nodes: applied.scene.nodes ?? [],
              materials: applied.scene.materials ?? [],
              cameras: applied.scene.cameras ?? found.layer.twinScene.cameras,
            },
          })
        }
      } else {
        map3dBoardSceneOverrides.set(ctx.board.id, applied.scene as Scene)
      }
      runtimeDirty = true
      selectedPublishedMap3dRegion = null
      clearPublished3dPopups()
      broadcastPublishedMap3dLinkage(slotLayerId, applied.scene.nodes ?? [], root.id, "drillDown")
      recomputeAndSync()
      renderPublishedMap3dBreadcrumbs()
      schedulePublishedMap3dTour()
      host?.focusMarkerView(slotLayerId, root.id, 0.7)
    } finally {
      map3dDrillBusy = false
    }
  }

  function clearPublishedMap3dBreadcrumbs() {
    if (map3dBreadcrumbHost && map3dBreadcrumbHost.parentElement) {
      map3dBreadcrumbHost.parentElement.removeChild(map3dBreadcrumbHost)
    }
    map3dBreadcrumbHost = null
  }

  let map3dTimelineHost: HTMLDivElement | null = null
  let map3dTimelineTimer: ReturnType<typeof setInterval> | null = null
  let map3dTimelinePlaying = true

  function clearPublishedMap3dTimeline() {
    if (map3dTimelineTimer !== null) {
      clearInterval(map3dTimelineTimer)
      map3dTimelineTimer = null
    }
    if (map3dTimelineHost && map3dTimelineHost.parentElement) {
      map3dTimelineHost.parentElement.removeChild(map3dTimelineHost)
    }
    map3dTimelineHost = null
  }

  function resolvePublishedMap3dTimelinePlan() {
    const activeBoard = boards[currentIndex] ?? boards[0]
    if (!activeBoard) return null
    const boardScene = getActiveBoardSceneForMap3d(activeBoard)
    const paramsMap = Object.fromEntries(runtimeParams.map((p) => [p.key, p.value]))
    const plans = [
      ...collectMap3dTimelinePlans(boardScene.nodes ?? [], "", [], paramsMap),
      ...(boardScene.cuboids ?? []).flatMap((c) => {
        const ed = c as EditableLayer
        return ed.twinScene?.nodes?.length
          ? collectMap3dTimelinePlans(ed.twinScene.nodes, ed.id, [], paramsMap)
          : []
      }),
    ]
    return plans[0] ?? null
  }

  function renderPublishedMap3dTimeline() {
    if (typeof document === "undefined") return
    const parent = activeCanvas.parentElement
    if (!parent) return
    const plan = resolvePublishedMap3dTimelinePlan()
    if (!plan) {
      if (map3dTimelineHost && map3dTimelineHost.parentElement) {
        map3dTimelineHost.parentElement.removeChild(map3dTimelineHost)
      }
      map3dTimelineHost = null
      return
    }
    if (!map3dTimelineHost) {
      map3dTimelineHost = document.createElement("div")
      map3dTimelineHost.setAttribute("data-published-map3d-timeline", "")
      map3dTimelineHost.style.position = "absolute"
      map3dTimelineHost.style.bottom = "20px"
      map3dTimelineHost.style.left = "50%"
      map3dTimelineHost.style.transform = "translateX(-50%)"
      map3dTimelineHost.style.zIndex = "55"
      map3dTimelineHost.style.display = "inline-flex"
      map3dTimelineHost.style.alignItems = "center"
      map3dTimelineHost.style.gap = "8px"
      map3dTimelineHost.style.padding = "6px 12px"
      map3dTimelineHost.style.borderRadius = "999px"
      map3dTimelineHost.style.border = "1px solid rgba(56, 189, 248, 0.4)"
      map3dTimelineHost.style.background = "rgba(15, 23, 42, 0.90)"
      map3dTimelineHost.style.color = "#f8fafc"
      map3dTimelineHost.style.fontSize = "12px"
      map3dTimelineHost.style.boxShadow = "0 10px 25px rgba(0, 0, 0, 0.45)"
      parent.appendChild(map3dTimelineHost)
    }
    map3dTimelineHost.replaceChildren()
    const playBtn = document.createElement("button")
    playBtn.type = "button"
    playBtn.textContent = map3dTimelinePlaying ? "⏸" : "▶"
    playBtn.style.width = "24px"
    playBtn.style.height = "24px"
    playBtn.style.borderRadius = "999px"
    playBtn.style.border = "1px solid rgba(56, 189, 248, 0.45)"
    playBtn.style.background = "rgba(56, 189, 248, 0.18)"
    playBtn.style.color = "#bae6fd"
    playBtn.style.cursor = "pointer"
    playBtn.addEventListener("click", () => {
      map3dTimelinePlaying = !map3dTimelinePlaying
      schedulePublishedMap3dTimeline()
      renderPublishedMap3dTimeline()
    })
    map3dTimelineHost.appendChild(playBtn)

    const lbl = document.createElement("span")
    lbl.textContent = plan.label
    lbl.style.color = "#7dd3fc"
    lbl.style.fontSize = "11px"
    lbl.style.fontWeight = "500"
    map3dTimelineHost.appendChild(lbl)

    for (const frame of plan.frames) {
      const isAct = frame === plan.activeFrame
      const btn = document.createElement("button")
      btn.type = "button"
      btn.textContent = frame
      btn.style.padding = "2px 9px"
      btn.style.borderRadius = "999px"
      btn.style.border = isAct ? "1px solid rgba(251, 191, 36, 0.75)" : "1px solid transparent"
      btn.style.background = isAct ? "rgba(245, 158, 11, 0.25)" : "transparent"
      btn.style.color = isAct ? "#fde68a" : "#cbd5e1"
      btn.style.fontSize = "11px"
      btn.style.cursor = "pointer"
      btn.addEventListener("click", () => {
        map3dTimelinePlaying = false
        updateParamValue(plan.paramName, frame)
        runtimeDirty = true
        recomputeAndSync()
        schedulePublishedMap3dTimeline()
        renderPublishedMap3dTimeline()
      })
      map3dTimelineHost.appendChild(btn)
    }
  }

  function schedulePublishedMap3dTimeline() {
    if (map3dTimelineTimer !== null) {
      clearInterval(map3dTimelineTimer)
      map3dTimelineTimer = null
    }
    if (disposed || !hostReady) return
    const plan = resolvePublishedMap3dTimelinePlan()
    renderPublishedMap3dTimeline()
    if (!plan || !map3dTimelinePlaying || !plan.autoPlay) return
    map3dTimelineTimer = setInterval(() => {
      if (disposed) return
      const latest = resolvePublishedMap3dTimelinePlan()
      if (!latest || !map3dTimelinePlaying) return
      const curIdx = Math.max(0, latest.frames.indexOf(latest.activeFrame))
      const nextIdx = curIdx + 1
      if (nextIdx >= latest.frames.length && !latest.loop) {
        map3dTimelinePlaying = false
        renderPublishedMap3dTimeline()
        return
      }
      const nextFrame = latest.frames[nextIdx % latest.frames.length]!
      updateParamValue(latest.paramName, nextFrame)
      runtimeDirty = true
      recomputeAndSync()
      renderPublishedMap3dTimeline()
    }, plan.intervalMs)
  }

  function renderPublishedMap3dBreadcrumbs() {
    if (typeof document === "undefined") return
    const parent = activeCanvas.parentElement
    if (!parent) return
    const board = boards[currentIndex] ?? boards[0]
    if (!board) {
      clearPublishedMap3dBreadcrumbs()
      return
    }
    const boardScene = getActiveBoardSceneForMap3d(board)
    const drilledRoots: { slotLayerId: string; root: TwinSceneNode; stack: ReturnType<typeof getMap3dDrillStack> }[] = []
    for (const n of boardScene.nodes ?? []) {
      if (!isMap3dRootNode(n)) continue
      const stack = getMap3dDrillStack(n)
      if (stack.length > 1) drilledRoots.push({ slotLayerId: "", root: n, stack })
    }
    for (const rawCuboid of boardScene.cuboids ?? []) {
      const layer = applyPatchesToLayer(board.id, rawCuboid)
      for (const n of layer.twinScene?.nodes ?? []) {
        if (!isMap3dRootNode(n)) continue
        const stack = getMap3dDrillStack(n)
        if (stack.length > 1) drilledRoots.push({ slotLayerId: layer.id, root: n, stack })
      }
    }
    if (drilledRoots.length === 0) {
      clearPublishedMap3dBreadcrumbs()
      return
    }
    if (!map3dBreadcrumbHost) {
      map3dBreadcrumbHost = document.createElement("div")
      map3dBreadcrumbHost.setAttribute("data-published-map3d-breadcrumbs", "")
      map3dBreadcrumbHost.style.position = "absolute"
      map3dBreadcrumbHost.style.top = "16px"
      map3dBreadcrumbHost.style.left = "16px"
      map3dBreadcrumbHost.style.zIndex = "50"
      map3dBreadcrumbHost.style.display = "flex"
      map3dBreadcrumbHost.style.flexDirection = "column"
      map3dBreadcrumbHost.style.gap = "6px"
      map3dBreadcrumbHost.style.pointerEvents = "none"
      parent.appendChild(map3dBreadcrumbHost)
    }
    map3dBreadcrumbHost.replaceChildren()
    for (const item of drilledRoots) {
      const bar = document.createElement("div")
      bar.setAttribute("data-map3d-breadcrumb-bar", item.root.id)
      bar.style.pointerEvents = "auto"
      bar.style.display = "inline-flex"
      bar.style.alignItems = "center"
      bar.style.gap = "6px"
      bar.style.padding = "6px 12px"
      bar.style.borderRadius = "999px"
      bar.style.border = "1px solid rgba(56, 189, 248, 0.45)"
      bar.style.background = "rgba(15, 23, 42, 0.88)"
      bar.style.color = "#f8fafc"
      bar.style.fontSize = "12px"
      bar.style.boxShadow = "0 8px 20px rgba(0, 0, 0, 0.35)"

      item.stack.forEach((entry, idx) => {
        if (idx > 0) {
          const sep = document.createElement("span")
          sep.textContent = "/"
          sep.style.opacity = "0.5"
          bar.appendChild(sep)
        }
        const isLast = idx === item.stack.length - 1
        const crumbBtn = document.createElement("button")
        crumbBtn.type = "button"
        crumbBtn.textContent = entry.name
        crumbBtn.disabled = isLast
        crumbBtn.style.background = "transparent"
        crumbBtn.style.border = "0"
        crumbBtn.style.padding = "0"
        crumbBtn.style.fontSize = "12px"
        crumbBtn.style.color = isLast ? "#ffffff" : "#38bdf8"
        crumbBtn.style.fontWeight = isLast ? "600" : "400"
        crumbBtn.style.cursor = isLast ? "default" : "pointer"
        if (!isLast) {
          crumbBtn.addEventListener("click", () => {
            void executePublishedMap3dDrillUp(item.slotLayerId, item.root.id, idx)
          })
        }
        bar.appendChild(crumbBtn)
      })

      const backBtn = document.createElement("button")
      backBtn.type = "button"
      backBtn.textContent = "返回上级"
      backBtn.style.marginLeft = "6px"
      backBtn.style.padding = "2px 8px"
      backBtn.style.borderRadius = "999px"
      backBtn.style.border = "1px solid rgba(56, 189, 248, 0.45)"
      backBtn.style.background = "rgba(56, 189, 248, 0.16)"
      backBtn.style.color = "#e0f2fe"
      backBtn.style.fontSize = "11px"
      backBtn.style.cursor = "pointer"
      backBtn.addEventListener("click", () => {
        void executePublishedMap3dDrillUp(item.slotLayerId, item.root.id, item.stack.length - 2)
      })
      bar.appendChild(backBtn)
      map3dBreadcrumbHost.appendChild(bar)
    }
  }

  function renderPublished3dPopups() {
    if (typeof document === "undefined") return
    const parent = activeCanvas.parentElement
    if (!parent) return
    if (active3dPopups.size === 0) {
      if (popupOverlayHost && popupOverlayHost.parentElement) {
        popupOverlayHost.parentElement.removeChild(popupOverlayHost)
      }
      popupOverlayHost = null
      return
    }
    if (!popupOverlayHost) {
      popupOverlayHost = document.createElement("div")
      popupOverlayHost.setAttribute("data-published-3d-popups", "")
      popupOverlayHost.style.position = "absolute"
      popupOverlayHost.style.top = "16px"
      popupOverlayHost.style.right = "16px"
      popupOverlayHost.style.zIndex = "50"
      popupOverlayHost.style.display = "flex"
      popupOverlayHost.style.flexDirection = "column"
      popupOverlayHost.style.gap = "8px"
      popupOverlayHost.style.pointerEvents = "none"
      parent.appendChild(popupOverlayHost)
    }
    popupOverlayHost.replaceChildren()
    for (const popup of active3dPopups.values()) {
      const card = document.createElement("div")
      card.setAttribute("role", "dialog")
      card.setAttribute("data-marker-popup", "")
      card.setAttribute("data-popup-open", "true")
      card.setAttribute("data-node-id", popup.nodeId)
      card.setAttribute("data-popup-mode", popup.mode)
      card.setAttribute("data-panel-uid", popup.panelUid)
      card.className = "marker-popup twin-popup"
      card.style.pointerEvents = "auto"
      card.style.minWidth = `${Math.min(280, Math.max(180, popup.size[0]))}px`
      card.style.maxWidth = "360px"
      card.style.borderRadius = "4px"
      card.style.border = "1px solid rgba(56, 189, 248, 0.5)"
      card.style.background = "rgba(20, 25, 35, 0.95)"
      card.style.color = "#ffffff"
      card.style.padding = "10px 14px"
      card.style.fontSize = "12px"
      card.style.boxShadow = "0 10px 25px rgba(0,0,0,0.35)"

      const header = document.createElement("div")
      header.style.display = "flex"
      header.style.alignItems = "flex-start"
      header.style.justifyContent = "space-between"
      header.style.gap = "8px"

      const titleWrap = document.createElement("div")
      const titleEl = document.createElement("div")
      titleEl.textContent = popup.title
      titleEl.style.fontWeight = "600"
      titleEl.style.fontSize = "13px"
      titleWrap.appendChild(titleEl)
      if (popup.subtitle) {
        const subEl = document.createElement("div")
        subEl.textContent = popup.subtitle
        subEl.style.fontSize = "10px"
        subEl.style.opacity = "0.8"
        titleWrap.appendChild(subEl)
      }
      header.appendChild(titleWrap)

      const closeBtn = document.createElement("button")
      closeBtn.type = "button"
      closeBtn.setAttribute("aria-label", "关闭弹窗")
      closeBtn.textContent = "×"
      closeBtn.style.background = "transparent"
      closeBtn.style.border = "0"
      closeBtn.style.color = "#cbd5e1"
      closeBtn.style.cursor = "pointer"
      closeBtn.style.fontSize = "14px"
      closeBtn.addEventListener("click", () => {
        open3dPopupState.set(popup.panelUid, false)
        active3dPopups.delete(popup.panelUid)
        renderPublished3dPopups()
      })
      header.appendChild(closeBtn)
      card.appendChild(header)

      if (popup.metricText) {
        const metricEl = document.createElement("div")
        metricEl.textContent = popup.metricText
        metricEl.style.marginTop = "6px"
        metricEl.style.color = "#38bdf8"
        metricEl.style.fontWeight = "600"
        metricEl.style.fontSize = "12px"
        card.appendChild(metricEl)
      }
      if (popup.summary) {
        const sumEl = document.createElement("div")
        sumEl.textContent = popup.summary
        sumEl.style.marginTop = "4px"
        sumEl.style.color = "#cbd5e1"
        sumEl.style.fontSize = "11px"
        sumEl.style.lineHeight = "1.4"
        card.appendChild(sumEl)
      }
      if (popup.drillTarget) {
        const dt = popup.drillTarget
        const drillBtn = document.createElement("button")
        drillBtn.type = "button"
        drillBtn.textContent = "下钻下级行政区"
        drillBtn.style.marginTop = "8px"
        drillBtn.style.width = "100%"
        drillBtn.style.padding = "5px 10px"
        drillBtn.style.borderRadius = "4px"
        drillBtn.style.border = "1px solid rgba(56, 189, 248, 0.55)"
        drillBtn.style.background = "rgba(56, 189, 248, 0.18)"
        drillBtn.style.color = "#e0f2fe"
        drillBtn.style.fontSize = "11px"
        drillBtn.style.fontWeight = "500"
        drillBtn.style.cursor = "pointer"
        drillBtn.addEventListener("click", () => {
          void executePublishedMap3dDrillDown(dt.slotLayerId, dt.rootId, dt.regionNodeId)
        })
        card.appendChild(drillBtn)
      }

      popupOverlayHost.appendChild(card)
    }
  }

  function clearPublished3dPopups() {
    active3dPopups.clear()
    open3dPopupState.clear()
    renderPublished3dPopups()
  }

  function controlPublished3dPopup(targetId: string, payload?: string, hintNodeId?: string) {
    const board = boards[currentIndex] ?? boards[0]
    const nodes: TwinSceneNode[] = []
    if (board?.scene.nodes) nodes.push(...board.scene.nodes)
    for (const cuboid of board?.scene.cuboids ?? []) {
      const subNodes = (cuboid as EditableLayer).twinScene?.nodes
      if (Array.isArray(subNodes)) nodes.push(...subNodes)
    }
    const cleanTarget = targetId.trim()
    const cleanHint = (hintNodeId ?? lastActive3dNodeId)?.trim() ?? ""
    const targetNode =
      (cleanTarget
        ? nodes.find((n) => n.id === cleanTarget || n.popup?.panelUid === cleanTarget)
        : undefined) ??
      (cleanHint ? nodes.find((n) => n.id === cleanHint) : undefined) ??
      nodes[0]

    const panelUid =
      targetNode?.popup?.panelUid?.trim() ||
      (cleanTarget && cleanTarget !== "__self__" && cleanTarget !== "__board__" && cleanTarget !== "__scene__"
        ? `__ctrl_popup__:${cleanTarget}`
        : targetNode
          ? `__ctrl_popup__:${targetNode.id}`
          : "__ctrl_popup__:default")

    const mode = (payload ?? "").trim().toLowerCase()
    const currentlyOpen = open3dPopupState.get(panelUid) ?? false
    const openNext =
      mode === "close" || mode === "hide"
        ? false
        : mode === "open" || mode === "show"
          ? true
          : !currentlyOpen
    open3dPopupState.set(panelUid, openNext)

    if (openNext) {
      active3dPopups.set(panelUid, {
        panelUid,
        nodeId: targetNode?.id ?? cleanTarget,
        title: targetNode?.name?.trim() || targetNode?.id || cleanTarget || "3D 详情弹窗",
        ...(targetNode?.kind ? { subtitle: targetNode.kind } : {}),
        mode: targetNode?.popup?.mode ?? "fixed",
        size: targetNode?.popup?.size ?? [280, 160],
      })
    } else {
      active3dPopups.delete(panelUid)
    }
    renderPublished3dPopups()
  }
  // Twin 3D data-binding tween state & bound rows cache
  const twinBindingTweenState: TwinBindingTweenState = new Map()
  let alarmBook: AlarmBook = new Map()
  const alarmProject = project.projectId || project.id || project.publishedSlug || ""
  const recordedAlarms = readAlarmHistory(alarmProject, "published")
  let latestBoundRowsByNode = new Map<string, Row[]>()
  let twinTweenTimer: { kind: "raf" | "timeout"; id: number | ReturnType<typeof setTimeout> } | null = null
  const emittedE8Diagnostics = new Set<string>()
  let host: TwinCanvasHost | undefined
  // Track edge-triggered data-condition rules
  const conditionRuleStates = new Map<string, boolean>()
  // Track last clicked chart element per layer for cancelTrigger toggle
  const lastElementKeyByLayer = new Map<string, string>()
  // Track layers where `layer-click` just fired in the current microtask batch to prevent double `click` rules
  const clickHandledInBatch = new Set<string>()
  const kitClickDeduper = createKitClickDeduper()
  // Active delay timers to clear on board switch / dispose
  const activeDelayTimers = new Set<ReturnType<typeof setTimeout>>()
  const activeCameraDelayTimers = new Set<ReturnType<typeof setTimeout>>()
  const clearPendingCameraDelayTimers = () => {
    for (const timer of activeCameraDelayTimers) {
      clearTimeout(timer)
      activeDelayTimers.delete(timer)
    }
    activeCameraDelayTimers.clear()
  }

  function clearTwinTweenTimer() {
    if (!twinTweenTimer) return
    if (twinTweenTimer.kind === "raf" && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(twinTweenTimer.id as number)
    } else {
      clearTimeout(twinTweenTimer.id as ReturnType<typeof setTimeout>)
    }
    twinTweenTimer = null
  }

  function scheduleTwinTweenTick() {
    if (disposed || twinTweenTimer) return
    const tick = () => {
      twinTweenTimer = null
      if (!disposed && hostReady) {
        recomputeAndSync()
      }
    }
    if (typeof requestAnimationFrame === "function") {
      twinTweenTimer = { kind: "raf", id: requestAnimationFrame(tick) }
    } else {
      twinTweenTimer = { kind: "timeout", id: setTimeout(tick, 16) }
    }
  }

  let iframeBridgeRef: InstalledShanhaibiIframeBridge | null = null
  let remoteChannelRef: ShanhaibiRemoteChannelHandle | null = null
  let luaWorkerHost: LuaScriptWorkerHost | null = null
  let luaExtensionBridge: LuaExtensionBridge | null = null
  let jsExtensionHost: JsExtensionHost | null = null
  const map2dDrillTracker = createMap2dDrillTracker()
  let suppressWatchedOptionSync = false
  let loadedLuaBoardId: string | null = null
  let canvasEngineReady = false
  function resolveBoardOverlayScenes(targetBoard: ProjectBoard): {
    fore: Scene | null | undefined
    back: Scene | null | undefined
  } {
    const fore =
      targetBoard.scene.foreboard === undefined
        ? homeBoard.scene.foreboard
        : targetBoard.scene.foreboard
    const back =
      targetBoard.scene.backboard === undefined
        ? homeBoard.scene.backboard
        : targetBoard.scene.backboard
    return { fore, back }
  }

  function boardStackHasRunScriptInteractions(targetBoard: ProjectBoard): boolean {
    const { fore, back } = resolveBoardOverlayScenes(targetBoard)
    return (
      boardHasRunScriptInteractions(targetBoard.scene) ||
      boardHasRunScriptInteractions(fore) ||
      boardHasRunScriptInteractions(back)
    )
  }

  const projectHasLuaScripts = boards.some((b) => {
    const { fore, back } = resolveBoardOverlayScenes(b)
    return (
      collectLua54ExtensionScriptsFromScenes([b.scene, fore, back]).sources.length > 0 ||
      boardStackHasRunScriptInteractions(b)
    )
  })
  const pendingLuaTelemetry = new Map<string, LuaTelemetrySample>()
  const pushedPublishedBoundRowSigs = new Map<string, string>()
  const prevPublishedLuaDataSigs = new Map<string, string>()
  const MAX_PENDING_LUA_TELEMETRY = 10_000

  function stagePublishedLuaTelemetry(samples: readonly LuaTelemetrySample[]) {
    if (disposed || samples.length === 0) return
    if (luaWorkerHost) {
      for (const sample of samples) {
        luaWorkerHost.pushTelemetry(sample)
      }
      return
    }
    if (!canvasEngineReady && projectHasLuaScripts) {
      for (const sample of samples) {
        const key = `${sample.nodeId}\0${sample.metric}`
        if (!pendingLuaTelemetry.has(key) && pendingLuaTelemetry.size >= MAX_PENDING_LUA_TELEMETRY) {
          continue
        }
        pendingLuaTelemetry.set(key, sample)
      }
    }
  }

  function syncPublishedLuaWorker(targetBoard: ProjectBoard, forceBoot = false) {
    pushedPublishedBoundRowSigs.clear()
    prevPublishedLuaDataSigs.clear()
    const canCreateWorker = typeof Worker !== "undefined" || Boolean(options?.luaWorkerFactory)
    const switchingBoard =
      Boolean(loadedLuaBoardId) && loadedLuaBoardId !== targetBoard.id
    if (switchingBoard && luaExtensionBridge) {
      host?.clearLayerEcharts()
      luaExtensionBridge.notifyLifecyclePhase("destroy")
    }
    if ((!canvasEngineReady && !forceBoot) || disposed || !canCreateWorker) {
      if (!switchingBoard) {
        luaExtensionBridge?.notifyLifecyclePhase("destroy")
      }
      luaExtensionBridge?.dispose()
      luaExtensionBridge = null
      luaWorkerHost?.dispose()
      jsExtensionHost?.dispose()
      jsExtensionHost = null
      luaWorkerHost = null
      loadedLuaBoardId = null
      return
    }
    const { fore, back } = resolveBoardOverlayScenes(targetBoard)
    const { sources: scripts, scriptMeta } = collectLua54ExtensionScriptsFromScenes([
      targetBoard.scene,
      fore,
      back,
    ])
    if (scripts.length === 0 && !forceBoot && !boardStackHasRunScriptInteractions(targetBoard)) {
      jsExtensionHost?.dispose()
      jsExtensionHost = null
      if (luaWorkerHost && luaExtensionBridge && (canvasEngineReady || forceBoot) && !disposed) {
        luaExtensionBridge.syncAll({})
        luaWorkerHost.loadScripts([])
        loadedLuaBoardId = targetBoard.id
        return
      }
      if (!switchingBoard) {
        luaExtensionBridge?.notifyLifecyclePhase("destroy")
      }
      luaExtensionBridge?.dispose()
      luaExtensionBridge = null
      luaWorkerHost?.dispose()
      luaWorkerHost = null
      loadedLuaBoardId = null
      return
    }
    let created = false
    if (!luaWorkerHost) {
      luaWorkerHost = new LuaScriptWorkerHost({
        fixedHz: 5,
        ...(options?.luaWorkerFactory ? { createWorker: options.luaWorkerFactory } : {}),
        getNodeSnapshots: () => {
          const activeB = boards[currentIndex] ?? boards[0]
          const overlay = activeB ? resolveBoardOverlayScenes(activeB) : { fore: null, back: null }
          return collectLuaNodeSnapshotsFromScenes([
            currentState.doc.activeBoard.scene ?? activeB?.scene,
            currentState.doc.foreboard?.scene ?? overlay.fore,
            currentState.doc.backboard?.scene ?? overlay.back,
          ])
        },
        getCanvasHost: () => host,
        onExtensionRpc: (rpc) => {
          luaExtensionBridge?.handleRpc(rpc)
        },
        onAlarm: (alarm) => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("dt:lua-alarm", { detail: alarm }))
          }
        },
        onEmitEvent: (ev) => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(
              new CustomEvent("dt:dev-event", {
                detail: {
                  eventName: ev.eventName,
                  payload: ev.payloadJson,
                  layerId: ev.targetNodeId ?? "__scene__",
                },
              }),
            )
          }
        },
        onLog: (log) => {
          const line = `[publish-lua54:${log.scriptId}] ${log.message}`
          if (log.level === "error") {
            console.error(line)
          } else if (log.level === "warn") {
            console.warn(line)
          } else {
            console.info(line)
          }
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("dt:lua-log", { detail: log }))
          }
          options?.onScriptLog?.(log)
        },
        onError: (err) => {
          console.warn(`[publish-lua54:${err.scriptId}] (${err.errorKind}) ${err.message}`)
          options?.onScriptError?.(new Error(err.message), {
            layerId: "__scene__",
            scriptName: err.scriptId,
          })
        },
      })
      created = true
    }
    if (!luaExtensionBridge) {
      luaExtensionBridge = new LuaExtensionBridge(wrapLuaWorkerHostDispatch(luaWorkerHost), {
        getProjectSnapshot: () => {
          const activeB = boards[currentIndex] ?? boards[0]
          return {
            id: activeB?.id ?? "",
            name: project.name || "山海鲸可视化项目",
            title: project.name || "山海鲸可视化项目",
            currentBoardId: activeB?.id ?? "",
            currentBoardName: activeB?.name ?? "",
            variables: Object.fromEntries(runtimeParams.map((p) => [p.key, p.value])),
          }
        },
        getSceneNodesSnapshot: () => {
          const activeB = boards[currentIndex] ?? boards[0]
          const overlay = activeB ? resolveBoardOverlayScenes(activeB) : { fore: null, back: null }
          const cuboids: EditableLayer[] = []
          for (const sceneEntry of getActiveScenes()) {
            for (const raw of sceneEntry.cuboids) {
              const patched = applyPatchesToLayer(sceneEntry.id, raw)
              cuboids.push(
                patched.chart ? (findBoardLayerWithState(patched.id)?.layer ?? patched) : patched,
              )
            }
          }
          const combinedNodes3d = [
            ...(activeB?.scene.nodes ?? []),
            ...(overlay.fore?.nodes ?? []),
            ...(overlay.back?.nodes ?? []),
          ]
          return buildLuaSceneNodesSnapshot(cuboids, {
            boundRowsByNode: latestBoundRowsByNode,
            nodes3d: combinedNodes3d,
          })
        },
        readLayerOption: (targetId, path) =>
          scriptRegistry.resolveElementByTarget(targetId).getOption(path),
        writeLayerOption: (targetId, path, value) => {
          const el = scriptRegistry.resolveElementByTarget(targetId)
          const prevVal = el.getOption(path)
          suppressWatchedOptionSync = true
          try {
            el.setOption(path, value)
          } finally {
            suppressWatchedOptionSync = false
          }
          luaExtensionBridge?.notifyOptionChanged(targetId, path, value, prevVal)
        },
        setVariable: (varName, val) => {
          updateParamValue(varName, String(val ?? ""))
          recomputeAndSync()
        },
        applyLinkage: (targetId, conditions) => {
          scriptRegistry.adapter.onApplyLinkage?.(
            targetId,
            conditions,
            targetId === "__project__" ? "__script__" : targetId,
          )
        },
        withdrawLinkage: (targetId, names) => {
          scriptRegistry.adapter.onWithdrawLinkage?.(
            targetId,
            targetId === "__project__" ? "__script__" : targetId,
            names,
          )
        },
        applySelection: (targetId, selection) => {
          scriptRegistry.adapter.onApplySelection(
            targetId,
            selection && typeof selection === "object"
              ? (selection as Record<string, unknown>)
              : { value: selection },
            targetId,
          )
        },
        withdrawSelection: (targetId) => {
          scriptRegistry.adapter.onWithdrawSelection(targetId, targetId)
        },
        emitElementEvent: (targetId, eventName, payload) => {
          const resolvedLayerId = targetId || "__board__"
          runCustomEventRules(eventName, payload, resolvedLayerId)
          if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
            window.dispatchEvent(
              new CustomEvent("dt:dev-event", {
                detail: { eventName, payload, layerId: resolvedLayerId, internalDispatched: true },
              }),
            )
          }
        },
        readData: (targetId, path, opts) => {
          const layer = findBoardLayerWithState(targetId)?.layer
          return resolveExtensionDataForLayer(layer, path, opts, latestBoundRowsByNode)
        },
        readFieldData: (targetId, fields, _propNames, opts) => {
          const layer = findBoardLayerWithState(targetId)?.layer
          return resolveExtensionFieldDataForLayer(
            layer,
            fields,
            opts,
            latestBoundRowsByNode,
            currentState.defaultRows,
          )
        },
        readFile: (file, filePath, format) => readExtensionFileContent(file, filePath, format),
        map2dDrillTo: (targetId: string, adcode: string, name?: string) => {
          const found = getUnstrippedLayer(targetId)
          if (found?.layer.category === "map") {
            const prevWc = (found.layer.widgetConfig ?? {}) as PlainRecord
            let rootObj: PlainRecord = {}
            if (typeof prevWc.content === "string" && prevWc.content.trim().startsWith("{")) {
              try {
                const parsed = JSON.parse(prevWc.content) as unknown
                if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                  rootObj = parsed as PlainRecord
                }
              } catch {
                rootObj = {}
              }
            }
            const prevEnv =
              rootObj.__whaleMap2d && typeof rootObj.__whaleMap2d === "object"
                ? (rootObj.__whaleMap2d as PlainRecord)
                : {}
            const env: PlainRecord = { ...prevEnv, activeAdcode: adcode }
            if (typeof name === "string" && name.trim()) {
              env.activeAdcodeName = name.trim()
            } else {
              delete env.activeAdcodeName
            }
            setLayerPatch(found.boardId, targetId, {
              widgetConfig: {
                ...prevWc,
                content: JSON.stringify({ ...rootObj, __whaleMap2d: env }),
              } as EditableLayer["widgetConfig"],
            })
            recomputeAndSync()
          }
          host?.map2dDrillTo(targetId, adcode, name ?? "")
        },
        map2dDrillUp: (targetId: string) => {
          host?.map2dDrillBack(targetId)
        },
        map2dFlyTo: (
          targetId: string,
          lon: number,
          lat: number,
          zoom: number,
          durationMs: number,
        ) => {
          host?.map2dFlyTo(targetId, lon, lat, zoom, durationMs)
        },
        callLayerEcharts: (targetId, method, args) => {
          if (method === "setOption") {
            const found = getUnstrippedLayer(targetId)
            if (found?.layer.chart) {
              const prevChart =
                (found.layer.chart.data.chart as PlainRecord | undefined) ?? {}
              if (prevChart.__echartsOverlayActive !== true) {
                setChartOptionPatch(found.boardId, targetId, { __echartsOverlayActive: true })
                recomputeAndSync()
              }
            }
          }
          host?.callLayerEcharts(targetId, method, args)
        },
        getIframeElement: (targetId) => host?.getIframeElement(targetId) ?? null,
        cloneElement: (targetId, newName) => {
          const found = getUnstrippedLayer(targetId)
          if (!found) return null
          const cloned = buildClonedLayerEntry(found.layer, newName)
          if (found.boardId === "foreboard" || found.boardId === "backboard") {
            const activeB = boards[currentIndex] ?? boards[0]
            const key = found.boardId
            const ownerBoard =
              activeB && activeB.scene[key] !== undefined ? activeB : homeBoard
            const targetOverlay = ownerBoard?.scene[key]
            if (ownerBoard && targetOverlay) {
              ownerBoard.scene = {
                ...ownerBoard.scene,
                [key]: {
                  ...targetOverlay,
                  cuboids: [...(targetOverlay.cuboids ?? []), cloned],
                },
              }
              runtimeDirty = true
              recomputeAndSync()
            }
          } else {
            const b = boards.find((item) => item.id === found.boardId)
            if (b) {
              b.scene = {
                ...b.scene,
                cuboids: [...(b.scene.cuboids ?? []), cloned],
              }
              runtimeDirty = true
              recomputeAndSync()
            }
          }
          return {
            id: cloned.id,
            key: cloned.id,
            name: cloned.name || cloned.id,
            type: cloned.kit?.widgetType ?? cloned.chart?.kind ?? "layer",
            visible: !cloned.hidden,
            options: {},
          }
        },
        removeElement: (targetId) => {
          const found = getUnstrippedLayer(targetId)
          if (!found) return false
          setLayerPatch(found.boardId, targetId, { hidden: true })
          recomputeAndSync()
          return true
        },
        switchBoard: (boardTarget) => selectBoard(boardTarget),
        switchState: (stateId, targetId) =>
          makeInteractionCallbacks(targetId || "__board__").switchState?.(
            stateId || "default",
            targetId,
          ),
      })
    }
    jsExtensionHost?.dispose()
    jsExtensionHost = null
    const luaOnly = scripts.filter((s) => detectScriptLanguage(s.code) !== "js")
    const jsOnly = scripts.filter((s) => detectScriptLanguage(s.code) === "js")
    if (jsOnly.length > 0) {
      jsExtensionHost = new JsExtensionHost({
        adapter: {
          getElement: () => null,
          project: null,
          setProjectParam: (key: string, value: string) => {
            const existing = runtimeParams.find((p) => p.key === key)
            if (existing) existing.value = value
            else runtimeParams.push({ key, value })
          },
          getProjectParam: (key: string) => runtimeParams.find((p) => p.key === key)?.value,
        },
        onLog: (log) => options?.onScriptLog?.({ ...log, timestamp: Date.now() } as Parameters<NonNullable<typeof options.onScriptLog>>[0]),
        onError: (err) => options?.onScriptError?.(new Error(err.message), { layerId: "__scene__", scriptName: err.scriptId }),
      })
      for (const s of jsOnly) jsExtensionHost.loadScript(s.id, s.code, s.targetNodeId)
    }
    luaWorkerHost.loadScripts(luaOnly)
    loadedLuaBoardId = targetBoard.id
    const extScriptIds = Object.values(scriptMeta)
      .filter((m) => m.isExtension)
      .map((m) => m.scriptId)
    luaExtensionBridge.syncAll(scriptMeta)
    if (extScriptIds.length > 0) {
      luaExtensionBridge.startLifecycle(extScriptIds)
    }
    if (latestBoundRowsByNode.size > 0) {
      const initialBoundSamples = collectChangedBoundRowsLuaTelemetry(
        latestBoundRowsByNode,
        pushedPublishedBoundRowSigs,
      )
      for (const sample of initialBoundSamples) {
        luaWorkerHost.pushTelemetry(sample)
      }
    }
    if (pendingLuaTelemetry.size > 0) {
      for (const sample of pendingLuaTelemetry.values()) {
        luaWorkerHost.pushTelemetry(sample)
      }
      pendingLuaTelemetry.clear()
    }
    if (created) {
      luaWorkerHost.start()
    }
  }

  function ensurePublishedLuaBridge(): LuaExtensionBridge | null {
    if (disposed) return null
    if (!luaExtensionBridge) {
      const activeBoard = boards[currentIndex] ?? boards[0]
      if (activeBoard) {
        syncPublishedLuaWorker(activeBoard, true)
      }
    }
    return luaExtensionBridge
  }

  function dispatchPublishedClickToLua(
    triggerPayload?: unknown,
    filterOwnerId?: string,
    skipElementDispatch?: boolean,
  ) {
    const payloadNodeId =
      isPlainRecord(triggerPayload) && typeof triggerPayload.nodeId === "string"
        ? triggerPayload.nodeId
        : ""
    const targetLayerId =
      isPlainRecord(triggerPayload) && typeof triggerPayload.layerId === "string"
        ? triggerPayload.layerId
        : filterOwnerId || ""
    luaWorkerHost?.dispatchEvent({
      ...(payloadNodeId ? { targetNodeId: payloadNodeId } : {}),
      eventName: "click",
      payloadJson: JSON.stringify(triggerPayload ?? {}),
    })
    if (!skipElementDispatch && targetLayerId) {
      luaExtensionBridge?.dispatchElementEvent(targetLayerId, "click", triggerPayload)
    }
  }

  const dispatch3dDtev = createPublished3dDtevDispatcher({
    getSceneContext: (layerId, nodeId) => {
      if (nodeId) lastActive3dNodeId = nodeId
      const board = boards[currentIndex] ?? boards[0]!
      let found = layerId ? getUnstrippedLayer(layerId) : undefined
      const activeBoardScene = getActiveBoardSceneForMap3d(board)
      if (
        !found &&
        nodeId &&
        !(activeBoardScene.nodes ?? []).some((n) => n.id === nodeId) &&
        !(activeBoardScene.cameras ?? []).some((c) => c.id === nodeId)
      ) {
        const embeddedLayer = (activeBoardScene.cuboids ?? []).find((c) => {
          const patched = applyPatchesToLayer(board.id, c)
          return (
            (patched.twinScene?.nodes ?? []).some((n) => n.id === nodeId) ||
            (patched.twinScene?.cameras ?? []).some((cam) => cam.id === nodeId)
          )
        })
        if (embeddedLayer?.id) {
          found = getUnstrippedLayer(embeddedLayer.id)
        }
      }
      const twinScene = found?.layer.twinScene ?? activeBoardScene
      const boundRows = nodeId ? latestBoundRowsByNode.get(nodeId) : undefined
      const layerRows =
        boundRows && boundRows.length > 0
          ? boundRows
          : found
            ? getLayerRows(found.layer, currentState.defaultRows)
            : currentState.defaultRows
      return {
        twinScene,
        unstrippedLayer: found?.layer,
        layerRows,
      }
    },
    runLayerRules: (rules, payload, rows) => {
      runRuleList(rules, payload, currentState.conditionContext, rows)
    },
    runTwinRule: (rule, payload, rows) => {
      runRuleList(
        [rule],
        payload,
        currentState.conditionContext,
        rows && rows.length > 0 ? rows : currentState.defaultRows,
      )
    },
    controlPopup: (targetId, payload) => {
      // Bound 2D layers linked via a 3D node's `popup.panelUid` are projected and
      // dismissed/reopened natively in 3D space by Bevy Plan B; do not unhide them
      // onto the static 2D artboard center.
      const rawUid = targetId.trim()
      const tailUid = rawUid.split(/[/:,]/).pop()?.trim() || rawUid
      if (getUnstrippedLayer(rawUid) || getUnstrippedLayer(tailUid)) return
      makeInteractionCallbacks(targetId).controlPopup?.(targetId, payload)
    },
    onPopupTransition: (transition) => {
      const rawUid = transition.panelUid.trim()
      const tailUid = rawUid.split(/[/:,]/).pop()?.trim() || rawUid
      if (getUnstrippedLayer(rawUid) || getUnstrippedLayer(tailUid)) return
      if (transition.open) {
        const board = boards[currentIndex] ?? boards[0]
        const boardScene = board ? getActiveBoardSceneForMap3d(board) : undefined
        const allNodes = [
          ...(boardScene?.nodes ?? []),
          ...((boardScene?.cuboids ?? []).flatMap((c) => {
            const patched = board ? applyPatchesToLayer(board.id, c) : (c as EditableLayer)
            return patched.twinScene?.nodes ?? []
          })),
        ]
        const node = allNodes.find((n) => n.id === transition.nodeId)
        const embeddedSlot =
          (boardScene?.cuboids ?? []).find((c) => {
            const patched = board ? applyPatchesToLayer(board.id, c) : (c as EditableLayer)
            return (patched.twinScene?.nodes ?? []).some((n) => n.id === transition.nodeId)
          })?.id ?? ""
        const mapMeta = buildMap3dRegionPopupMeta(embeddedSlot, transition.nodeId)
        open3dPopupState.set(transition.panelUid, true)
        active3dPopups.set(transition.panelUid, {
          panelUid: transition.panelUid,
          nodeId: transition.nodeId,
          title: mapMeta.title || node?.name?.trim() || transition.markerKey || transition.nodeId,
          ...(transition.markerKey ? { subtitle: transition.markerKey } : {}),
          ...(mapMeta.metricText ? { metricText: mapMeta.metricText } : {}),
          ...(mapMeta.summary ? { summary: mapMeta.summary } : {}),
          ...(mapMeta.drillTarget ? { drillTarget: mapMeta.drillTarget } : {}),
          mode: transition.mode,
          size: transition.size,
        })
      } else {
        open3dPopupState.set(transition.panelUid, false)
        active3dPopups.delete(transition.panelUid)
      }
      renderPublished3dPopups()
    },
    runClickScripts: (layerId, ev) => {
      dispatchPublishedClickToLua(ev, layerId)
    },
    onEventDispatched: (ev, twinScene) => {
      if (
        ev.type === "objectClicked" ||
        ev.type === "markerClicked" ||
        ev.type === "layerSelected"
      ) {
        iframeBridgeRef?.notifyParent("elementClick", {
          type: ev.type,
          layerId: ev.layerId ?? "",
          nodeId: ev.nodeId ?? "",
          ...("markerId" in ev && ev.markerId ? { markerId: ev.markerId } : {}),
          ...("markerKey" in ev && ev.markerKey ? { markerKey: ev.markerKey } : {}),
        })
      }
      const passParams = resolveTwinSelectionPassParams(twinScene, ev, latestBoundRowsByNode)
      if (passParams.length > 0) {
        for (const p of passParams) {
          updateParamValue(p.key, p.value)
        }
        recomputeAndSync()
      }
    },
  })

  function getLayerPatch(boardId: string, layerId: string): Partial<EditableLayer> | undefined {
    return layerPatchesByBoard.get(boardId)?.get(layerId)
  }

  function setLayerPatch(boardId: string, layerId: string, patch: Partial<EditableLayer>) {
    let boardMap = layerPatchesByBoard.get(boardId)
    if (!boardMap) {
      boardMap = new Map()
      layerPatchesByBoard.set(boardId, boardMap)
    }
    const prev = boardMap.get(layerId) ?? {}
    boardMap.set(layerId, {
      ...prev,
      ...patch,
      ...(patch.widgetConfig || prev.widgetConfig
        ? { widgetConfig: { ...prev.widgetConfig, ...patch.widgetConfig } }
        : {}),
    })
    runtimeDirty = true
  }

  function findRawLayerInBoard(boardId: string, layerId: string): Cuboid | undefined {
    const activeBoard = boards[currentIndex] ?? boards[0]!
    const home = homeBoard
    if (boardId === "foreboard") {
      const fore = activeBoard.scene.foreboard === undefined ? home.scene.foreboard : activeBoard.scene.foreboard
      return fore?.cuboids?.find((l) => l.id === layerId)
    }
    if (boardId === "backboard") {
      const back = activeBoard.scene.backboard === undefined ? home.scene.backboard : activeBoard.scene.backboard
      return back?.cuboids?.find((l) => l.id === layerId)
    }
    const targetBoard = boards.find((b) => b.id === boardId)
    return targetBoard?.scene.cuboids?.find((l) => l.id === layerId)
  }

  function applyPatchesToLayer(boardId: string, rawLayer: Cuboid): EditableLayer {
    const layer = rawLayer as EditableLayer
    const patch = getLayerPatch(boardId, layer.id)
    if (!patch) return layer
    return {
      ...layer,
      ...patch,
      ...(patch.widgetConfig
        ? { widgetConfig: { ...layer.widgetConfig, ...patch.widgetConfig } }
        : {}),
    }
  }

  function setChartOptionPatch(boardId: string, layerId: string, delta: PlainRecord) {
    const raw = findRawLayerInBoard(boardId, layerId)
    if (!raw) return
    const current = applyPatchesToLayer(boardId, raw)
    if (!current.chart) return
    const prevChartData = current.chart.data
    const prevChartOpts = (prevChartData.chart as PlainRecord | undefined) ?? {}
    setLayerPatch(boardId, layerId, {
      chart: {
        ...current.chart,
        data: {
          ...prevChartData,
          chart: { ...prevChartOpts, ...delta },
        },
      },
    })
  }

  function getEffectiveSources(): DataSourceDef[] {
    return runtimeSources.map((ds) => {
      const live = liveSourceCache.get(ds.id)
      return live
        ? {
            ...ds,
            config: {
              ...ds.config,
              cachedData: live.rawPayload,
              lastFetchedAt: live.updatedAt,
              lastError: live.error ?? null,
            },
          }
        : ds
    })
  }

  function getKitOverrides(boardId: string): KitRuntimeOverrides {
    return kitOverridesByBoard.get(boardId) ?? {}
  }

  function setKitOverrides(boardId: string, next: KitRuntimeOverrides) {
    kitOverridesByBoard.set(boardId, next)
    runtimeDirty = true
  }

  function getActiveScenes(): Array<{ id: string; cuboids: Cuboid[] }> {
    const board = boards[currentIndex] ?? boards[0]!
    const home = homeBoard
    const candidates: Array<{ id: string; cuboids: Cuboid[] }> = [
      { id: board.id, cuboids: board.scene.cuboids ?? [] },
    ]
    const fore = board.scene.foreboard === undefined ? home.scene.foreboard : board.scene.foreboard
    const back = board.scene.backboard === undefined ? home.scene.backboard : board.scene.backboard
    if (fore) candidates.push({ id: "foreboard", cuboids: fore.cuboids ?? [] })
    if (back) candidates.push({ id: "backboard", cuboids: back.cuboids ?? [] })
    return candidates
  }

  function getKitResolvedLayersForScene(
    sceneId: string,
    cuboids: readonly Cuboid[],
    stateMode = currentEffectiveStateMode,
    conditionContext?: ReturnType<typeof buildConditionContext>,
    perLayerStates: ReadonlyMap<string, string> = layerStateOverrides,
  ): EditableLayer[] {
    const patched = cuboids.map((l) => applyPatchesToLayer(sceneId, l))
    const overrides = getKitOverrides(sceneId)
    const stateResolved = patched.map((layer) =>
      resolveKitBoardStateForLayer(
        layer,
        perLayerStates.get(layer.id) ?? stateMode,
        overrides,
        conditionContext,
      ),
    )
    return applyKitRuntimeToLayers(stateResolved, overrides)
  }

  function hasOpenOutsideClosablePopup(): boolean {
    for (const sceneEntry of getActiveScenes()) {
      const resolved = getKitResolvedLayersForScene(sceneEntry.id, sceneEntry.cuboids)
      if (
        resolved.some(
          (l) =>
            !l.hidden &&
            l.kit?.widgetType === "widget.group.popup" &&
            l.kit.closeOnOutside !== false,
        )
      ) {
        return true
      }
    }
    return false
  }

  function applyKitClickForBoard(
    targetSceneId: string | null,
    clickedLayerId: string | null,
    clickOpts: KitClickOptions | string = {},
  ): boolean {
    const isOutside = typeof clickOpts === "object" && Boolean(clickOpts.outside)
    const scenes = getActiveScenes()
    const targetScene = targetSceneId ? scenes.find((s) => s.id === targetSceneId) : undefined
    const clickedLayer =
      targetScene && clickedLayerId
        ? targetScene.cuboids.find((l) => l.id === clickedLayerId)
        : undefined
    const shouldHandle = Boolean(clickedLayer?.kit) || hasOpenOutsideClosablePopup()
    if (!shouldHandle) return false

    for (const sceneEntry of scenes) {
      const resolved = getKitResolvedLayersForScene(
        sceneEntry.id,
        sceneEntry.cuboids,
        currentEffectiveStateMode,
        currentState.conditionContext,
      )
      const prevOv = getKitOverrides(sceneEntry.id)
      const nextOv =
        sceneEntry.id === targetSceneId && clickedLayerId && !isOutside
          ? handleKitLayerClick(resolved, clickedLayerId, prevOv, clickOpts)
          : handleKitLayerClick(resolved, null, prevOv, { outside: true })
      setKitOverrides(sceneEntry.id, nextOv)
    }
    recomputeAndSync()
    return true
  }

  function getUnstrippedLayer(layerId: string): { boardId: string; layer: EditableLayer } | undefined {
    for (const c of getActiveScenes()) {
      const resolved = getKitResolvedLayersForScene(c.id, c.cuboids)
      const found = resolved.find((l) => l.id === layerId)
      if (found) {
        return { boardId: c.id, layer: found }
      }
    }
    return undefined
  }

  function findBoardLayerWithState(layerId: string): { boardId: string; layer: EditableLayer } | undefined {
    const found = getUnstrippedLayer(layerId)
    if (!found) return undefined
    const effectiveSources = getEffectiveSources()
    const tablesMap = buildResolvedTablesMap(effectiveSources, liveSourceCache)
    const layerStateMode = layerStateOverrides.get(layerId) ?? currentEffectiveStateMode
    const stateLayer = resolveStateLayer(found.layer, layerStateMode)
    if (!stateLayer.chart) {
      return { boardId: found.boardId, layer: stateLayer }
    }
    const allLayers = getActiveScenes().flatMap((sc) =>
      getKitResolvedLayersForScene(sc.id, sc.cuboids),
    )
    const res = resolveLayerChartState(stateLayer, {
      dataSources: effectiveSources,
      resolvedTablesBySourceId: tablesMap,
      dataConditions: runtimeDataConditions,
      projectParams: runtimeParams,
      linkageSelections,
      allLayers,
    })
    return {
      boardId: found.boardId,
      layer: { ...stateLayer, chart: res.chartState },
    }
  }

  const scriptRegistry = createShanhaibiBoardScriptRegistry({
    getProjectName: () => project.name || "山海鲸可视化项目",
    getProjectVariable: (key) => runtimeParams.find((p) => p.key === key)?.value ?? "",
    setProjectVariable: (key, value) => {
      updateParamValue(key, value)
      recomputeAndSync()
    },
    listLayers: () => {
      const out: EditableLayer[] = []
      for (const sceneEntry of getActiveScenes()) {
        for (const raw of sceneEntry.cuboids) {
          out.push(applyPatchesToLayer(sceneEntry.id, raw))
        }
      }
      return out
    },
    getStandaloneTwinScene: () => {
      const board = boards[currentIndex] ?? boards[0]
      if (!board) return null
      return board.scene.view === "scene" || (board.scene.nodes?.length ?? 0) > 0
        ? board.scene
        : null
    },
    updateTwinScene: (slotId, updater) => {
      const board = boards[currentIndex] ?? boards[0]
      if (!board) return
      if (!slotId || slotId === "__scene__") {
        board.scene = { ...board.scene, ...updater(board.scene) }
        runtimeDirty = true
        recomputeAndSync()
        return
      }
      const found = getUnstrippedLayer(slotId)
      if (found?.layer.twinScene) {
        setLayerPatch(found.boardId, slotId, {
          twinScene: { ...found.layer.twinScene, ...updater(found.layer.twinScene) },
        })
        recomputeAndSync()
      }
    },
    readLayerOption: (targetLayerId, path) => {
      const found = findBoardLayerWithState(targetLayerId)
      if (!found) return undefined
      return readExtendedLayerOption(found.layer, path)
    },
    writeLayerOption: (targetLayerId, pathOrPatch, value) => {
      const found = getUnstrippedLayer(targetLayerId)
      if (!found) return
      const parts = Array.isArray(pathOrPatch)
        ? pathOrPatch.map(String).filter(Boolean)
        : typeof pathOrPatch === "string"
          ? pathOrPatch.replace(/^chart\./, "").split(".").filter(Boolean)
          : null
      if (parts && parts.length === 1 && (parts[0] === "text" || parts[0] === "content")) {
        setLayerPatch(found.boardId, targetLayerId, buildLayerTextPatch(found.layer, String(value ?? "")))
        recomputeAndSync()
        return
      }
      if (parts && parts.length >= 2 && parts[0] === "widgetConfig") {
        const field = parts[1]!
        setLayerPatch(found.boardId, targetLayerId, {
          widgetConfig: { [field]: value } as EditableLayer["widgetConfig"],
        })
        recomputeAndSync()
        return
      }
      if (
        parts &&
        parts.length === 1 &&
        (parts[0] === "opacity" || parts[0] === "hidden" || parts[0] === "rotation")
      ) {
        const topPatch = buildBasicLayerPropPatch(found.layer, parts[0], value)
        if (topPatch) {
          setLayerPatch(found.boardId, targetLayerId, topPatch)
          recomputeAndSync()
          return
        }
      }
      if (parts && parts.length >= 1 && parts[0] === "basic") {
        const basicPatch =
          parts.length === 1 && isPlainRecord(value)
            ? buildBasicLayerPropPatch(found.layer, value)
            : parts.length >= 2
              ? buildBasicLayerPropPatch(found.layer, parts[1]!, value)
              : null
        if (basicPatch) {
          setLayerPatch(found.boardId, targetLayerId, basicPatch)
          recomputeAndSync()
          return
        }
      }
      if (parts && parts.length > 0 && found.layer.chart) {
        const prevChart = ((found.layer.chart.data.chart as PlainRecord | undefined) ?? {})
        const { patchDelta } = applyChartOptionWriteWithAliases(prevChart, parts, value)
        setChartOptionPatch(found.boardId, targetLayerId, patchDelta)
        recomputeAndSync()
      } else if (parts && parts.length > 0 && found.layer.kit) {
        const prevOpts = (found.layer.kit.source?.options as PlainRecord | undefined) ?? {}
        const nextOpts = writeNestedOptionPreservingArrays(prevOpts, parts, value)
        setLayerPatch(found.boardId, targetLayerId, {
          kit: { ...found.layer.kit, source: { ...found.layer.kit.source, options: nextOpts } },
        })
        recomputeAndSync()
      } else if (parts && parts.length > 0) {
        const prevCfg = (found.layer.widgetConfig as PlainRecord | undefined) ?? {}
        const nextCfg = writeNestedOptionPreservingArrays(prevCfg, parts, value)
        setLayerPatch(found.boardId, targetLayerId, {
          widgetConfig: nextCfg as EditableLayer["widgetConfig"],
        })
        recomputeAndSync()
      } else if (!parts && isPlainRecord(pathOrPatch)) {
        if (isPlainRecord(pathOrPatch.basic)) {
          const basicPatch = buildBasicLayerPropPatch(found.layer, pathOrPatch.basic)
          if (basicPatch) {
            setLayerPatch(found.boardId, targetLayerId, basicPatch)
          }
        }
        if (found.layer.chart) {
          const chartEntries = Object.fromEntries(
            Object.entries(pathOrPatch).filter(([k]) => k !== "basic"),
          )
          if (Object.keys(chartEntries).length > 0) {
            setChartOptionPatch(found.boardId, targetLayerId, chartEntries)
          }
        }
        recomputeAndSync()
      }
    },
    readLayerRows: (targetLayerId) => {
      const found = findBoardLayerWithState(targetLayerId)
      const bound = latestBoundRowsByNode.get(targetLayerId)
      if (bound) return structuredClone(bound) as Record<string, unknown>[]
      const rows = (found?.layer.chart?.data as PlainRecord | undefined)?.rows
      return Array.isArray(rows) ? (structuredClone(rows) as Record<string, unknown>[]) : []
    },
    resolveDataSlotRows: (targetLayerId, paths) => {
      const found = findBoardLayerWithState(targetLayerId)
      if (!found) return null
      return {
        rows: resolveDataSlotRowsForLayer(found.layer, paths, latestBoundRowsByNode),
      }
    },
    getMountedInstanceForLayer: (targetLayerId) => {
      const board = boards[currentIndex] ?? boards[0]
      const targetLayer =
        targetLayerId === "__scene__"
          ? undefined
          : getUnstrippedLayer(targetLayerId)?.layer
      const is3dContext =
        targetLayerId === "__scene__" ||
        (targetLayer && isWhaleTwinLayer(targetLayer)) ||
        (board?.scene.view === "scene" &&
          targetLayer &&
          !targetLayer.chart &&
          !targetLayer.control &&
          !targetLayer.media &&
          !targetLayer.kit &&
          !targetLayer.widgetConfig)
      if (!is3dContext) {
        if (targetLayer?.chart) {
          return createLayerEchartsProxy(
            targetLayerId,
            (id, method, args) => host?.callLayerEcharts(id, method, args),
            (id) => {
              const found = getUnstrippedLayer(id)
              if (!found?.layer.chart) return
              const prevChart =
                (found.layer.chart.data.chart as PlainRecord | undefined) ?? {}
              if (prevChart.__echartsOverlayActive === true) return
              setChartOptionPatch(found.boardId, id, { __echartsOverlayActive: true })
              recomputeAndSync()
            },
          )
        }
        return targetLayer?.widgetConfig ?? null
      }
      const twinScene =
        targetLayerId === "__scene__"
          ? board?.scene
          : (targetLayer?.twinScene ?? (board?.scene.view === "scene" ? board.scene : null))
      const hostBridge = {
        setActiveCamera: (cameraId: string) => host?.setActiveCamera(cameraId),
        flyToCameraPreset: (cameraId: string, presetId: string, durationSec: number) =>
          host?.flyToCameraPreset(cameraId, presetId, durationSec),
        setCesiumCameraPose: (
          posX: number,
          posY: number,
          posZ: number,
          targetX: number,
          targetY: number,
          targetZ: number,
        ) => host?.setCesiumCameraPose(posX, posY, posZ, targetX, targetY, targetZ),
      }
      return createMountedCesiumBridge({
        host: hostBridge,
        twinScene,
        onUpdateTwinScene: (patch) => {
          if (targetLayerId === "__scene__" && board) {
            board.scene = { ...board.scene, ...patch }
            runtimeDirty = true
          } else if (targetLayer?.twinScene) {
            const found = getUnstrippedLayer(targetLayerId)
            if (found) {
              setLayerPatch(found.boardId, targetLayerId, {
                twinScene: { ...found.layer.twinScene!, ...patch },
              })
            }
          }
          recomputeAndSync()
        },
      })
    },
    getExtensionInstancesForTarget: () => [],
    onApplySelection: (targetId, selectionRecord) => {
      const activeBoard = boards[currentIndex] ?? boards[0]
      if (!activeBoard || !targetId) return
      const activeSceneEntries = getActiveScenes()
      const boardIdByLayerId = new Map<string, string>()
      const allActiveCuboids: EditableLayer[] = []
      for (const sceneEntry of activeSceneEntries) {
        for (const raw of sceneEntry.cuboids) {
          const patched = applyPatchesToLayer(sceneEntry.id, raw)
          if (patched.id) boardIdByLayerId.set(patched.id, sceneEntry.id)
          allActiveCuboids.push(patched)
        }
      }
      const srcBoardId = boardIdByLayerId.get(targetId) ?? activeBoard.id
      setLayerPatch(srcBoardId, targetId, {
        widgetConfig: { activeSelectionTransfer: selectionRecord } as EditableLayer["widgetConfig"],
      })
      const srcLayer = allActiveCuboids.find((l) => l.id === targetId)
      if (srcLayer) {
        const propagated = propagateSelectionTransfer({
          sourceLayer: srcLayer,
          selection: selectionRecord,
          allLayers: allActiveCuboids,
          dataSources: getEffectiveSources(),
          forceAllowOutgoing: true,
        })
        for (const [recvId, transfer] of propagated.selectionTransferByLayerId) {
          const recvBoardId = boardIdByLayerId.get(recvId) ?? activeBoard.id
          const overrides = getKitOverrides(recvBoardId)
          const tabIdx = propagated.tabIndexByLayerId.get(recvId)
          const rowIdx = propagated.activeRowIndexByLayerId.get(recvId)
          const keyVal = propagated.activeKeyByLayerId.get(recvId)
          const mapFocus = propagated.mapFocusQueryByLayerId.get(recvId)
          setLayerPatch(recvBoardId, recvId, {
            widgetConfig: {
              activeSelectionTransfer:
                mapFocus !== undefined && transfer
                  ? { ...transfer, __mapFocusQuery: mapFocus }
                  : transfer,
              ...(typeof tabIdx === "number" ? { activeOption: tabIdx } : {}),
            } as EditableLayer["widgetConfig"],
          })
          if (typeof tabIdx === "number") {
            overrides.tabByLayerId = { ...overrides.tabByLayerId, [recvId]: tabIdx }
          } else if (tabIdx === null && overrides.tabByLayerId) {
            delete overrides.tabByLayerId[recvId]
          }
          if (rowIdx !== undefined && rowIdx !== null) {
            overrides.activeIndexByLayerId = { ...overrides.activeIndexByLayerId, [recvId]: rowIdx }
          }
          if (keyVal !== undefined && keyVal !== null) {
            overrides.activeKeyByLayerId = { ...overrides.activeKeyByLayerId, [recvId]: keyVal }
          }
          setKitOverrides(recvBoardId, overrides)
        }
      }
      recomputeAndSync()
    },
    onWithdrawSelection: (targetId) => {
      const activeBoard = boards[currentIndex] ?? boards[0]
      if (!activeBoard || !targetId) return
      const activeSceneEntries = getActiveScenes()
      const boardIdByLayerId = new Map<string, string>()
      const allActiveCuboids: EditableLayer[] = []
      for (const sceneEntry of activeSceneEntries) {
        for (const raw of sceneEntry.cuboids) {
          const patched = applyPatchesToLayer(sceneEntry.id, raw)
          if (patched.id) boardIdByLayerId.set(patched.id, sceneEntry.id)
          allActiveCuboids.push(patched)
        }
      }
      const srcBoardId = boardIdByLayerId.get(targetId) ?? activeBoard.id
      setLayerPatch(srcBoardId, targetId, {
        widgetConfig: { activeSelectionTransfer: undefined } as EditableLayer["widgetConfig"],
      })
      const srcLayer = allActiveCuboids.find((l) => l.id === targetId)
      if (srcLayer) {
        const propagated = propagateSelectionTransfer({
          sourceLayer: srcLayer,
          selection: null,
          allLayers: allActiveCuboids,
          forceAllowOutgoing: true,
        })
        for (const recvId of propagated.selectionTransferByLayerId.keys()) {
          const recvBoardId = boardIdByLayerId.get(recvId) ?? activeBoard.id
          const overrides = getKitOverrides(recvBoardId)
          setLayerPatch(recvBoardId, recvId, {
            widgetConfig: { activeSelectionTransfer: undefined } as EditableLayer["widgetConfig"],
          })
          if (overrides.activeIndexByLayerId) delete overrides.activeIndexByLayerId[recvId]
          if (overrides.activeKeyByLayerId) delete overrides.activeKeyByLayerId[recvId]
          if (overrides.tabByLayerId) delete overrides.tabByLayerId[recvId]
          setKitOverrides(recvBoardId, overrides)
        }
      }
      recomputeAndSync()
    },
    onApplyLinkage: (targetId, filter, sourceLayerId) => {
      const conditions = normalizeLinkageConditions(filter)
      if (conditions.length === 0) return
      const effSourceId = sourceLayerId || targetId || "__script__"
      const srcLayer = getUnstrippedLayer(effSourceId)?.layer
      const srcData = (srcLayer?.chart?.data ?? {}) as PlainRecord
      const sourceMode: "local" | "public" =
        srcData.sourceMode === "public" || srcData.dataSourceMode === "public" ? "public" : "local"
      const rowObj: PlainRecord = {}
      for (const cond of conditions) {
        rowObj[cond.name] = cond.value
      }
      linkageSelections = [
        ...linkageSelections.filter((s) => s.sourceLayerId !== effSourceId),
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
      ]
      runtimeDirty = true
      recomputeAndSync()
    },
    onWithdrawLinkage: (targetId, sourceLayerId, names) => {
      const effSourceId = sourceLayerId || targetId || "__script__"
      if (names && names.length > 0) {
        const dropSet = new Set(names)
        linkageSelections = linkageSelections.filter(
          (s) => !(s.sourceLayerId === effSourceId && s.categoryField && dropSet.has(s.categoryField)),
        )
      } else {
        linkageSelections = linkageSelections.filter((s) => s.sourceLayerId !== effSourceId)
      }
      runtimeDirty = true
      recomputeAndSync()
    },
    onEmitCustomEvent: (eventName, payload, sourceLayerId, targetRef) => {
      const emitOwnerId =
        targetRef.kind === "layer"
          ? targetRef.layerId
          : targetRef.kind === "node3d"
            ? targetRef.slotId || sourceLayerId
            : sourceLayerId || "__board__"
      runCustomEventRules(eventName, payload, emitOwnerId)
    },
    onTrigger3dNodeClick: (slotId, nodeId) => {
      host?.select3dNodes(slotId, [nodeId])
      const activeBoard = boards[currentIndex] ?? boards[0]
      const twinDoc = slotId
        ? getUnstrippedLayer(slotId)?.layer.twinScene
        : activeBoard?.scene
      const clickedNode = twinDoc?.nodes?.find((n) => n.id === nodeId)
      const nodeRules = (twinDoc?.interactions ?? []).filter(
        (r) => r.enabled !== false && r.trigger === "click" && r.targetNodeId === nodeId,
      )
      if (clickedNode && nodeRules.length > 0) {
        const layerRules = nodeRules.map((r) =>
          twinInteractionRuleToLayerRule(r, slotId || undefined, twinDoc?.nodes, twinDoc?.cameras),
        )
        const cbs = makeInteractionCallbacks(slotId || "__board__")
        for (const rule of layerRules) {
          executeChartInteractionAction(
            rule,
            {
              layerId: slotId || nodeId,
              seriesIndex: 0,
              dataIndex: 0,
              category: clickedNode.name || nodeId,
              row: { nodeId, name: clickedNode.name },
            },
            cbs,
          )
        }
      }
    },
  })

  function updateParamValue(key: string, value: string) {
    if (!key) return
    const idx = runtimeParams.findIndex((p) => p.key === key)
    if (idx >= 0) {
      if (runtimeParams[idx]!.locked) return
      runtimeParams[idx] = { ...runtimeParams[idx]!, value }
    } else {
      runtimeParams.push({ key, value, type: "string" })
    }
    runtimeDirty = true
    options?.onParamsChange?.(runtimeParams.map((p) => ({ ...p })))
    const paramDict: Record<string, string> = {}
    for (const p of runtimeParams) {
      if (p.key) paramDict[p.key] = String(p.value ?? "")
    }
    host?.setProjectParams(paramDict)
    // DEF-BOARD-44: offline/non-realtime-managed published viewers must re-query ONLY sources
    // that actually reference `{:key}` (never overwriting unrelated static/payload-write buffers).
    if (!options?.realtimeManaged) {
      const escapedKey = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
      const defaultParamRe = new RegExp(`\\{${escapedKey}:[^{}\\r\\n]*\\}`)
      const tokens = [`{:${key}}`, `\${${key}}`, `{{${key}}}`]
      const matchingSources = runtimeSources.filter((ds) => {
        const serialized = JSON.stringify(ds)
        return tokens.some((tok) => serialized.includes(tok)) || defaultParamRe.test(serialized)
      })
      if (matchingSources.length > 0) {
        dataRefreshManager.syncSources(runtimeSources, {
          projectParams: runtimeParams,
          autoRefresh: true,
          playbackOnly: false,
          isPlayback: true,
          requestConcurrency: publishedConcurrencyLimit,
          runInitial: false,
        })
        for (const ds of matchingSources) {
          payloadWrittenSourceIds.delete(ds.id)
          void dataRefreshManager.refreshSource(ds.id)
        }
      }
    }
  }

  function syncCanvasStateDataset(
    boardState: string,
    layerStates: ReadonlyMap<string, string>,
  ) {
    if (!activeCanvas?.dataset) return
    activeCanvas.dataset.effectiveStateMode = boardState
    const nonDefaultLayers: Record<string, string> = {}
    for (const [lid, sid] of layerStates) {
      nonDefaultLayers[lid] = sid
    }
    activeCanvas.dataset.effectiveLayerStates = JSON.stringify(nonDefaultLayers)
  }

  function resolveDocumentForBoard(board: ProjectBoard): {
    doc: TwinDocumentInput
    missingSlotLayerIds: Set<string>
    effectiveStateMode: string
    resolvedLayerStateModes: Map<string, string>
    usePrecompiledWire: boolean
    conditionContext: ReturnType<typeof buildConditionContext>
    defaultRows: Record<string, unknown>[]
    hasActiveTweens: boolean
  } {
    const home = homeBoard
    const effectiveSources = getEffectiveSources()
    const tablesMap = buildResolvedTablesMap(effectiveSources, liveSourceCache)
    const conditionContext = buildConditionContext({
      dataSources: effectiveSources,
      resolvedTablesBySourceId: tablesMap,
      dataConditions: runtimeDataConditions,
      projectParams: runtimeParams,
    })

    const patchedActiveCuboids = (board.scene.cuboids ?? []).map((l) => applyPatchesToLayer(board.id, l))
    const stateConfigsObj = ((projectSettings as PlainRecord).stateConfigs ?? {}) as Record<
      string,
      UnifiedStateConfigEntry
    >
    const allBoardStateOverrides = (
      (projectSettings as PlainRecord).boardStateOverrides ?? {}
    ) as Record<string, BoardStateOverridesMap>

    let effectiveStateMode = manualStateMode
    let defaultStateRows: Record<string, unknown>[] = []
    const activeChartLayer = patchedActiveCuboids.find((l) => Boolean(l.chart))
    if (activeChartLayer?.chart) {
      const cd = activeChartLayer.chart.data as PlainRecord
      if (cd.sourceMode === "public" || cd.dataSourceMode === "public") {
        const rawPubId = typeof cd.publicSourceId === "string" && cd.publicSourceId ? cd.publicSourceId : undefined
        const effSrcId =
          rawPubId && (tablesMap.has(rawPubId) || effectiveSources.some((d) => d.id === rawPubId))
            ? rawPubId
            : effectiveSources[0]?.id
        const ds = effSrcId ? effectiveSources.find((d) => d.id === effSrcId) : undefined
        const tables = effSrcId ? tablesMap.get(effSrcId) : undefined
        const pubTableId = typeof cd.publicTableId === "string" ? cd.publicTableId : undefined
        const table =
          (tables?.length ? findResolvedTableByIdOrName(tables, pubTableId, ds) : undefined) ??
          (ds ? findResolvedTableByIdOrName(resolveStaticSourceTables(ds), pubTableId, ds) : undefined)
        if (table) defaultStateRows = table.rows
      } else if (Array.isArray(cd.rows)) {
        defaultStateRows = cd.rows.filter(isPlainRecord)
      }
    }
    if (defaultStateRows.length === 0 && effectiveSources[0]) {
      defaultStateRows =
        tablesMap.get(effectiveSources[0].id)?.[0]?.rows ??
        resolveStaticSourceTables(effectiveSources[0])[0]?.rows ??
        []
    }

    if (!manualBoardStateActive && !stateConfigsObj[manualStateMode]?.locked) {
      const list = buildAutoSwitchConfigList(runtimeStates, stateConfigsObj)
      effectiveStateMode = evaluateStateConditions(list, defaultStateRows, conditionContext) ?? manualStateMode
    }

    const missing = new Set<string>()
    const linkedMap = new Map<string, number[]>()
    let hasActiveTweens = false
    const nextBoundRowsByNode = new Map<string, Row[]>()
    const nextResolvedLayerStateModes = new Map<string, string>()

    const resolveScene = (sceneId: string, scene: Scene): Scene => {
      const kitResolvedLayers = getKitResolvedLayersForScene(
        sceneId,
        scene.cuboids ?? [],
        effectiveStateMode,
        conditionContext,
        layerStateOverrides,
      )
      const resolvedLayers = kitResolvedLayers.map((layer) => {
        const res = resolveLayerWithStateAndHydration({
          layer,
          boardStateId: effectiveStateMode,
          manualLayerStateId: layerStateOverrides.get(layer.id),
          defaultStateRows,
          dataSources: effectiveSources,
          resolvedTablesBySourceId: tablesMap,
          conditionContext,
          hydrateLayer: (stateLayer) => {
            if (stateLayer.chart) {
              const resolved = resolveLayerChartState(stateLayer, {
                dataSources: effectiveSources,
                resolvedTablesBySourceId: tablesMap,
                dataConditions: runtimeDataConditions,
                projectParams: runtimeParams,
                linkageSelections,
                allLayers: kitResolvedLayers,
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
              ? hydrateKitLayerPublicData(stateLayer, effectiveSources, tablesMap, conditionContext)
              : stateLayer
            if (withKitData.category === "map") {
              const mapCtx = {
                dataSources: effectiveSources,
                resolvedTablesBySourceId: tablesMap,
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
                effectiveSources,
                tablesMap,
              )
              const filteredRows = applyWidgetConfigRowFilter(mapHydrated, rawRows, {
                dataSources: effectiveSources,
                resolvedTablesBySourceId: tablesMap,
                dataConditions: runtimeDataConditions,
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
              kitResolvedLayers,
              effectiveSources,
              tablesMap,
            )
            const hydrated = resolveLinkedTableLayer(withLinkedImg, linkageSelections, kitResolvedLayers)
            const rawRows = extractLayerRowsForStateEval(
              hydrated,
              defaultStateRows,
              effectiveSources,
              tablesMap,
            )
            const { rows: linkageFilteredRows } = filterNonChartRowsByLinkage(
              hydrated,
              rawRows,
              linkageSelections,
              kitResolvedLayers,
            )
            const filteredRows = applyWidgetConfigRowFilter(hydrated, linkageFilteredRows, {
              dataSources: effectiveSources,
              resolvedTablesBySourceId: tablesMap,
              dataConditions: runtimeDataConditions,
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
              dataSources: effectiveSources,
              resolvedTablesBySourceId: tablesMap,
              dataConditions: runtimeDataConditions,
              conditionContext: layerConditionContext,
              layerRows: effectiveRows,
              layerRowsAlreadyFiltered: alreadyFiltered,
            }),
        })
        nextResolvedLayerStateModes.set(layer.id, res.effectiveStateId)
        if (res.missingRequiredSlots) missing.add(layer.id)
        if (res.linked && res.linked.length > 0) linkedMap.set(layer.id, res.linked)
        return res.layer
      })
      const baseBoardSettings = { ...DEFAULT_BOARD_SETTINGS, ...scene.settings }
      const boardView = resolveBoardStateView(
        baseBoardSettings,
        scene.background,
        effectiveStateMode,
        allBoardStateOverrides[sceneId],
      )
      const withLayers: Scene = {
        ...scene,
        ...(boardView.background !== undefined ? { background: boardView.background } : {}),
        ...(sceneId === board.id ? { settings: boardView.settings } : {}),
        cuboids: resolvedLayers,
      }
      const twinRes = resolveSceneWithTwinDataBindings(
        withLayers,
        {
          dataSources: effectiveSources,
          resolvedTablesBySourceId: tablesMap,
          dataConditions: runtimeDataConditions,
          projectParams: runtimeParams,
          linkageSelections,
          allLayers: resolvedLayers,
          alarmEvents: alarmBook.get(sceneId) ?? recoverAlarmEvents(recordedAlarms.get(sceneId), withLayers),
        },
        twinBindingTweenState,
      )
      if (twinRes.alarmEvents.length && twinRes.alarmEvents !== alarmBook.get(sceneId)) {
        alarmBook = new Map(alarmBook).set(sceneId, twinRes.alarmEvents)
        writeAlarmHistory(alarmProject, "published", alarmBook)
      }
      if (twinRes.activeTweens) hasActiveTweens = true
      for (const [k, v] of twinRes.boundRowsByNode) {
        nextBoundRowsByNode.set(k, v)
      }
      for (const diag of twinRes.diagnostics) {
        const diagKey = `${sceneId}:${diag.nodeId}:${diag.field}:${diag.code}:${diag.itemIndex ?? -1}`
        if (!emittedE8Diagnostics.has(diagKey)) {
          emittedE8Diagnostics.add(diagKey)
          if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
            window.dispatchEvent(
              new CustomEvent("dt:plotting-diagnostic", {
                detail: {
                  layerId: sceneId,
                  nodeId: diag.nodeId,
                  code: diag.code === "chineseComma" ? 1 : 2,
                  message: diag.message,
                },
              }),
            )
          }
        }
      }
      return applyTwinNodeStateOverridesToScene(
        twinRes.scene,
        nodeStateOverridesByBoard.get(sceneId),
      )
    }

    const activeBoardScene = getActiveBoardSceneForMap3d(board)
    const resolvedActiveBoard: ProjectBoard = {
      ...board,
      scene: resolveScene(board.id, activeBoardScene),
    }

    const rawFore =
      board.scene.foreboard === undefined ? home.scene.foreboard : board.scene.foreboard
    const rawBack =
      board.scene.backboard === undefined ? home.scene.backboard : board.scene.backboard
    const evalMapNodesForFore =
      resolvedActiveBoard.scene.nodes && resolvedActiveBoard.scene.nodes.length > 0
        ? resolvedActiveBoard.scene.nodes
        : (resolvedActiveBoard.scene.cuboids ?? []).flatMap(
            (c) => (c as EditableLayer).twinScene?.nodes ?? [],
          )
    const syncedRawFore = rawFore
      ? syncShowcaseForeboardWithMap3d(
          rawFore,
          evalMapNodesForFore,
          selectedPublishedMap3dRegion,
        )
      : rawFore
    const resolvedHome: ProjectBoard = {
      ...home,
      scene: {
        ...home.scene,
        ...(syncedRawFore && board.scene.foreboard === undefined
          ? { foreboard: resolveScene("foreboard", syncedRawFore) }
          : {}),
        ...(rawBack && board.scene.backboard === undefined ? { backboard: resolveScene("backboard", rawBack) } : {}),
      },
    }
    if (board.scene.foreboard) {
      resolvedActiveBoard.scene = {
        ...resolvedActiveBoard.scene,
        foreboard: resolveScene(
          "foreboard",
          syncShowcaseForeboardWithMap3d(
            board.scene.foreboard,
            evalMapNodesForFore,
            selectedPublishedMap3dRegion,
          ),
        ),
      }
    }
    if (board.scene.backboard) {
      resolvedActiveBoard.scene = {
        ...resolvedActiveBoard.scene,
        backboard: resolveScene("backboard", board.scene.backboard),
      }
    }

    const baseDoc = publishedDocument(resolvedActiveBoard, resolvedHome)
    const resolvedDisplayMode = resolvePreviewDisplayMode(
      baseDoc.activeBoard.scene,
      baseDoc.activeBoard.settings,
      displayModeOverride,
    )
    const rawActiveSettings = {
      ...baseDoc.activeBoard.settings,
      displayMode: resolvedDisplayMode,
    }
    let activeCuboids = baseDoc.activeBoard.scene.cuboids ?? []
    const hostW = activeCanvas.clientWidth > 0 ? activeCanvas.clientWidth : rawActiveSettings.widthPx
    const hostH = activeCanvas.clientHeight > 0 ? activeCanvas.clientHeight : rawActiveSettings.heightPx
    if (
      rawActiveSettings.layoutMode === "fluid" &&
      rawActiveSettings.displayMode === "responsive" &&
      activeCuboids.length > 0
    ) {
      activeCuboids = applyFluidBoardLayout(activeCuboids, rawActiveSettings, {
        widthPx: hostW,
        heightPx: hostH,
      })
    } else if (rawActiveSettings.layoutMode === "fluid" && activeCuboids.length > 0) {
      activeCuboids = applyFluidBoardLayout(activeCuboids, rawActiveSettings)
    } else if (rawActiveSettings.displayMode === "responsive" && activeCuboids.length > 0) {
      activeCuboids = applyResponsiveBoardLayout(
        activeCuboids,
        rawActiveSettings.widthPx,
        rawActiveSettings.heightPx,
        hostW,
        hostH,
      )
    }
    activeCuboids = applyFluidGroupLayouts(activeCuboids,
      rawActiveSettings.displayMode === "responsive" ? hostW : rawActiveSettings.widthPx,
      rawActiveSettings.displayMode === "responsive" ? hostH : rawActiveSettings.heightPx)
    const activeSettings =
      rawActiveSettings.displayMode === "responsive"
        ? { ...rawActiveSettings, widthPx: hostW, heightPx: hostH }
        : rawActiveSettings

    const adaptOverlayBoard = (
      overlay: TwinBoardInput | null | undefined,
    ): TwinBoardInput | null | undefined => {
      if (!overlay) return overlay
      const rawOverlaySettings = {
        ...DEFAULT_BOARD_SETTINGS,
        ...overlay.settings,
        displayMode: resolvedDisplayMode,
      }
      let cuboids = overlay.scene.cuboids ?? []
      if (
        rawOverlaySettings.layoutMode === "fluid" &&
        rawOverlaySettings.displayMode === "responsive" &&
        cuboids.length > 0
      ) {
        cuboids = applyFluidBoardLayout(cuboids, rawOverlaySettings, {
          widthPx: hostW,
          heightPx: hostH,
        })
      } else if (rawOverlaySettings.layoutMode === "fluid" && cuboids.length > 0) {
        cuboids = applyFluidBoardLayout(cuboids, rawOverlaySettings)
      } else if (rawOverlaySettings.displayMode === "responsive" && cuboids.length > 0) {
        cuboids = applyResponsiveBoardLayout(
          cuboids,
          rawOverlaySettings.widthPx,
          rawOverlaySettings.heightPx,
          hostW,
          hostH,
        )
      }
      cuboids = applyFluidGroupLayouts(cuboids,
        rawOverlaySettings.displayMode === "responsive" ? hostW : rawOverlaySettings.widthPx,
        rawOverlaySettings.displayMode === "responsive" ? hostH : rawOverlaySettings.heightPx)
      const nextSettings =
        rawOverlaySettings.displayMode === "responsive"
          ? { ...rawOverlaySettings, widthPx: hostW, heightPx: hostH }
          : rawOverlaySettings
      if (cuboids === overlay.scene.cuboids && sameBoardSettingsShallow(overlay.settings, nextSettings)) {
        return overlay
      }
      return {
        ...overlay,
        scene: cuboids !== overlay.scene.cuboids ? { ...overlay.scene, cuboids } : overlay.scene,
        settings: nextSettings,
      }
    }

    const doc: TwinDocumentInput = stripDocNonMediaInteractions({
      ...baseDoc,
      activeBoard: {
        ...baseDoc.activeBoard,
        scene:
          activeCuboids !== baseDoc.activeBoard.scene.cuboids
            ? { ...baseDoc.activeBoard.scene, cuboids: activeCuboids }
            : baseDoc.activeBoard.scene,
        settings: activeSettings,
      },
      foreboard: adaptOverlayBoard(baseDoc.foreboard),
      backboard: adaptOverlayBoard(baseDoc.backboard),
      theme: projectTheme,
      conditionContext,
      linkedByLayer: linkedMap.size === 0 ? (EMPTY_PUBLISHED_LINKED_MAP as Map<string, number[]>) : linkedMap,
    })

    const sceneHasDynamicMap3d = (sc: Scene | undefined | null): boolean => {
      if (!sc) return false
      const checkNodes = (ns: readonly TwinSceneNode[] | undefined): boolean =>
        Boolean(
          ns?.some(
            (n) =>
              isMap3dRootNode(n) &&
              Boolean(
                n.props?.regionVizBarsEnabled ||
                  n.props?.regionVizFlylinesEnabled ||
                  n.props?.regionVizRipplesEnabled ||
                  n.props?.map3dPoiEnabled ||
                  n.props?.map3dHeatmapEnabled ||
                  n.props?.regionVizHoloBaseEnabled ||
                  n.props?.regionVizBorderFlowEnabled ||
                  n.props?.regionTourEnabled ||
                  n.props?.controlValueChoroplethEnabled ||
                  (typeof n.props?.controlValueLiftMax === "number" && n.props.controlValueLiftMax > 0) ||
                  (typeof n.props?.ownDataJson === "string" && n.props.ownDataJson.trim().length > 2),
              ),
          ),
        )
      if (checkNodes(sc.nodes)) return true
      return (sc.cuboids ?? []).some((c) => checkNodes((c as EditableLayer).twinScene?.nodes))
    }

    const staticWire = project.wires?.get(board.id)
    const hasStaticWire = Boolean(staticWire && staticWire.snapshot.byteLength > 0)
    // A precompiled DTCD contains the saved geometry, not runtime flow reflow.
    const needsFlowLayout = [doc.activeBoard, doc.foreboard, doc.backboard].some((item) =>
      Boolean(item && (item.settings?.layoutMode === "fluid" || hasFluidGroupLayouts(item.scene.cuboids ?? []))),
    )
    const hasDynamicMetadata =
      runtimeDirty ||
      needsFlowLayout ||
      map3dBoardSceneOverrides.has(board.id) ||
      sceneHasDynamicMap3d(activeBoardScene) ||
      projectTheme === "light" ||
      effectiveSources.length > 0 ||
      runtimeDataConditions.length > 0 ||
      runtimeStates.length > 1 ||
      effectiveStateMode !== "default" ||
      layerStateOverrides.size > 0 ||
      nodeStateOverridesByBoard.size > 0 ||
      Array.from(nextResolvedLayerStateModes.values()).some((sid) => sid !== "default") ||
      linkageSelections.length > 0 ||
      missing.size > 0 ||
      Boolean(displayModeOverride) ||
      resolvedDisplayMode !== baseDoc.activeBoard.settings.displayMode ||
      rawActiveSettings.displayMode === "responsive" ||
      boardHasRowCarousel(board.scene) ||
      boardHasRowCarousel(rawFore) ||
      boardHasRowCarousel(rawBack) ||
      boardHasEnabledScripts(board.scene) ||
      boardHasEnabledScripts(rawFore) ||
      boardHasEnabledScripts(rawBack) ||
      boardHasKitTabPanels(board.scene) ||
      boardHasKitTabPanels(rawFore) ||
      boardHasKitTabPanels(rawBack) ||
      boardHasTwinBindings(board.scene) ||
      boardHasTwinBindings(rawFore) ||
      boardHasTwinBindings(rawBack)

    latestBoundRowsByNode = nextBoundRowsByNode
    if (luaWorkerHost || (!canvasEngineReady && projectHasLuaScripts)) {
      const boundSamples = collectChangedBoundRowsLuaTelemetry(
        nextBoundRowsByNode,
        pushedPublishedBoundRowSigs,
      )
      if (boundSamples.length > 0) {
        stagePublishedLuaTelemetry(boundSamples)
      }
    }
    if (luaExtensionBridge) {
      for (const [nodeId, rows] of nextBoundRowsByNode.entries()) {
        const sig = JSON.stringify(rows)
        if (prevPublishedLuaDataSigs.get(nodeId) !== sig) {
          prevPublishedLuaDataSigs.set(nodeId, sig)
          luaExtensionBridge.notifyDataChanged(nodeId, rows, rows)
        }
      }
    }

    return {
      doc,
      missingSlotLayerIds: missing,
      effectiveStateMode,
      resolvedLayerStateModes: nextResolvedLayerStateModes,
      usePrecompiledWire: hasStaticWire && !hasDynamicMetadata,
      conditionContext,
      defaultRows: defaultStateRows,
      hasActiveTweens,
    }
  }

  let hostReady = false
  let currentState = (() => {
    const board = boards[currentIndex] ?? boards[0]!
    const resolved = resolveDocumentForBoard(board)
    currentEffectiveStateMode = resolved.effectiveStateMode
    currentResolvedLayerStateModes = resolved.resolvedLayerStateModes
    syncCanvasStateDataset(currentEffectiveStateMode, currentResolvedLayerStateModes)
    currentMissingSlotLayerIds = resolved.missingSlotLayerIds
    return {
      board,
      doc: resolved.doc,
      settings: resolved.doc.activeBoard.settings ?? DEFAULT_BOARD_SETTINGS,
      wire: resolved.usePrecompiledWire ? project.wires?.get(board.id) : undefined,
      conditionContext: resolved.conditionContext,
      defaultRows: resolved.defaultRows,
    }
  })()

  function isConditionMatched(
    conditionId: string | undefined,
    layerRows: Record<string, unknown>[],
    conditionContext: ReturnType<typeof buildConditionContext>,
  ): boolean {
    if (!conditionId) return true
    const condDef = runtimeDataConditions.find((c) => c.id === conditionId)
    if (!condDef) return false
    return evaluateDataCondition(condDef, layerRows, conditionContext).matched
  }

  function makeInteractionCallbacks(
    sourceLayerId: string,
    ruleContext?: { rule: InteractionRule; event: ChartElementEventPayload },
  ): ChartInteractionCallbacks {
    return {
      switchState: (stateId, targetLayerId) => {
        const nextState = stateId || "default"
        if (targetLayerId && targetLayerId !== "__board__" && targetLayerId !== "__scene__") {
          if (targetLayerId.includes("::")) {
            const sepIdx = targetLayerId.indexOf("::")
            const rawSlot = targetLayerId.slice(0, sepIdx).trim()
            const nodeId = targetLayerId.slice(sepIdx + 2).trim()
            const slotId =
              rawSlot === "__self__"
                ? sourceLayerId !== "__board__" && sourceLayerId !== "__scene__"
                  ? sourceLayerId
                  : ""
                : rawSlot === "__board__" || rawSlot === "__scene__"
                  ? ""
                  : rawSlot
            if (nodeId && nodeId !== "__scene__" && nodeId !== "__all__" && nodeId !== "*") {
              if (host?.switchNodeState(slotId, nodeId, nextState)) {
                const activeBId = (boards[currentIndex] ?? boards[0])?.id ?? ""
                if (activeBId) {
                  recordPublishedNodeStateOverride(activeBId, slotId, nodeId, nextState)
                }
              }
              return
            }
          }
          const found = getUnstrippedLayer(targetLayerId)
          if (!found) {
            if (targetLayerId !== "__all__" && targetLayerId !== "*") {
              const slotId =
                sourceLayerId && sourceLayerId !== "__board__" && sourceLayerId !== "__scene__"
                  ? sourceLayerId
                  : ""
              if (host?.switchNodeState(slotId, targetLayerId, nextState)) {
                const activeBId = (boards[currentIndex] ?? boards[0])?.id ?? ""
                if (activeBId) {
                  recordPublishedNodeStateOverride(activeBId, slotId, targetLayerId, nextState)
                }
                return
              }
            }
            return
          }
          if (found.layer.kit) {
            const source = found.layer.kit.source
            const hasDefaultUid =
              Boolean(source.statesOptions?.default) ||
              Boolean(source.states?.some((s) => s.uid === "default"))
            const normalizedStateId =
              stateId === "default" && !hasDefaultUid ? "" : (stateId ?? "")
            const prevOv = getKitOverrides(found.boardId)
            setKitOverrides(found.boardId, {
              ...prevOv,
              stateByLayerId: {
                ...prevOv.stateByLayerId,
                [targetLayerId]: normalizedStateId,
              },
            })
          }
          layerStateOverrides.set(targetLayerId, nextState)
          runtimeDirty = true
          recomputeAndSync()
          return
        }
        layerStateOverrides.clear()
        manualStateMode = nextState
        manualBoardStateActive = nextState !== "default"
        runtimeDirty = true
        recomputeAndSync()
      },
      getLayer: (targetId) => {
        const direct = findBoardLayerWithState(targetId)?.layer
        if (direct) return direct
        const activeBoard = boards[currentIndex] ?? boards[0]
        if (!activeBoard) return undefined
        const layers = (activeBoard.scene.cuboids ?? []).map(raw => applyPatchesToLayer(activeBoard.id, raw))
        const hit = findInteractionNode(layers, targetId, activeBoard.scene.nodes)
        return hit ? { id: targetId, hidden: hit.node.visible === false } as EditableLayer : undefined
      },
      updateLayer: (targetId, patch) => {
        let mutated = false
        const found = getUnstrippedLayer(targetId)
        if (found) {
          setLayerPatch(found.boardId, targetId, patch)
          if (patch.hidden !== undefined) {
            syncLayerVisibilityLifecycle(found.boardId, targetId, patch.hidden)
          }
          mutated = true
        }
        if (!found && patch.hidden !== undefined) {
          const activeBoard = boards[currentIndex] ?? boards[0]
          if (!activeBoard) return
          const layers = (activeBoard.scene.cuboids ?? []).map(raw => applyPatchesToLayer(activeBoard.id, raw))
          const hit = findInteractionNode(layers, targetId, activeBoard.scene.nodes)
          if (!hit) return
          const update = (n: TwinSceneNode) => n === hit.node ? { ...n, visible: !patch.hidden } : n
          const layer = layers.find(l => l.id === hit.slotId)
          if (layer?.twinScene?.nodes) {
            setLayerPatch(activeBoard.id, layer.id, {
              twinScene: { ...layer.twinScene, nodes: layer.twinScene.nodes.map(update) },
            })
            mutated = true
          } else if (!hit.slotId && activeBoard.scene.nodes) {
            activeBoard.scene = { ...activeBoard.scene, nodes: activeBoard.scene.nodes.map(update) }
            runtimeDirty = true
            mutated = true
          }
        }
        if (mutated) {
          recomputeAndSync()
        }
      },
      navigateBoard: (boardId) => {
        selectBoard(boardId)
      },
      refreshData: (sourceId) => {
        if (sourceId) {
          payloadWrittenSourceIds.delete(sourceId)
          void dataRefreshManager.refreshSource(sourceId)
        } else {
          payloadWrittenSourceIds.clear()
          void dataRefreshManager.refreshAll()
        }
      },
      updateParam: (key, value) => {
        updateParamValue(key, value)
        recomputeAndSync()
      },
      getProjectParams: () =>
        Object.fromEntries(
          runtimeParams.filter((p) => p.key).map((p) => [p.key, String(p.value ?? "")]),
        ),
      payloadWrite: (sourceId, payload) => {
        if (!sourceId) return
        const target = runtimeSources.find((ds) => ds.id === sourceId || ds.name === sourceId)
        if (!target) return
        let parsedPayload: unknown = payload
        if (typeof payload === "string") {
          try {
            parsedPayload = JSON.parse(payload)
          } catch {
            // keep raw string if not JSON
          }
        }
        const sampleJson = typeof payload === "string" ? payload : JSON.stringify(payload)
        runtimeSources = runtimeSources.map((ds) =>
          ds.id === target.id
            ? { ...ds, sampleJson, config: { ...ds.config, cachedData: parsedPayload } }
            : ds,
        )
        const tables = parsePayloadToTables(parsedPayload, target)
        payloadWrittenSourceIds.add(target.id)
        liveSourceCache.set(target.id, {
          sourceId: target.id,
          tables,
          rawPayload: parsedPayload,
          rawText: sampleJson,
          elapsedMs: 0,
          logs: [],
          updatedAt: new Date().toISOString(),
        })
        runtimeDirty = true
        recomputeAndSync()
      },
      clearPayload: (sourceId) => {
        if (!sourceId) return
        const target = runtimeSources.find((ds) => ds.id === sourceId || ds.name === sourceId)
        if (!target) return
        runtimeSources = runtimeSources.map((ds) =>
          ds.id === target.id
            ? { ...ds, sampleJson: "[]", config: { ...ds.config, cachedData: [] } }
            : ds,
        )
        payloadWrittenSourceIds.add(target.id)
        liveSourceCache.set(target.id, {
          sourceId: target.id,
          tables: [],
          rawPayload: [],
          rawText: "[]",
          elapsedMs: 0,
          logs: [],
          updatedAt: new Date().toISOString(),
        })
        runtimeDirty = true
        recomputeAndSync()
      },
      controlPopup: (targetId, payload) => {
        const found = targetId ? getUnstrippedLayer(targetId) : undefined
        if (!found || isWhaleTwinLayer(found.layer) || Boolean(found.layer.twinScene)) {
          controlPublished3dPopup(found ? "" : targetId, payload)
          return
        }
        const mode = (payload ?? "").trim().toLowerCase()
        if (found.layer.kit?.widgetType === "widget.group.popup") {
          const prevOv = getKitOverrides(found.boardId)
          const currentlyOpen =
            prevOv.popupOpenByLayerId?.[targetId] ??
            found.layer.kit.popupOpen ??
            !found.layer.hidden
          const openNext =
            mode === "close" || mode === "hide"
              ? false
              : mode === "open" || mode === "show"
                ? true
                : !currentlyOpen
          setKitOverrides(found.boardId, {
            ...prevOv,
            popupOpenByLayerId: { ...prevOv.popupOpenByLayerId, [targetId]: openNext },
            hiddenByLayerId: { ...prevOv.hiddenByLayerId, [targetId]: !openNext },
          })
          recomputeAndSync()
          return
        }
        const nextHidden =
          mode === "close" || mode === "hide"
            ? true
            : mode === "open" || mode === "show"
              ? false
              : !(found.layer.hidden === true)
        setLayerPatch(found.boardId, targetId, { hidden: nextHidden })
        if (!nextHidden) {
          const boardCuboids = (getActiveScenes().find((s) => s.id === found.boardId)?.cuboids ?? []) as EditableLayer[]
          for (const dId of collectPopupRevealDescendantIds(boardCuboids, targetId)) {
            setLayerPatch(found.boardId, dId, { hidden: false })
          }
        }
        recomputeAndSync()
      },
      controlCarousel: (targetId, payload) => {
        const mode = (payload ?? "").trim().toLowerCase()
        const found =
          targetId && targetId !== "__board__" && targetId !== "__self__"
            ? getUnstrippedLayer(targetId)
            : undefined
        if (found?.layer.chart) {
          const dataObj = found.layer.chart.data as PlainRecord
          const nextCarousel =
            mode === "stop" || mode === "pause"
              ? false
              : mode === "start" || mode === "play"
                ? true
                : !(dataObj.tBarRowCarousel === true)
          setLayerPatch(found.boardId, targetId, {
            chart: {
              ...found.layer.chart,
              data: { ...found.layer.chart.data, tBarRowCarousel: nextCarousel },
            },
          })
          recomputeAndSync()
          return
        }
        if (mode === "next" || mode === "下一张") {
          if (boards.length > 1) selectBoardByIndex(currentIndex + 1)
          return
        }
        if (mode === "prev" || mode === "previous" || mode === "上一张") {
          if (boards.length > 1) selectBoardByIndex(currentIndex - 1)
          return
        }
        const nextPlaying =
          mode === "stop" || mode === "pause"
            ? false
            : mode === "start" || mode === "play"
              ? true
              : !carouselPlaying
        setCarouselPlaying(nextPlaying)
      },
      widgetCustom: (targetId, payload) => {
        const resolvedId = !targetId || targetId === "__self__" ? sourceLayerId : targetId
        const found = getUnstrippedLayer(resolvedId)
        if (payload?.startsWith("switchTab:") && found?.layer.kit) {
          const labels = kitTabLabels(found.layer.kit.source)
          const prevOv = getKitOverrides(found.boardId)
          const curIdx = prevOv.tabByLayerId?.[resolvedId] ?? found.layer.kit.activeTabIndex ?? 0
          const arg = payload.slice("switchTab:".length)
          const count = Math.max(1, labels.length)
          const parsedArg = Number(arg)
          const nextIdx =
            arg === "next"
              ? (curIdx + 1) % count
              : arg === "previous" || arg === "prev"
                ? (curIdx - 1 + count) % count
                : Number.isFinite(parsedArg)
                  ? Math.max(0, Math.min(count - 1, Math.floor(parsedArg)))
                  : 0
          setKitOverrides(found.boardId, {
            ...prevOv,
            tabByLayerId: { ...prevOv.tabByLayerId, [resolvedId]: nextIdx },
          })
          recomputeAndSync()
          return
        }
        if (payload?.startsWith("selectItem:") && found?.layer.kit) {
          const arg = payload.slice("selectItem:".length)
          const idx = Math.max(0, Math.floor(Number(arg) || 0))
          const prevOv = getKitOverrides(found.boardId)
          setKitOverrides(found.boardId, {
            ...prevOv,
            activeIndexByLayerId: { ...prevOv.activeIndexByLayerId, [resolvedId]: idx },
          })
          recomputeAndSync()
          return
        }
        if (
          payload === "openPopup"
          || payload === "closePopup"
          || payload === "hide-popup"
          || payload === "toggle-popup"
        ) {
          const popupMode =
            payload === "openPopup"
              ? "open"
              : payload === "toggle-popup"
                ? "toggle"
                : "close"
          makeInteractionCallbacks(sourceLayerId).controlPopup?.(resolvedId, popupMode)
          return
        }
        if (
          found?.layer.chart &&
          (payload === "playChart" || ruleContext?.rule.id === "chart-play")
        ) {
          const opts = (found.layer.chart.data.chart ?? {}) as PlainRecord
          const rev = Number(opts.racingPlayRevision ?? 0) + 1
          setLayerPatch(found.boardId, resolvedId, {
            chart: {
              ...found.layer.chart,
              data: {
                ...found.layer.chart.data,
                chart: { ...opts, playAnimation: true, racingPlayRevision: rev },
              },
            },
          })
          recomputeAndSync()
        }
        luaExtensionBridge?.dispatchElementEvent(resolvedId, "custom", {
          targetId: resolvedId,
          payload,
          event: ruleContext?.event,
        })
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(
            new CustomEvent("dt:widget-custom", {
              detail: { targetId: resolvedId, payload, event: ruleContext?.event },
            }),
          )
        }
      },
      runScript: (code, event, rule) => {
        if (!code?.trim()) return
        ensurePublishedLuaBridge()?.runInlineScript(code, {
          targetId: event.layerId || sourceLayerId,
          event,
          rule,
        })
      },
      fullscreenControl: (payload) => {
        if (options?.onFullscreenControl) {
          options.onFullscreenControl(payload)
          return
        }
        if (typeof document !== "undefined") {
          const mode = (payload ?? "").trim().toLowerCase()
          const targetEl = activeCanvas.parentElement ?? document.documentElement
          if (mode === "exit" && document.fullscreenElement) {
            void document.exitFullscreen?.().catch(() => {})
          } else if (mode === "enter" && !document.fullscreenElement) {
            void targetEl?.requestFullscreen?.().catch(() => {})
          } else if (document.fullscreenElement) {
            void document.exitFullscreen?.().catch(() => {})
          } else {
            void targetEl?.requestFullscreen?.().catch(() => {})
          }
        }
      },
      guestLogout: () => {
        if (typeof window !== "undefined") {
          try {
            window.localStorage.removeItem("dt:guest-session")
            window.sessionStorage.removeItem("dt:guest-session")
          } catch {
            // ignore storage errors
          }
          window.dispatchEvent(new CustomEvent("dt:guest-logout", { detail: { internalDispatched: true } }))
        }
        options?.onGuestLogout?.()
      },
      emitEvent: (eventName, payload) => {
        dispatchInteractionEvent(eventName, payload, sourceLayerId)
      },
      triggerDevEvent: (eventName, payload, layerId, implicitSelf) => {
        dispatchDevEvent(eventName, payload, layerId || sourceLayerId, implicitSelf)
      },
      selectMarker: (slotId, markerId) => {
        const resolvedSlotId =
          slotId ||
          (sourceLayerId &&
          sourceLayerId !== "__board__" &&
          sourceLayerId !== "__scene__" &&
          getUnstrippedLayer(sourceLayerId)?.layer.twinScene
            ? sourceLayerId
            : "")
        host?.selectMarker(resolvedSlotId, markerId)
      },
      deselectMarker: (slotId, markerId) => {
        const resolvedSlotId =
          slotId ||
          (sourceLayerId &&
          sourceLayerId !== "__board__" &&
          sourceLayerId !== "__scene__" &&
          getUnstrippedLayer(sourceLayerId)?.layer.twinScene
            ? sourceLayerId
            : "")
        host?.deselectMarker(resolvedSlotId, markerId)
      },
      switchMarkerView: (slotId, markerId, durationSec) => {
        const resolvedSlotId =
          slotId ||
          (sourceLayerId &&
          sourceLayerId !== "__board__" &&
          sourceLayerId !== "__scene__" &&
          getUnstrippedLayer(sourceLayerId)?.layer.twinScene
            ? sourceLayerId
            : "")
        host?.focusMarkerView(resolvedSlotId, markerId, durationSec)
      },
      focusObjectView: (slotId, nodeId, durationSec) => {
        const resolvedSlotId =
          slotId ||
          (sourceLayerId &&
          sourceLayerId !== "__board__" &&
          sourceLayerId !== "__scene__" &&
          getUnstrippedLayer(sourceLayerId)?.layer.twinScene
            ? sourceLayerId
            : "")
        host?.focusMarkerView(resolvedSlotId, nodeId, durationSec ?? 0.8)
      },
      switchCamera: (cameraId, presetId, durationSec, easing) => {
        if (presetId) {
          const activeBoard = boards[currentIndex] ?? boards[0]
          if (activeBoard) {
            const topSynced = syncCamerasFast3dSnapshotForPreset(
              activeBoard.scene.cameras,
              cameraId,
              presetId,
            )
            if (topSynced) {
              activeBoard.scene = { ...activeBoard.scene, cameras: topSynced }
              runtimeDirty = true
            }
            for (const rawL of activeBoard.scene.cuboids ?? []) {
              const curL = applyPatchesToLayer(activeBoard.id, rawL)
              if (!curL.twinScene?.cameras?.length) continue
              const subSynced = syncCamerasFast3dSnapshotForPreset(
                curL.twinScene.cameras,
                cameraId,
                presetId,
              )
              if (subSynced) {
                setLayerPatch(activeBoard.id, curL.id, {
                  twinScene: { ...curL.twinScene, cameras: subSynced },
                })
              }
            }
            if (runtimeDirty) recomputeAndSync()
          }
          host?.flyToCameraPreset(cameraId, presetId, durationSec ?? 1.0, easing)
        } else if (cameraId) {
          host?.setActiveCamera(cameraId)
        }
      },
      triggerTwin3dFx: (action, rule) => {
        applyPublishedTwin3dFx(action, rule, sourceLayerId)
      },
    }
  }

  function applyPublishedTwin3dFx(
    action: Twin3dFxAction,
    rule: Pick<InteractionRule, "target" | "actionPayload">,
    sourceLayerId = "",
  ) {
    const activeBoard = boards[currentIndex] ?? boards[0]
    if (!activeBoard) return
    const patchedScene = {
      ...activeBoard.scene,
      cuboids: (activeBoard.scene.cuboids ?? []).map((raw) =>
        applyPatchesToLayer(activeBoard.id, raw),
      ),
    }
    const fxRes = applyTwin3dFxActionToBoardScene(patchedScene, action, rule, sourceLayerId)
    if (!fxRes.changed) return
    if (fxRes.slotId) {
      for (const [index, layer] of (fxRes.scene.cuboids ?? []).entries()) {
        if (layer !== patchedScene.cuboids?.[index] && layer.id && layer.twinScene) {
          setLayerPatch(activeBoard.id, layer.id, { twinScene: layer.twinScene })
        }
      }
      recomputeAndSync()
    } else if (fxRes.scene.nodes) {
      activeBoard.scene = { ...activeBoard.scene, nodes: fxRes.scene.nodes }
      runtimeDirty = true
      recomputeAndSync()
    }
  }

  function runRuleList(
    rules: readonly InteractionRule[],
    eventPayload: ChartElementEventPayload,
    conditionContext: ReturnType<typeof buildConditionContext>,
    layerRows: Record<string, unknown>[],
    cancelled = false,
  ) {
    const gated = rules.filter((rule) => {
      if (!rule || !rule.enabled) return false
      if (rule.trigger !== "data-condition" && rule.dataConditionId) {
        return isConditionMatched(rule.dataConditionId, layerRows, conditionContext)
      }
      return true
    })
    if (gated.length === 0) return

    if (gated.some(rule => rule.action === VIEW_ACTION && rule.order === "sequential" &&
      rule.actionPayload?.startsWith('{"stationTour":'))) {
      clearPendingCameraDelayTimers()
    }
    const capturedEpoch = boardEpoch

    const runSingle = (rule: InteractionRule) => {
      if (disposed || capturedEpoch !== boardEpoch) return
      if (rule.action === VIEW_ACTION) {
        const found = getUnstrippedLayer(rule.target)
        if (!found) return
        const slot = applyPatchesToLayer(found.boardId, found.layer)
        const view = sceneViewForRule([slot], rule)
        if (!view || !slot.twinScene) return
        setLayerPatch(found.boardId, slot.id, {
          twinScene: { ...slot.twinScene, nodes: applyViewNodes(slot.twinScene.nodes ?? [], view) },
        })
        const ids = new Set(getActiveScenes().find(b => b.id === found.boardId)?.cuboids.map(l => l.id))
        for (const panel of view.panels) {
          if (ids.has(panel.id)) setLayerPatch(found.boardId, panel.id, { hidden: !panel.visible })
        }
        recomputeAndSync()
        if (view.camera) {
          const { cameraId, presetId, durationSec, easing } = view.camera
          makeInteractionCallbacks(eventPayload.layerId, { rule, event: eventPayload })
            .switchCamera?.(cameraId, presetId, durationSec, easing)
        }
        return
      }
      if (
        isMediaInteractionAction(rule.action) ||
        (rule.action === "widget-custom" && parseWidgetCustomMediaCommand(rule.actionPayload) !== null)
      ) {
        host?.testLayerInteraction(eventPayload.layerId, rule)
        return
      }
      if (rule.action === "playEntrance" || rule.action === "playExit") {
        const targetId = !rule.target || rule.target === "__self__" ? eventPayload.layerId : rule.target
        const found = getUnstrippedLayer(targetId)
        if (found) {
          setLayerPatch(found.boardId, targetId, {
            widgetConfig: {
              animate: true,
              playAnimation: rule.action === "playEntrance",
            },
          })
          recomputeAndSync()
        }
        return
      }
      if (rule.action === "run-script") {
        if (rule.actionPayload?.trim()) {
          ensurePublishedLuaBridge()?.runInlineScript(rule.actionPayload, {
            targetId: eventPayload.layerId,
            event: eventPayload,
            rule,
          })
        }
        return
      }
      executeChartInteractionAction(
        rule,
        eventPayload,
        makeInteractionCallbacks(eventPayload.layerId, { rule, event: eventPayload }),
        { cancelled },
      )
    }

    const executeWithDelay = (rule: InteractionRule): void | Promise<void> => {
      if (disposed || capturedEpoch !== boardEpoch) return undefined
      const isCameraRule =
        rule.action === VIEW_ACTION ||
        rule.action === "camera-preset-flyto" ||
        rule.action === "switch-camera" ||
        rule.action === "fly-to"
      const delayMs = rule.delayMs ?? 0
      if (isCameraRule && delayMs <= 0) {
        clearPendingCameraDelayTimers()
      }
      if (delayMs > 0) {
        return new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            activeDelayTimers.delete(timer)
            activeCameraDelayTimers.delete(timer)
            if (!disposed && capturedEpoch === boardEpoch) runSingle(rule)
            resolve()
          }, delayMs)
          activeDelayTimers.add(timer)
          if (isCameraRule) activeCameraDelayTimers.add(timer)
        })
      }
      runSingle(rule)
      return undefined
    }

    void executeInteractionRulesWithOrder(gated, executeWithDelay, { honorDelayMs: false })
  }

  function runCustomEventRules(eventName: string, payload: unknown, layerId = "__board__") {
    const board = boards[currentIndex] ?? boards[0]!
    const cc = currentState.conditionContext
    const matchesEvent = (rule: { enabled: boolean; trigger: string; eventName?: string }) =>
      Boolean(rule && rule.enabled) &&
      (rule.trigger === "custom-event" || rule.trigger === "custom") &&
      (!rule.eventName || rule.eventName.trim() === eventName)
    const payloadRow = isPlainRecord(payload) ? payload : undefined
    const toExecutableTwinRule = (
      twinRule: TwinInteractionRule,
      slotLayerId?: string,
      twinNodes?: readonly TwinSceneNode[],
      twinCameras?: TwinSceneDocumentFields["cameras"],
    ): InteractionRule =>
      twinInteractionRuleToLayerRule(twinRule, slotLayerId, twinNodes, twinCameras)

    const boardRules = projectInteractions.filter(matchesEvent)
    if (boardRules.length > 0) {
      runRuleList(
        boardRules,
        {
          layerId,
          seriesIndex: 0,
          dataIndex: 0,
          category: String(eventName),
          ...(payloadRow ? { row: payloadRow } : {}),
        },
        cc,
        currentState.defaultRows,
      )
    }
    const { fore: activeFore, back: activeBack } = resolveBoardOverlayScenes(board)
    const activeRuleScenes: Array<{ id: string; scene: Scene }> = [
      { id: board.id, scene: board.scene },
      ...(activeFore ? [{ id: "foreboard", scene: activeFore }] : []),
      ...(activeBack ? [{ id: "backboard", scene: activeBack }] : []),
    ]
    for (const entry of activeRuleScenes) {
      const sceneRules = (entry.scene.interactions ?? []).filter(matchesEvent)
      if (sceneRules.length > 0) {
        const sceneLayerId = layerId && layerId !== "__board__" ? layerId : "__scene__"
        for (const twinRule of sceneRules) {
          const nodeRows = twinRule.targetNodeId ? latestBoundRowsByNode.get(twinRule.targetNodeId) : undefined
          const rows = nodeRows && nodeRows.length > 0 ? nodeRows : currentState.defaultRows
          runRuleList(
            [toExecutableTwinRule(twinRule, undefined, entry.scene.nodes, entry.scene.cameras)],
            {
              layerId: sceneLayerId,
              seriesIndex: 0,
              dataIndex: 0,
              category: String(eventName),
              ...(payloadRow ? { row: payloadRow } : {}),
            },
            cc,
            rows,
          )
        }
      }
      for (const rawLayer of entry.scene.cuboids ?? []) {
        const layer = applyPatchesToLayer(entry.id, rawLayer)
        const rules = (layer.interactions ?? []).filter(matchesEvent)
        if (rules.length > 0) {
          const rows = getLayerRows(layer, currentState.defaultRows)
          runRuleList(
            rules,
            {
              layerId: layer.id,
              seriesIndex: 0,
              dataIndex: 0,
              category: String(eventName),
              ...(payloadRow ? { row: payloadRow } : {}),
            },
            cc,
            rows,
          )
        }
        const twinLayerRules = (layer.twinScene?.interactions ?? []).filter(matchesEvent)
        if (twinLayerRules.length > 0) {
          const fallbackRows = getLayerRows(layer, currentState.defaultRows)
          for (const twinRule of twinLayerRules) {
            const nodeRows = twinRule.targetNodeId ? latestBoundRowsByNode.get(twinRule.targetNodeId) : undefined
            const rows = nodeRows && nodeRows.length > 0 ? nodeRows : fallbackRows
            runRuleList(
              [toExecutableTwinRule(twinRule, layer.id, layer.twinScene?.nodes, layer.twinScene?.cameras)],
              {
                layerId: layer.id,
                seriesIndex: 0,
                dataIndex: 0,
                category: String(eventName),
                ...(payloadRow ? { row: payloadRow } : {}),
              },
              cc,
              rows,
            )
          }
        }
      }
    }
  }

  let dispatchingCustomEvent = false
  function dispatchInteractionEvent(eventName: string, payload: unknown, layerId: string) {
    if (dispatchingCustomEvent) return
    dispatchingCustomEvent = true
    try {
      runCustomEventRules(eventName, payload, layerId)
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:interaction-event", {
            detail: { eventName, payload, layerId, internalDispatched: true },
          }),
        )
      }
    } finally {
      dispatchingCustomEvent = false
    }
  }

  function dispatchDevEvent(
    eventName: string,
    payload: unknown,
    layerId: string,
    implicitSelf = false,
  ) {
    if (dispatchingCustomEvent) return
    dispatchingCustomEvent = true
    try {
      runCustomEventRules(eventName, payload, layerId)
      const primaryMatched =
        luaExtensionBridge?.dispatchElementEvent(layerId, eventName, { eventName, payload }) ?? false
      if (layerId !== "__board__") {
        luaExtensionBridge?.dispatchElementEvent("__board__", eventName, { eventName, payload })
      }
      if (!primaryMatched && (implicitSelf || !layerId || layerId === "__self__" || layerId === "__board__")) {
        for (const sc of getActiveScenes()) {
          for (const l of sc.cuboids) {
            if (l.id && l.id !== layerId) {
              luaExtensionBridge?.dispatchElementEvent(l.id, eventName, { eventName, payload })
            }
          }
        }
      }
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:dev-event", {
            detail: { eventName, payload, layerId, implicitSelf, internalDispatched: true },
          }),
        )
      }
    } finally {
      dispatchingCustomEvent = false
    }
  }

  function evaluateDataConditionRules(
    board: ProjectBoard,
    conditionContext: ReturnType<typeof buildConditionContext>,
    defaultRows: Record<string, unknown>[],
  ) {
    evaluateBoardDataConditionRules({
      boardId: board.id,
      projectInteractions,
      layers: (board.scene.cuboids ?? []).map((raw) => applyPatchesToLayer(board.id, raw)),
      conditionContext,
      defaultRows,
      stateMap: conditionRuleStates,
      getLayerRows,
      runRule: (rule, layerId, rows) => {
        runRuleList(
          [rule],
          { layerId, seriesIndex: 0, dataIndex: 0, category: rule.dataConditionId ?? layerId },
          conditionContext,
          rows,
        )
      },
    })
  }

  function triggerBoardAndComponentEnter(board: ProjectBoard) {
    const cc = currentState.conditionContext
    const boardEnterRules = collectBoardEnterRules(projectInteractions)
    if (boardEnterRules.length > 0) {
      runRuleList(
        boardEnterRules,
        { layerId: "__board__", seriesIndex: 0, dataIndex: 0, category: board.id },
        cc,
        currentState.defaultRows,
      )
    }
    for (const sc of getActiveScenes()) {
      for (const rawLayer of sc.cuboids) {
        const layer = applyPatchesToLayer(sc.id, rawLayer)
        const enterRules = collectComponentEnterRules(layer)
        if (enterRules.length > 0) {
          const rows = getLayerRows(layer, currentState.defaultRows)
          runRuleList(
            enterRules,
            { layerId: layer.id, seriesIndex: 0, dataIndex: 0, category: layer.id },
            cc,
            rows,
          )
        }
      }
    }
  }

  function triggerBoardLeave(board: ProjectBoard) {
    const cc = currentState.conditionContext
    const leaveRules = collectBoardLeaveRules(projectInteractions)
    if (leaveRules.length > 0) {
      runRuleList(
        leaveRules,
        { layerId: "__board__", seriesIndex: 0, dataIndex: 0, category: board.id },
        cc,
        currentState.defaultRows,
      )
    }
  }

  const prevLayerVisibility = new Map<string, boolean>()
  function syncLayerVisibilityLifecycle(boardId: string, layerId: string, nextHidden: boolean | undefined) {
    if (nextHidden === undefined) return
    const key = `${boardId}:${layerId}`
    const prevHidden = prevLayerVisibility.get(key)
    prevLayerVisibility.set(key, nextHidden)
    if (prevHidden === nextHidden) return
    const found = getUnstrippedLayer(layerId)
    if (!found) return
    const rules = nextHidden
      ? collectComponentLeaveRules(found.layer)
      : collectComponentEnterRules(found.layer)
    if (rules.length > 0) {
      const rows = getLayerRows(found.layer, currentState.defaultRows)
      runRuleList(
        rules,
        { layerId, seriesIndex: 0, dataIndex: 0, category: layerId },
        currentState.conditionContext,
        rows,
      )
    }
  }

  function handleCanvasEvent(event: TwinCanvasEvent) {
    if (disposed) return

    if (event.type === "telemetry") {
      options?.onTelemetry?.({
        fps: event.fps,
        visibleLayers: event.visibleLayers,
        totalLayers: event.totalLayers,
        backend: host?.getBackend(),
      })
      return
    }

    if (event.type === "telemetryUpdated") {
      options?.onTelemetry?.({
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
        backend: host?.getBackend(),
        prepassActive: event.prepassActive,
        highCostFxCount: event.highCostFxCount,
      })
      return
    }

    if (event.type === "canvasOutsideClick") {
      applyKitClickForBoard(null, null, { outside: true })
      return
    }

    if (event.type === "widgetInteraction") {
      if (event.kind === "shallowWaterUpdate") {
        const updateCount = Math.max(0, Math.trunc(Number(event.value) || 0))
        dispatch3dDtev({
          type: "shallowWaterUpdate",
          layerId: "",
          nodeId: event.layerId,
          updateCount,
        })
        return
      }
      if (event.kind === "layer-mouseenter") {
        luaExtensionBridge?.dispatchElementEvent(event.layerId, "mouseenter", event)
      } else if (event.kind === "layer-mouseleave") {
        luaExtensionBridge?.dispatchElementEvent(event.layerId, "mouseleave", event)
      }
      const openBoundPopupLayer = (popId: string): boolean => {
        const popFound = getUnstrippedLayer(popId)
        if (!popFound) return false
        const boardCuboids = (getActiveScenes().find((s) => s.id === popFound.boardId)
          ?.cuboids ?? []) as EditableLayer[]
        const revealIds =
          popFound.layer.hidden && !isBoardGroupPanel(popFound.layer)
            ? collectPopupRevealDescendantIds(boardCuboids, popId)
            : []
        if (popFound.layer.kit?.widgetType === "widget.group.popup") {
          const prevOv = getKitOverrides(popFound.boardId)
          const nextHidden: Record<string, boolean> = { [popId]: false }
          for (const dId of revealIds) {
            const dLayer = boardCuboids.find((l) => l.id === dId)
            if (dLayer?.kit) {
              nextHidden[dId] = false
            } else if (dLayer) {
              setLayerPatch(popFound.boardId, dId, { hidden: false })
            }
          }
          setKitOverrides(popFound.boardId, {
            ...prevOv,
            popupOpenByLayerId: { ...prevOv.popupOpenByLayerId, [popId]: true },
            hiddenByLayerId: { ...prevOv.hiddenByLayerId, ...nextHidden },
          })
        } else {
          setLayerPatch(popFound.boardId, popId, {
            hidden: false,
            ...(popFound.layer.kit ? { kit: { ...popFound.layer.kit, popupOpen: true } } : {}),
          })
          for (const dId of revealIds) {
            setLayerPatch(popFound.boardId, dId, { hidden: false })
          }
          const prevOv = getKitOverrides(popFound.boardId)
          if (prevOv.hiddenByLayerId) {
            const allIds = [popId, ...revealIds]
            let changed = false
            const nextHidden = { ...prevOv.hiddenByLayerId }
            for (const lid of allIds) {
              if (lid in nextHidden && nextHidden[lid] !== false) {
                nextHidden[lid] = false
                changed = true
              }
            }
            if (changed) {
              setKitOverrides(popFound.boardId, {
                ...prevOv,
                hiddenByLayerId: nextHidden,
              })
            }
          }
        }
        return true
      }
      if (event.kind === "map2d") {
        try {
          const parsed = JSON.parse(event.value) as Record<string, unknown>
          const isClickEvent =
            parsed.event === "markerClicked" ||
            parsed.event === "elementClicked" ||
            parsed.event === "regionSelected"
          if (isClickEvent) {
            const popId =
              typeof parsed.popupLayerId === "string" ? parsed.popupLayerId.trim() : ""
            if (popId) {
              if (openBoundPopupLayer(popId)) {
                recomputeAndSync()
              }
            } else {
              applyKitClickForBoard(null, null, { outside: true })
            }
          }
          if (parsed.event === "drillChanged" && typeof parsed.adcode === "string") {
            const found = getUnstrippedLayer(event.layerId)
            if (found?.layer.category === "map") {
              const prevWc = (found.layer.widgetConfig ?? {}) as PlainRecord
              let rootObj: PlainRecord = {}
              if (typeof prevWc.content === "string" && prevWc.content.trim().startsWith("{")) {
                try {
                  const obj = JSON.parse(prevWc.content) as unknown
                  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
                    rootObj = obj as PlainRecord
                  }
                } catch {
                  rootObj = {}
                }
              }
              const prevEnv =
                rootObj.__whaleMap2d && typeof rootObj.__whaleMap2d === "object"
                  ? (rootObj.__whaleMap2d as PlainRecord)
                  : {}
              const nextName =
                typeof parsed.name === "string" && parsed.name.trim()
                  ? parsed.name.trim()
                  : undefined
              if (
                prevEnv.activeAdcode !== parsed.adcode ||
                (nextName !== undefined && prevEnv.activeAdcodeName !== nextName)
              ) {
                const nextEnv: PlainRecord = { ...prevEnv, activeAdcode: parsed.adcode }
                if (nextName !== undefined) {
                  nextEnv.activeAdcodeName = nextName
                } else {
                  delete nextEnv.activeAdcodeName
                }
                setLayerPatch(found.boardId, event.layerId, {
                  widgetConfig: {
                    ...prevWc,
                    content: JSON.stringify({
                      ...rootObj,
                      __whaleMap2d: nextEnv,
                    }),
                  } as EditableLayer["widgetConfig"],
                })
                recomputeAndSync()
              }
            }
            const evName = map2dDrillTracker.onDrillChanged(
              event.layerId,
              typeof parsed.depth === "number" ? parsed.depth : 0,
            )
            if (evName) {
              luaExtensionBridge?.dispatchElementEvent(event.layerId, evName, parsed)
            }
            const mapFound = getUnstrippedLayer(event.layerId)
            const mapTriggers = resolveMap2dInteractionTriggers(parsed, evName)
            if (mapFound && mapTriggers.length > 0) {
              const mapRows = getLayerRows(mapFound.layer, currentState.defaultRows)
              for (const trig of mapTriggers) {
                const matchedRules = (mapFound.layer.interactions ?? []).filter(
                  (r) => r.enabled && r.trigger === trig,
                )
                if (matchedRules.length > 0) {
                  runRuleList(
                    matchedRules,
                    {
                      layerId: event.layerId,
                      seriesIndex: 0,
                      dataIndex: 0,
                      category: typeof parsed.name === "string" ? parsed.name : event.layerId,
                      row: parsed,
                    },
                    currentState.conditionContext,
                    mapRows,
                  )
                }
              }
            }
            const drilledName = typeof parsed.name === "string" ? parsed.name.trim() : ""
            if (mapFound?.layer.widgetConfig?.linkageOut) {
              const depth = typeof parsed.depth === "number" ? parsed.depth : 0
              const mCfg = readWhaleMap2dConfig(mapFound.layer)
              const binding = resolveMap2dLinkageBindingForDrill(depth, mCfg.dataBindings)
              options?.onScriptLog?.({
                scriptId: "map2d-drill",
                level: "info",
                message: `adcode=${String(parsed.adcode ?? "")} depth=${depth} field=${binding?.field ?? "withdraw"} value=${drilledName || "(全国)"}`,
              })
              if (!binding || !drilledName) {
                linkageSelections = linkageSelections.filter((s) => s.sourceLayerId !== event.layerId)
              } else {
                const resolvedSource =
                  binding.publicSourceId ||
                  (binding.publicTableId
                    ? runtimeSources.find((ds) => ds.tables?.some((t) => t.id === binding.publicTableId || t.name === binding.publicTableId))?.id
                    : undefined)
                linkageSelections = [
                  ...linkageSelections.filter((s) => s.sourceLayerId !== event.layerId),
                  {
                    sourceLayerId: event.layerId,
                    sourceMode: resolvedSource ? "public" : "local",
                    ...(resolvedSource ? { publicSourceId: resolvedSource } : {}),
                    ...(binding.publicTableId ? { publicTableId: binding.publicTableId } : {}),
                    categoryField: binding.field,
                    categoryValue: drilledName,
                  },
                ]
              }
              recomputeAndSync()
            }
          } else if (parsed.event === "backClicked") {
            map2dDrillTracker.armBackDrillUp(event.layerId)
          } else if (parsed.event === "regionSelected") {
            luaExtensionBridge?.dispatchElementEvent(event.layerId, "map-region-click", parsed)
            const regionName = typeof parsed.name === "string" ? parsed.name.trim() : ""
            const mapFound = getUnstrippedLayer(event.layerId)
            const regionTriggers = resolveMap2dInteractionTriggers(parsed)
            if (mapFound && regionTriggers.length > 0) {
              const mapRows = getLayerRows(mapFound.layer, currentState.defaultRows)
              for (const trig of regionTriggers) {
                const matchedRules = (mapFound.layer.interactions ?? []).filter(
                  (r) => r.enabled && r.trigger === trig,
                )
                if (matchedRules.length > 0) {
                  runRuleList(
                    matchedRules,
                    {
                      layerId: event.layerId,
                      seriesIndex: 0,
                      dataIndex: 0,
                      category: regionName || event.layerId,
                      row: parsed,
                    },
                    currentState.conditionContext,
                    mapRows,
                  )
                }
              }
            }
            if (mapFound?.layer.widgetConfig?.linkageOut) {
              if (!regionName) {
                linkageSelections = linkageSelections.filter((s) => s.sourceLayerId !== event.layerId)
              } else {
                const mCfg = readWhaleMap2dConfig(mapFound.layer)
                const binding = resolveMap2dLinkageBindingForRegion(mCfg.activeAdcode, mCfg.dataBindings)
                const resolvedSource =
                  binding.publicSourceId ||
                  (binding.publicTableId
                    ? runtimeSources.find((ds) => ds.tables?.some((t) => t.id === binding.publicTableId || t.name === binding.publicTableId))?.id
                    : undefined)
                linkageSelections = [
                  ...linkageSelections.filter((s) => s.sourceLayerId !== event.layerId),
                  {
                    sourceLayerId: event.layerId,
                    sourceMode: resolvedSource ? "public" : "local",
                    ...(resolvedSource ? { publicSourceId: resolvedSource } : {}),
                    ...(binding.publicTableId ? { publicTableId: binding.publicTableId } : {}),
                    categoryField: binding.field,
                    categoryValue: regionName,
                  },
                ]
              }
              recomputeAndSync()
            }
          } else if (parsed.event === "markerClicked" || parsed.event === "elementClicked") {
            const luaEv = parsed.event === "markerClicked" ? "map-marker-click" : "map-element-click"
            luaExtensionBridge?.dispatchElementEvent(event.layerId, luaEv, parsed)
            const mapFound = getUnstrippedLayer(event.layerId)
            if (mapFound) {
              const mapRows = getLayerRows(mapFound.layer, currentState.defaultRows)
              for (const trig of resolveMap2dInteractionTriggers(parsed)) {
                const matchedRules = (mapFound.layer.interactions ?? []).filter(
                  (r) => r.enabled && r.trigger === trig,
                )
                if (matchedRules.length > 0) {
                  runRuleList(
                    matchedRules,
                    {
                      layerId: event.layerId,
                      seriesIndex: 0,
                      dataIndex: 0,
                      category: typeof parsed.name === "string" ? parsed.name : event.layerId,
                      row: parsed,
                    },
                    currentState.conditionContext,
                    mapRows,
                  )
                }
              }
            }
          }
          if (isClickEvent) {
            dispatchPublishedClickToLua({ ...parsed, layerId: event.layerId }, event.layerId)
          }
        } catch {
          // ignore malformed map2d event payload
        }
        options?.onWidgetInteraction?.(event)
        return
      }
      const found = getUnstrippedLayer(event.layerId)
      const trigger = pointerInteractionTrigger(event.kind)
      if (trigger && found) {
        let handledByKit = false
        let skipRules = false
        if (trigger === "click") {
          const nextBook = acknowledgeAlarms(alarmBook, event.layerId, Date.now(), found.boardId)
          if (nextBook !== alarmBook) {
            alarmBook = nextBook
            writeAlarmHistory(alarmProject, "published", alarmBook)
            runtimeDirty = true
            recomputeAndSync()
          }
          clickHandledInBatch.add(event.layerId)
          queueMicrotask(() => {
            clickHandledInBatch.delete(event.layerId)
          })
          const dedupe =
            event.kind === "layer-click"
              ? kitClickDeduper.consume(event.layerId, "layer-click")
              : null
          skipRules = Boolean(dedupe?.skipRules)
          if (!skipRules) {
            dispatchPublishedClickToLua(event, event.layerId)
          }
          handledByKit = dedupe?.skipKit
            ? Boolean(found.layer.kit)
            : applyKitClickForBoard(found.boardId, event.layerId, {})
        }
        const isClickOpaque =
          trigger === "click" && host ? host.isLastClickOpaqueForLayer(event.layerId) : true
        const rules = skipRules
          ? []
          : (found.layer.interactions ?? []).filter(
              (r) =>
                r.enabled &&
                r.trigger === trigger &&
                !(trigger === "click" && r.excludeTransparent === true && !isClickOpaque) &&
                !(trigger === "click" && Boolean(found.layer.chart) && r.chartClickObject === "element") &&
                !(handledByKit && found.layer.kit && isRuleHandledByKitClick(r)),
            )
        if (rules.length > 0) {
          const rows = getLayerRows(found.layer, currentState.defaultRows)
          runRuleList(
            rules,
            { layerId: event.layerId, seriesIndex: 0, dataIndex: 0, category: event.value || event.layerId },
            currentState.conditionContext,
            rows,
          )
        }
      } else if (!trigger && found) {
        // HTML control value changes & native Bevy `kind: "kit"` clicks
        if (isPractice2dElevatorControlLayer(found.layer)) {
          const activeBoard = boards.find((b) => b.id === found.boardId) ?? boards[currentIndex] ?? boards[0]
          if (activeBoard) {
            const targetBoardId = activeBoard.id
            const boardLayers = (activeBoard.scene.cuboids ?? []).map((l) =>
              applyPatchesToLayer(targetBoardId, l),
            )
            const elevRes = apply2dElevatorCommandToBoard({
              boardLayers,
              standaloneTwinScene: activeBoard.scene,
              rawCommand: event.value,
            })
            if (elevRes.matched) {
              for (const nextLayer of elevRes.updatedLayers) {
                const orig = boardLayers.find((l) => l.id === nextLayer.id)
                if (orig && orig !== nextLayer) {
                  setLayerPatch(targetBoardId, nextLayer.id, {
                    ...(nextLayer.widgetConfig ? { widgetConfig: nextLayer.widgetConfig } : {}),
                    ...(nextLayer.control ? { control: nextLayer.control } : {}),
                    ...(nextLayer.twinScene ? { twinScene: nextLayer.twinScene } : {}),
                  })
                }
              }
              if (elevRes.updatedStandaloneTwin && elevRes.updatedStandaloneTwin !== activeBoard.scene) {
                activeBoard.scene = {
                  ...activeBoard.scene,
                  ...(elevRes.updatedStandaloneTwin.nodes ? { nodes: elevRes.updatedStandaloneTwin.nodes } : {}),
                  ...(elevRes.updatedStandaloneTwin.materials
                    ? { materials: elevRes.updatedStandaloneTwin.materials }
                    : {}),
                }
              }
              runtimeDirty = true
              recomputeAndSync()
            }
          }
        }
        if (event.kind === "search" || event.kind === "input" || isSearchControlLayer(found.layer)) {
          const activeBoard = boards.find((b) => b.id === found.boardId) ?? boards[currentIndex] ?? boards[0]
          if (activeBoard && (event.kind === "search" || isSearchControlLayer(found.layer))) {
            const boardLayers = (activeBoard.scene.cuboids ?? []) as EditableLayer[]
            const searchRes = resolveSearchToMapLinkage({
              searchLayer: found.layer,
              rawQuery: event.value,
              boardLayers,
              standalone3dNodes: activeBoard.scene.nodes,
            })
            let needsSync = false
            if (searchRes.paramUpdate) {
              updateParamValue(searchRes.paramUpdate.key, searchRes.paramUpdate.value)
              needsSync = true
            }
            for (const upd of searchRes.updatedMapConfigs) {
              setLayerPatch(found.boardId, upd.layerId, {
                widgetConfig: upd.widgetConfig,
              })
              needsSync = true
            }
            for (const popId of searchRes.popupLayerIdsToOpen) {
              if (openBoundPopupLayer(popId)) {
                needsSync = true
              }
            }
            if (host && searchRes.matched3dTargets.length > 0) {
              const first3d = searchRes.matched3dTargets[0]!
              host.select3dNodes(first3d.slotLayerId, [first3d.nodeId])
              host.focusMarkerView(first3d.slotLayerId, first3d.nodeId, 0.8)
            }
            if (needsSync) {
              recomputeAndSync()
            }
          }
        }
        if (event.kind === "switch") {
          setLayerPatch(found.boardId, found.layer.id, {
            widgetConfig: { checked: event.value === "true" },
          })
        } else if (event.kind === "tabs" || event.kind === "select") {
          const opts = found.layer.widgetConfig?.options ?? []
          const optIdx = opts.indexOf(event.value)
          if (optIdx >= 0) {
            setLayerPatch(found.boardId, found.layer.id, {
              widgetConfig: { activeOption: optIdx, value: event.value },
            })
          }
        }
        const dedupe =
          event.kind === "kit" || event.kind === "button"
            ? kitClickDeduper.consume(event.layerId, event.kind, event.value)
            : null
        const kitClickOpts = dedupe?.skipKit
          ? null
          : resolveKitWidgetClickOptions(found.layer, event.kind, event.value)
        const handledByKit = dedupe?.skipKit
          ? Boolean(found.layer.kit)
          : kitClickOpts !== null
            ? applyKitClickForBoard(found.boardId, event.layerId, kitClickOpts)
            : applyKitClickForBoard(null, null, { outside: true })
        // Propagate selection transfer for Dropdown / Menu / Table / Tabs clicks
        if (event.kind === "kit" || event.kind === "select" || event.kind === "tabs") {
          const rawLabel =
            event.kind === "kit" && event.value.startsWith("item:")
              ? (found.layer.control?.items[Math.floor(Number(event.value.slice(5)))]?.label ?? event.value)
              : event.value
          if (rawLabel) {
            const activeSceneEntries = getActiveScenes()
            const boardIdByLayerId = new Map<string, string>()
            const activeCuboids: EditableLayer[] = []
            for (const sceneEntry of activeSceneEntries) {
              for (const raw of sceneEntry.cuboids) {
                const patched = applyPatchesToLayer(sceneEntry.id, raw)
                if (patched.id) boardIdByLayerId.set(patched.id, sceneEntry.id)
                activeCuboids.push(patched)
              }
            }
            const selObj: Record<string, unknown> = { value: rawLabel, name: rawLabel }
            const firstSelField = found.layer.widgetConfig?.selectionFields?.[0]
            if (firstSelField) selObj[firstSelField] = rawLabel
            const propagated = propagateSelectionTransfer({
              sourceLayer: found.layer,
              selection: selObj,
              allLayers: activeCuboids,
              dataSources: getEffectiveSources(),
            })
            if (propagated.selectionTransferByLayerId.size > 0) {
              for (const [recvId, transfer] of propagated.selectionTransferByLayerId) {
                const recvBoardId = boardIdByLayerId.get(recvId) ?? found.boardId
                const overrides = getKitOverrides(recvBoardId)
                const tabIdx = propagated.tabIndexByLayerId.get(recvId)
                const rowIdx = propagated.activeRowIndexByLayerId.get(recvId)
                const keyVal = propagated.activeKeyByLayerId.get(recvId)
                const mapFocus = propagated.mapFocusQueryByLayerId.get(recvId)
                setLayerPatch(recvBoardId, recvId, {
                  widgetConfig: {
                    activeSelectionTransfer:
                      mapFocus !== undefined && transfer
                        ? { ...transfer, __mapFocusQuery: mapFocus }
                        : transfer,
                    ...(typeof tabIdx === "number" ? { activeOption: tabIdx } : {}),
                  } as EditableLayer["widgetConfig"],
                })
                if (typeof tabIdx === "number") {
                  overrides.tabByLayerId = { ...overrides.tabByLayerId, [recvId]: tabIdx }
                } else if (tabIdx === null && overrides.tabByLayerId) {
                  delete overrides.tabByLayerId[recvId]
                }
                if (rowIdx !== undefined && rowIdx !== null) {
                  overrides.activeIndexByLayerId = { ...overrides.activeIndexByLayerId, [recvId]: rowIdx }
                }
                if (keyVal !== undefined && keyVal !== null) {
                  overrides.activeKeyByLayerId = { ...overrides.activeKeyByLayerId, [recvId]: keyVal }
                }
                setKitOverrides(recvBoardId, overrides)
              }
              recomputeAndSync()
            }
          }
        }
        const controlRules = dedupe?.skipRules
          ? []
          : (found.layer.interactions ?? []).filter(
              (r) =>
                r.enabled &&
                (r.trigger === "change" ||
                  ((event.kind === "button" || event.kind === "kit") &&
                    KIT_CLICK_TRIGGERS.has(r.trigger)) ||
                  r.trigger === event.kind) &&
                !(handledByKit && found.layer.kit && isRuleHandledByKitClick(r)),
            )
        if (controlRules.length > 0) {
          const kitItemIdx =
            event.kind === "kit" && event.value.startsWith("item:")
              ? Number(event.value.slice(5))
              : Number.NaN
          const resolvedCategory =
            Number.isFinite(kitItemIdx)
              ? (found.layer.control?.items[Math.floor(kitItemIdx)]?.label ?? event.value)
              : event.value
          const rowIndex = Number.isFinite(kitItemIdx) ? Math.floor(kitItemIdx) : 0
          const pdRec = found.layer.kit?.source?.privateData as PlainRecord | undefined
          const pdRows = Array.isArray(pdRec?.rows) ? pdRec.rows : Array.isArray(pdRec?.data) ? pdRec.data : []
          const rawRows = pdRows as Record<string, unknown>[]
          const clickedRow = rawRows[rowIndex]
          runRuleList(
            controlRules,
            {
              layerId: event.layerId,
              seriesIndex: 0,
              dataIndex: rowIndex,
              rowIndex,
              rowNumber: rowIndex + 1,
              colIndex: 0,
              columnUID: clickedRow ? Object.keys(clickedRow)[0] ?? "" : "",
              value: resolvedCategory,
              category: resolvedCategory,
              ...(clickedRow ? { row: clickedRow } : {}),
            },
            currentState.conditionContext,
            currentState.defaultRows,
          )
        }
        if (!dedupe?.skipRules) {
          dispatchPublishedClickToLua(event, event.layerId)
        }
      }
      options?.onWidgetInteraction?.(event)
      return
    }

    if (event.type === "chartElementClicked") {
      if (!clickHandledInBatch.has(event.layerId) && hasOpenOutsideClosablePopup()) {
        applyKitClickForBoard(null, null, { outside: true })
      }
      const found = getUnstrippedLayer(event.layerId)
      if (!found) return
      const layer = found.layer
      const chartData = (layer.chart?.data ?? {}) as PlainRecord
      let needsResync = false

      // 1. 数据联动
      const linkageCfg = chartData.linkage as { broadcastEnabled?: boolean } | undefined
      if (linkageCfg?.broadcastEnabled) {
        const sourceMode =
          chartData.sourceMode === "public" || chartData.dataSourceMode === "public"
            ? "public"
            : "local"
        const publicSourceId =
          typeof chartData.publicSourceId === "string" ? chartData.publicSourceId : undefined
        const publicTableId =
          typeof chartData.publicTableId === "string" ? chartData.publicTableId : undefined
        const fieldBindings = (chartData.fieldBindings ?? {}) as Record<string, Array<{ field?: string }>>
        const chartFieldsObj = (chartData.chartFields ?? chartData.tBarFields ?? {}) as PlainRecord
        const chartInputCols = ((chartData.chartInput as PlainRecord | undefined)?.columns ?? {}) as PlainRecord
        const colNames = (chartData.chartColumnNames ?? {}) as PlainRecord
        const rowsArr = Array.isArray(chartData.rows) ? chartData.rows : []
        const firstRow = rowsArr[0] && typeof rowsArr[0] === "object" ? (rowsArr[0] as PlainRecord) : undefined
        const categoryField =
          (typeof fieldBindings.name?.[0]?.field === "string" && fieldBindings.name[0].field) ||
          (typeof chartFieldsObj.category === "string" && chartFieldsObj.category) ||
          (typeof chartInputCols.name === "string" && chartInputCols.name) ||
          (firstRow && Object.hasOwn(firstRow, "name") ? "name" : undefined) ||
          (typeof colNames.name === "string" ? colNames.name : "name")
        const exists = linkageSelections.find(
          (s) => s.sourceLayerId === layer.id && s.categoryValue === event.category,
        )
        const withoutLayer = linkageSelections.filter((s) => s.sourceLayerId !== layer.id)
        linkageSelections = exists
          ? withoutLayer
          : [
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
        runtimeDirty = true
        needsResync = true
      }

      // 2. 选中传递 -> 写入项目参数 + 广播视觉高亮 (`DEF-LINK-01` / `DEF-BOARD-17`)
      const clickKeyForSel = `${event.seriesIndex}:${event.dataIndex}:${event.category}`
      const isCancelForSel = lastElementKeyByLayer.get(event.layerId) === clickKeyForSel
      const selPass = chartData.selectionPass as
        | { enabled?: boolean; selectionOut?: boolean; paramName?: string; field?: string }
        | undefined
      if (selPass && (selPass.selectionOut || selPass.enabled)) {
        let passVal = event.category
        const rows = Array.isArray(chartData.rows) ? chartData.rows.filter(isPlainRecord) : []
        const matchedRow = rows[event.dataIndex]
        if (selPass.field && selPass.field !== "name") {
          if (matchedRow && Object.hasOwn(matchedRow, selPass.field)) {
            passVal = String(matchedRow[selPass.field] ?? "")
          }
        }
        if (selPass.paramName && !isCancelForSel) {
          updateParamValue(selPass.paramName, passVal)
          needsResync = true
        }
        const activeBoard = boards[currentIndex] ?? boards[0]
        if (activeBoard) {
          const activeCuboids = (activeBoard.scene.cuboids ?? []) as EditableLayer[]
          const selObj: Record<string, unknown> | null = isCancelForSel
            ? null
            : {
                name: event.category,
                value: passVal,
                ...(selPass.field ? { [selPass.field]: passVal } : {}),
                ...matchedRow,
              }
          const propagated = propagateSelectionTransfer({
            sourceLayer: layer,
            selection: selObj,
            allLayers: activeCuboids,
            dataSources: getEffectiveSources(),
          })
          if (propagated.selectionTransferByLayerId.size > 0) {
            const overrides = getKitOverrides(activeBoard.id)
            for (const [recvId, transfer] of propagated.selectionTransferByLayerId) {
              const tabIdx = propagated.tabIndexByLayerId.get(recvId)
              const rowIdx = propagated.activeRowIndexByLayerId.get(recvId)
              const keyVal = propagated.activeKeyByLayerId.get(recvId)
              const mapFocus = propagated.mapFocusQueryByLayerId.get(recvId)
              setLayerPatch(activeBoard.id, recvId, {
                widgetConfig: {
                  activeSelectionTransfer:
                    mapFocus !== undefined && transfer
                      ? { ...transfer, __mapFocusQuery: mapFocus }
                      : transfer,
                  ...(typeof tabIdx === "number" ? { activeOption: tabIdx } : {}),
                } as EditableLayer["widgetConfig"],
              })
              if (typeof tabIdx === "number") {
                overrides.tabByLayerId = { ...overrides.tabByLayerId, [recvId]: tabIdx }
              } else if (tabIdx === null && overrides.tabByLayerId) {
                delete overrides.tabByLayerId[recvId]
              }
              if (typeof rowIdx === "number") {
                overrides.activeIndexByLayerId = { ...overrides.activeIndexByLayerId, [recvId]: rowIdx }
              } else if (rowIdx === null && overrides.activeIndexByLayerId) {
                delete overrides.activeIndexByLayerId[recvId]
              }
              if (typeof keyVal === "string") {
                overrides.activeKeyByLayerId = { ...overrides.activeKeyByLayerId, [recvId]: keyVal }
              } else if (keyVal === null && overrides.activeKeyByLayerId) {
                delete overrides.activeKeyByLayerId[recvId]
              }
            }
            needsResync = true
          }
        }
      }

      // 3. click hooks in tBarScripts (if not already fired by layer-click in same synchronous batch)
      if (!clickHandledInBatch.has(event.layerId)) {
        dispatchPublishedClickToLua(event, event.layerId)
      }

      // 4. 点击元素规则 (deduplicating `trigger: "click"` if `layer-click` already fired in this batch)
      const clickKey = `${event.seriesIndex}:${event.dataIndex}:${event.category}`
      const prevKey = lastElementKeyByLayer.get(event.layerId)
      const cancelled = prevKey === clickKey
      if (cancelled) {
        lastElementKeyByLayer.delete(event.layerId)
      } else {
        lastElementKeyByLayer.set(event.layerId, clickKey)
      }

      // 4b. 2D 图表 -> 3D 地图反向联动高亮（零场景重建 + 兼容下钻层级 + 弹出详情卡）
      if (event.category) {
        applyPublished2dTo3dMapLinkage(event.category, cancelled, true)
      }

      const alreadyRanClick = clickHandledInBatch.has(event.layerId)
      const matchedRules = matchChartElementRules(layer.interactions, event.category, cancelled).filter(
        (rule) => !(alreadyRanClick && rule.trigger === "click" && rule.chartClickObject !== "element"),
      )

      if (needsResync) {
        recomputeAndSync()
      }
      if (matchedRules.length > 0) {
        const resolvedLayer = findBoardLayerWithState(event.layerId)?.layer ?? layer
        const rows = getLayerRows(resolvedLayer, currentState.defaultRows)
        runRuleList(matchedRules, event, currentState.conditionContext, rows, cancelled)
      }
      return
    }

    if (isTwin3dDtevEvent(event)) {
      dispatch3dDtev(event)
      if (event.type === "objectClicked") {
        const slotId = event.layerId ?? ""
        const meta = buildMap3dRegionPopupMeta(slotId, event.nodeId)
        if (meta.drillTarget) {
          const clickKey = `${slotId}:${meta.drillTarget.regionNodeId}`
          const now = Date.now()
          const prev = lastMap3dRegionClick
          if (prev && prev.key === clickKey && now - prev.at <= 450) {
            lastMap3dRegionClick = null
            void executePublishedMap3dDrillDown(
              slotId,
              meta.drillTarget.rootId,
              meta.drillTarget.regionNodeId,
            )
            return
          }
          lastMap3dRegionClick = { key: clickKey, at: now }
        }
        if (meta.title && (meta.metricText || meta.summary || meta.drillTarget)) {
          const alreadyHasNodePopup = Array.from(active3dPopups.values()).some(
            (p) => p.nodeId === event.nodeId && p.panelUid !== "__map3d_region_popup__",
          )
          if (!alreadyHasNodePopup) {
            active3dPopups.set("__map3d_region_popup__", {
              panelUid: "__map3d_region_popup__",
              nodeId: meta.drillTarget?.regionNodeId ?? event.nodeId,
              title: meta.title,
              ...(meta.metricText ? { metricText: meta.metricText } : {}),
              ...(meta.summary ? { summary: meta.summary } : {}),
              ...(meta.drillTarget ? { drillTarget: meta.drillTarget } : {}),
              mode: "fixed",
              size: [240, 140],
            })
            renderPublished3dPopups()
          }
        }
        const clickCtx = resolveMap3dContextForSlot(slotId)
        const clickBroadcast = extractMap3dLinkageBroadcast(clickCtx.nodes, event.nodeId)
        let regionFilterChanged = false
        if (clickBroadcast?.shortName && selectedPublishedMap3dRegion !== clickBroadcast.shortName) {
          selectedPublishedMap3dRegion = clickBroadcast.shortName
          regionFilterChanged = true
        }
        if (
          broadcastPublishedMap3dLinkage(slotId, clickCtx.nodes, event.nodeId, "click") ||
          regionFilterChanged
        ) {
          recomputeAndSync()
        }
      } else if (
        event.type === "markerClicked" &&
        typeof event.markerId === "string" &&
        event.markerId.startsWith("poi:")
      ) {
        lastMap3dUserInputAt = Date.now()
        const slotId = event.layerId ?? ""
        const poiCtx = resolveMap3dContextForSlot(slotId)
        const poiMeta = resolveMap3dPoiClickPopupMeta(poiCtx.nodes, event.nodeId, event.markerId)
        if (poiMeta) {
          if (poiMeta.regionShortName && selectedPublishedMap3dRegion !== poiMeta.regionShortName) {
            selectedPublishedMap3dRegion = poiMeta.regionShortName
            recomputeAndSync()
          }
          active3dPopups.set("__map3d_poi_popup__", {
            panelUid: "__map3d_poi_popup__",
            nodeId: poiMeta.regionNodeId ?? poiMeta.poiBatchNodeId,
            title: poiMeta.title,
            metricText: poiMeta.metricText,
            summary: poiMeta.summaryText,
            mode: "fixed",
            size: [248, 136],
          })
          renderPublished3dPopups()
          if (poiMeta.regionNodeId && host) {
            host.select3dNodes(slotId, [poiMeta.regionNodeId])
            const ownerRoot = poiMeta.ownerRootId
              ? poiCtx.nodes.find((n) => n.id === poiMeta.ownerRootId)
              : undefined
            if (ownerRoot?.props?.map3dPoiFocusOnClick === true) {
              host.focusMarkerView(slotId, poiMeta.regionNodeId, 0.85)
            }
          }
        }
      } else if (
        event.type === "markerDeselected" &&
        typeof event.markerId === "string" &&
        event.markerId.startsWith("poi:")
      ) {
        if (active3dPopups.delete("__map3d_poi_popup__")) {
          renderPublished3dPopups()
        }
      } else if (event.type === "layerSelected" && event.ids.length === 0) {
        const hadRegionSel = selectedPublishedMap3dRegion !== null
        selectedPublishedMap3dRegion = null
        const r1 = active3dPopups.delete("__map3d_region_popup__")
        const r2 = active3dPopups.delete("__map3d_poi_popup__")
        if (r1 || r2) {
          renderPublished3dPopups()
        }
        if (hadRegionSel) {
          recomputeAndSync()
        }
      }
      return
    }

    if (
      event.type === "cameraChanged" ||
      event.type === "presetViewReached" ||
      event.type === "walkPatrolFinished" ||
      event.type === "pointerLockChanged"
    ) {
      if (typeof window !== "undefined") {
        const eventName =
          event.type === "cameraChanged"
            ? "dt:camera-changed"
            : event.type === "presetViewReached"
              ? "dt:preset-view-reached"
              : event.type === "walkPatrolFinished"
                ? "dt:walk-patrol-finished"
                : "dt:pointer-lock-changed"
        window.dispatchEvent(new CustomEvent(eventName, { detail: event }))
      }
      return
    }

    if (event.type === "chartElementClickCancelled") {
      const found = getUnstrippedLayer(event.layerId)
      lastElementKeyByLayer.delete(event.layerId)
      applyPublished2dTo3dMapLinkage(event.category, true, true)
      if (!found) return
      const matchedRules = matchChartElementRules(
        found.layer.interactions,
        event.categories ?? event.category,
        true,
      )
      if (matchedRules.length > 0) {
        const resolvedLayer = findBoardLayerWithState(event.layerId)?.layer ?? found.layer
        const rows = getLayerRows(resolvedLayer, currentState.defaultRows)
        runRuleList(matchedRules, event, currentState.conditionContext, rows, true)
      }
    }
  }

  const onPointerDown = (e: PointerEvent) => {
    if (!e.isPrimary) return
    lastMap3dUserInputAt = Date.now()
    const r = activeCanvas.getBoundingClientRect()
    activeCanvas.setPointerCapture?.(e.pointerId)
    host?.pointerDown(
      e.clientX - r.left,
      e.clientY - r.top,
      e.button,
      e.shiftKey,
      e.ctrlKey || e.metaKey,
      false,
    )
  }
  const onPointerMove = (e: PointerEvent) => {
    if (!e.isPrimary) return
    if (typeof document !== "undefined" && document.pointerLockElement === activeCanvas) {
      if (e.movementX !== 0 || e.movementY !== 0) {
        host?.pointerMoveDelta(e.movementX, e.movementY)
      }
      return
    }
    const r = activeCanvas.getBoundingClientRect()
    host?.pointerMove(e.clientX - r.left, e.clientY - r.top, e.shiftKey, false)
  }
  const onPointerUp = (e: PointerEvent) => {
    if (!e.isPrimary) return
    const r = activeCanvas.getBoundingClientRect()
    if (activeCanvas.hasPointerCapture?.(e.pointerId)) {
      activeCanvas.releasePointerCapture?.(e.pointerId)
    }
    host?.pointerUp(e.clientX - r.left, e.clientY - r.top, true)
  }
  const onPointerCancel = (e: PointerEvent) => {
    if (!e.isPrimary) return
    const r = activeCanvas.getBoundingClientRect()
    host?.pointerUp(e.clientX - r.left, e.clientY - r.top, false)
  }
  const onPointerLeave = () => host?.pointerLeave()
  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault()
  }
  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    lastMap3dUserInputAt = Date.now()
    const r = activeCanvas.getBoundingClientRect()
    host?.wheel(
      e.clientX - r.left,
      e.clientY - r.top,
      e.deltaX,
      e.deltaY,
      e.ctrlKey || e.metaKey,
      e.shiftKey,
    )
  }

  const bindCanvasListeners = (target: HTMLCanvasElement) => {
    target.addEventListener("pointerdown", onPointerDown)
    target.addEventListener("pointermove", onPointerMove)
    target.addEventListener("pointerup", onPointerUp)
    target.addEventListener("pointercancel", onPointerCancel)
    target.addEventListener("pointerleave", onPointerLeave)
    target.addEventListener("contextmenu", onContextMenu)
    target.addEventListener("wheel", onWheel, { passive: false })
  }
  const unbindCanvasListeners = (target: HTMLCanvasElement) => {
    target.removeEventListener("pointerdown", onPointerDown)
    target.removeEventListener("pointermove", onPointerMove)
    target.removeEventListener("pointerup", onPointerUp)
    target.removeEventListener("pointercancel", onPointerCancel)
    target.removeEventListener("pointerleave", onPointerLeave)
    target.removeEventListener("contextmenu", onContextMenu)
    target.removeEventListener("wheel", onWheel)
  }

  let lastAllAssetsReady = false
  host = new TwinCanvasHost(
    activeCanvas,
    currentState.doc,
    handleCanvasEvent,
    (info) => {
      options?.onStatus?.(info)
      if (info.assetProgress) {
        options?.onAssetProgress?.(info.assetProgress)
        if (info.assetProgress.allReady) {
          if (!lastAllAssetsReady) {
            lastAllAssetsReady = true
            options?.onAllAssetsReady?.(info.assetProgress)
          }
        } else {
          lastAllAssetsReady = false
        }
      }
      if (info.ready && !disposed) {
        const triggerReady = () => {
          if (disposed || !hostReady) return
          if (!canvasEngineReady) {
            canvasEngineReady = true
            syncPublishedLuaWorker(currentState.board)
            pendingLuaTelemetry.clear()
          }
        }
        if (hostReady) triggerReady()
        else queueMicrotask(triggerReady)
      }
    },
    selectBoard,
    currentState.wire,
    options?.capabilities,
    (nextCanvas, prevCanvas) => {
      unbindCanvasListeners(prevCanvas)
      activeCanvas = nextCanvas
      syncCanvasStateDataset(currentEffectiveStateMode, currentResolvedLayerStateModes)
      if (!disposed) {
        bindCanvasListeners(nextCanvas)
      }
      options?.onCanvasReplaced?.(nextCanvas, prevCanvas)
    },
  )
  hostReady = true
  {
    const initialParamDict: Record<string, string> = {}
    for (const p of runtimeParams) {
      if (p.key) initialParamDict[p.key] = String(p.value ?? "")
    }
    if (Object.keys(initialParamDict).length > 0) {
      host.setProjectParams(initialParamDict)
    }
  }

  function recomputeAndSync() {
    if (disposed || !hostReady || !host) return
    const board = boards[currentIndex] ?? boards[0]!
    const resolved = resolveDocumentForBoard(board)
    currentEffectiveStateMode = resolved.effectiveStateMode
    currentResolvedLayerStateModes = resolved.resolvedLayerStateModes
    syncCanvasStateDataset(currentEffectiveStateMode, currentResolvedLayerStateModes)
    currentMissingSlotLayerIds = resolved.missingSlotLayerIds
    currentState = {
      board,
      doc: resolved.doc,
      settings: resolved.doc.activeBoard.settings ?? DEFAULT_BOARD_SETTINGS,
      wire: resolved.usePrecompiledWire ? project.wires?.get(board.id) : undefined,
      conditionContext: resolved.conditionContext,
      defaultRows: resolved.defaultRows,
    }
    host.update(currentState.doc, currentState.wire)
    luaWorkerHost?.reapplyPatchedNodes()
    if (!suppressWatchedOptionSync) {
      luaExtensionBridge?.syncWatchedOptionsFromAdapter()
    }
    if (resolved.hasActiveTweens) scheduleTwinTweenTick()
    else clearTwinTweenTimer()
    options?.onMissingSlotsChange?.(new Set(currentMissingSlotLayerIds))
    evaluateDataConditionRules(board, resolved.conditionContext, resolved.defaultRows)
  }

  const publishedConcurrencyLimit = normalizeRequestConcurrency(
    (projectSettings.otherSettings as Record<string, unknown> | undefined)?.requestConcurrency ??
      (projectSettings as Record<string, unknown>).requestConcurrency,
  )
  const dataRefreshManager = new DataRefreshManager(
    (result) => {
      if (disposed || payloadWrittenSourceIds.has(result.sourceId)) return
      liveSourceCache.set(result.sourceId, result)
      if ((luaWorkerHost || (!canvasEngineReady && projectHasLuaScripts)) && result.tables) {
        for (const table of Object.values(result.tables)) {
          if (!Array.isArray(table?.rows) || table.rows.length === 0) continue
          stagePublishedLuaTelemetry(extractLuaTelemetryFromRows(table.rows.filter(isPlainRecord)))
        }
      }
      runtimeDirty = true
      recomputeAndSync()
    },
    { concurrencyLimit: publishedConcurrencyLimit },
  )

  const REALTIME_LOCAL_CONNECTOR_TYPES = new Set([
    "postmessage",
    "static",
    "json",
    "csv",
    "excel",
  ])
  const localSourcesForRefresh = options?.realtimeManaged
    ? runtimeSources.filter((ds) => {
        const t = String(ds.connectorType ?? ds.type ?? "").trim().toLowerCase()
        return REALTIME_LOCAL_CONNECTOR_TYPES.has(t)
      })
    : runtimeSources
  if (localSourcesForRefresh.length > 0) {
    dataRefreshManager.syncSources(localSourcesForRefresh, {
      projectParams: runtimeParams,
      autoRefresh: true,
      requestConcurrency: publishedConcurrencyLimit,
      runInitial: true,
    })
  }

  let realtimeRafId: number | null = null
  let realtimeFlushQueued = false
  const flushRealtimeTableUpdates = () => {
    realtimeRafId = null
    realtimeFlushQueued = false
    if (disposed) return
    runtimeDirty = true
    recomputeAndSync()
  }
  const scheduleRealtimeTableFlush = () => {
    if (disposed || realtimeFlushQueued) return
    realtimeFlushQueued = true
    if (typeof requestAnimationFrame === "function") {
      realtimeRafId = requestAnimationFrame(flushRealtimeTableUpdates)
    } else {
      queueMicrotask(flushRealtimeTableUpdates)
    }
  }

  // Notify initial missing slots + fire initial enter/condition hooks
  renderPublishedMap3dBreadcrumbs()
  schedulePublishedMap3dTour()
  schedulePublishedMap3dTimeline()
  options?.onMissingSlotsChange?.(new Set(currentMissingSlotLayerIds))
  triggerBoardAndComponentEnter(currentState.board)
  evaluateDataConditionRules(
    currentState.board,
    currentState.conditionContext,
    currentState.defaultRows,
  )

  // Window event listeners for external/dev/custom interactions
  // Note: `fromHostPointerTrigger` events were already dispatched for a pointer trigger that
  // `handleCanvasEvent` executes directly via `runRuleList`; skip them here to prevent double-firing
  // toggle/script/state actions on a single click!
  const onRefreshDataEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{ sourceId?: string; targetId?: string; fromHostPointerTrigger?: boolean } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    const sid = detail?.sourceId || detail?.targetId
    if (sid && sid !== "__board__" && sid !== "__self__") {
      void dataRefreshManager.refreshSource(sid)
    } else {
      void dataRefreshManager.refreshAll()
    }
  }
  const onSwitchStateEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{ stateId?: string; targetId?: string; fromHostPointerTrigger?: boolean } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    if (detail?.stateId) {
      makeInteractionCallbacks(detail.targetId ?? "__board__").switchState?.(
        detail.stateId,
        detail.targetId,
      )
    }
  }
  const onUpdateParamEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{ key?: string; value?: string; fromHostPointerTrigger?: boolean } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    if (detail?.key) {
      updateParamValue(detail.key, String(detail.value ?? ""))
      recomputeAndSync()
    }
  }
  const onPayloadWriteEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{ sourceId?: string; payload?: unknown; fromHostPointerTrigger?: boolean } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    if (detail?.sourceId) {
      makeInteractionCallbacks("__board__").payloadWrite?.(detail.sourceId, detail.payload)
    }
  }
  const onClearPayloadEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{ sourceId?: string; fromHostPointerTrigger?: boolean } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    if (detail?.sourceId) {
      makeInteractionCallbacks("__board__").clearPayload?.(detail.sourceId)
    }
  }
  const onNavigateBoardEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{
        boardId?: string
        boardName?: string
        index?: number
        fromHostPointerTrigger?: boolean
      } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    if (typeof detail?.index === "number" && detail.index >= 0 && detail.index < boards.length) {
      selectBoardByIndex(detail.index)
    } else if (detail?.boardId) {
      selectBoard(detail.boardId)
    } else if (detail?.boardName) {
      const hitIdx = boards.findIndex((b) => b.name === detail.boardName)
      if (hitIdx >= 0) selectBoardByIndex(hitIdx)
    }
  }
  const onGuestLogoutEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{ internalDispatched?: boolean; fromHostPointerTrigger?: boolean } | undefined>
    ).detail
    if (detail?.internalDispatched || detail?.fromHostPointerTrigger) return
    options?.onGuestLogout?.()
  }
  const onExternalDevEvent = (e: Event) => {
    const detail = (e as CustomEvent<{
      eventName?: string
      payload?: unknown
      layerId?: string
      implicitSelf?: boolean
      internalDispatched?: boolean
      fromHostPointerTrigger?: boolean
    } | undefined>).detail
    if (!detail || detail.internalDispatched || detail.fromHostPointerTrigger) return
    if (detail.eventName) {
      const targetLayerId = detail.layerId ?? "__board__"
      runCustomEventRules(detail.eventName, detail.payload, targetLayerId)
      const primaryMatched =
        luaExtensionBridge?.dispatchElementEvent(targetLayerId, detail.eventName, {
          eventName: detail.eventName,
          payload: detail.payload,
        }) ?? false
      if (targetLayerId !== "__board__") {
        luaExtensionBridge?.dispatchElementEvent("__board__", detail.eventName, {
          eventName: detail.eventName,
          payload: detail.payload,
        })
      }
      // DEF-BOARD-20: if emitted to implicit `__self__` (with no listener on source) or `__board__`,
      // fan out to other board layers listening to this event.
      if (!primaryMatched && (detail.implicitSelf || !targetLayerId || targetLayerId === "__self__" || targetLayerId === "__board__")) {
        for (const sc of getActiveScenes()) {
          for (const l of sc.cuboids) {
            if (l.id && l.id !== targetLayerId) {
              luaExtensionBridge?.dispatchElementEvent(l.id, detail.eventName, {
                eventName: detail.eventName,
                payload: detail.payload,
              })
            }
          }
        }
      }
    }
  }
  const onExternalInteractionEvent = (e: Event) => {
    const detail = (e as CustomEvent<{
      eventName?: string
      payload?: unknown
      layerId?: string
      internalDispatched?: boolean
      fromHostPointerTrigger?: boolean
    } | undefined>).detail
    if (!detail || detail.internalDispatched || detail.fromHostPointerTrigger) return
    if (detail.eventName) {
      runCustomEventRules(detail.eventName, detail.payload, detail.layerId ?? "__board__")
    }
  }

  const onControlPopupEvent = (e: Event) => {
    const detail = (e as CustomEvent<{
      targetId?: string
      payload?: string
      nodeId?: string
      event?: { nodeId?: string }
      fromHostPointerTrigger?: boolean
    } | undefined>).detail
    if (detail?.fromHostPointerTrigger) return
    const rawTargetId = typeof detail?.targetId === "string" ? detail.targetId : ""
    const found = rawTargetId ? getUnstrippedLayer(rawTargetId) : undefined
    if (found && !isWhaleTwinLayer(found.layer) && !found.layer.twinScene) {
      makeInteractionCallbacks("__board__").controlPopup?.(rawTargetId, detail?.payload)
      return
    }
    const hintNodeId =
      (typeof detail?.nodeId === "string" && detail.nodeId) ||
      (typeof detail?.event?.nodeId === "string" && detail.event.nodeId) ||
      undefined
    controlPublished3dPopup(found ? "" : rawTargetId, detail?.payload, hintNodeId)
  }

  const onFocusObjectViewEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<
        { slotId?: string; nodeId?: string; targetId?: string; durationSec?: number; fromHostPointerTrigger?: boolean } | undefined
      >
    ).detail
    if (detail?.fromHostPointerTrigger) return
    const slotId = typeof detail?.slotId === "string" ? detail.slotId.trim() : ""
    const nodeId =
      typeof detail?.nodeId === "string" && detail.nodeId.trim()
        ? detail.nodeId.trim()
        : typeof detail?.targetId === "string"
          ? detail.targetId.trim()
          : ""
    if (!nodeId) return
    const durationSec =
      typeof detail?.durationSec === "number" && Number.isFinite(detail.durationSec)
        ? detail.durationSec
        : 0.8
    host?.focusMarkerView(slotId, nodeId, durationSec)
  }

  const onLayerVisibilityEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{ targetId?: string; hidden?: boolean; fromHostPointerTrigger?: boolean } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    if (!detail?.targetId || typeof detail.hidden !== "boolean") return
    makeInteractionCallbacks("__board__").updateLayer?.(detail.targetId, { hidden: detail.hidden })
  }

  const onTwin3dFxEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<
        | {
            action?: string
            slotId?: string
            nodeId?: string
            payload?: string
            event?: { layerId?: string }
            fromHostPointerTrigger?: boolean
          }
        | undefined
      >
    ).detail
    if (detail?.fromHostPointerTrigger) return
    if (!detail?.action || !isTwin3dFxAction(detail.action)) return
    const target = detail.slotId
      ? `${detail.slotId}::${detail.nodeId || "__all__"}`
      : detail.nodeId || ""
    applyPublishedTwin3dFx(
      detail.action,
      { target, ...(detail.payload !== undefined ? { actionPayload: detail.payload } : {}) },
      detail.event?.layerId ?? "",
    )
  }

  const onControlCustomEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{
        targetId?: string
        command?: string
        payload?: string
        fromHostPointerTrigger?: boolean
      } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    if (!detail?.targetId || !detail.command) return
    const command = detail.command.trim()
    const payload = detail.payload ?? ""
    if (
      command === "openPopup"
      || command === "closePopup"
      || command === "hide-popup"
      || command === "toggle-popup"
    ) {
      const popupMode =
        command === "openPopup" ? "open" : command === "toggle-popup" ? "toggle" : "close"
      makeInteractionCallbacks("__board__").controlPopup?.(detail.targetId, popupMode)
      return
    }
    if (command === "switchTab" || command === "selectItem") {
      makeInteractionCallbacks("__board__").widgetCustom?.(
        detail.targetId,
        `${command}:${payload}`,
      )
      return
    }
    makeInteractionCallbacks("__board__").widgetCustom?.(
      detail.targetId,
      payload ? `${command}:${payload}` : command,
    )
  }

  const onControlCarouselEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{ targetId?: string; payload?: string; fromHostPointerTrigger?: boolean } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    makeInteractionCallbacks("__board__").controlCarousel?.(
      detail?.targetId ?? "__board__",
      detail?.payload,
    )
  }

  const onRunScriptEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{ targetId?: string; payload?: string; fromHostPointerTrigger?: boolean } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    const code = detail?.payload
    if (!code?.trim()) return
    const layerId = detail?.targetId || "__board__"
    makeInteractionCallbacks(layerId).runScript?.(
      code,
      { layerId, seriesIndex: 0, dataIndex: 0, category: "" },
      {
        id: "window-run-script",
        enabled: true,
        trigger: "click",
        action: "run-script",
        target: layerId,
        actionPayload: code,
        delayMs: 0,
      },
    )
  }

  const onNoopPayloadEvent = (e: Event) => {
    const detail = (
      e as CustomEvent<{ payloadJson?: string; event?: unknown; sourceId?: string; fromHostPointerTrigger?: boolean } | undefined>
    ).detail
    if (detail?.fromHostPointerTrigger) return
    const jsonStr =
      typeof detail?.payloadJson === "string"
        ? detail.payloadJson
        : JSON.stringify(detail?.event ?? detail ?? {})
    const msg = `[交互Payload] ${jsonStr}`
    console.info(`[publish-interact] ${msg}`)
    options?.onScriptLog?.({ scriptId: "[系统信息]", level: "info", message: msg })
  }

  const onLuaTelemetryEvent = (ev: Event) => {
    if (disposed || (!luaWorkerHost && (canvasEngineReady || !projectHasLuaScripts))) return
    const detail = (ev as CustomEvent).detail
    if (!detail || typeof detail !== "object") return
    const rows = Array.isArray(detail) ? detail : [detail]
    stagePublishedLuaTelemetry(extractLuaTelemetryFromRows(rows.filter(isPlainRecord)))
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("dt:refresh-data", onRefreshDataEvent)
    window.addEventListener("dt:switch-state", onSwitchStateEvent)
    window.addEventListener("dt:update-param", onUpdateParamEvent)
    window.addEventListener("dt:payload-write", onPayloadWriteEvent)
    window.addEventListener("dt:clear-payload", onClearPayloadEvent)
    window.addEventListener("dt:navigate-board", onNavigateBoardEvent)
    window.addEventListener("dt:guest-logout", onGuestLogoutEvent)
    window.addEventListener("dt:dev-event", onExternalDevEvent)
    window.addEventListener("dt:interaction-event", onExternalInteractionEvent)
    window.addEventListener("dt:control-popup", onControlPopupEvent)
    window.addEventListener("dt:control-custom", onControlCustomEvent)
    window.addEventListener("dt:control-carousel", onControlCarouselEvent)
    window.addEventListener("dt:run-script", onRunScriptEvent)
    window.addEventListener("dt:noop-payload", onNoopPayloadEvent)
    window.addEventListener("dt:focus-object-view", onFocusObjectViewEvent)
    window.addEventListener("dt:layer-visibility", onLayerVisibilityEvent)
    window.addEventListener("dt:twin-3d-fx", onTwin3dFxEvent)
    window.addEventListener("dt:lua-telemetry", onLuaTelemetryEvent)
  }

  iframeBridgeRef = installShanhaibiIframeBridge({
    getRegistry: () => scriptRegistry,
    allowedOrigins:
      project.deployment?.accessMode === "iframeWhitelist"
        ? project.deployment.iframeWhitelist
        : undefined,
    onAfterMutation: () => {
      runtimeDirty = true
      recomputeAndSync()
    },
    onSwitchBoard: ({ boardId, boardName, index }) => {
      if (typeof index === "number" && index >= 0 && index < boards.length) {
        selectBoardByIndex(index)
      } else if (boardId) {
        const hitIdx = boards.findIndex((b) => b.id === boardId)
        if (hitIdx >= 0) selectBoardByIndex(hitIdx)
      } else if (boardName) {
        const hitIdx = boards.findIndex((b) => b.name === boardName)
        if (hitIdx >= 0) selectBoardByIndex(hitIdx)
      }
    },
    onControlCamera: ({ cameraId, presetId, durationSec }) => {
      if (presetId) host?.flyToCameraPreset(cameraId, presetId, durationSec ?? 1.0)
      else host?.setActiveCamera(cameraId)
    },
    onTriggerInteraction: ({ eventName, payload }) => {
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:interaction-event", {
            detail: { eventName, payload },
          }),
        )
      }
    },
    onRefreshData: () => {
      if (options?.realtimeManaged && options.onRealtimeRefresh) {
        options.onRealtimeRefresh()
      } else {
        dataRefreshManager.refreshAll()
      }
    },
  })

  if (project.deployment?.appControlEnabled !== false) {
    const roomKey =
      options?.remoteRoomId ||
      project.publishedSlug ||
      project.projectId ||
      project.id ||
      "published"
    remoteChannelRef = createShanhaibiRemoteChannel(
      roomKey,
      options?.remoteTransport ? { transport: options.remoteTransport } : undefined,
    )
    const publishScreenState = () => {
      const curBoard = boards[currentIndex] ?? boards[0]
      if (!curBoard || !remoteChannelRef) return
      const boardLayers = (curBoard.scene.cuboids ?? []) as EditableLayer[]
      const twinDoc =
        curBoard.scene.view === "scene"
          ? curBoard.scene
          : boardLayers.find((l) => Boolean(l.twinScene))?.twinScene
      remoteChannelRef.broadcastState({
        projectName: project.name || "山海鲸项目",
        activeBoardId: curBoard.id,
        boards: boards.map((b) => ({ id: b.id, name: b.name })),
        carouselPlaying,
        zoomScale: 1,
        cameras: (twinDoc?.cameras ?? []).map((c) => ({
          id: c.id,
          name: c.name || c.id,
          presets: (c.presets ?? []).map((p) => ({ id: p.id, name: p.name })),
        })),
        hasElevatorPractice:
          hasPracticeBuildingElevatorTemplate(curBoard.scene.nodes) ||
          boardLayers.some((l) => hasPracticeBuildingElevatorTemplate(l.twinScene?.nodes)),
        daytimeHour: twinDoc?.sceneSettings?.dayNight?.hour ?? 12,
      })
    }
    remoteChannelRef.onCommand((cmd) => {
      if (cmd.type === "ping") {
        publishScreenState()
      } else if (cmd.type === "switchBoard") {
        selectBoard(cmd.boardId)
        publishScreenState()
      } else if (cmd.type === "stepBoard") {
        if (cmd.delta > 0) nextBoard()
        else prevBoard()
        publishScreenState()
      } else if (cmd.type === "toggleCarousel") {
        setCarouselPlaying(cmd.playing ?? !carouselPlaying)
        publishScreenState()
      } else if (cmd.type === "switchCamera") {
        if (cmd.presetId) host?.flyToCameraPreset(cmd.cameraId, cmd.presetId, 0.9)
        else host?.setActiveCamera(cmd.cameraId)
      } else if (cmd.type === "elevatorCommand") {
        const curBoard = boards[currentIndex] ?? boards[0]
        if (curBoard) {
          const boardLayers = (curBoard.scene.cuboids ?? []).map((l) =>
            applyPatchesToLayer(curBoard.id, l),
          )
          const elevRes = apply2dElevatorCommandToBoard({
            boardLayers,
            standaloneTwinScene: curBoard.scene,
            rawCommand: cmd.command,
          })
          if (elevRes.matched) {
            for (const nextLayer of elevRes.updatedLayers) {
              const orig = boardLayers.find((l) => l.id === nextLayer.id)
              if (orig && orig !== nextLayer) {
                setLayerPatch(curBoard.id, nextLayer.id, {
                  ...(nextLayer.widgetConfig ? { widgetConfig: nextLayer.widgetConfig } : {}),
                  ...(nextLayer.control ? { control: nextLayer.control } : {}),
                  ...(nextLayer.twinScene ? { twinScene: nextLayer.twinScene } : {}),
                })
              }
            }
            if (elevRes.updatedStandaloneTwin && elevRes.updatedStandaloneTwin !== curBoard.scene) {
              curBoard.scene = {
                ...curBoard.scene,
                ...(elevRes.updatedStandaloneTwin.nodes ? { nodes: elevRes.updatedStandaloneTwin.nodes } : {}),
                ...(elevRes.updatedStandaloneTwin.materials
                  ? { materials: elevRes.updatedStandaloneTwin.materials }
                  : {}),
              }
            }
            runtimeDirty = true
            recomputeAndSync()
          }
        }
      } else if (cmd.type === "setParam") {
        updateParamValue(cmd.key, cmd.value)
        recomputeAndSync()
      }
    })
  }

  const isEditableKeyTarget = (target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) return false
    const tag = target.tagName
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (isEditableKeyTarget(e.target)) return
    const laserDelta = resolvePresenterLaserKeyDelta({
      key: e.key,
      ctrlKey: e.ctrlKey,
      metaKey: e.metaKey,
      altKey: e.altKey,
    })
    if (laserDelta !== null && project.deployment?.appControlEnabled !== false && boards.length > 1) {
      e.preventDefault()
      if (laserDelta > 0) nextBoard()
      else prevBoard()
      return
    }
    const activeScene = currentState.doc.activeBoard.scene
    const has3dActive =
      activeScene.view === "scene" ||
      (activeScene.cuboids ?? []).some(
        (c) =>
          !c.hidden &&
          (Boolean(c.twinScene) ||
            Boolean(c.presetId && (c.presetId === "3d-whaletwin" || c.presetId.startsWith("3d-whaletwin-")))),
      )
    if (e.code === "Space" && has3dActive) {
      e.preventDefault()
    }
    if (e.key === "Backspace") {
      for (const l of (activeScene.cuboids ?? []) as EditableLayer[]) {
        if (l.category === "map") {
          host?.map2dDrillBack?.(l.id)
        }
      }
    }
    host?.keyDown(e.code, e.ctrlKey || e.metaKey, e.shiftKey, e.altKey)
    if (e.code === "Escape" && typeof document !== "undefined" && document.pointerLockElement === activeCanvas) {
      document.exitPointerLock?.()
    }
  }
  const onKeyUp = (e: KeyboardEvent) => {
    if (isEditableKeyTarget(e.target)) return
    host?.keyUp(e.code)
  }

  const onViewportResize = () => {
    if (disposed) return
    if (currentState.settings.displayMode !== "responsive") return
    runtimeDirty = true
    recomputeAndSync()
  }

  let viewportResizeObserver: ResizeObserver | null = null
  bindCanvasListeners(activeCanvas)
  if (typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("keyup", onKeyUp)
    window.addEventListener("resize", onViewportResize)
  }
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener("fullscreenchange", onViewportResize)
  }
  if (typeof ResizeObserver !== "undefined") {
    const target = activeCanvas.parentElement ?? activeCanvas
    viewportResizeObserver = new ResizeObserver(onViewportResize)
    viewportResizeObserver.observe(target)
  }

  let userToggledCarousel = false
  let carouselPlaying =
    demoOrder?.mode === "manual"
      ? false
      : demoOrder?.mode === "auto" ||
        demoOrder?.mode === "sequence" ||
        currentState.settings.carouselEnabled === true

  let carouselTimer: ReturnType<typeof setInterval> | null = null
  const clearCarouselTimer = () => {
    if (carouselTimer !== null) {
      clearInterval(carouselTimer)
      carouselTimer = null
    }
  }

  const clearDynamicChartTimers = () => {
    if (rowCarouselTimer !== null) {
      clearInterval(rowCarouselTimer)
      rowCarouselTimer = null
    }
    for (const t of linkageAnimTimers) {
      clearInterval(t)
    }
    linkageAnimTimers.clear()
    linkageAnimIndices.clear()
  }

  const scheduleDynamicChartTimers = () => {
    clearDynamicChartTimers()
    if (disposed) return
    const board = boards[currentIndex] ?? boards[0]!
    const home = homeBoard
    const fore = board.scene.foreboard === undefined ? home.scene.foreboard : board.scene.foreboard
    const back = board.scene.backboard === undefined ? home.scene.backboard : board.scene.backboard

    if ([board.scene, fore, back].some(needsReadingClock)) {
      const clock = setInterval(() => {
        if (disposed) return
        runtimeDirty = true
        recomputeAndSync()
      }, 1000)
      linkageAnimTimers.add(clock)
    }
    const hasCarousel =
      boardHasRowCarousel({ cuboids: (board.scene.cuboids ?? []).map((l) => applyPatchesToLayer(board.id, l)) }) ||
      boardHasRowCarousel(fore ? { cuboids: (fore.cuboids ?? []).map((l) => applyPatchesToLayer("foreboard", l)) } : null) ||
      boardHasRowCarousel(back ? { cuboids: (back.cuboids ?? []).map((l) => applyPatchesToLayer("backboard", l)) } : null)
    if (hasCarousel) {
      rowCarouselTimer = setInterval(() => {
        if (disposed) return
        rowCarouselTick += 1
        runtimeDirty = true
        recomputeAndSync()
      }, 1200)
    }

    const effectiveSources = getEffectiveSources()
    const tablesMap = buildResolvedTablesMap(effectiveSources, liveSourceCache)
    const allLayers = (board.scene.cuboids ?? []).map((l) => applyPatchesToLayer(board.id, l))
    for (const layer of allLayers) {
      if (!layer.chart) continue
      const resolved = resolveLayerChartState(layer, {
        dataSources: effectiveSources,
        resolvedTablesBySourceId: tablesMap,
        dataConditions: runtimeDataConditions,
        projectParams: runtimeParams,
        allLayers,
      })
      const info = extractLinkageBroadcastInfo(layer, resolved.resolvedRows)
      if (!info) continue
      const timer = setInterval(() => {
        if (disposed) return
        const latestLayer = applyPatchesToLayer(board.id, findRawLayerInBoard(board.id, layer.id) ?? layer)
        const latestSources = getEffectiveSources()
        const latestTables = buildResolvedTablesMap(latestSources, liveSourceCache)
        const latestAll = (board.scene.cuboids ?? []).map((l) => applyPatchesToLayer(board.id, l))
        const latestResolved = resolveLayerChartState(latestLayer, {
          dataSources: latestSources,
          resolvedTablesBySourceId: latestTables,
          dataConditions: runtimeDataConditions,
          projectParams: runtimeParams,
          allLayers: latestAll,
        })
        const latestInfo = extractLinkageBroadcastInfo(latestLayer, latestResolved.resolvedRows)
        if (!latestInfo || latestInfo.categories.length === 0) return
        const prevIdx = linkageAnimIndices.get(latestInfo.layerId) ?? -1
        const nextIdx = prevIdx + 1
        if (nextIdx >= latestInfo.categories.length && !latestInfo.loop) {
          clearInterval(timer)
          linkageAnimTimers.delete(timer)
          return
        }
        const catIdx = nextIdx % latestInfo.categories.length
        linkageAnimIndices.set(latestInfo.layerId, catIdx)
        const categoryValue = latestInfo.categories[catIdx]!
        const withoutLayer = linkageSelections.filter((s) => s.sourceLayerId !== latestInfo.layerId)
        linkageSelections = [
          ...withoutLayer,
          {
            sourceLayerId: latestInfo.layerId,
            sourceMode: latestInfo.sourceMode,
            publicSourceId: latestInfo.publicSourceId,
            publicTableId: latestInfo.publicTableId,
            categoryField: latestInfo.categoryField,
            categoryValue,
            seriesIndex: 0,
            dataIndex: catIdx,
          },
        ]
        if (latestInfo.selectionPass?.enabled && latestInfo.selectionPass.paramName) {
          updateParamValue(latestInfo.selectionPass.paramName, categoryValue)
        }
        applyPublished2dTo3dMapLinkage(categoryValue, false, false)
        runtimeDirty = true
        recomputeAndSync()
      }, info.intervalMs)
      linkageAnimTimers.add(timer)
    }
  }

  const scheduleCarousel = () => {
    clearCarouselTimer()
    if (
      !carouselPlaying ||
      (demoOrder?.mode === "manual" && !userToggledCarousel) ||
      boards.length <= 1 ||
      demoSequence.length <= 1
    ) {
      return
    }

    const intervalSec =
      (demoOrder?.mode === "auto" || demoOrder?.mode === "sequence") &&
      typeof demoOrder.intervalSec === "number" &&
      Number.isFinite(demoOrder.intervalSec) &&
      demoOrder.intervalSec > 0
        ? demoOrder.intervalSec
        : currentState.settings.carouselIntervalSec
    const intervalMs = Math.max(1, intervalSec || 3) * 1000

    carouselTimer = setInterval(() => {
      if (disposed) return
      const activeId = (boards[currentIndex] ?? boards[0]!).id
      const seqPos = demoSequence.indexOf(activeId)
      if (seqPos < 0) {
        selectBoard(demoSequence[0]!)
        return
      }
      if (seqPos + 1 < demoSequence.length) {
        selectBoard(demoSequence[seqPos + 1]!)
        return
      }
      if (demoOrder?.loop === false) {
        setCarouselPlaying(false)
        return
      }
      selectBoard(demoSequence[0]!)
    }, intervalMs)
  }

  function setCarouselPlaying(playing: boolean) {
    userToggledCarousel = Boolean(playing)
    carouselPlaying = Boolean(playing)
    if (!carouselPlaying) {
      clearCarouselTimer()
    } else {
      scheduleCarousel()
    }
    options?.onCarouselChange?.(carouselPlaying)
  }

  function selectBoardByIndex(idx: number) {
    const normalized = ((idx % boards.length) + boards.length) % boards.length
    if (normalized === currentIndex) return
    const previous = currentState
    triggerBoardLeave(previous.board)
    clearPublished3dPopups()
    lastActive3dNodeId = undefined
    clearTwinTweenTimer()
    boardEpoch += 1
    for (const timer of activeDelayTimers) {
      clearTimeout(timer)
    }
    activeDelayTimers.clear()
    activeCameraDelayTimers.clear()
    const prevSettings = previous.settings
    currentIndex = normalized
    const nextBoard = boards[currentIndex] ?? boards[0]!
    const resolved = resolveDocumentForBoard(nextBoard)
    currentEffectiveStateMode = resolved.effectiveStateMode
    currentResolvedLayerStateModes = resolved.resolvedLayerStateModes
    syncCanvasStateDataset(currentEffectiveStateMode, currentResolvedLayerStateModes)
    currentMissingSlotLayerIds = resolved.missingSlotLayerIds
    currentState = {
      board: nextBoard,
      doc: resolved.doc,
      settings: resolved.doc.activeBoard.settings ?? DEFAULT_BOARD_SETTINGS,
      wire: resolved.usePrecompiledWire ? project.wires?.get(nextBoard.id) : undefined,
      conditionContext: resolved.conditionContext,
      defaultRows: resolved.defaultRows,
    }
    host?.update(currentState.doc, currentState.wire)
    if (resolved.hasActiveTweens) scheduleTwinTweenTick()
    const targetAnim =
      currentState.settings.carouselAnimation && currentState.settings.carouselAnimation !== "none"
        ? currentState.settings.carouselAnimation
        : prevSettings.carouselAnimation
    const targetAnimDuration =
      currentState.settings.carouselAnimation && currentState.settings.carouselAnimation !== "none"
        ? (currentState.settings.carouselDurationSec ?? 1)
        : (prevSettings.carouselDurationSec ?? 1)
    if (targetAnim && targetAnim !== "none") {
      host?.triggerTransition(
        previous.doc.activeBoard,
        targetAnim,
        targetAnimDuration,
        previous.wire,
      )
    }
    options?.onBoardChange?.(currentState.board)
    iframeBridgeRef?.notifyParent("boardChange", {
      boardId: currentState.board.id,
      boardName: currentState.board.name,
      index: currentIndex,
    })
    options?.onMissingSlotsChange?.(new Set(currentMissingSlotLayerIds))
    triggerBoardAndComponentEnter(currentState.board)
    evaluateDataConditionRules(
      currentState.board,
      resolved.conditionContext,
      resolved.defaultRows,
    )
    scheduleCarousel()
    scheduleDynamicChartTimers()
    renderPublishedMap3dBreadcrumbs()
    schedulePublishedMap3dTour()
    schedulePublishedMap3dTimeline()
    syncPublishedLuaWorker(currentState.board)
  }

  scheduleCarousel()
  scheduleDynamicChartTimers()
  // Lua 5.4 Web Worker starts inside `onStatus({ ready: true })` so `on_init` and early
  // `on_tick` scene mutations are never dropped before Bevy WASM finishes initializing.

  function selectBoard(boardId: string) {
    let idx = boards.findIndex((b) => b.id === boardId)
    if (idx < 0) idx = boards.findIndex((b) => b.name === boardId)
    if (idx >= 0) selectBoardByIndex(idx)
  }

  function prevBoard() {
    if (boards.length <= 1) return
    selectBoardByIndex(currentIndex - 1)
  }

  function nextBoard() {
    if (boards.length <= 1) return
    selectBoardByIndex(currentIndex + 1)
  }

  function setDisplayMode(mode: BoardDisplayMode) {
    displayModeOverride = mode
    runtimeDirty = true
    recomputeAndSync()
  }

  return {
    boards,
    get activeBoardId() {
      return currentState.board.id
    },
    selectBoard,
    prevBoard,
    nextBoard,
    setCarouselPlaying,
    isCarouselPlaying: () => carouselPlaying,
    getDisplayMode: () => currentState.settings.displayMode,
    setDisplayMode,
    setActiveCamera: (cameraId: string) => host?.setActiveCamera(cameraId),
    flyToCameraPreset: (cameraId: string, presetId: string, durationSec = 1.2) =>
      host?.flyToCameraPreset(cameraId, presetId, durationSec),
    setCesiumCameraPose: (
      posX: number,
      posY: number,
      posZ: number,
      targetX: number,
      targetY: number,
      targetZ: number,
    ) => host?.setCesiumCameraPose(posX, posY, posZ, targetX, targetY, targetZ),
    refreshData: () => {
      if (options?.realtimeManaged && options.onRealtimeRefresh) {
        options.onRealtimeRefresh()
        return Promise.resolve()
      }
      return dataRefreshManager.refreshAll()
    },
    getDataSourceIds: () =>
      runtimeSources
        .map((ds) => ds.id)
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0),
    getRealtimeSourceIds: () =>
      runtimeSources
        .filter((ds) => {
          const t = String(ds.connectorType ?? ds.type ?? "").trim().toLowerCase()
          return !REALTIME_LOCAL_CONNECTOR_TYPES.has(t)
        })
        .map((ds) => ds.id)
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0),
    applyRealtimeTable: (sourceId: string, table: ResolvedTable) => {
      if (disposed) return
      // Resolve direct ds.id match or webhook channel alias -> ds.id
      let targetDs = runtimeSources.find((ds) => ds.id === sourceId)
      if (!targetDs) {
        targetDs = runtimeSources.find((ds) => {
          const conn = String(ds.connectorType ?? ds.type ?? "").trim().toLowerCase()
          if (conn !== "webhook") return false
          const cfgChannel =
            typeof ds.config?.channel === "string" ? ds.config.channel.trim() : ""
          if (cfgChannel && cfgChannel === sourceId) return true
          const ep = typeof ds.endpoint === "string" ? ds.endpoint.trim() : ""
          if (ep) {
            const cleaned = ep.split(/[?#]/)[0]?.replace(/\/+$/, "") ?? ""
            const parts = cleaned.split("/").filter(Boolean)
            if (parts.length > 0 && parts[parts.length - 1] === sourceId) return true
          }
          return false
        })
      }
      const canonicalSourceId = targetDs?.id ?? sourceId
      // Canonicalize table.id/table.name against ds.tables so SQL table name and frontend UUID stay aligned
      let canonicalTable = table
      let matchedDef: NonNullable<DataSourceDef["tables"]>[number] | undefined
      if (targetDs?.tables?.length) {
        const dsConn = String(targetDs.connectorType ?? targetDs.type ?? "").trim().toLowerCase()
        matchedDef =
          targetDs.tables.find((t) => t.id === table.id)
          ?? targetDs.tables.find((t) => t.name === table.id || (table.name && t.name === table.name))
          ?? targetDs.tables.find(
            (t) =>
              Boolean(t.eventName)
              && (t.eventName === table.id || (table.name && t.eventName === table.name)),
          )
          ?? targetDs.tables.find((t) => {
            const tid = table.id.toLowerCase()
            const tname = (table.name || "").toLowerCase()
            const ev = (t.eventName || "").toLowerCase()
            return (
              t.name.toLowerCase() === tid
              || (tname && t.name.toLowerCase() === tname)
              || (ev && (ev === tid || (tname && ev === tname)))
            )
          })
        // Single-table sources (Webhook / API / SQL-mode DB / single-table WS) often emit default
        // table_id == sourceId or table_name in ("table", "sql_result", "data"), or for a 1-table
        // webhook a custom top-level payload key (e.g. `{"alerts":[...]}`): align onto the sole
        // defined table so live updates replace static sample rows instead of appending behind prevTables[0]!
        if (!matchedDef && targetDs.tables.length === 1) {
          const tnameLower = (table.name || "").trim().toLowerCase()
          const cfgSel = Array.isArray((targetDs.config as Record<string, unknown> | undefined)?.selectedTables)
            ? ((targetDs.config as Record<string, unknown>).selectedTables as unknown[])
            : []
          const isSingleTableDefault =
            dsConn === "webhook"
            || table.id === canonicalSourceId
            || table.id === sourceId
            || !tnameLower
            || tnameLower === "table"
            || tnameLower === "sql_result"
            || tnameLower === "data"
            || tnameLower === "table_1"
            || cfgSel.length <= 1
          if (isSingleTableDefault) {
            matchedDef = targetDs.tables[0]
          }
        }
        if (matchedDef) {
          canonicalTable = {
            ...table,
            id: matchedDef.id,
            name: matchedDef.name || table.name || matchedDef.id,
          }
        }
      }
      // DEF-DATA-06 & DEF-DATA-14: apply columnSchemas (aliases + type coercion) and table transforms
      // to live pushed realtime frames so published viewers match Editor/Preview semantics.
      const effectiveSchemas = matchedDef?.columnSchemas ?? targetDs?.columnSchemas
      const effectiveTransforms = matchedDef?.transforms
      if ((effectiveSchemas && effectiveSchemas.length > 0) || (effectiveTransforms && effectiveTransforms.length > 0)) {
        canonicalTable = applyColumnSchemasToTable(canonicalTable, effectiveSchemas, effectiveTransforms)
      }
      const existing = liveSourceCache.get(canonicalSourceId)
      const prevTables = existing?.tables
        ? [...existing.tables]
        : targetDs
          ? [...resolveStaticSourceTables(targetDs)]
          : []
      const matchIdx = prevTables.findIndex(
        (t) =>
          t.id === canonicalTable.id
          || (canonicalTable.name && t.name === canonicalTable.name),
      )
      if (matchIdx >= 0) {
        prevTables[matchIdx] = canonicalTable
      } else {
        prevTables.push(canonicalTable)
      }
      liveSourceCache.set(canonicalSourceId, {
        sourceId: canonicalSourceId,
        tables: prevTables,
        rawPayload: null,
        rawText: "",
        elapsedMs: 0,
        logs: [],
        updatedAt: new Date().toISOString(),
      })
      if ((luaWorkerHost || (!canvasEngineReady && projectHasLuaScripts)) && canonicalTable.rows.length > 0) {
        stagePublishedLuaTelemetry(extractLuaTelemetryFromRows(canonicalTable.rows.filter(isPlainRecord)))
      }
      scheduleRealtimeTableFlush()
    },
    registerRealtimeSymbols: (dtdfBytes: Uint8Array) =>
      host?.registerRealtimeSymbols(dtdfBytes) ?? 0,
    applyRealtimeTelemetry: (dtdfBytes: Uint8Array) =>
      host?.applyRealtimeTelemetry(dtdfBytes) ?? 0,
    hasRealtimeTransport: () => host?.hasRealtimeTransport() ?? false,
    connectRealtime: (
      configJson: string,
      onFrame?: (dtdfBytes: Uint8Array) => void,
      onStatus?: (state: string, transport: string, detail: string) => void,
    ) => host?.connectRealtime(configJson, onFrame, onStatus) ?? false,
    disconnectRealtime: () => host?.disconnectRealtime(),
    sendRealtimeSubscribe: (subscribeJson: string) =>
      host?.sendRealtimeSubscribe(subscribeJson) ?? false,
    sendRealtimeControlAction: (
      requestId: string,
      action: string,
      sourceId?: string,
      targetId?: string,
      payloadJson?: string,
    ) => host?.sendRealtimeControlAction(requestId, action, sourceId, targetId, payloadJson) ?? false,
    sendRealtimeRemoteRoom: (roomId: string, role: string, payloadJson: string) =>
      host?.sendRealtimeRemoteRoom(roomId, role, payloadJson) ?? false,
    getRealtimeStats: () => host?.getRealtimeStats() ?? null,
    getParams: () => runtimeParams.map((p) => ({ ...p })),
    setParam: (key: string, value: string) => {
      updateParamValue(key, value)
      recomputeAndSync()
    },
    getMissingSlotLayerIds: () => new Set(currentMissingSlotLayerIds),
    getEffectiveStateMode: (layerId?: string) => {
      if (layerId) {
        return (
          layerStateOverrides.get(layerId) ??
          currentResolvedLayerStateModes.get(layerId) ??
          currentEffectiveStateMode
        )
      }
      if (currentEffectiveStateMode !== "default") return currentEffectiveStateMode
      const overrides = Array.from(layerStateOverrides.values())
      for (let i = overrides.length - 1; i >= 0; i -= 1) {
        if (overrides[i] && overrides[i] !== "default") return overrides[i]!
      }
      for (const sid of currentResolvedLayerStateModes.values()) {
        if (sid && sid !== "default") return sid
      }
      return currentEffectiveStateMode
    },
    dispose() {
      disposed = true
      boardEpoch += 1
      if (realtimeRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(realtimeRafId)
        realtimeRafId = null
      }
      realtimeFlushQueued = false
      clearTwinTweenTimer()
      clearCarouselTimer()
      clearDynamicChartTimers()
      clearPublished3dPopups()
      clearPublishedMap3dBreadcrumbs()
      clearPublishedMap3dTour()
      clearPublishedMap3dTimeline()
      for (const timer of activeDelayTimers) {
        clearTimeout(timer)
      }
      activeDelayTimers.clear()
      activeCameraDelayTimers.clear()
      kitClickDeduper.clear()
      scriptRegistry.clear()
      iframeBridgeRef?.dispose()
      iframeBridgeRef = null
      remoteChannelRef?.dispose()
      remoteChannelRef = null
      canvasEngineReady = false
      pendingLuaTelemetry.clear()
      prevPublishedLuaDataSigs.clear()
      luaExtensionBridge?.notifyLifecyclePhase("destroy")
      luaExtensionBridge?.dispose()
      luaExtensionBridge = null
      luaWorkerHost?.dispose()
      jsExtensionHost?.dispose()
      jsExtensionHost = null
      luaWorkerHost = null
      loadedLuaBoardId = null
      dataRefreshManager.dispose()
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("dt:refresh-data", onRefreshDataEvent)
        window.removeEventListener("dt:switch-state", onSwitchStateEvent)
        window.removeEventListener("dt:update-param", onUpdateParamEvent)
        window.removeEventListener("dt:payload-write", onPayloadWriteEvent)
        window.removeEventListener("dt:clear-payload", onClearPayloadEvent)
        window.removeEventListener("dt:navigate-board", onNavigateBoardEvent)
        window.removeEventListener("dt:guest-logout", onGuestLogoutEvent)
        window.removeEventListener("dt:dev-event", onExternalDevEvent)
        window.removeEventListener("dt:interaction-event", onExternalInteractionEvent)
        window.removeEventListener("dt:control-popup", onControlPopupEvent)
        window.removeEventListener("dt:control-custom", onControlCustomEvent)
        window.removeEventListener("dt:control-carousel", onControlCarouselEvent)
        window.removeEventListener("dt:run-script", onRunScriptEvent)
        window.removeEventListener("dt:noop-payload", onNoopPayloadEvent)
        window.removeEventListener("dt:focus-object-view", onFocusObjectViewEvent)
        window.removeEventListener("dt:layer-visibility", onLayerVisibilityEvent)
        window.removeEventListener("dt:twin-3d-fx", onTwin3dFxEvent)
        window.removeEventListener("dt:lua-telemetry", onLuaTelemetryEvent)
      }
      unbindCanvasListeners(activeCanvas)
      if (typeof window !== "undefined") {
        window.removeEventListener("keydown", onKeyDown)
        window.removeEventListener("keyup", onKeyUp)
        window.removeEventListener("resize", onViewportResize)
      }
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("fullscreenchange", onViewportResize)
      }
      viewportResizeObserver?.disconnect()
      host?.dispose()
    },
  }
}
