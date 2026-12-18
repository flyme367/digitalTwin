import { Builder, ByteBuffer } from "flatbuffers"
import { ChartRenderer } from "./renderer"
import { ControlRenderer } from "@/controls/renderer"
import { controlForLayer } from "@/controls/catalog"
import { boardHeight, boardWidth } from "@/lib/boardGeometry"
import {
  applyFluidBoardLayout,
  applyFluidGroupLayouts,
  hasFluidGroupLayouts,
  applyResponsiveBoardLayout,
  resolvePreviewDisplayMode,
} from "@/lib/boardResponsiveLayout"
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
import { normalizeSceneCharts } from "@/lib/chartDocuments"
import {
  DataRefreshManager,
  boardHasRowCarousel,
  boardHasTwinBindings,
  buildConditionContext,
  evaluateDataCondition,
  evaluateStateConditions,
  extractLinkageBroadcastInfo,
  parseCsvTextLocal,
  parsePayloadToTables,
  resolveLayerChartState,
  resolveSceneWithTwinDataBindings,
  resolveStateLayer,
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
  resolveLayerEffectiveStateId,
  type BoardStateOverridesMap,
  type StateConfigEntry as UnifiedStateConfigEntry,
} from "@/lib/componentStates"
import {
  buildExtensionFunctionBody,
  CESIUM_VIEWER_ANTI_PATTERN_WARNING,
  createDualExtensionClass,
  createMountedCesiumBridge,
  createShanhaibiBoardScriptRegistry,
  detectCesiumViewerAntiPattern,
  hydrateExtensionClassInstance,
  invokeExtensionDefaultLifecycle,
  parseTwinExtensionHook,
  parseTwinExtensionLanguage,
  parseTwinExtensionSettingsJson,
  SCRIPT_DESCRIPTOR_GLOBALS,
  stripTwinExtensionHookPragma,
  type ExtensionExecutionEnvelope,
  type ShanhaibiElementHandle,
} from "@/lib/cesiumCompatBridge"
import {
  LuaScriptWorkerHost,
  collectChangedBoundRowsLuaTelemetry,
  collectLua54ScriptsFromScene,
  collectLuaNodeSnapshotsFromScene,
  extractLuaTelemetryFromRows,
} from "@/lib/luaScriptHost"
import type { LuaTelemetrySample } from "@/lib/luaScriptWire"
import {
  installShanhaibiIframeBridge,
  type InstalledShanhaibiIframeBridge,
} from "@/lib/shanhaibiIframeBridge"
import {
  isSearchControlLayer,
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
  type ShanhaibiRemoteChannelHandle,
} from "@/lib/shanhaibiRemoteControlBridge"
import {
  DEFAULT_BOARD_SETTINGS,
  isWhaleTwinLayer,
  type BoardDisplayMode,
  type DevScriptEntry,
  type DevScriptHook,
  type EditableLayer,
  type EditorStateItem,
  type InteractionRule,
  type WidgetConfig,
} from "@/lib/editorTypes"
import {
  MEDIA_INTERACTION_TRIGGERS,
  applyTwin3dFxActionToBoardScene,
  applyTwinNodeStateOverridesToScene,
  isMediaInteractionAction,
  isTwin3dFxAction,
  pointerInteractionTrigger,
  twinInteractionRuleToLayerRule,
  type Twin3dFxAction,
} from "@/lib/layerInteractions"
export { twinInteractionRuleToLayerRule } from "@/lib/layerInteractions"
import type { Cuboid, ProjectBoard, Scene } from "@/lib/projects"
import {
  applyKitRuntimeToLayers,
  handleKitLayerClick,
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

function colorHex(color: Cuboid["color"]) {
  return `#${color
    .map((value) =>
      Math.round(Math.max(0, Math.min(1, value)) * 255)
        .toString(16)
        .padStart(2, "0")
    )
    .join("")}`
}

/** Legacy DOM + per-chart mount kept for compatibility. */
export function mountPublishedBoard(canvas: HTMLCanvasElement, scene: Scene) {
  const board = document.createElement("div")
  board.className = "board-layers"
  canvas.insertAdjacentElement("afterend", board)
  const surfaces: { dispose(): void }[] = []

  ;(scene.cuboids ?? []).forEach((layer, index) => {
    if (layer.hidden) return
    const control = controlForLayer(layer)
    const element = document.createElement("div")
    element.className = "board-layer"
    Object.assign(element.style, {
      left: `${((layer.center[0] - layer.size[0] / 2 + boardWidth / 2) / boardWidth) * 100}%`,
      top: `${((layer.center[2] - layer.size[2] / 2 + boardHeight / 2) / boardHeight) * 100}%`,
      width: `${(layer.size[0] / boardWidth) * 100}%`,
      height: `${(layer.size[2] / boardHeight) * 100}%`,
      backgroundColor: layer.chart || control ? "transparent" : colorHex(layer.color),
    })
    board.append(element)
    if (!layer.chart && !control) return
    const chartCanvas = document.createElement("canvas")
    chartCanvas.setAttribute("aria-label", layer.name ?? (control ? "控件" : "图表"))
    element.append(chartCanvas)
    const onError = (error: unknown) => {
      console.error("组件渲染失败", error)
      const message = document.createElement("output")
      message.textContent = error instanceof Error ? error.message : "组件加载失败"
      element.append(message)
    }
    if (control) {
      surfaces.push(
        new ControlRenderer(
          chartCanvas,
          {
            id: layer.id ?? `layer-${index}`,
            name: layer.name ?? "控件",
            color: colorHex(layer.color),
            control,
          },
          true,
          onError
        )
      )
    } else if (layer.chart) {
      surfaces.push(
        new ChartRenderer(
          chartCanvas,
          {
            id: layer.id ?? `layer-${index}`,
            name: layer.name ?? "图表",
            color: colorHex(layer.color),
            chart: layer.chart,
          },
          true,
          onError
        )
      )
    }
  })

  const resize = () => {
    const width = canvas.clientWidth
    const height = canvas.clientHeight
    const scale = 0.9 * Math.min(width / boardWidth, height / boardHeight)
    const boardWidthPx = boardWidth * scale
    const boardHeightPx = boardHeight * scale
    Object.assign(board.style, {
      left: `${(width - boardWidthPx) / 2}px`,
      top: `${(height - boardHeightPx) / 2}px`,
      width: `${boardWidthPx}px`,
      height: `${boardHeightPx}px`,
    })
  }
  resize()

  return {
    resize,
    dispose() {
      surfaces.forEach((surface) => surface.dispose())
      board.remove()
    },
  }
}

export type MountPublishedProjectOptions = {
  capabilities?: RuntimeCapabilityReport
  initialParams?: Record<string, string>
  onBoardChange?: (board: ProjectBoard) => void
  onStatus?: (status: TwinHostStatus) => void
  onCanvasReplaced?: (nextCanvas: HTMLCanvasElement, prevCanvas: HTMLCanvasElement) => void
  onTelemetry?: (telemetry: EngineTelemetry) => void
  onGuestLogout?: () => void
  onParamsChange?: (params: ProjectParamItem[]) => void
  onCarouselChange?: (playing: boolean) => void
  onMissingSlotsChange?: (missingLayerIds: ReadonlySet<string>) => void
  onWidgetInteraction?: (event: Extract<TwinCanvasEvent, { type: "widgetInteraction" }>) => void
  onFullscreenControl?: (mode?: string) => void
  onScriptError?: (error: unknown, info: { layerId: string; scriptName: string }) => void
}

type StoredDevScript = DevScriptEntry & {
  settingsJson?: string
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

function isArrayIndex(key: string): boolean {
  return /^(0|[1-9]\d*)$/.test(key)
}

function setPathParts(target: PlainRecord, parts: readonly string[], value: unknown): PlainRecord {
  if (parts.length === 0) return target
  const write = (container: unknown, idx: number): unknown => {
    const key = parts[idx]!
    if (idx === parts.length - 1) {
      if (Array.isArray(container) && isArrayIndex(key)) {
        const nextArr = [...container]
        nextArr[Number(key)] = value
        return nextArr
      }
      const base = isPlainRecord(container) ? container : {}
      return { ...base, [key]: value }
    }
    const nextKey = parts[idx + 1]!
    if (Array.isArray(container) && isArrayIndex(key)) {
      const nextArr = [...container]
      const arrIdx = Number(key)
      const child = nextArr[arrIdx]
      const childContainer =
        Array.isArray(child) || isPlainRecord(child)
          ? child
          : isArrayIndex(nextKey)
            ? []
            : {}
      nextArr[arrIdx] = write(childContainer, idx + 1)
      return nextArr
    }
    const base = isPlainRecord(container) ? container : {}
    const child = base[key]
    const childContainer =
      Array.isArray(child) || isPlainRecord(child)
        ? child
        : isArrayIndex(nextKey)
          ? []
          : {}
    return { ...base, [key]: write(childContainer, idx + 1) }
  }
  return write(target, 0) as PlainRecord
}

function getPathParts(target: unknown, parts: readonly string[]): unknown {
  let cur: unknown = target
  for (const part of parts) {
    if (cur === null || cur === undefined || typeof cur !== "object") return undefined
    cur = Array.isArray(cur)
      ? (isArrayIndex(part) ? cur[Number(part)] : undefined)
      : (cur as PlainRecord)[part]
  }
  return cur
}

function getDotPath(target: unknown, path: string): unknown {
  const parts = path.split(".").map((p) => p.trim()).filter(Boolean)
  return getPathParts(target, parts)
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
    let payload: unknown = ds.config?.cachedData
    if (payload === undefined && ds.sampleJson) {
      const conn = ds.connectorType ?? ds.type
      const trimmed = ds.sampleJson.trim()
      if (conn === "csv" && trimmed && !trimmed.startsWith("[") && !trimmed.startsWith("{")) {
        payload = parseCsvTextLocal(
          ds.sampleJson,
          typeof ds.config?.delimiter === "string" && ds.config.delimiter ? ds.config.delimiter : ",",
          ds.config?.headerRow !== false,
        )
      } else {
        try {
          payload = JSON.parse(ds.sampleJson)
        } catch {
          payload = []
        }
      }
    }
    map.set(ds.id, parsePayloadToTables(payload ?? [], ds))
  }
  return map
}

function getScriptsForLayer(layer: EditableLayer): StoredDevScript[] {
  const out: StoredDevScript[] = []
  const raw = layer.chart
    ? (layer.chart.data as PlainRecord | undefined)?.tBarScripts
    : (layer.widgetConfig as PlainRecord | undefined)?.tBarScripts
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isPlainRecord(item) && typeof item.code === "string") {
        out.push(item as StoredDevScript)
      }
    }
  }
  if (Array.isArray(layer.twinScene?.extensions)) {
    for (const ext of layer.twinScene.extensions) {
      if (!ext || typeof ext.code !== "string") continue
      const settingsJson = parseTwinExtensionSettingsJson(ext)
      out.push({
        id: ext.id,
        name: ext.name,
        language: parseTwinExtensionLanguage(ext),
        hook: parseTwinExtensionHook(ext),
        enabled: ext.enabled,
        code: stripTwinExtensionHookPragma(ext.code),
        ...(settingsJson ? { settingsJson } : {}),
      })
    }
  }
  return out
}

function getSceneExtensionScripts(scene?: Scene | null): StoredDevScript[] {
  if (!scene || !Array.isArray(scene.extensions)) return []
  const out: StoredDevScript[] = []
  for (const ext of scene.extensions) {
    if (!ext || typeof ext.code !== "string") continue
    const settingsJson = parseTwinExtensionSettingsJson(ext)
    out.push({
      id: ext.id,
      name: ext.name,
      language: parseTwinExtensionLanguage(ext),
      hook: parseTwinExtensionHook(ext),
      enabled: ext.enabled,
      code: stripTwinExtensionHookPragma(ext.code),
      ...(settingsJson ? { settingsJson } : {}),
    })
  }
  return out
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
  // Track mounted & ready script keys per board+layer+script so each hook runs once per board visit
  const mountedScriptsRan = new Set<string>()
  const readyScriptsRan = new Set<string>()
  const mountedDefaultExports = new Map<string, unknown>()
  const mountedInstancesByTargetKey = new Map<string, unknown[]>()
  let extensionUpdateRafId: number | null = null
  let lastExtensionUpdateMs = 0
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
  let latestBoundRowsByNode = new Map<string, Row[]>()
  let twinTweenTimer: { kind: "raf" | "timeout"; id: number | ReturnType<typeof setTimeout> } | null = null
  const emittedE8Diagnostics = new Set<string>()
  let host: TwinCanvasHost | undefined
  let inUpdateHook = false
  // Track edge-triggered data-condition rules
  const conditionRuleStates = new Map<string, boolean>()
  // Track last clicked chart element per layer for cancelTrigger toggle
  const lastElementKeyByLayer = new Map<string, string>()
  // Track layers where `layer-click` just fired in the current microtask batch to prevent double `click` rules
  const clickHandledInBatch = new Set<string>()
  const kitClickDeduper = createKitClickDeduper()
  // Registered custom event handlers from Extension.on(...)
  const extensionEventListeners = new Map<string, Set<(payload: unknown) => void>>()
  const extensionListenersByBoard = new Map<
    string,
    Array<{ eventName: string; handler: (payload: unknown) => void }>
  >()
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
  let canvasEngineReady = false
  const projectHasLuaScripts = boards.some((b) => collectLua54ScriptsFromScene(b.scene).length > 0)
  const pendingLuaTelemetry = new Map<string, LuaTelemetrySample>()
  const pushedPublishedBoundRowSigs = new Map<string, string>()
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

  function syncPublishedLuaWorker(targetBoard: ProjectBoard) {
    pushedPublishedBoundRowSigs.clear()
    if (!canvasEngineReady || disposed || typeof Worker === "undefined") {
      luaWorkerHost?.dispose()
      luaWorkerHost = null
      return
    }
    const scripts = collectLua54ScriptsFromScene(targetBoard.scene)
    if (scripts.length === 0) {
      luaWorkerHost?.dispose()
      luaWorkerHost = null
      return
    }
    let created = false
    if (!luaWorkerHost) {
      luaWorkerHost = new LuaScriptWorkerHost({
        fixedHz: 5,
        getNodeSnapshots: () =>
          collectLuaNodeSnapshotsFromScene(
            currentState.doc.activeBoard.scene ?? (boards[currentIndex] ?? boards[0])?.scene,
          ),
        getCanvasHost: () => host,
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
    luaWorkerHost.loadScripts(scripts)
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
      if (runScriptsForHook("click", layerId, ev)) {
        recomputeAndSync()
      }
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
    if (!found.layer.chart) {
      return { boardId: found.boardId, layer: resolveStateLayer(found.layer, layerStateMode) }
    }
    const board = boards[currentIndex] ?? boards[0]!
    const allLayers = getKitResolvedLayersForScene(board.id, board.scene.cuboids ?? [])
    const res = resolveLayerChartState(found.layer, {
      dataSources: effectiveSources,
      resolvedTablesBySourceId: tablesMap,
      dataConditions: runtimeDataConditions,
      projectParams: runtimeParams,
      linkageSelections,
      allLayers,
    })
    return {
      boardId: found.boardId,
      layer: resolveStateLayer({ ...found.layer, chart: res.chartState }, layerStateMode),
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
      const board = boards[currentIndex] ?? boards[0]
      if (!board) return []
      return (board.scene.cuboids ?? []).map((raw) => applyPatchesToLayer(board.id, raw))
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
      const optObj = (found.layer.chart?.data.chart as PlainRecord | undefined) ?? {}
      if (path === undefined) return structuredClone(optObj)
      const parts = Array.isArray(path)
        ? path.map(String).map((p) => p.trim()).filter(Boolean)
        : String(path).replace(/^chart\./, "").split(".").map((p) => p.trim()).filter(Boolean)
      if (parts.length === 0) return structuredClone(optObj)
      if (parts[0] === "basic" && parts.length >= 2) {
        const k = parts[1]!
        if (k === "opacity") return Math.round((found.layer.opacity ?? 1) * 100)
        if (k === "hidden") return Boolean(found.layer.hidden)
        if (k === "rotation") return found.layer.rotation ?? 0
        const c = found.layer.center ?? [0, 0, 0]
        const s = found.layer.size ?? [4, 1, 2]
        if (k === "x") return c[0]
        if (k === "y") return c[2]
        if (k === "width") return s[0]
        if (k === "height") return s[2]
      }
      let cur: unknown = optObj
      for (const seg of parts) {
        if (cur === null || cur === undefined || typeof cur !== "object") return undefined
        cur = (cur as Record<string, unknown>)[seg]
      }
      return cur !== undefined ? structuredClone(cur) : undefined
    },
    writeLayerOption: (targetLayerId, pathOrPatch, value) => {
      const found = getUnstrippedLayer(targetLayerId)
      if (!found) return
      const parts = Array.isArray(pathOrPatch)
        ? pathOrPatch.map(String).filter(Boolean)
        : typeof pathOrPatch === "string"
          ? pathOrPatch.replace(/^chart\./, "").split(".").filter(Boolean)
          : null
      if (parts && parts.length >= 2 && parts[0] === "basic") {
        const k = parts[1]!
        if (k === "opacity" && Number.isFinite(Number(value))) {
          setLayerPatch(found.boardId, targetLayerId, {
            opacity: Math.max(0, Math.min(1, Number(value) / 100)),
          })
          recomputeAndSync()
          return
        }
        if (k === "hidden") {
          setLayerPatch(found.boardId, targetLayerId, { hidden: Boolean(value) })
          recomputeAndSync()
          return
        }
      }
      if (parts && parts.length > 0 && found.layer.chart) {
        const prevChart = ((found.layer.chart.data.chart as PlainRecord | undefined) ?? {})
        const nextChart = structuredClone(prevChart)
        let cur: PlainRecord = nextChart
        for (let i = 0; i < parts.length - 1; i += 1) {
          const seg = parts[i]!
          if (!cur[seg] || typeof cur[seg] !== "object" || Array.isArray(cur[seg])) {
            cur[seg] = {}
          }
          cur = cur[seg] as PlainRecord
        }
        cur[parts[parts.length - 1]!] = value
        setChartOptionPatch(found.boardId, targetLayerId, { [parts[0]!]: nextChart[parts[0]!] })
        recomputeAndSync()
      } else if (!parts && isPlainRecord(pathOrPatch) && found.layer.chart) {
        setChartOptionPatch(found.boardId, targetLayerId, pathOrPatch)
        recomputeAndSync()
      }
    },
    readLayerRows: (targetLayerId) => {
      const found = findBoardLayerWithState(targetLayerId)
      const rows = (found?.layer.chart?.data as PlainRecord | undefined)?.rows
      return Array.isArray(rows) ? (structuredClone(rows) as Record<string, unknown>[]) : []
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
        return targetLayer?.chart?.data.chart ?? targetLayer?.widgetConfig ?? null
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
    getExtensionInstancesForTarget: (targetKey) => {
      return [...(mountedInstancesByTargetKey.get(targetKey) ?? [])]
    },
    onApplySelection: (targetId, selectionRecord) => {
      const activeBoard = boards[currentIndex] ?? boards[0]
      if (!activeBoard || !targetId) return
      setLayerPatch(activeBoard.id, targetId, {
        widgetConfig: { activeSelectionTransfer: selectionRecord } as EditableLayer["widgetConfig"],
      })
      recomputeAndSync()
    },
    onWithdrawSelection: (targetId) => {
      const activeBoard = boards[currentIndex] ?? boards[0]
      if (!activeBoard || !targetId) return
      setLayerPatch(activeBoard.id, targetId, {
        widgetConfig: { activeSelectionTransfer: undefined } as EditableLayer["widgetConfig"],
      })
      recomputeAndSync()
    },
    onApplyLinkage: (targetId, filter, sourceLayerId) => {
      const entries = Object.entries(filter)
      if (entries.length === 0) return
      const [col, val] = entries[0]!
      const effSourceId = sourceLayerId || targetId || "__script__"
      const srcLayer = getUnstrippedLayer(effSourceId)?.layer
      const srcData = (srcLayer?.chart?.data ?? {}) as PlainRecord
      const sourceMode =
        srcData.sourceMode === "public" || srcData.dataSourceMode === "public" ? "public" : "local"
      linkageSelections = [
        ...linkageSelections.filter((s) => s.sourceLayerId !== effSourceId),
        {
          sourceLayerId: effSourceId,
          sourceMode,
          ...(typeof srcData.publicSourceId === "string"
            ? { publicSourceId: srcData.publicSourceId }
            : {}),
          ...(typeof srcData.publicTableId === "string"
            ? { publicTableId: srcData.publicTableId }
            : {}),
          categoryField: col,
          categoryValue: String(val ?? ""),
          row: filter,
        },
      ]
      runtimeDirty = true
      recomputeAndSync()
    },
    onWithdrawLinkage: (targetId, sourceLayerId) => {
      linkageSelections = linkageSelections.filter(
        (s) => s.sourceLayerId !== (sourceLayerId || targetId || "__script__"),
      )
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

  function ensurePublishedExtensionUpdateLoop() {
    if (typeof requestAnimationFrame !== "function") return
    const hasActiveUpdater = Array.from(mountedDefaultExports.values()).some(
      (inst) =>
        Boolean(inst) &&
        typeof inst === "object" &&
        typeof (inst as { update?: unknown }).update === "function",
    )
    if (!hasActiveUpdater || disposed) {
      if (extensionUpdateRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(extensionUpdateRafId)
        extensionUpdateRafId = null
      }
      return
    }
    if (extensionUpdateRafId !== null) return
    lastExtensionUpdateMs = typeof performance !== "undefined" ? performance.now() : Date.now()
    const stepFrame = (nowMs: number) => {
      extensionUpdateRafId = null
      if (disposed) return
      const dtSec = Math.min(0.1, Math.max(0.001, (nowMs - lastExtensionUpdateMs) / 1000))
      lastExtensionUpdateMs = nowMs
      if (runScriptsForHook("update", undefined, { dtSec })) {
        recomputeAndSync()
      }
      ensurePublishedExtensionUpdateLoop()
    }
    extensionUpdateRafId = requestAnimationFrame(stepFrame)
  }

  function createScriptContext(
    boardId: string,
    layer: EditableLayer,
    script: StoredDevScript,
    triggerPayload?: unknown,
    extraCtx?: {
      callbacks?: ChartInteractionCallbacks
      rule?: InteractionRule
      hookName?: DevScriptHook
      exportCacheKey?: string
      targetNodeId?: string
      dispatchedElementKeys?: Set<string>
    },
  ) {
    const chartData = (layer.chart?.data ?? {}) as PlainRecord
    let nextOpt = { ...(chartData.chart as PlainRecord | undefined) }
    const initialOptJson = JSON.stringify(nextOpt)
    let selfDelta: PlainRecord = {}
    let sideEffectDirty = false
    const fullData = Array.isArray(chartData.rows) ? chartData.rows : []

    const BASIC_KEYS = new Set(["opacity", "hidden", "rotation", "x", "y", "width", "height"])

    const normalizeParts = (path: string | readonly (string | number)[]): string[] =>
      Array.isArray(path)
        ? path.map(String).map((p) => p.trim()).filter(Boolean)
        : String(path).replace(/^chart\./, "").split(".").map((p) => p.trim()).filter(Boolean)

    const readBasicProp = (targetLayer: EditableLayer, key: string): unknown => {
      if (key === "opacity") return Math.round((targetLayer.opacity ?? 1) * 100)
      if (key === "hidden") return Boolean(targetLayer.hidden)
      if (key === "rotation") return targetLayer.rotation ?? 0
      const c = targetLayer.center ?? [0, 0, 0]
      const s = targetLayer.size ?? [4, 1, 2]
      if (key === "x") return c[0]
      if (key === "y") return c[2]
      if (key === "width") return s[0]
      if (key === "height") return s[2]
      return undefined
    }

    const writeBasicProp = (targetBoardId: string, targetLayerId: string, key: string, value: unknown) => {
      if (key === "opacity") {
        const num = Number(value)
        if (Number.isFinite(num)) {
          setLayerPatch(targetBoardId, targetLayerId, { opacity: Math.max(0, Math.min(1, num / 100)) })
          sideEffectDirty = true
        }
        return
      }
      if (key === "hidden") {
        setLayerPatch(targetBoardId, targetLayerId, { hidden: Boolean(value) })
        sideEffectDirty = true
        return
      }
      if (key === "rotation") {
        const num = Number(value)
        if (Number.isFinite(num)) {
          setLayerPatch(targetBoardId, targetLayerId, { rotation: num })
          sideEffectDirty = true
        }
        return
      }
      const curLayer = getUnstrippedLayer(targetLayerId)?.layer ?? layer
      if (key === "x" || key === "y") {
        const num = Number(value)
        if (Number.isFinite(num)) {
          const prevC = curLayer.center ?? [0, 0, 0]
          const nextC: [number, number, number] = [prevC[0], prevC[1], prevC[2]]
          if (key === "x") nextC[0] = num
          else nextC[2] = num
          setLayerPatch(targetBoardId, targetLayerId, { center: nextC })
          sideEffectDirty = true
        }
        return
      }
      if (key === "width" || key === "height") {
        const num = Number(value)
        if (Number.isFinite(num)) {
          const prevS = curLayer.size ?? [4, 1, 2]
          const nextS: [number, number, number] = [prevS[0], prevS[1], prevS[2]]
          if (key === "width") nextS[0] = num
          else nextS[2] = num
          setLayerPatch(targetBoardId, targetLayerId, { size: nextS })
          sideEffectDirty = true
        }
      }
    }

    const syncEchartsOptionAliases = (
      opt: PlainRecord,
      parts: readonly string[],
      val: unknown,
    ): { opt: PlainRecord; extraKeys: string[] } => {
      if (parts[0] === "color") {
        if (parts.length === 1) {
          const colorsVal = Array.isArray(val)
            ? [...val]
            : typeof val === "string" && val.trim()
              ? [val]
              : undefined
          if (colorsVal !== undefined) {
            return { opt: { ...opt, colors: colorsVal }, extraKeys: ["colors"] }
          }
        } else if (parts.length === 2 && isArrayIndex(parts[1]!)) {
          const prevColors = Array.isArray(opt.colors) && opt.colors.length > 0
            ? [...(opt.colors as unknown[])]
            : Array.isArray(opt.color)
              ? [...(opt.color as unknown[])]
              : typeof opt.color === "string" && opt.color.trim()
                ? [opt.color]
                : []
          prevColors[Number(parts[1])] = val
          return { opt: { ...opt, colors: prevColors }, extraKeys: ["colors"] }
        }
      }
      if (parts[0] === "series" && parts.length === 3 && isArrayIndex(parts[1]!) && parts[2] === "name") {
        const prevLabels = Array.isArray(opt.seriesLabels) ? [...(opt.seriesLabels as unknown[])] : []
        prevLabels[Number(parts[1])] = val
        return { opt: { ...opt, seriesLabels: prevLabels }, extraKeys: ["seriesLabels"] }
      }
      return { opt, extraKeys: [] }
    }

    const syncEchartsPatchAliases = (baseOpt: PlainRecord, patch: PlainRecord): PlainRecord => {
      const next = { ...patch }
      if (next.color !== undefined && next.colors === undefined) {
        if (Array.isArray(next.color)) next.colors = [...next.color]
        else if (typeof next.color === "string" && next.color.trim()) next.colors = [next.color]
      }
      if (Array.isArray(next.series) && next.seriesLabels === undefined) {
        const prevLabels = Array.isArray(baseOpt.seriesLabels) ? [...(baseOpt.seriesLabels as unknown[])] : []
        let changed = false
        next.series.forEach((item, idx) => {
          if (isPlainRecord(item) && typeof item.name === "string" && item.name.trim()) {
            prevLabels[idx] = item.name
            changed = true
          }
        })
        if (changed) next.seriesLabels = prevLabels
      }
      return next
    }

    const applyTargetOption = (
      targetId: string,
      keyOrPatch: string | readonly (string | number)[] | PlainRecord,
      value?: unknown,
    ) => {
      const resolvedTarget = !targetId || targetId === "__self__" ? layer.id : targetId
      const targetEntry = getUnstrippedLayer(resolvedTarget)
      if (!targetEntry) return
      if (Array.isArray(keyOrPatch) || typeof keyOrPatch === "string") {
        const parts = normalizeParts(keyOrPatch)
        if (parts.length === 0) return
        if (parts[0] === "basic" && parts.length >= 2 && BASIC_KEYS.has(parts[1]!)) {
          writeBasicProp(targetEntry.boardId, resolvedTarget, parts[1]!, value)
          return
        }
        const rootKey = parts[0]
        if (resolvedTarget === layer.id) {
          const updated = setPathParts(nextOpt, parts, value)
          const aliased = syncEchartsOptionAliases(updated, parts, value)
          nextOpt = aliased.opt
          const patchDelta: PlainRecord = {}
          if (rootKey) patchDelta[rootKey] = nextOpt[rootKey]
          for (const k of aliased.extraKeys) patchDelta[k] = nextOpt[k]
          selfDelta = { ...selfDelta, ...patchDelta }
        } else {
          const prevTargetChart = ((targetEntry.layer.chart?.data.chart as PlainRecord | undefined) ?? {})
          const updatedTarget = setPathParts(prevTargetChart, parts, value)
          const aliased = syncEchartsOptionAliases(updatedTarget, parts, value)
          const patchDelta: PlainRecord = {}
          if (rootKey) patchDelta[rootKey] = aliased.opt[rootKey]
          for (const k of aliased.extraKeys) patchDelta[k] = aliased.opt[k]
          if (Object.keys(patchDelta).length > 0) {
            setChartOptionPatch(targetEntry.boardId, resolvedTarget, patchDelta)
            sideEffectDirty = true
          }
        }
      } else if (isPlainRecord(keyOrPatch)) {
        const rest: PlainRecord = { ...keyOrPatch }
        if (isPlainRecord(keyOrPatch.basic)) {
          const remainingBasic: PlainRecord = {}
          for (const [k, v] of Object.entries(keyOrPatch.basic)) {
            if (BASIC_KEYS.has(k)) {
              writeBasicProp(targetEntry.boardId, resolvedTarget, k, v)
            } else {
              remainingBasic[k] = v
            }
          }
          if (Object.keys(remainingBasic).length > 0) {
            rest.basic = remainingBasic
          } else {
            delete rest.basic
          }
        }
        if (Object.keys(rest).length > 0) {
          if (resolvedTarget === layer.id) {
            const aliasedRest = syncEchartsPatchAliases(nextOpt, rest)
            nextOpt = { ...nextOpt, ...aliasedRest }
            selfDelta = { ...selfDelta, ...aliasedRest }
          } else {
            const prevTargetChart = ((targetEntry.layer.chart?.data.chart as PlainRecord | undefined) ?? {})
            const aliasedRest = syncEchartsPatchAliases(prevTargetChart, rest)
            setChartOptionPatch(targetEntry.boardId, resolvedTarget, aliasedRest)
            sideEffectDirty = true
          }
        }
      }
    }

    const readTargetOption = (targetId: string, path?: string | readonly (string | number)[]): unknown => {
      const resolvedTarget = !targetId || targetId === "__self__" ? layer.id : targetId
      const targetEntry = resolvedTarget === layer.id
        ? { boardId, layer: getUnstrippedLayer(layer.id)?.layer ?? layer }
        : getUnstrippedLayer(resolvedTarget)
      const optObj = resolvedTarget === layer.id
        ? nextOpt
        : ((targetEntry?.layer.chart?.data.chart as PlainRecord | undefined) ?? {})
      if (path === undefined) return structuredClone(optObj)
      const parts = normalizeParts(path)
      if (parts.length === 0) return structuredClone(optObj)
      if (parts[0] === "basic" && parts.length >= 2 && BASIC_KEYS.has(parts[1]!) && targetEntry) {
        return readBasicProp(targetEntry.layer, parts[1]!)
      }
      return structuredClone(getPathParts(optObj, parts))
    }

    const getOption = (...args: unknown[]) => {
      if (args.length === 0 || args[0] === undefined) {
        return structuredClone(nextOpt)
      }
      if (args.length >= 2 && typeof args[0] === "string") {
        return readTargetOption(args[0], args[1] as string | readonly (string | number)[])
      }
      const arg0 = args[0]
      if (typeof arg0 === "string") {
        if (arg0 === "__self__" || arg0 === layer.id) {
          return structuredClone(nextOpt)
        }
        if (getUnstrippedLayer(arg0)) {
          return readTargetOption(arg0)
        }
        return readTargetOption(layer.id, arg0)
      }
      if (Array.isArray(arg0)) {
        return readTargetOption(layer.id, arg0 as readonly (string | number)[])
      }
      return structuredClone(nextOpt)
    }

    const setOption = (...args: unknown[]) => {
      if (args.length >= 3) {
        if (typeof args[0] === "string" && (Array.isArray(args[1]) || typeof args[1] === "string")) {
          applyTargetOption(args[0], args[1] as string | readonly (string | number)[], args[2])
        } else if (typeof args[0] === "string" && isPlainRecord(args[1])) {
          applyTargetOption(args[0], args[1])
        }
        return
      }
      if (args.length === 2) {
        if (Array.isArray(args[0])) {
          applyTargetOption(layer.id, args[0] as readonly (string | number)[], args[1])
        } else if (typeof args[0] === "string") {
          if (
            isPlainRecord(args[1]) &&
            (args[0] === "__self__" || args[0] === layer.id || Boolean(getUnstrippedLayer(args[0])))
          ) {
            applyTargetOption(args[0], args[1])
          } else {
            applyTargetOption(layer.id, args[0], args[1])
          }
        }
        return
      }
      if (args.length === 1 && isPlainRecord(args[0])) {
        applyTargetOption(layer.id, args[0])
      }
    }

    const getFullData = (targetId?: string) => {
      const resolvedTarget = !targetId || targetId === "__self__" ? layer.id : targetId
      const target = findBoardLayerWithState(resolvedTarget)?.layer
      const rows = (target?.chart?.data as PlainRecord | undefined)?.rows
      if (Array.isArray(rows)) {
        return structuredClone(rows)
      }
      if (resolvedTarget === layer.id) {
        return structuredClone(fullData)
      }
      return []
    }

    const Extension = {
      layerId: layer.id,
      boardId,
      emit: (eventName: string, payload?: unknown) => {
        dispatchDevEvent(eventName, payload, layer.id)
      },
      on: (eventName: string, handler: (payload: unknown) => void) => {
        let set = extensionEventListeners.get(eventName)
        if (!set) {
          set = new Set()
          extensionEventListeners.set(eventName, set)
        }
        set.add(handler)
        let scoped = extensionListenersByBoard.get(boardId)
        if (!scoped) {
          scoped = []
          extensionListenersByBoard.set(boardId, scoped)
        }
        const entry = { eventName, handler }
        scoped.push(entry)
        return () => {
          set?.delete(handler)
          if (set && set.size === 0) extensionEventListeners.delete(eventName)
          const list = extensionListenersByBoard.get(boardId)
          if (list) {
            const idx = list.indexOf(entry)
            if (idx >= 0) list.splice(idx, 1)
            if (list.length === 0) extensionListenersByBoard.delete(boardId)
          }
        }
      },
      refreshData: (sourceId?: string) => {
        if (sourceId) {
          void dataRefreshManager.refreshSource(sourceId)
        } else {
          void dataRefreshManager.refreshAll()
        }
      },
      getParams: () => Object.fromEntries(runtimeParams.map((p) => [p.key, p.value])),
      setParam: (key: string, value: string) => {
        updateParamValue(key, value)
        sideEffectDirty = true
        recomputeAndSync()
      },
      navigateBoard: (targetBoardId: string) => selectBoard(targetBoardId),
      switchState: (stateId: string) => {
        manualStateMode = stateId || "default"
        runtimeDirty = true
        sideEffectDirty = true
        recomputeAndSync()
      },
    }

    const setBasicProp = (keyOrTarget: string, valOrKey: unknown, maybeVal?: unknown) => {
      if (maybeVal !== undefined) {
        const resolved = !keyOrTarget || keyOrTarget === "__self__" ? layer.id : keyOrTarget
        const entry = getUnstrippedLayer(resolved)
        if (entry && BASIC_KEYS.has(String(valOrKey))) {
          writeBasicProp(entry.boardId, resolved, String(valOrKey), maybeVal)
        }
        return
      }
      if (BASIC_KEYS.has(keyOrTarget)) {
        writeBasicProp(boardId, layer.id, keyOrTarget, valOrKey)
      }
    }

    const selfTargetRef = extraCtx?.targetNodeId
      ? ({
          kind: "node3d",
          slotId: layer.id === "__scene__" ? "" : layer.id,
          nodeId: extraCtx.targetNodeId,
        } as const)
      : layer.id === "__scene__"
        ? ({ kind: "scene3d", slotId: "" } as const)
        : ({ kind: "layer", layerId: layer.id } as const)
    const selfTargetKey = scriptRegistry.keyForRef(selfTargetRef)
    const canonicalElem: ShanhaibiElementHandle = scriptRegistry.getCanonicalElement(
      selfTargetRef,
      layer.id,
    )
    const localWatchedPaths: string[][] = []

    const Element: ShanhaibiElementHandle =
      selfTargetRef.kind === "node3d"
        ? canonicalElem
        : Object.assign(
            Object.create(canonicalElem, {
              id: { value: layer.id, enumerable: true, configurable: true },
              name: {
                get: () => canonicalElem.name || layer.name || "",
                enumerable: true,
                configurable: true,
              },
            }) as ShanhaibiElementHandle,
            {
              getOption: (path?: string | readonly (string | number)[]) => {
              if (path !== undefined) {
                const norm = normalizeParts(path)
                if (norm.length > 0) {
                  localWatchedPaths.push(norm)
                  if (
                    (layer.id === "__scene__" || layer.twinScene) &&
                    (norm[0] === "worldOrigin" ||
                      norm[0] === "origin" ||
                      norm[0] === "daytime" ||
                      norm[0] === "dayNight" ||
                      norm[0] === "sceneSettings" ||
                      norm[0] === "sky")
                  ) {
                    return canonicalElem.getOption(path)
                  }
                }
              }
              if (path === undefined) return readTargetOption(layer.id)
              return readTargetOption(layer.id, path)
            },
            setOption: (
              pathOrPatch: string | readonly (string | number)[] | PlainRecord,
              value?: unknown,
            ) => {
              if (Array.isArray(pathOrPatch) || typeof pathOrPatch === "string") {
                const norm = normalizeParts(pathOrPatch)
                if (
                  norm.length > 0 &&
                  (layer.id === "__scene__" || layer.twinScene) &&
                  (norm[0] === "worldOrigin" ||
                    norm[0] === "origin" ||
                    norm[0] === "daytime" ||
                    norm[0] === "dayNight")
                ) {
                  canonicalElem.setOption(pathOrPatch, value)
                  sideEffectDirty = true
                  return
                }
                applyTargetOption(layer.id, pathOrPatch, value)
                if (
                  localWatchedPaths.length === 0 ||
                  localWatchedPaths.some((w) => SCRIPT_DESCRIPTOR_GLOBALS.Paths.overlaps(w, norm))
                ) {
                  canonicalElem.emit("option-changed", { paths: norm, value })
                }
              } else if (isPlainRecord(pathOrPatch)) {
                applyTargetOption(layer.id, pathOrPatch, value)
                canonicalElem.emit("option-changed", {
                  paths: Object.keys(pathOrPatch),
                  value: pathOrPatch,
                })
              }
            },
            setBasicProp: (key: string, value: unknown) => setBasicProp(layer.id, key, value),
            getFullData: () => getFullData(layer.id),
            getProp: (path: string) => getDotPath(layer, path),
            setProp: (path: string, value: unknown) => {
              if (path.startsWith("chart.")) {
                applyTargetOption(layer.id, path, value)
              } else if (path.startsWith("widgetConfig.")) {
                const field = path.slice("widgetConfig.".length)
                setLayerPatch(boardId, layer.id, { widgetConfig: { [field]: value } as WidgetConfig })
                sideEffectDirty = true
              } else if (path === "hidden") {
                setLayerPatch(boardId, layer.id, { hidden: Boolean(value) })
                sideEffectDirty = true
              } else if (path === "opacity" && typeof value === "number") {
                setLayerPatch(boardId, layer.id, { opacity: value })
                sideEffectDirty = true
              } else if (BASIC_KEYS.has(path)) {
                writeBasicProp(boardId, layer.id, path, value)
              }
            },
            show: () => {
              setLayerPatch(boardId, layer.id, { hidden: false })
              sideEffectDirty = true
            },
            hide: () => {
              setLayerPatch(boardId, layer.id, { hidden: true })
              sideEffectDirty = true
            },
            toggle: () => {
              const cur = getUnstrippedLayer(layer.id)?.layer
              setLayerPatch(boardId, layer.id, { hidden: !(cur?.hidden === true) })
              sideEffectDirty = true
            },
            switchState: (stateId: string) => {
              layerStateOverrides.clear()
              manualStateMode = stateId || "default"
              manualBoardStateActive = manualStateMode !== "default"
              runtimeDirty = true
              sideEffectDirty = true
            },
            animate: (enabled: boolean) => {
              setLayerPatch(boardId, layer.id, { widgetConfig: { animate: Boolean(enabled) } })
              sideEffectDirty = true
            },
            empty: canonicalElem.empty,
            addEventListener: canonicalElem.addEventListener,
            removeEventListener: canonicalElem.removeEventListener,
            emit: canonicalElem.emit,
            dispatchEvent: canonicalElem.dispatchEvent,
            readData: canonicalElem.readData,
            readDataAsync: canonicalElem.readDataAsync,
            isEmpty: canonicalElem.isEmpty,
            whenMounted: canonicalElem.whenMounted,
            getExtensionInstances: canonicalElem.getExtensionInstances,
            getExtensionInstance: canonicalElem.getExtensionInstance,
            getChildren: canonicalElem.getChildren,
            getParent: canonicalElem.getParent,
            clone: canonicalElem.clone,
            remove: canonicalElem.remove,
            applySelection: canonicalElem.applySelection,
            withdrawSelection: canonicalElem.withdrawSelection,
            applyLinkage: canonicalElem.applyLinkage,
            withdrawLinkage: canonicalElem.withdrawLinkage,
            getMountedInstance: () => {
              const board = boards[currentIndex] ?? boards[0]
              const is3dContext =
                layer.id === "__scene__" ||
                isWhaleTwinLayer(layer) ||
                (board?.scene.view === "scene" &&
                  !layer.chart &&
                  !layer.control &&
                  !layer.media &&
                  !layer.kit &&
                  !layer.widgetConfig)
              if (!is3dContext) return null
              const twinScene =
                layer.id === "__scene__"
                  ? board?.scene
                  : (layer.twinScene ?? (board?.scene.view === "scene" ? board.scene : null))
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
                  if (layer.id === "__scene__" && board) {
                    board.scene = { ...board.scene, ...patch }
                  } else if (layer.twinScene) {
                    setLayerPatch(boardId, layer.id, {
                      twinScene: { ...layer.twinScene, ...patch },
                    })
                  }
                  sideEffectDirty = true
                },
              })
            },
          })

    const ExtensionClass = createDualExtensionClass(Extension, {
      element: Element,
      project: scriptRegistry.project,
    })

    let parsedScriptSettings: PlainRecord = {}
    if (typeof script.settingsJson === "string" && script.settingsJson.trim()) {
      try {
        const parsed = JSON.parse(script.settingsJson) as unknown
        if (isPlainRecord(parsed)) parsedScriptSettings = parsed
      } catch {
        // ignore invalid script settingsJson
      }
    }

    const dw = {
      settings: parsedScriptSettings,
      setOption,
      getOption,
      getFullData,
      setBasicProp,
      Extension: ExtensionClass,
      Element,
      project: scriptRegistry.project,
      __scriptGlobals: {
        ...SCRIPT_DESCRIPTOR_GLOBALS,
        ElementArray: scriptRegistry.createElementArrayCtor(layer.id),
        project: scriptRegistry.project,
      },
      __hydrateExtensionInstance: (inst: Record<string, unknown>) => {
        hydrateExtensionClassInstance(inst, {
          element: Element,
          project: scriptRegistry.project,
          settings: parsedScriptSettings,
        })
      },
    }

    const ctx = {
      getOption,
      setOption,
      getFullData,
      setBasicProp,
      Extension: ExtensionClass,
      Element,
      element: Element,
      project: scriptRegistry.project,
      dw,
      setProp: (_id: string, key: string, val: unknown) => setOption({ [key]: val }),
      payload: triggerPayload,
      emit: Extension.emit,
      on: Extension.on,
      refreshData: Extension.refreshData,
      getParams: Extension.getParams,
      setParam: Extension.setParam,
      navigateBoard: Extension.navigateBoard,
      switchState: Extension.switchState,
      getMountedInstance: Element.getMountedInstance,
      ...(extraCtx?.callbacks ? { callbacks: extraCtx.callbacks } : {}),
      ...(extraCtx?.rule ? { rule: extraCtx.rule } : {}),
    }

    return {
      run: (): boolean => {
        try {
          if (detectCesiumViewerAntiPattern(script.code)) {
            console.warn(
              `[publish-script] ${CESIUM_VIEWER_ANTI_PATTERN_WARNING} (layer: ${layer.id}, script: ${script.name})`,
            )
            options?.onScriptError?.(new Error(CESIUM_VIEWER_ANTI_PATTERN_WARNING), {
              layerId: layer.id,
              scriptName: script.name,
            })
          }
          const activeHook = extraCtx?.hookName ?? script.hook ?? "mounted"
          const dtSec =
            isPlainRecord(triggerPayload) && typeof triggerPayload.dtSec === "number"
              ? triggerPayload.dtSec
              : 0.016
          const payloadObj = isPlainRecord(triggerPayload)
            ? { targetId: layer.id, ...triggerPayload }
            : { targetId: layer.id, data: triggerPayload }
          const cachedDefaultExport = extraCtx?.exportCacheKey
            ? mountedDefaultExports.get(extraCtx.exportCacheKey)
            : undefined
          const isExportLifecycleForward =
            (script.hook ?? "mounted") === "mounted" &&
            cachedDefaultExport !== undefined &&
            (activeHook === "ready" ||
              activeHook === "update" ||
              activeHook === "dataChange" ||
              activeHook === "destroy" ||
              activeHook === "click" ||
              activeHook === "custom")
          if (isExportLifecycleForward) {
            const skipElementDispatch =
              extraCtx?.dispatchedElementKeys?.has(selfTargetKey) === true
            extraCtx?.dispatchedElementKeys?.add(selfTargetKey)
            invokeExtensionDefaultLifecycle(cachedDefaultExport, activeHook, {
              ctx,
              payload: payloadObj,
              event: triggerPayload ?? {},
              dw,
              dtSec,
              skipElementDispatch,
            })
          } else {
            const { body } = buildExtensionFunctionBody(script.code)
            const fn = new Function(
              "getOption",
              "setOption",
              "getFullData",
              "setBasicProp",
              "Extension",
              "Element",
              "element",
              "dw",
              "ctx",
              "event",
              "rule",
              "__payload",
              "__event",
              "__dw",
              "__hookName",
              body,
            )
            const rawExec = fn.call(
              {
                element: Element,
                project: scriptRegistry.project,
                Element,
                Extension: ExtensionClass,
                dw,
                getOption,
                setOption,
                getFullData,
                setBasicProp,
              },
              getOption,
              setOption,
              getFullData,
              setBasicProp,
              ExtensionClass,
              Element,
              Element,
              dw,
              ctx,
              triggerPayload ?? {},
              extraCtx?.rule,
              payloadObj,
              triggerPayload ?? {},
              dw,
              activeHook,
            ) as unknown
            if (
              extraCtx?.exportCacheKey &&
              rawExec &&
              typeof rawExec === "object" &&
              (rawExec as ExtensionExecutionEnvelope).__dtExtEnv === true
            ) {
              const env = rawExec as ExtensionExecutionEnvelope
              if (env.defaultExport !== undefined && env.defaultExport !== null) {
                mountedDefaultExports.set(extraCtx.exportCacheKey, env.defaultExport)
                const list = mountedInstancesByTargetKey.get(selfTargetKey) ?? []
                if (!list.includes(env.defaultExport)) {
                  list.push(env.defaultExport)
                  mountedInstancesByTargetKey.set(selfTargetKey, list)
                }
                ensurePublishedExtensionUpdateLoop()
              }
            }
          }
          const selfChanged = JSON.stringify(nextOpt) !== initialOptJson
          if (selfChanged && Object.keys(selfDelta).length > 0) {
            setChartOptionPatch(boardId, layer.id, selfDelta)
          }
          return selfChanged || sideEffectDirty
        } catch (err) {
          console.warn(`[publish-script] Error executing script "${script.name}" on layer ${layer.id}:`, err)
          options?.onScriptError?.(err, { layerId: layer.id, scriptName: script.name })
          return false
        }
      },
    }
  }

  function runScriptsForHook(
    hook: DevScriptHook,
    targetLayerId?: string,
    triggerPayload?: unknown,
    boardOverride?: ProjectBoard,
  ): boolean {
    const board = boardOverride ?? boards[currentIndex] ?? boards[0]!
    const home = homeBoard
    const entries: Array<{ id: string; cuboids: Cuboid[] }> = [
      { id: board.id, cuboids: board.scene.cuboids ?? [] },
    ]
    const fore = board.scene.foreboard === undefined ? home.scene.foreboard : board.scene.foreboard
    const back = board.scene.backboard === undefined ? home.scene.backboard : board.scene.backboard
    if (fore) entries.push({ id: "foreboard", cuboids: fore.cuboids ?? [] })
    if (back) entries.push({ id: "backboard", cuboids: back.cuboids ?? [] })

    const payloadNodeId =
      isPlainRecord(triggerPayload) && typeof triggerPayload.nodeId === "string"
        ? triggerPayload.nodeId
        : undefined

    const shouldRunForHook = (
      entryId: string,
      layerId: string,
      script: StoredDevScript,
      targetNodeId?: string,
    ): boolean => {
      if (script.enabled === false) return false
      if (parseTwinExtensionLanguage(script) === "lua54") return false
      const effectiveHook = script.hook ?? "mounted"
      const exportCacheKey = `${entryId}:${layerId}:${script.id}`
      const isExportLifecycleForward =
        effectiveHook === "mounted" &&
        mountedDefaultExports.has(exportCacheKey) &&
        (hook === "ready" ||
          hook === "update" ||
          hook === "dataChange" ||
          hook === "destroy" ||
          hook === "click" ||
          hook === "custom")
      if (effectiveHook !== hook && !isExportLifecycleForward) return false
      if (hook === "click" && targetNodeId && payloadNodeId && targetNodeId !== payloadNodeId) {
        return false
      }
      if (hook === "mounted") {
        const runKey = `${entryId}:${layerId}:${script.id}`
        if (mountedScriptsRan.has(runKey)) return false
        mountedScriptsRan.add(runKey)
      } else if (hook === "ready") {
        const runKey = `${boardEpoch}:${entryId}:${layerId}:${script.id}`
        if (readyScriptsRan.has(runKey)) return false
        readyScriptsRan.add(runKey)
      }
      return true
    }

    let changed = false
    const dispatchedElementKeys = new Set<string>()
    const sceneExts = getSceneExtensionScripts(board.scene)
    if (
      sceneExts.length > 0 &&
      (!targetLayerId || targetLayerId === "__scene__" || targetLayerId === board.id)
    ) {
      const virtualSceneLayer: EditableLayer = {
        id: "__scene__",
        name: board.name,
        center: [0, 0, 0],
        size: [1, 1, 1],
        color: [0, 0, 0],
        twinScene: {
          ...board.scene,
          cuboids: (board.scene.cuboids ?? []) as EditableLayer[],
        },
      }
      const rawExts = board.scene.extensions ?? []
      for (let i = 0; i < sceneExts.length; i += 1) {
        const script = sceneExts[i]!
        const targetNodeId = rawExts[i]?.targetNodeId
        if (!shouldRunForHook(board.id, "__scene__", script, targetNodeId)) continue
        const runner = createScriptContext(board.id, virtualSceneLayer, script, triggerPayload, {
          hookName: hook,
          exportCacheKey: `${board.id}:__scene__:${script.id}`,
          dispatchedElementKeys,
          ...(targetNodeId ? { targetNodeId } : {}),
        })
        if (runner.run()) changed = true
      }
    }

    for (const entry of entries) {
      for (const rawLayer of entry.cuboids) {
        if (targetLayerId && rawLayer.id !== targetLayerId) continue
        const layer = applyPatchesToLayer(entry.id, rawLayer)
        const scripts = getScriptsForLayer(layer)
        for (const script of scripts) {
          const matchedExt = layer.twinScene?.extensions?.find((ex) => ex.id === script.id)
          if (!shouldRunForHook(entry.id, layer.id, script, matchedExt?.targetNodeId)) continue
          const latestLayer = applyPatchesToLayer(entry.id, rawLayer)
          const runner = createScriptContext(entry.id, latestLayer, script, triggerPayload, {
            hookName: hook,
            exportCacheKey: `${entry.id}:${layer.id}:${script.id}`,
            dispatchedElementKeys,
            ...(matchedExt?.targetNodeId ? { targetNodeId: matchedExt.targetNodeId } : {}),
          })
          if (runner.run()) changed = true
        }
      }
    }

    if (hook === "custom" && targetLayerId && targetLayerId !== "__board__") {
      const evName =
        isPlainRecord(triggerPayload) && typeof triggerPayload.eventName === "string"
          ? triggerPayload.eventName
          : ""
      if (evName) {
        const targetKey = scriptRegistry.keyForRef(
          targetLayerId === "__scene__"
            ? { kind: "scene3d", slotId: "" }
            : { kind: "layer", layerId: targetLayerId },
        )
        if (!dispatchedElementKeys.has(targetKey)) {
          if (scriptRegistry.dispatchEventToTarget(targetLayerId, evName, triggerPayload) > 0) {
            changed = true
          }
        }
      }
    } else if (hook === "dataChange") {
      scriptRegistry.broadcastDataChanged(targetLayerId, dispatchedElementKeys)
    } else if (hook === "click") {
      luaWorkerHost?.dispatchEvent({
        ...(payloadNodeId ? { targetNodeId: payloadNodeId } : {}),
        eventName: "click",
        payloadJson: JSON.stringify(triggerPayload ?? {}),
      })
      if (payloadNodeId) {
        const clickKey = scriptRegistry.keyForRef({
          kind: "node3d",
          slotId: targetLayerId && targetLayerId !== "__scene__" ? targetLayerId : "",
          nodeId: payloadNodeId,
        })
        if (!dispatchedElementKeys.has(clickKey)) {
          if (scriptRegistry.dispatchEventToTarget(clickKey, "click", triggerPayload) > 0) {
            changed = true
          }
        }
      } else if (targetLayerId) {
        const clickKey = `layer:${targetLayerId}`
        if (!dispatchedElementKeys.has(clickKey)) {
          if (scriptRegistry.dispatchEventToTarget(clickKey, "click", triggerPayload) > 0) {
            changed = true
          }
        }
      }
    }
    return changed
  }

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
        const effSrcId =
          typeof cd.publicSourceId === "string" && cd.publicSourceId && tablesMap.has(cd.publicSourceId)
            ? cd.publicSourceId
            : effectiveSources[0]?.id
        const tables = effSrcId ? tablesMap.get(effSrcId) : undefined
        const table =
          (typeof cd.publicTableId === "string"
            ? tables?.find((t) => t.id === cd.publicTableId)
            : undefined) ?? tables?.[0]
        if (table) defaultStateRows = table.rows
      } else if (Array.isArray(cd.rows)) {
        defaultStateRows = cd.rows.filter(isPlainRecord)
      }
    }
    if (defaultStateRows.length === 0 && effectiveSources[0]) {
      defaultStateRows = tablesMap.get(effectiveSources[0].id)?.[0]?.rows ?? []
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
        const layerRows = extractLayerRowsForStateEval(
          layer,
          defaultStateRows,
          effectiveSources,
          tablesMap,
        )
        const layerStateMode = resolveLayerEffectiveStateId({
          layer,
          boardStateId: effectiveStateMode,
          manualLayerStateId: layerStateOverrides.get(layer.id),
          conditionContext,
          rows: layerRows,
        })
        nextResolvedLayerStateModes.set(layer.id, layerStateMode)
        if (!layer.chart) {
          return resolveStateLayer(layer, layerStateMode)
        }
        const resolved = resolveLayerChartState(layer, {
          dataSources: effectiveSources,
          resolvedTablesBySourceId: tablesMap,
          dataConditions: runtimeDataConditions,
          projectParams: runtimeParams,
          linkageSelections,
          allLayers: kitResolvedLayers,
          rowCarouselTick,
        })
        if (resolved.missingRequiredSlots) missing.add(layer.id)
        if (resolved.linked && resolved.linked.length > 0) linkedMap.set(layer.id, resolved.linked)
        return resolveStateLayer({ ...layer, chart: resolved.chartState }, layerStateMode)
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
        },
        twinBindingTweenState,
      )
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
    if (rawActiveSettings.layoutMode === "fluid" && activeCuboids.length > 0) {
      activeCuboids = applyFluidBoardLayout(activeCuboids, rawActiveSettings)
    }
    const hostW = activeCanvas.clientWidth > 0 ? activeCanvas.clientWidth : rawActiveSettings.widthPx
    const hostH = activeCanvas.clientHeight > 0 ? activeCanvas.clientHeight : rawActiveSettings.heightPx
    if (rawActiveSettings.displayMode === "responsive" && activeCuboids.length > 0) {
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
      if (rawOverlaySettings.layoutMode === "fluid" && cuboids.length > 0) {
        cuboids = applyFluidBoardLayout(cuboids, rawOverlaySettings)
      }
      if (rawOverlaySettings.displayMode === "responsive" && cuboids.length > 0) {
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

    const hasStaticWire = Boolean(project.wires?.get(board.id))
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
    runScriptsForHook("mounted", undefined, undefined, board)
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
        const sepIdx = targetId.indexOf("::")
        const explicitSlotId = sepIdx >= 0 ? targetId.slice(0, sepIdx).trim() : ""
        const targetNodeId = sepIdx >= 0 ? targetId.slice(sepIdx + 2).trim() : targetId
        if (!explicitSlotId) {
          const topHit = (activeBoard.scene.nodes ?? []).find(
            (n) => n.id === targetNodeId || n.props?.sourceLayerId === targetNodeId,
          )
          if (topHit) return { id: targetId, hidden: topHit.visible === false } as EditableLayer
        }
        for (const raw of activeBoard.scene.cuboids ?? []) {
          const cur = applyPatchesToLayer(activeBoard.id, raw)
          if (explicitSlotId && cur.id !== explicitSlotId) continue
          const hit = cur.twinScene?.nodes?.find(
            (n) => n.id === targetNodeId || n.props?.sourceLayerId === targetNodeId,
          )
          if (hit) return { id: targetId, hidden: hit.visible === false } as EditableLayer
        }
        return undefined
      },
      updateLayer: (targetId, patch) => {
        let mutated = false
        const found = getUnstrippedLayer(targetId)
        if (found) {
          setLayerPatch(found.boardId, targetId, patch)
          mutated = true
        }
        if (patch.hidden !== undefined) {
          const activeBoard = boards[currentIndex] ?? boards[0]
          if (activeBoard) {
            const nextVisible = !patch.hidden
            const sepIdx = targetId.indexOf("::")
            const explicitSlotId = sepIdx >= 0 ? targetId.slice(0, sepIdx).trim() : ""
            const targetNodeId = sepIdx >= 0 ? targetId.slice(sepIdx + 2).trim() : targetId
            const matchesNode = (n: TwinSceneNode) =>
              n.id === targetNodeId ||
              n.props?.sourceLayerId === targetNodeId ||
              n.props?.sourceLayerId === targetId
            if (!explicitSlotId && (activeBoard.scene.nodes ?? []).some(matchesNode)) {
              activeBoard.scene = {
                ...activeBoard.scene,
                nodes: (activeBoard.scene.nodes ?? []).map((n) =>
                  matchesNode(n) ? { ...n, visible: nextVisible } : n,
                ),
              }
              runtimeDirty = true
              mutated = true
            }
            for (const raw of activeBoard.scene.cuboids ?? []) {
              const cur = applyPatchesToLayer(activeBoard.id, raw)
              if (explicitSlotId && cur.id !== explicitSlotId) continue
              if (!cur.twinScene?.nodes?.some(matchesNode)) continue
              setLayerPatch(activeBoard.id, cur.id, {
                twinScene: {
                  ...cur.twinScene,
                  nodes: cur.twinScene.nodes.map((n) =>
                    matchesNode(n) ? { ...n, visible: nextVisible } : n,
                  ),
                },
              })
              mutated = true
            }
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
          void dataRefreshManager.refreshSource(sourceId)
        } else {
          void dataRefreshManager.refreshAll()
        }
      },
      updateParam: (key, value) => {
        updateParamValue(key, value)
        recomputeAndSync()
      },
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
        runScriptsForHook("dataChange", undefined, { sourceId: target.id, payload: parsedPayload })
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
        runScriptsForHook("dataChange", undefined, { sourceId: target.id, payload: [] })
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
        recomputeAndSync()
      },
      controlCarousel: (targetId, payload) => {
        const mode = (payload ?? "").trim().toLowerCase()
        if (!targetId || targetId === "__board__" || boards.some((b) => b.id === targetId)) {
          const nextPlaying =
            mode === "stop" || mode === "pause"
              ? false
              : mode === "start" || mode === "play"
                ? true
                : !carouselPlaying
          setCarouselPlaying(nextPlaying)
          return
        }
        const found = getUnstrippedLayer(targetId)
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
        }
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
        if (runScriptsForHook("custom", resolvedId, { payload, event: ruleContext?.event })) {
          recomputeAndSync()
        }
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(
            new CustomEvent("dt:widget-custom", {
              detail: { targetId: resolvedId, payload, event: ruleContext?.event },
            }),
          )
        }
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
      triggerDevEvent: (eventName, payload, layerId) => {
        dispatchDevEvent(eventName, payload, layerId || sourceLayerId)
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
    const patchedScene: Scene = {
      ...activeBoard.scene,
      cuboids: (activeBoard.scene.cuboids ?? []).map((raw) =>
        applyPatchesToLayer(activeBoard.id, raw),
      ),
    }
    const fxRes = applyTwin3dFxActionToBoardScene(patchedScene, action, rule, sourceLayerId)
    if (!fxRes.changed) return
    if (fxRes.slotId) {
      const updatedLayer = (fxRes.scene.cuboids ?? []).find(
        (l) => l.id === fxRes.slotId,
      ) as EditableLayer | undefined
      if (updatedLayer?.twinScene) {
        setLayerPatch(activeBoard.id, fxRes.slotId, { twinScene: updatedLayer.twinScene })
        recomputeAndSync()
      }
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

    const capturedEpoch = boardEpoch

    const runSingle = (rule: InteractionRule) => {
      if (disposed || capturedEpoch !== boardEpoch) return
      if (isMediaInteractionAction(rule.action)) {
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
          const found = getUnstrippedLayer(eventPayload.layerId)
          const dummyScript: StoredDevScript = {
            id: rule.id,
            name: rule.name ?? "interaction-script",
            hook: "custom",
            enabled: true,
            code: rule.actionPayload,
          }
          const callbacks = makeInteractionCallbacks(eventPayload.layerId, { rule, event: eventPayload })
          if (found) {
            const ctxRunner = createScriptContext(
              found.boardId,
              found.layer,
              dummyScript,
              eventPayload,
              { callbacks, rule },
            )
            if (ctxRunner.run()) recomputeAndSync()
            return
          }
          try {
            const fn = new Function("event", "rule", "ctx", rule.actionPayload)
            fn(eventPayload, rule, { callbacks })
          } catch (err) {
            console.warn("[publish-interaction-script]", err)
            options?.onScriptError?.(err, { layerId: eventPayload.layerId, scriptName: dummyScript.name })
          }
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

    void executeInteractionRulesWithOrder(gated, executeWithDelay)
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
    const sceneRules = (board.scene.interactions ?? []).filter(matchesEvent)
    if (sceneRules.length > 0) {
      const sceneLayerId = layerId && layerId !== "__board__" ? layerId : "__scene__"
      for (const twinRule of sceneRules) {
        const nodeRows = twinRule.targetNodeId ? latestBoundRowsByNode.get(twinRule.targetNodeId) : undefined
        const rows = nodeRows && nodeRows.length > 0 ? nodeRows : currentState.defaultRows
        runRuleList(
          [toExecutableTwinRule(twinRule, undefined, board.scene.nodes, board.scene.cameras)],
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
    for (const rawLayer of board.scene.cuboids ?? []) {
      const layer = applyPatchesToLayer(board.id, rawLayer)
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
    const listeners = extensionEventListeners.get(eventName)
    if (listeners) {
      for (const listener of listeners) {
        try {
          listener(payload)
        } catch (err) {
          console.warn(`[publish-script] Extension listener error for "${eventName}":`, err)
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

  function dispatchDevEvent(eventName: string, payload: unknown, layerId: string) {
    if (dispatchingCustomEvent) return
    dispatchingCustomEvent = true
    try {
      runCustomEventRules(eventName, payload, layerId)
      if (runScriptsForHook("custom", layerId === "__board__" ? undefined : layerId, { eventName, payload })) {
        recomputeAndSync()
      }
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:dev-event", {
            detail: { eventName, payload, layerId, internalDispatched: true },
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
    const checkRule = (rule: InteractionRule, scopeKey: string, layerId: string, rows: Record<string, unknown>[]) => {
      if (!rule.enabled || rule.trigger !== "data-condition" || !rule.dataConditionId) return
      const key = `${board.id}:${scopeKey}:${rule.id}`
      const matched = isConditionMatched(rule.dataConditionId, rows, conditionContext)
      const prev = conditionRuleStates.get(key) === true
      conditionRuleStates.set(key, matched)
      if (!prev && matched) {
        runRuleList(
          [rule],
          { layerId, seriesIndex: 0, dataIndex: 0, category: rule.dataConditionId },
          conditionContext,
          rows,
        )
      }
    }

    for (const rule of projectInteractions) {
      checkRule(rule, "__board__", "__board__", defaultRows)
    }
    for (const rawLayer of board.scene.cuboids ?? []) {
      const layer = applyPatchesToLayer(board.id, rawLayer)
      if (!Array.isArray(layer.interactions)) continue
      const rows = getLayerRows(layer, defaultRows)
      for (const rule of layer.interactions) {
        checkRule(rule, layer.id, layer.id, rows)
      }
    }
  }

  function triggerBoardAndComponentEnter(board: ProjectBoard) {
    const cc = currentState.conditionContext
    const boardEnterRules = projectInteractions.filter(
      (r) => r.enabled && (r.trigger === "board-enter" || r.trigger === "mount" || r.trigger === "load"),
    )
    if (boardEnterRules.length > 0) {
      runRuleList(
        boardEnterRules,
        { layerId: "__board__", seriesIndex: 0, dataIndex: 0, category: board.id },
        cc,
        currentState.defaultRows,
      )
    }
    for (const rawLayer of board.scene.cuboids ?? []) {
      const layer = applyPatchesToLayer(board.id, rawLayer)
      if (layer.hidden) continue
      const enterRules = (layer.interactions ?? []).filter(
        (r) => r.enabled && r.trigger === "componentEnter",
      )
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
      const found = getUnstrippedLayer(event.layerId)
      const trigger = pointerInteractionTrigger(event.kind)
      if (trigger && found) {
        let handledByKit = false
        let skipRules = false
        if (trigger === "click") {
          clickHandledInBatch.add(event.layerId)
          queueMicrotask(() => {
            clickHandledInBatch.delete(event.layerId)
          })
          const dedupe =
            event.kind === "layer-click" && found.layer.kit
              ? kitClickDeduper.consume(event.layerId, "layer-click")
              : null
          skipRules = Boolean(dedupe?.skipRules)
          if (!skipRules && runScriptsForHook("click", event.layerId, event)) {
            recomputeAndSync()
          }
          handledByKit = dedupe?.skipKit
            ? Boolean(found.layer.kit)
            : applyKitClickForBoard(found.boardId, event.layerId, {})
        }
        const rules = skipRules
          ? []
          : (found.layer.interactions ?? []).filter(
              (r) =>
                r.enabled &&
                r.trigger === trigger &&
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
              const popLayer = boardLayers.find((l) => l.id === popId)
              if (popLayer) {
                setLayerPatch(found.boardId, popId, {
                  hidden: false,
                  ...(popLayer.kit ? { kit: { ...popLayer.kit, popupOpen: true } } : {}),
                })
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
          event.kind === "kit" ? kitClickDeduper.consume(event.layerId, "kit", event.value) : null
        const kitClickOpts = dedupe?.skipKit
          ? null
          : resolveKitWidgetClickOptions(found.layer, event.kind, event.value)
        const handledByKit = dedupe?.skipKit
          ? Boolean(found.layer.kit)
          : kitClickOpts !== null
            ? applyKitClickForBoard(found.boardId, event.layerId, kitClickOpts)
            : applyKitClickForBoard(null, null, { outside: true })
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
          runRuleList(
            controlRules,
            { layerId: event.layerId, seriesIndex: 0, dataIndex: 0, category: resolvedCategory },
            currentState.conditionContext,
            currentState.defaultRows,
          )
        }
        if (!dedupe?.skipRules && runScriptsForHook("click", event.layerId, event)) {
          recomputeAndSync()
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

      // 2. 选中传递 -> 写入项目参数
      const selPass = chartData.selectionPass as
        | { enabled?: boolean; paramName?: string; field?: string }
        | undefined
      if (selPass?.enabled && selPass.paramName) {
        let passVal = event.category
        if (selPass.field && selPass.field !== "name") {
          const rows = Array.isArray(chartData.rows) ? chartData.rows.filter(isPlainRecord) : []
          const matchedRow = rows[event.dataIndex]
          if (matchedRow && Object.hasOwn(matchedRow, selPass.field)) {
            passVal = String(matchedRow[selPass.field] ?? "")
          }
        }
        updateParamValue(selPass.paramName, passVal)
        needsResync = true
      }

      // 3. click hooks in tBarScripts (if not already fired by layer-click in same synchronous batch)
      if (!clickHandledInBatch.has(event.layerId)) {
        if (runScriptsForHook("click", event.layerId, event)) {
          needsResync = true
        }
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
    target.addEventListener("wheel", onWheel, { passive: false })
  }
  const unbindCanvasListeners = (target: HTMLCanvasElement) => {
    target.removeEventListener("pointerdown", onPointerDown)
    target.removeEventListener("pointermove", onPointerMove)
    target.removeEventListener("pointerup", onPointerUp)
    target.removeEventListener("pointercancel", onPointerCancel)
    target.removeEventListener("pointerleave", onPointerLeave)
    target.removeEventListener("wheel", onWheel)
  }

  host = new TwinCanvasHost(
    activeCanvas,
    currentState.doc,
    handleCanvasEvent,
    (info) => {
      options?.onStatus?.(info)
      if (info.ready && !disposed) {
        const triggerReady = () => {
          if (disposed || !hostReady) return
          if (runScriptsForHook("ready")) {
            recomputeAndSync()
          }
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
    if (resolved.hasActiveTweens) scheduleTwinTweenTick()
    else clearTwinTweenTimer()
    options?.onMissingSlotsChange?.(new Set(currentMissingSlotLayerIds))
    evaluateDataConditionRules(board, resolved.conditionContext, resolved.defaultRows)
    if (!inUpdateHook) {
      inUpdateHook = true
      try {
        if (runScriptsForHook("update")) {
          const reResolved = resolveDocumentForBoard(board)
          currentEffectiveStateMode = reResolved.effectiveStateMode
          currentResolvedLayerStateModes = reResolved.resolvedLayerStateModes
          syncCanvasStateDataset(currentEffectiveStateMode, currentResolvedLayerStateModes)
          currentMissingSlotLayerIds = reResolved.missingSlotLayerIds
          currentState = {
            board,
            doc: reResolved.doc,
            settings: reResolved.doc.activeBoard.settings ?? DEFAULT_BOARD_SETTINGS,
            wire: reResolved.usePrecompiledWire ? project.wires?.get(board.id) : undefined,
            conditionContext: reResolved.conditionContext,
            defaultRows: reResolved.defaultRows,
          }
          host.update(currentState.doc, currentState.wire)
          luaWorkerHost?.reapplyPatchedNodes()
          if (reResolved.hasActiveTweens) scheduleTwinTweenTick()
          else clearTwinTweenTimer()
        }
      } finally {
        inUpdateHook = false
      }
    }
  }

  const dataRefreshManager = new DataRefreshManager((result) => {
    if (disposed) return
    liveSourceCache.set(result.sourceId, result)
    if ((luaWorkerHost || (!canvasEngineReady && projectHasLuaScripts)) && result.tables) {
      for (const table of Object.values(result.tables)) {
        if (!Array.isArray(table?.rows) || table.rows.length === 0) continue
        stagePublishedLuaTelemetry(extractLuaTelemetryFromRows(table.rows.filter(isPlainRecord)))
      }
    }
    runtimeDirty = true
    runScriptsForHook("dataChange", undefined, {
      sourceId: result.sourceId,
      tables: result.tables,
    })
    recomputeAndSync()
  })

  if (runtimeSources.length > 0) {
    dataRefreshManager.syncSources(runtimeSources, {
      projectParams: runtimeParams,
      autoRefresh: true,
      runInitial: true,
    })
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
  const onRefreshDataEvent = (e: Event) => {
    const detail = (e as CustomEvent<{ sourceId?: string } | undefined>).detail
    if (detail?.sourceId) {
      void dataRefreshManager.refreshSource(detail.sourceId)
    } else {
      void dataRefreshManager.refreshAll()
    }
  }
  const onSwitchStateEvent = (e: Event) => {
    const detail = (e as CustomEvent<{ stateId?: string; targetId?: string } | undefined>).detail
    if (detail?.stateId) {
      makeInteractionCallbacks(detail.targetId ?? "__board__").switchState?.(
        detail.stateId,
        detail.targetId,
      )
    }
  }
  const onUpdateParamEvent = (e: Event) => {
    const detail = (e as CustomEvent<{ key?: string; value?: string } | undefined>).detail
    if (detail?.key) {
      updateParamValue(detail.key, String(detail.value ?? ""))
      recomputeAndSync()
    }
  }
  const onPayloadWriteEvent = (e: Event) => {
    const detail = (e as CustomEvent<{ sourceId?: string; payload?: unknown } | undefined>).detail
    if (detail?.sourceId) {
      makeInteractionCallbacks("__board__").payloadWrite?.(detail.sourceId, detail.payload)
    }
  }
  const onClearPayloadEvent = (e: Event) => {
    const detail = (e as CustomEvent<{ sourceId?: string } | undefined>).detail
    if (detail?.sourceId) {
      makeInteractionCallbacks("__board__").clearPayload?.(detail.sourceId)
    }
  }
  const onNavigateBoardEvent = (e: Event) => {
    const detail = (e as CustomEvent<{ boardId?: string } | undefined>).detail
    if (detail?.boardId) {
      selectBoard(detail.boardId)
    }
  }
  const onGuestLogoutEvent = (e: Event) => {
    const detail = (e as CustomEvent<{ internalDispatched?: boolean } | undefined>).detail
    if (detail?.internalDispatched) return
    options?.onGuestLogout?.()
  }
  const onExternalDevEvent = (e: Event) => {
    const detail = (e as CustomEvent<{
      eventName?: string
      payload?: unknown
      layerId?: string
      internalDispatched?: boolean
    } | undefined>).detail
    if (!detail || detail.internalDispatched) return
    if (detail.eventName) {
      runCustomEventRules(detail.eventName, detail.payload, detail.layerId ?? "__board__")
      if (runScriptsForHook("custom", detail.layerId, detail)) {
        recomputeAndSync()
      }
    }
  }
  const onExternalInteractionEvent = (e: Event) => {
    const detail = (e as CustomEvent<{
      eventName?: string
      payload?: unknown
      layerId?: string
      internalDispatched?: boolean
    } | undefined>).detail
    if (!detail || detail.internalDispatched) return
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
    } | undefined>).detail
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
        { slotId?: string; nodeId?: string; targetId?: string; durationSec?: number } | undefined
      >
    ).detail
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
      e as CustomEvent<{ targetId?: string; hidden?: boolean } | undefined>
    ).detail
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
          }
        | undefined
      >
    ).detail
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
      dataRefreshManager.refreshAll()
    },
  })

  if (project.deployment?.appControlEnabled !== false) {
    const roomKey = project.publishedSlug || project.projectId || project.id || "published"
    remoteChannelRef = createShanhaibiRemoteChannel(roomKey)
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

  function clearBoardScriptLifecycle(boardId: string) {
    const prefix = `${boardId}:`
    for (const key of Array.from(mountedScriptsRan)) {
      if (key.startsWith(prefix)) mountedScriptsRan.delete(key)
    }
    for (const key of Array.from(mountedDefaultExports.keys())) {
      if (key.startsWith(prefix)) mountedDefaultExports.delete(key)
    }
    const scoped = extensionListenersByBoard.get(boardId)
    if (scoped) {
      for (const { eventName, handler } of scoped) {
        const set = extensionEventListeners.get(eventName)
        if (set) {
          set.delete(handler)
          if (set.size === 0) extensionEventListeners.delete(eventName)
        }
      }
      extensionListenersByBoard.delete(boardId)
    }
  }

  function selectBoardByIndex(idx: number) {
    const normalized = ((idx % boards.length) + boards.length) % boards.length
    if (normalized === currentIndex) return
    const previous = currentState
    runScriptsForHook("destroy", undefined, undefined, previous.board)
    clearBoardScriptLifecycle(previous.board.id)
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
    runScriptsForHook("mounted", undefined, undefined, nextBoard)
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
    if (prevSettings.carouselAnimation && prevSettings.carouselAnimation !== "none") {
      host?.triggerTransition(
        previous.doc.activeBoard,
        prevSettings.carouselAnimation,
        prevSettings.carouselDurationSec ?? 1,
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
    if (hostReady) {
      runScriptsForHook("ready", undefined, undefined, nextBoard)
    }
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
    refreshData: () => dataRefreshManager.refreshAll(),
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
      if (!disposed) {
        runScriptsForHook("destroy", undefined, undefined, currentState.board)
      }
      disposed = true
      boardEpoch += 1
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
      extensionEventListeners.clear()
      extensionListenersByBoard.clear()
      mountedScriptsRan.clear()
      readyScriptsRan.clear()
      mountedDefaultExports.clear()
      mountedInstancesByTargetKey.clear()
      scriptRegistry.clear()
      iframeBridgeRef?.dispose()
      iframeBridgeRef = null
      remoteChannelRef?.dispose()
      remoteChannelRef = null
      canvasEngineReady = false
      pendingLuaTelemetry.clear()
      luaWorkerHost?.dispose()
      luaWorkerHost = null
      if (extensionUpdateRafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(extensionUpdateRafId)
        extensionUpdateRafId = null
      }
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
