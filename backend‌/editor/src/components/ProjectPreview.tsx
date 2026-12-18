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
import type { ProjectDemoOrderConfig, ProjectParamItem } from "@/lib/api"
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
import { installShanhaibiIframeBridge } from "@/lib/shanhaibiIframeBridge"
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
  type WidgetConfig,
} from "@/lib/editorTypes"
import {
  applyTwin3dFxActionToBoardScene,
  applyTwinNodeStateOverridesToScene,
  isTwin3dFxAction,
  pointerInteractionTrigger,
  twinInteractionRuleToLayerRule,
  type Twin3dFxAction,
} from "@/lib/layerInteractions"
import { syncCamerasFast3dSnapshotForPreset } from "@/lib/gpuCapabilities"
import type { Cuboid, ProjectBoard, Scene } from "@/lib/projects"
import {
  applyKitRuntimeToLayers,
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
          language: parseTwinExtensionLanguage(ext),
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
            language: parseTwinExtensionLanguage(s),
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
            language: parseTwinExtensionLanguage(ext),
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
  orderedBoardIds: readonly string[]
  conditionContext?: KitConditionContext
  host: TwinCanvasHost | null
  getLayerEntry: (layerId: string) => { boardId: string; layer: EditableLayer } | undefined
  updateLayer: (layerId: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  updateKitPopup: (boardId: string, layerId: string, openNext: boolean) => void
  updateKitTab: (boardId: string, layerId: string, nextIdx: number) => void
  setCarouselPlaying: (playing: boolean) => void
  isCarouselPlaying: () => boolean
  navigateBoard: (boardId: string) => void
  onSwitchState?: (stateId: string, targetLayerId?: string) => void
  onRefreshData?: (sourceId?: string) => void
  onUpdateParam?: (key: string, value: string) => void
  onPayloadWrite?: (sourceId: string, payload: unknown) => void
  onClearPayload?: (sourceId: string) => void
  onGuestLogout?: () => void
  onFullscreenControl?: (payload?: string) => void
  onWidgetCustomHook?: (
    targetId: string,
    payload: string | undefined,
    event: ChartElementEventPayload,
  ) => void
  onEmitExtensionListeners?: (eventName: string, payload: unknown) => void
  onRunCustomScripts?: (detail: Record<string, unknown>, targetLayerId?: string) => void
  onControl3dPopup?: (targetId: string, payload?: string, hintNodeId?: string) => void
  onRecordNodeState?: (slotId: string, nodeId: string, stateName: string) => void
  activeEvents?: Set<string>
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
    const scopedRules = collectSceneCustomEventRules(deps.boardScene)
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
          const normalizeMarkerSlot = (slotId: string) =>
            slotId === "__scene__" || slotId === "__board__" ? "" : slotId || twinSlotId

          const scopedCallbacks: ChartInteractionCallbacks = {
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
            controlPopup: (targetId, payload) => {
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
            },
            controlCarousel: (targetId, payload) => {
              const mode = (payload ?? "").trim().toLowerCase()
              if (!targetId || targetId === "__board__" || deps.orderedBoardIds.includes(targetId)) {
                const nextPlaying =
                  mode === "stop" || mode === "pause"
                    ? false
                    : mode === "start" || mode === "play"
                      ? true
                      : !deps.isCarouselPlaying()
                deps.setCarouselPlaying(nextPlaying)
                return
              }
              const found = deps.getLayerEntry(targetId)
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
              }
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
              if (found?.layer.chart && (payload === "playChart" || rule.id === "chart-play")) {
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
            triggerDevEvent: (nextEventName, payload, lId) => {
              dispatchPreviewCustomEventRules(
                { eventName: nextEventName, payload, layerId: lId || ownerLayerId },
                deps,
              )
              if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
                window.dispatchEvent(
                  new CustomEvent("dt:dev-event", {
                    detail: {
                      eventName: nextEventName,
                      payload,
                      layerId: lId || ownerLayerId,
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
          }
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
  onClose: () => void
}) {
  const containerRef = useRef<HTMLDialogElement>(null)
  const prevBoardRef = useRef<TwinBoardInput | null>(null)
  const syncedHostBoardRef = useRef<PreviewHostSyncRecord | null>(null)
  const lastSyncedDocRef = useRef<{ host: TwinCanvasHost; snapshot: Uint8Array } | null>(null)
  const mountedScriptsRanRef = useRef<Set<string>>(new Set())
  const readyBoardsRanRef = useRef<Set<string>>(new Set())
  const inUpdateHookRef = useRef(false)
  const prevDataSignatureRef = useRef<string | null>(null)
  const prevUpdateSignatureRef = useRef<string | null>(null)
  const extensionEventListenersRef = useRef<Map<string, Set<(payload: unknown) => void>>>(
    new Map(),
  )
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
  const mountedDefaultExportsRef = useRef<Map<string, unknown>>(new Map())
  const mountedInstancesByTargetKeyRef = useRef<Map<string, unknown[]>>(new Map())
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
      const effectiveTopNodes = boardNodesOv
      const mergedTopNodes = effectiveTopNodes
        ? mergePatchedTwinNodesWithFreshData(scene.nodes, effectiveTopNodes, sceneDirtyIds)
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
      if (effectiveTargetSettings?.layoutMode === "fluid") {
        nextCuboids = applyFluidBoardLayout(nextCuboids, effectiveTargetSettings)
      }
      if (effectiveTargetSettings?.displayMode === "responsive") {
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
    const src = foreboard?.scene ?? board.scene.foreboard ?? orderedBoards[0]?.scene.foreboard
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
    const src = backboard?.scene ?? board.scene.backboard ?? orderedBoards[0]?.scene.backboard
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
  const [appRemoteOpen, setAppRemoteOpen] = useState(false)
  const [remoteZoomScale, setRemoteZoomScale] = useState(1)
  const [virtualCursor, setVirtualCursor] = useState<{
    enabled: boolean
    u: number
    v: number
  }>({ enabled: false, u: 0.5, v: 0.5 })
  const remoteChannelRef = useRef<ShanhaibiRemoteChannelHandle | null>(null)
  const luaWorkerHostRef = useRef<LuaScriptWorkerHost | null>(null)
  const pendingLuaTelemetryRef = useRef<Map<string, LuaTelemetrySample>>(new Map())
  const pushedLuaBoundRowSigsRef = useRef<Map<string, string>>(new Map())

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

  const luaScriptsSerialized = useMemo(() => {
    const scripts = collectLua54ScriptsFromScene(board.scene)
    if (scripts.length === 0) return ""
    return JSON.stringify(scripts)
  }, [board.scene])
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
    if (!luaScriptsSerialized || typeof Worker === "undefined") return
    const samples = collectChangedBoundRowsLuaTelemetry(
      boundRowsByNode,
      pushedLuaBoundRowSigsRef.current,
    )
    stagePreviewLuaTelemetry(samples)
  }, [board.id, boundRowsByNode, luaScriptsSerialized, stagePreviewLuaTelemetry])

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

  const extensionUpdateRafRef = useRef<number | null>(null)
  const lastExtensionUpdateMsRef = useRef<number>(0)
  const stopPreviewExtensionUpdateLoopRef = useRef<() => void>(() => {})
  const ensurePreviewExtensionUpdateLoopRef = useRef<() => void>(() => {})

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
          const optObj = (found.layer.chart?.data.chart as Record<string, unknown> | undefined) ?? {}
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
          if (parts && parts.length >= 2 && parts[0] === "basic") {
            const k = parts[1]!
            if (k === "opacity" && Number.isFinite(Number(value))) {
              syncLocalPreviewLayer({ opacity: Math.max(0, Math.min(1, Number(value) / 100)) })
              return
            }
            if (k === "hidden") {
              syncLocalPreviewLayer({ hidden: Boolean(value) })
              return
            }
          }
          if (parts && parts.length > 0 && found.layer.chart) {
            const prevChart =
              (found.layer.chart.data.chart as Record<string, unknown> | undefined) ?? {}
            const nextChart = structuredClone(prevChart)
            let cur: Record<string, unknown> = nextChart
            for (let i = 0; i < parts.length - 1; i += 1) {
              const seg = parts[i]!
              if (!cur[seg] || typeof cur[seg] !== "object" || Array.isArray(cur[seg])) {
                cur[seg] = {}
              }
              cur = cur[seg] as Record<string, unknown>
            }
            cur[parts[parts.length - 1]!] = value
            syncLocalPreviewLayer({
              chart: {
                ...found.layer.chart,
                data: {
                  ...found.layer.chart.data,
                  chart: nextChart,
                },
              },
            })
          } else if (
            !parts &&
            pathOrPatch !== null &&
            typeof pathOrPatch === "object" &&
            !Array.isArray(pathOrPatch) &&
            found.layer.chart
          ) {
            const prevChart =
              (found.layer.chart.data.chart as Record<string, unknown> | undefined) ?? {}
            syncLocalPreviewLayer({
              chart: {
                ...found.layer.chart,
                data: {
                  ...found.layer.chart.data,
                  chart: { ...prevChart, ...(pathOrPatch as Record<string, unknown>) },
                },
              },
            })
          }
        },
        readLayerRows: (targetLayerId) => {
          const found = getPreviewLayerEntry(targetLayerId)
          const rows = (found?.layer.chart?.data as Record<string, unknown> | undefined)?.rows
          return Array.isArray(rows) ? (structuredClone(rows) as Record<string, unknown>[]) : []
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
            return targetLayer?.chart?.data.chart ?? targetLayer?.widgetConfig ?? null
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
        getExtensionInstancesForTarget: (targetKey) => [
          ...(mountedInstancesByTargetKeyRef.current.get(targetKey) ?? []),
        ],
        onApplySelection: (targetId, selectionRecord) => {
          if (!targetId) return
          applyPreviewLayerPatch(targetId, {
            widgetConfig: {
              activeSelectionTransfer: selectionRecord,
            } as EditableLayer["widgetConfig"],
          })
        },
        onWithdrawSelection: (targetId) => {
          if (!targetId) return
          applyPreviewLayerPatch(targetId, {
            widgetConfig: { activeSelectionTransfer: undefined } as EditableLayer["widgetConfig"],
          })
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

  const runPreviewLifecycleHook = useCallback(
    (
      hook: DevScriptHook,
      triggerPayload?: unknown,
      filterOwnerId?: string,
      onlyOncePerBoard?: boolean,
    ) => {
      type PlainRec = Record<string, unknown>
      const isPlain = (v: unknown): v is PlainRec =>
        v !== null && typeof v === "object" && !Array.isArray(v)
      const isArrIdx = (k: string) => /^(0|[1-9]\d*)$/.test(k)
      const BASIC_KEYS = new Set(["opacity", "hidden", "rotation", "x", "y", "width", "height"])

      const entries: Array<{ id: string; scene: Scene; cuboids: Cuboid[] }> = [
        { id: board.id, scene: board.scene, cuboids: board.scene.cuboids ?? [] },
      ]
      const foreSrc = foreboard?.scene ?? board.scene.foreboard ?? orderedBoards[0]?.scene.foreboard
      const backSrc = backboard?.scene ?? board.scene.backboard ?? orderedBoards[0]?.scene.backboard
      const foreId = foreboard?.id ?? "foreboard"
      const backId = backboard?.id ?? "backboard"
      if (foreSrc) entries.push({ id: foreId, scene: foreSrc, cuboids: foreSrc.cuboids ?? [] })
      if (backSrc) entries.push({ id: backId, scene: backSrc, cuboids: backSrc.cuboids ?? [] })

      const localPatches = new Map<string, Map<string, Partial<EditableLayer>>>()

      const getLayerEntry = (
        targetLayerId: string,
      ): { boardId: string; layer: EditableLayer } | undefined => {
        for (const entry of entries) {
          const raw = entry.cuboids.find((l) => l.id === targetLayerId)
          if (!raw) continue
          const patch = localPatches.get(entry.id)?.get(targetLayerId)
          const layer = raw as EditableLayer
          return {
            boardId: entry.id,
            layer: patch
              ? {
                  ...layer,
                  ...patch,
                  ...(patch.widgetConfig
                    ? { widgetConfig: { ...layer.widgetConfig, ...patch.widgetConfig } }
                    : {}),
                }
              : layer,
          }
        }
        return undefined
      }

      const setPatch = (targetBoardId: string, targetLayerId: string, patch: Partial<EditableLayer>) => {
        if (!targetLayerId || targetLayerId === "__scene__") return
        let bMap = localPatches.get(targetBoardId)
        if (!bMap) {
          bMap = new Map()
          localPatches.set(targetBoardId, bMap)
        }
        const prev = bMap.get(targetLayerId) ?? {}
        bMap.set(targetLayerId, {
          ...prev,
          ...patch,
          ...(patch.widgetConfig || prev.widgetConfig
            ? { widgetConfig: { ...prev.widgetConfig, ...patch.widgetConfig } }
            : {}),
        })
      }

      const setChartDelta = (targetBoardId: string, targetLayerId: string, delta: PlainRec) => {
        const entry = getLayerEntry(targetLayerId)
        if (!entry?.layer.chart) return
        const prevChartData = entry.layer.chart.data
        const prevChartOpts = (prevChartData.chart as PlainRec | undefined) ?? {}
        setPatch(targetBoardId, targetLayerId, {
          chart: {
            ...entry.layer.chart,
            data: {
              ...prevChartData,
              chart: { ...prevChartOpts, ...delta },
            },
          },
        })
      }

      const normalizeParts = (path: string | readonly (string | number)[]): string[] =>
        Array.isArray(path)
          ? path.map(String).map((p) => p.trim()).filter(Boolean)
          : String(path).replace(/^chart\./, "").split(".").map((p) => p.trim()).filter(Boolean)

      const getPathParts = (target: unknown, parts: readonly string[]): unknown => {
        let cur: unknown = target
        for (const part of parts) {
          if (cur === null || cur === undefined || typeof cur !== "object") return undefined
          cur = Array.isArray(cur)
            ? (isArrIdx(part) ? cur[Number(part)] : undefined)
            : (cur as PlainRec)[part]
        }
        return cur
      }

      const setPathParts = (obj: PlainRec, parts: readonly string[], val: unknown): PlainRec => {
        if (parts.length === 0) return obj
        const write = (container: unknown, idx: number): unknown => {
          const key = parts[idx]!
          if (idx === parts.length - 1) {
            if (Array.isArray(container) && isArrIdx(key)) {
              const nextArr = [...container]
              nextArr[Number(key)] = val
              return nextArr
            }
            const base = isPlain(container) ? container : {}
            return { ...base, [key]: val }
          }
          const nextKey = parts[idx + 1]!
          if (Array.isArray(container) && isArrIdx(key)) {
            const nextArr = [...container]
            const arrIdx = Number(key)
            const child = nextArr[arrIdx]
            const childContainer =
              Array.isArray(child) || isPlain(child) ? child : isArrIdx(nextKey) ? [] : {}
            nextArr[arrIdx] = write(childContainer, idx + 1)
            return nextArr
          }
          const base = isPlain(container) ? container : {}
          const child = base[key]
          const childContainer =
            Array.isArray(child) || isPlain(child) ? child : isArrIdx(nextKey) ? [] : {}
          return { ...base, [key]: write(childContainer, idx + 1) }
        }
        return write(obj, 0) as PlainRec
      }

      let anyChanged = false
      const dispatchedElementKeys = new Set<string>()
      for (const entry of entries) {
        const collected = collectPreviewScriptsForScene(entry.id, entry.scene)
        for (const item of collected) {
          const { script } = item
          if (script.enabled === false) continue
          if (parseTwinExtensionLanguage(script) === "lua54") continue
          const exportCacheKey = `${entry.id}:${item.ownerId}:${script.id}`
          const cachedDefaultExport = mountedDefaultExportsRef.current.get(exportCacheKey)
          const isExportLifecycleForward =
            script.hook === "mounted" &&
            cachedDefaultExport !== undefined &&
            (hook === "ready" ||
              hook === "update" ||
              hook === "dataChange" ||
              hook === "destroy" ||
              hook === "click" ||
              hook === "custom")
          if (script.hook !== hook && !isExportLifecycleForward) continue
          if (
            filterOwnerId &&
            item.ownerId !== filterOwnerId &&
            item.targetNodeId !== filterOwnerId
          ) {
            continue
          }
          if (onlyOncePerBoard) {
            const runKey = `${hook}:${entry.id}:${item.ownerId}:${script.id}`
            if (mountedScriptsRanRef.current.has(runKey)) continue
            mountedScriptsRanRef.current.add(runKey)
          }

          const latestLayer: EditableLayer =
            (item.layer?.id ? getLayerEntry(item.layer.id)?.layer : undefined) ??
            item.layer ??
            ({
              id: "__scene__",
              name: board.name,
              center: [0, 0, 0],
              size: [1, 1, 1],
              color: [1, 1, 1],
            } as EditableLayer)
          const chartData = (latestLayer.chart?.data ?? {}) as PlainRec
          let nextOpt: PlainRec = { ...(chartData.chart as PlainRec | undefined) }
          const initialOptJson = JSON.stringify(nextOpt)
          let selfDelta: PlainRec = {}
          let sideEffectDirty = false
          const fullData = Array.isArray(chartData.rows) ? chartData.rows : []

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

          const writeBasicProp = (
            targetBoardId: string,
            targetLayerId: string,
            key: string,
            value: unknown,
          ) => {
            if (key === "opacity") {
              const num = Number(value)
              if (Number.isFinite(num)) {
                setPatch(targetBoardId, targetLayerId, {
                  opacity: Math.max(0, Math.min(1, num / 100)),
                })
                sideEffectDirty = true
              }
              return
            }
            if (key === "hidden") {
              setPatch(targetBoardId, targetLayerId, { hidden: Boolean(value) })
              sideEffectDirty = true
              return
            }
            if (key === "rotation") {
              const num = Number(value)
              if (Number.isFinite(num)) {
                setPatch(targetBoardId, targetLayerId, { rotation: num })
                sideEffectDirty = true
              }
              return
            }
            const curLayer = getLayerEntry(targetLayerId)?.layer ?? latestLayer
            if (key === "x" || key === "y") {
              const num = Number(value)
              if (Number.isFinite(num)) {
                const prevC = curLayer.center ?? [0, 0, 0]
                const nextC: [number, number, number] = [prevC[0], prevC[1], prevC[2]]
                if (key === "x") nextC[0] = num
                else nextC[2] = num
                setPatch(targetBoardId, targetLayerId, { center: nextC })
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
                setPatch(targetBoardId, targetLayerId, { size: nextS })
                sideEffectDirty = true
              }
            }
          }

          const syncEchartsOptionAliases = (
            opt: PlainRec,
            parts: readonly string[],
            val: unknown,
          ): { opt: PlainRec; extraKeys: string[] } => {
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
              } else if (parts.length === 2 && isArrIdx(parts[1]!)) {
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
            if (parts[0] === "series" && parts.length === 3 && isArrIdx(parts[1]!) && parts[2] === "name") {
              const prevLabels = Array.isArray(opt.seriesLabels) ? [...(opt.seriesLabels as unknown[])] : []
              prevLabels[Number(parts[1])] = val
              return { opt: { ...opt, seriesLabels: prevLabels }, extraKeys: ["seriesLabels"] }
            }
            return { opt, extraKeys: [] }
          }

          const syncEchartsPatchAliases = (baseOpt: PlainRec, patch: PlainRec): PlainRec => {
            const next = { ...patch }
            if (next.color !== undefined && next.colors === undefined) {
              if (Array.isArray(next.color)) next.colors = [...next.color]
              else if (typeof next.color === "string" && next.color.trim()) next.colors = [next.color]
            }
            if (Array.isArray(next.series) && next.seriesLabels === undefined) {
              const prevLabels = Array.isArray(baseOpt.seriesLabels) ? [...(baseOpt.seriesLabels as unknown[])] : []
              let changed = false
              next.series.forEach((item, idx) => {
                if (isPlain(item) && typeof item.name === "string" && item.name.trim()) {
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
            keyOrPatch: string | readonly (string | number)[] | PlainRec,
            value?: unknown,
          ) => {
            const resolvedTarget = !targetId || targetId === "__self__" ? latestLayer.id : targetId
            const targetEntry = getLayerEntry(resolvedTarget)
            if (!targetEntry) return
            if (Array.isArray(keyOrPatch) || typeof keyOrPatch === "string") {
              const parts = normalizeParts(keyOrPatch)
              if (parts.length === 0) return
              if (parts[0] === "basic" && parts.length >= 2 && BASIC_KEYS.has(parts[1]!)) {
                writeBasicProp(targetEntry.boardId, resolvedTarget, parts[1]!, value)
                return
              }
              const rootKey = parts[0]
              if (resolvedTarget === latestLayer.id) {
                const updated = setPathParts(nextOpt, parts, value)
                const aliased = syncEchartsOptionAliases(updated, parts, value)
                nextOpt = aliased.opt
                const patchDelta: PlainRec = {}
                if (rootKey) patchDelta[rootKey] = nextOpt[rootKey]
                for (const k of aliased.extraKeys) patchDelta[k] = nextOpt[k]
                selfDelta = { ...selfDelta, ...patchDelta }
              } else {
                const prevTargetChart = (targetEntry.layer.chart?.data.chart as PlainRec | undefined) ?? {}
                const updatedTarget = setPathParts(prevTargetChart, parts, value)
                const aliased = syncEchartsOptionAliases(updatedTarget, parts, value)
                const patchDelta: PlainRec = {}
                if (rootKey) patchDelta[rootKey] = aliased.opt[rootKey]
                for (const k of aliased.extraKeys) patchDelta[k] = aliased.opt[k]
                if (Object.keys(patchDelta).length > 0) {
                  setChartDelta(targetEntry.boardId, resolvedTarget, patchDelta)
                  sideEffectDirty = true
                }
              }
            } else if (isPlain(keyOrPatch)) {
              const rest: PlainRec = { ...keyOrPatch }
              if (isPlain(keyOrPatch.basic)) {
                const remainingBasic: PlainRec = {}
                for (const [k, v] of Object.entries(keyOrPatch.basic)) {
                  if (BASIC_KEYS.has(k)) writeBasicProp(targetEntry.boardId, resolvedTarget, k, v)
                  else remainingBasic[k] = v
                }
                if (Object.keys(remainingBasic).length > 0) rest.basic = remainingBasic
                else delete rest.basic
              }
              if (Object.keys(rest).length > 0) {
                if (resolvedTarget === latestLayer.id) {
                  const aliasedRest = syncEchartsPatchAliases(nextOpt, rest)
                  nextOpt = { ...nextOpt, ...aliasedRest }
                  selfDelta = { ...selfDelta, ...aliasedRest }
                } else {
                  const prevTargetChart = (targetEntry.layer.chart?.data.chart as PlainRec | undefined) ?? {}
                  const aliasedRest = syncEchartsPatchAliases(prevTargetChart, rest)
                  setChartDelta(targetEntry.boardId, resolvedTarget, aliasedRest)
                  sideEffectDirty = true
                }
              }
            }
          }

          const readTargetOption = (targetId: string, path?: string | readonly (string | number)[]): unknown => {
            const resolvedTarget = !targetId || targetId === "__self__" ? latestLayer.id : targetId
            const targetEntry = resolvedTarget === latestLayer.id
              ? { boardId: entry.id, layer: getLayerEntry(latestLayer.id)?.layer ?? latestLayer }
              : getLayerEntry(resolvedTarget)
            const optObj = resolvedTarget === latestLayer.id
              ? nextOpt
              : ((targetEntry?.layer.chart?.data.chart as PlainRec | undefined) ?? {})
            if (path === undefined) return structuredClone(optObj)
            const parts = normalizeParts(path)
            if (parts.length === 0) return structuredClone(optObj)
            if (parts[0] === "basic" && parts.length >= 2 && BASIC_KEYS.has(parts[1]!) && targetEntry) {
              return readBasicProp(targetEntry.layer, parts[1]!)
            }
            return structuredClone(getPathParts(optObj, parts))
          }

          const getOption = (...args: unknown[]) => {
            if (args.length === 0 || args[0] === undefined) return structuredClone(nextOpt)
            if (args.length >= 2 && typeof args[0] === "string") {
              return readTargetOption(args[0], args[1] as string | readonly (string | number)[])
            }
            const arg0 = args[0]
            if (typeof arg0 === "string") {
              if (arg0 === "__self__" || arg0 === latestLayer.id) return structuredClone(nextOpt)
              if (getLayerEntry(arg0)) return readTargetOption(arg0)
              return readTargetOption(latestLayer.id, arg0)
            }
            if (Array.isArray(arg0)) return readTargetOption(latestLayer.id, arg0 as readonly (string | number)[])
            return structuredClone(nextOpt)
          }

          const setOption = (...args: unknown[]) => {
            if (args.length >= 3) {
              if (typeof args[0] === "string" && (Array.isArray(args[1]) || typeof args[1] === "string")) {
                applyTargetOption(args[0], args[1] as string | readonly (string | number)[], args[2])
              } else if (typeof args[0] === "string" && isPlain(args[1])) {
                applyTargetOption(args[0], args[1])
              }
              return
            }
            if (args.length === 2) {
              if (Array.isArray(args[0])) {
                applyTargetOption(latestLayer.id, args[0] as readonly (string | number)[], args[1])
              } else if (typeof args[0] === "string") {
                if (isPlain(args[1]) && (args[0] === "__self__" || args[0] === latestLayer.id || Boolean(getLayerEntry(args[0])))) {
                  applyTargetOption(args[0], args[1])
                } else {
                  applyTargetOption(latestLayer.id, args[0], args[1])
                }
              }
              return
            }
            if (args.length === 1 && isPlain(args[0])) {
              applyTargetOption(latestLayer.id, args[0])
            }
          }

          const getFullData = (targetId?: string) => {
            const resolvedTarget = !targetId || targetId === "__self__" ? latestLayer.id : targetId
            const target = getLayerEntry(resolvedTarget)?.layer
            const rows = (target?.chart?.data as PlainRec | undefined)?.rows
            if (Array.isArray(rows)) return structuredClone(rows)
            if (resolvedTarget === latestLayer.id) return structuredClone(fullData)
            return []
          }

          const setBasicProp = (keyOrTarget: string, valOrKey: unknown, maybeVal?: unknown) => {
            if (maybeVal !== undefined) {
              const resolved = !keyOrTarget || keyOrTarget === "__self__" ? latestLayer.id : keyOrTarget
              const targetEntry = getLayerEntry(resolved)
              if (targetEntry && BASIC_KEYS.has(String(valOrKey))) {
                writeBasicProp(targetEntry.boardId, resolved, String(valOrKey), maybeVal)
              }
              return
            }
            if (BASIC_KEYS.has(keyOrTarget)) {
              writeBasicProp(entry.id, latestLayer.id, keyOrTarget, valOrKey)
            }
          }

          const Extension = {
            layerId: latestLayer.id,
            boardId: entry.id,
            emit: (eventName: string, payload?: unknown) => {
              const listeners = extensionEventListenersRef.current.get(eventName)
              if (listeners) {
                for (const fn of Array.from(listeners)) {
                  try {
                    fn(payload)
                  } catch {
                    // ignore listener error
                  }
                }
              }
              window.dispatchEvent(
                new CustomEvent("dt:dev-event", {
                  detail: { eventName, payload, layerId: latestLayer.id },
                }),
              )
            },
            on: (eventName: string, handler: (payload: unknown) => void) => {
              let set = extensionEventListenersRef.current.get(eventName)
              if (!set) {
                set = new Set()
                extensionEventListenersRef.current.set(eventName, set)
              }
              set.add(handler)
              return () => {
                set?.delete(handler)
              }
            },
            refreshData: () => previewCallbacksRef.current.onRefreshData?.(),
            getParams: () =>
              Object.fromEntries((previewCallbacksRef.current.projectParams ?? []).map((p) => [p.key, p.value])),
            navigateBoard: (targetBoardId: string) => navigateRef.current(targetBoardId),
            switchState: (stateId: string) => previewCallbacksRef.current.onSwitchState?.(stateId || "default"),
          }

          const scriptRegistry = getPreviewScriptRegistry()
          const selfTargetRef = item.targetNodeId
            ? ({
                kind: "node3d",
                slotId: latestLayer.id === "__scene__" ? "" : latestLayer.id,
                nodeId: item.targetNodeId,
              } as const)
            : latestLayer.id === "__scene__"
              ? ({ kind: "scene3d", slotId: "" } as const)
              : ({ kind: "layer", layerId: latestLayer.id } as const)
          const selfTargetKey = scriptRegistry.keyForRef(selfTargetRef)
          const canonicalElem: ShanhaibiElementHandle = scriptRegistry.getCanonicalElement(
            selfTargetRef,
            latestLayer.id,
          )
          const localWatchedPaths: string[][] = []

          const Element: ShanhaibiElementHandle =
            selfTargetRef.kind === "node3d"
              ? canonicalElem
              : Object.assign(
                  Object.create(canonicalElem, {
                    id: { value: latestLayer.id, enumerable: true, configurable: true },
                    name: {
                      get: () => canonicalElem.name || latestLayer.name || "",
                      enumerable: true,
                      configurable: true,
                    },
                  }) as ShanhaibiElementHandle,
                  {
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
                  getOption: (path?: string | readonly (string | number)[]) => {
                    if (path !== undefined) {
                      const norm = normalizeParts(path)
                      if (norm.length > 0) {
                        localWatchedPaths.push(norm)
                        if (
                          (latestLayer.id === "__scene__" || latestLayer.twinScene) &&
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
                    return path === undefined
                      ? readTargetOption(latestLayer.id)
                      : readTargetOption(latestLayer.id, path)
                  },
                  setOption: (
                    pathOrPatch: string | readonly (string | number)[] | PlainRec,
                    value?: unknown,
                  ) => {
                    if (Array.isArray(pathOrPatch) || typeof pathOrPatch === "string") {
                      const norm = normalizeParts(pathOrPatch)
                      if (
                        norm.length > 0 &&
                        (latestLayer.id === "__scene__" || latestLayer.twinScene) &&
                        (norm[0] === "worldOrigin" ||
                          norm[0] === "origin" ||
                          norm[0] === "daytime" ||
                          norm[0] === "dayNight")
                      ) {
                        canonicalElem.setOption(pathOrPatch, value)
                        sideEffectDirty = true
                        return
                      }
                      applyTargetOption(latestLayer.id, pathOrPatch, value)
                      if (
                        localWatchedPaths.length === 0 ||
                        localWatchedPaths.some((w) =>
                          SCRIPT_DESCRIPTOR_GLOBALS.Paths.overlaps(w, norm),
                        )
                      ) {
                        canonicalElem.emit("option-changed", { paths: norm, value })
                      }
                    } else if (isPlain(pathOrPatch)) {
                      applyTargetOption(latestLayer.id, pathOrPatch, value)
                      canonicalElem.emit("option-changed", {
                        paths: Object.keys(pathOrPatch),
                        value: pathOrPatch,
                      })
                    }
                  },
                  setBasicProp: (key: string, value: unknown) =>
                    setBasicProp(latestLayer.id, key, value),
                  getFullData: () => getFullData(latestLayer.id),
                  getProp: (path: string) => getPathParts(latestLayer, path.split(".")),
                  setProp: (path: string, value: unknown) => {
                    if (path.startsWith("chart.")) applyTargetOption(latestLayer.id, path, value)
                    else if (path.startsWith("widgetConfig.")) {
                      const field = path.slice("widgetConfig.".length)
                      setPatch(entry.id, latestLayer.id, {
                        widgetConfig: { [field]: value } as WidgetConfig,
                      })
                      sideEffectDirty = true
                    } else if (path === "hidden") {
                      setPatch(entry.id, latestLayer.id, { hidden: Boolean(value) })
                      sideEffectDirty = true
                    } else if (path === "opacity" && typeof value === "number") {
                      setPatch(entry.id, latestLayer.id, { opacity: value })
                      sideEffectDirty = true
                    } else if (BASIC_KEYS.has(path)) {
                      writeBasicProp(entry.id, latestLayer.id, path, value)
                    }
                  },
                  show: () => {
                    setPatch(entry.id, latestLayer.id, { hidden: false })
                    sideEffectDirty = true
                  },
                  hide: () => {
                    setPatch(entry.id, latestLayer.id, { hidden: true })
                    sideEffectDirty = true
                  },
                  toggle: () => {
                    const cur = getLayerEntry(latestLayer.id)?.layer
                    setPatch(entry.id, latestLayer.id, { hidden: !(cur?.hidden === true) })
                    sideEffectDirty = true
                  },
                  switchState: (stateId: string) =>
                    previewCallbacksRef.current.onSwitchState?.(stateId || "default"),
                  animate: (enabled: boolean) => {
                    setPatch(entry.id, latestLayer.id, {
                      widgetConfig: { animate: Boolean(enabled) },
                    })
                    sideEffectDirty = true
                  },
                  getMountedInstance: () => {
                    const is3dContext =
                      latestLayer.id === "__scene__" ||
                      isWhaleTwinLayer(latestLayer) ||
                      entry.scene.view === "scene"
                    if (!is3dContext) return null
                    const activeHost = previewCallbacksRef.current.host
                    const twinScene =
                      item.twinScene ??
                      latestLayer.twinScene ??
                      (entry.scene.view === "scene" ? entry.scene : null)
                    return createMountedCesiumBridge({
                      host: activeHost
                        ? {
                            setActiveCamera: (cameraId) => activeHost.setActiveCamera(cameraId),
                            flyToCameraPreset: (cameraId, presetId, durationSec) =>
                              activeHost.flyToCameraPreset(cameraId, presetId, durationSec),
                            setCesiumCameraPose: (posX, posY, posZ, targetX, targetY, targetZ) =>
                              activeHost.setCesiumCameraPose(
                                posX,
                                posY,
                                posZ,
                                targetX,
                                targetY,
                                targetZ,
                              ),
                          }
                        : null,
                      twinScene,
                    })
                  },
                })

          const ExtensionClass = createDualExtensionClass(Extension, {
            element: Element,
            project: scriptRegistry.project,
          })

          let parsedScriptSettings: PlainRec = {}
          if (typeof script.settingsJson === "string" && script.settingsJson.trim()) {
            try {
              const parsed = JSON.parse(script.settingsJson) as unknown
              if (isPlain(parsed)) parsedScriptSettings = parsed
            } catch {
              // ignore invalid settingsJson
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
              ElementArray: scriptRegistry.createElementArrayCtor(latestLayer.id),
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
            payload: triggerPayload,
            emit: Extension.emit,
            on: Extension.on,
            refreshData: Extension.refreshData,
            getParams: Extension.getParams,
            navigateBoard: Extension.navigateBoard,
            switchState: Extension.switchState,
            getMountedInstance: Element.getMountedInstance,
            setProp: (_id: string, key: string, val: unknown) => setOption({ [key]: val }),
          }

          try {
            if (detectCesiumViewerAntiPattern(script.code)) {
              console.warn(`[preview-script] ${CESIUM_VIEWER_ANTI_PATTERN_WARNING} (${script.name})`)
              queueMicrotask(() => setInteractionNotice(CESIUM_VIEWER_ANTI_PATTERN_WARNING))
            }
            const dtSec =
              isPlain(triggerPayload) && typeof triggerPayload.dtSec === "number"
                ? triggerPayload.dtSec
                : 0.016
            const payloadArg = isPlain(triggerPayload)
              ? { targetId: latestLayer.id, ...triggerPayload }
              : { targetId: latestLayer.id, data: triggerPayload }
            if (isExportLifecycleForward) {
              const skipElementDispatch = dispatchedElementKeys.has(selfTargetKey)
              dispatchedElementKeys.add(selfTargetKey)
              invokeExtensionDefaultLifecycle(cachedDefaultExport, hook, {
                ctx,
                payload: payloadArg,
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
                payloadArg,
                triggerPayload ?? {},
                dw,
                hook,
              ) as unknown
              if (
                rawExec &&
                typeof rawExec === "object" &&
                (rawExec as ExtensionExecutionEnvelope).__dtExtEnv === true
              ) {
                const env = rawExec as ExtensionExecutionEnvelope
                if (env.defaultExport !== undefined && env.defaultExport !== null) {
                  mountedDefaultExportsRef.current.set(exportCacheKey, env.defaultExport)
                  const list = mountedInstancesByTargetKeyRef.current.get(selfTargetKey) ?? []
                  if (!list.includes(env.defaultExport)) {
                    list.push(env.defaultExport)
                    mountedInstancesByTargetKeyRef.current.set(selfTargetKey, list)
                  }
                  ensurePreviewExtensionUpdateLoopRef.current()
                }
              }
            }
            const selfChanged = JSON.stringify(nextOpt) !== initialOptJson
            if (selfChanged && Object.keys(selfDelta).length > 0) {
              setChartDelta(entry.id, latestLayer.id, selfDelta)
            }
            if (selfChanged || sideEffectDirty) {
              anyChanged = true
            }
          } catch (err) {
            console.warn(
              `[preview-script] Error executing script "${script.name}" on layer ${latestLayer.id}:`,
              err,
            )
            const errMsg = err instanceof Error ? err.message : String(err ?? "未知异常")
            queueMicrotask(() => setExtensionError(`扩展脚本异常: ${errMsg}`))
          }
        }
      }
      const reg = getPreviewScriptRegistry()
      if (reg) {
        if (hook === "custom" && filterOwnerId && filterOwnerId !== "__board__") {
          const evName =
            isPlain(triggerPayload) && typeof triggerPayload.eventName === "string"
              ? triggerPayload.eventName
              : ""
          if (evName) {
            const targetKey = reg.keyForRef(
              filterOwnerId === "__scene__"
                ? { kind: "scene3d", slotId: "" }
                : { kind: "layer", layerId: filterOwnerId },
            )
            if (!dispatchedElementKeys.has(targetKey)) {
              reg.dispatchEventToTarget(filterOwnerId, evName, triggerPayload)
            }
          }
        } else if (hook === "dataChange") {
          reg.broadcastDataChanged(filterOwnerId, dispatchedElementKeys)
        } else if (hook === "click") {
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
          if (clickNodeId) {
            const clickKey = reg.keyForRef({
              kind: "node3d",
              slotId: clickLayerId && clickLayerId !== "__scene__" ? clickLayerId : "",
              nodeId: clickNodeId,
            })
            if (!dispatchedElementKeys.has(clickKey)) {
              reg.dispatchEventToTarget(clickKey, "click", triggerPayload)
            }
          } else if (clickLayerId) {
            const clickKey = `layer:${clickLayerId}`
            if (!dispatchedElementKeys.has(clickKey)) {
              reg.dispatchEventToTarget(clickKey, "click", triggerPayload)
            }
          }
        }
      }
      if (anyChanged) {
        queueMicrotask(() => {
          setScriptPatchesByBoard((prev) => {
            const next: Record<string, Record<string, Partial<EditableLayer>>> = { ...prev }
            for (const [bId, layerMap] of localPatches.entries()) {
              const nextBoardMap = { ...next[bId] }
              for (const [lId, patch] of layerMap.entries()) {
                const existing = nextBoardMap[lId] ?? {}
                nextBoardMap[lId] = {
                  ...existing,
                  ...patch,
                  ...(patch.widgetConfig || existing.widgetConfig
                    ? { widgetConfig: { ...existing.widgetConfig, ...patch.widgetConfig } }
                    : {}),
                }
              }
              next[bId] = nextBoardMap
            }
            return next
          })
        })
      }
    },
    [backboard, board.id, board.name, board.scene, foreboard, getPreviewScriptRegistry, orderedBoards],
  )

  const runPreviewLifecycleHookRef = useRef(runPreviewLifecycleHook)
  useEffect(() => {
    runPreviewLifecycleHookRef.current = runPreviewLifecycleHook
    stopPreviewExtensionUpdateLoopRef.current = () => {
      if (extensionUpdateRafRef.current !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(extensionUpdateRafRef.current)
        extensionUpdateRafRef.current = null
      }
    }
    ensurePreviewExtensionUpdateLoopRef.current = () => {
      if (typeof requestAnimationFrame !== "function") return
      const hasUpdater = Array.from(mountedDefaultExportsRef.current.values()).some(
        (inst) =>
          Boolean(inst) &&
          typeof inst === "object" &&
          typeof (inst as { update?: unknown }).update === "function",
      )
      if (!hasUpdater) {
        stopPreviewExtensionUpdateLoopRef.current()
        return
      }
      if (extensionUpdateRafRef.current !== null) return
      lastExtensionUpdateMsRef.current =
        typeof performance !== "undefined" ? performance.now() : Date.now()
      const step = (nowMs: number) => {
        extensionUpdateRafRef.current = null
        const dtSec = Math.min(
          0.1,
          Math.max(0.001, (nowMs - lastExtensionUpdateMsRef.current) / 1000),
        )
        lastExtensionUpdateMsRef.current = nowMs
        if (!inUpdateHookRef.current) {
          inUpdateHookRef.current = true
          try {
            runPreviewLifecycleHookRef.current("update", { dtSec })
          } finally {
            inUpdateHookRef.current = false
          }
        }
        ensurePreviewExtensionUpdateLoopRef.current()
      }
      extensionUpdateRafRef.current = requestAnimationFrame(step)
    }
  })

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

  // window listener for dt:dev-event, dt:interaction-event & dt:control-popup (must register BEFORE mounted hook!)
  useEffect(() => {
    const dispatchCustomInteractionEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<Record<string, unknown> | undefined>).detail ?? {}
      if (detail.internalDispatched === true) return
      dispatchPreviewCustomEventRules(detail, {
        boardScene: boardSceneRef.current,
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
        setCarouselPlaying: (playing) => setCarouselPlaying(playing),
        isCarouselPlaying: () => carouselPlayingRef.current,
        navigateBoard: (bId) => navigateRef.current(bId),
        onSwitchState: (stateId, targetId) =>
          previewCallbacksRef.current.onSwitchState?.(stateId, targetId),
        onRefreshData: () => previewCallbacksRef.current.onRefreshData?.(),
        onUpdateParam: (key, value) => previewCallbacksRef.current.onUpdateParam?.(key, value),
        onPayloadWrite: (sourceId, payload) =>
          previewCallbacksRef.current.onPayloadWrite?.(sourceId, payload),
        onClearPayload: (sourceId) => previewCallbacksRef.current.onClearPayload?.(sourceId),
        onWidgetCustomHook: (targetId, payload, event) => {
          runPreviewLifecycleHook("custom", { targetId, payload, event }, targetId)
        },
        onEmitExtensionListeners: (evName, payload) => {
          const listeners = extensionEventListenersRef.current.get(evName)
          if (listeners) {
            for (const fn of Array.from(listeners)) {
              try {
                fn(payload)
              } catch {
                // ignore listener error
              }
            }
          }
        },
        onRunCustomScripts: (d, targetLId) => {
          runPreviewLifecycleHook("custom", d, targetLId)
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
      })
    }

    const handleControlPopupEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        targetId?: string
        payload?: string
        nodeId?: string
        event?: { nodeId?: string }
      } | undefined>).detail
      const rawTargetId = typeof detail?.targetId === "string" ? detail.targetId : ""
      const matchedLayer = rawTargetId ? getPreviewLayerEntry(rawTargetId)?.layer : undefined
      if (matchedLayer && !isWhaleTwinLayer(matchedLayer) && !matchedLayer.twinScene) {
        return
      }
      const targetId = matchedLayer ? "" : rawTargetId
      const hintNodeId =
        (typeof detail?.nodeId === "string" && detail.nodeId) ||
        (typeof detail?.event?.nodeId === "string" && detail.event.nodeId) ||
        undefined
      control3dPopup(targetId, detail?.payload, hintNodeId)
    }

    const handleSwitchStateEvent = (evt: Event) => {
      const detail = (evt as CustomEvent<{
        stateId?: string
        targetId?: string
        slotId?: string
      } | undefined>).detail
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
      } | undefined>).detail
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
        evt as CustomEvent<{ targetId?: string; hidden?: boolean } | undefined>
      ).detail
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
            }
          | undefined
        >
      ).detail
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
      window.removeEventListener("dt:switch-state", handleSwitchStateEvent)
      window.removeEventListener("dt:focus-object-view", handleFocusObjectViewEvent)
      window.removeEventListener("dt:layer-visibility", handleLayerVisibilityEvent)
      window.removeEventListener("dt:twin-3d-fx", handleTwin3dFxEvent)
      window.removeEventListener("dt:switch-camera", handleSwitchCameraSnapshotSync)
    }
  }, [
    applyPreviewLayerPatch,
    control3dPopup,
    getPreviewLayerEntry,
    getPreviewScriptRegistry,
    handleFullscreenControl,
    markPatchedTwinNodes,
    runPreviewLifecycleHook,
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
    ) => {
      const isOutside = typeof clickOpts === "object" && Boolean(clickOpts.outside)
      const scenes = previewScenesRef.current
      const targetScene = targetSceneId ? scenes.find((s) => s.id === targetSceneId) : undefined
      const clickedLayer =
        targetScene && clickedLayerId
          ? targetScene.cuboids.find((l) => l.id === clickedLayerId)
          : undefined
      const hasOpenPopup = scenes.some((s) =>
        s.cuboids.some(
          (l) =>
            !l.hidden &&
            l.kit?.widgetType === "widget.group.popup" &&
            l.kit.closeOnOutside !== false,
        ),
      )
      if (!clickedLayer?.kit && !hasOpenPopup) return
      setKitOverridesByBoard((prev) => {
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
        runPreviewLifecycleHookRef.current("click", event, event.layerId)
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
          runPreviewLifecycleHookRef.current("click", event, ownerId)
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
        if (event.kind === "layer-mouseenter" || event.kind === "layer-mouseleave") {
          return
        }
        if (event.kind === "layer-click") {
          runPreviewLifecycleHookRef.current("click", event, event.layerId)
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
              const popTarget = s.cuboids.find((l) => l.id === popId)
              if (popTarget) {
                applyPreviewLayerPatch(popId, {
                  hidden: false,
                  ...(popTarget.kit ? { kit: { ...popTarget.kit, popupOpen: true } } : {}),
                })
              }
            }
            if (searchRes.matched3dTargets.length > 0) {
              const first3d = searchRes.matched3dTargets[0]!
              host.select3dNodes(first3d.slotLayerId, [first3d.nodeId])
              host.focusMarkerView(first3d.slotLayerId, first3d.nodeId, 0.8)
            }
          }
          const dedupe =
            event.kind === "kit"
              ? kitClickDeduper.consume(event.layerId, "kit", event.value)
              : event.kind === "layer-click" && layer.kit
                ? kitClickDeduper.consume(event.layerId, "layer-click")
                : null
          if (dedupe?.skipKit) return
          const clickOpts = resolveKitWidgetClickOptions(layer, event.kind, event.value)
          if (clickOpts !== null) {
            applyKitClick(s.id, event.layerId, clickOpts)
          } else if (event.kind !== "layer-dblclick") {
            applyKitClick(null, null, { outside: true })
          }
          break
        }
      }
    })

    host.setWidgetNotice((kind, value) => {
      if (pointerInteractionTrigger(kind) || (kind === "kit" && value === "click")) return
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
      setInteractionNotice(`${kind}: ${value}`)
      noticeTimerRef.current = window.setTimeout(() => setInteractionNotice(null), 2200)
    })
    return () => {
      unsubscribeEvents()
      kitClickDeduper.clear()
      host.setWidgetNotice(undefined)
      if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current)
    }
  }, [
    applyElevatorCommandToPreviewBoard,
    applyPreviewLayerPatch,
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

  // Lua 5.4 Web Worker 生命周期：置于 host.update 之后，并等待宿主 WASM 异步初始化完成，
  // 避免 on_init 在 RenderMode::Preview 尚未提交或 TwinCanvas 尚未就绪时被静默丢弃。
  useEffect(() => {
    if (
      !luaScriptsSerialized ||
      !host ||
      !isLuaHostReady ||
      !isHostSyncedForPreviewBoard(syncedHostBoardRef.current, host, board.id) ||
      typeof Worker === "undefined"
    ) {
      luaWorkerHostRef.current?.dispose()
      luaWorkerHostRef.current = null
      return
    }
    const scripts = JSON.parse(luaScriptsSerialized) as ReturnType<
      typeof collectLua54ScriptsFromScene
    >
    const workerHost = new LuaScriptWorkerHost({
      fixedHz: 5,
      getNodeSnapshots: () => collectLuaNodeSnapshotsFromScene(boardSceneRef.current),
      getCanvasHost: () => previewCallbacksRef.current.host,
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
      onError: (err) => {
        console.warn(`[preview-lua54:${err.scriptId}] (${err.errorKind}) ${err.message}`)
        setInteractionNotice(`[Lua 5.4 脚本异常] ${err.message}`)
      },
    })
    workerHost.loadScripts(scripts)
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
    workerHost.start()
    luaWorkerHostRef.current = workerHost

    return () => {
      workerHost.dispose()
      if (luaWorkerHostRef.current === workerHost) {
        luaWorkerHostRef.current = null
      }
    }
  }, [board.id, host, isLuaHostReady, luaScriptsSerialized])

  useEffect(() => {
    if (!isHostSyncedForPreviewBoard(syncedHostBoardRef.current, host, board.id)) return
    if (initialTestRef.current) {
      const { layerId, rule } = initialTestRef.current
      initialTestRef.current = undefined
      host!.testLayerInteraction(layerId, rule)
    }
  }, [board.id, host])

  // mounted + destroy 生命周期（在 host.update 提交 RenderMode::Preview 之后执行）
  useEffect(() => {
    if (!isHostSyncedForPreviewBoard(syncedHostBoardRef.current, host, board.id)) return
    let mountedExecuted = true
    const mountedExports = mountedDefaultExportsRef.current
    const mountedInstances = mountedInstancesByTargetKeyRef.current
    const mountedRan = mountedScriptsRanRef.current
    const readyRan = readyBoardsRanRef.current
    runPreviewLifecycleHookRef.current("mounted", undefined, undefined, true)
    ensurePreviewExtensionUpdateLoopRef.current()
    return () => {
      if (mountedExecuted) {
        mountedExecuted = false
        stopPreviewExtensionUpdateLoopRef.current()
        runPreviewLifecycleHookRef.current("destroy", { boardId: board.id })
        mountedExports.clear()
        mountedInstances.clear()
        mountedRan.clear()
        readyRan.delete(board.id)
        getPreviewScriptRegistry().clear()
      }
    }
  }, [board.id, getPreviewScriptRegistry, host])

  // ready 生命周期（宿主完成 RenderMode::Preview 同步后每个看板触发一次）
  useEffect(() => {
    if (
      !isHostSyncedForPreviewBoard(syncedHostBoardRef.current, host, board.id) ||
      readyBoardsRanRef.current.has(board.id)
    ) {
      return
    }
    readyBoardsRanRef.current.add(board.id)
    runPreviewLifecycleHookRef.current("ready", { boardId: board.id })
  }, [board.id, host])

  // update 生命周期（带防重入守卫）
  const updateSignature = useMemo(
    () =>
      JSON.stringify({
        boardId: board.id,
        params: projectParams ?? [],
      }),
    [board.id, projectParams],
  )
  useEffect(() => {
    if (prevUpdateSignatureRef.current === null) {
      prevUpdateSignatureRef.current = updateSignature
      return
    }
    if (prevUpdateSignatureRef.current === updateSignature || inUpdateHookRef.current) return
    prevUpdateSignatureRef.current = updateSignature
    inUpdateHookRef.current = true
    try {
      runPreviewLifecycleHook("update", { params: projectParams })
    } finally {
      inUpdateHookRef.current = false
    }
  }, [projectParams, runPreviewLifecycleHook, updateSignature])

  // dataChange 生命周期
  const dataSignature = useMemo(
    () =>
      `${board.id}:${(board.scene.cuboids ?? [])
        .map((c) => `${c.id}:${Array.isArray(c.chart?.data?.rows) ? c.chart.data.rows.length : 0}`)
        .join("|")}:${(board.scene.nodes ?? []).length}`,
    [board.id, board.scene.cuboids, board.scene.nodes],
  )
  useEffect(() => {
    if (prevDataSignatureRef.current === null) {
      prevDataSignatureRef.current = dataSignature
      return
    }
    if (prevDataSignatureRef.current === dataSignature) return
    prevDataSignatureRef.current = dataSignature
    runPreviewLifecycleHook("dataChange", { boardId: board.id })
  }, [board.id, dataSignature, runPreviewLifecycleHook])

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
