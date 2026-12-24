import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  Smartphone,
  Terminal,
  Trash2,
  X,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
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
  applySessionLight3dChoiceToScene,
  extractFxDiagnosticEvent,
  type ExtractedFxDiagnostic,
} from "@/components/EditorViewport"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { dataProxyApi, type ProjectDemoOrderConfig, type ProjectParamItem } from "@/lib/api"
import { propagateSelectionTransfer } from "@/lib/linkageSelectionRuntime"
import {
  createMountedCesiumBridge,
  createShanhaibiBoardScriptRegistry,
  parseTwinExtensionHook,
  parseTwinExtensionSettingsJson,
  stripTwinExtensionHookPragma,
} from "@/lib/cesiumCompatBridge"
import {
  LuaScriptWorkerHost,
  collectChangedBoundRowsLuaTelemetry,
  collectLua54ExtensionScriptsFromScenes,
  collectLuaNodeSnapshotsFromScenes,
  extractLuaTelemetryFromRows,
  type LuaExtensionScriptMeta,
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
import {
  normalizeLinkageConditions,
  type LinkageConditionItem,
} from "@/lib/shanhaibiScriptRuntime"
import type { LuaTelemetrySample } from "@/lib/luaScriptWire"
import { installShanhaibiIframeBridge } from "@/lib/shanhaibiIframeBridge"
import {
  createMap2dDrillTracker,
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
  type RemoteControlCommand,
  type RemoteScreenStateSync,
  type ShanhaibiRemoteChannelHandle,
} from "@/lib/shanhaibiRemoteControlBridge"
import { AppRemoteControlDrawer } from "@/components/AppRemoteControlDrawer"
import {
  DEFAULT_BOARD_SETTINGS,
  isWhaleTwinLayer,
  type BoardDisplayMode,
  type BoardSettings,
  type DevScriptEntry,
  type EditableLayer,
  type InteractionRule,
} from "@/lib/editorTypes"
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
  applyTwin3dFxActionToBoardScene,
  applyTwinNodeStateOverridesToScene,
  isTwin3dFxAction,
  parseWidgetCustomMediaCommand,
  pointerInteractionTrigger,
  twinInteractionRuleToLayerRule,
  type Twin3dFxAction,
} from "@/lib/layerInteractions"
import { syncCamerasFast3dSnapshotForPreset } from "@/lib/gpuCapabilities"
import type { ProjectBoard, Scene } from "@/lib/projects"
import {
  applyKitRuntimeToLayers,
  collectPopupRevealDescendantIds,
  handleKitLayerClick,
  kitTabLabels,
  type KitClickOptions,
} from "@/kits/runtime"
import type { KitRuntimeOverrides } from "@/kits/types"
import { evaluateDataCondition } from "@/lib/data/operations"
import type { Row } from "@/lib/data/tableParser"
import { resolveTwinSelectionPassParams } from "@/lib/twinDataBinding"
import type { KitConditionContext } from "@/vendor/data-wind/data/dataConditions"
import {
  TwinCanvasHost,
  createKitClickDeduper,
  executeChartInteractionAction,
  executeInteractionRulesWithOrder,
  resolveKitWidgetClickOptions,
  serializeCanvasDocument,
  type ChartElementEventPayload,
  type ChartInteractionCallbacks,
  type TwinBoardInput,
  type TwinDocumentInput,
} from "@/lib/twinRenderer"
import {
  resolveTwinPopupTransition,
  type Twin3dDtevEvent,
  type TwinPopupTransition,
} from "@/charts/publishedBoard"
import {
  applyAllMap3dNameControls,
  applyMap3dDrillDownInScene,
  collectMap3dTimelinePlans,
  collectMap3dTourPlans,
  extractMap3dLinkageBroadcast,
  findMap3dRegionByCategoryName,
  findMap3dRootForNode,
  getMap3dDrillStack,
  isMap3dRootNode,
  isMap3dSubGroupNode,
  loadMap3dDrillDownGeoPack,
  resolveAdminRegionAdcode,
  resolveMap3dAdcode,
  resolveMap3dPoiClickPopupMeta,
  syncShowcaseForeboardWithMap3d,
  type Map3dDrillStackEntry,
} from "@/lib/twinMap3dAuthoring"
import type {
  DevScriptHook,
  TwinInteractionRule,
  TwinMaterialDef,
  TwinSceneDocumentFields,
  TwinSceneNode,
} from "@/lib/twinSceneTypes"
import {
  applyFluidBoardLayout,
  applyFluidGroupLayouts,
  applyResponsiveBoardLayout,
  resolvePreviewDisplayMode,
} from "@/lib/boardResponsiveLayout"
import { cn } from "@/lib/utils"

const DISPLAY_MODE_OPTIONS: { value: BoardDisplayMode; label: string }[] = [
  { value: "contain", label: "等比缩放（长边填充，短边留空）" },
  { value: "cover", label: "等比缩放（短边填充，长边滚动）" },
  { value: "responsive", label: "响应式自适应" },
  { value: "original", label: "原始尺寸" },
  { value: "stretch", label: "拉伸填充" },
]

/**
 * 返回预览全屏的目标元素：优先使用 `document.documentElement`，确保主画布（`section`）
 * 与透明预览覆盖层（`dialog` 工具栏、弹窗、面包屑及 Radix Select 弹层）共同留在全屏顶层中可见。
 */
export function getPreviewFullscreenTarget(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): HTMLElement | null {
  if (!doc) return null
  if (doc.documentElement && typeof doc.documentElement.requestFullscreen === "function") {
    return doc.documentElement
  }
  const stage =
    typeof doc.querySelector === "function"
      ? doc.querySelector<HTMLElement>(
          'section[aria-label="二维画布"], section[aria-label="三维画布"]',
        )
      : null
  return stage ?? doc.documentElement ?? null
}

/** 安全请求浏览器全屏（对齐山海鲸：点击预览自动全屏，拒绝对话框或无手势环境下静默回退）。 */
export function requestPreviewFullscreen(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): void {
  if (!doc || doc.fullscreenElement) return
  const target = getPreviewFullscreenTarget(doc)
  if (!target || typeof target.requestFullscreen !== "function") return
  try {
    void Promise.resolve(target.requestFullscreen()).catch(() => {})
  } catch {
    // 忽略浏览器拒绝或不支持全屏的异常
  }
}

/** 安全退出浏览器全屏。 */
export function exitPreviewFullscreen(
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): void {
  if (!doc || !doc.fullscreenElement || typeof doc.exitFullscreen !== "function") return
  try {
    void Promise.resolve(doc.exitFullscreen()).catch(() => {})
  } catch {
    // 忽略退出全屏异常
  }
}

const KIT_VISIBILITY_CLICK_ACTIONS = new Set([
  "show-layer",
  "hide-layer",
  "toggle-layer",
])

function stripKitClickVisibilityRulesForHost(scene: Scene): Scene {
  let changed = false
  const cuboids = (scene.cuboids ?? []).map((layer) => {
    if (!layer.kit || !Array.isArray(layer.interactions) || layer.interactions.length === 0) {
      return layer
    }
    const filtered = layer.interactions.filter(
      (rule) =>
        !(
          rule.enabled &&
          rule.trigger === "click" &&
          rule.target !== "__board__" &&
          KIT_VISIBILITY_CLICK_ACTIONS.has(rule.action)
        ),
    )
    if (filtered.length === layer.interactions.length) return layer
    changed = true
    return {
      ...layer,
      interactions: filtered.length > 0 ? filtered : undefined,
    }
  })
  return changed ? { ...scene, cuboids } : scene
}

export type PreviewMarkerPopupCard = TwinPopupTransition & {
  title: string
  subtitle?: string
  fields: Array<{ label: string; value: string }>
  isLinkedPanel: boolean
  linkedLayerName?: string
}

export function resolvePreviewMarkerPopupTransition(
  nodes: readonly TwinSceneNode[] | undefined,
  event: Twin3dDtevEvent,
  openPopups: Map<string, boolean>,
  activeMarkerByPanel?: Map<string, string>,
  linkedLayerName?: string,
): PreviewMarkerPopupCard | null {
  const nodeId = "nodeId" in event ? (event.nodeId ?? "") : ""
  if (!Array.isArray(nodes) || nodes.length === 0 || !nodeId) return null
  const node = nodes.find((n) => n.id === nodeId)
  if (!node) return null

  const markerKey =
    ("markerKey" in event ? event.markerKey : undefined) ??
    ("markerId" in event ? event.markerId : undefined)
  const items = Array.isArray(node.props?.items)
    ? (node.props.items as Array<Record<string, unknown>>)
    : []
  const matchedItem = markerKey
    ? items.find((it) => it && (it.key === markerKey || it.id === markerKey))
    : items[0]

  let explicitPanelUid = node.popup?.panelUid?.trim()
  if (
    matchedItem &&
    typeof matchedItem.popupPanelUid === "string" &&
    matchedItem.popupPanelUid.trim()
  ) {
    explicitPanelUid = matchedItem.popupPanelUid.trim()
  }
  if (!explicitPanelUid && node.props) {
    const rawUid = node.props["mark-panel-uid"] ?? node.props["panel-uid"]
    if (typeof rawUid === "string" && rawUid.trim()) {
      explicitPanelUid = rawUid.trim()
    }
  }

  const popupAllowed = node.popup
    ? node.popup.enabled !== false
    : Boolean(explicitPanelUid || node.props?.markPanel || node.props?.["mark-panel-enable"])
  if (!popupAllowed) return null

  let transition: TwinPopupTransition | null = null
  const isLinkedPanel = Boolean(explicitPanelUid)
  if (explicitPanelUid) {
    transition = resolveTwinPopupTransition(nodes, event, openPopups, activeMarkerByPanel)
  } else {
    const virtualPanelUid = `__marker_popup__:${node.id}`
    const patchedNode: TwinSceneNode = {
      ...node,
      popup: {
        ...node.popup,
        enabled: true,
        panelUid: virtualPanelUid,
      },
    }
    transition = resolveTwinPopupTransition(
      [patchedNode],
      event,
      openPopups,
      activeMarkerByPanel,
    )
  }
  if (!transition) return null

  openPopups.set(transition.panelUid, transition.open)

  const payloadRec =
    "payload" in event && event.payload && typeof event.payload === "object"
      ? (event.payload as Record<string, unknown>)
      : undefined
  const regionShortName =
    typeof node.props?.mapSubRegionName === "string" && node.props.mapSubRegionName.trim()
      ? node.props.mapSubRegionName.trim()
      : undefined
  const rawTitle =
    matchedItem?.name ??
    matchedItem?.label ??
    matchedItem?.title ??
    payloadRec?.name ??
    payloadRec?.label ??
    transition.markerKey ??
    regionShortName ??
    node.name ??
    node.id
  const title = typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : node.id
  const subtitle =
    transition.markerKey && transition.markerKey !== title
      ? transition.markerKey
      : regionShortName && node.name && node.name !== regionShortName
        ? node.name
        : typeof node.props?.popupSubtitle === "string" && node.props.popupSubtitle.trim()
          ? node.props.popupSubtitle.trim()
          : undefined

  const fields: Array<{ label: string; value: string }> = []
  const markerState =
    ("markerState" in event ? event.markerState : undefined) ??
    (typeof matchedItem?.stateId === "string" ? matchedItem.stateId : undefined) ??
    (typeof node.props?.activeState === "string" && node.props.activeState !== "default"
      ? node.props.activeState
      : undefined)
  if (markerState) {
    fields.push({ label: "状态", value: String(markerState) })
  }
  if (typeof node.props?.dataMetricValue === "number" || typeof node.props?.dataMetricValue === "string") {
    const metricLabel =
      typeof node.props.dataMetricLabel === "string" && node.props.dataMetricLabel.trim()
        ? node.props.dataMetricLabel.trim()
        : "指标值"
    fields.push({ label: metricLabel, value: String(node.props.dataMetricValue) })
  }
  if (typeof node.props?.dataPopupSummary === "string" && node.props.dataPopupSummary.trim()) {
    for (const part of node.props.dataPopupSummary.split(" | ")) {
      const sepIdx = part.indexOf(": ")
      if (sepIdx > 0) {
        const label = part.slice(0, sepIdx).trim()
        const value = part.slice(sepIdx + 2).trim()
        if (label && value && !fields.some((f) => f.label === label)) {
          fields.push({ label, value })
        }
      }
    }
  }
  if (matchedItem?.useGeo && Array.isArray(matchedItem.lonLatAlt) && matchedItem.lonLatAlt.length >= 2) {
    fields.push({
      label: "经纬度",
      value: matchedItem.lonLatAlt.slice(0, 3).map((n) => Number(n).toFixed(4)).join(", "),
    })
  } else if (Array.isArray(matchedItem?.position) && matchedItem.position.length >= 3) {
    fields.push({
      label: "坐标",
      value: matchedItem.position.slice(0, 3).map((n) => Number(n).toFixed(2)).join(", "),
    })
  }
  if (isLinkedPanel && linkedLayerName) {
    fields.push({ label: "关联面板", value: linkedLayerName })
  }

  return {
    ...transition,
    title,
    ...(subtitle ? { subtitle } : {}),
    fields,
    isLinkedPanel,
    ...(linkedLayerName ? { linkedLayerName } : {}),
  }
}

export function collectScene3dNodes(boardScene?: Scene | null): TwinSceneNode[] {
  if (!boardScene) return []
  const nodes: TwinSceneNode[] = []
  if (Array.isArray(boardScene.nodes)) {
    nodes.push(...boardScene.nodes)
  }
  for (const cuboid of boardScene.cuboids ?? []) {
    const subNodes = (cuboid as EditableLayer).twinScene?.nodes
    if (Array.isArray(subNodes)) {
      nodes.push(...subNodes)
    }
  }
  return nodes
}

export function resolveControl3dPopupTransition(params: {
  targetId: string
  payload?: string
  boardScene?: Scene | null
  hintNodeId?: string
  openPopups: Map<string, boolean>
}): PreviewMarkerPopupCard | null {
  const nodes = collectScene3dNodes(params.boardScene)
  const cleanTarget = params.targetId.trim()
  const cleanHint = params.hintNodeId?.trim() ?? ""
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

  const actionMode = (params.payload ?? "").trim().toLowerCase()
  const currentlyOpen = params.openPopups.get(panelUid) ?? false
  const openNext =
    actionMode === "close" || actionMode === "hide"
      ? false
      : actionMode === "open" || actionMode === "show"
        ? true
        : !currentlyOpen
  params.openPopups.set(panelUid, openNext)

  const title = targetNode?.name?.trim() || targetNode?.id || cleanTarget || "3D 详情弹窗"
  const fields: Array<{ label: string; value: string }> = []
  if (targetNode) {
    fields.push({ label: "节点", value: targetNode.id })
    if (targetNode.kind) {
      fields.push({ label: "类型", value: targetNode.kind })
    }
  }

  const rawMode = targetNode?.popup?.mode
  const mode: PreviewMarkerPopupCard["mode"] =
    rawMode === "3dFollow" || rawMode === "2dFollow" ? rawMode : "2dFixed"
  const rawShowMode = targetNode?.popup?.showMode
  const showMode: PreviewMarkerPopupCard["showMode"] =
    rawShowMode === "hover" || rawShowMode === "all" || rawShowMode === "carousel"
      ? rawShowMode
      : "click"

  return {
    panelUid,
    nodeId: targetNode?.id ?? cleanTarget,
    mode,
    showMode,
    open: openNext,
    size: targetNode?.popup?.size ?? [280, 160],
    offset: targetNode?.popup?.offset ?? [0, 1.5, 0],
    title,
    fields,
    isLinkedPanel: Boolean(targetNode?.popup?.panelUid?.trim()),
  }
}

export type PreviewCollectedScript = {
  boardId: string
  ownerId: string
  targetNodeId?: string
  layer: EditableLayer | null
  twinScene: TwinSceneDocumentFields | null
  script: DevScriptEntry & { settingsJson?: string; hook: DevScriptHook }
}

export function resolvePreviewOverlaySourceScene(
  propScene: Scene | null | undefined,
  boardOverlayScene: Scene | null | undefined,
  homeOverlayScene: Scene | null | undefined,
): Scene | null {
  if (propScene !== undefined && propScene !== null) return propScene
  if (boardOverlayScene === null) return null
  return boardOverlayScene ?? homeOverlayScene ?? null
}

export function collectPreviewScriptsForScene(
  boardId: string,
  scene: Scene,
): PreviewCollectedScript[] {
  const out: PreviewCollectedScript[] = []
  const sceneExtensions = scene.extensions
  if (Array.isArray(sceneExtensions)) {
    for (const ext of sceneExtensions) {
      if (!ext || typeof ext.code !== "string") continue
      const settingsJson = parseTwinExtensionSettingsJson(ext)
      out.push({
        boardId,
        ownerId: ext.targetNodeId?.trim() || "__scene__",
        ...(ext.targetNodeId ? { targetNodeId: ext.targetNodeId } : {}),
        layer: null,
        twinScene: scene,
        script: {
          id: ext.id,
          name: ext.name,
          hook: parseTwinExtensionHook(ext),
          enabled: ext.enabled,
          code: stripTwinExtensionHookPragma(ext.code),
          ...(settingsJson ? { settingsJson } : {}),
        },
      })
    }
  }
  for (const raw of scene.cuboids ?? []) {
    if (!raw.id) continue
    const layer = raw as EditableLayer
    const rawScripts = layer.chart
      ? (layer.chart.data as Record<string, unknown> | undefined)?.tBarScripts
      : (layer.widgetConfig as Record<string, unknown> | undefined)?.tBarScripts
    if (Array.isArray(rawScripts)) {
      for (const rawScript of rawScripts) {
        if (!rawScript || typeof rawScript !== "object" || Array.isArray(rawScript)) continue
        const rec = rawScript as Record<string, unknown>
        if (typeof rec.code !== "string") continue
        const s = rawScript as unknown as DevScriptEntry & { settingsJson?: string }
        out.push({
          boardId,
          ownerId: layer.id,
          layer,
          twinScene: layer.twinScene ?? (scene.view === "scene" ? scene : null),
          script: {
            ...s,
            hook: parseTwinExtensionHook(s),
            code: stripTwinExtensionHookPragma(s.code),
          },
        })
      }
    }
    const twinExts = layer.twinScene?.extensions
    if (Array.isArray(twinExts)) {
      for (const ext of twinExts) {
        if (!ext || typeof ext.code !== "string") continue
        const settingsJson = parseTwinExtensionSettingsJson(ext)
        out.push({
          boardId,
          ownerId: layer.id,
          ...(ext.targetNodeId ? { targetNodeId: ext.targetNodeId } : {}),
          layer,
          twinScene: layer.twinScene ?? null,
          script: {
            id: ext.id,
            name: ext.name,
            hook: parseTwinExtensionHook(ext),
            enabled: ext.enabled,
            code: stripTwinExtensionHookPragma(ext.code),
            ...(settingsJson ? { settingsJson } : {}),
          },
        })
      }
    }
  }
  return out
}

function mapTwinRuleToInteractionRule(
  r: TwinInteractionRule,
  slotLayerId?: string,
  twinNodes?: readonly TwinSceneNode[],
): InteractionRule {
  return twinInteractionRuleToLayerRule(r, slotLayerId, twinNodes)
}

export type ScopedPreviewInteractionRule = {
  ownerLayerId: string
  fromTwinScene: boolean
  rule: InteractionRule
}

export function collectSceneCustomEventRules(scene: Scene): ScopedPreviewInteractionRule[] {
  const out: ScopedPreviewInteractionRule[] = []
  for (const r of scene.interactions ?? []) {
    out.push({
      ownerLayerId: "__scene__",
      fromTwinScene: true,
      rule: mapTwinRuleToInteractionRule(r, undefined, scene.nodes),
    })
  }
  for (const l of scene.cuboids ?? []) {
    const layerId = l.id || "__scene__"
    for (const r of l.interactions ?? []) {
      out.push({ ownerLayerId: layerId, fromTwinScene: false, rule: r })
    }
    for (const r of l.twinScene?.interactions ?? []) {
      out.push({
        ownerLayerId: layerId,
        fromTwinScene: true,
        rule: mapTwinRuleToInteractionRule(r, l.id, l.twinScene?.nodes),
      })
    }
  }
  return out
}

export function matchCustomEventInteractionRules(
  rules: readonly InteractionRule[] | undefined,
  eventName: string,
): InteractionRule[] {
  if (!Array.isArray(rules) || rules.length === 0) return []
  return rules.filter((rule) => {
    if (!rule || !rule.enabled) return false
    if (rule.trigger !== "custom-event" && rule.trigger !== "custom") return false
    const expected = rule.eventName?.trim() ?? ""
    return !expected || expected === eventName
  })
}

export type PreviewCustomEventDeps = {
  boardScene: Scene
  extraScenes?: ReadonlyArray<Scene | null | undefined>
  orderedBoardIds: readonly string[]
  conditionContext?: KitConditionContext
  host: TwinCanvasHost | null
  getLayerEntry: (layerId: string) => { boardId: string; layer: EditableLayer } | undefined
  updateLayer: (layerId: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  updateKitPopup: (boardId: string, layerId: string, openNext: boolean) => void
  updateKitTab: (boardId: string, layerId: string, nextIdx: number) => void
  updateKitActiveIndex?: (boardId: string, layerId: string, nextIdx: number) => void
  setCarouselPlaying: (playing: boolean) => void
  isCarouselPlaying: () => boolean
  stepBoard?: (delta: 1 | -1) => void
  navigateBoard: (boardId: string) => void
  onSwitchState?: (stateId: string, targetLayerId?: string) => void
  onRefreshData?: (sourceId?: string) => void
  onUpdateParam?: (key: string, value: string) => void
  getProjectParams?: () => Record<string, string>
  onPayloadWrite?: (sourceId: string, payload: unknown) => void
  onClearPayload?: (sourceId: string) => void
  onApplyLinkage?: (
    targetLayerId: string | undefined,
    conditions: readonly LinkageConditionItem[],
    sourceLayerId: string,
  ) => void
  onWithdrawLinkage?: (
    targetLayerId: string | undefined,
    sourceLayerId: string,
    names?: readonly string[],
  ) => void
  onGuestLogout?: () => void
  onFullscreenControl?: (payload?: string) => void
  onWidgetCustomHook?: (
    targetId: string,
    payload: string | undefined,
    event: ChartElementEventPayload,
  ) => void
  onEmitExtensionListeners?: (eventName: string, payload: unknown) => void
  onRunCustomScripts?: (detail: Record<string, unknown>, targetLayerId?: string) => void
  onRunInlineScript?: (
    code: string,
    layerId: string,
    event: ChartElementEventPayload,
    rule: InteractionRule,
  ) => void
  onControl3dPopup?: (targetId: string, payload?: string, hintNodeId?: string) => void
  onRecordNodeState?: (slotId: string, nodeId: string, stateName: string) => void
  activeEvents?: Set<string>
  interactionAbortSignal?: AbortSignal
}

const PREVIEW_KIT_CLICK_TRIGGERS = new Set(["click", "select", "itemClick"])
const PREVIEW_KIT_CLICK_DIRECT_ACTIONS = new Set([
  "switch-state",
  "control-popup",
  "show-layer",
  "hide-layer",
  "toggle-layer",
])

function isPreviewRuleHandledByKitClick(rule: InteractionRule): boolean {
  if (!rule.enabled || !PREVIEW_KIT_CLICK_TRIGGERS.has(rule.trigger)) return false
  if (rule.target === "__board__") return false
  if (PREVIEW_KIT_CLICK_DIRECT_ACTIONS.has(rule.action)) return true
  if (
    (rule.action === "widget-custom" || rule.action === "componentCustom") &&
    typeof rule.actionPayload === "string" &&
    rule.actionPayload.startsWith("switchTab:")
  ) {
    return true
  }
  return false
}

export function buildPreviewInteractionCallbacks(
  deps: PreviewCustomEventDeps,
  options: {
    ownerLayerId: string
    twinSlotId?: string
    scopedPayload: ChartElementEventPayload
    rule?: InteractionRule
  },
): ChartInteractionCallbacks {
  const { ownerLayerId, twinSlotId = "", scopedPayload, rule } = options
  const normalizeMarkerSlot = (slotId: string) =>
    slotId === "__scene__" || slotId === "__board__" ? "" : slotId || twinSlotId

  const controlPopupCallback = (targetId: string, payload?: string) => {
    const found = targetId ? deps.getLayerEntry(targetId) : undefined
    if (!found || isWhaleTwinLayer(found.layer) || Boolean(found.layer.twinScene)) {
      const fallbackTarget = found ? "" : targetId
      if (deps.onControl3dPopup) {
        deps.onControl3dPopup(fallbackTarget, payload)
      } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:control-popup", { detail: { targetId: fallbackTarget, payload } }),
        )
      }
      return
    }
    const mode = (payload ?? "").trim().toLowerCase()
    if (found.layer.kit?.widgetType === "widget.group.popup") {
      const currentlyOpen = found.layer.kit.popupOpen ?? !found.layer.hidden
      const openNext =
        mode === "close" || mode === "hide"
          ? false
          : mode === "open" || mode === "show"
            ? true
            : !currentlyOpen
      deps.updateKitPopup(found.boardId, targetId, openNext)
      return
    }
    const nextHidden =
      mode === "close" || mode === "hide"
        ? true
        : mode === "open" || mode === "show"
          ? false
          : !(found.layer.hidden === true)
    deps.updateLayer(targetId, { hidden: nextHidden })
    if (!nextHidden) {
      const sceneLayers = (deps.boardScene.cuboids ?? []) as EditableLayer[]
      for (const dId of collectPopupRevealDescendantIds(sceneLayers, targetId)) {
        deps.updateLayer(dId, { hidden: false })
      }
    }
  }

  return {
    switchState: (stateId, targetId) => {
      const nextState = stateId || "default"
      const activeHost = deps.host
      if (targetId && targetId !== "__board__" && targetId !== "__scene__") {
        if (targetId.includes("::")) {
          const sepIdx = targetId.indexOf("::")
          const rawSlot = targetId.slice(0, sepIdx).trim()
          const nodeId = targetId.slice(sepIdx + 2).trim()
          const slotId =
            rawSlot === "__self__"
              ? twinSlotId
              : rawSlot === "__board__" || rawSlot === "__scene__"
                ? ""
                : rawSlot
          if (
            nodeId &&
            nodeId !== "__scene__" &&
            nodeId !== "__all__" &&
            nodeId !== "*" &&
            activeHost?.switchNodeState(slotId, nodeId, nextState)
          ) {
            deps.onRecordNodeState?.(slotId, nodeId, nextState)
            return
          }
        }
        const isTopLayer =
          deps.boardScene.view !== "scene" &&
          (deps.boardScene.cuboids ?? []).some((c) => c.id === targetId)
        if (
          !isTopLayer &&
          targetId !== "__all__" &&
          targetId !== "*" &&
          activeHost?.switchNodeState(twinSlotId, targetId, nextState)
        ) {
          deps.onRecordNodeState?.(twinSlotId, targetId, nextState)
          return
        }
      }
      deps.onSwitchState?.(
        nextState,
        targetId && targetId !== "__board__" && targetId !== "__scene__"
          ? targetId
          : undefined,
      )
    },
    getLayer: (targetId) => {
      const direct = deps.getLayerEntry(targetId)?.layer
      if (direct) return direct
      const sepIdx = targetId.indexOf("::")
      const slotId = sepIdx >= 0 ? targetId.slice(0, sepIdx).trim() : ""
      const nodeId = sepIdx >= 0 ? targetId.slice(sepIdx + 2).trim() : targetId
      if (slotId) {
        const slot = deps.getLayerEntry(slotId)?.layer
        const hit = slot?.twinScene?.nodes?.find((n) => n.id === nodeId)
        if (hit) return { id: targetId, hidden: hit.visible === false } as EditableLayer
      }
      const topHit = (deps.boardScene.nodes ?? []).find((n) => n.id === nodeId)
      if (topHit) return { id: targetId, hidden: topHit.visible === false } as EditableLayer
      for (const c of deps.boardScene.cuboids ?? []) {
        const hit = c.twinScene?.nodes?.find((n) => n.id === nodeId)
        if (hit) return { id: targetId, hidden: hit.visible === false } as EditableLayer
      }
      return undefined
    },
    updateLayer: (targetId, patch) => {
      deps.updateLayer(targetId, patch)
    },
    controlPopup: controlPopupCallback,
    controlCarousel: (targetId, payload) => {
      const mode = (payload ?? "").trim().toLowerCase()
      const found =
        targetId && targetId !== "__board__" && targetId !== "__self__"
          ? deps.getLayerEntry(targetId)
          : undefined
      if (found?.layer.chart) {
        const dataObj = found.layer.chart.data as Record<string, unknown>
        const nextCarousel =
          mode === "stop" || mode === "pause"
            ? false
            : mode === "start" || mode === "play"
              ? true
              : !(dataObj.tBarRowCarousel === true)
        deps.updateLayer(targetId, {
          chart: {
            ...found.layer.chart,
            data: { ...found.layer.chart.data, tBarRowCarousel: nextCarousel },
          },
        })
        return
      }
      if (mode === "next" || mode === "下一张") {
        deps.stepBoard?.(1)
        return
      }
      if (mode === "prev" || mode === "previous" || mode === "上一张") {
        deps.stepBoard?.(-1)
        return
      }
      const nextPlaying =
        mode === "stop" || mode === "pause"
          ? false
          : mode === "start" || mode === "play"
            ? true
            : !deps.isCarouselPlaying()
      deps.setCarouselPlaying(nextPlaying)
    },
    widgetCustom: (targetId, payload) => {
      const resolvedId = !targetId || targetId === "__self__" ? ownerLayerId : targetId
      const found = deps.getLayerEntry(resolvedId)
      if (payload?.startsWith("switchTab:") && found?.layer.kit) {
        const labels = kitTabLabels(found.layer.kit.source)
        const curIdx = found.layer.kit.activeTabIndex ?? 0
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
        deps.updateKitTab(found.boardId, resolvedId, nextIdx)
        return
      }
      if (payload?.startsWith("selectItem:") && found?.layer.kit) {
        const arg = payload.slice("selectItem:".length)
        const nextIdx = Math.max(0, Math.floor(Number(arg) || 0))
        deps.updateKitActiveIndex?.(found.boardId, resolvedId, nextIdx)
        return
      }
      if (
        payload === "openPopup"
        || payload === "closePopup"
        || payload === "hide-popup"
        || payload === "toggle-popup"
      ) {
        const popupMode =
          payload === "openPopup" ? "open" : payload === "toggle-popup" ? "toggle" : "close"
        controlPopupCallback(resolvedId, popupMode)
        return
      }
      if (found?.layer.chart && (payload === "playChart" || rule?.id === "chart-play")) {
        const opts = (found.layer.chart.data.chart ?? {}) as Record<string, unknown>
        const rev = Number(opts.racingPlayRevision ?? 0) + 1
        deps.updateLayer(resolvedId, {
          chart: {
            ...found.layer.chart,
            data: {
              ...found.layer.chart.data,
              chart: { ...opts, playAnimation: true, racingPlayRevision: rev },
            },
          },
        })
      }
      deps.onWidgetCustomHook?.(resolvedId, payload, scopedPayload)
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:widget-custom", {
            detail: { targetId: resolvedId, payload, event: scopedPayload },
          }),
        )
      }
    },
    updateParam: (key, value) => {
      if (deps.onUpdateParam) {
        deps.onUpdateParam(key, value)
      } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:update-param", {
            detail: { key, value, event: scopedPayload },
          }),
        )
      }
    },
    ...(deps.getProjectParams ? { getProjectParams: deps.getProjectParams } : {}),
    payloadWrite: (sourceId, payload) => {
      if (!sourceId) return
      if (deps.onPayloadWrite) {
        deps.onPayloadWrite(sourceId, payload)
      } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:payload-write", {
            detail: { sourceId, payload, event: scopedPayload },
          }),
        )
      }
    },
    clearPayload: (sourceId) => {
      if (!sourceId) return
      if (deps.onClearPayload) {
        deps.onClearPayload(sourceId)
      } else if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:clear-payload", {
            detail: { sourceId, event: scopedPayload },
          }),
        )
      }
    },
    openUrl: (url, openMode) => {
      if (typeof window === "undefined") return
      try {
        const parsed = new URL(url.trim())
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          if (openMode === "self") {
            window.location.assign(parsed.href)
          } else {
            window.open(parsed.href, "_blank", "noopener,noreferrer")
          }
        }
      } catch {
        // ignore invalid url
      }
    },
    fullscreenControl: (payload) => {
      if (deps.onFullscreenControl) {
        deps.onFullscreenControl(payload)
        return
      }
      if (typeof document !== "undefined") {
        const mode = (payload ?? "").trim().toLowerCase()
        if (mode === "exit") {
          exitPreviewFullscreen(document)
        } else if (mode === "enter") {
          requestPreviewFullscreen(document)
        } else if (document.fullscreenElement) {
          exitPreviewFullscreen(document)
        } else {
          requestPreviewFullscreen(document)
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
        if (typeof window.dispatchEvent === "function") {
          window.dispatchEvent(
            new CustomEvent("dt:guest-logout", { detail: { internalDispatched: true } }),
          )
        }
      }
      deps.onGuestLogout?.()
    },
    emitEvent: (nextEventName, payload) => {
      deps.onEmitExtensionListeners?.(nextEventName, payload)
      dispatchPreviewCustomEventRules(
        { eventName: nextEventName, payload, layerId: ownerLayerId },
        deps,
      )
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:interaction-event", {
            detail: {
              eventName: nextEventName,
              payload,
              layerId: ownerLayerId,
              internalDispatched: true,
            },
          }),
        )
      }
    },
    triggerDevEvent: (nextEventName, payload, lId, implicitSelf) => {
      dispatchPreviewCustomEventRules(
        {
          eventName: nextEventName,
          payload,
          layerId: lId || ownerLayerId,
          ...(implicitSelf ? { implicitSelf: true } : {}),
        },
        deps,
      )
      if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
        window.dispatchEvent(
          new CustomEvent("dt:dev-event", {
            detail: {
              eventName: nextEventName,
              payload,
              layerId: lId || ownerLayerId,
              ...(implicitSelf ? { implicitSelf: true } : {}),
              internalDispatched: true,
            },
          }),
        )
      }
    },
    refreshData: (sourceId) => deps.onRefreshData?.(sourceId),
    navigateBoard: (bId) => deps.navigateBoard(bId),
    selectMarker: (slotId, markerId) =>
      deps.host?.selectMarker(normalizeMarkerSlot(slotId), markerId),
    deselectMarker: (slotId, markerId) =>
      deps.host?.deselectMarker(normalizeMarkerSlot(slotId), markerId),
    switchMarkerView: (slotId, markerId, durationSec) =>
      deps.host?.focusMarkerView(normalizeMarkerSlot(slotId), markerId, durationSec),
    focusObjectView: (slotId, nodeId, durationSec) =>
      deps.host?.focusMarkerView(normalizeMarkerSlot(slotId), nodeId, durationSec ?? 0.8),
    switchCamera: (cameraId, presetId, durationSec, easing) => {
      const activeHost = deps.host
      if (!activeHost) return
      if (presetId) activeHost.flyToCameraPreset(cameraId, presetId, durationSec ?? 0.8, easing)
      else if (cameraId) activeHost.setActiveCamera(cameraId)
    },
    runScript: (code, event, ruleObj) => {
      const targetLayerId =
        !ruleObj.target || ruleObj.target === "__self__" ? ownerLayerId : ruleObj.target
      deps.onRunInlineScript?.(code, targetLayerId, event, ruleObj)
    },
  }
}

export function executePreviewWidgetInteractionRules(input: {
  layer: EditableLayer
  kind: string
  value: string
  handledByKit: boolean
  skipRules?: boolean
  deps: PreviewCustomEventDeps
}): number {
  const { layer, kind, value, handledByKit, skipRules = false, deps } = input
  if (skipRules || !Array.isArray(layer.interactions) || layer.interactions.length === 0) {
    return 0
  }
  const pointerTrigger = pointerInteractionTrigger(kind)
  const rawMatching = pointerTrigger
    ? // Pointer triggers already run via TwinCanvasHost.runLayerInteraction -> window events;
      // only execute rules whose actions LayerInteractionRuntime does not handle.
      layer.interactions.filter((r) => {
        if (!r.enabled || r.trigger !== pointerTrigger) return false
        if (handledByKit && layer.kit && isPreviewRuleHandledByKitClick(r)) return false
        if (pointerTrigger === "click" && Boolean(layer.chart) && r.chartClickObject === "element") {
          return false
        }
        if (r.action === "apply-linkage" || r.action === "withdraw-linkage") return true
        if (r.action === "widget-custom" && !parseWidgetCustomMediaCommand(r.actionPayload)) return true
        if (r.action === "componentCustom" && r.actionPayload !== "playChart" && r.id !== "chart-play") {
          return true
        }
        return false
      })
    : layer.interactions.filter(
        (r) =>
          r.enabled &&
          (r.trigger === "change" ||
            ((kind === "button" || kind === "kit") && PREVIEW_KIT_CLICK_TRIGGERS.has(r.trigger)) ||
            r.trigger === kind) &&
          !(handledByKit && layer.kit && isPreviewRuleHandledByKitClick(r)),
      )

  const matching = rawMatching.filter((r) => {
    const condId = r.dataConditionId
    if (r.trigger !== "data-condition" && condId) {
      const ctx = deps.conditionContext
      const condDef = ctx?.conditions.find((c) => c.id === condId)
      if (!ctx || !condDef) return false
      const rawRows = (layer.chart?.data as Record<string, unknown> | undefined)?.rows
      const layerRows = Array.isArray(rawRows)
        ? rawRows.filter(
            (row): row is Record<string, unknown> =>
              row !== null && typeof row === "object" && !Array.isArray(row),
          )
        : []
      if (!evaluateDataCondition(condDef, layerRows, ctx).matched) return false
    }
    return true
  })

  if (matching.length === 0) return 0

  const kitItemIdx =
    kind === "kit" && value.startsWith("item:") ? Number(value.slice(5)) : Number.NaN
  const resolvedCategory = Number.isFinite(kitItemIdx)
    ? (layer.control?.items[Math.floor(kitItemIdx)]?.label ?? value)
    : value
  const rowIndex = Number.isFinite(kitItemIdx) ? Math.floor(kitItemIdx) : 0
  const pdRec = layer.kit?.source?.privateData as Record<string, unknown> | undefined
  const pdRows = Array.isArray(pdRec?.rows)
    ? pdRec.rows
    : Array.isArray(pdRec?.data)
      ? pdRec.data
      : []
  const rawRows = pdRows as Record<string, unknown>[]
  const clickedRow = rawRows[rowIndex]
  const payload: ChartElementEventPayload = {
    layerId: layer.id,
    seriesIndex: 0,
    dataIndex: rowIndex,
    rowIndex,
    rowNumber: rowIndex + 1,
    colIndex: 0,
    columnUID: clickedRow ? Object.keys(clickedRow)[0] ?? "" : "",
    value: resolvedCategory,
    category: resolvedCategory || layer.id,
    ...(clickedRow ? { row: clickedRow } : {}),
  }

  void executeInteractionRulesWithOrder(
    matching,
    (rule) => {
      const callbacks = buildPreviewInteractionCallbacks(deps, {
        ownerLayerId: layer.id,
        scopedPayload: payload,
        rule,
      })
      executeChartInteractionAction(rule, payload, callbacks)
    },
    { signal: deps.interactionAbortSignal },
  )
  return matching.length
}

export function dispatchPreviewCustomEventRules(
  detail: Record<string, unknown>,
  deps: PreviewCustomEventDeps,
): { matchedCount: number } {
  const eventName = typeof detail.eventName === "string" ? detail.eventName.trim() : ""
  if (!eventName) return { matchedCount: 0 }
  if (deps.activeEvents?.has(eventName)) return { matchedCount: 0 }
  deps.activeEvents?.add(eventName)

  try {
    const targetLayerId = typeof detail.layerId === "string" ? detail.layerId : undefined
    const scopedRules: ScopedPreviewInteractionRule[] = [
      ...collectSceneCustomEventRules(deps.boardScene),
      ...(deps.extraScenes ?? []).flatMap((sc) => (sc ? collectSceneCustomEventRules(sc) : [])),
    ]
    const matchedSet = new Set(
      matchCustomEventInteractionRules(
        scopedRules.map((entry) => entry.rule),
        eventName,
      ),
    )
    const matchedEntries = scopedRules.filter((entry) => {
      if (!matchedSet.has(entry.rule)) return false
      const condId = entry.rule.dataConditionId
      if (entry.rule.trigger !== "data-condition" && condId) {
        const ctx = deps.conditionContext
        const condDef = ctx?.conditions.find((c) => c.id === condId)
        if (!ctx || !condDef) return false
        const ownerLayer =
          entry.ownerLayerId &&
          entry.ownerLayerId !== "__scene__" &&
          entry.ownerLayerId !== "__board__"
            ? deps.getLayerEntry(entry.ownerLayerId)?.layer
            : undefined
        const rawRows = (ownerLayer?.chart?.data as Record<string, unknown> | undefined)?.rows
        const layerRows = Array.isArray(rawRows)
          ? rawRows.filter(
              (r): r is Record<string, unknown> =>
                r !== null && typeof r === "object" && !Array.isArray(r),
            )
          : []
        if (!evaluateDataCondition(condDef, layerRows, ctx).matched) return false
      }
      return true
    })

    if (matchedEntries.length > 0) {
      const entryByRule = new Map(matchedEntries.map((entry) => [entry.rule, entry]))
      void executeInteractionRulesWithOrder(
        matchedEntries.map((entry) => entry.rule),
        (rule) => {
          const entry = entryByRule.get(rule)
          const ownerLayerId = entry?.ownerLayerId ?? "__scene__"
          const twinSlotId =
            entry?.fromTwinScene && ownerLayerId !== "__scene__" && ownerLayerId !== "__board__"
              ? ownerLayerId
              : ""
          const scopedPayload: ChartElementEventPayload = {
            layerId: entry?.fromTwinScene ? ownerLayerId : (targetLayerId ?? ownerLayerId),
            seriesIndex: 0,
            dataIndex: 0,
            category: eventName,
            ...(detail.payload && typeof detail.payload === "object" && !Array.isArray(detail.payload)
              ? { row: detail.payload as Record<string, unknown> }
              : {}),
          }
          const scopedCallbacks = buildPreviewInteractionCallbacks(deps, {
            ownerLayerId,
            twinSlotId,
            scopedPayload,
            rule,
          })
          executeChartInteractionAction(rule, scopedPayload, scopedCallbacks)
        },
      )
    }

    deps.onRunCustomScripts?.(detail, targetLayerId)
    return { matchedCount: matchedEntries.length }
  } finally {
    deps.activeEvents?.delete(eventName)
  }
}

export type PreviewHostSyncRecord = {
  host: TwinCanvasHost | null
  boardId: string
}

export function isHostSyncedForPreviewBoard(
  synced: PreviewHostSyncRecord | null,
  host: TwinCanvasHost | null,
  boardId: string,
): boolean {
  return Boolean(host && synced && synced.host === host && synced.boardId === boardId)
}

export function resolvePreviewLuaHostReady(
  host: TwinCanvasHost | null,
  hostReady?: boolean,
): boolean {
  if (!host) return false
  if (hostReady !== undefined) return hostReady
  return typeof host.getBackend === "function" ? Boolean(host.getBackend()) : true
}

export function uint8ArraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a === b) return true
  if (a.byteLength !== b.byteLength) return false
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function shouldSyncPreviewDocument(
  prev: { host: TwinCanvasHost; snapshot: Uint8Array } | null,
  host: TwinCanvasHost,
  snapshot: Uint8Array,
): boolean {
  if (!prev || prev.host !== host) return true
  return !uint8ArraysEqual(prev.snapshot, snapshot)
}

export function applyNodeStateOverridesToScene(
  scene: Scene,
  overrides: Record<string, string> | undefined,
): Scene {
  return applyTwinNodeStateOverridesToScene(scene, overrides)
}

const FRESH_DATA_CONTROL_KEYS = [
  "visible-mesh-name",
  "visible-mesh-value",
  "visible-mesh-names",
  "visible-mesh-values",
  "color-mesh-name",
  "color-mesh-value",
  "color-mesh-names",
  "color-mesh-values",
] as const

export function collectChangedTwinNodeIds(
  prevNodes: readonly TwinSceneNode[] | undefined,
  nextNodes: readonly TwinSceneNode[] | undefined,
): string[] {
  if (!nextNodes || nextNodes.length === 0) return []
  const origById = new Map((prevNodes ?? []).map((n) => [n.id, n]))
  return nextNodes.filter((n) => origById.get(n.id) !== n).map((n) => n.id)
}

export function mergePatchedTwinNodesWithFreshData(
  freshNodes: readonly TwinSceneNode[] | undefined,
  patchedNodes: readonly TwinSceneNode[] | undefined,
  dirtyNodeIds: readonly string[] | undefined,
): TwinSceneNode[] | undefined {
  if (!patchedNodes) return freshNodes as TwinSceneNode[] | undefined
  if (!freshNodes || freshNodes.length === 0) return [...patchedNodes]
  const freshById = new Map<string, TwinSceneNode>()
  for (const n of freshNodes) freshById.set(n.id, n)
  const dirtySet = dirtyNodeIds && dirtyNodeIds.length > 0 ? new Set(dirtyNodeIds) : undefined
  return patchedNodes.map((patched) => {
    const fresh = freshById.get(patched.id)
    if (!fresh) return patched
    if (dirtySet && !dirtySet.has(patched.id)) {
      return fresh
    }
    const nextProps: Record<string, unknown> = { ...patched.props }
    let propChanged = false
    for (const k of FRESH_DATA_CONTROL_KEYS) {
      const freshVal = fresh.props?.[k]
      if (freshVal !== undefined) {
        nextProps[k] = freshVal
        propChanged = true
      } else if (k in nextProps) {
        delete nextProps[k]
        propChanged = true
      }
    }
    return propChanged ? { ...patched, props: nextProps } : patched
  })
}

export function splitStandaloneTwinScenePatch(
  patch: Partial<TwinSceneDocumentFields>,
): {
  nodesPatch: TwinSceneNode[] | undefined
  sceneMetaPatch: Partial<Omit<TwinSceneDocumentFields, "nodes">>
} {
  const { nodes: nodesPatch, ...sceneMetaPatch } = patch
  return { nodesPatch, sceneMetaPatch }
}

export function ProjectPreview({
  name,
  boards,
  initialId,
  previewNotice,
  foreboard,
  backboard,
  demoOrder,
  projectParams,
  initialInteractionTest,
  conditionContext,
  linkedByLayer,
  boundRowsByNode,
  host,
  hostReady,
  externalBoardId,
  onActiveBoardChange,
  onSwitchState,
  onRefreshData,
  onUpdateLayer,
  onUpdateParam,
  onPayloadWrite,
  onClearPayload,
  onApplyLinkage,
  onWithdrawLinkage,
  onGuestLogout,
  onClose,
}: {
  name: string
  boards: ProjectBoard[]
  initialId: string
  previewNotice?: string | null
  foreboard?: ProjectBoard | null
  backboard?: ProjectBoard | null
  demoOrder?: ProjectDemoOrderConfig
  projectParams?: readonly ProjectParamItem[]
  initialInteractionTest?: { layerId: string; rule: InteractionRule }
  conditionContext?: KitConditionContext
  linkedByLayer?: ReadonlyMap<string, readonly number[]>
  boundRowsByNode?: ReadonlyMap<string, Row[]>
  /** 主画布宿主（单窗口复用：预览即主宿主的 Preview 模式切换）。 */
  host: TwinCanvasHost | null
  /** 宿主 WASM 渲染引擎是否已完成异步初始化并就绪（避免在 `pending` 期间丢弃 Lua `on_init` 变更）。 */
  hostReady?: boolean
  externalBoardId?: string
  onActiveBoardChange?: (boardId: string) => void
  onSwitchState?: (stateId: string, targetLayerId?: string) => void
  onRefreshData?: () => void
  onUpdateLayer?: (layerId: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  onUpdateParam?: (key: string, value: string) => void
  onPayloadWrite?: (sourceId: string, payload: unknown) => void
  onClearPayload?: (sourceId: string) => void
  onApplyLinkage?: (
    targetLayerId: string | undefined,
    conditions: readonly LinkageConditionItem[],
    sourceLayerId: string,
  ) => void
  onWithdrawLinkage?: (
    targetLayerId: string | undefined,
    sourceLayerId: string,
    names?: readonly string[],
  ) => void
  onGuestLogout?: () => void
  onClose: () => void
}) {
  const containerRef = useRef<HTMLDialogElement>(null)
  const prevBoardRef = useRef<TwinBoardInput | null>(null)
  const syncedHostBoardRef = useRef<PreviewHostSyncRecord | null>(null)
  const lastSyncedDocRef = useRef<{ host: TwinCanvasHost; snapshot: Uint8Array } | null>(null)
  const [scriptPatchesByBoard, setScriptPatchesByBoard] = useState<
    Record<string, Record<string, Partial<EditableLayer>>>
  >({})
  const [nodeStateOverridesByBoard, setNodeStateOverridesByBoard] = useState<
    Record<string, Record<string, string>>
  >({})
  const [kitOverridesByBoard, setKitOverridesByBoard] = useState<
    Record<string, KitRuntimeOverrides>
  >({})
  const [markerPopups, setMarkerPopups] = useState<Record<string, PreviewMarkerPopupCard>>({})
  const markerPopupsOpenRef = useRef<Map<string, boolean>>(new Map())
  const activeMarkerByPanelRef = useRef<Map<string, string>>(new Map())
  const localProjectVarsRef = useRef<Record<string, string>>({})
  useEffect(() => {
    const next: Record<string, string> = { ...localProjectVarsRef.current }
    for (const p of projectParams ?? []) {
      next[p.key] = p.value
    }
    localProjectVarsRef.current = next
  }, [projectParams])
  const [mapDrillStackByLayer, setMapDrillStackByLayer] = useState<Record<string, string[]>>({})
  const [map3dDrillOverridesByKey, setMap3dDrillOverridesByKey] = useState<
    Record<
      string,
      {
        nodes: TwinSceneNode[]
        materials: TwinMaterialDef[]
        camera?: { position: [number, number, number]; target: [number, number, number] }
      }
    >
  >({})
  const lastMap3dClickRef = useRef<{ key: string; atMs: number } | null>(null)
  const lastActive3dNodeIdRef = useRef<string | undefined>(undefined)
  const lastMap3dBroadcastRef = useRef<string>("")
  const onUpdateParamRef = useRef(onUpdateParam)
  useEffect(() => {
    onUpdateParamRef.current = onUpdateParam
  }, [onUpdateParam])
  const boundRowsByNodeRef = useRef(boundRowsByNode)
  useEffect(() => {
    boundRowsByNodeRef.current = boundRowsByNode
  }, [boundRowsByNode])

  const orderedBoards = useMemo(() => {
    const validIds = new Set(boards.map((b) => b.id))
    const configuredIds = Array.isArray(demoOrder?.boardIds)
      ? Array.from(new Set(demoOrder.boardIds.filter((id) => typeof id === "string" && validIds.has(id))))
      : []
    if (configuredIds.length === 0) return boards
    const byId = new Map(boards.map((b) => [b.id, b]))
    const ordered = configuredIds.map((id) => byId.get(id)!).filter(Boolean)
    for (const b of boards) {
      if (!configuredIds.includes(b.id)) ordered.push(b)
    }
    return ordered
  }, [boards, demoOrder])

  const demoSequence = useMemo(() => {
    const validIds = new Set(orderedBoards.map((b) => b.id))
    const configuredIds = Array.isArray(demoOrder?.boardIds)
      ? Array.from(new Set(demoOrder.boardIds.filter((id) => typeof id === "string" && validIds.has(id))))
      : []
    return configuredIds.length > 0 ? configuredIds : orderedBoards.map((b) => b.id)
  }, [demoOrder, orderedBoards])

  const [activeId, setActiveId] = useState(initialId)
  const activeIndex = Math.max(
    0,
    orderedBoards.findIndex((item) => item.id === activeId)
  )
  const board = orderedBoards[activeIndex] ?? orderedBoards[0]
  const baseSettings: BoardSettings = useMemo(
    () => ({
      ...DEFAULT_BOARD_SETTINGS,
      ...board.scene.settings,
    }),
    [board.scene.settings]
  )

  const [displayModeOverride, setDisplayModeOverride] = useState<BoardDisplayMode | null>(null)
  const [viewportSize, setViewportSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== "undefined" && window.innerWidth > 0 ? window.innerWidth : baseSettings.widthPx,
    height: typeof window !== "undefined" && window.innerHeight > 0 ? window.innerHeight : baseSettings.heightPx,
  }))
  useEffect(() => {
    const measureViewport = () => {
      const el = containerRef.current
      const nextWidth =
        el && el.clientWidth > 0
          ? el.clientWidth
          : typeof window !== "undefined" && window.innerWidth > 0
            ? window.innerWidth
            : 0
      const nextHeight =
        el && el.clientHeight > 0
          ? el.clientHeight
          : typeof window !== "undefined" && window.innerHeight > 0
            ? window.innerHeight
            : 0
      if (nextWidth > 0 && nextHeight > 0) {
        setViewportSize((prev) =>
          prev.width === nextWidth && prev.height === nextHeight
            ? prev
            : { width: nextWidth, height: nextHeight },
        )
      }
    }
    measureViewport()
    window.addEventListener("resize", measureViewport)
    document.addEventListener("fullscreenchange", measureViewport)
    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== "undefined" && containerRef.current) {
      observer = new ResizeObserver(measureViewport)
      observer.observe(containerRef.current)
    }
    return () => {
      window.removeEventListener("resize", measureViewport)
      document.removeEventListener("fullscreenchange", measureViewport)
      observer?.disconnect()
    }
  }, [])
  const [userToggledCarousel, setUserToggledCarousel] = useState(false)
  const [carouselPlaying, setCarouselPlaying] = useState(() =>
    demoOrder?.mode === "manual"
      ? false
      : demoOrder?.mode === "auto" ||
        demoOrder?.mode === "sequence" ||
        baseSettings.carouselEnabled === true
  )
  const [barHidden, setBarHidden] = useState(false)
  const [hoverBottom, setHoverBottom] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(
    () => typeof document !== "undefined" && Boolean(document.fullscreenElement),
  )
  const enteredFullscreenRef = useRef(
    typeof document !== "undefined" && Boolean(document.fullscreenElement),
  )
  const manualExitFullscreenRef = useRef(false)
  const [interactionNotice, setInteractionNotice] = useState<string | null>(null)
  const [selectedMap3dRegionName, setSelectedMap3dRegionName] = useState<string | null>(null)
  const [extensionError, setExtensionError] = useState<string | null>(null)
  const [fxDiagnosticState, setFxDiagnosticState] = useState<{
    boardId: string
    items: ExtractedFxDiagnostic[]
  }>({ boardId: board.id, items: [] })
  const visibleFxDiagnostics = useMemo(() => {
    if (fxDiagnosticState.boardId !== board.id || fxDiagnosticState.items.length === 0) return []
    const activeNodeIds = new Set<string>()
    for (const n of board.scene.nodes ?? []) {
      activeNodeIds.add(n.id)
    }
    for (const c of board.scene.cuboids ?? []) {
      if (c.id) activeNodeIds.add(c.id)
      for (const sn of (c as EditableLayer).twinScene?.nodes ?? []) {
        activeNodeIds.add(sn.id)
      }
    }
    return fxDiagnosticState.items.filter((d) => !d.nodeId || activeNodeIds.has(d.nodeId))
  }, [board.id, board.scene.cuboids, board.scene.nodes, fxDiagnosticState])
  const bannerKey = previewNotice ?? "__default__"
  const [bannerDismissedForKey, setBannerDismissedForKey] = useState<string | null>(null)
  const bannerText =
    bannerDismissedForKey === bannerKey ? null : (previewNotice || "预览模式 · 按 Esc 退出")
  const noticeTimerRef = useRef<number | null>(null)
  const initialTestRef = useRef(initialInteractionTest)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setBannerDismissedForKey(bannerKey)
    }, 3500)
    return () => window.clearTimeout(timer)
  }, [bannerKey])

  const resolvedSettings = useMemo<BoardSettings>(
    () => ({
      ...baseSettings,
      displayMode: resolvePreviewDisplayMode(board.scene, baseSettings, displayModeOverride),
    }),
    [baseSettings, board.scene, displayModeOverride]
  )

  const [board3dNodesOverridesByBoard, setBoard3dNodesOverridesByBoard] = useState<
    Record<string, TwinSceneNode[]>
  >({})
  const [board3dScenePatchByBoard, setBoard3dScenePatchByBoard] = useState<
    Record<string, Partial<Omit<TwinSceneDocumentFields, "nodes">>>
  >({})
  // Track which specific 3D node IDs were mutated by runtime FX/visibility actions per (board, slot)
  // so fresh data-bound nodes (e.g. `由名称控制` / payload-write) on untouched nodes are never overwritten.
  const [patchedTwinNodeIdsByBoard, setPatchedTwinNodeIdsByBoard] = useState<
    Record<string, Record<string, readonly string[]>>
  >({})
  const markPatchedTwinNodes = useCallback(
    (bId: string, slotKey: string, nodeIds: readonly string[]) => {
      const validIds = nodeIds.filter(Boolean)
      if (validIds.length === 0) return
      setPatchedTwinNodeIdsByBoard((prev) => {
        const prevBoard = prev[bId] ?? {}
        const prevList = prevBoard[slotKey] ?? []
        const existing = new Set(prevList)
        let added = false
        for (const id of validIds) {
          if (!existing.has(id)) {
            existing.add(id)
            added = true
          }
        }
        if (!added) return prev
        return {
          ...prev,
          [bId]: {
            ...prevBoard,
            [slotKey]: Array.from(existing),
          },
        }
      })
    },
    [],
  )

  const applyScriptPatchesToScene = useCallback(
    (boardId: string, scene: Scene): Scene => {
      const boardPatches = scriptPatchesByBoard[boardId]
      const boardNodesOv = board3dNodesOverridesByBoard[boardId]
      const boardScenePatch = board3dScenePatchByBoard[boardId]
      const keys = boardPatches ? Object.keys(boardPatches) : []
      if (keys.length === 0 && !boardNodesOv && !boardScenePatch) return scene
      const sceneDirtyIds = patchedTwinNodeIdsByBoard[boardId]?.["__scene__"]
      const mergedTopNodes = boardNodesOv
        ? mergePatchedTwinNodesWithFreshData(scene.nodes, boardNodesOv, sceneDirtyIds)
        : undefined
      return {
        ...scene,
        ...boardScenePatch,
        ...(mergedTopNodes ? { nodes: mergedTopNodes } : {}),
        ...(keys.length > 0
          ? {
              cuboids: (scene.cuboids ?? []).map((raw) => {
                const patch = raw.id ? boardPatches?.[raw.id] : undefined
                if (!patch) return raw
                const layer = raw as EditableLayer
                const mergedTwinScene =
                  patch.twinScene && layer.twinScene
                    ? {
                        ...layer.twinScene,
                        ...patch.twinScene,
                        nodes: mergePatchedTwinNodesWithFreshData(
                          layer.twinScene.nodes,
                          patch.twinScene.nodes,
                          patchedTwinNodeIdsByBoard[boardId]?.[layer.id],
                        ),
                      }
                    : patch.twinScene ?? layer.twinScene
                return {
                  ...layer,
                  ...patch,
                  ...(mergedTwinScene ? { twinScene: mergedTwinScene } : {}),
                  ...(patch.widgetConfig
                    ? { widgetConfig: { ...layer.widgetConfig, ...patch.widgetConfig } }
                    : {}),
                }
              }),
            }
          : {}),
      }
    },
    [
      board3dNodesOverridesByBoard,
      board3dScenePatchByBoard,
      patchedTwinNodeIdsByBoard,
      scriptPatchesByBoard,
    ],
  )

  const [map3dTimelineParams, setMap3dTimelineParams] = useState<Record<string, string>>({})
  const [map3dTimelinePlaying, setMap3dTimelinePlaying] = useState(true)
  const mergedTimelineParams = useMemo<Record<string, string>>(() => {
    const base = Object.fromEntries((projectParams ?? []).map((p) => [p.key, p.value]))
    return { ...base, ...map3dTimelineParams }
  }, [map3dTimelineParams, projectParams])

  const applyRuntimeToScene = useCallback(
    (boardId: string, scene: Scene, targetSettings?: BoardSettings): Scene => {
      const patched = applyScriptPatchesToScene(boardId, scene)
      const sceneDrillKey = `${boardId}::__scene__`
      const sceneDrillOv = map3dDrillOverridesByKey[sceneDrillKey]
      const hasEmbeddedDrill = (patched.cuboids ?? []).some(
        (l) => Boolean(map3dDrillOverridesByKey[`${boardId}::${l.id}`]),
      )
      const hasTimelineOverride = Object.keys(map3dTimelineParams).length > 0
      const hasStandaloneMap3d = (patched.nodes ?? []).some((n) => isMap3dRootNode(n))
      const hasEmbeddedMap3d = (patched.cuboids ?? []).some((l) =>
        ((l as EditableLayer).twinScene?.nodes ?? []).some((n) => isMap3dRootNode(n)),
      )
      const drillApplied: Scene =
        sceneDrillOv || hasEmbeddedDrill || (hasTimelineOverride && (hasStandaloneMap3d || hasEmbeddedMap3d))
          ? {
              ...patched,
              ...(sceneDrillOv
                ? {
                    nodes: applyAllMap3dNameControls(sceneDrillOv.nodes, [], mergedTimelineParams),
                    materials: sceneDrillOv.materials,
                    ...(sceneDrillOv.camera ? { camera: sceneDrillOv.camera } : {}),
                  }
                : hasTimelineOverride && hasStandaloneMap3d && patched.nodes
                  ? {
                      nodes: applyAllMap3dNameControls(patched.nodes, [], mergedTimelineParams),
                    }
                  : {}),
              ...(hasEmbeddedDrill || (hasTimelineOverride && hasEmbeddedMap3d)
                ? {
                    cuboids: (patched.cuboids ?? []).map((layer) => {
                      const embOv = map3dDrillOverridesByKey[`${boardId}::${layer.id}`]
                      const editable = layer as EditableLayer
                      if (embOv && editable.twinScene) {
                        return {
                          ...editable,
                          twinScene: {
                            ...editable.twinScene,
                            nodes: applyAllMap3dNameControls(embOv.nodes, [], mergedTimelineParams),
                            materials: embOv.materials,
                            ...(embOv.camera ? { camera: embOv.camera } : {}),
                          },
                        }
                      }
                      if (
                        hasTimelineOverride &&
                        editable.twinScene?.nodes?.some((n) => isMap3dRootNode(n))
                      ) {
                        return {
                          ...editable,
                          twinScene: {
                            ...editable.twinScene,
                            nodes: applyAllMap3dNameControls(
                              editable.twinScene.nodes,
                              [],
                              mergedTimelineParams,
                            ),
                          },
                        }
                      }
                      return layer
                    }),
                  }
                : {}),
            }
          : patched
      const stateApplied = applyNodeStateOverridesToScene(
        drillApplied,
        nodeStateOverridesByBoard[boardId],
      )
      const overrides = kitOverridesByBoard[boardId] ?? {}
      const patchedCuboids = stateApplied.cuboids ?? []
      const hasKit = patchedCuboids.some((layer) => Boolean(layer.kit))
      let nextCuboids = hasKit
        ? applyKitRuntimeToLayers(patchedCuboids as EditableLayer[], overrides)
        : (patchedCuboids as EditableLayer[])
      const effectiveTargetSettings = targetSettings ?? (scene.settings ? { ...DEFAULT_BOARD_SETTINGS, ...scene.settings } : undefined)
      if (effectiveTargetSettings?.layoutMode === "fluid" && effectiveTargetSettings.displayMode === "responsive") {
        nextCuboids = applyFluidBoardLayout(nextCuboids, effectiveTargetSettings, {
          widthPx: viewportSize.width,
          heightPx: viewportSize.height,
        })
      } else if (effectiveTargetSettings?.layoutMode === "fluid") {
        nextCuboids = applyFluidBoardLayout(nextCuboids, effectiveTargetSettings)
      } else if (effectiveTargetSettings?.displayMode === "responsive") {
        nextCuboids = applyResponsiveBoardLayout(
          nextCuboids,
          effectiveTargetSettings.widthPx,
          effectiveTargetSettings.heightPx,
          viewportSize.width,
          viewportSize.height,
        )
      }
      if (effectiveTargetSettings) {
        const responsive = effectiveTargetSettings.displayMode === "responsive"
        nextCuboids = applyFluidGroupLayouts(nextCuboids,
          responsive ? viewportSize.width : effectiveTargetSettings.widthPx,
          responsive ? viewportSize.height : effectiveTargetSettings.heightPx)
      }
      if (nextCuboids === patchedCuboids) return stateApplied
      return {
        ...stateApplied,
        cuboids: nextCuboids,
      }
    },
    [
      applyScriptPatchesToScene,
      kitOverridesByBoard,
      map3dDrillOverridesByKey,
      map3dTimelineParams,
      mergedTimelineParams,
      nodeStateOverridesByBoard,
      viewportSize.height,
      viewportSize.width,
    ],
  )

  const effectiveHostSettings = useMemo<BoardSettings>(
    () =>
      resolvedSettings.displayMode === "responsive"
        ? {
            ...resolvedSettings,
            widthPx: viewportSize.width,
            heightPx: viewportSize.height,
          }
        : resolvedSettings,
    [resolvedSettings, viewportSize.height, viewportSize.width],
  )

  const [light3dUserChoice, setLight3dUserChoice] = useState<boolean | undefined>(undefined)
  const showLight3dPrompt = useMemo(() => {
    if (light3dUserChoice !== undefined) return false
    if (board.scene.sceneSettings?.light3d?.mode === "promptBeforeLoad") return true
    return (board.scene.cuboids ?? []).some(
      (l) => (l as EditableLayer).twinScene?.sceneSettings?.light3d?.mode === "promptBeforeLoad",
    )
  }, [board.scene.cuboids, board.scene.sceneSettings?.light3d?.mode, light3dUserChoice])

  const currentBoardUnstripped = useMemo<TwinBoardInput>(() => {
    const runtimeScene = applyRuntimeToScene(board.id, board.scene, resolvedSettings)
    return {
      id: board.id,
      name: board.name,
      scene: applySessionLight3dChoiceToScene(
        runtimeScene as unknown as Parameters<typeof applySessionLight3dChoiceToScene>[0],
        light3dUserChoice,
      ) as unknown as Scene,
      settings: effectiveHostSettings,
    }
  }, [
    applyRuntimeToScene,
    board.id,
    board.name,
    board.scene,
    effectiveHostSettings,
    light3dUserChoice,
    resolvedSettings,
  ])

  const effectiveForeboardUnstripped = useMemo<TwinBoardInput | null>(() => {
    const src = resolvePreviewOverlaySourceScene(
      foreboard?.scene,
      board.scene.foreboard,
      orderedBoards[0]?.scene.foreboard,
    )
    if (!src) return null
    const foreId = foreboard?.id ?? "foreboard"
    const evalMapNodes =
      currentBoardUnstripped.scene.nodes && currentBoardUnstripped.scene.nodes.length > 0
        ? currentBoardUnstripped.scene.nodes
        : (currentBoardUnstripped.scene.cuboids ?? []).flatMap(
            (c) => (c as EditableLayer).twinScene?.nodes ?? [],
          )
    const syncedSrc = syncShowcaseForeboardWithMap3d(src, evalMapNodes, selectedMap3dRegionName)
    const foreSettings: BoardSettings = src.settings
      ? {
          ...DEFAULT_BOARD_SETTINGS,
          ...src.settings,
          displayMode: resolvedSettings.displayMode,
        }
      : resolvedSettings
    return {
      id: foreId,
      name: foreboard?.name ?? "前景看板",
      scene: applyRuntimeToScene(foreId, syncedSrc, foreSettings),
      settings:
        foreSettings.displayMode === "responsive"
          ? { ...foreSettings, widthPx: viewportSize.width, heightPx: viewportSize.height }
          : foreSettings,
    }
  }, [
    applyRuntimeToScene,
    board.scene.foreboard,
    currentBoardUnstripped.scene.cuboids,
    currentBoardUnstripped.scene.nodes,
    foreboard,
    orderedBoards,
    resolvedSettings,
    selectedMap3dRegionName,
    viewportSize.height,
    viewportSize.width,
  ])

  const activeMap3dTimelinePlan = useMemo(() => {
    const sc = currentBoardUnstripped.scene
    const plans = [
      ...collectMap3dTimelinePlans(sc.nodes ?? [], "", [], mergedTimelineParams),
      ...(sc.cuboids ?? []).flatMap((c) => {
        const ed = c as EditableLayer
        return ed.twinScene?.nodes?.length
          ? collectMap3dTimelinePlans(ed.twinScene.nodes, ed.id, [], mergedTimelineParams)
          : []
      }),
    ]
    return plans[0] ?? null
  }, [currentBoardUnstripped.scene, mergedTimelineParams])

  const selectMap3dTimelineFrame = useCallback((paramName: string, frame: string) => {
    setMap3dTimelineParams((prev) => ({ ...prev, [paramName]: frame }))
    onUpdateParamRef.current?.(paramName, frame)
  }, [])

  useEffect(() => {
    if (!activeMap3dTimelinePlan || !map3dTimelinePlaying) return
    const { frames, activeFrame, paramName, intervalMs, loop } = activeMap3dTimelinePlan
    if (frames.length < 2) return
    const timer = window.setInterval(() => {
      const curIdx = Math.max(0, frames.indexOf(activeFrame))
      const nextIdx = curIdx + 1
      if (nextIdx >= frames.length && !loop) {
        setMap3dTimelinePlaying(false)
        return
      }
      const nextFrame = frames[nextIdx % frames.length]!
      selectMap3dTimelineFrame(paramName, nextFrame)
    }, intervalMs)
    return () => window.clearInterval(timer)
  }, [activeMap3dTimelinePlan, map3dTimelinePlaying, selectMap3dTimelineFrame])

  const effectiveBackboardUnstripped = useMemo<TwinBoardInput | null>(() => {
    const src = resolvePreviewOverlaySourceScene(
      backboard?.scene,
      board.scene.backboard,
      orderedBoards[0]?.scene.backboard,
    )
    if (!src) return null
    const backId = backboard?.id ?? "backboard"
    const backSettings: BoardSettings = src.settings
      ? {
          ...DEFAULT_BOARD_SETTINGS,
          ...src.settings,
          displayMode: resolvedSettings.displayMode,
        }
      : resolvedSettings
    return {
      id: backId,
      name: backboard?.name ?? "背景看板",
      scene: applyRuntimeToScene(backId, src, backSettings),
      settings:
        backSettings.displayMode === "responsive"
          ? { ...backSettings, widthPx: viewportSize.width, heightPx: viewportSize.height }
          : backSettings,
    }
  }, [
    applyRuntimeToScene,
    backboard,
    board.scene.backboard,
    orderedBoards,
    resolvedSettings,
    viewportSize.height,
    viewportSize.width,
  ])

  const currentBoardInput = useMemo<TwinBoardInput>(() => ({
    ...currentBoardUnstripped,
    scene: stripKitClickVisibilityRulesForHost(currentBoardUnstripped.scene),
  }), [currentBoardUnstripped])

  const effectiveForeboard = useMemo<TwinBoardInput | null>(() => {
    if (!effectiveForeboardUnstripped) return null
    return {
      ...effectiveForeboardUnstripped,
      scene: stripKitClickVisibilityRulesForHost(effectiveForeboardUnstripped.scene),
    }
  }, [effectiveForeboardUnstripped])

  const effectiveBackboard = useMemo<TwinBoardInput | null>(() => {
    if (!effectiveBackboardUnstripped) return null
    return {
      ...effectiveBackboardUnstripped,
      scene: stripKitClickVisibilityRulesForHost(effectiveBackboardUnstripped.scene),
    }
  }, [effectiveBackboardUnstripped])

  const previewScenes = useMemo<Array<{ id: string; cuboids: EditableLayer[] }>>(
    () => [
      {
        id: currentBoardUnstripped.id,
        cuboids: (currentBoardUnstripped.scene.cuboids ?? []) as EditableLayer[],
      },
      ...(effectiveForeboardUnstripped
        ? [
            {
              id: effectiveForeboardUnstripped.id,
              cuboids: (effectiveForeboardUnstripped.scene.cuboids ?? []) as EditableLayer[],
            },
          ]
        : []),
      ...(effectiveBackboardUnstripped
        ? [
            {
              id: effectiveBackboardUnstripped.id,
              cuboids: (effectiveBackboardUnstripped.scene.cuboids ?? []) as EditableLayer[],
            },
          ]
        : []),
    ],
    [currentBoardUnstripped, effectiveForeboardUnstripped, effectiveBackboardUnstripped],
  )
  const previewScenesRef = useRef(previewScenes)
  useEffect(() => {
    previewScenesRef.current = previewScenes
  }, [previewScenes])

  const documentInput = useMemo<TwinDocumentInput>(
    () => ({
      mode: "preview",
      activeRole: "board",
      activeBoard: currentBoardInput,
      foreboard: effectiveForeboard,
      backboard: effectiveBackboard,
      selectedIds: [],
      showGrid: false,
      showRulers: false,
      zoom: "fit",
      ...(conditionContext ? { conditionContext } : {}),
      ...(linkedByLayer ? { linkedByLayer } : {}),
    }),
    [conditionContext, currentBoardInput, effectiveBackboard, effectiveForeboard, linkedByLayer]
  )

  const initialDocRef = useRef(documentInput)
  useEffect(() => {
    initialDocRef.current = documentInput
  }, [documentInput])

  const switchBoard = useCallback(
    (nextId: string) => {
      if (nextId === activeId) return
      prevBoardRef.current = currentBoardInput
      setDisplayModeOverride(null)
      markerPopupsOpenRef.current.clear()
      activeMarkerByPanelRef.current.clear()
      setMarkerPopups({})
      setActiveId(nextId)
    },
    [activeId, currentBoardInput]
  )

  const stepBoard = useCallback(
    (delta: number) => {
      if (orderedBoards.length <= 1) return
      const nextIndex = (activeIndex + delta + orderedBoards.length) % orderedBoards.length
      switchBoard(orderedBoards[nextIndex].id)
    },
    [activeIndex, orderedBoards, switchBoard]
  )

  const navigateRef = useRef(switchBoard)
  useEffect(() => {
    navigateRef.current = (id) => {
      const target =
        orderedBoards.find((item) => item.id === id) ??
        orderedBoards.find((item) => item.name === id)
      if (target) switchBoard(target.id)
    }
  }, [orderedBoards, switchBoard])

  // 预览态执行 tBarScripts 与 twinScene.extensions（7 个生命周期钩子 + getMountedInstance + dt:dev-event）
  const previewCallbacksRef = useRef({
    onSwitchState,
    onRefreshData,
    onUpdateLayer,
    onUpdateParam,
    onPayloadWrite,
    onClearPayload,
    onApplyLinkage,
    onWithdrawLinkage,
    onGuestLogout,
    projectParams,
    host,
  })
  useEffect(() => {
    previewCallbacksRef.current = {
      onSwitchState,
      onRefreshData,
      onUpdateLayer,
      onUpdateParam,
      onPayloadWrite,
      onClearPayload,
      onApplyLinkage,
      onWithdrawLinkage,
      onGuestLogout,
      projectParams,
      host,
    }
  })

  const conditionContextRef = useRef(conditionContext)
  useEffect(() => {
    conditionContextRef.current = conditionContext
  }, [conditionContext])

  const boardIdRef = useRef(board.id)
  useEffect(() => {
    boardIdRef.current = board.id
  }, [board.id])
  const boardNameRef = useRef(board.name)
  useEffect(() => {
    boardNameRef.current = board.name
  }, [board.name])
  const [appRemoteOpen, setAppRemoteOpen] = useState(false)
  const [debugDrawerOpen, setDebugDrawerOpen] = useState(false)
  const [devLogs, setDevLogs] = useState<
    Array<{ id: number; ts: string; level: string; scriptId: string; message: string }>
  >([])
  const devLogSeqRef = useRef(0)
  const appendPreviewDevLog = useCallback((level: string, scriptId: string, message: string) => {
    devLogSeqRef.current += 1
    const id = devLogSeqRef.current
    const now = new Date()
    const ts = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}:${String(now.getSeconds()).padStart(2, "0")}`
    setDevLogs((prev) => [...prev.slice(-199), { id, ts, level, scriptId, message }])
  }, [])
  const lastKitRulesRunRef = useRef<Map<string, number>>(new Map())
  const boardInteractionAbortRef = useRef<AbortController | null>(null)
  const lastChartClickKeyByLayerRef = useRef<Map<string, string>>(new Map())
  const isDuplicateHostPointerForKit = useCallback((detail: Record<string, unknown> | undefined) => {
    if (detail?.fromHostPointerTrigger !== true) return false
    const srcId = typeof detail.sourceLayerId === "string" ? detail.sourceLayerId : ""
    if (!srcId) return false
    const lastAt = lastKitRulesRunRef.current.get(srcId)
    return lastAt !== undefined && Date.now() - lastAt < 350
  }, [])
  useEffect(() => {
    if (typeof window === "undefined") return
    const onNoopPayload = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          payloadJson?: string
          event?: unknown
          sourceId?: string
          fromHostPointerTrigger?: boolean
          sourceLayerId?: string
        }>
      ).detail
      if (isDuplicateHostPointerForKit(detail)) return
      const jsonStr =
        typeof detail?.payloadJson === "string"
          ? detail.payloadJson
          : JSON.stringify(detail?.event ?? detail ?? {})
      appendPreviewDevLog("info", "[系统信息]", `[交互Payload] ${jsonStr}`)
    }
    const onControlCustom = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          targetId?: string
          command?: string
          payload?: string
          fromHostPointerTrigger?: boolean
          sourceLayerId?: string
        }>
      ).detail
      if (isDuplicateHostPointerForKit(detail)) return
      if (!detail?.targetId || !detail.command) return
      const targetScene = previewScenesRef.current.find((s) =>
        s.cuboids.some((l) => l.id === detail.targetId),
      )
      if (!targetScene) return
      const target = targetScene.cuboids.find((l) => l.id === detail.targetId)
      if (!target) return
      if (detail.command === "switchTab" || detail.command === "selectItem") {
        const idx = Math.max(0, Math.floor(Number(detail.payload) || 0))
        setKitOverridesByBoard((prev) => {
          const cur = prev[targetScene.id] ?? {}
          return {
            ...prev,
            [targetScene.id]: {
              ...cur,
              ...(detail.command === "switchTab"
                ? { tabByLayerId: { ...cur.tabByLayerId, [target.id]: idx } }
                : { activeIndexByLayerId: { ...cur.activeIndexByLayerId, [target.id]: idx } }),
            },
          }
        })
      } else if (
        detail.command === "openPopup"
        || detail.command === "closePopup"
        || detail.command === "hide-popup"
        || detail.command === "toggle-popup"
      ) {
        if (target.kit?.widgetType === "widget.group.popup") {
          setKitOverridesByBoard((prev) => {
            const cur = prev[targetScene.id] ?? {}
            const currentlyOpen =
              cur.popupOpenByLayerId?.[target.id] ?? target.kit?.popupOpen ?? !target.hidden
            const openNext =
              detail.command === "openPopup"
                ? true
                : detail.command === "toggle-popup"
                  ? !currentlyOpen
                  : false
            return {
              ...prev,
              [targetScene.id]: {
                ...cur,
                popupOpenByLayerId: { ...cur.popupOpenByLayerId, [target.id]: openNext },
                hiddenByLayerId: { ...cur.hiddenByLayerId, [target.id]: !openNext },
              },
            }
          })
          return
        }
        const nextHidden =
          detail.command === "openPopup"
            ? false
            : detail.command === "toggle-popup"
              ? !target.hidden
              : true
        const revealIds = !nextHidden
          ? collectPopupRevealDescendantIds(targetScene.cuboids, target.id)
          : []
        setScriptPatchesByBoard((prev) => {
          const curBoard = prev[targetScene.id] ?? {}
          const nextBoard: Record<string, Partial<Omit<EditableLayer, "id">>> = {
            ...curBoard,
            [target.id]: { ...curBoard[target.id], hidden: nextHidden },
          }
          for (const dId of revealIds) {
            nextBoard[dId] = { ...curBoard[dId], hidden: false }
          }
          return {
            ...prev,
            [targetScene.id]: nextBoard,
          }
        })
      }
    }
    window.addEventListener("dt:noop-payload", onNoopPayload)
    window.addEventListener("dt:control-custom", onControlCustom)
    return () => {
      window.removeEventListener("dt:noop-payload", onNoopPayload)
      window.removeEventListener("dt:control-custom", onControlCustom)
    }
  }, [appendPreviewDevLog, isDuplicateHostPointerForKit])
  const [remoteZoomScale, setRemoteZoomScale] = useState(1)
  const [virtualCursor, setVirtualCursor] = useState<{
    enabled: boolean
    u: number
    v: number
  }>({ enabled: false, u: 0.5, v: 0.5 })
  const remoteChannelRef = useRef<ShanhaibiRemoteChannelHandle | null>(null)
  const luaWorkerHostRef = useRef<LuaScriptWorkerHost | null>(null)
  const luaExtensionBridgeRef = useRef<LuaExtensionBridge | null>(null)
  const jsExtHostRef = useRef<JsExtensionHost | null>(null)
  const loadedPreviewLuaKeyRef = useRef<string | null>(null)
  const map2dDrillTrackerRef = useRef(createMap2dDrillTracker())
  const pendingLuaTelemetryRef = useRef<Map<string, LuaTelemetrySample>>(new Map())
  const pushedLuaBoundRowSigsRef = useRef<Map<string, string>>(new Map())
  const prevLuaDataSigsRef = useRef<Map<string, string>>(new Map())

  const stagePreviewLuaTelemetry = useCallback((samples: readonly LuaTelemetrySample[]) => {
    if (samples.length === 0) return
    const activeWorker = luaWorkerHostRef.current
    const pending = pendingLuaTelemetryRef.current
    for (const sample of samples) {
      if (activeWorker) {
        activeWorker.pushTelemetry(sample)
      } else {
        const key = `${sample.nodeId}\0${sample.metric}`
        if (!pending.has(key) && pending.size >= 10_000) continue
        pending.set(key, sample)
      }
    }
  }, [])

  const boardSceneRef = useRef(currentBoardUnstripped.scene)
  useEffect(() => {
    boardSceneRef.current = currentBoardUnstripped.scene
  }, [currentBoardUnstripped.scene])
  const foreboardSceneRef = useRef<Scene | null>(effectiveForeboardUnstripped?.scene ?? null)
  useEffect(() => {
    foreboardSceneRef.current = effectiveForeboardUnstripped?.scene ?? null
  }, [effectiveForeboardUnstripped?.scene])
  const backboardSceneRef = useRef<Scene | null>(effectiveBackboardUnstripped?.scene ?? null)
  useEffect(() => {
    backboardSceneRef.current = effectiveBackboardUnstripped?.scene ?? null
  }, [effectiveBackboardUnstripped?.scene])

  const previewForeboardSourceScene = resolvePreviewOverlaySourceScene(
    foreboard?.scene,
    board.scene.foreboard,
    orderedBoards[0]?.scene.foreboard,
  )
  const previewBackboardSourceScene = resolvePreviewOverlaySourceScene(
    backboard?.scene,
    board.scene.backboard,
    orderedBoards[0]?.scene.backboard,
  )

  const luaScriptsBundle = useMemo(
    () =>
      collectLua54ExtensionScriptsFromScenes([
        board.scene,
        previewForeboardSourceScene,
        previewBackboardSourceScene,
      ]),
    [board.scene, previewBackboardSourceScene, previewForeboardSourceScene],
  )
  const hasPreviewRunScriptRules = useMemo(() => {
    const hasRunScript = (rules: readonly { action?: string; enabled?: boolean }[] | undefined) =>
      Array.isArray(rules) && rules.some((r) => r.enabled !== false && r.action === "run-script")
    const sceneHasRunScript = (sc?: Scene | null) => {
      if (!sc) return false
      if (hasRunScript(sc.interactions)) return true
      return (sc.cuboids ?? []).some((c) => {
        const editable = c as EditableLayer
        return (
          hasRunScript(editable.interactions) ||
          hasRunScript(editable.twinScene?.interactions)
        )
      })
    }
    return (
      sceneHasRunScript(board.scene) ||
      sceneHasRunScript(previewForeboardSourceScene) ||
      sceneHasRunScript(previewBackboardSourceScene)
    )
  }, [board.scene, previewBackboardSourceScene, previewForeboardSourceScene])
  const luaScriptsSerialized = useMemo(() => {
    if (luaScriptsBundle.sources.length === 0 && !hasPreviewRunScriptRules) return ""
    return JSON.stringify(luaScriptsBundle)
  }, [hasPreviewRunScriptRules, luaScriptsBundle])
  const isLuaHostReady = resolvePreviewLuaHostReady(host, hostReady)

  useEffect(() => {
    const pending = pendingLuaTelemetryRef.current
    const pushedSigs = pushedLuaBoundRowSigsRef.current
    pending.clear()
    pushedSigs.clear()
    if (!luaScriptsSerialized || typeof Worker === "undefined") return
    const onLuaTelemetryEvent = (event: Event) => {
      const detail = (event as CustomEvent).detail
      if (!detail || typeof detail !== "object") return
      const rows = Array.isArray(detail) ? detail : [detail]
      const samples = extractLuaTelemetryFromRows(
        rows.filter(
          (r): r is Record<string, unknown> =>
            Boolean(r) && typeof r === "object" && !Array.isArray(r),
        ),
      )
      stagePreviewLuaTelemetry(samples)
    }
    window.addEventListener("dt:lua-telemetry", onLuaTelemetryEvent)
    return () => {
      window.removeEventListener("dt:lua-telemetry", onLuaTelemetryEvent)
      pending.clear()
      pushedSigs.clear()
    }
  }, [board.id, luaScriptsSerialized, stagePreviewLuaTelemetry])

  // 预览数据源遥测补齐：把实时数据源绑定行（boundRowsByNode）转发进 LuaScriptWorkerHost，
  // 与发布页 DataRefreshManager 行为完全对齐（支持冷启动缓冲与按节点变更去重）。
  useEffect(() => {
    prevLuaDataSigsRef.current.clear()
    if (!luaScriptsSerialized || typeof Worker === "undefined") return
    const samples = collectChangedBoundRowsLuaTelemetry(
      boundRowsByNode,
      pushedLuaBoundRowSigsRef.current,
    )
    stagePreviewLuaTelemetry(samples)
    if (boundRowsByNode && luaExtensionBridgeRef.current) {
      for (const [nodeId, rows] of boundRowsByNode.entries()) {
        const sig = JSON.stringify(rows)
        if (prevLuaDataSigsRef.current.get(nodeId) !== sig) {
          prevLuaDataSigsRef.current.set(nodeId, sig)
          luaExtensionBridgeRef.current.notifyDataChanged(nodeId, rows, rows)
        }
      }
    }
  }, [board.id, boundRowsByNode, luaScriptsSerialized, stagePreviewLuaTelemetry])

  useEffect(() => {
    if (!luaScriptsSerialized || !luaExtensionBridgeRef.current) return
    luaExtensionBridgeRef.current.syncWatchedOptionsFromAdapter()
  }, [luaScriptsSerialized, previewScenes])

  const orderedBoardIdsRef = useRef<string[]>(orderedBoards.map((b) => b.id))
  useEffect(() => {
    orderedBoardIdsRef.current = orderedBoards.map((b) => b.id)
  }, [orderedBoards])

  const carouselPlayingRef = useRef(carouselPlaying)
  useEffect(() => {
    carouselPlayingRef.current = carouselPlaying
  }, [carouselPlaying])

  const activeCustomEventsRef = useRef<Set<string>>(new Set())

  const getPreviewLayerEntry = useCallback(
    (targetId: string): { boardId: string; layer: EditableLayer } | undefined => {
      for (const s of previewScenesRef.current) {
        const found = s.cuboids.find((l) => l.id === targetId)
        if (found) return { boardId: s.id, layer: found }
      }
      return undefined
    },
    [],
  )

  const applyPreviewLayerPatch = useCallback(
    (targetId: string, patch: Partial<Omit<EditableLayer, "id">>) => {
      const mergeLayerPatch = <T extends { widgetConfig?: EditableLayer["widgetConfig"] }>(
        base: T,
        p: Partial<Omit<EditableLayer, "id">>,
      ): T => ({
        ...base,
        ...p,
        ...(p.widgetConfig || base.widgetConfig
          ? { widgetConfig: { ...base.widgetConfig, ...p.widgetConfig } }
          : {}),
      })
      const targetScene = previewScenesRef.current.find((s) =>
        s.cuboids.some((l) => l.id === targetId),
      )
      if (targetScene) {
        // Keep synchronous refs fresh so back-to-back mutations in the same tick never clobber each other.
        previewScenesRef.current = previewScenesRef.current.map((s) =>
          s.id !== targetScene.id
            ? s
            : {
                ...s,
                cuboids: s.cuboids.map((l) =>
                  l.id === targetId ? mergeLayerPatch(l, patch) : l,
                ),
              },
        )
        if (targetScene.id === boardIdRef.current && boardSceneRef.current?.cuboids) {
          boardSceneRef.current = {
            ...boardSceneRef.current,
            cuboids: boardSceneRef.current.cuboids.map((l) =>
              l.id === targetId ? mergeLayerPatch(l, patch) : l,
            ),
          }
        } else if (
          foreboardSceneRef.current?.cuboids &&
          foreboardSceneRef.current.cuboids.some((l) => l.id === targetId)
        ) {
          foreboardSceneRef.current = {
            ...foreboardSceneRef.current,
            cuboids: foreboardSceneRef.current.cuboids.map((l) =>
              l.id === targetId ? mergeLayerPatch(l, patch) : l,
            ),
          }
        } else if (
          backboardSceneRef.current?.cuboids &&
          backboardSceneRef.current.cuboids.some((l) => l.id === targetId)
        ) {
          backboardSceneRef.current = {
            ...backboardSceneRef.current,
            cuboids: backboardSceneRef.current.cuboids.map((l) =>
              l.id === targetId ? mergeLayerPatch(l, patch) : l,
            ),
          }
        }
        setScriptPatchesByBoard((prev) => {
          const boardMap = prev[targetScene.id] ?? {}
          const existing = boardMap[targetId] ?? {}
          return {
            ...prev,
            [targetScene.id]: {
              ...boardMap,
              [targetId]: {
                ...existing,
                ...patch,
                ...(patch.widgetConfig || existing.widgetConfig
                  ? { widgetConfig: { ...existing.widgetConfig, ...patch.widgetConfig } }
                  : {}),
              },
            },
          }
        })
      }
      if (patch.hidden !== undefined) {
        const nextVisible = !patch.hidden
        const sepIdx = targetId.indexOf("::")
        const explicitSlotId = sepIdx >= 0 ? targetId.slice(0, sepIdx).trim() : ""
        const targetNodeId = sepIdx >= 0 ? targetId.slice(sepIdx + 2).trim() : targetId
        const curBoardScene = boardSceneRef.current
        const activeBId = boardIdRef.current
        const matchesNode = (n: TwinSceneNode) =>
          n.id === targetNodeId ||
          n.props?.sourceLayerId === targetNodeId ||
          n.props?.sourceLayerId === targetId
        if (!explicitSlotId && curBoardScene?.nodes?.some(matchesNode)) {
          const matchedTopIds = curBoardScene.nodes.filter(matchesNode).map((n) => n.id)
          markPatchedTwinNodes(activeBId, "__scene__", matchedTopIds)
          const nextTopNodes = curBoardScene.nodes.map((n) =>
            matchesNode(n) ? { ...n, visible: nextVisible } : n,
          )
          boardSceneRef.current = { ...curBoardScene, nodes: nextTopNodes }
          setBoard3dNodesOverridesByBoard((prev) => {
            const baseNodes = prev[activeBId] ?? curBoardScene.nodes ?? []
            return {
              ...prev,
              [activeBId]: baseNodes.map((n) =>
                matchesNode(n) ? { ...n, visible: nextVisible } : n,
              ),
            }
          })
        }
        for (const s of previewScenesRef.current) {
          for (const layer of s.cuboids) {
            if (explicitSlotId && layer.id !== explicitSlotId) continue
            if (!layer.twinScene?.nodes?.some(matchesNode)) continue
            const matchedSubIds = layer.twinScene.nodes.filter(matchesNode).map((n) => n.id)
            markPatchedTwinNodes(s.id, layer.id, matchedSubIds)
            const nextTwinNodes = layer.twinScene.nodes.map((n) =>
              matchesNode(n) ? { ...n, visible: nextVisible } : n,
            )
            const nextTwinScene = { ...layer.twinScene, nodes: nextTwinNodes }
            previewScenesRef.current = previewScenesRef.current.map((sc) =>
              sc.id !== s.id
                ? sc
                : {
                    ...sc,
                    cuboids: sc.cuboids.map((l) =>
                      l.id === layer.id ? { ...l, twinScene: nextTwinScene } : l,
                    ),
                  },
            )
            if (s.id === activeBId && boardSceneRef.current?.cuboids) {
              boardSceneRef.current = {
                ...boardSceneRef.current,
                cuboids: boardSceneRef.current.cuboids.map((l) =>
                  l.id === layer.id ? { ...l, twinScene: nextTwinScene } : l,
                ),
              }
            }
            setScriptPatchesByBoard((prev) => {
              const boardMap = prev[s.id] ?? {}
              const existing = boardMap[layer.id] ?? {}
              const baseTwin = existing.twinScene ?? layer.twinScene!
              const functionalNodes = (baseTwin.nodes ?? nextTwinNodes).map((n) =>
                matchesNode(n) ? { ...n, visible: nextVisible } : n,
              )
              return {
                ...prev,
                [s.id]: {
                  ...boardMap,
                  [layer.id]: {
                    ...existing,
                    twinScene: { ...baseTwin, nodes: functionalNodes },
                  },
                },
              }
            })
          }
        }
      }
      previewCallbacksRef.current.onUpdateLayer?.(targetId, patch)
    },
    [markPatchedTwinNodes],
  )

  const projectNameRef = useRef(name)
  useEffect(() => {
    projectNameRef.current = name
  }, [name])

  const previewScriptRegistryRef = useRef<ReturnType<typeof createShanhaibiBoardScriptRegistry> | null>(
    null,
  )
  const getPreviewScriptRegistry = useCallback(() => {
    if (!previewScriptRegistryRef.current) {
      previewScriptRegistryRef.current = createShanhaibiBoardScriptRegistry({
        getProjectName: () => projectNameRef.current || "山海鲸可视化项目",
        getProjectVariable: (key) =>
          localProjectVarsRef.current[key] ??
          previewCallbacksRef.current.projectParams?.find((p) => p.key === key)?.value ??
          "",
        setProjectVariable: (key, value) => {
          localProjectVarsRef.current[key] = value
          onUpdateParamRef.current?.(key, value)
        },
        listLayers: () => previewScenesRef.current.flatMap((s) => s.cuboids),
        getStandaloneTwinScene: () => {
          const sc = boardSceneRef.current
          if (!sc) return null
          return sc.view === "scene" || (sc.nodes?.length ?? 0) > 0 ? sc : null
        },
        updateTwinScene: (slotId, updater) => {
          if (!slotId || slotId === "__scene__") {
            const curScene = boardSceneRef.current
            if (!curScene) return
            const patch = updater(curScene)
            boardSceneRef.current = { ...curScene, ...patch }
            const activeBId = boardIdRef.current
            const { nodesPatch, sceneMetaPatch } = splitStandaloneTwinScenePatch(patch)
            if (nodesPatch) {
              const changedIds = collectChangedTwinNodeIds(curScene.nodes, nodesPatch)
              if (changedIds.length > 0) {
                markPatchedTwinNodes(activeBId, "__scene__", changedIds)
              }
              setBoard3dNodesOverridesByBoard((prev) => ({
                ...prev,
                [activeBId]: nodesPatch,
              }))
            }
            if (Object.keys(sceneMetaPatch).length > 0) {
              setBoard3dScenePatchByBoard((prev) => ({
                ...prev,
                [activeBId]: { ...prev[activeBId], ...sceneMetaPatch },
              }))
            }
            return
          }
          const entry = getPreviewLayerEntry(slotId)
          if (entry?.layer.twinScene) {
            const nextTwinScene = { ...entry.layer.twinScene, ...updater(entry.layer.twinScene) }
            const changedIds = collectChangedTwinNodeIds(
              entry.layer.twinScene.nodes,
              nextTwinScene.nodes,
            )
            if (changedIds.length > 0) {
              markPatchedTwinNodes(entry.boardId, slotId, changedIds)
            }
            previewScenesRef.current = previewScenesRef.current.map((s) =>
              s.id !== entry.boardId
                ? s
                : {
                    ...s,
                    cuboids: s.cuboids.map((l) =>
                      l.id === slotId ? { ...l, twinScene: nextTwinScene } : l,
                    ),
                  },
            )
            applyPreviewLayerPatch(slotId, { twinScene: nextTwinScene })
          }
        },
        readLayerOption: (targetLayerId, path) => {
          const found = getPreviewLayerEntry(targetLayerId)
          if (!found) return undefined
          return readExtendedLayerOption(found.layer, path)
        },
        writeLayerOption: (targetLayerId, pathOrPatch, value) => {
          const found = getPreviewLayerEntry(targetLayerId)
          if (!found) return
          const parts = Array.isArray(pathOrPatch)
            ? pathOrPatch.map(String).filter(Boolean)
            : typeof pathOrPatch === "string"
              ? pathOrPatch.replace(/^chart\./, "").split(".").filter(Boolean)
              : null
          const syncLocalPreviewLayer = (patch: Partial<Omit<EditableLayer, "id">>) => {
            previewScenesRef.current = previewScenesRef.current.map((s) =>
              s.id !== found.boardId
                ? s
                : {
                    ...s,
                    cuboids: s.cuboids.map((l) => (l.id === targetLayerId ? { ...l, ...patch } : l)),
                  },
            )
            applyPreviewLayerPatch(targetLayerId, patch)
          }
          if (parts && parts.length === 1 && (parts[0] === "text" || parts[0] === "content")) {
            syncLocalPreviewLayer(buildLayerTextPatch(found.layer, String(value ?? "")))
            return
          }
          if (
            parts &&
            parts.length === 1 &&
            (parts[0] === "opacity" || parts[0] === "hidden" || parts[0] === "rotation")
          ) {
            const topPatch = buildBasicLayerPropPatch(found.layer, parts[0], value)
            if (topPatch) {
              syncLocalPreviewLayer(topPatch)
              return
            }
          }
          if (parts && parts.length >= 1 && parts[0] === "basic") {
            const basicPatch =
              parts.length === 1 &&
              value !== null &&
              typeof value === "object" &&
              !Array.isArray(value)
                ? buildBasicLayerPropPatch(found.layer, value as Record<string, unknown>)
                : parts.length >= 2
                  ? buildBasicLayerPropPatch(found.layer, parts[1]!, value)
                  : null
            if (basicPatch) {
              syncLocalPreviewLayer(basicPatch)
              return
            }
          }
          if (parts && parts.length > 0 && found.layer.chart) {
            const prevChart =
              (found.layer.chart.data.chart as Record<string, unknown> | undefined) ?? {}
            const { nextChart } = applyChartOptionWriteWithAliases(prevChart, parts, value)
            syncLocalPreviewLayer({
              chart: {
                ...found.layer.chart,
                data: {
                  ...found.layer.chart.data,
                  chart: nextChart,
                },
              },
            })
          } else if (parts && parts.length > 0 && found.layer.kit) {
            const prevOpts =
              (found.layer.kit.source?.options as Record<string, unknown> | undefined) ?? {}
            const nextOpts = writeNestedOptionPreservingArrays(prevOpts, parts, value)
            syncLocalPreviewLayer({
              kit: {
                ...found.layer.kit,
                source: { ...found.layer.kit.source, options: nextOpts },
              },
            })
          } else if (parts && parts.length > 0) {
            const prevCfg =
              (found.layer.widgetConfig as Record<string, unknown> | undefined) ?? {}
            const nextCfg = writeNestedOptionPreservingArrays(prevCfg, parts, value)
            syncLocalPreviewLayer({
              widgetConfig: nextCfg as EditableLayer["widgetConfig"],
            })
          } else if (
            !parts &&
            pathOrPatch !== null &&
            typeof pathOrPatch === "object" &&
            !Array.isArray(pathOrPatch)
          ) {
            const patchObj = pathOrPatch as Record<string, unknown>
            const nextPatch: Partial<EditableLayer> = {}
            if (
              patchObj.basic !== null &&
              typeof patchObj.basic === "object" &&
              !Array.isArray(patchObj.basic)
            ) {
              const basicPatch = buildBasicLayerPropPatch(
                found.layer,
                patchObj.basic as Record<string, unknown>,
              )
              if (basicPatch) Object.assign(nextPatch, basicPatch)
            }
            if (found.layer.chart) {
              const prevChart =
                (found.layer.chart.data.chart as Record<string, unknown> | undefined) ?? {}
              const chartEntries = Object.fromEntries(
                Object.entries(patchObj).filter(([k]) => k !== "basic"),
              )
              if (Object.keys(chartEntries).length > 0) {
                nextPatch.chart = {
                  ...found.layer.chart,
                  data: {
                    ...found.layer.chart.data,
                    chart: { ...prevChart, ...chartEntries },
                  },
                }
              }
            }
            if (Object.keys(nextPatch).length > 0) {
              syncLocalPreviewLayer(nextPatch)
            }
          }
        },
        readLayerRows: (targetLayerId) => {
          const found = getPreviewLayerEntry(targetLayerId)
          const bound = boundRowsByNodeRef.current?.get(targetLayerId)
          if (bound) return structuredClone(bound) as Record<string, unknown>[]
          const rows = (found?.layer.chart?.data as Record<string, unknown> | undefined)?.rows
          return Array.isArray(rows) ? (structuredClone(rows) as Record<string, unknown>[]) : []
        },
        resolveDataSlotRows: (targetLayerId, paths) => {
          const found = getPreviewLayerEntry(targetLayerId)
          if (!found) return null
          return {
            rows: resolveDataSlotRowsForLayer(found.layer, paths, boundRowsByNodeRef.current),
          }
        },
        getMountedInstanceForLayer: (targetLayerId) => {
          const curScene = boardSceneRef.current
          const targetLayer =
            targetLayerId === "__scene__" ? undefined : getPreviewLayerEntry(targetLayerId)?.layer
          const is3dContext =
            targetLayerId === "__scene__" ||
            (targetLayer && isWhaleTwinLayer(targetLayer)) ||
            (curScene?.view === "scene" &&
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
                (id, method, args) => previewCallbacksRef.current.host?.callLayerEcharts(id, method, args),
                (id) => {
                  const found = getPreviewLayerEntry(id)
                  if (!found?.layer.chart) return
                  const prevChart =
                    (found.layer.chart.data.chart as Record<string, unknown> | undefined) ?? {}
                  if (prevChart.__echartsOverlayActive === true) return
                  applyPreviewLayerPatch(id, {
                    chart: {
                      ...found.layer.chart,
                      data: {
                        ...found.layer.chart.data,
                        chart: { ...prevChart, __echartsOverlayActive: true },
                      },
                    },
                  })
                },
              )
            }
            return targetLayer?.widgetConfig ?? null
          }
          const activeHost = previewCallbacksRef.current.host
          const twinScene =
            targetLayerId === "__scene__"
              ? curScene
              : (targetLayer?.twinScene ?? (curScene?.view === "scene" ? curScene : null))
          return createMountedCesiumBridge({
            host: activeHost
              ? {
                  setActiveCamera: (cameraId) => activeHost.setActiveCamera(cameraId),
                  flyToCameraPreset: (cameraId, presetId, durationSec) =>
                    activeHost.flyToCameraPreset(cameraId, presetId, durationSec),
                  setCesiumCameraPose: (posX, posY, posZ, targetX, targetY, targetZ) =>
                    activeHost.setCesiumCameraPose(posX, posY, posZ, targetX, targetY, targetZ),
                }
              : null,
            twinScene,
          })
        },
        getExtensionInstancesForTarget: () => [],
        onApplyLinkage: (targetId, filter, sourceLayerId) => {
          const conditions = normalizeLinkageConditions(filter)
          if (conditions.length === 0) return
          previewCallbacksRef.current.onApplyLinkage?.(
            targetId,
            conditions,
            sourceLayerId || targetId || "__script__",
          )
        },
        onWithdrawLinkage: (targetId, sourceLayerId, names) => {
          previewCallbacksRef.current.onWithdrawLinkage?.(
            targetId,
            sourceLayerId || targetId || "__script__",
            names,
          )
        },
        onApplySelection: (targetId, selectionRecord) => {
          if (!targetId) return
          applyPreviewLayerPatch(targetId, {
            widgetConfig: {
              activeSelectionTransfer: selectionRecord,
            } as EditableLayer["widgetConfig"],
          })
          const targetScene = previewScenesRef.current.find((s) =>
            s.cuboids.some((l) => l.id === targetId),
          )
          const srcLayer = targetScene?.cuboids.find((l) => l.id === targetId)
          if (targetScene && srcLayer) {
            const allActiveLayers = previewScenesRef.current.flatMap((s) => s.cuboids)
            const propagated = propagateSelectionTransfer({
              sourceLayer: srcLayer,
              selection: selectionRecord,
              allLayers: allActiveLayers,
              forceAllowOutgoing: true,
            })
            for (const [recvId, transfer] of propagated.selectionTransferByLayerId) {
              const tabIdx = propagated.tabIndexByLayerId.get(recvId)
              const rowIdx = propagated.activeRowIndexByLayerId.get(recvId)
              const keyVal = propagated.activeKeyByLayerId.get(recvId)
              const mapFocus = propagated.mapFocusQueryByLayerId.get(recvId)
              const recvSceneId =
                previewScenesRef.current.find((s) => s.cuboids.some((l) => l.id === recvId))?.id ??
                targetScene.id
              applyPreviewLayerPatch(recvId, {
                widgetConfig: {
                  activeSelectionTransfer:
                    mapFocus !== undefined && transfer
                      ? { ...transfer, __mapFocusQuery: mapFocus }
                      : transfer,
                  ...(typeof tabIdx === "number" ? { activeOption: tabIdx } : {}),
                } as EditableLayer["widgetConfig"],
              })
              if (tabIdx !== undefined || rowIdx !== undefined || keyVal !== undefined) {
                setKitOverridesByBoard((prev) => {
                  const cur = prev[recvSceneId] ?? {}
                  const nextTab = { ...cur.tabByLayerId }
                  if (typeof tabIdx === "number") nextTab[recvId] = tabIdx
                  else if (tabIdx === null) delete nextTab[recvId]
                  return {
                    ...prev,
                    [recvSceneId]: {
                      ...cur,
                      ...(tabIdx !== undefined ? { tabByLayerId: nextTab } : {}),
                      ...(rowIdx !== undefined && rowIdx !== null
                        ? { activeIndexByLayerId: { ...cur.activeIndexByLayerId, [recvId]: rowIdx } }
                        : {}),
                      ...(keyVal !== undefined && keyVal !== null
                        ? { activeKeyByLayerId: { ...cur.activeKeyByLayerId, [recvId]: keyVal } }
                        : {}),
                    },
                  }
                })
              }
            }
          }
        },
        onWithdrawSelection: (targetId) => {
          if (!targetId) return
          applyPreviewLayerPatch(targetId, {
            widgetConfig: { activeSelectionTransfer: undefined } as EditableLayer["widgetConfig"],
          })
          const targetScene = previewScenesRef.current.find((s) =>
            s.cuboids.some((l) => l.id === targetId),
          )
          const srcLayer = targetScene?.cuboids.find((l) => l.id === targetId)
          if (targetScene && srcLayer) {
            const allActiveLayers = previewScenesRef.current.flatMap((s) => s.cuboids)
            const propagated = propagateSelectionTransfer({
              sourceLayer: srcLayer,
              selection: null,
              allLayers: allActiveLayers,
              forceAllowOutgoing: true,
            })
            const clearIdsByScene = new Map<string, string[]>()
            for (const recvId of propagated.selectionTransferByLayerId.keys()) {
              applyPreviewLayerPatch(recvId, {
                widgetConfig: { activeSelectionTransfer: undefined } as EditableLayer["widgetConfig"],
              })
              const recvSceneId =
                previewScenesRef.current.find((s) => s.cuboids.some((l) => l.id === recvId))?.id ??
                targetScene.id
              const bucket = clearIdsByScene.get(recvSceneId) ?? []
              bucket.push(recvId)
              clearIdsByScene.set(recvSceneId, bucket)
            }
            if (clearIdsByScene.size > 0) {
              setKitOverridesByBoard((prev) => {
                let next = prev
                for (const [sceneId, clearIds] of clearIdsByScene) {
                  const cur = prev[sceneId]
                  if (!cur) continue
                  const nextIdx = { ...cur.activeIndexByLayerId }
                  const nextKey = { ...cur.activeKeyByLayerId }
                  const nextTab = { ...cur.tabByLayerId }
                  for (const recvId of clearIds) {
                    delete nextIdx[recvId]
                    delete nextKey[recvId]
                    delete nextTab[recvId]
                  }
                  if (next === prev) next = { ...prev }
                  next[sceneId] = {
                    ...cur,
                    activeIndexByLayerId: nextIdx,
                    activeKeyByLayerId: nextKey,
                    tabByLayerId: nextTab,
                  }
                }
                return next
              })
            }
          }
        },
        onEmitCustomEvent: (eventName, payload, sourceLayerId, targetRef) => {
          if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
            const emitOwnerId =
              targetRef.kind === "layer"
                ? targetRef.layerId
                : targetRef.kind === "node3d"
                  ? targetRef.slotId || sourceLayerId
                  : sourceLayerId || "__board__"
            window.dispatchEvent(
              new CustomEvent("dt:dev-event", {
                detail: { eventName, payload, layerId: emitOwnerId },
              }),
            )
          }
        },
        onTrigger3dNodeClick: (slotId, nodeId) => {
          previewCallbacksRef.current.host?.select3dNodes(slotId, [nodeId])
        },
      })
    }
    return previewScriptRegistryRef.current
  }, [applyPreviewLayerPatch, getPreviewLayerEntry, markPatchedTwinNodes])

  const dispatchPreviewClickToLua = useCallback(
    (triggerPayload?: unknown, filterOwnerId?: string, skipElementDispatch?: boolean) => {
      const isPlain = (v: unknown): v is Record<string, unknown> =>
        v !== null && typeof v === "object" && !Array.isArray(v)
      const clickNodeId =
        isPlain(triggerPayload) && typeof triggerPayload.nodeId === "string"
          ? triggerPayload.nodeId
          : ""
      const clickLayerId =
        isPlain(triggerPayload) && typeof triggerPayload.layerId === "string"
          ? triggerPayload.layerId
          : filterOwnerId || ""
      luaWorkerHostRef.current?.dispatchEvent({
        ...(clickNodeId ? { targetNodeId: clickNodeId } : {}),
        eventName: "click",
        payloadJson: JSON.stringify(triggerPayload ?? {}),
      })
      if (!skipElementDispatch && clickLayerId) {
        luaExtensionBridgeRef.current?.dispatchElementEvent(clickLayerId, "click", triggerPayload)
      }
    },
    [],
  )

  const control3dPopup = useCallback(
    (targetId: string, payload?: string, hintNodeId?: string) => {
      const card = resolveControl3dPopupTransition({
        targetId,
        payload,
        boardScene: boardSceneRef.current,
        hintNodeId: hintNodeId ?? lastActive3dNodeIdRef.current,
        openPopups: markerPopupsOpenRef.current,
      })
      if (!card) return
      setMarkerPopups((prev) => {
        if (card.open) {
          return { ...prev, [card.panelUid]: card }
        }
        if (!(card.panelUid in prev)) return prev
        const next = { ...prev }
        delete next[card.panelUid]
        return next
      })
    },
    [],
  )

  const handleFullscreenControl = useCallback((payload?: string) => {
    if (typeof document === "undefined") return
    const mode = (payload ?? "").trim().toLowerCase()
    if (mode === "exit") {
      if (document.fullscreenElement) {
        manualExitFullscreenRef.current = true
        exitPreviewFullscreen(document)
      }
    } else if (mode === "enter") {
      manualExitFullscreenRef.current = false
      requestPreviewFullscreen(document)
    } else if (document.fullscreenElement) {
      manualExitFullscreenRef.current = true
      exitPreviewFullscreen(document)
    } else {
      manualExitFullscreenRef.current = false
      requestPreviewFullscreen(document)
    }
  }, [])

  const closePreview = useCallback(() => {
    manualExitFullscreenRef.current = true
    exitPreviewFullscreen()
    onClose()
  }, [onClose])

  const buildPreviewEventDeps = useCallback((): PreviewCustomEventDeps => ({
    boardScene: boardSceneRef.current,
    extraScenes: [foreboardSceneRef.current, backboardSceneRef.current],
    orderedBoardIds: orderedBoardIdsRef.current,
    conditionContext: conditionContextRef.current,
    host: previewCallbacksRef.current.host,
    getLayerEntry: getPreviewLayerEntry,
    updateLayer: applyPreviewLayerPatch,
    updateKitPopup: (targetBoardId, targetLayerId, openNext) => {
      setKitOverridesByBoard((prev) => {
        const prevOv = prev[targetBoardId] ?? {}
        return {
          ...prev,
          [targetBoardId]: {
            ...prevOv,
            popupOpenByLayerId: { ...prevOv.popupOpenByLayerId, [targetLayerId]: openNext },
            hiddenByLayerId: { ...prevOv.hiddenByLayerId, [targetLayerId]: !openNext },
          },
        }
      })
    },
    updateKitTab: (targetBoardId, targetLayerId, nextIdx) => {
      setKitOverridesByBoard((prev) => {
        const prevOv = prev[targetBoardId] ?? {}
        return {
          ...prev,
          [targetBoardId]: {
            ...prevOv,
            tabByLayerId: { ...prevOv.tabByLayerId, [targetLayerId]: nextIdx },
          },
        }
      })
    },
    updateKitActiveIndex: (targetBoardId, targetLayerId, nextIdx) => {
      setKitOverridesByBoard((prev) => {
        const prevOv = prev[targetBoardId] ?? {}
        return {
          ...prev,
          [targetBoardId]: {
            ...prevOv,
            activeIndexByLayerId: { ...prevOv.activeIndexByLayerId, [targetLayerId]: nextIdx },
          },
        }
      })
    },
    setCarouselPlaying: (playing) => setCarouselPlaying(playing),
    isCarouselPlaying: () => carouselPlayingRef.current,
    stepBoard: (delta) => stepBoard(delta),
    navigateBoard: (bId) => navigateRef.current(bId),
    onSwitchState: (stateId, targetId) =>
      previewCallbacksRef.current.onSwitchState?.(stateId, targetId),
    onRefreshData: () => previewCallbacksRef.current.onRefreshData?.(),
    onUpdateParam: (key, value) => {
      localProjectVarsRef.current[key] = value
      const merged: Record<string, string> = {}
      for (const p of previewCallbacksRef.current.projectParams ?? []) {
        if (p.key) merged[p.key] = String(p.value ?? "")
      }
      Object.assign(merged, localProjectVarsRef.current)
      previewCallbacksRef.current.host?.setProjectParams?.(merged)
      previewCallbacksRef.current.onUpdateParam?.(key, value)
    },
    getProjectParams: () => {
      const merged: Record<string, string> = {}
      for (const p of previewCallbacksRef.current.projectParams ?? []) {
        if (p.key) merged[p.key] = String(p.value ?? "")
      }
      Object.assign(merged, localProjectVarsRef.current)
      return merged
    },
    onPayloadWrite: (sourceId, payload) =>
      previewCallbacksRef.current.onPayloadWrite?.(sourceId, payload),
    onClearPayload: (sourceId) => previewCallbacksRef.current.onClearPayload?.(sourceId),
    onApplyLinkage: (targetLayerId, conditions, sourceLayerId) =>
      previewCallbacksRef.current.onApplyLinkage?.(targetLayerId, conditions, sourceLayerId),
    onWithdrawLinkage: (targetLayerId, sourceLayerId, names) =>
      previewCallbacksRef.current.onWithdrawLinkage?.(targetLayerId, sourceLayerId, names),
    onGuestLogout: () => previewCallbacksRef.current.onGuestLogout?.(),
    onWidgetCustomHook: (targetId, payload, event) => {
      if (parseWidgetCustomMediaCommand(payload)) {
        previewCallbacksRef.current.host?.testLayerInteraction(targetId, {
          id: "widget-custom-media",
          enabled: true,
          trigger: "click",
          action: "widget-custom",
          target: targetId,
          delayMs: 0,
          actionPayload: payload,
        })
      }
      luaExtensionBridgeRef.current?.dispatchElementEvent(targetId, "custom", {
        targetId,
        payload,
        event,
      })
    },
    onRunCustomScripts: (d, targetLId) => {
      const evName = typeof d.eventName === "string" ? d.eventName.trim() : ""
      const resolvedLayerId =
        targetLId || (typeof d.layerId === "string" ? d.layerId : "")
      if (resolvedLayerId && evName) {
        const primaryMatched =
          luaExtensionBridgeRef.current?.dispatchElementEvent(resolvedLayerId, evName, d) ?? false
        if (resolvedLayerId !== "__board__") {
          luaExtensionBridgeRef.current?.dispatchElementEvent("__board__", evName, d)
        }
        // DEF-BOARD-20: if emitted to implicit `__self__` (with no listener on source) or `__board__`,
        // fan out to other layers on the active board that registered a listener for `evName`.
        const allowFanOut =
          d.implicitSelf === true ||
          resolvedLayerId === "__self__" ||
          resolvedLayerId === "__board__"
        if (!primaryMatched && allowFanOut) {
          for (const sc of previewScenesRef.current) {
            for (const l of sc.cuboids) {
              if (l.id !== resolvedLayerId) {
                luaExtensionBridgeRef.current?.dispatchElementEvent(l.id, evName, d)
              }
            }
          }
        }
      }
      luaWorkerHostRef.current?.dispatchEvent({
        ...(resolvedLayerId && resolvedLayerId !== "__scene__" && resolvedLayerId !== "__board__" && resolvedLayerId !== "__self__"
          ? { targetNodeId: resolvedLayerId }
          : {}),
        eventName: evName || "custom",
        payloadJson: JSON.stringify(d),
      })
    },
    onRunInlineScript: (code, targetId, event, rule) => {
      luaExtensionBridgeRef.current?.runInlineScript(code, { targetId, event, rule })
    },
    onControl3dPopup: control3dPopup,
    onFullscreenControl: handleFullscreenControl,
    onRecordNodeState: (slotId, nodeId, stateName) => {
      if (stateName.trim().toLowerCase().startsWith("toggle:") || nodeId.endsWith("*")) return
      const targetBoardId = boardIdRef.current
      const key = `${slotId}::${nodeId}`
      setNodeStateOverridesByBoard((prev) => {
        const prevBoard = prev[targetBoardId] ?? {}
        if (prevBoard[key] === stateName) return prev
        return {
          ...prev,
          [targetBoardId]: {
            ...prevBoard,
            [key]: stateName,
          },
        }
      })
    },
    activeEvents: activeCustomEventsRef.current,
    interactionAbortSignal: boardInteractionAbortRef.current?.signal,
  }), [applyPreviewLayerPatch, control3dPopup, getPreviewLayerEntry, handleFullscreenControl, stepBoard])

  const buildPreviewEventDepsRef = useRef(buildPreviewEventDeps)
  useEffect(() => {
    buildPreviewEventDepsRef.current = buildPreviewEventDeps
  }, [buildPreviewEventDeps])

  // window listener for dt:dev-event, dt:interaction-event & all preview interaction events (must register BEFORE mounted hook!)
  useEffect(() => {
    const dispatchCustomInteractionEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<Record<string, unknown> | undefined>).detail ?? {}
      if (detail.internalDispatched === true || isDuplicateHostPointerForKit(detail)) return
      dispatchPreviewCustomEventRules(detail, buildPreviewEventDeps())
    }

    const handleControlPopupEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        targetId?: string
        payload?: string
        nodeId?: string
        event?: { nodeId?: string }
        fromHostPointerTrigger?: boolean
        sourceLayerId?: string
      } | undefined>).detail
      if (isDuplicateHostPointerForKit(detail)) return
      const rawTargetId = typeof detail?.targetId === "string" ? detail.targetId : ""
      const matchedEntry = rawTargetId ? getPreviewLayerEntry(rawTargetId) : undefined
      const matchedLayer = matchedEntry?.layer
      if (matchedEntry && matchedLayer && !isWhaleTwinLayer(matchedLayer) && !matchedLayer.twinScene) {
        if (
          detail?.fromHostPointerTrigger === true
          && typeof detail.sourceLayerId === "string"
          && detail.sourceLayerId
          && getPreviewLayerEntry(detail.sourceLayerId)?.layer.kit
        ) {
          // Kit layers execute 2D `control-popup` inside `applyKitClick` on the exact same click.
          return
        }
        const mode = (detail?.payload ?? "").trim().toLowerCase()
        if (matchedLayer.kit?.widgetType === "widget.group.popup") {
          setKitOverridesByBoard((prev) => {
            const prevOv = prev[matchedEntry.boardId] ?? {}
            const currentlyOpen =
              prevOv.popupOpenByLayerId?.[rawTargetId]
              ?? matchedLayer.kit?.popupOpen
              ?? !matchedLayer.hidden
            const openNext =
              mode === "close" || mode === "hide"
                ? false
                : mode === "open" || mode === "show"
                  ? true
                  : !currentlyOpen
            return {
              ...prev,
              [matchedEntry.boardId]: {
                ...prevOv,
                popupOpenByLayerId: { ...prevOv.popupOpenByLayerId, [rawTargetId]: openNext },
                hiddenByLayerId: { ...prevOv.hiddenByLayerId, [rawTargetId]: !openNext },
              },
            }
          })
          return
        }
        const nextHidden =
          mode === "close" || mode === "hide"
            ? true
            : mode === "open" || mode === "show"
              ? false
              : !(matchedLayer.hidden === true)
        applyPreviewLayerPatch(rawTargetId, { hidden: nextHidden })
        if (!nextHidden) {
          const boardCuboids =
            previewScenesRef.current.find((s) => s.id === matchedEntry.boardId)?.cuboids ?? []
          for (const dId of collectPopupRevealDescendantIds(boardCuboids, rawTargetId)) {
            applyPreviewLayerPatch(dId, { hidden: false })
          }
        }
        return
      }
      const targetId = matchedLayer ? "" : rawTargetId
      const hintNodeId =
        (typeof detail?.nodeId === "string" && detail.nodeId) ||
        (typeof detail?.event?.nodeId === "string" && detail.event.nodeId) ||
        undefined
      control3dPopup(targetId, detail?.payload, hintNodeId)
    }

    const handleRunScriptEvent = (evt: Event) => {
      const detail = (
        evt as CustomEvent<
          {
            targetId?: string
            payload?: string
            event?: ChartElementEventPayload
            fromHostPointerTrigger?: boolean
            sourceLayerId?: string
          } | undefined
        >
      ).detail
      if (isDuplicateHostPointerForKit(detail)) return
      const code = detail?.payload
      if (!code?.trim()) return
      const targetId = detail?.targetId || "__board__"
      const payloadEvent: ChartElementEventPayload = detail?.event ?? {
        layerId: targetId,
        seriesIndex: 0,
        dataIndex: 0,
        category: "",
      }
      luaExtensionBridgeRef.current?.runInlineScript(code, {
        targetId,
        event: payloadEvent,
        rule: {
          id: "window-run-script",
          enabled: true,
          trigger: "click",
          action: "run-script",
          target: targetId,
          actionPayload: code,
          delayMs: 0,
        },
      })
    }

    const handleControlCarouselEvent = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{
          targetId?: string
          payload?: string
          fromHostPointerTrigger?: boolean
          sourceLayerId?: string
        } | undefined>
      ).detail
      if (isDuplicateHostPointerForKit(detail)) return
      const rawTargetId = typeof detail?.targetId === "string" ? detail.targetId.trim() : ""
      const mode = (detail?.payload ?? "").trim().toLowerCase()
      const found =
        rawTargetId && rawTargetId !== "__board__" && rawTargetId !== "__self__"
          ? getPreviewLayerEntry(rawTargetId)
          : undefined
      if (found?.layer.chart) {
        const dataObj = found.layer.chart.data as Record<string, unknown>
        const nextCarousel =
          mode === "stop" || mode === "pause"
            ? false
            : mode === "start" || mode === "play"
              ? true
              : !(dataObj.tBarRowCarousel === true)
        applyPreviewLayerPatch(rawTargetId, {
          chart: {
            ...found.layer.chart,
            data: { ...found.layer.chart.data, tBarRowCarousel: nextCarousel },
          },
        })
        return
      }
      if (mode === "next" || mode === "下一张") {
        stepBoard(1)
        return
      }
      if (mode === "prev" || mode === "previous" || mode === "上一张") {
        stepBoard(-1)
        return
      }
      const nextPlaying =
        mode === "stop" || mode === "pause"
          ? false
          : mode === "start" || mode === "play"
            ? true
            : !carouselPlayingRef.current
      setCarouselPlaying(nextPlaying)
    }

    const handleUpdateParamEvent = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{
          key?: string
          value?: unknown
          fromHostPointerTrigger?: boolean
          sourceLayerId?: string
        } | undefined>
      ).detail
      if (isDuplicateHostPointerForKit(detail)) return
      const key = typeof detail?.key === "string" ? detail.key.trim() : ""
      if (!key) return
      const value = String(detail?.value ?? "")
      localProjectVarsRef.current[key] = value
      const merged: Record<string, string> = {}
      for (const p of previewCallbacksRef.current.projectParams ?? []) {
        if (p.key) merged[p.key] = String(p.value ?? "")
      }
      Object.assign(merged, localProjectVarsRef.current)
      previewCallbacksRef.current.host?.setProjectParams?.(merged)
      previewCallbacksRef.current.onUpdateParam?.(key, value)
    }

    const handlePayloadWriteEvent = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{
          sourceId?: string
          payload?: unknown
          fromHostPointerTrigger?: boolean
          sourceLayerId?: string
        } | undefined>
      ).detail
      if (isDuplicateHostPointerForKit(detail)) return
      if (!detail?.sourceId) return
      previewCallbacksRef.current.onPayloadWrite?.(detail.sourceId, detail.payload)
    }

    const handleClearPayloadEvent = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{
          sourceId?: string
          fromHostPointerTrigger?: boolean
          sourceLayerId?: string
        } | undefined>
      ).detail
      if (isDuplicateHostPointerForKit(detail)) return
      if (!detail?.sourceId) return
      previewCallbacksRef.current.onClearPayload?.(detail.sourceId)
    }

    const handleGuestLogoutEvent = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{
          internalDispatched?: boolean
          fromHostPointerTrigger?: boolean
          sourceLayerId?: string
        } | undefined>
      ).detail
      if (detail?.internalDispatched || isDuplicateHostPointerForKit(detail)) return
      try {
        window.localStorage.removeItem("dt:guest-session")
        window.sessionStorage.removeItem("dt:guest-session")
      } catch {
        // ignore storage errors
      }
      previewCallbacksRef.current.onGuestLogout?.()
    }

    const handleNavigateBoardEvent = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{
          boardId?: string
          boardName?: string
          index?: number
          fromHostPointerTrigger?: boolean
          sourceLayerId?: string
        } | undefined>
      ).detail
      if (isDuplicateHostPointerForKit(detail)) return
      if (typeof detail?.index === "number") {
        const targetId = orderedBoardIdsRef.current[detail.index]
        if (targetId) navigateRef.current(targetId)
      } else if (detail?.boardId) {
        navigateRef.current(detail.boardId)
      } else if (detail?.boardName) {
        navigateRef.current(detail.boardName)
      }
    }

    const handleSwitchStateEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        stateId?: string
        targetId?: string
        slotId?: string
        fromHostPointerTrigger?: boolean
        sourceLayerId?: string
      } | undefined>).detail
      if (isDuplicateHostPointerForKit(detail)) return
      const targetId = typeof detail?.targetId === "string" ? detail.targetId.trim() : ""
      const stateId = typeof detail?.stateId === "string" ? detail.stateId.trim() : "default"
      const slotId = typeof detail?.slotId === "string" ? detail.slotId.trim() : ""
      if (!targetId) {
        previewCallbacksRef.current.onSwitchState?.(stateId)
        return
      }
      const handledBy3d = previewCallbacksRef.current.host?.switchNodeState(slotId, targetId, stateId)
      if (handledBy3d) {
        if (!stateId.toLowerCase().startsWith("toggle:") && !targetId.endsWith("*")) {
          const targetBoardId = boardIdRef.current
          const key = `${slotId}::${targetId}`
          setNodeStateOverridesByBoard((prev) => {
            const prevBoard = prev[targetBoardId] ?? {}
            if (prevBoard[key] === stateId) return prev
            return {
              ...prev,
              [targetBoardId]: {
                ...prevBoard,
                [key]: stateId,
              },
            }
          })
        }
      } else {
        previewCallbacksRef.current.onSwitchState?.(
          stateId,
          targetId === "__board__" ? undefined : targetId,
        )
      }
    }

    const handleFocusObjectViewEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        slotId?: string
        nodeId?: string
        targetId?: string
        durationSec?: number
        fromHostPointerTrigger?: boolean
        sourceLayerId?: string
      } | undefined>).detail
      if (isDuplicateHostPointerForKit(detail)) return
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
      previewCallbacksRef.current.host?.focusMarkerView(slotId, nodeId, durationSec)
    }

    const handleLayerVisibilityEvent = (evt: Event) => {
      const detail = (
        evt as CustomEvent<
          | {
              targetId?: string
              hidden?: boolean
              fromHostPointerTrigger?: boolean
              sourceLayerId?: string
            }
          | undefined
        >
      ).detail
      if (isDuplicateHostPointerForKit(detail)) return
      if (!detail?.targetId || typeof detail.hidden !== "boolean") return
      applyPreviewLayerPatch(detail.targetId, { hidden: detail.hidden })
    }

    const handleTwin3dFxEvent = (evt: Event) => {
      const detail = (
        evt as CustomEvent<
          | {
              action?: string
              slotId?: string
              nodeId?: string
              payload?: string
              event?: { layerId?: string }
              fromHostPointerTrigger?: boolean
              sourceLayerId?: string
            }
          | undefined
        >
      ).detail
      if (isDuplicateHostPointerForKit(detail)) return
      if (!detail?.action || !isTwin3dFxAction(detail.action)) return
      const action: Twin3dFxAction = detail.action
      const target = detail.slotId
        ? `${detail.slotId}::${detail.nodeId || "__all__"}`
        : detail.nodeId || ""
      const rule = {
        target,
        ...(detail.payload !== undefined ? { actionPayload: detail.payload } : {}),
      }
      const sourceLayerId = detail.event?.layerId ?? ""
      const curBoardScene = boardSceneRef.current
      if (curBoardScene) {
        const topRes = applyTwin3dFxActionToBoardScene(curBoardScene, action, rule, sourceLayerId)
        if (topRes.changed) {
          const activeBId = boardIdRef.current
          if (topRes.slotId) {
            markPatchedTwinNodes(activeBId, topRes.slotId, topRes.matchedIds)
            const updatedLayer = (topRes.scene.cuboids ?? []).find(
              (l) => l.id === topRes.slotId,
            ) as EditableLayer | undefined
            if (updatedLayer?.twinScene) {
              applyPreviewLayerPatch(topRes.slotId, { twinScene: updatedLayer.twinScene })
            }
          } else if (topRes.scene.nodes) {
            markPatchedTwinNodes(activeBId, "__scene__", topRes.matchedIds)
            boardSceneRef.current = { ...curBoardScene, nodes: topRes.scene.nodes }
            setBoard3dNodesOverridesByBoard((prev) => ({
              ...prev,
              [activeBId]: topRes.scene.nodes!,
            }))
          }
        }
      }
    }

    const handleSwitchCameraSnapshotSync = (evt: Event) => {
      const detail = (
        evt as CustomEvent<{ cameraId?: string; presetId?: string } | undefined>
      ).detail
      if (!detail?.presetId) return
      for (const sc of previewScenesRef.current) {
        for (const layer of sc.cuboids) {
          if (!layer.twinScene?.cameras?.length) continue
          const synced = syncCamerasFast3dSnapshotForPreset(
            layer.twinScene.cameras,
            detail.cameraId,
            detail.presetId,
          )
          if (synced) {
            applyPreviewLayerPatch(layer.id, {
              twinScene: { ...layer.twinScene, cameras: synced },
            })
          }
        }
      }
    }

    window.addEventListener("dt:dev-event", dispatchCustomInteractionEvent)
    window.addEventListener("dt:interaction-event", dispatchCustomInteractionEvent)
    window.addEventListener("dt:control-popup", handleControlPopupEvent)
    window.addEventListener("dt:run-script", handleRunScriptEvent)
    window.addEventListener("dt:control-carousel", handleControlCarouselEvent)
    window.addEventListener("dt:update-param", handleUpdateParamEvent)
    window.addEventListener("dt:payload-write", handlePayloadWriteEvent)
    window.addEventListener("dt:clear-payload", handleClearPayloadEvent)
    window.addEventListener("dt:guest-logout", handleGuestLogoutEvent)
    window.addEventListener("dt:navigate-board", handleNavigateBoardEvent)
    window.addEventListener("dt:switch-state", handleSwitchStateEvent)
    window.addEventListener("dt:focus-object-view", handleFocusObjectViewEvent)
    window.addEventListener("dt:layer-visibility", handleLayerVisibilityEvent)
    window.addEventListener("dt:twin-3d-fx", handleTwin3dFxEvent)
    window.addEventListener("dt:switch-camera", handleSwitchCameraSnapshotSync)
    const iframeBridge = installShanhaibiIframeBridge({
      getRegistry: () => getPreviewScriptRegistry(),
      onSwitchBoard: ({ boardId, boardName, index }) => {
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(
            new CustomEvent("dt:navigate-board", {
              detail: {
                ...(boardId ? { boardId } : {}),
                ...(boardName ? { boardName } : {}),
                ...(typeof index === "number" ? { index } : {}),
              },
            }),
          )
        }
      },
      onControlCamera: ({ cameraId, presetId, durationSec }) => {
        const activeHost = previewCallbacksRef.current.host
        if (!activeHost) return
        if (presetId) activeHost.flyToCameraPreset(cameraId, presetId, durationSec ?? 0.8)
        else activeHost.setActiveCamera(cameraId)
      },
      onTriggerInteraction: ({ eventName, payload }) => {
        dispatchCustomInteractionEvent(
          new CustomEvent("dt:interaction-event", {
            detail: { eventName, payload },
          }),
        )
      },
      onRefreshData: () => {
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(new CustomEvent("dt:refresh-data"))
        }
      },
    })
    return () => {
      iframeBridge.dispose()
      window.removeEventListener("dt:dev-event", dispatchCustomInteractionEvent)
      window.removeEventListener("dt:interaction-event", dispatchCustomInteractionEvent)
      window.removeEventListener("dt:control-popup", handleControlPopupEvent)
      window.removeEventListener("dt:run-script", handleRunScriptEvent)
      window.removeEventListener("dt:control-carousel", handleControlCarouselEvent)
      window.removeEventListener("dt:update-param", handleUpdateParamEvent)
      window.removeEventListener("dt:payload-write", handlePayloadWriteEvent)
      window.removeEventListener("dt:clear-payload", handleClearPayloadEvent)
      window.removeEventListener("dt:guest-logout", handleGuestLogoutEvent)
      window.removeEventListener("dt:navigate-board", handleNavigateBoardEvent)
      window.removeEventListener("dt:switch-state", handleSwitchStateEvent)
      window.removeEventListener("dt:focus-object-view", handleFocusObjectViewEvent)
      window.removeEventListener("dt:layer-visibility", handleLayerVisibilityEvent)
      window.removeEventListener("dt:twin-3d-fx", handleTwin3dFxEvent)
      window.removeEventListener("dt:switch-camera", handleSwitchCameraSnapshotSync)
    }
  }, [
    applyPreviewLayerPatch,
    buildPreviewEventDeps,
    control3dPopup,
    getPreviewLayerEntry,
    getPreviewScriptRegistry,
    isDuplicateHostPointerForKit,
    markPatchedTwinNodes,
    stepBoard,
  ])

  const remoteScreenState: RemoteScreenStateSync = useMemo(() => {
    const curLayers = (currentBoardUnstripped.scene.cuboids ?? []) as EditableLayer[]
    const twinDoc =
      currentBoardUnstripped.scene.view === "scene"
        ? currentBoardUnstripped.scene
        : curLayers.find((l) => Boolean(l.twinScene))?.twinScene
    return {
      projectName: name || "山海鲸项目",
      activeBoardId: board.id,
      boards: orderedBoards.map((b) => ({ id: b.id, name: b.name })),
      carouselPlaying,
      zoomScale: remoteZoomScale,
      cameras: (twinDoc?.cameras ?? []).map((c) => ({
        id: c.id,
        name: c.name || c.id,
        presets: (c.presets ?? []).map((p) => ({ id: p.id, name: p.name })),
      })),
      hasElevatorPractice:
        hasPracticeBuildingElevatorTemplate(currentBoardUnstripped.scene.nodes) ||
        curLayers.some((l) => hasPracticeBuildingElevatorTemplate(l.twinScene?.nodes)),
      daytimeHour: twinDoc?.sceneSettings?.dayNight?.hour ?? 12,
    }
  }, [board.id, carouselPlaying, currentBoardUnstripped.scene, name, orderedBoards, remoteZoomScale])

  const applyElevatorCommandToPreviewBoard = useCallback(
    (boardLayers: readonly EditableLayer[], rawCommand: string) => {
      const curStandalone = boardSceneRef.current
      const elevRes = apply2dElevatorCommandToBoard({
        boardLayers,
        standaloneTwinScene: curStandalone,
        rawCommand,
      })
      if (!elevRes.matched) return
      const activeBId = boardIdRef.current
      for (let i = 0; i < elevRes.updatedLayers.length; i += 1) {
        const nextL = elevRes.updatedLayers[i]
        const origL = boardLayers[i]
        if (nextL && origL && origL !== nextL) {
          if (nextL.twinScene?.nodes && origL.twinScene?.nodes !== nextL.twinScene.nodes) {
            const targetScene = previewScenesRef.current.find((sc) =>
              sc.cuboids.some((l) => l.id === nextL.id),
            )
            const origById = new Map((origL.twinScene?.nodes ?? []).map((n) => [n.id, n]))
            const changedIds = nextL.twinScene.nodes
              .filter((n) => origById.get(n.id) !== n)
              .map((n) => n.id)
            if (changedIds.length > 0) {
              markPatchedTwinNodes(targetScene?.id ?? activeBId, nextL.id, changedIds)
            }
          }
          applyPreviewLayerPatch(nextL.id, {
            ...(nextL.widgetConfig ? { widgetConfig: nextL.widgetConfig } : {}),
            ...(nextL.control ? { control: nextL.control } : {}),
            ...(nextL.twinScene ? { twinScene: nextL.twinScene } : {}),
          })
        }
      }
      const nextStandalone = elevRes.updatedStandaloneTwin
      if (nextStandalone && curStandalone && nextStandalone !== curStandalone) {
        const materialsChanged =
          Boolean(nextStandalone.materials) &&
          nextStandalone.materials !== curStandalone.materials
        if (nextStandalone.nodes) {
          const origById = new Map((curStandalone.nodes ?? []).map((n) => [n.id, n]))
          const changedIds = nextStandalone.nodes
            .filter((n) => origById.get(n.id) !== n)
            .map((n) => n.id)
          if (changedIds.length > 0) {
            markPatchedTwinNodes(activeBId, "__scene__", changedIds)
          }
          setBoard3dNodesOverridesByBoard((prev) => ({
            ...prev,
            [activeBId]: nextStandalone.nodes!,
          }))
        }
        if (boardSceneRef.current) {
          boardSceneRef.current = {
            ...boardSceneRef.current,
            ...(nextStandalone.nodes ? { nodes: nextStandalone.nodes } : {}),
            ...(materialsChanged ? { materials: nextStandalone.materials } : {}),
          }
        }
        if (materialsChanged) {
          setBoard3dScenePatchByBoard((prev) => ({
            ...prev,
            [activeBId]: { ...prev[activeBId], materials: nextStandalone.materials },
          }))
        }
      }
    },
    [applyPreviewLayerPatch, markPatchedTwinNodes],
  )

  const handleRemoteControlCommand = useCallback(
    (cmd: RemoteControlCommand) => {
      if (cmd.type === "ping") {
        remoteChannelRef.current?.broadcastState(remoteScreenState)
      } else if (cmd.type === "switchBoard") {
        navigateRef.current(cmd.boardId)
      } else if (cmd.type === "stepBoard") {
        stepBoard(cmd.delta)
      } else if (cmd.type === "toggleCarousel") {
        setUserToggledCarousel(true)
        setCarouselPlaying((prev) => cmd.playing ?? !prev)
      } else if (cmd.type === "setZoom") {
        setRemoteZoomScale(Math.max(0.5, Math.min(2.5, cmd.scale)))
      } else if (cmd.type === "virtualCursor") {
        setVirtualCursor({ enabled: cmd.enabled, u: cmd.u, v: cmd.v })
      } else if (cmd.type === "switchCamera") {
        if (cmd.presetId) host?.flyToCameraPreset(cmd.cameraId, cmd.presetId, 0.9)
        else host?.setActiveCamera(cmd.cameraId)
      } else if (cmd.type === "elevatorCommand") {
        const curLayers = previewScenesRef.current.flatMap((sc) => sc.cuboids)
        applyElevatorCommandToPreviewBoard(curLayers, cmd.command)
      } else if (cmd.type === "setParam") {
        localProjectVarsRef.current[cmd.key] = cmd.value
        onUpdateParamRef.current?.(cmd.key, cmd.value)
      }
    },
    [applyElevatorCommandToPreviewBoard, host, remoteScreenState, stepBoard],
  )

  useEffect(() => {
    const channel = createShanhaibiRemoteChannel(board.id || "preview")
    remoteChannelRef.current = channel
    const off = channel.onCommand((cmd) => handleRemoteControlCommand(cmd))
    channel.broadcastState(remoteScreenState)
    const onLaserKey = (ev: KeyboardEvent) => {
      const tag = ev.target instanceof HTMLElement ? ev.target.tagName : ""
      const delta = resolvePresenterLaserKeyDelta({
        key: ev.key,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
        altKey: ev.altKey,
        targetTagName: tag,
      })
      if (delta !== null && orderedBoards.length > 1) {
        ev.preventDefault()
        stepBoard(delta)
      }
    }
    window.addEventListener("keydown", onLaserKey)
    return () => {
      window.removeEventListener("keydown", onLaserKey)
      off()
      channel.dispose()
      remoteChannelRef.current = null
    }
  }, [board.id, handleRemoteControlCommand, orderedBoards.length, remoteScreenState, stepBoard])

  const executePreviewMap3dDrillDown = useCallback(
    async (targetBoardId: string, targetLayerId: string, regionNodeId: string) => {
      const currentScene = boardSceneRef.current
      const layerObj = targetLayerId
        ? previewScenesRef.current
            .flatMap((s) => s.cuboids)
            .find((l) => l.id === targetLayerId)
        : undefined
      const baseTwinScene = targetLayerId ? layerObj?.twinScene : currentScene
      if (!baseTwinScene?.nodes?.length) return
      const clickedNode = baseTwinScene.nodes.find((n) => n.id === regionNodeId)
      if (!clickedNode) return
      const regionGroup = isMap3dSubGroupNode(clickedNode)
        ? clickedNode
        : clickedNode.parentId
          ? baseTwinScene.nodes.find(
              (n) => n.id === clickedNode.parentId && isMap3dSubGroupNode(n),
            )
          : undefined
      const targetRegion = regionGroup ?? clickedNode
      const rootNode = findMap3dRootForNode(targetRegion, baseTwinScene.nodes)
      if (!rootNode || rootNode.id === targetRegion.id) return
      if (rootNode.props?.drillDownEnabled === false) return

      const subName =
        typeof targetRegion.props?.mapSubRegionName === "string" &&
        targetRegion.props.mapSubRegionName.trim()
          ? targetRegion.props.mapSubRegionName.trim()
          : targetRegion.name
      const parentStack = getMap3dDrillStack(rootNode)
      const parentAdcode =
        parentStack[parentStack.length - 1]?.adcode ?? resolveMap3dAdcode(rootNode)
      const targetAdcode = resolveAdminRegionAdcode(subName, parentAdcode) ?? 0
      if (parentAdcode && targetAdcode && targetAdcode === parentAdcode) return

      const geoPack = await loadMap3dDrillDownGeoPack({
        adcode: targetAdcode,
        regionName: subName,
        allNodes: baseTwinScene.nodes,
        regionNode: targetRegion,
        parentAdcode,
      })
      if (!geoPack) return

      const nextEntry: Map3dDrillStackEntry = {
        adcode: targetAdcode,
        name: subName,
        regionKey: geoPack.regionKey || subName,
        ...(geoPack.albedoTextureUrl ? { albedoTextureUrl: geoPack.albedoTextureUrl } : {}),
        ...(geoPack.normalTextureUrl ? { normalTextureUrl: geoPack.normalTextureUrl } : {}),
        ...(geoPack.demTextureUrl ? { demTextureUrl: geoPack.demTextureUrl } : {}),
      }
      const nextStack = [...parentStack, nextEntry]
      const makePreviewId = () =>
        `p3d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
      const editableWrapper = {
        ...baseTwinScene,
        cuboids: (baseTwinScene.cuboids ?? []) as EditableLayer[],
      }
      const res = applyMap3dDrillDownInScene({
        scene: editableWrapper,
        rootId: rootNode.id,
        targetAdcode,
        targetName: subName,
        geoPack,
        nextStack,
        makeId: makePreviewId,
      })
      const drillKey = `${targetBoardId}::${targetLayerId || "__scene__"}`
      setMap3dDrillOverridesByKey((prev) => ({
        ...prev,
        [drillKey]: {
          nodes: res.scene.nodes ?? [],
          materials: res.scene.materials ?? [],
          ...(res.nextCameraPose ? { camera: res.nextCameraPose } : {}),
        },
      }))
      setMarkerPopups({})
      markerPopupsOpenRef.current.clear()
      setSelectedMap3dRegionName(null)
      window.setTimeout(() => {
        host?.focusMarkerView?.(targetLayerId, rootNode.id, 0.7)
      }, 60)
      const broadcast = extractMap3dLinkageBroadcast(res.scene.nodes ?? [], rootNode.id)
      if (broadcast?.broadcastEnabled) {
        onUpdateParamRef.current?.(broadcast.regionParamKey, broadcast.shortName)
        if (broadcast.adcode) {
          onUpdateParamRef.current?.(broadcast.adcodeParamKey, String(broadcast.adcode))
        }
        onUpdateParamRef.current?.(broadcast.levelParamKey, String(broadcast.drillLevel))
        previewCallbacksRef.current.onApplyLinkage?.(
          undefined,
          [{ name: broadcast.categoryField, value: broadcast.shortName }],
          targetLayerId,
        )
        window.dispatchEvent(
          new CustomEvent("dt:map3d-region-selected", {
            detail: {
              layerId: targetLayerId,
              rootId: rootNode.id,
              nodeId: rootNode.id,
              regionName: broadcast.shortName,
              adcode: broadcast.adcode,
              drillLevel: broadcast.drillLevel,
              source: "drillDown",
            },
          }),
        )
      }
    },
    [host],
  )

  const executePreviewMap3dDrillUp = useCallback(
    async (
      targetBoardId: string,
      targetLayerId: string,
      rootNode: TwinSceneNode,
      targetIndex: number,
    ) => {
      const stack = getMap3dDrillStack(rootNode)
      const clampedIdx = Math.max(0, Math.min(stack.length - 1, targetIndex))
      const targetEntry = stack[clampedIdx]
      if (!targetEntry || clampedIdx === stack.length - 1) return

      const drillKey = `${targetBoardId}::${targetLayerId || "__scene__"}`
      const currentScene = boardSceneRef.current
      const layerObj = targetLayerId
        ? previewScenesRef.current
            .flatMap((s) => s.cuboids)
            .find((l) => l.id === targetLayerId)
        : undefined
      const baseTwinScene = targetLayerId ? layerObj?.twinScene : currentScene
      if (!baseTwinScene) return

      const nextStack = stack.slice(0, clampedIdx + 1)
      const parentAdcode = clampedIdx > 0 ? stack[clampedIdx - 1]?.adcode : undefined
      const geoPack = await loadMap3dDrillDownGeoPack({
        adcode: targetEntry.adcode,
        regionName: targetEntry.regionKey || targetEntry.name,
        parentAdcode,
      })
      if (!geoPack) return

      const makePreviewId = () =>
        `p3d-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
      const editableWrapper = {
        ...baseTwinScene,
        cuboids: (baseTwinScene.cuboids ?? []) as EditableLayer[],
      }
      const res = applyMap3dDrillDownInScene({
        scene: editableWrapper,
        rootId: rootNode.id,
        targetAdcode: targetEntry.adcode,
        targetName: targetEntry.name,
        geoPack,
        nextStack,
        makeId: makePreviewId,
      })
      setMap3dDrillOverridesByKey((prev) => ({
        ...prev,
        [drillKey]: {
          nodes: res.scene.nodes ?? [],
          materials: res.scene.materials ?? [],
          ...(res.nextCameraPose ? { camera: res.nextCameraPose } : {}),
        },
      }))
      setMarkerPopups({})
      markerPopupsOpenRef.current.clear()
      setSelectedMap3dRegionName(null)
      window.setTimeout(() => {
        host?.focusMarkerView?.(targetLayerId, rootNode.id, 0.7)
      }, 60)
      const broadcast = extractMap3dLinkageBroadcast(res.scene.nodes ?? [], rootNode.id)
      if (broadcast?.broadcastEnabled) {
        onUpdateParamRef.current?.(broadcast.regionParamKey, broadcast.shortName)
        if (broadcast.adcode) {
          onUpdateParamRef.current?.(broadcast.adcodeParamKey, String(broadcast.adcode))
        }
        onUpdateParamRef.current?.(broadcast.levelParamKey, String(broadcast.drillLevel))
        previewCallbacksRef.current.onApplyLinkage?.(
          undefined,
          [{ name: broadcast.categoryField, value: broadcast.shortName }],
          targetLayerId,
        )
        window.dispatchEvent(
          new CustomEvent("dt:map3d-region-selected", {
            detail: {
              layerId: targetLayerId,
              rootId: rootNode.id,
              nodeId: rootNode.id,
              regionName: broadcast.shortName,
              adcode: broadcast.adcode,
              drillLevel: broadcast.drillLevel,
              source: "drillDown",
            },
          }),
        )
      }
    },
    [host],
  )

  // 单窗口复用：主宿主已就绪，预览只需挂 notice 观察者与 kit 交互监听器（先于 host.update 与 mounted/ready）
  useEffect(() => {
    if (!host) return
    const kitClickDeduper = createKitClickDeduper()
    const applyKitClick = (
      targetSceneId: string | null,
      clickedLayerId: string | null,
      clickOpts: KitClickOptions | string,
    ): boolean => {
      const isOutside = typeof clickOpts === "object" && Boolean(clickOpts.outside)
      const scenes = previewScenesRef.current
      const targetScene = targetSceneId ? scenes.find((s) => s.id === targetSceneId) : undefined
      const clickedLayer =
        targetScene && clickedLayerId
          ? targetScene.cuboids.find((l) => l.id === clickedLayerId)
          : undefined
      setKitOverridesByBoard((prev) => {
        const hasOpenPopup = scenes.some((s) => {
          const prevOv = prev[s.id] ?? {}
          return s.cuboids.some((l) => {
            if (l.kit?.widgetType !== "widget.group.popup" || l.kit.closeOnOutside === false) {
              return false
            }
            const isOpen = prevOv.popupOpenByLayerId?.[l.id] ?? l.kit.popupOpen ?? !l.hidden
            const isHidden = prevOv.hiddenByLayerId?.[l.id] ?? !isOpen
            return !isHidden
          })
        })
        if (!clickedLayer?.kit && !hasOpenPopup) return prev
        const next: Record<string, KitRuntimeOverrides> = { ...prev }
        for (const s of scenes) {
          const prevOv = prev[s.id] ?? {}
          next[s.id] =
            s.id === targetSceneId && clickedLayerId && !isOutside
              ? handleKitLayerClick(s.cuboids, clickedLayerId, prevOv, clickOpts)
              : handleKitLayerClick(s.cuboids, null, prevOv, { outside: true })
        }
        return next
      })
      return Boolean(clickedLayer?.kit && !isOutside)
    }

    const unsubscribeEvents = host.addEventListener((event) => {
      const fxDiag = extractFxDiagnosticEvent(event)
      if (fxDiag) {
        const currentBoardId = boardIdRef.current
        setFxDiagnosticState((prev) => {
          const base = prev.boardId === currentBoardId ? prev.items : []
          const next = base.filter(
            (item) => !(item.code === fxDiag.code && item.nodeId === fxDiag.nodeId),
          )
          return { boardId: currentBoardId, items: [...next.slice(-9), fxDiag] }
        })
        return
      }
      if (event.type === "canvasOutsideClick") {
        setSelectedMap3dRegionName(null)
        setMarkerPopups((prev) => {
          if (!("__map3d_poi_popup__" in prev)) return prev
          const next = { ...prev }
          delete next.__map3d_poi_popup__
          markerPopupsOpenRef.current.set("__map3d_poi_popup__", false)
          return next
        })
        applyKitClick(null, null, { outside: true })
        return
      }
      if (event.type === "chartElementClicked") {
        applyKitClick(null, null, { outside: true })
        dispatchPreviewClickToLua(event, event.layerId)
        // DEF-BOARD-14 & DEF-BOARD-17 & DEF-LINK-01: chart->chart toggleable linkage + selectionPass in preview.
        if (event.layerId && event.category) {
          const clickKey = `${event.seriesIndex}:${event.dataIndex}:${event.category}`
          const prevKey = lastChartClickKeyByLayerRef.current.get(event.layerId)
          const cancelled = prevKey === clickKey
          if (cancelled) lastChartClickKeyByLayerRef.current.delete(event.layerId)
          else lastChartClickKeyByLayerRef.current.set(event.layerId, clickKey)

          const clickedScene = previewScenesRef.current.find((s) =>
            s.cuboids.some((l) => l.id === event.layerId),
          )
          const clickedChartLayer = clickedScene?.cuboids.find((l) => l.id === event.layerId)
          const chartData = (clickedChartLayer?.chart?.data ?? {}) as Record<string, unknown>
          const linkageCfg = chartData.linkage as { broadcastEnabled?: boolean } | undefined
          if (linkageCfg?.broadcastEnabled) {
            if (cancelled) {
              previewCallbacksRef.current.onWithdrawLinkage?.(undefined, event.layerId)
            } else {
              const fieldBindings = (chartData.fieldBindings ?? {}) as Record<string, Array<{ field?: string }>>
              const chartFieldsObj = (chartData.chartFields ?? chartData.tBarFields ?? {}) as Record<string, unknown>
              const chartInputCols = ((chartData.chartInput as Record<string, unknown> | undefined)?.columns ?? {}) as Record<string, unknown>
              const colNames = (chartData.chartColumnNames ?? {}) as Record<string, unknown>
              const rowsArr = Array.isArray(chartData.rows) ? chartData.rows : []
              const firstRow =
                rowsArr[0] && typeof rowsArr[0] === "object"
                  ? (rowsArr[0] as Record<string, unknown>)
                  : undefined
              const categoryField =
                (typeof fieldBindings.name?.[0]?.field === "string" && fieldBindings.name[0].field) ||
                (typeof chartFieldsObj.category === "string" && chartFieldsObj.category) ||
                (typeof chartInputCols.name === "string" && chartInputCols.name) ||
                (firstRow && Object.hasOwn(firstRow, "name") ? "name" : undefined) ||
                (typeof colNames.name === "string" ? colNames.name : "name")
              previewCallbacksRef.current.onApplyLinkage?.(
                undefined,
                [{ name: categoryField, value: event.category }],
                event.layerId,
              )
            }
          }
          // Selection transfer (`DEF-LINK-01` / `DEF-BOARD-17`): paramName write + visual selection propagation
          const selPass = chartData.selectionPass as
            | { enabled?: boolean; selectionOut?: boolean; paramName?: string; field?: string }
            | undefined
          if (selPass && (selPass.selectionOut || selPass.enabled)) {
            let passVal = event.category
            const rowsArr = Array.isArray(chartData.rows) ? chartData.rows : []
            const matchedRow =
              rowsArr[event.dataIndex] && typeof rowsArr[event.dataIndex] === "object"
                ? (rowsArr[event.dataIndex] as Record<string, unknown>)
                : undefined
            if (selPass.field && selPass.field !== "name" && matchedRow && Object.hasOwn(matchedRow, selPass.field)) {
              passVal = String(matchedRow[selPass.field] ?? "")
            }
            if (selPass.paramName && !cancelled) {
              localProjectVarsRef.current[selPass.paramName] = passVal
              const merged: Record<string, string> = {}
              for (const p of previewCallbacksRef.current.projectParams ?? []) {
                if (p.key) merged[p.key] = String(p.value ?? "")
              }
              Object.assign(merged, localProjectVarsRef.current)
              host?.setProjectParams?.(merged)
              previewCallbacksRef.current.onUpdateParam?.(selPass.paramName, passVal)
            }
            if (clickedScene && clickedChartLayer) {
              const selObj: Record<string, unknown> | null = cancelled
                ? null
                : {
                    name: event.category,
                    value: passVal,
                    ...(selPass.field ? { [selPass.field]: passVal } : {}),
                    ...matchedRow,
                  }
              const propagated = propagateSelectionTransfer({
                sourceLayer: clickedChartLayer,
                selection: selObj,
                allLayers: clickedScene.cuboids,
              })
              for (const [recvId, transfer] of propagated.selectionTransferByLayerId) {
                const tabIdx = propagated.tabIndexByLayerId.get(recvId)
                const rowIdx = propagated.activeRowIndexByLayerId.get(recvId)
                const keyVal = propagated.activeKeyByLayerId.get(recvId)
                const mapFocus = propagated.mapFocusQueryByLayerId.get(recvId)
                applyPreviewLayerPatch(recvId, {
                  widgetConfig: {
                    activeSelectionTransfer:
                      mapFocus !== undefined && transfer
                        ? { ...transfer, __mapFocusQuery: mapFocus }
                        : transfer,
                    ...(typeof tabIdx === "number" ? { activeOption: tabIdx } : {}),
                  } as EditableLayer["widgetConfig"],
                })
                if (tabIdx !== undefined || rowIdx !== undefined || keyVal !== undefined) {
                  setKitOverridesByBoard((prev) => {
                    const cur = prev[clickedScene.id] ?? {}
                    const nextTab = { ...cur.tabByLayerId }
                    const nextIdx = { ...cur.activeIndexByLayerId }
                    const nextKey = { ...cur.activeKeyByLayerId }
                    if (typeof tabIdx === "number") nextTab[recvId] = tabIdx
                    else if (tabIdx === null) delete nextTab[recvId]
                    if (typeof rowIdx === "number") nextIdx[recvId] = rowIdx
                    else if (rowIdx === null) delete nextIdx[recvId]
                    if (typeof keyVal === "string") nextKey[recvId] = keyVal
                    else if (keyVal === null) delete nextKey[recvId]
                    return {
                      ...prev,
                      [clickedScene.id]: {
                        ...cur,
                        tabByLayerId: nextTab,
                        activeIndexByLayerId: nextIdx,
                        activeKeyByLayerId: nextKey,
                      },
                    }
                  })
                }
              }
            }
          }
        }
        if (host && event.category) {
          const curScene = boardSceneRef.current
          let matched = curScene?.nodes
            ? findMap3dRegionByCategoryName(curScene.nodes, event.category)
            : null
          let matchedSlot = ""
          if (!matched) {
            for (const s of previewScenesRef.current) {
              for (const l of s.cuboids) {
                if (!l.twinScene?.nodes?.length) continue
                const m = findMap3dRegionByCategoryName(l.twinScene.nodes, event.category)
                if (m) {
                  matched = m
                  matchedSlot = l.id
                  break
                }
              }
              if (matched) break
            }
          }
          if (matched) {
            setSelectedMap3dRegionName(matched.shortName)
            host.select3dNodes(matchedSlot, [matched.regionNode.id])
            if (matched.focusCamera) {
              host.focusMarkerView(matchedSlot, matched.regionNode.id, 0.8)
            }
            const rp = matched.regionNode.props ?? {}
            const mp = matched.root.props ?? {}
            const metricLabel =
              (typeof rp.dataMetricLabel === "string" && rp.dataMetricLabel.trim()) ||
              (typeof mp.controlValueLabel === "string" && mp.controlValueLabel.trim()) ||
              "综合指数"
            const metricVal =
              rp.dataMetricValue !== undefined && rp.dataMetricValue !== null
                ? String(rp.dataMetricValue)
                : typeof event.numericValue === "number" && Number.isFinite(event.numericValue)
                  ? String(Math.round(event.numericValue * 100) / 100)
                  : undefined
            const linkFields: Array<{ label: string; value: string }> = [
              { label: "行政辖区", value: matched.shortName },
            ]
            if (metricVal !== undefined) {
              linkFields.push({ label: metricLabel, value: metricVal })
            }
            if (typeof rp.dataPopupSummary === "string" && rp.dataPopupSummary.trim()) {
              linkFields.push({ label: "指标详情", value: rp.dataPopupSummary.trim() })
            }
            const adcode = resolveAdminRegionAdcode(matched.shortName)
            if (adcode) {
              linkFields.push({ label: "行政代码", value: String(adcode) })
            }
            setMarkerPopups((prev) => ({
              ...prev,
              __map3d_poi_popup__: {
                panelUid: "__map3d_poi_popup__",
                open: true,
                nodeId: matched.regionNode.id,
                title: matched.shortName,
                subtitle: "2D 图表联动定位",
                fields: linkFields,
                isLinkedPanel: false,
                mode: "2dFixed",
                showMode: "click",
                size: [248, 136],
                offset: [0, 0, 0],
              },
            }))
            markerPopupsOpenRef.current.set("__map3d_poi_popup__", true)
          }
        }
        return
      }
      if (event.type === "layerSelected") {
        const nextSel = new Set(event.ids.length > 0 ? event.ids : event.nodeId ? [event.nodeId] : [])
        if (nextSel.size === 0) {
          setSelectedMap3dRegionName(null)
        }
        setMarkerPopups((prev) => {
          let changed = false
          const next = { ...prev }
          for (const [panelUid, card] of Object.entries(prev)) {
            if (card.showMode === "click" && !nextSel.has(card.nodeId)) {
              delete next[panelUid]
              markerPopupsOpenRef.current.set(panelUid, false)
              changed = true
            }
          }
          return changed ? next : prev
        })
      }
      if (
        event.type === "layerSelected" ||
        event.type === "objectClicked" ||
        event.type === "markerClicked" ||
        event.type === "markerSelected" ||
        event.type === "markerDeselected" ||
        event.type === "objectHoverEnter" ||
        event.type === "objectHoverLeave"
      ) {
        if (event.type === "objectClicked" || event.type === "markerClicked") {
          const ownerId =
            ("layerId" in event ? event.layerId : undefined) ||
            ("nodeId" in event ? event.nodeId : undefined)
          dispatchPreviewClickToLua(event, ownerId)
        }
        const scenes = previewScenesRef.current
        const eventLayerId = "layerId" in event ? event.layerId : ""
        const eventNodeId = "nodeId" in event ? event.nodeId : ""
        if (event.type === "objectClicked" && eventNodeId) {
          const clickKey = `${boardIdRef.current}::${eventLayerId}::${eventNodeId}`
          const nowMs = Date.now()
          const prevClick = lastMap3dClickRef.current
          if (prevClick && prevClick.key === clickKey && nowMs - prevClick.atMs <= 450) {
            lastMap3dClickRef.current = null
            void executePreviewMap3dDrillDown(boardIdRef.current, eventLayerId, eventNodeId)
          } else {
            lastMap3dClickRef.current = { key: clickKey, atMs: nowMs }
          }
          const clickNodes = eventLayerId
            ? scenes
                .flatMap((s) => s.cuboids)
                .find((l) => l.id === eventLayerId)?.twinScene?.nodes
            : boardSceneRef.current?.nodes
          const broadcast = clickNodes ? extractMap3dLinkageBroadcast(clickNodes, eventNodeId) : null
          if (broadcast?.shortName) {
            setSelectedMap3dRegionName(broadcast.shortName)
          }
          if (broadcast?.broadcastEnabled) {
            const sig = `${eventLayerId}:${broadcast.shortName}:${broadcast.adcode ?? ""}:${broadcast.drillLevel}`
            if (lastMap3dBroadcastRef.current !== sig) {
              lastMap3dBroadcastRef.current = sig
              onUpdateParamRef.current?.(broadcast.regionParamKey, broadcast.shortName)
              if (broadcast.adcode) {
                onUpdateParamRef.current?.(broadcast.adcodeParamKey, String(broadcast.adcode))
              }
              onUpdateParamRef.current?.(broadcast.levelParamKey, String(broadcast.drillLevel))
              previewCallbacksRef.current.onApplyLinkage?.(
                undefined,
                [{ name: broadcast.categoryField, value: broadcast.shortName }],
                eventLayerId,
              )
              window.dispatchEvent(
                new CustomEvent("dt:map3d-region-selected", {
                  detail: {
                    layerId: eventLayerId,
                    rootId: broadcast.root.id,
                    nodeId: broadcast.regionNode.id,
                    regionName: broadcast.shortName,
                    adcode: broadcast.adcode,
                    drillLevel: broadcast.drillLevel,
                    source: "click",
                  },
                }),
              )
            }
          }
        }
        if (eventNodeId) {
          lastActive3dNodeIdRef.current = eventNodeId
        }
        let candidateTwinDoc:
          | {
              nodes?: readonly TwinSceneNode[]
              dataBindings?: EditableLayer["twinScene"] extends infer T
                ? T extends { dataBindings?: infer B }
                  ? B
                  : never
                : never
            }
          | undefined
        let candidateNodes: readonly TwinSceneNode[] | undefined
        if (eventLayerId) {
          for (const s of scenes) {
            const matchedLayer = s.cuboids.find((l) => l.id === eventLayerId)
            if (matchedLayer?.twinScene?.nodes) {
              candidateTwinDoc = matchedLayer.twinScene
              candidateNodes = matchedLayer.twinScene.nodes
              break
            }
          }
        }
        if (!candidateNodes && boardSceneRef.current?.nodes?.some((n) => n.id === eventNodeId)) {
          candidateTwinDoc = boardSceneRef.current
          candidateNodes = boardSceneRef.current.nodes
        }
        if (!candidateNodes) {
          for (const s of scenes) {
            const matched = s.cuboids.find((l) =>
              l.twinScene?.nodes?.some((n) => n.id === eventNodeId),
            )
            if (matched?.twinScene?.nodes) {
              candidateTwinDoc = matched.twinScene
              candidateNodes = matched.twinScene.nodes
              break
            }
          }
        }
        if (
          candidateTwinDoc &&
          (event.type === "markerClicked" ||
            event.type === "markerSelected" ||
            event.type === "objectClicked" ||
            event.type === "layerSelected")
        ) {
          const passParams = resolveTwinSelectionPassParams(
            candidateTwinDoc as Parameters<typeof resolveTwinSelectionPassParams>[0],
            {
              type: event.type,
              layerId: eventLayerId || undefined,
              nodeId: eventNodeId || undefined,
              markerId:
                "markerId" in event && typeof event.markerId === "string"
                  ? event.markerId
                  : undefined,
              markerKey:
                "markerKey" in event && typeof event.markerKey === "string"
                  ? event.markerKey
                  : undefined,
            },
            boundRowsByNodeRef.current ?? new Map(),
          )
          for (const param of passParams) {
            if (localProjectVarsRef.current[param.key] !== param.value) {
              localProjectVarsRef.current[param.key] = param.value
              onUpdateParamRef.current?.(param.key, param.value)
            }
          }
        }
        if (candidateNodes) {
          if (
            event.type === "markerClicked" &&
            "markerId" in event &&
            typeof event.markerId === "string" &&
            event.markerId.startsWith("poi:")
          ) {
            const poiMeta = resolveMap3dPoiClickPopupMeta(
              candidateNodes,
              eventNodeId ?? "",
              event.markerId,
            )
            if (poiMeta) {
              if (poiMeta.regionShortName) {
                setSelectedMap3dRegionName(poiMeta.regionShortName)
              }
              setMarkerPopups((prev) => ({
                ...prev,
                __map3d_poi_popup__: {
                  panelUid: "__map3d_poi_popup__",
                  open: true,
                  nodeId: poiMeta.regionNodeId ?? poiMeta.poiBatchNodeId,
                  title: poiMeta.title,
                  subtitle: "经纬度点位详情",
                  fields: poiMeta.fields,
                  isLinkedPanel: false,
                  mode: "2dFixed",
                  showMode: "click",
                  size: [248, 136],
                  offset: [0, 0, 0],
                },
              }))
              markerPopupsOpenRef.current.set("__map3d_poi_popup__", true)
              if (poiMeta.regionNodeId && host) {
                host.select3dNodes(eventLayerId, [poiMeta.regionNodeId])
                if (
                  poiMeta.ownerRootId &&
                  candidateNodes.find((n) => n.id === poiMeta.ownerRootId)?.props
                    ?.map3dPoiFocusOnClick === true
                ) {
                  host.focusMarkerView(eventLayerId, poiMeta.regionNodeId, 0.85)
                }
              }
              return
            }
          }
          if (
            event.type === "markerDeselected" &&
            "markerId" in event &&
            typeof event.markerId === "string" &&
            event.markerId.startsWith("poi:")
          ) {
            setMarkerPopups((prev) => {
              if (!("__map3d_poi_popup__" in prev)) return prev
              const next = { ...prev }
              delete next.__map3d_poi_popup__
              markerPopupsOpenRef.current.set("__map3d_poi_popup__", false)
              return next
            })
            return
          }
          const rawCard = resolvePreviewMarkerPopupTransition(
            candidateNodes,
            event as Twin3dDtevEvent,
            markerPopupsOpenRef.current,
            activeMarkerByPanelRef.current,
          )
          if (rawCard) {
            const rawUid = rawCard.panelUid.trim()
            const tailUid = rawUid.split(/[/:,]/).pop()?.trim() || rawUid
            const linkedEntry = rawCard.isLinkedPanel
              ? (getPreviewLayerEntry(rawUid) ?? getPreviewLayerEntry(tailUid))
              : undefined
            // Bound 2D layers linked via a 3D node's `popup.panelUid` (e.g. hidden `车辆信息弹窗`)
            // are projected, dismissed (`×`), and reopened natively in 3D space by Bevy Plan B.
            // Never unhide them onto the static 2D artboard or open a duplicate legacy DOM card.
            if (rawCard.isLinkedPanel && linkedEntry) {
              return
            }
            const card: PreviewMarkerPopupCard =
              linkedEntry?.layer.name && !rawCard.linkedLayerName
                ? {
                    ...rawCard,
                    linkedLayerName: linkedEntry.layer.name,
                    fields: [
                      ...rawCard.fields,
                      { label: "关联面板", value: linkedEntry.layer.name },
                    ],
                  }
                : rawCard
            setMarkerPopups((prev) => {
              if (card.open) {
                return { ...prev, [card.panelUid]: card }
              }
              if (!(card.panelUid in prev)) return prev
              const next = { ...prev }
              delete next[card.panelUid]
              return next
            })
            if (card.isLinkedPanel && linkedEntry) {
              if (linkedEntry.layer.kit?.widgetType === "widget.group.popup") {
                setKitOverridesByBoard((prev) => {
                  const prevOv = prev[linkedEntry.boardId] ?? {}
                  return {
                    ...prev,
                    [linkedEntry.boardId]: {
                      ...prevOv,
                      popupOpenByLayerId: {
                        ...prevOv.popupOpenByLayerId,
                        [linkedEntry.layer.id]: card.open,
                      },
                      hiddenByLayerId: {
                        ...prevOv.hiddenByLayerId,
                        [linkedEntry.layer.id]: !card.open,
                      },
                    },
                  }
                })
              } else {
                applyPreviewLayerPatch(linkedEntry.layer.id, { hidden: !card.open })
              }
            }
          }
        }
        return
      }
      if (event.type === "widgetInteraction") {
        if (event.kind === "layer-mouseenter") {
          luaExtensionBridgeRef.current?.dispatchElementEvent(event.layerId, "mouseenter", event)
          return
        }
        if (event.kind === "layer-mouseleave") {
          luaExtensionBridgeRef.current?.dispatchElementEvent(event.layerId, "mouseleave", event)
          return
        }
        const openBoundPopupLayer = (popId: string) => {
          const popEntry = getPreviewLayerEntry(popId)
          if (!popEntry) return
          const boardCuboids =
            previewScenesRef.current.find((s) => s.id === popEntry.boardId)?.cuboids ?? []
          const revealIds =
            popEntry.layer.hidden && !isBoardGroupPanel(popEntry.layer)
              ? collectPopupRevealDescendantIds(boardCuboids, popId)
              : []
          if (popEntry.layer.kit?.widgetType === "widget.group.popup") {
            const nextHidden: Record<string, boolean> = { [popId]: false }
            for (const dId of revealIds) {
              const dLayer = boardCuboids.find((l) => l.id === dId)
              if (dLayer?.kit) {
                nextHidden[dId] = false
              } else if (dLayer) {
                applyPreviewLayerPatch(dId, { hidden: false })
              }
            }
            setKitOverridesByBoard((prev) => {
              const prevOv = prev[popEntry.boardId] ?? {}
              return {
                ...prev,
                [popEntry.boardId]: {
                  ...prevOv,
                  popupOpenByLayerId: {
                    ...prevOv.popupOpenByLayerId,
                    [popId]: true,
                  },
                  hiddenByLayerId: {
                    ...prevOv.hiddenByLayerId,
                    ...nextHidden,
                  },
                },
              }
            })
          } else {
            applyPreviewLayerPatch(popId, {
              hidden: false,
              ...(popEntry.layer.kit ? { kit: { ...popEntry.layer.kit, popupOpen: true } } : {}),
            })
            for (const dId of revealIds) {
              applyPreviewLayerPatch(dId, { hidden: false })
            }
            const allIds = [popId, ...revealIds]
            setKitOverridesByBoard((prev) => {
              const prevOv = prev[popEntry.boardId]
              if (!prevOv?.hiddenByLayerId) return prev
              let changed = false
              const nextHidden = { ...prevOv.hiddenByLayerId }
              for (const lid of allIds) {
                if (lid in nextHidden && nextHidden[lid] !== false) {
                  nextHidden[lid] = false
                  changed = true
                }
              }
              if (!changed) return prev
              return {
                ...prev,
                [popEntry.boardId]: {
                  ...prevOv,
                  hiddenByLayerId: nextHidden,
                },
              }
            })
          }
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
                openBoundPopupLayer(popId)
              } else {
                applyKitClick(null, null, { outside: true })
              }
            }
            if (parsed.event === "drillChanged" && typeof parsed.adcode === "string") {
              const found = getPreviewLayerEntry(event.layerId)
              if (found?.layer.category === "map") {
                const prevWc = (found.layer.widgetConfig ?? {}) as Record<string, unknown>
                let rootObj: Record<string, unknown> = {}
                if (typeof prevWc.content === "string" && prevWc.content.trim().startsWith("{")) {
                  try {
                    const obj = JSON.parse(prevWc.content) as unknown
                    if (obj && typeof obj === "object" && !Array.isArray(obj)) {
                      rootObj = obj as Record<string, unknown>
                    }
                  } catch {
                    rootObj = {}
                  }
                }
                const prevEnv =
                  rootObj.__whaleMap2d && typeof rootObj.__whaleMap2d === "object"
                    ? (rootObj.__whaleMap2d as Record<string, unknown>)
                    : {}
                const nextName =
                  typeof parsed.name === "string" && parsed.name.trim()
                    ? parsed.name.trim()
                    : undefined
                if (
                  prevEnv.activeAdcode !== parsed.adcode ||
                  (nextName !== undefined && prevEnv.activeAdcodeName !== nextName)
                ) {
                  const nextEnv: Record<string, unknown> = {
                    ...prevEnv,
                    activeAdcode: parsed.adcode,
                  }
                  if (nextName !== undefined) {
                    nextEnv.activeAdcodeName = nextName
                  } else {
                    delete nextEnv.activeAdcodeName
                  }
                  applyPreviewLayerPatch(event.layerId, {
                    widgetConfig: {
                      ...prevWc,
                      content: JSON.stringify({
                        ...rootObj,
                        __whaleMap2d: nextEnv,
                      }),
                    } as EditableLayer["widgetConfig"],
                  })
                }
              }
              const evName = map2dDrillTrackerRef.current.onDrillChanged(
                event.layerId,
                typeof parsed.depth === "number" ? parsed.depth : 0,
              )
              if (evName) {
                luaExtensionBridgeRef.current?.dispatchElementEvent(event.layerId, evName, parsed)
              }
              const mapTarget = getPreviewLayerEntry(event.layerId)?.layer
              const mapTriggers = resolveMap2dInteractionTriggers(parsed, evName)
              if (mapTarget && mapTriggers.length > 0) {
                for (const trig of mapTriggers) {
                  executePreviewWidgetInteractionRules({
                    layer: mapTarget,
                    kind: trig,
                    value: typeof parsed.name === "string" ? parsed.name : event.layerId,
                    handledByKit: false,
                    skipRules: false,
                    deps: buildPreviewEventDepsRef.current(),
                  })
                }
              }
              const drilledName = typeof parsed.name === "string" ? parsed.name.trim() : ""
              if (mapTarget?.widgetConfig?.linkageOut) {
                const mCfg = readWhaleMap2dConfig(mapTarget)
                const depth = typeof parsed.depth === "number" ? parsed.depth : 0
                const binding = resolveMap2dLinkageBindingForDrill(depth, mCfg.dataBindings)
                appendPreviewDevLog(
                  "info",
                  "map2d-drill",
                  `adcode=${String(parsed.adcode ?? "")} depth=${depth} field=${binding?.field ?? "withdraw"} value=${drilledName || "(全国)"}`,
                )
                if (!binding || !drilledName) {
                  previewCallbacksRef.current.onWithdrawLinkage?.(undefined, event.layerId)
                } else {
                  previewCallbacksRef.current.onApplyLinkage?.(
                    undefined,
                    [
                      {
                        name: binding.field,
                        value: drilledName,
                        ...(binding.publicSourceId ? { publicSourceId: binding.publicSourceId } : {}),
                        ...(binding.publicTableId ? { publicTableId: binding.publicTableId } : {}),
                      } as LinkageConditionItem,
                    ],
                    event.layerId,
                  )
                }
              }
            } else if (parsed.event === "backClicked") {
              map2dDrillTrackerRef.current.armBackDrillUp(event.layerId)
            } else if (parsed.event === "regionSelected") {
              luaExtensionBridgeRef.current?.dispatchElementEvent(
                event.layerId,
                "map-region-click",
                parsed,
              )
              const mapTarget = getPreviewLayerEntry(event.layerId)?.layer
              const regionName = typeof parsed.name === "string" ? parsed.name.trim() : ""
              if (mapTarget) {
                for (const trig of resolveMap2dInteractionTriggers(parsed)) {
                  executePreviewWidgetInteractionRules({
                    layer: mapTarget,
                    kind: trig,
                    value: regionName || event.layerId,
                    handledByKit: false,
                    skipRules: false,
                    deps: buildPreviewEventDepsRef.current(),
                  })
                }
              }
              if (mapTarget?.widgetConfig?.linkageOut) {
                if (!regionName) {
                  previewCallbacksRef.current.onWithdrawLinkage?.(undefined, event.layerId)
                } else {
                  const mCfg = readWhaleMap2dConfig(mapTarget)
                  const binding = resolveMap2dLinkageBindingForRegion(
                    mCfg.activeAdcode,
                    mCfg.dataBindings,
                  )
                  previewCallbacksRef.current.onApplyLinkage?.(
                    undefined,
                    [
                      {
                        name: binding.field,
                        value: regionName,
                        ...(binding.publicSourceId ? { publicSourceId: binding.publicSourceId } : {}),
                        ...(binding.publicTableId ? { publicTableId: binding.publicTableId } : {}),
                      } as LinkageConditionItem,
                    ],
                    event.layerId,
                  )
                }
              }
            } else if (parsed.event === "markerClicked" || parsed.event === "elementClicked") {
              const luaEv = parsed.event === "markerClicked" ? "map-marker-click" : "map-element-click"
              luaExtensionBridgeRef.current?.dispatchElementEvent(event.layerId, luaEv, parsed)
              const mapTarget = getPreviewLayerEntry(event.layerId)?.layer
              if (mapTarget) {
                for (const trig of resolveMap2dInteractionTriggers(parsed)) {
                  executePreviewWidgetInteractionRules({
                    layer: mapTarget,
                    kind: trig,
                    value: typeof parsed.name === "string" ? parsed.name : event.layerId,
                    handledByKit: false,
                    skipRules: false,
                    deps: buildPreviewEventDepsRef.current(),
                  })
                }
              }
            }
            if (isClickEvent) {
              dispatchPreviewClickToLua({ ...parsed, layerId: event.layerId }, event.layerId)
            }
          } catch {
            // ignore malformed map2d event payload
          }
          return
        }
        if (event.kind === "layer-click") {
          dispatchPreviewClickToLua(event, event.layerId, true)
          luaExtensionBridgeRef.current?.dispatchElementEvent(event.layerId, "click", event)
        }
        const scenes = previewScenesRef.current
        for (const s of scenes) {
          const layer = s.cuboids.find((l) => l.id === event.layerId)
          if (!layer) continue
          if (isPractice2dElevatorControlLayer(layer)) {
            applyElevatorCommandToPreviewBoard(
              scenes.flatMap((sc) => sc.cuboids),
              event.value,
            )
          }
          if (event.kind === "search" || (event.kind === "input" && isSearchControlLayer(layer))) {
            const searchRes = resolveSearchToMapLinkage({
              searchLayer: layer,
              rawQuery: event.value,
              boardLayers: s.cuboids,
              standalone3dNodes: boardSceneRef.current?.nodes,
            })
            if (searchRes.paramUpdate) {
              const { key, value } = searchRes.paramUpdate
              localProjectVarsRef.current[key] = value
              onUpdateParamRef.current?.(key, value)
            }
            for (const upd of searchRes.updatedMapConfigs) {
              applyPreviewLayerPatch(upd.layerId, {
                widgetConfig: upd.widgetConfig,
              })
            }
            for (const popId of searchRes.popupLayerIdsToOpen) {
              openBoundPopupLayer(popId)
            }
            if (searchRes.matched3dTargets.length > 0) {
              const first3d = searchRes.matched3dTargets[0]!
              host.select3dNodes(first3d.slotLayerId, [first3d.nodeId])
              host.focusMarkerView(first3d.slotLayerId, first3d.nodeId, 0.8)
            }
          }
          if (event.kind === "switch") {
            applyPreviewLayerPatch(layer.id, {
              widgetConfig: { checked: event.value === "true" } as EditableLayer["widgetConfig"],
            })
          } else if (event.kind === "tabs" || event.kind === "select") {
            const opts = layer.widgetConfig?.options ?? []
            const optIdx = opts.indexOf(event.value)
            if (optIdx >= 0) {
              applyPreviewLayerPatch(layer.id, {
                widgetConfig: { activeOption: optIdx, value: event.value } as EditableLayer["widgetConfig"],
              })
            }
          }
          const dedupe =
            event.kind === "kit" || event.kind === "button"
              ? kitClickDeduper.consume(event.layerId, event.kind, event.value)
              : event.kind === "layer-click"
                ? kitClickDeduper.consume(event.layerId, "layer-click")
                : null
          const clickOpts = dedupe?.skipKit
            ? null
            : resolveKitWidgetClickOptions(layer, event.kind, event.value)
          const handledByKit = dedupe?.skipKit
            ? Boolean(layer.kit)
            : clickOpts !== null
              ? applyKitClick(s.id, event.layerId, clickOpts)
              : event.kind !== "layer-dblclick"
                ? applyKitClick(null, null, { outside: true })
                : false
          // Propagate selection transfer for Dropdown / Menu / Table / Tabs clicks
          if (event.kind === "kit" || event.kind === "select" || event.kind === "tabs") {
            const rawLabel =
              event.kind === "kit" && event.value.startsWith("item:")
                ? (layer.control?.items[Math.floor(Number(event.value.slice(5)))]?.label ?? event.value)
                : event.value
            if (rawLabel) {
              const allActiveLayers = scenes.flatMap((sc) => sc.cuboids)
              const selObj: Record<string, unknown> = { value: rawLabel, name: rawLabel }
              const firstSelField = layer.widgetConfig?.selectionFields?.[0]
              if (firstSelField) selObj[firstSelField] = rawLabel
              const propagated = propagateSelectionTransfer({
                sourceLayer: layer,
                selection: selObj,
                allLayers: allActiveLayers,
              })
              for (const [recvId, transfer] of propagated.selectionTransferByLayerId) {
                const tabIdx = propagated.tabIndexByLayerId.get(recvId)
                const rowIdx = propagated.activeRowIndexByLayerId.get(recvId)
                const keyVal = propagated.activeKeyByLayerId.get(recvId)
                const mapFocus = propagated.mapFocusQueryByLayerId.get(recvId)
                const recvSceneId =
                  scenes.find((sc) => sc.cuboids.some((l) => l.id === recvId))?.id ?? s.id
                applyPreviewLayerPatch(recvId, {
                  widgetConfig: {
                    activeSelectionTransfer:
                      mapFocus !== undefined && transfer
                        ? { ...transfer, __mapFocusQuery: mapFocus }
                        : transfer,
                    ...(typeof tabIdx === "number" ? { activeOption: tabIdx } : {}),
                  } as EditableLayer["widgetConfig"],
                })
                if (tabIdx !== undefined || rowIdx !== undefined || keyVal !== undefined) {
                  setKitOverridesByBoard((prev) => {
                    const cur = prev[recvSceneId] ?? {}
                    const nextTab = { ...cur.tabByLayerId }
                    if (typeof tabIdx === "number") nextTab[recvId] = tabIdx
                    else if (tabIdx === null) delete nextTab[recvId]
                    return {
                      ...prev,
                      [recvSceneId]: {
                        ...cur,
                        ...(tabIdx !== undefined ? { tabByLayerId: nextTab } : {}),
                        ...(rowIdx !== undefined && rowIdx !== null
                          ? { activeIndexByLayerId: { ...cur.activeIndexByLayerId, [recvId]: rowIdx } }
                          : {}),
                        ...(keyVal !== undefined && keyVal !== null
                          ? { activeKeyByLayerId: { ...cur.activeKeyByLayerId, [recvId]: keyVal } }
                          : {}),
                      },
                    }
                  })
                }
              }
            }
          }
          // Execute layer.interactions rules for widget controls & actions not handled by LayerInteractionRuntime
          const ranRules = executePreviewWidgetInteractionRules({
            layer,
            kind: event.kind,
            value: event.value,
            handledByKit,
            skipRules: Boolean(dedupe?.skipRules),
            deps: buildPreviewEventDepsRef.current(),
          })
          if (event.kind === "layer-click" && dedupe?.skipRules) {
            // The trailing `layer-click` from the same click has finished its host-pointer suppression;
            // clear the guard immediately so a rapid second click (< 350ms) is never swallowed.
            lastKitRulesRunRef.current.delete(event.layerId)
          }
          if (
            !dedupe?.skipRules &&
            (ranRules > 0 || (handledByKit && !dedupe?.skipKit)) &&
            (event.kind === "kit" || event.kind === "button")
          ) {
            lastKitRulesRunRef.current.set(layer.id, Date.now())
          }
          break
        }
      }
    })

    host.setWidgetNotice((kind, value) => {
      if (
        pointerInteractionTrigger(kind) ||
        kind === "map2d" ||
        (kind === "kit" && value === "click")
      ) {
        return
      }
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
      setInteractionNotice(`${kind}: ${value}`)
      noticeTimerRef.current = window.setTimeout(() => setInteractionNotice(null), 2200)
    })
    const lastKitRulesRun = lastKitRulesRunRef.current
    return () => {
      unsubscribeEvents()
      kitClickDeduper.clear()
      lastKitRulesRun.clear()
      host.setWidgetNotice(undefined)
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    }
  }, [
    appendPreviewDevLog,
    applyElevatorCommandToPreviewBoard,
    applyPreviewLayerPatch,
    dispatchPreviewClickToLua,
    executePreviewMap3dDrillDown,
    getPreviewLayerEntry,
    host,
  ])

  // 无人值守自动轮播巡检（Auto Region Tour）：低频定时器 + 零重建高亮，用户交互自动暂停并闲置恢复
  useEffect(() => {
    if (!host) return
    const plans = [
      ...collectMap3dTourPlans(currentBoardUnstripped.scene.nodes ?? [], ""),
      ...(currentBoardUnstripped.scene.cuboids ?? []).flatMap((c) => {
        const editable = c as EditableLayer
        return editable.twinScene?.nodes?.length
          ? collectMap3dTourPlans(editable.twinScene.nodes, editable.id)
          : []
      }),
    ]
    const activePlan = plans[0]
    if (!activePlan || activePlan.targets.length === 0) return

    let cursor = -1
    let lastUserInputAt = 0
    const markUserInput = () => {
      lastUserInputAt = Date.now()
    }
    window.addEventListener("pointerdown", markUserInput, { passive: true })
    window.addEventListener("wheel", markUserInput, { passive: true })

    const stepTour = () => {
      if (lastUserInputAt > 0 && Date.now() - lastUserInputAt < activePlan.idleResumeMs) return
      cursor = (cursor + 1) % activePlan.targets.length
      const target = activePlan.targets[cursor]
      if (!target) return
      host.select3dNodes(target.slotLayerId, [target.regionNodeId])
      if (activePlan.focusCamera) {
        host.focusMarkerView(target.slotLayerId, target.regionNodeId, 0.9)
      }
      const tourFields: { label: string; value: string }[] = []
      if (target.metricValue !== undefined) {
        tourFields.push({
          label: target.metricLabel ?? "指标",
          value: String(target.metricValue),
        })
      }
      if (target.summary) {
        tourFields.push({ label: "详情", value: target.summary })
      }
      setMarkerPopups((prev) => ({
        ...prev,
        __map3d_tour_popup__: {
          panelUid: "__map3d_tour_popup__",
          open: true,
          nodeId: target.regionNodeId,
          title: target.shortName,
          subtitle: "自动轮播巡检",
          fields: tourFields,
          isLinkedPanel: false,
          mode: "2dFixed",
          showMode: "click",
          size: [240, 110],
          offset: [0, 0, 0],
        },
      }))
      markerPopupsOpenRef.current.set("__map3d_tour_popup__", true)
    }

    const timer = window.setInterval(stepTour, activePlan.intervalMs)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("pointerdown", markUserInput)
      window.removeEventListener("wheel", markUserInput)
    }
  }, [currentBoardUnstripped, host])

  // 必须先提交 RenderMode::Preview 与当前看板文档，再触发 initialTest / mounted / ready，避免 board_switched 重置运行时状态
  useEffect(() => {
    if (!host) {
      syncedHostBoardRef.current = null
      lastSyncedDocRef.current = null
      return
    }
    const prev = prevBoardRef.current
    prevBoardRef.current = null
    const wasSameBoard = isHostSyncedForPreviewBoard(syncedHostBoardRef.current, host, board.id)
    if (lastSyncedDocRef.current?.host === host && host.tryPatch3dDocument(documentInput)) {
      lastSyncedDocRef.current = { host, snapshot: new Uint8Array(0) }
    } else {
      const wire = serializeCanvasDocument(documentInput)
      if (shouldSyncPreviewDocument(lastSyncedDocRef.current, host, wire.snapshot)) {
        host.update(documentInput, wire)
        lastSyncedDocRef.current = { host, snapshot: wire.snapshot }
        if (wasSameBoard) {
          luaWorkerHostRef.current?.reapplyPatchedNodes()
        }
      }
    }
    syncedHostBoardRef.current = { host, boardId: board.id }
    if (
      prev &&
      baseSettings.carouselAnimation &&
      baseSettings.carouselAnimation !== "none"
    ) {
      host.triggerTransition(
        prev,
        baseSettings.carouselAnimation,
        baseSettings.carouselDurationSec ?? 1
      )
    }
  }, [baseSettings.carouselAnimation, baseSettings.carouselDurationSec, board.id, documentInput, host])

  // DEF-BOARD-43: push latest live projectParams into TwinCanvasHost on every change.
  useEffect(() => {
    if (!host?.setProjectParams) return
    const dict: Record<string, string> = {}
    for (const p of projectParams ?? []) {
      if (p.key) dict[p.key] = String(p.value ?? "")
    }
    Object.assign(dict, localProjectVarsRef.current)
    host.setProjectParams(dict)
  }, [host, projectParams])

  // DEF-BOARD-31 & DEF-BOARD-32: run `board-enter` / `board-leave` / `componentEnter` / `componentLeave` /
  // edge-triggered `data-condition` rules in preview, honoring `delayMs` and cancelling timers on board switch.
  const previewCondStatesRef = useRef<Map<string, boolean>>(new Map())
  const previewEnteredBoardRef = useRef<{ id: string; boardRules: InteractionRule[]; layers: EditableLayer[] } | null>(null)
  const prevVisibleLayerIdsRef = useRef<Map<string, boolean>>(new Map())

  useEffect(() => {
    return () => {
      boardInteractionAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (!hostReady) return
    const boardRules = (Array.isArray(board.scene.interactions) ? board.scene.interactions : []).map(
      (r) => (r && typeof r === "object" ? twinInteractionRuleToLayerRule(r) : r),
    ) as InteractionRule[]
    const allPreviewLayers = previewScenes.flatMap((s) => s.cuboids)
    const cc = conditionContext
    const readMergedParams = (): Record<string, string> => {
      const dict: Record<string, string> = {}
      for (const p of previewCallbacksRef.current.projectParams ?? []) {
        if (p.key) dict[p.key] = String(p.value ?? "")
      }
      Object.assign(dict, localProjectVarsRef.current)
      return dict
    }
    const execRule = (rule: InteractionRule, layerId: string) => {
      executeChartInteractionAction(
        rule,
        { layerId, seriesIndex: 0, dataIndex: 0, category: layerId },
        {
          getLayer: (id) => previewScenesRef.current.flatMap((s) => s.cuboids).find((l) => l.id === id),
          updateLayer: (id, patch) => applyPreviewLayerPatch(id, patch),
          switchState: (sid, tid) => previewCallbacksRef.current.onSwitchState?.(sid, tid),
          updateParam: (k, v) => {
            localProjectVarsRef.current[k] = v
            previewCallbacksRef.current.host?.setProjectParams?.(readMergedParams())
            onUpdateParamRef.current?.(k, v)
          },
          getProjectParams: readMergedParams,
          navigateBoard: (bid) => {
            navigateRef.current(bid)
          },
          refreshData: (sid) => {
            window.dispatchEvent(new CustomEvent("dt:refresh-data", { detail: { sourceId: sid } }))
          },
          controlPopup: (tid, payload) => {
            window.dispatchEvent(new CustomEvent("dt:control-popup", { detail: { targetId: tid, payload } }))
          },
          controlCarousel: (tid, payload) => {
            window.dispatchEvent(new CustomEvent("dt:control-carousel", { detail: { targetId: tid, payload } }))
          },
          payloadWrite: (sid, payload) => previewCallbacksRef.current.onPayloadWrite?.(sid, payload),
          clearPayload: (sid) => previewCallbacksRef.current.onClearPayload?.(sid),
          triggerDevEvent: (evName, payload, tid, implicitSelf) => {
            window.dispatchEvent(
              new CustomEvent("dt:dev-event", {
                detail: {
                  layerId: tid,
                  eventName: evName,
                  payload,
                  ...(implicitSelf ? { implicitSelf: true } : {}),
                },
              }),
            )
          },
          runScript: (tid, payload) => {
            window.dispatchEvent(new CustomEvent("dt:run-script", { detail: { targetId: tid, payload } }))
          },
          widgetCustom: (tid, payload) => {
            window.dispatchEvent(new CustomEvent("dt:control-custom", { detail: { targetId: tid, payload } }))
          },
          onLog: (msg) => appendPreviewDevLog("info", "__interaction__", msg),
        },
      )
    }
    if (previewEnteredBoardRef.current?.id !== board.id) {
      // DEF-BOARD-32: cancel prior board's pending delayed timers & fire board-leave rules before entering new board.
      boardInteractionAbortRef.current?.abort()
      const prevBoard = previewEnteredBoardRef.current
      if (prevBoard) {
        const leaveRules = collectBoardLeaveRules(prevBoard.boardRules)
        if (leaveRules.length > 0) {
          void executeInteractionRulesWithOrder(leaveRules, (r) => execRule(r, "__board__"))
        }
      }
      const nextAbort = new AbortController()
      boardInteractionAbortRef.current = nextAbort
      previewEnteredBoardRef.current = { id: board.id, boardRules, layers: allPreviewLayers }
      prevVisibleLayerIdsRef.current = new Map(allPreviewLayers.map((l) => [l.id, !l.hidden]))

      const enterRules = collectBoardEnterRules(boardRules)
      if (enterRules.length > 0) {
        void executeInteractionRulesWithOrder(enterRules, (r) => execRule(r, "__board__"), {
          signal: nextAbort.signal,
        })
      }
      for (const l of allPreviewLayers) {
        const compEnter = collectComponentEnterRules(l)
        if (compEnter.length > 0) {
          void executeInteractionRulesWithOrder(compEnter, (r) => execRule(r, l.id), {
            signal: nextAbort.signal,
          })
        }
      }
    } else {
      previewEnteredBoardRef.current = { id: board.id, boardRules, layers: allPreviewLayers }
      // DEF-BOARD-32: detect visible -> hidden transitions and trigger `componentLeave` (and hidden -> visible `componentEnter`).
      const prevVis = prevVisibleLayerIdsRef.current
      const signal = boardInteractionAbortRef.current?.signal
      for (const l of allPreviewLayers) {
        const wasVisible = prevVis.get(l.id)
        const isVisible = !l.hidden
        if (wasVisible === true && !isVisible) {
          const leave = collectComponentLeaveRules(l)
          if (leave.length > 0) {
            void executeInteractionRulesWithOrder(leave, (r) => execRule(r, l.id), { signal })
          }
        } else if (wasVisible === false && isVisible) {
          const enter = collectComponentEnterRules(l)
          if (enter.length > 0) {
            void executeInteractionRulesWithOrder(enter, (r) => execRule(r, l.id), { signal })
          }
        }
        prevVis.set(l.id, isVisible)
      }
    }
    if (cc) {
      const signal = boardInteractionAbortRef.current?.signal
      evaluateBoardDataConditionRules({
        boardId: board.id,
        projectInteractions: boardRules,
        layers: allPreviewLayers,
        conditionContext: cc,
        defaultRows: [],
        stateMap: previewCondStatesRef.current,
        getLayerRows: (layer) => {
          const chartRows = (layer.chart?.data as Record<string, unknown> | undefined)?.rows
          if (Array.isArray(chartRows) && chartRows.length > 0) {
            return chartRows as Record<string, unknown>[]
          }
          const wcRows = layer.widgetConfig?.textRows
          const wcCols = layer.widgetConfig?.textColumns
          if (Array.isArray(wcRows) && Array.isArray(wcCols) && wcCols.length > 0) {
            return wcRows.map((cells) => {
              const obj: Record<string, unknown> = {}
              wcCols.forEach((col, i) => {
                obj[col] = cells[i] ?? ""
              })
              return obj
            })
          }
          const pd = layer.kit?.source?.privateData as Record<string, unknown> | undefined
          const pdRows = Array.isArray(pd?.rows) ? pd.rows : Array.isArray(pd?.data) ? pd.data : undefined
          if (pdRows && pdRows.length > 0) {
            return pdRows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
          }
          return []
        },
        runRule: (rule, lid) => {
          void executeInteractionRulesWithOrder([rule], (r) => execRule(r, lid), { signal })
        },
      })
    }
  }, [appendPreviewDevLog, applyPreviewLayerPatch, board.id, board.scene.interactions, conditionContext, hostReady, previewScenes])

  // Lua 5.4 Web Worker 生命周期：持久化复用 Worker（与发布页 publishedBoard 对齐），
  // 切板或脚本卸载时先在存活 Worker 内派发 `destroy` 再同步 `syncAll({})` + `loadScripts(...)`，
  // 避免同步 `worker.terminate()` 吞掉 `destroy()` 生命周期；仅在预览卸载或宿主切换时终止 Worker。
  useEffect(() => {
    return () => {
      jsExtHostRef.current?.dispose()
      jsExtHostRef.current = null
      previewCallbacksRef.current.host?.clearLayerEcharts()
      luaExtensionBridgeRef.current?.notifyLifecyclePhase("destroy")
      luaExtensionBridgeRef.current?.dispose()
      luaExtensionBridgeRef.current = null
      luaWorkerHostRef.current?.dispose()
      luaWorkerHostRef.current = null
      loadedPreviewLuaKeyRef.current = null
    }
  }, [host, isLuaHostReady])

  useEffect(() => {
    if (
      !host ||
      !isLuaHostReady ||
      !isHostSyncedForPreviewBoard(syncedHostBoardRef.current, host, board.id) ||
      typeof Worker === "undefined"
    ) {
      return
    }
    const nextLoadKey = `${board.id}\0${luaScriptsSerialized}`
    if (loadedPreviewLuaKeyRef.current === nextLoadKey) {
      return
    }
    const hadLoaded = loadedPreviewLuaKeyRef.current !== null
    if (hadLoaded) {
      jsExtHostRef.current?.dispose()
      jsExtHostRef.current = null
      previewCallbacksRef.current.host?.clearLayerEcharts()
      luaExtensionBridgeRef.current?.notifyLifecyclePhase("destroy")
    }
    if (!luaScriptsSerialized) {
      if (luaWorkerHostRef.current && luaExtensionBridgeRef.current) {
        luaExtensionBridgeRef.current.syncAll({})
        luaWorkerHostRef.current.loadScripts([])
      }
      loadedPreviewLuaKeyRef.current = nextLoadKey
      return
    }
    const { sources: scripts, scriptMeta } = JSON.parse(luaScriptsSerialized) as {
      sources: ReturnType<typeof collectLua54ExtensionScriptsFromScenes>["sources"]
      scriptMeta: Record<string, LuaExtensionScriptMeta>
    }
    let workerHost = luaWorkerHostRef.current
    let extensionBridge = luaExtensionBridgeRef.current
    let created = false
    if (!workerHost || !extensionBridge) {
      workerHost = new LuaScriptWorkerHost({
        fixedHz: 5,
        getNodeSnapshots: () =>
          collectLuaNodeSnapshotsFromScenes([
            boardSceneRef.current,
            foreboardSceneRef.current,
            backboardSceneRef.current,
          ]),
        getCanvasHost: () => previewCallbacksRef.current.host,
        onExtensionRpc: (rpc) => {
          luaExtensionBridgeRef.current?.handleRpc(rpc)
        },
        onAlarm: (alarm) => {
          setInteractionNotice(`[Lua 5.4 告警:${alarm.code}] ${alarm.message}`)
          window.dispatchEvent(new CustomEvent("dt:lua-alarm", { detail: alarm }))
        },
        onEmitEvent: (ev) => {
          window.dispatchEvent(
            new CustomEvent("dt:dev-event", {
              detail: {
                eventName: ev.eventName,
                payload: ev.payloadJson,
                layerId: ev.targetNodeId ?? "__scene__",
              },
            }),
          )
        },
        onLog: (log) => {
          if (log.level === "error") {
            console.error(`[preview-lua54:${log.scriptId}] ${log.message}`)
          } else if (log.level === "warn") {
            console.warn(`[preview-lua54:${log.scriptId}] ${log.message}`)
          } else {
            console.info(`[preview-lua54:${log.scriptId}] ${log.message}`)
          }
          appendPreviewDevLog(log.level, log.scriptId, log.message)
          if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("dt:lua-log", { detail: log }))
          }
        },
        onError: (err) => {
          console.warn(`[preview-lua54:${err.scriptId}] (${err.errorKind}) ${err.message}`)
          appendPreviewDevLog("error", err.scriptId, `(${err.errorKind}) ${err.message}`)
          setInteractionNotice(`[Lua 5.4 脚本异常] ${err.message}`)
          setExtensionError(`[Lua 5.4 脚本异常] ${err.message}`)
        },
      })
      extensionBridge = new LuaExtensionBridge(wrapLuaWorkerHostDispatch(workerHost), {
        getProjectSnapshot: () => ({
          id: boardIdRef.current,
          name: projectNameRef.current || "山海鲸可视化项目",
          title: projectNameRef.current || "山海鲸可视化项目",
          currentBoardId: boardIdRef.current,
          currentBoardName: boardNameRef.current,
          variables: { ...localProjectVarsRef.current },
        }),
        getSceneNodesSnapshot: () => {
          const allCuboids = previewScenesRef.current.flatMap((s) => s.cuboids)
          const combinedNodes3d = [
            ...(boardSceneRef.current?.nodes ?? []),
            ...(foreboardSceneRef.current?.nodes ?? []),
            ...(backboardSceneRef.current?.nodes ?? []),
          ]
          return buildLuaSceneNodesSnapshot(
            allCuboids.length > 0
              ? allCuboids
              : ((boardSceneRef.current?.cuboids ?? []) as EditableLayer[]),
            {
              boundRowsByNode: boundRowsByNodeRef.current,
              nodes3d: combinedNodes3d,
            },
          )
        },
        readLayerOption: (targetId, path) =>
          getPreviewScriptRegistry().resolveElementByTarget(targetId).getOption(path),
        writeLayerOption: (targetId, path, value) => {
          const el = getPreviewScriptRegistry().resolveElementByTarget(targetId)
          const prevVal = el.getOption(path)
          el.setOption(path, value)
          luaExtensionBridgeRef.current?.notifyOptionChanged(targetId, path, value, prevVal)
        },
      setVariable: (varName, val) => {
        const nextStr = String(val ?? "")
        localProjectVarsRef.current[varName] = nextStr
        onUpdateParamRef.current?.(varName, nextStr)
      },
      applyLinkage: (targetId, conditions) => {
        previewCallbacksRef.current.onApplyLinkage?.(
          targetId,
          conditions,
          targetId === "__project__" ? "__script__" : targetId,
        )
      },
      withdrawLinkage: (targetId, names) => {
        previewCallbacksRef.current.onWithdrawLinkage?.(
          targetId,
          targetId === "__project__" ? "__script__" : targetId,
          names,
        )
      },
      applySelection: (targetId, selection) => {
        const selectionRecord =
          selection && typeof selection === "object"
            ? (selection as Record<string, unknown>)
            : { value: selection }
        applyPreviewLayerPatch(targetId, {
          widgetConfig: {
            activeSelectionTransfer: selectionRecord,
          } as EditableLayer["widgetConfig"],
        })
        const targetScene = previewScenesRef.current.find((s) =>
          s.cuboids.some((l) => l.id === targetId),
        )
        const srcLayer = targetScene?.cuboids.find((l) => l.id === targetId)
        if (targetScene && srcLayer) {
          const allActiveLayers = previewScenesRef.current.flatMap((s) => s.cuboids)
          const propagated = propagateSelectionTransfer({
            sourceLayer: srcLayer,
            selection: selectionRecord,
            allLayers: allActiveLayers,
            forceAllowOutgoing: true,
          })
          for (const [recvId, transfer] of propagated.selectionTransferByLayerId) {
            const tabIdx = propagated.tabIndexByLayerId.get(recvId)
            const rowIdx = propagated.activeRowIndexByLayerId.get(recvId)
            const keyVal = propagated.activeKeyByLayerId.get(recvId)
            const mapFocus = propagated.mapFocusQueryByLayerId.get(recvId)
            const recvSceneId =
              previewScenesRef.current.find((s) => s.cuboids.some((l) => l.id === recvId))?.id ??
              targetScene.id
            applyPreviewLayerPatch(recvId, {
              widgetConfig: {
                activeSelectionTransfer:
                  mapFocus !== undefined && transfer
                    ? { ...transfer, __mapFocusQuery: mapFocus }
                    : transfer,
                ...(typeof tabIdx === "number" ? { activeOption: tabIdx } : {}),
              } as EditableLayer["widgetConfig"],
            })
            if (tabIdx !== undefined || rowIdx !== undefined || keyVal !== undefined) {
              setKitOverridesByBoard((prev) => {
                const cur = prev[recvSceneId] ?? {}
                const nextTab = { ...cur.tabByLayerId }
                if (typeof tabIdx === "number") nextTab[recvId] = tabIdx
                else if (tabIdx === null) delete nextTab[recvId]
                return {
                  ...prev,
                  [recvSceneId]: {
                    ...cur,
                    ...(tabIdx !== undefined ? { tabByLayerId: nextTab } : {}),
                    ...(rowIdx !== undefined && rowIdx !== null
                      ? { activeIndexByLayerId: { ...cur.activeIndexByLayerId, [recvId]: rowIdx } }
                      : {}),
                    ...(keyVal !== undefined && keyVal !== null
                      ? { activeKeyByLayerId: { ...cur.activeKeyByLayerId, [recvId]: keyVal } }
                      : {}),
                  },
                }
              })
            }
          }
        }
      },
      withdrawSelection: (targetId) => {
        applyPreviewLayerPatch(targetId, {
          widgetConfig: { activeSelectionTransfer: undefined } as EditableLayer["widgetConfig"],
        })
        const targetScene = previewScenesRef.current.find((s) =>
          s.cuboids.some((l) => l.id === targetId),
        )
        const srcLayer = targetScene?.cuboids.find((l) => l.id === targetId)
        if (targetScene && srcLayer) {
          const allActiveLayers = previewScenesRef.current.flatMap((s) => s.cuboids)
          const propagated = propagateSelectionTransfer({
            sourceLayer: srcLayer,
            selection: null,
            allLayers: allActiveLayers,
            forceAllowOutgoing: true,
          })
          const clearIdsByScene = new Map<string, string[]>()
          for (const recvId of propagated.selectionTransferByLayerId.keys()) {
            applyPreviewLayerPatch(recvId, {
              widgetConfig: { activeSelectionTransfer: undefined } as EditableLayer["widgetConfig"],
            })
            const recvSceneId =
              previewScenesRef.current.find((s) => s.cuboids.some((l) => l.id === recvId))?.id ??
              targetScene.id
            const bucket = clearIdsByScene.get(recvSceneId) ?? []
            bucket.push(recvId)
            clearIdsByScene.set(recvSceneId, bucket)
          }
          if (clearIdsByScene.size > 0) {
            setKitOverridesByBoard((prev) => {
              let next = prev
              for (const [sceneId, clearIds] of clearIdsByScene) {
                const cur = prev[sceneId]
                if (!cur) continue
                const nextActiveIdx = { ...cur.activeIndexByLayerId }
                const nextActiveKey = { ...cur.activeKeyByLayerId }
                const nextTab = { ...cur.tabByLayerId }
                for (const recvId of clearIds) {
                  delete nextActiveIdx[recvId]
                  delete nextActiveKey[recvId]
                  delete nextTab[recvId]
                }
                if (next === prev) next = { ...prev }
                next[sceneId] = {
                  ...cur,
                  activeIndexByLayerId: nextActiveIdx,
                  activeKeyByLayerId: nextActiveKey,
                  tabByLayerId: nextTab,
                }
              }
              return next
            })
          }
        }
      },
      emitElementEvent: (targetId, eventName, payload) => {
        window.dispatchEvent(
          new CustomEvent("dt:dev-event", {
            detail: { eventName, payload, layerId: targetId || "__board__" },
          }),
        )
      },
      readData: (targetId, path, opts) => {
        const layer = getPreviewLayerEntry(targetId)?.layer
        return resolveExtensionDataForLayer(layer, path, opts, boundRowsByNodeRef.current)
      },
      readFieldData: (targetId, fields, _propNames, opts) => {
        const layer = getPreviewLayerEntry(targetId)?.layer
        return resolveExtensionFieldDataForLayer(
          layer,
          fields,
          opts,
          boundRowsByNodeRef.current,
        )
      },
      readFile: (file, filePath, format) => readExtensionFileContent(file, filePath, format),
      map2dDrillTo: (targetId: string, adcode: string, name?: string) => {
        const found = getPreviewLayerEntry(targetId)
        if (found?.layer.category === "map") {
          const prevWc = (found.layer.widgetConfig ?? {}) as Record<string, unknown>
          let rootObj: Record<string, unknown> = {}
          if (typeof prevWc.content === "string" && prevWc.content.trim().startsWith("{")) {
            try {
              const obj = JSON.parse(prevWc.content) as unknown
              if (obj && typeof obj === "object" && !Array.isArray(obj)) {
                rootObj = obj as Record<string, unknown>
              }
            } catch {
              rootObj = {}
            }
          }
          const prevEnv =
            rootObj.__whaleMap2d && typeof rootObj.__whaleMap2d === "object"
              ? (rootObj.__whaleMap2d as Record<string, unknown>)
              : {}
          const nextEnv: Record<string, unknown> = { ...prevEnv, activeAdcode: adcode }
          if (typeof name === "string" && name.trim()) {
            nextEnv.activeAdcodeName = name.trim()
          } else {
            delete nextEnv.activeAdcodeName
          }
          applyPreviewLayerPatch(targetId, {
            widgetConfig: {
              ...prevWc,
              content: JSON.stringify({ ...rootObj, __whaleMap2d: nextEnv }),
            } as EditableLayer["widgetConfig"],
          })
        }
        previewCallbacksRef.current.host?.map2dDrillTo(targetId, adcode, name ?? "")
      },
      map2dDrillUp: (targetId: string) => {
        previewCallbacksRef.current.host?.map2dDrillBack(targetId)
      },
      map2dFlyTo: (
        targetId: string,
        lon: number,
        lat: number,
        zoom: number,
        durationMs: number,
      ) => {
        previewCallbacksRef.current.host?.map2dFlyTo(targetId, lon, lat, zoom, durationMs)
      },
      callLayerEcharts: (targetId, method, args) => {
        if (method === "setOption") {
          const found = getPreviewLayerEntry(targetId)
          if (found?.layer.chart) {
            const prevChart =
              (found.layer.chart.data.chart as Record<string, unknown> | undefined) ?? {}
            if (prevChart.__echartsOverlayActive !== true) {
              applyPreviewLayerPatch(targetId, {
                chart: {
                  ...found.layer.chart,
                  data: {
                    ...found.layer.chart.data,
                    chart: { ...prevChart, __echartsOverlayActive: true },
                  },
                },
              })
            }
          }
        }
        previewCallbacksRef.current.host?.callLayerEcharts(targetId, method, args)
      },
      getIframeElement: (targetId) =>
        previewCallbacksRef.current.host?.getIframeElement(targetId) ?? null,
      cloneElement: (targetId, newName) => {
        const found = getPreviewLayerEntry(targetId)
        if (!found) return null
        const cloned = buildClonedLayerEntry(found.layer, newName)
        previewScenesRef.current = previewScenesRef.current.map((s) =>
          s.id !== found.boardId ? s : { ...s, cuboids: [...s.cuboids, cloned] },
        )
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
        applyPreviewLayerPatch(targetId, { hidden: true })
        return true
      },
      switchBoard: (boardTarget) => navigateRef.current(boardTarget),
      switchState: (stateId, targetId) =>
        previewCallbacksRef.current.onSwitchState?.(stateId || "default", targetId),
      proxyFetch: async (req) => {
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
      })
      luaWorkerHostRef.current = workerHost
      luaExtensionBridgeRef.current = extensionBridge
      created = true
    }
    const luaOnlyScripts = scripts.filter((s) => detectScriptLanguage(s.code) !== "js")
    const jsOnlyScripts = scripts.filter((s) => detectScriptLanguage(s.code) === "js")
    const jsExtHost =
      jsOnlyScripts.length > 0
        ? new JsExtensionHost({
            adapter: {
              getElement: (id: string) => getPreviewScriptRegistry().resolveElementByTarget(id),
              project: getPreviewScriptRegistry().project,
              setProjectParam: (key: string, value: string) => {
                localProjectVarsRef.current = { ...localProjectVarsRef.current, [key]: value }
                previewCallbacksRef.current.onUpdateParam?.(key, value)
              },
              getProjectParam: (key: string) => localProjectVarsRef.current[key],
            },
            onLog: (log) => appendPreviewDevLog(log.level, log.scriptId, `[JS] ${log.message}`),
            onError: (err) => {
              appendPreviewDevLog("error", err.scriptId, `[JS] ${err.message}`)
              setExtensionError(`[JS Extension 异常] ${err.message}`)
            },
          })
        : null
    jsExtHostRef.current = jsExtHost
    if (jsExtHost) {
      for (const jsSrc of jsOnlyScripts) {
        jsExtHost.loadScript(jsSrc.id, jsSrc.code, jsSrc.targetNodeId)
      }
    }
    workerHost.loadScripts(luaOnlyScripts)
    loadedPreviewLuaKeyRef.current = nextLoadKey
    const extScriptIds = Object.values(scriptMeta)
      .filter((m) => m.isExtension)
      .map((m) => m.scriptId)
    extensionBridge.syncAll(scriptMeta)
    if (extScriptIds.length > 0) {
      extensionBridge.startLifecycle(extScriptIds)
    }
    const latestBoundRows = boundRowsByNodeRef.current
    if (latestBoundRows && latestBoundRows.size > 0) {
      pushedLuaBoundRowSigsRef.current.clear()
      const initialBoundSamples = collectChangedBoundRowsLuaTelemetry(
        latestBoundRows,
        pushedLuaBoundRowSigsRef.current,
      )
      for (const sample of initialBoundSamples) {
        workerHost.pushTelemetry(sample)
      }
    }
    const pending = pendingLuaTelemetryRef.current
    if (pending.size > 0) {
      for (const sample of pending.values()) {
        workerHost.pushTelemetry(sample)
      }
      pending.clear()
    }
    if (created) {
      workerHost.start()
    }
  }, [
    appendPreviewDevLog,
    applyPreviewLayerPatch,
    board.id,
    getPreviewLayerEntry,
    getPreviewScriptRegistry,
    host,
    isLuaHostReady,
    luaScriptsSerialized,
  ])

  useEffect(() => {
    if (!isHostSyncedForPreviewBoard(syncedHostBoardRef.current, host, board.id)) return
    if (initialTestRef.current) {
      const { layerId, rule } = initialTestRef.current
      initialTestRef.current = undefined
      host!.testLayerInteraction(layerId, rule)
    }
  }, [board.id, host])

  // 清理脚本文本表缓存
  useEffect(() => {
    return () => {
      getPreviewScriptRegistry().clear()
    }
  }, [board.id, getPreviewScriptRegistry])

  const switchBoardRef = useRef(switchBoard)
  useEffect(() => {
    switchBoardRef.current = switchBoard
  }, [switchBoard])

  useEffect(() => {
    onActiveBoardChange?.(board.id)
  }, [board.id, onActiveBoardChange])

  const prevExternalBoardIdRef = useRef(externalBoardId)
  useEffect(() => {
    if (externalBoardId === prevExternalBoardIdRef.current) return
    prevExternalBoardIdRef.current = externalBoardId
    if (
      externalBoardId &&
      externalBoardId !== board.id &&
      orderedBoards.some((b) => b.id === externalBoardId)
    ) {
      switchBoardRef.current(externalBoardId)
    }
  }, [externalBoardId, board.id, orderedBoards])

  const demoSequenceRef = useRef(demoSequence)
  useEffect(() => {
    demoSequenceRef.current = demoSequence
  }, [demoSequence])
  const demoSeqKey = demoSequence.join("|")

  useEffect(() => {
    const seq = demoSequenceRef.current
    if (
      !carouselPlaying ||
      (demoOrder?.mode === "manual" && !userToggledCarousel) ||
      orderedBoards.length <= 1 ||
      seq.length <= 1
    ) {
      return
    }
    const intervalSec =
      (demoOrder?.mode === "auto" || demoOrder?.mode === "sequence") &&
      typeof demoOrder.intervalSec === "number" &&
      Number.isFinite(demoOrder.intervalSec) &&
      demoOrder.intervalSec > 0
        ? demoOrder.intervalSec
        : baseSettings.carouselIntervalSec
    const intervalMs = Math.max(1, intervalSec || 3) * 1000
    const timer = window.setInterval(() => {
      const currentSeq = demoSequenceRef.current
      if (currentSeq.length <= 1) return
      const seqPos = currentSeq.indexOf(board.id)
      if (seqPos < 0) {
        switchBoardRef.current(currentSeq[0]!)
        return
      }
      if (seqPos + 1 < currentSeq.length) {
        switchBoardRef.current(currentSeq[seqPos + 1]!)
        return
      }
      if (demoOrder?.loop === false) {
        setCarouselPlaying(false)
        return
      }
      switchBoardRef.current(currentSeq[0]!)
    }, intervalMs)
    return () => window.clearInterval(timer)
  }, [
    baseSettings.carouselIntervalSec,
    board.id,
    carouselPlaying,
    demoOrder?.intervalSec,
    demoOrder?.loop,
    demoOrder?.mode,
    demoSeqKey,
    orderedBoards.length,
    userToggledCarousel,
  ])

  useEffect(() => {
    const onMouseMove = (event: MouseEvent) => {
      setHoverBottom(window.innerHeight - event.clientY <= 84)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (document.pointerLockElement) {
          event.preventDefault()
          document.exitPointerLock?.()
          host?.setPointerLock(false)
          host?.keyDown(event.code, event.ctrlKey || event.metaKey, event.shiftKey, event.altKey)
          return
        }
        const hasOpenPopup = previewScenesRef.current.some((s) =>
          s.cuboids.some(
            (l) => l.kit?.widgetType === "widget.group.popup" && !l.hidden,
          ),
        )
        if (hasOpenPopup) {
          event.preventDefault()
          setKitOverridesByBoard((prev) => {
            const nextMap = { ...prev }
            for (const s of previewScenesRef.current) {
              const bId = s.id
              const prevOv = nextMap[bId] ?? {}
              const nextPopup = { ...prevOv.popupOpenByLayerId }
              const nextHidden = { ...prevOv.hiddenByLayerId }
              let changed = false
              for (const l of s.cuboids) {
                if (l.kit?.widgetType === "widget.group.popup" && !l.hidden) {
                  nextPopup[l.id] = false
                  nextHidden[l.id] = true
                  changed = true
                }
              }
              if (changed) {
                nextMap[bId] = {
                  ...prevOv,
                  popupOpenByLayerId: nextPopup,
                  hiddenByLayerId: nextHidden,
                }
              }
            }
            return nextMap
          })
          return
        }
        event.preventDefault()
        closePreview()
      } else if ((event.ctrlKey || event.metaKey) && event.altKey && event.key.toLowerCase() === "h") {
        event.preventDefault()
        setBarHidden((v) => !v)
      } else if (event.key === "Backspace") {
        const activeEl = document.activeElement
        const isTyping =
          activeEl instanceof HTMLInputElement ||
          activeEl instanceof HTMLTextAreaElement ||
          (activeEl instanceof HTMLElement && activeEl.isContentEditable)
        if (!isTyping) {
          // Real 2D WhaleMap drill-back when drilled below country level
          for (const s of previewScenesRef.current) {
            for (const l of s.cuboids) {
              if (l.category === "map") {
                const mCfg = readWhaleMap2dConfig(l)
                if (mCfg.activeAdcode && mCfg.activeAdcode !== "100000") {
                  host?.map2dDrillBack?.(l.id)
                }
              }
            }
          }
          setMapDrillStackByLayer((prev) => {
            const entries = Object.entries(prev).filter(([, stack]) => stack.length > 0)
            if (entries.length === 0) return prev
            const [targetMapId, stack] = entries[entries.length - 1]!
            const nextRegion = stack[stack.length - 2] ?? "china"
            applyPreviewLayerPatch(targetMapId, {
              widgetConfig: { mapArea: nextRegion },
            })
            return {
              ...prev,
              [targetMapId]: stack.slice(0, -1),
            }
          })
        }
      } else if (event.key === "ArrowLeft" && orderedBoards.length > 1) {
        stepBoard(-1)
      } else if (event.key === "ArrowRight" && orderedBoards.length > 1) {
        stepBoard(1)
      }
    }
    if (document.fullscreenElement) {
      enteredFullscreenRef.current = true
    }
    const onFullscreenChange = () => {
      const active = Boolean(document.fullscreenElement)
      setIsFullscreen(active)
      if (active) {
        enteredFullscreenRef.current = true
        manualExitFullscreenRef.current = false
        return
      }
      const wasEntered = enteredFullscreenRef.current
      enteredFullscreenRef.current = false
      if (manualExitFullscreenRef.current) {
        manualExitFullscreenRef.current = false
        return
      }
      if (wasEntered) {
        onClose()
      }
    }
    window.addEventListener("mousemove", onMouseMove)
    window.addEventListener("keydown", onKeyDown)
    document.addEventListener("fullscreenchange", onFullscreenChange)
    return () => {
      window.removeEventListener("mousemove", onMouseMove)
      window.removeEventListener("keydown", onKeyDown)
      document.removeEventListener("fullscreenchange", onFullscreenChange)
    }
  }, [applyPreviewLayerPatch, closePreview, host, onClose, orderedBoards.length, stepBoard])

  function toggleFullscreen() {
    handleFullscreenControl("toggle")
  }

  const barVisible = !barHidden || hoverBottom

  return (
    <dialog
      ref={containerRef}
      open
      aria-modal="true"
      aria-label={`${name} 项目预览`}
      className="pointer-events-none fixed inset-0 z-[80] m-0 flex h-dvh w-screen max-h-none max-w-none flex-col overflow-hidden border-0 bg-transparent p-0 text-foreground select-none"
    >
      <div
        style={
          remoteZoomScale !== 1
            ? { transform: `scale(${remoteZoomScale.toFixed(3)})`, transformOrigin: "center center" }
            : undefined
        }
        className="pointer-events-none relative min-h-0 flex-1 overflow-hidden transition-transform duration-150"
      >
        {bannerText && (
          <div
            data-testid="preview-timed-banner"
            className="pointer-events-none fixed top-4 left-1/2 z-[80] -translate-x-1/2 rounded-full border border-white/15 bg-[#1a1c20]/90 px-3.5 py-1 text-xs text-white shadow-lg backdrop-blur-md"
          >
            {bannerText}
          </div>
        )}
        {interactionNotice && (
          <div className="pointer-events-none fixed top-12 left-1/2 z-[80] -translate-x-1/2 rounded-full border border-primary/40 bg-[#1e1e1e]/90 px-3 py-1 text-xs text-foreground shadow-lg backdrop-blur-md">
            {interactionNotice}
          </div>
        )}
        {extensionError && (
          <div
            data-testid="preview-extension-error"
            className="pointer-events-auto fixed top-20 left-1/2 z-[85] w-max max-w-[min(520px,calc(100vw-32px))] -translate-x-1/2"
          >
            <Alert
              variant="destructive"
              className="items-center rounded-[4px] border-destructive/40 bg-card/95 py-2 pr-8 pl-3 text-xs shadow-lg backdrop-blur-sm"
            >
              <AlertTriangle aria-hidden="true" />
              <AlertDescription className="text-xs leading-snug text-destructive">
                {extensionError}
              </AlertDescription>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="关闭扩展异常提示"
                onClick={() => setExtensionError(null)}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X aria-hidden="true" />
              </Button>
            </Alert>
          </div>
        )}
        {visibleFxDiagnostics.length > 0 && (
          <div
            data-testid="preview-fx-diagnostic-alert"
            className="pointer-events-auto fixed top-16 left-4 z-[85] flex max-w-md flex-col gap-1.5"
          >
            <Alert
              variant="destructive"
              className="border-destructive/40 bg-card/95 pr-8 shadow-lg backdrop-blur-sm"
            >
              <AlertTriangle aria-hidden="true" />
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
                onClick={() => setFxDiagnosticState({ boardId: board.id, items: [] })}
                className="absolute top-1.5 right-1.5 text-muted-foreground hover:text-foreground"
              >
                <X aria-hidden="true" />
              </Button>
            </Alert>
          </div>
        )}
        {Object.entries(mapDrillStackByLayer).some(([, stack]) => stack.length > 0) && (
          <div className="pointer-events-auto fixed top-16 left-4 z-[85] flex flex-col gap-1.5">
            {Object.entries(mapDrillStackByLayer)
              .filter(([, stack]) => stack.length > 0)
              .map(([mapLayerId, stack]) => {
                const mapLayer = previewScenes
                  .flatMap((s) => s.cuboids)
                  .find((l) => l.id === mapLayerId)
                const kitOpts = mapLayer?.kit?.source?.options as Record<string, unknown> | undefined
                const showBack =
                  kitOpts?.["show-back-btn"] !== false &&
                  mapLayer?.widgetConfig?.mapShowBackButton !== false
                if (!showBack) return null
                return (
                  <button
                    key={mapLayerId}
                    type="button"
                    aria-label="返回上一级地图"
                    onClick={() => {
                      const prevRegion = stack[stack.length - 2] ?? "china"
                      applyPreviewLayerPatch(mapLayerId, {
                        widgetConfig: { mapArea: prevRegion },
                      })
                      setMapDrillStackByLayer((prev) => ({
                        ...prev,
                        [mapLayerId]: stack.slice(0, -1),
                      }))
                    }}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-white/20 bg-[#1a1c20]/90 px-2.5 py-1 text-xs text-white shadow-md hover:bg-[#272a30]"
                  >
                    <ChevronLeft className="size-3.5" aria-hidden="true" />
                    <span>返回上一级 ({stack[stack.length - 1]})</span>
                  </button>
                )
              })}
          </div>
        )}
        {(() => {
          const drilledEntries: Array<{
            boardId: string
            layerId: string
            rootNode: TwinSceneNode
            stack: Map3dDrillStackEntry[]
          }> = []
          for (const n of currentBoardUnstripped.scene.nodes ?? []) {
            if (isMap3dRootNode(n)) {
              const stack = getMap3dDrillStack(n)
              if (stack.length > 1) {
                drilledEntries.push({
                  boardId: board.id,
                  layerId: "",
                  rootNode: n,
                  stack,
                })
              }
            }
          }
          for (const layer of currentBoardUnstripped.scene.cuboids ?? []) {
            const subNodes = (layer as EditableLayer).twinScene?.nodes ?? []
            const layerIdStr = layer.id ?? ""
            for (const n of subNodes) {
              if (isMap3dRootNode(n)) {
                const stack = getMap3dDrillStack(n)
                if (stack.length > 1) {
                  drilledEntries.push({
                    boardId: board.id,
                    layerId: layerIdStr,
                    rootNode: n,
                    stack,
                  })
                }
              }
            }
          }
          if (drilledEntries.length === 0) return null
          return (
            <div
              aria-label="预览3D地图行政区下钻面包屑"
              data-map3d-drill-breadcrumb="true"
              className="pointer-events-auto fixed top-16 left-4 z-[85] flex flex-col gap-1.5"
            >
              {drilledEntries.map(({ boardId: bId, layerId: lId, rootNode, stack }) => (
                <div
                  key={`${bId}::${lId}::${rootNode.id}`}
                  className="inline-flex flex-wrap items-center gap-1 rounded-[4px] border border-sky-400/40 bg-[#121720]/90 px-2.5 py-1.5 text-xs text-white shadow-xl backdrop-blur-md"
                >
                  {stack.map((entry, idx) => (
                    <span
                      key={`${entry.adcode}-${idx}`}
                      className="inline-flex items-center gap-1"
                    >
                      {idx > 0 && (
                        <ChevronRight className="size-3 text-slate-400" aria-hidden="true" />
                      )}
                      <button
                        type="button"
                        disabled={idx === stack.length - 1}
                        onClick={() => {
                          void executePreviewMap3dDrillUp(bId, lId, rootNode, idx)
                        }}
                        className={
                          idx === stack.length - 1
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
                    onClick={() => {
                      void executePreviewMap3dDrillUp(bId, lId, rootNode, stack.length - 2)
                    }}
                    className="ml-1.5 inline-flex items-center gap-1 rounded-[2px] border border-white/15 bg-white/10 px-1.5 py-0.5 text-[11px] text-white hover:bg-white/20"
                  >
                    <ChevronLeft className="size-3" aria-hidden="true" />
                    返回上级
                  </button>
                </div>
              ))}
            </div>
          )
        })()}
        {Object.values(markerPopups).length > 0 && (
          <div className="pointer-events-none fixed top-16 right-4 z-[85] flex flex-col gap-2">
            {Object.values(markerPopups).map((popup) => (
              <dialog
                key={popup.panelUid}
                open
                aria-label={popup.title}
                data-marker-popup=""
                data-popup-open="true"
                data-node-id={popup.nodeId}
                data-marker-key={popup.markerKey ?? ""}
                data-popup-mode={popup.mode}
                data-panel-uid={popup.isLinkedPanel ? popup.panelUid : ""}
                className="marker-popup twin-popup pointer-events-auto static m-0 rounded-[4px] border border-sky-400/50 bg-[#141923]/95 px-3.5 py-2.5 text-xs text-white shadow-xl backdrop-blur-md"
                style={{
                  minWidth: Math.min(280, Math.max(180, popup.size[0])),
                  maxWidth: 360,
                }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-[13px] font-medium text-white">
                      {popup.title}
                    </div>
                    {popup.subtitle && (
                      <div className="truncate font-mono text-[10px] text-sky-300/80">
                        {popup.subtitle}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    aria-label="关闭标记弹窗"
                    onClick={() => {
                      markerPopupsOpenRef.current.set(popup.panelUid, false)
                      activeMarkerByPanelRef.current.delete(popup.panelUid)
                      setSelectedMap3dRegionName(null)
                      setMarkerPopups((prev) => {
                        if (!(popup.panelUid in prev)) return prev
                        const next = { ...prev }
                        delete next[popup.panelUid]
                        return next
                      })
                      if (popup.isLinkedPanel) {
                        const found = getPreviewLayerEntry(popup.panelUid)
                        if (found?.layer.kit?.widgetType === "widget.group.popup") {
                          setKitOverridesByBoard((prev) => {
                            const prevOv = prev[found.boardId] ?? {}
                            return {
                              ...prev,
                              [found.boardId]: {
                                ...prevOv,
                                popupOpenByLayerId: {
                                  ...prevOv.popupOpenByLayerId,
                                  [found.layer.id]: false,
                                },
                                hiddenByLayerId: {
                                  ...prevOv.hiddenByLayerId,
                                  [found.layer.id]: true,
                                },
                              },
                            }
                          })
                        } else if (found) {
                          applyPreviewLayerPatch(found.layer.id, { hidden: true })
                        }
                      }
                    }}
                    className="shrink-0 text-white/60 hover:text-white"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
                {popup.fields.length > 0 && (
                  <div className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-t border-white/10 pt-2 text-[11px]">
                    {popup.fields.map((field) => (
                      <div key={field.label} className="contents">
                        <span className="text-white/60">{field.label}</span>
                        <span className="truncate text-right text-white/95">{field.value}</span>
                      </div>
                    ))}
                  </div>
                )}
                {(() => {
                  const standaloneNode = (currentBoardUnstripped.scene.nodes ?? []).find(
                    (n) => n.id === popup.nodeId,
                  )
                  let drillLayerId = ""
                  let drillNode = standaloneNode
                  let drillNodes: readonly TwinSceneNode[] =
                    currentBoardUnstripped.scene.nodes ?? []
                  if (!drillNode) {
                    for (const l of currentBoardUnstripped.scene.cuboids ?? []) {
                      const subNodes = (l as EditableLayer).twinScene?.nodes ?? []
                      const hit = subNodes.find((n) => n.id === popup.nodeId)
                      if (hit) {
                        drillLayerId = l.id ?? ""
                        drillNode = hit
                        drillNodes = subNodes
                        break
                      }
                    }
                  }
                  if (!drillNode || !isMap3dSubGroupNode(drillNode)) return null
                  const mapRoot = findMap3dRootForNode(drillNode, drillNodes)
                  if (!mapRoot || mapRoot.props?.drillDownEnabled === false) return null
                  return (
                    <div className="mt-2 flex justify-end border-t border-white/10 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          void executePreviewMap3dDrillDown(board.id, drillLayerId, drillNode.id)
                        }}
                        className="inline-flex items-center gap-1 rounded-[3px] border border-sky-400/40 bg-sky-500/20 px-2 py-0.5 text-[11px] font-medium text-sky-200 hover:bg-sky-500/35"
                      >
                        <span>下钻下级行政区</span>
                        <ChevronRight className="size-3" aria-hidden="true" />
                      </button>
                    </div>
                  )
                })()}
              </dialog>
            ))}
          </div>
        )}

        {activeMap3dTimelinePlan && (
          <div
            data-testid="map3d-timeline-hud"
            className="pointer-events-auto absolute bottom-14 left-1/2 z-[75] flex -translate-x-1/2 items-center gap-2 rounded-full border border-sky-400/35 bg-[#0f172a]/90 px-3 py-1.5 text-xs text-slate-100 shadow-2xl backdrop-blur-md"
          >
            <button
              type="button"
              aria-label={map3dTimelinePlaying ? "暂停时间轴演进" : "播放时间轴演进"}
              onClick={() => setMap3dTimelinePlaying((p) => !p)}
              className="flex size-6 items-center justify-center rounded-full border border-sky-400/45 bg-sky-500/20 text-sky-200 transition hover:bg-sky-500/35"
            >
              {map3dTimelinePlaying ? (
                <Pause className="size-3" aria-hidden="true" />
              ) : (
                <Play className="size-3 translate-x-[0.5px]" aria-hidden="true" />
              )}
            </button>
            <span className="max-w-28 truncate text-[11px] font-medium text-sky-300">
              {activeMap3dTimelinePlan.label}
            </span>
            <div className="flex items-center gap-1">
              {activeMap3dTimelinePlan.frames.map((frame) => {
                const isActive = frame === activeMap3dTimelinePlan.activeFrame
                return (
                  <button
                    key={frame}
                    type="button"
                    onClick={() => {
                      setMap3dTimelinePlaying(false)
                      selectMap3dTimelineFrame(activeMap3dTimelinePlan.paramName, frame)
                    }}
                    className={cn(
                      "rounded-full px-2.5 py-0.5 font-mono text-[11px] transition",
                      isActive
                        ? "border border-amber-400/75 bg-amber-500/25 font-semibold text-amber-200 shadow-sm"
                        : "text-slate-300 hover:bg-white/10 hover:text-white",
                    )}
                  >
                    {frame}
                  </button>
                )
              })}
            </div>
          </div>
        )}
      </div>

      <div
        className={cn(
          "pointer-events-auto fixed bottom-4 left-1/2 z-[80] flex -translate-x-1/2 items-center gap-2 rounded-full border border-white/15 bg-[#1a1c20]/90 px-3 py-1.5 text-xs shadow-2xl backdrop-blur-md transition-all duration-200",
          barVisible ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-4 opacity-0"
        )}
      >
        <span className="max-w-44 truncate px-1 font-medium text-white">{name}</span>

        {orderedBoards.length > 1 && (
          <div className="flex items-center gap-1 border-l border-white/15 pl-2">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="上一看板"
              onClick={() => stepBoard(-1)}
            >
              <ChevronLeft className="size-3.5" />
            </Button>
            <Select value={board.id} onValueChange={switchBoard}>
              <SelectTrigger aria-label="预览看板" className="h-7 w-36 rounded-full border-white/15 bg-black/40 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" className="z-[90]">
                <SelectGroup>
                  {orderedBoards.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="下一看板"
              onClick={() => stepBoard(1)}
            >
              <ChevronRight className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              title={carouselPlaying ? "暂停轮播" : "自动轮播"}
              aria-label={carouselPlaying ? "暂停轮播" : "自动轮播"}
              onClick={() => {
                setUserToggledCarousel(true)
                setCarouselPlaying((v) => !v)
              }}
            >
              {carouselPlaying ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}
            </Button>
          </div>
        )}

        <div className="flex items-center gap-1 border-l border-white/15 pl-2">
          <Select
            value={resolvedSettings.displayMode}
            onValueChange={(value) => setDisplayModeOverride(value as BoardDisplayMode)}
          >
            <SelectTrigger aria-label="显示模式" className="h-7 w-auto min-w-28 max-w-52 rounded-full border-white/15 bg-black/40 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" className="z-[90]">
              <SelectGroup>
                {DISPLAY_MODE_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>

          <Button
            type="button"
            variant={appRemoteOpen ? "secondary" : "ghost"}
            size="xs"
            title="APP控制与大小屏互动演示"
            aria-label="APP控制"
            className="h-7 gap-1 rounded-full px-2.5 text-xs"
            onClick={() => setAppRemoteOpen((v) => !v)}
          >
            <Smartphone className="size-3.5" aria-hidden="true" />
            APP控制
          </Button>

          <Button
            type="button"
            variant={debugDrawerOpen ? "secondary" : "ghost"}
            size="xs"
            title="打开调试窗查看二次开发输出"
            aria-label="调试窗"
            className="h-7 gap-1 rounded-full px-2.5 text-xs"
            onClick={() => setDebugDrawerOpen((v) => !v)}
          >
            <Terminal className="size-3.5" aria-hidden="true" />
            调试窗
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title={barHidden ? "固定工具栏 (Ctrl+Alt+H)" : "自动隐藏工具栏 (Ctrl+Alt+H)"}
            aria-label={barHidden ? "显示工具栏" : "隐藏工具栏"}
            onClick={() => setBarHidden((v) => !v)}
          >
            {barHidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            title={isFullscreen ? "退出全屏" : "全屏显示"}
            aria-label={isFullscreen ? "退出全屏" : "全屏显示"}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
          </Button>

          <Button
            type="button"
            variant={isFullscreen && barHidden ? "secondary" : "ghost"}
            size="xs"
            title="纯净全屏（全屏并自动隐藏底部预览栏，与发布态视口像素对齐）"
            aria-label="纯净全屏"
            className="h-7 rounded-full px-2 text-xs"
            onClick={() => {
              if (isFullscreen && barHidden) {
                setBarHidden(false)
                handleFullscreenControl("exit")
              } else {
                setBarHidden(true)
                if (!isFullscreen) handleFullscreenControl("enter")
              }
            }}
          >
            纯净全屏
          </Button>

          <Button
            type="button"
            variant="secondary"
            size="xs"
            className="h-7 gap-1 rounded-full px-2.5 text-xs"
            onClick={closePreview}
          >
            <X className="size-3.5" />
            退出预览
          </Button>
        </div>
      </div>

      {virtualCursor.enabled && (
        <div
          data-testid="app-remote-virtual-cursor"
          style={{
            left: `${(virtualCursor.u * 100).toFixed(2)}%`,
            top: `${(virtualCursor.v * 100).toFixed(2)}%`,
          }}
          className="pointer-events-none fixed z-[86] -translate-x-1/2 -translate-y-1/2"
        >
          <span className="absolute -inset-3 animate-ping rounded-full bg-rose-500/40" />
          <span className="block size-3.5 rounded-full border-2 border-white bg-rose-500 shadow-[0_0_12px_rgba(244,63,94,0.95)]" />
        </div>
      )}

      <AppRemoteControlDrawer
        open={appRemoteOpen}
        onClose={() => setAppRemoteOpen(false)}
        roomId={board.id || "preview"}
        screenState={remoteScreenState}
        onDispatchCommand={(cmd) => {
          handleRemoteControlCommand(cmd)
          remoteChannelRef.current?.sendCommand(cmd)
        }}
      />

      {debugDrawerOpen && (
        <div
          data-testid="preview-dev-debug-drawer"
          className="pointer-events-auto fixed bottom-4 left-4 z-[88] flex h-64 w-[440px] max-w-[92vw] flex-col rounded-md border border-white/15 bg-[#12161f]/95 text-xs text-slate-200 shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between border-b border-white/10 px-3 py-1.5">
            <span className="font-medium text-white">调试窗 · 二次开发输出</span>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="清空二次开发输出"
                title="清空日志"
                onClick={() => setDevLogs([])}
              >
                <Trash2 className="size-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="关闭调试窗"
                onClick={() => setDebugDrawerOpen(false)}
              >
                <X className="size-3.5" />
              </Button>
            </div>
          </div>
          <div className="flex-1 space-y-1 overflow-y-auto p-2 font-mono text-[11px]">
            {devLogs.length === 0 ? (
              <div className="py-8 text-center text-slate-400">暂无二次开发输出</div>
            ) : (
              devLogs.map((entry) => (
                <div
                  key={entry.id}
                  className={
                    entry.level === "error"
                      ? "break-words text-rose-400"
                      : entry.level === "warn"
                        ? "break-words text-amber-300"
                        : "break-words text-emerald-300"
                  }
                >
                  <span className="mr-1.5 text-slate-500">[{entry.ts}]</span>
                  {entry.scriptId ? (
                    <span className="mr-1.5 text-sky-400">[{entry.scriptId}]</span>
                  ) : null}
                  <span>{entry.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      <AlertDialog
        open={showLight3dPrompt}
        onOpenChange={(open) => {
          if (!open) {
            setLight3dUserChoice((prev) => (prev === undefined ? false : prev))
          }
        }}
      >
        <AlertDialogContent className="z-[95]">
          <AlertDialogHeader>
            <AlertDialogTitle>选择 3D 渲染模式</AlertDialogTitle>
            <AlertDialogDescription>
              当前项目配置了“加载前选择”轻 3D 策略。请选择以完整 PBR 3D 模式或轻量（Light-3D）模式加载场景。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => setLight3dUserChoice(false)}>
              使用完整 3D
            </AlertDialogCancel>
            <AlertDialogAction onClick={() => setLight3dUserChoice(true)}>
              启用轻 3D 模式
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </dialog>
  )
}
