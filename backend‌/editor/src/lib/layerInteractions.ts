import type { InteractionRule, InteractionTextField, WidgetConfig } from "@/lib/editorTypes"
import type { Cuboid, Scene } from "@/lib/projects"
import type { TwinBoardInput, TwinDocumentInput } from "@/lib/twinRenderer"
import type { TwinCameraDef, TwinInteractionRule, TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"
import { applyOptionPropertyValue } from "@/lib/optionRoleRuntime"
import { applyViewNodes, sceneViewForRule, VIEW_ACTION } from "@/lib/twinSceneViews"
import { findInteractionNode, isVisibilityAction, isObjectEffect } from "@/lib/twinTargets"
import { textPresetForLayer } from "@/text/catalog"

export type ChartElementEventPayload = {
  layerId: string
  seriesIndex: number
  dataIndex: number
  category: string
  numericValue?: number
  row?: Record<string, unknown>
  rowNumber?: number
  rowIndex?: number
  colIndex?: number
  columnUID?: string
  value?: unknown
}

/**
 * 纯递归下降算术表达式求值器（支持 `+ - * /`、括号及正负号，零 `eval`）。
 * 若输入并非合法纯数值算术表达式（例如普通 URL 或含未加引号字符串），返回 `null` 保留原字符串。
 */
export function evaluateSafeArithmeticExpression(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed || !/[+\-*/]/.test(trimmed)) return null
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) return null
  if (!/^[\d.\s+\-*/()]+$/.test(trimmed)) return null

  let pos = 0
  const skipWs = () => {
    while (pos < trimmed.length && /\s/.test(trimmed[pos]!)) pos += 1
  }
  const parseExpr = (): number | null => {
    let left = parseTerm()
    if (left === null) return null
    while (true) {
      skipWs()
      const op = trimmed[pos]
      if (op !== "+" && op !== "-") break
      pos += 1
      const right = parseTerm()
      if (right === null) return null
      left = op === "+" ? left + right : left - right
    }
    return left
  }
  const parseTerm = (): number | null => {
    let left = parseFactor()
    if (left === null) return null
    while (true) {
      skipWs()
      const op = trimmed[pos]
      if (op !== "*" && op !== "/") break
      pos += 1
      const right = parseFactor()
      if (right === null) return null
      if (op === "/") {
        if (right === 0) return null
        left /= right
      } else {
        left *= right
      }
    }
    return left
  }
  const parseFactor = (): number | null => {
    skipWs()
    const sign = trimmed[pos]
    if (sign === "+" || sign === "-") {
      pos += 1
      const inner = parseFactor()
      if (inner === null) return null
      return sign === "-" ? -inner : inner
    }
    if (trimmed[pos] === "(") {
      pos += 1
      const val = parseExpr()
      skipWs()
      if (val === null || trimmed[pos] !== ")") return null
      pos += 1
      return val
    }
    const start = pos
    while (pos < trimmed.length && /[\d.]/.test(trimmed[pos]!)) pos += 1
    if (pos === start) return null
    const num = Number(trimmed.slice(start, pos))
    return Number.isFinite(num) ? num : null
  }

  const result = parseExpr()
  skipWs()
  if (result === null || pos !== trimmed.length || !Number.isFinite(result)) return null
  return Number.isInteger(result) ? result : Number(result.toFixed(6))
}

const ISO_DATE_RE = /^\d{4}-\d{1,2}-\d{1,2}$/
const MIXED_ARITHMETIC_RE = /\d+(?:\.\d+)?(?:\s*[+\-*/]\s*\d+(?:\.\d+)?)+/g

export function interpolateParamTemplate(
  template: string,
  event: ChartElementEventPayload,
  projectParams?: Record<string, string>,
): string {
  const replaced = template.replace(
    /\{:([a-zA-Z0-9_.\u4e00-\u9fa5-]+)\}/g,
    (_match, rawToken: string) => {
      if (rawToken.startsWith("payload.")) {
        const rawPath = rawToken.slice("payload.".length)
        if (rawPath === "row") {
          return event.row ? JSON.stringify(event.row) : ""
        }
        if (rawPath.startsWith("row.")) {
          const parts = rawPath.slice(4).split(".").filter(Boolean)
          let cur: unknown = event.row
          for (const part of parts) {
            if (cur === null || cur === undefined || typeof cur !== "object") {
              cur = undefined
              break
            }
            cur = Array.isArray(cur)
              ? /^\d+$/.test(part)
                ? cur[Number(part)]
                : undefined
              : (cur as Record<string, unknown>)[part]
          }
          return cur === undefined || cur === null ? "" : String(cur)
        }
        switch (rawPath) {
          case "category":
            return event.category ?? ""
          case "numericValue":
          case "value":
            if (event.value !== undefined && event.value !== null) return String(event.value)
            return event.numericValue !== undefined ? String(event.numericValue) : (event.category ?? "")
          case "seriesIndex":
            return String(event.seriesIndex)
          case "colIndex":
            return String(event.colIndex ?? event.seriesIndex)
          case "dataIndex":
          case "_index":
            return String(event.rowIndex ?? event.dataIndex)
          case "rowIndex":
            return String(event.rowIndex ?? event.dataIndex)
          case "rowNumber":
            return String(event.rowNumber ?? (event.rowIndex ?? event.dataIndex) + 1)
          case "columnUID":
            return event.columnUID ?? ""
          case "layerId":
            return event.layerId ?? ""
          default: {
            if (event.row && Object.prototype.hasOwnProperty.call(event.row, rawPath)) {
              const v = event.row[rawPath]
              return v === undefined || v === null ? "" : String(v)
            }
            return ""
          }
        }
      }
      if (projectParams && Object.prototype.hasOwnProperty.call(projectParams, rawToken)) {
        return projectParams[rawToken] ?? ""
      }
      return ""
    },
  )
  // DEF-DATA-11: also interpolate `{param:default}` and `{{var}}` uniformly across text/interaction templates
  const withDefaults = replaced.replace(
    /\{([A-Za-z_][\w-]*):([^{}\r\n]*)\}/g,
    (_m, key: string, defVal: string) => {
      const val =
        projectParams && Object.prototype.hasOwnProperty.call(projectParams, key)
          ? projectParams[key]
          : undefined
      return val !== undefined && val !== "" ? val : defVal
    },
  )
  const withVars = withDefaults.replace(
    /\{\{\s*([\w.-]+)\s*\}\}/g,
    (_m, key: string) => {
      if (projectParams && Object.prototype.hasOwnProperty.call(projectParams, key)) {
        return projectParams[key] ?? ""
      }
      return ""
    },
  )

  const hadPlaceholder =
    template.includes("{:") ||
    template.includes("{{") ||
    /\{[A-Za-z_][\w-]*:[^{}\r\n]*\}/.test(template)
  if (!hadPlaceholder) return withVars
  const fullArithmetic = evaluateSafeArithmeticExpression(withVars)
  if (fullArithmetic !== null) {
    return String(fullArithmetic)
  }
  // Safe mixed string-concat + arithmetic evaluation (protects ISO dates & URL paths)
  if (/https?:\/\//i.test(withVars) && !/[+*]/.test(withVars)) {
    return withVars
  }
  return withVars.replace(MIXED_ARITHMETIC_RE, (expr, offset: number, whole: string) => {
    const trimmed = expr.trim()
    if (ISO_DATE_RE.test(trimmed)) return expr
    const prev = offset > 0 ? whole[offset - 1] ?? "" : ""
    const next = whole[offset + expr.length] ?? ""
    if (/[a-zA-Z0-9_./-]/.test(prev) || /[a-zA-Z0-9_./-]/.test(next)) {
      return expr
    }
    const evaluated = evaluateSafeArithmeticExpression(trimmed)
    return evaluated !== null ? String(evaluated) : expr
  })
}

export const POINTER_INTERACTION_TRIGGERS = ["click", "dblclick", "mouseenter", "mouseleave"] as const

export const TWIN_3D_FX_ACTIONS = [
  "animation-play",
  "animation-go-frame",
  "enable-layer-animation",
  "disable-layer-animation",
  "recover-layer-animation",
  "enable-boom-animation",
  "disable-boom-animation",
  "reset-particle",
  "reset-physics",
] as const

export const TWIN_3D_SURFACE_AND_NODE_ACTIONS = [
  "shallow-water-start",
  "shallow-water-pause",
  "shallow-water-reset",
  "shallow-water-capture-gis",
  "select-node",
  "unselect-node",
  "set-node-opacity",
  "highlight-node",
] as const

export const TWIN_3D_RUNTIME_ACTIONS = [
  ...TWIN_3D_FX_ACTIONS,
  ...TWIN_3D_SURFACE_AND_NODE_ACTIONS,
] as const
export type Twin3dFxAction = (typeof TWIN_3D_RUNTIME_ACTIONS)[number]

export function isTwin3dFxAction(action: string): action is Twin3dFxAction {
  return (TWIN_3D_RUNTIME_ACTIONS as readonly string[]).includes(action)
}

export const PLAYABLE_LAYER_ACTIONS = [
  VIEW_ACTION,
  "update-setting",
  "show-layer",
  "hide-layer",
  "toggle-layer",
  "navigate-board",
  "open-url",
  "switch-state",
  "control-popup",
  "update-param",
  "select-marker",
  "deselect-marker",
  "switch-marker-view",
  "switch-camera",
  "camera-preset-flyto",
  "focus-object-view",
  "fly-to",
  ...TWIN_3D_RUNTIME_ACTIONS,
] as const

/** 山海鲸 v4.7.14 媒体专属触发事件（含旧项目兼容别名）。 */
export const MEDIA_INTERACTION_TRIGGERS = [
  "select",
  "unselect",
  "videoEnded",
  "carouselImageClick",
  "carouselImageShow",
  "audioNodeReached",
  // 向后兼容旧项目触发器别名
  "mediaPlay",
  "mediaPause",
  "mediaEnded",
  "pageChange",
  "componentSelected",
  "componentUnselected",
] as const
export type MediaInteractionTrigger = (typeof MEDIA_INTERACTION_TRIGGERS)[number]

/** 山海鲸 v4.7.14 媒体组件自定义动作（保留旧枚举兼容运行时分发）。 */
export const MEDIA_INTERACTION_ACTIONS = [
  "seekTimeMedia",
  "pauseMedia",
  "playMedia",
  "stopMedia",
  "switchCarouselImage",
  // 向后兼容旧项目动作枚举
  "togglePlayMedia",
  "restartMedia",
  "muteMedia",
  "unmuteMedia",
  "prevMedia",
  "nextMedia",
  "gotoMedia",
] as const
export type MediaInteractionAction = (typeof MEDIA_INTERACTION_ACTIONS)[number]

export function isMediaInteractionAction(action: string): action is MediaInteractionAction {
  return (MEDIA_INTERACTION_ACTIONS as readonly string[]).includes(action)
}

/** 媒体动作 → 解码器命令 JSON（兼容直接动作名与 widget-custom 结构化载荷）。 */
export function mediaActionCommand(action: MediaInteractionAction, payload: string | undefined): string {
  const numeric = Number(payload)
  const index = Math.max(0, Math.trunc(Number.isFinite(numeric) ? numeric : 0))
  switch (action) {
    case "seekTimeMedia": {
      let sec = Number.isFinite(numeric) ? numeric : 0
      if (payload && payload.trim().startsWith("{")) {
        try {
          const parsed = JSON.parse(payload) as { value?: unknown; timeSec?: unknown; sec?: unknown }
          const raw = parsed.value ?? parsed.timeSec ?? parsed.sec
          const n = Number(raw)
          if (Number.isFinite(n)) sec = n
        } catch {
          // fallback to numeric
        }
      }
      return JSON.stringify({ cmd: "seekSec", value: Math.max(0, sec) })
    }
    case "playMedia": return '{"cmd":"play"}'
    case "pauseMedia": return '{"cmd":"pause"}'
    case "stopMedia": return '{"cmd":"stop"}'
    case "switchCarouselImage": {
      const trimmed = payload?.trim() ?? ""
      if (trimmed.startsWith("{")) {
        try {
          const parsed = JSON.parse(trimmed) as { value?: unknown; index?: unknown; direction?: unknown }
          const val = parsed.value ?? parsed.direction ?? parsed.index ?? 0
          return JSON.stringify({ cmd: "switchSlide", value: val })
        } catch {
          // fall through
        }
      }
      if (trimmed === "prev" || trimmed === "next") {
        return JSON.stringify({ cmd: "switchSlide", value: trimmed })
      }
      const targetIndex = Number(trimmed)
      return JSON.stringify({ cmd: "switchSlide", value: Number.isFinite(targetIndex) ? Math.max(0, Math.trunc(targetIndex)) : 0 })
    }
    case "togglePlayMedia": return '{"cmd":"toggle"}'
    case "restartMedia": return '{"cmd":"restart"}'
    case "muteMedia": return '{"cmd":"mute"}'
    case "unmuteMedia": return '{"cmd":"unmute"}'
    case "prevMedia": return '{"cmd":"prev"}'
    case "nextMedia": return '{"cmd":"next"}'
    case "gotoMedia": return `{"cmd":"goto","index":${index}}`
  }
}

/** 解析 `widget-custom` 动作载荷中的媒体自定义动作命令。 */
export function parseWidgetCustomMediaCommand(actionPayload: string | undefined): {
  mediaAction: MediaInteractionAction
  value?: string
} | null {
  const raw = actionPayload?.trim()
  if (!raw) return null
  if (raw.startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as { mediaAction?: unknown; action?: unknown; value?: unknown }
      const candidate = typeof parsed.mediaAction === "string"
        ? parsed.mediaAction
        : typeof parsed.action === "string"
          ? parsed.action
          : ""
      if (isMediaInteractionAction(candidate)) {
        return {
          mediaAction: candidate,
          value: parsed.value !== undefined && parsed.value !== null ? String(parsed.value) : undefined,
        }
      }
    } catch {
      return null
    }
    return null
  }
  if (isMediaInteractionAction(raw)) {
    return { mediaAction: raw }
  }
  return null
}

/**
 * 媒体二次开发 Lua 5.4 代码示例（山海鲸 `调用代码示例` 同款语义）。
 */
export function mediaCodeSnippets(layerId: string, kind: string): { title: string; code: string }[] {
  const id = JSON.stringify(layerId)
  const elExpr = `local el = self.project:get_element_by_id(${id})`
  const snippets: { title: string; code: string }[] = []
  const paged = kind === "carousel" || kind === "carouselVideo" || kind === "pdf"
  const stream = kind === "video" || kind === "monitor" || kind === "carouselVideo" || kind === "audio"
  if (kind === "image") {
    snippets.push(
      { title: "读取图片地址", code: `${elExpr}\nlocal src = el and el:get_prop("media.srcs.0")` },
      { title: "切换选中态", code: `${elExpr}\nif el then el:emit("toggleMedia") end` },
    )
    return snippets
  }
  if (paged) {
    snippets.push(
      { title: "跳转到指定项/页", code: `${elExpr}\nif el then el:emit("gotoMedia", { index = 0 }) end` },
      { title: "切换下一项/页", code: `${elExpr}\nif el then el:emit("nextMedia") end` },
      { title: "切换上一项/页", code: `${elExpr}\nif el then el:emit("prevMedia") end` },
    )
  }
  if (stream) {
    snippets.push(
      { title: "播放媒体", code: `${elExpr}\nif el then el:emit("playMedia") end` },
      { title: "暂停媒体", code: `${elExpr}\nif el then el:emit("pauseMedia") end` },
      { title: "切换播放/暂停", code: `${elExpr}\nif el then el:emit("togglePlayMedia") end` },
      { title: "重新开始播放", code: `${elExpr}\nif el then el:emit("restartMedia") end` },
      {
        title: "静音 / 取消静音",
        code: `${elExpr}\nif el then el:emit("muteMedia"); el:emit("unmuteMedia") end`,
      },
    )
  }
  return snippets
}

export const MEDIA_ACTION_LABELS: Record<MediaInteractionAction, string> = {
  seekTimeMedia: "改变当前播放时刻",
  pauseMedia: "暂停播放",
  playMedia: "开始播放",
  stopMedia: "停止播放",
  switchCarouselImage: "切换轮播图片",
  togglePlayMedia: "切换播放/暂停",
  restartMedia: "重新开始播放",
  muteMedia: "静音媒体",
  unmuteMedia: "取消静音",
  prevMedia: "切换上一项/页",
  nextMedia: "切换下一项/页",
  gotoMedia: "跳转到指定项/页",
}

const FIELD_LABELS: Record<InteractionTextField, string> = {
  content: "文本内容",
  title: "标题",
  subtitle: "副标题",
  value: "数值",
  unit: "单位",
  trend: "变化幅度",
}

export function interactionTextFields(layer: Pick<Cuboid, "category" | "presetId"> | undefined) {
  if (layer?.category !== "text") return []
  const kind = textPresetForLayer(layer)?.kind
  let fields: InteractionTextField[] = []
  if (kind === "single" || kind === "multiline" || layer.presetId === "text-marquee") fields = ["content"]
  else if (kind === "change" || layer.presetId === "text-kpi") fields = ["title", "value", "unit", "trend"]
  else if (kind === "metric" || kind === "flip") fields = ["title", "value", "unit"]
  else if (kind === "table" || kind === "tableIndex" || kind === "report" || kind === "wordCloud") fields = ["title"]
  else if (layer.presetId === "text-title") fields = ["title", "subtitle"]
  return fields.map((field) => ({ value: field, label: FIELD_LABELS[field] }))
}

export function interactionUrl(value: string | undefined): URL | null {
  try {
    const url = new URL(value?.trim() ?? "")
    return url.protocol === "https:" || url.protocol === "http:" ? url : null
  } catch {
    return null
  }
}

export function pointerInteractionTrigger(kind: string) {
  return POINTER_INTERACTION_TRIGGERS.find((trigger) => kind === `layer-${trigger}`)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

export function twinInteractionRuleToLayerRule(
  rule: TwinInteractionRule,
  slotLayerId?: string,
  twinNodes?: readonly TwinSceneNode[],
  twinCameras?: readonly TwinCameraDef[],
): InteractionRule {
  const rawNodeId = rule.targetNodeId?.trim() ?? ""
  const hasConcreteNodeId = Boolean(
    rawNodeId && rawNodeId !== "__scene__" && rawNodeId !== "__all__" && rawNodeId !== "*",
  )
  const rawTarget = (rule.target ?? "").trim()
  const rawPayload = (rule.actionPayload ?? "").trim()
  const cleanSlotId =
    slotLayerId && slotLayerId !== "__scene__" && slotLayerId !== "__board__"
      ? slotLayerId
      : undefined

  let resolvedTarget = rule.target
  if (rule.action === VIEW_ACTION) {
    resolvedTarget = cleanSlotId || rawTarget
  } else if ((isVisibilityAction(rule.action) || isObjectEffect(rule.action)) && !rawTarget.includes("::")) {
    const localId = rawTarget === "__self__" && hasConcreteNodeId ? rawNodeId : rawTarget
    if (localId && twinNodes?.some(node => node.id === localId)) {
      resolvedTarget = cleanSlotId ? `${cleanSlotId}::${localId}` : localId
    }
  } else if (rule.action === "switch-state" && (!rawTarget || rawTarget === "__self__")) {
    if (hasConcreteNodeId) {
      resolvedTarget = cleanSlotId ? `${cleanSlotId}::${rawNodeId}` : rawNodeId
    } else {
      resolvedTarget = cleanSlotId || "__scene__"
    }
  } else if (
    rule.action === "select-marker" ||
    rule.action === "deselect-marker" ||
    rule.action === "switch-marker-view"
  ) {
    if (!rawTarget.includes("::")) {
      if (cleanSlotId) {
        if (!rawTarget || rawTarget === "__self__" || rawTarget === "__board__") {
          if (rawPayload && !rawPayload.startsWith("{")) {
            resolvedTarget = `${cleanSlotId}::${rawPayload}`
          } else if (!rawPayload && rule.action !== "deselect-marker" && hasConcreteNodeId) {
            resolvedTarget = `${cleanSlotId}::${rawNodeId}`
          } else {
            resolvedTarget = `${cleanSlotId}::`
          }
        } else {
          resolvedTarget = `${cleanSlotId}::${rawTarget}`
        }
      } else if (rawTarget === "__self__") {
        if (rawPayload) {
          resolvedTarget = "__board__"
        } else if (rule.action !== "deselect-marker" && hasConcreteNodeId) {
          resolvedTarget = rawNodeId
        } else {
          resolvedTarget = "__board__"
        }
      }
    }
  } else if (rule.action === "fly-to") {
    if (!rawTarget.includes("::")) {
      if (!rawTarget || rawTarget === "__self__" || rawTarget === "__board__" || rawTarget === "__scene__") {
        if (hasConcreteNodeId) {
          resolvedTarget = rawNodeId
        }
      } else {
        const matchedCam = twinCameras?.find((c) => c.id === rawTarget)
        if (matchedCam) {
          const matchedPreset =
            rawPayload && matchedCam.presets?.some((p) => p.id === rawPayload) ? rawPayload : ""
          resolvedTarget = matchedPreset ? `${matchedCam.id}::${matchedPreset}` : `${matchedCam.id}::`
        } else if (twinCameras) {
          const ownerCam = twinCameras.find((c) => c.presets?.some((p) => p.id === rawTarget))
          if (ownerCam) {
            resolvedTarget = `${ownerCam.id}::${rawTarget}`
          }
        }
      }
    }
  } else if (rule.action === "focus-object-view") {
    if (!rawTarget.includes("::")) {
      if (!rawTarget || rawTarget === "__self__" || rawTarget === "__board__" || rawTarget === "__scene__") {
        resolvedTarget = hasConcreteNodeId
          ? cleanSlotId
            ? `${cleanSlotId}::${rawNodeId}`
            : rawNodeId
          : cleanSlotId
            ? `${cleanSlotId}::`
            : "__self__"
      } else if (cleanSlotId) {
        resolvedTarget = `${cleanSlotId}::${rawTarget}`
      }
    }
  } else if (rule.action === "control-popup" && (!rawTarget || rawTarget === "__self__")) {
    if (hasConcreteNodeId) {
      const matchedNode = twinNodes?.find((n) => n.id === rawNodeId)
      const nodePanelUid =
        matchedNode?.popup?.panelUid?.trim() ||
        (isPlainRecord(matchedNode?.props)
          ? String(matchedNode.props["mark-panel-uid"] ?? matchedNode.props["panel-uid"] ?? "").trim()
          : "")
      if (nodePanelUid) {
        resolvedTarget = nodePanelUid
      }
    }
  }

  const resolvedTargetStateId =
    rule.targetStateId ||
    (rule.action === "switch-state" && rawPayload ? rawPayload : undefined)

  return {
    id: rule.id,
    ...(rule.name ? { name: rule.name } : {}),
    enabled: rule.enabled,
    trigger: rule.trigger,
    ...(rule.dataConditionId ? { dataConditionId: rule.dataConditionId } : {}),
    ...(rule.eventName ? { eventName: rule.eventName } : {}),
    action: rule.action,
    target: resolvedTarget,
    ...(resolvedTargetStateId ? { targetStateId: resolvedTargetStateId } : {}),
    order: rule.order === "sequential" ? "sequential" : "parallel",
    delayMs: rule.delayMs ?? 0,
    ...(rule.actionPayload ? { actionPayload: rule.actionPayload } : {}),
    ...(typeof rule.triggerThreshold === "number" && Number.isFinite(rule.triggerThreshold)
      ? { triggerThreshold: rule.triggerThreshold }
      : {}),
  }
}

export function cloneLayerInteractions(rules: InteractionRule[] | undefined, clonedIds: ReadonlyMap<string, string>) {
  return rules?.map((rule) => ({
    ...rule,
    target: rule.action === "navigate-board" ? rule.target : clonedIds.get(rule.target) ??
      (rule.target?.includes("::") && (isVisibilityAction(rule.action) || isObjectEffect(rule.action))
        ? rule.target.replace(/^[^:]+(?=::)/, slot => clonedIds.get(slot) ?? slot) : rule.target),
  }))
}

type LayerPatch = {
  hidden?: boolean
  opacity?: number
  panelBackground?: string | null
  fontSize?: number
  borderColor?: string | null
  borderWidth?: number
  borderRadius?: number
  rotation?: number
  widgetConfig?: WidgetConfig
  racingPlayRevision?: number
  nodeOverrides?: Map<string, Partial<TwinSceneNode>>
}

function patchedNodes(nodes: TwinSceneNode[], patch: LayerPatch) {
  if (!patch.nodeOverrides?.size) return nodes
  return nodes.map(node => {
    const changes = patch.nodeOverrides?.get(node.id)
    if (!changes) return node
    return { ...node, ...changes, ...(changes.props && { props: { ...node.props, ...changes.props } }) }
  })
}

// Keep only fields the interaction changed. Rows, labels and materials from later
// data refreshes must flow through even after switching views or hiding a node.
function patchNodes(patch: LayerPatch, before: TwinSceneNode[], after: TwinSceneNode[]): LayerPatch {
  const nodeOverrides = new Map(patch.nodeOverrides)
  for (const [index, node] of after.entries()) {
    const base = before[index]
    if (node === base || !base || base.id !== node.id) continue
    const previous = nodeOverrides.get(node.id)
    const changes = Object.fromEntries(Object.entries(node).filter(([key, value]) =>
      key !== "props" && value !== base[key as keyof TwinSceneNode]))
    const props = Object.fromEntries(Object.entries(node.props ?? {}).filter(([key, value]) =>
      value !== base.props?.[key]))
    nodeOverrides.set(node.id, { ...previous, ...changes,
      ...(Object.keys(props).length > 0 && { props: { ...previous?.props, ...props } }) })
  }
  return { ...patch, nodeOverrides }
}

function isRacingChart(layer: Cuboid) {
  const options = layer.chart?.data.chart
  return options && typeof options === "object" && "variant" in options && options.variant === "dynamicBar"
}
export type InteractionEffect =
  | { type: "board"; id: string }
  | { type: "url"; url: URL; samePage: boolean }
  | { type: "media"; targetId: string; command: string }
  | { type: "selectMarker"; slotId: string; markerId: string }
  | { type: "deselectMarker"; slotId: string; markerId: string }
  | { type: "switchMarkerView"; slotId: string; markerId: string; durationSec?: number }
  | {
      type: "switchCamera"
      cameraId: string
      presetId?: string
      durationSec?: number
      easing?: string
    }
  | { type: "focusObjectView"; slotId: string; nodeId: string; durationSec?: number }
  | { type: "switchNodeState"; slotId: string; nodeId: string; stateName: string }
  | { type: "controlPopup"; targetId: string; payload?: string }
  | { type: "updateParam"; key: string; value: string }
  | { type: "twin3dFx"; action: Twin3dFxAction; slotId: string; nodeId: string; payload?: string }
  | { type: "emitEvent"; targetId: string; eventName: string; payload?: string; implicitSelf?: boolean }
  | { type: "refreshData"; targetId: string }
  | { type: "fullscreen"; mode: string }
  | { type: "controlCarousel"; targetId?: string; payload?: string }
  | { type: "guestLogout" }
  | { type: "payloadWrite"; key: string; value: string }
  | { type: "clearPayload"; key: string }
  | { type: "runScript"; targetId: string; payload?: string }
  | { type: "noop"; sourceId: string; event: ChartElementEventPayload }
  | { type: "controlCustom"; targetId: string; command: string; payload?: string }

export function parseMarkerActionTarget(
  rule: Pick<InteractionRule, "target" | "actionPayload">,
  sourceId: string,
  fallbackMarkerId = "",
): { slotId: string; markerId: string; durationSec?: number } {
  const rawTarget = (rule.target ?? "").trim()
  const rawPayload = (rule.actionPayload ?? "").trim()
  let slotId = ""
  let markerId = ""
  let durationSec: number | undefined

  if (rawPayload.startsWith("{")) {
    try {
      const parsed = JSON.parse(rawPayload) as Record<string, unknown>
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (typeof parsed.slotId === "string") slotId = parsed.slotId.trim()
        if (typeof parsed.markerId === "string") markerId = parsed.markerId.trim()
        if (parsed.switchMode === "instant") {
          durationSec = 0
        } else if (
          typeof parsed.durationSec === "number" &&
          Number.isFinite(parsed.durationSec)
        ) {
          durationSec = parsed.durationSec
        }
      }
    } catch {
      // fall through to string parsing
    }
  }

  const sepIdx = rawTarget.indexOf("::")
  if (sepIdx >= 0) {
    const tSlot = rawTarget.slice(0, sepIdx).trim()
    const tMarker = rawTarget.slice(sepIdx + 2).trim()
    if (!slotId) slotId = tSlot === "__self__" ? sourceId : tSlot === "__board__" ? "" : tSlot
    if (!markerId) markerId = tMarker
  }

  if (!markerId && sepIdx < 0 && !rawPayload.startsWith("{")) {
    if (rawPayload) {
      if (!slotId) {
        slotId = rawTarget === "__self__" ? sourceId : rawTarget === "__board__" ? "" : rawTarget
      }
      markerId = rawPayload
    } else if (rawTarget && rawTarget !== "__self__" && rawTarget !== "__board__") {
      markerId = rawTarget
    }
  } else if (!markerId && rawPayload && !rawPayload.startsWith("{")) {
    markerId = rawPayload
  }

  if (!slotId && rawTarget === "__self__") {
    slotId = sourceId
  }
  if (!markerId && fallbackMarkerId) {
    markerId = fallbackMarkerId
  }
  return { slotId, markerId, ...(durationSec !== undefined ? { durationSec } : {}) }
}

export function parseCameraActionTarget(
  rule: Pick<InteractionRule, "target" | "actionPayload">,
): { cameraId: string; presetId?: string; durationSec?: number; easing?: string } {
  const rawTarget = (rule.target ?? "").trim()
  const rawPayload = (rule.actionPayload ?? "").trim()
  let cameraId = ""
  let presetId: string | undefined
  let durationSec: number | undefined
  let easing: string | undefined

  if (rawPayload.startsWith("{")) {
    try {
      const parsed = JSON.parse(rawPayload) as Record<string, unknown>
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (typeof parsed.cameraId === "string") cameraId = parsed.cameraId.trim()
        if (typeof parsed.presetId === "string" && parsed.presetId.trim()) {
          presetId = parsed.presetId.trim()
        }
        if (typeof parsed.durationSec === "number" && Number.isFinite(parsed.durationSec)) {
          durationSec = parsed.durationSec
        }
        if (typeof parsed.easing === "string" && parsed.easing.trim()) {
          easing = parsed.easing.trim()
        }
      }
    } catch {
      // fall through to string parsing
    }
  }

  const sepIdx = rawTarget.indexOf("::")
  if (sepIdx >= 0) {
    if (!cameraId) cameraId = rawTarget.slice(0, sepIdx).trim()
    if (!presetId) {
      const p = rawTarget.slice(sepIdx + 2).trim()
      if (p) presetId = p
    }
  } else {
    if (!cameraId && rawTarget && rawTarget !== "__self__" && rawTarget !== "__board__") {
      cameraId = rawTarget
    }
    if (!presetId && rawPayload && !rawPayload.startsWith("{")) {
      presetId = rawPayload
    }
  }

  return {
    cameraId,
    ...(presetId ? { presetId } : {}),
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(easing ? { easing } : {}),
  }
}

export function computeObjectFocusCameraPose(
  node: Pick<TwinSceneNode, "position" | "scale">,
  currentPose?: TwinCameraDef["pose"],
): { position: TwinVector3; target: TwinVector3 } {
  const target: TwinVector3 = node.position
    ? [node.position[0], node.position[1], node.position[2]]
    : [0, 0, 0]
  const scale = node.scale ?? [1, 1, 1]
  const maxExtent = Math.max(
    1,
    Math.abs(scale[0] ?? 1),
    Math.abs(scale[1] ?? 1),
    Math.abs(scale[2] ?? 1),
  )
  const curPos = currentPose?.position ?? [11, 8.5, 13]
  const curTgt = currentPose?.target ?? [0, 0.7, 0]
  const dx = curPos[0] - curTgt[0]
  const dy = curPos[1] - curTgt[1]
  const dz = curPos[2] - curTgt[2]
  const curDist = Math.hypot(dx, dy, dz)
  const invLen = curDist > 1e-4 ? 1 / curDist : 0
  const dir: TwinVector3 =
    invLen > 0
      ? [dx * invLen, dy * invLen, dz * invLen]
      : [0.57735, 0.44721, 0.68199]
  const baseDist =
    Number.isFinite(curDist) && curDist > 0.1
      ? Math.min(45, Math.max(8, curDist))
      : 18
  const focusDist = Math.min(200, Math.max(6, maxExtent * 3, baseDist))
  return {
    position: [
      Number((target[0] + dir[0] * focusDist).toFixed(3)),
      Number((target[1] + dir[1] * focusDist).toFixed(3)),
      Number((target[2] + dir[2] * focusDist).toFixed(3)),
    ],
    target,
  }
}

export function parseFocusObjectActionTarget(
  rule: Pick<InteractionRule, "target" | "actionPayload">,
  sourceId: string,
): { slotId: string; nodeId: string; durationSec?: number } {
  const rawTarget = (rule.target ?? "").trim()
  const rawPayload = (rule.actionPayload ?? "").trim()
  let slotId = ""
  let nodeId = ""
  let durationSec: number | undefined

  if (rawPayload.startsWith("{")) {
    try {
      const parsed = JSON.parse(rawPayload) as Record<string, unknown>
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (typeof parsed.slotId === "string") slotId = parsed.slotId.trim()
        if (typeof parsed.nodeId === "string" && parsed.nodeId.trim()) {
          nodeId = parsed.nodeId.trim()
        }
        if (typeof parsed.durationSec === "number" && Number.isFinite(parsed.durationSec)) {
          durationSec = Math.max(0, parsed.durationSec)
        }
      }
    } catch {
      // fall through
    }
  }

  if (rawTarget.includes("::")) {
    const sepIdx = rawTarget.indexOf("::")
    const lhs = rawTarget.slice(0, sepIdx).trim()
    const rhs = rawTarget.slice(sepIdx + 2).trim()
    if (!slotId) {
      slotId =
        lhs === "__self__"
          ? sourceId
          : lhs === "__board__" || lhs === "__scene__"
            ? ""
            : lhs
    }
    if (!nodeId && rhs) {
      nodeId = rhs === "__self__" ? sourceId : rhs
    }
  } else if (!nodeId && rawTarget && rawTarget !== "__board__" && rawTarget !== "__scene__") {
    nodeId = rawTarget === "__self__" ? sourceId : rawTarget
  }

  if (nodeId === "__self__" || !nodeId) {
    nodeId = sourceId
  }
  if (durationSec === undefined && rawPayload && !rawPayload.startsWith("{")) {
    durationSec = parseFlyToDurationSec(rawPayload, 0.8)
  }

  return {
    slotId,
    nodeId,
    ...(durationSec !== undefined ? { durationSec } : {}),
  }
}

export type ParsedFlyToActionTarget =
  | {
      kind: "camera"
      cameraId: string
      presetId?: string
      durationSec: number
    }
  | {
      kind: "marker"
      slotId: string
      markerId: string
      durationSec: number
    }

export function parseFlyToDurationSec(actionPayload?: string, defaultSec = 0.6): number {
  const raw = (actionPayload ?? "").trim()
  if (!raw) return defaultSec

  const kvRegex = /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([^\s,;&]+)/g
  let match: RegExpExecArray | null
  while ((match = kvRegex.exec(raw)) !== null) {
    const key = match[1]!.toLowerCase()
    const val = match[2]!
    if (key === "durationms" || key === "ms") {
      const ms = Number(val)
      if (Number.isFinite(ms) && ms >= 0) return ms / 1000
    } else if (
      key === "durationsec" ||
      key === "duration_sec" ||
      key === "duration" ||
      key === "sec" ||
      key === "s"
    ) {
      const sec = Number(val)
      if (Number.isFinite(sec) && sec >= 0) return sec
    }
  }

  const plainMatch = raw.match(/^([+-]?\d+(?:\.\d+)?)\s*(ms|s|sec)?$/i)
  if (plainMatch) {
    const num = Number(plainMatch[1])
    const unit = plainMatch[2]?.toLowerCase()
    if (Number.isFinite(num)) {
      if (unit === "ms") {
        if (num >= 0) return num / 1000
      } else if (unit === "s" || unit === "sec") {
        if (num >= 0) return num
      } else if (num > 0) {
        return num >= 20 ? num / 1000 : num
      }
    }
  }

  return defaultSec
}

export function parseFlyToActionTarget(
  rule: Pick<InteractionRule, "target" | "actionPayload">,
  options?: {
    slotId?: string
    fallbackMarkerId?: string
    twinCameras?: readonly TwinCameraDef[]
    twinNodes?: readonly TwinSceneNode[]
    resolveSlotLayer?: (id: string) => boolean
  },
): ParsedFlyToActionTarget {
  const rawTarget = (rule.target ?? "").trim()
  const rawPayload = (rule.actionPayload ?? "").trim()
  const durationSec = parseFlyToDurationSec(rawPayload, 0.6)

  let payloadCameraId = ""
  let payloadPresetId = ""
  let payloadSlotId = ""
  let payloadMarkerId = ""
  const kvRegex = /([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*([^\s,;&]+)/g
  let kvMatch: RegExpExecArray | null
  while ((kvMatch = kvRegex.exec(rawPayload)) !== null) {
    const key = kvMatch[1]!.toLowerCase()
    const val = kvMatch[2]!.trim()
    if (!val) continue
    if (key === "cameraid" || key === "camid") payloadCameraId = val
    else if (key === "presetid" || key === "preset") payloadPresetId = val
    else if (key === "slotid") payloadSlotId = val
    else if (key === "markerid") payloadMarkerId = val
  }

  const isSentinel = (v: string) =>
    !v || v === "__self__" || v === "__board__" || v === "__scene__"

  const sepIdx = rawTarget.indexOf("::")
  if (sepIdx >= 0) {
    const lhs = rawTarget.slice(0, sepIdx).trim()
    const rhs = rawTarget.slice(sepIdx + 2).trim()
    const normLhs = isSentinel(lhs) ? "" : lhs
    const isKnownSlot = Boolean(normLhs && options?.resolveSlotLayer?.(normLhs))
    const matchesCam = Boolean(
      normLhs && options?.twinCameras?.some((c) => c.id === normLhs),
    )
    const matchesPreset = Boolean(
      rhs &&
        options?.twinCameras?.some(
          (c) => (!normLhs || c.id === normLhs) && c.presets?.some((p) => p.id === rhs),
        ),
    )
    if (isKnownSlot && !matchesCam && !matchesPreset) {
      return {
        kind: "marker",
        slotId: normLhs,
        markerId: rhs || payloadMarkerId || options?.fallbackMarkerId || "",
        durationSec,
      }
    }
    const cameraId = normLhs || payloadCameraId || ""
    const presetId = rhs || payloadPresetId || undefined
    return {
      kind: "camera",
      cameraId,
      ...(presetId ? { presetId } : {}),
      durationSec,
    }
  }

  if (rawTarget && options?.twinCameras) {
    const camMatch = options.twinCameras.find((c) => c.id === rawTarget)
    if (camMatch) {
      const preset =
        payloadPresetId ||
        (rawPayload && camMatch.presets?.some((p) => p.id === rawPayload) ? rawPayload : "")
      return {
        kind: "camera",
        cameraId: camMatch.id,
        ...(preset ? { presetId: preset } : {}),
        durationSec,
      }
    }
    for (const cam of options.twinCameras) {
      const presetMatch = cam.presets?.find((p) => p.id === rawTarget)
      if (presetMatch) {
        return {
          kind: "camera",
          cameraId: cam.id,
          presetId: presetMatch.id,
          durationSec,
        }
      }
    }
  }

  if (payloadCameraId || payloadPresetId) {
    return {
      kind: "camera",
      cameraId: payloadCameraId || (isSentinel(rawTarget) ? "" : rawTarget),
      ...(payloadPresetId ? { presetId: payloadPresetId } : {}),
      durationSec,
    }
  }

  const isKnownNode = Boolean(rawTarget && options?.twinNodes?.some((n) => n.id === rawTarget))
  if (
    !isKnownNode &&
    rawTarget &&
    /^(?:cam|camera|preset)-/i.test(rawTarget) &&
    !/-node$/i.test(rawTarget)
  ) {
    if (/^preset-/i.test(rawTarget)) {
      return {
        kind: "camera",
        cameraId: "",
        presetId: rawTarget,
        durationSec,
      }
    }
    return {
      kind: "camera",
      cameraId: rawTarget,
      durationSec,
    }
  }

  const markerId =
    payloadMarkerId || (!isSentinel(rawTarget) ? rawTarget : options?.fallbackMarkerId || "")
  const slotId = payloadSlotId || (options?.slotId ?? "")
  return {
    kind: "marker",
    slotId,
    markerId,
    durationSec,
  }
}

export type ParsedTwin3dFxActionTarget = {
  slotId: string
  nodeId: string
  mode?: "play" | "pause" | "toggle" | "restart"
  clip?: string
  frame?: number
  rawPayload: string
}

export function parseTwin3dFxActionTarget(
  rule: Pick<InteractionRule, "target" | "actionPayload">,
  sourceId = "",
): ParsedTwin3dFxActionTarget {
  const rawTarget = (rule.target ?? "").trim()
  const rawPayload = (rule.actionPayload ?? "").trim()
  let slotId = ""
  let nodeId = ""
  let mode: ParsedTwin3dFxActionTarget["mode"]
  let clip: string | undefined
  let frame: number | undefined

  if (rawPayload.startsWith("{")) {
    try {
      const parsed = JSON.parse(rawPayload) as Record<string, unknown>
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        if (typeof parsed.slotId === "string") slotId = parsed.slotId.trim()
        if (typeof parsed.nodeId === "string") nodeId = parsed.nodeId.trim()
        if (typeof parsed.mode === "string") {
          const m = parsed.mode.trim().toLowerCase()
          if (m === "play" || m === "pause" || m === "toggle" || m === "restart") {
            mode = m
          } else if (m === "stop") {
            mode = "pause"
          }
        }
        if (typeof parsed.playing === "boolean" && !mode) {
          mode = parsed.playing ? "play" : "pause"
        }
        if (typeof parsed.clip === "string" && parsed.clip.trim()) {
          clip = parsed.clip.trim()
        }
        if (typeof parsed.frame === "number" && Number.isFinite(parsed.frame)) {
          frame = parsed.frame
        } else if (typeof parsed.frame === "string" && parsed.frame.trim()) {
          const f = Number(parsed.frame.trim())
          if (Number.isFinite(f)) frame = f
        }
      }
    } catch {
      // fall through
    }
  } else if (rawPayload) {
    const lower = rawPayload.toLowerCase()
    if (lower === "play" || lower === "start") mode = "play"
    else if (lower === "pause" || lower === "stop") mode = "pause"
    else if (lower === "toggle") mode = "toggle"
    else if (lower === "restart" || lower === "replay") mode = "restart"
    else {
      const asNum = Number(rawPayload)
      if (Number.isFinite(asNum)) {
        frame = asNum
      } else {
        clip = rawPayload
      }
    }
  }

  if (rawTarget.includes("::")) {
    const sepIdx = rawTarget.indexOf("::")
    const lhs = rawTarget.slice(0, sepIdx).trim()
    const rhs = rawTarget.slice(sepIdx + 2).trim()
    if (!slotId) {
      slotId =
        lhs === "__self__"
          ? sourceId
          : lhs === "__board__" || lhs === "__scene__"
            ? ""
            : lhs
    }
    if (!nodeId) {
      nodeId = rhs === "__self__" ? sourceId : rhs
    }
  } else if (!nodeId && rawTarget && rawTarget !== "__board__" && rawTarget !== "__scene__") {
    nodeId = rawTarget === "__self__" ? sourceId : rawTarget
  }

  return {
    slotId,
    nodeId,
    ...(mode ? { mode } : {}),
    ...(clip ? { clip } : {}),
    ...(frame !== undefined ? { frame } : {}),
    rawPayload,
  }
}

function isWildcardTwinNodeTarget(nodeId: string): boolean {
  return !nodeId || nodeId === "__board__" || nodeId === "__scene__" || nodeId === "__all__" || nodeId === "*"
}

function nodeMatchesTwin3dFxTarget(
  node: TwinSceneNode,
  action: Twin3dFxAction,
  targetNodeId: string,
): boolean {
  const wildcard = isWildcardTwinNodeTarget(targetNodeId)
  const directMatch =
    !wildcard &&
    (node.id === targetNodeId ||
      node.name === targetNodeId ||
      node.props?.sourceLayerId === targetNodeId)

  switch (action) {
    case "enable-layer-animation":
    case "disable-layer-animation":
    case "recover-layer-animation":
      if (node.kind !== "layerAnimation") return false
      return (
        wildcard ||
        directMatch ||
        node.props?.targetBuildingId === targetNodeId ||
        node.props?.["target-building-id"] === targetNodeId
      )
    case "enable-boom-animation":
    case "disable-boom-animation":
      if (node.kind !== "explodeAnimation") return false
      return (
        wildcard ||
        directMatch ||
        node.props?.targetGroupId === targetNodeId ||
        node.props?.["target-group-id"] === targetNodeId
      )
    case "reset-particle":
      if (node.kind !== "particleSystem") return false
      return wildcard || directMatch || node.parentId === targetNodeId
    case "reset-physics": {
      const hasPhysics = Boolean(
        node.physics?.enabled ||
          node.props?.enablePhysics ||
          node.props?.["enable-physics"] ||
          node.props?.physicsEnabled,
      )
      if (wildcard) return hasPhysics
      return directMatch
    }
    case "shallow-water-start":
    case "shallow-water-pause":
    case "shallow-water-reset":
    case "shallow-water-capture-gis":
      if (node.kind !== "shallowWater") return false
      return wildcard || directMatch
    case "select-node":
    case "unselect-node":
    case "set-node-opacity":
    case "highlight-node":
      if (
        node.id === "__scene_meta__" ||
        node.id === "__sky_meta__" ||
        node.id.startsWith("__cam_meta_") ||
        node.props?.isBuiltinGroup === true
      ) {
        return false
      }
      return wildcard || directMatch
    case "animation-play":
    case "animation-go-frame": {
      const isAnimNode =
        node.kind === "pathAnimation" ||
        node.kind === "carouselAnimation" ||
        node.kind === "gltfModel" ||
        node.props?.kitPieceType === "animation" ||
        node.props?.kitPieceType === "animation-player"
      if (!isAnimNode) return false
      if (wildcard) return true
      return (
        directMatch ||
        node.parentId === targetNodeId ||
        node.props?.targetNodeId === targetNodeId ||
        node.props?.["target-id"] === targetNodeId
      )
    }
  }
}

export function applyTwin3dFxActionToNodes(
  nodes: readonly TwinSceneNode[] | undefined,
  action: Twin3dFxAction,
  targetNodeId: string,
  parsed: ParsedTwin3dFxActionTarget,
): { nodes: TwinSceneNode[]; changed: boolean; matchedIds: string[] } {
  if (!nodes || nodes.length === 0) {
    return { nodes: [], changed: false, matchedIds: [] }
  }
  const matchedIds: string[] = []
  const exactId = isObjectEffect(action) && !isWildcardTwinNodeTarget(targetNodeId) &&
    nodes.some(node => node.id === targetNodeId)
  const nextNodes = nodes.map((node) => {
    if ((exactId && node.id !== targetNodeId) || !nodeMatchesTwin3dFxTarget(node, action, targetNodeId)) {
      return node
    }
    matchedIds.push(node.id)
    const prevProps = node.props ?? {}
    const nextRev = (Number(prevProps.fxTriggerRevision ?? 0) || 0) + 1

    switch (action) {
      case "enable-layer-animation":
        return {
          ...node,
          visible: true,
          props: {
            ...prevProps,
            enable: true,
            expanded: true,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "disable-layer-animation":
        return {
          ...node,
          props: {
            ...prevProps,
            enable: false,
            expanded: false,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "recover-layer-animation":
        return {
          ...node,
          visible: true,
          props: {
            ...prevProps,
            enable: true,
            expanded: false,
            selectedFloorIndex: -1,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "enable-boom-animation":
        return {
          ...node,
          visible: true,
          props: {
            ...prevProps,
            enable: true,
            exploded: true,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "disable-boom-animation":
        return {
          ...node,
          visible: true,
          props: {
            ...prevProps,
            enable: false,
            exploded: false,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "animation-play": {
        const currentPlaying =
          prevProps["play-animation"] !== false &&
          prevProps.playing !== false &&
          prevProps.autoPlay !== false
        const nextPlaying =
          parsed.mode === "pause"
            ? false
            : parsed.mode === "toggle"
              ? !currentPlaying
              : true
        let extraPlayProps: Record<string, unknown> = {}
        if (typeof parsed.rawPayload === "string" && parsed.rawPayload.trim().startsWith("{")) {
          try {
            const pObj = JSON.parse(parsed.rawPayload) as Record<string, unknown>
            if (typeof pObj.loop === "boolean") extraPlayProps.loop = pObj.loop
            if (typeof pObj.speed === "number" && Number.isFinite(pObj.speed)) {
              extraPlayProps.speed = pObj.speed
            }
          } catch {
            // ignore non-JSON payload
          }
        }
        return {
          ...node,
          visible: true,
          props: {
            ...prevProps,
            ...extraPlayProps,
            enable: true,
            playing: nextPlaying,
            autoPlay: nextPlaying,
            "play-animation": nextPlaying,
            ...(parsed.clip
              ? {
                  "animation-name": parsed.clip,
                  activeClip: parsed.clip,
                  clipName: parsed.clip,
                }
              : {}),
            ...(parsed.mode === "restart"
              ? { "animation-go-frame": 0, animationGoFrame: 0, goFrame: 0, seekFrame: 0 }
              : {}),
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      }
      case "animation-go-frame": {
        const frame = Math.max(0, Number.isFinite(parsed.frame) ? Number(parsed.frame) : 0)
        return {
          ...node,
          visible: true,
          props: {
            ...prevProps,
            "animation-go-frame": frame,
            animationGoFrame: frame,
            goFrame: frame,
            seekFrame: frame,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      }
      case "reset-particle":
        return {
          ...node,
          visible: true,
          props: {
            ...prevProps,
            enable: true,
            emitting: true,
            particleResetRevision: nextRev,
            fxResetRevision: nextRev,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "reset-physics":
        return {
          ...node,
          props: {
            ...prevProps,
            physicsResetRevision: nextRev,
            fxResetRevision: nextRev,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "shallow-water-start":
        return {
          ...node,
          props: {
            ...prevProps,
            running: true,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "shallow-water-pause":
        return {
          ...node,
          props: {
            ...prevProps,
            running: false,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "shallow-water-reset":
        return {
          ...node,
          props: {
            ...prevProps,
            running: true,
            resetTick: (Number(prevProps.resetTick ?? 0) || 0) + 1,
            updateCount: 0,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "shallow-water-capture-gis":
        return {
          ...node,
          props: {
            ...prevProps,
            gisDepthCaptured: true,
            gisDepthCapturedTick: (Number(prevProps.gisDepthCapturedTick ?? 0) || 0) + 1,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "select-node":
        return {
          ...node,
          selectable: true,
          highlightOnPick: true,
          props: {
            ...prevProps,
            selected: true,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "unselect-node":
        return {
          ...node,
          props: {
            ...prevProps,
            selected: false,
            highlighted: false,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      case "set-node-opacity": {
        const trimmed = parsed.rawPayload.trim()
        const rawNum = trimmed === "" ? 100 : Number(trimmed)
        const normalized = Number.isFinite(rawNum)
          ? rawNum > 0 && rawNum < 1
            ? Math.max(0, Math.min(1, rawNum))
            : Math.max(0, Math.min(1, rawNum / 100))
          : 1
        return {
          ...node,
          opacity: normalized,
          props: {
            ...prevProps,
            opacity: normalized,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      }
      case "highlight-node": {
        let color = node.highlightColor ?? "#ffff00"
        let highlighted = true
        const raw = parsed.rawPayload.trim()
        if (raw.startsWith("{")) {
          try {
            const obj = JSON.parse(raw) as Record<string, unknown>
            if (typeof obj.color === "string" && obj.color.trim()) color = obj.color.trim()
            if (typeof obj.enabled === "boolean") highlighted = obj.enabled
          } catch {
            // keep defaults
          }
        } else if (raw.startsWith("#")) {
          color = raw
        } else if (raw === "false" || raw === "off") {
          highlighted = false
        }
        return {
          ...node,
          highlightOnPick: highlighted,
          highlightColor: color,
          props: {
            ...prevProps,
            highlighted,
            highlightColor: color,
            "highlight-color": color,
            fxTriggerAction: action,
            fxTriggerRevision: nextRev,
          },
        }
      }
    }
  })

  return {
    nodes: matchedIds.length > 0 ? nextNodes : (nodes as TwinSceneNode[]),
    changed: matchedIds.length > 0,
    matchedIds,
  }
}

export function applyTwin3dFxActionToBoardScene<
  S extends {
    nodes?: TwinSceneNode[]
    cuboids?: Array<{ id?: string; twinScene?: { nodes?: TwinSceneNode[] } | null }>
  },
>(
  scene: S,
  action: Twin3dFxAction,
  rule: Pick<InteractionRule, "target" | "actionPayload">,
  sourceId = "",
): { scene: S; changed: boolean; slotId: string; matchedIds: string[] } {
  const parsed = parseTwin3dFxActionTarget(rule, sourceId)

  if (!parsed.slotId && Array.isArray(scene.nodes) && scene.nodes.length > 0) {
    const topRes = applyTwin3dFxActionToNodes(scene.nodes, action, parsed.nodeId, parsed)
    if (topRes.changed) {
      return {
        scene: { ...scene, nodes: topRes.nodes },
        changed: true,
        slotId: "",
        matchedIds: topRes.matchedIds,
      }
    }
  }

  const cuboids = scene.cuboids
  if (!Array.isArray(cuboids) || cuboids.length === 0) {
    return { scene, changed: false, slotId: parsed.slotId, matchedIds: [] }
  }

  // Note: if user selected the WhaleTwin layer ID itself as `rule.target` (without `::`), treat it as `slotId` + wildcard nodeId!
  let effectiveSlotId = parsed.slotId
  let effectiveNodeId = parsed.nodeId
  if (
    !effectiveSlotId &&
    effectiveNodeId &&
    cuboids.some((c) => c.id === effectiveNodeId && Boolean(c.twinScene))
  ) {
    effectiveSlotId = effectiveNodeId
    effectiveNodeId = "__all__"
  }

  if (isObjectEffect(action) && !isWildcardTwinNodeTarget(effectiveNodeId)) {
    const target = effectiveSlotId ? effectiveSlotId + "::" + effectiveNodeId : effectiveNodeId
    const hit = findInteractionNode(cuboids, target) ?? undefined
    const match = hit || findInteractionNode(cuboids, target, undefined, true)
    if (!match) return { scene, changed: false, slotId: effectiveSlotId, matchedIds: [] }
    effectiveSlotId = match.slotId
    effectiveNodeId = match.node.id
  }

  let matchedSlot = effectiveSlotId
  const allMatchedIds: string[] = []
  let anyChanged = false
  const nextCuboids = cuboids.map((layer) => {
    if (!layer.twinScene?.nodes?.length) return layer
    if (effectiveSlotId && layer.id !== effectiveSlotId) return layer
    if (!effectiveSlotId && anyChanged && !isWildcardTwinNodeTarget(effectiveNodeId)) {
      return layer
    }
    const subRes = applyTwin3dFxActionToNodes(
      layer.twinScene.nodes,
      action,
      effectiveNodeId,
      parsed,
    )
    if (!subRes.changed) return layer
    anyChanged = true
    if (!matchedSlot && layer.id) matchedSlot = layer.id
    allMatchedIds.push(...subRes.matchedIds)
    return {
      ...layer,
      twinScene: {
        ...layer.twinScene,
        nodes: subRes.nodes,
      },
    }
  })

  if (!anyChanged) {
    return { scene, changed: false, slotId: matchedSlot, matchedIds: [] }
  }
  return {
    scene: { ...scene, cuboids: nextCuboids },
    changed: true,
    slotId: matchedSlot,
    matchedIds: allMatchedIds,
  }
}

/** Holds playback overrides for one preview or published canvas. */
function mediaTriggerMatches(ruleTrigger: string, firedTrigger: string): boolean {
  if (ruleTrigger === firedTrigger) return true
  if (
    (ruleTrigger === "mediaEnded" && firedTrigger === "videoEnded") ||
    (ruleTrigger === "videoEnded" && firedTrigger === "mediaEnded")
  ) {
    return true
  }
  if (
    (ruleTrigger === "componentSelected" && firedTrigger === "select") ||
    (ruleTrigger === "select" && firedTrigger === "componentSelected")
  ) {
    return true
  }
  if (
    (ruleTrigger === "componentUnselected" && firedTrigger === "unselect") ||
    (ruleTrigger === "unselect" && firedTrigger === "componentUnselected")
  ) {
    return true
  }
  if (
    (ruleTrigger === "pageChange" && firedTrigger === "carouselImageShow") ||
    (ruleTrigger === "carouselImageShow" && firedTrigger === "pageChange")
  ) {
    return true
  }
  return false
}

export function ruleMatchesMediaTrigger(
  rule: InteractionRule,
  firedTrigger: string,
  detail?: Record<string, unknown>,
): boolean {
  if (!mediaTriggerMatches(rule.trigger, firedTrigger)) return false
  if (firedTrigger === "click" && rule.excludeTransparent === true && detail?.opaque === false) {
    return false
  }
  if (firedTrigger === "audioNodeReached" && rule.audioNodeName?.trim()) {
    const firedNodeName = typeof detail?.nodeName === "string" ? detail.nodeName.trim() : ""
    if (firedNodeName && firedNodeName !== rule.audioNodeName.trim()) {
      return false
    }
  }
  return true
}

export class LayerInteractions {
  private readonly patches = new Map<string, Map<string, LayerPatch>>()

  private applyBoard(board: TwinBoardInput): TwinBoardInput {
    const patches = this.patches.get(board.id)
    if (!patches?.size) return board
    const cuboids = (board.scene.cuboids ?? []).map((layer) => {
      const patch = layer.id ? patches.get(layer.id) : undefined
      if (!patch) return layer
      const { racingPlayRevision, nodeOverrides, ...overrides } = patch
      const chart = layer.chart
      const options = chart?.data.chart
      return {
        ...layer,
        ...overrides,
        ...(nodeOverrides && layer.twinScene
          ? { twinScene: { ...layer.twinScene, nodes: patchedNodes(layer.twinScene.nodes ?? [], patch) } }
          : {}),
        widgetConfig: { ...layer.widgetConfig, ...patch.widgetConfig },
        ...(racingPlayRevision && chart && options && typeof options === "object" ? {
          chart: { ...chart, data: { ...chart.data, chart: { ...options, playAnimation: true, racingPlayRevision } } },
        } : {}),
      }
    })
    return { ...board, scene: { ...board.scene, cuboids } }
  }

  apply(input: TwinDocumentInput): TwinDocumentInput {
    if (input.mode === "editor" || this.patches.size === 0) return input
    const activeBoard = this.applyBoard(input.activeBoard)
    const foreboard = input.foreboard && this.applyBoard(input.foreboard)
    const backboard = input.backboard && this.applyBoard(input.backboard)
    if (activeBoard === input.activeBoard && foreboard === input.foreboard && backboard === input.backboard) return input
    return { ...input, activeBoard, foreboard, backboard }
  }

  run(
    input: TwinDocumentInput,
    sourceId: string,
    trigger: string,
    testRule?: InteractionRule,
    ctx?: {
      event?: ChartElementEventPayload
      projectParams?: Record<string, string>
      detail?: Record<string, unknown>
    },
  ) {
    const result = { changed: false, effects: [] as InteractionEffect[] }
    if (input.mode === "editor") return result
    const board = [input.foreboard, input.activeBoard, input.backboard].find(
      (item) => item?.scene.cuboids?.some((layer) => layer.id === sourceId)
    )
    const source = board?.scene.cuboids?.find((layer) => layer.id === sourceId)
    if (!board || !source) return result
    const rules = testRule ? [testRule] : Array.isArray(source.interactions)
      ? source.interactions.filter(
          (rule) =>
            rule?.enabled === true &&
            ruleMatchesMediaTrigger(rule, trigger, ctx?.detail) &&
            !(trigger === "click" && Boolean(source.chart) && rule.chartClickObject === "element"),
        )
      : []
    if (!rules.length) return result

    const eventPayload: ChartElementEventPayload = ctx?.event ?? {
      layerId: sourceId,
      seriesIndex: 0,
      dataIndex: 0,
      category: source.name ?? sourceId,
    }
    const resolvePayload = (raw?: string): string => {
      if (typeof raw !== "string") return ""
      if (
        !raw.includes("{:") &&
        !raw.includes("{{") &&
        !/\{[A-Za-z_][\w-]*:[^{}\r\n]*\}/.test(raw)
      ) {
        return raw
      }
      return interpolateParamTemplate(raw, eventPayload, ctx?.projectParams)
    }

    for (const rule of rules) {
      if (rule.action === VIEW_ACTION) {
        const layers = board.scene.cuboids ?? []
        const view = sceneViewForRule(layers, rule)
        const slot = layers.find(layer => layer.id === rule.target)
        if (!view || !slot?.twinScene) continue
        const patches = this.patches.get(board.id) ?? new Map<string, LayerPatch>()
        const previous = patches.get(rule.target) ?? {}
        const nodes = patchedNodes(slot.twinScene.nodes ?? [], previous)
        patches.set(rule.target, patchNodes(previous, nodes, applyViewNodes(nodes, view)))
        const ids = new Set(layers.map(layer => layer.id))
        for (const panel of view.panels) {
          if (ids.has(panel.id)) patches.set(panel.id, { ...patches.get(panel.id), hidden: !panel.visible })
        }
        this.patches.set(board.id, patches)
        result.changed = true
        if (view.camera) result.effects.push({ type: "switchCamera", ...view.camera })
        continue
      }
      if (rule.action === "navigate-board" && typeof rule.target === "string" && rule.target) {
        result.effects.push({ type: "board", id: rule.target })
        continue
      }
      // 媒体自定义动作：支持直接动作名（兼容旧项目）及 widget-custom 结构化载荷
      if (isMediaInteractionAction(rule.action)) {
        const mediaTargetId = !rule.target || rule.target === "__self__" ? sourceId : rule.target
        if (board.scene.cuboids?.some((layer) => layer.id === mediaTargetId && layer.media)) {
          result.effects.push({
            type: "media",
            targetId: mediaTargetId,
            command: mediaActionCommand(rule.action, rule.actionPayload),
          })
        }
        continue
      }
      if (rule.action === "widget-custom") {
        const parsed = parseWidgetCustomMediaCommand(rule.actionPayload)
        if (parsed) {
          const mediaTargetId = !rule.target || rule.target === "__self__" ? sourceId : rule.target
          if (board.scene.cuboids?.some((layer) => layer.id === mediaTargetId && layer.media)) {
            result.effects.push({
              type: "media",
              targetId: mediaTargetId,
              command: mediaActionCommand(parsed.mediaAction, parsed.value),
            })
            continue
          }
        }
      }
      if (rule.action === "open-url") {
        const url = interactionUrl(rule.actionPayload)
        if (url && !testRule && (trigger === "click" || trigger === "dblclick")) {
          result.effects.push({ type: "url", url, samePage: input.mode === "published" && rule.openMode === "self" })
        }
        continue
      }
      if (isTwin3dFxAction(rule.action)) {
        const appliedBoard = this.applyBoard(board)
        const fxRes = applyTwin3dFxActionToBoardScene(
          appliedBoard.scene,
          rule.action,
          rule,
          sourceId,
        )
        const parsedFx = parseTwin3dFxActionTarget(rule, sourceId)
        if (!fxRes.changed && isObjectEffect(rule.action)) continue
        if (fxRes.changed && fxRes.slotId) {
          const patches = this.patches.get(board.id) ?? new Map<string, LayerPatch>()
          for (const [index, layer] of (fxRes.scene.cuboids ?? []).entries()) {
            const base = appliedBoard.scene.cuboids?.[index]
            if (!layer.id || layer === base || !layer.twinScene?.nodes || !base?.twinScene?.nodes) continue
            patches.set(layer.id, patchNodes(patches.get(layer.id) ?? {}, base.twinScene.nodes, layer.twinScene.nodes))
          }
          this.patches.set(board.id, patches)
          result.changed = true
        }
        result.effects.push({
          type: "twin3dFx",
          action: rule.action,
          slotId: fxRes.slotId || parsedFx.slotId,
          nodeId: parsedFx.nodeId,
          payload: rule.actionPayload,
        })
        continue
      }
      if (rule.action === "select-marker") {
        const { slotId, markerId } = parseMarkerActionTarget(rule, sourceId)
        if (markerId) result.effects.push({ type: "selectMarker", slotId, markerId })
        continue
      }
      if (rule.action === "deselect-marker") {
        const { slotId, markerId } = parseMarkerActionTarget(rule, sourceId)
        result.effects.push({ type: "deselectMarker", slotId, markerId })
        continue
      }
      if (rule.action === "switch-marker-view") {
        const { slotId, markerId, durationSec } = parseMarkerActionTarget(rule, sourceId)
        if (markerId) {
          result.effects.push({
            type: "switchMarkerView",
            slotId,
            markerId,
            ...(durationSec !== undefined ? { durationSec } : {}),
          })
        }
        continue
      }
      if (rule.action === "switch-camera" || rule.action === "camera-preset-flyto") {
        const cam = parseCameraActionTarget(rule)
        const durationSec =
          cam.durationSec ?? (rule.action === "camera-preset-flyto" && cam.presetId ? 1.2 : undefined)
        if (cam.cameraId || cam.presetId) {
          result.effects.push({
            type: "switchCamera",
            cameraId: cam.cameraId,
            ...(cam.presetId ? { presetId: cam.presetId } : {}),
            ...(durationSec !== undefined ? { durationSec } : {}),
            ...(cam.easing ? { easing: cam.easing } : {}),
          })
        }
        continue
      }
      if (rule.action === "focus-object-view") {
        const focus = parseFocusObjectActionTarget(rule, sourceId)
        if (focus.nodeId) {
          result.effects.push({ type: "focusObjectView", ...focus })
        }
        continue
      }
      if (rule.action === "fly-to") {
        const parsed = parseFlyToActionTarget(rule, {
          slotId: source.twinScene ? sourceId : "",
          twinCameras: source.twinScene?.cameras ?? board.scene.cameras,
          twinNodes: source.twinScene?.nodes ?? board.scene.nodes,
          resolveSlotLayer: (id) =>
            Boolean(board.scene.cuboids?.some((layer) => layer.id === id && Boolean(layer.twinScene))),
        })
        if (parsed.kind === "camera") {
          if (parsed.cameraId || parsed.presetId) {
            result.effects.push({
              type: "switchCamera",
              cameraId: parsed.cameraId,
              ...(parsed.presetId ? { presetId: parsed.presetId } : {}),
              durationSec: parsed.durationSec,
            })
          }
        } else if (parsed.markerId) {
          result.effects.push({
            type: "switchMarkerView",
            slotId: parsed.slotId,
            markerId: parsed.markerId,
            durationSec: parsed.durationSec,
          })
        }
        continue
      }
      if (rule.action === "update-param") {
        const raw = resolvePayload(rule.actionPayload).trim()
        const eqIdx = raw.indexOf("=")
        const trimmedTarget = (rule.target ?? "").trim()
        const hasConcreteTarget = Boolean(
          trimmedTarget && !["__self__", "__board__", "__scene__"].includes(trimmedTarget),
        )
        const key =
          eqIdx > 0
            ? raw.slice(0, eqIdx).trim()
            : hasConcreteTarget
              ? trimmedTarget
              : raw || rule.settingField || "selectedCategory"
        const value =
          eqIdx > 0
            ? raw.slice(eqIdx + 1).trim()
            : hasConcreteTarget
              ? raw || sourceId
              : sourceId
        if (key) result.effects.push({ type: "updateParam", key, value })
        continue
      }
      if (rule.action === "noop") {
        result.effects.push({ type: "noop", sourceId, event: eventPayload })
        continue
      }
      if (rule.action === "emit-event" || rule.action === "trigger-dev-event") {
        const implicitSelf = !rule.target || rule.target === "__self__"
        const targetId = implicitSelf ? sourceId : rule.target
        const resolved = resolvePayload(rule.actionPayload)
        const eventName = rule.eventName?.trim() || resolved.trim() || "custom"
        result.effects.push({
          type: "emitEvent",
          targetId,
          eventName,
          payload: resolved,
          ...(implicitSelf ? { implicitSelf: true } : {}),
        })
        continue
      }
      if (rule.action === "refresh-data") {
        const targetId = !rule.target || rule.target === "__self__" ? sourceId : rule.target
        result.effects.push({ type: "refreshData", targetId })
        continue
      }
      if (rule.action === "fullscreen-control") {
        result.effects.push({ type: "fullscreen", mode: resolvePayload(rule.actionPayload) || "toggle" })
        continue
      }
      if (rule.action === "control-carousel") {
        const rawTarget = (rule.target ?? "").trim()
        const sourceLayer = board.scene.cuboids?.find((l) => l.id === sourceId)
        const targetId =
          !rawTarget || rawTarget === "__self__"
            ? (sourceLayer?.chart ? sourceId : "__board__")
            : rawTarget
        result.effects.push({
          type: "controlCarousel",
          targetId,
          payload: resolvePayload(rule.actionPayload),
        })
        continue
      }
      if (rule.action === "guest-logout") {
        result.effects.push({ type: "guestLogout" })
        continue
      }
      if (rule.action === "payload-write") {
        const raw = resolvePayload(rule.actionPayload)
        const eqIdx = raw.indexOf("=")
        const key = eqIdx > 0 ? raw.slice(0, eqIdx).trim() : (rule.target && rule.target !== "__self__" ? rule.target : sourceId)
        const value = eqIdx > 0 ? raw.slice(eqIdx + 1).trim() : raw
        result.effects.push({ type: "payloadWrite", key, value })
        continue
      }
      if (rule.action === "clear-payload") {
        const key = resolvePayload(rule.actionPayload).trim() || (rule.target && rule.target !== "__self__" ? rule.target : sourceId)
        result.effects.push({ type: "clearPayload", key })
        continue
      }
      if (rule.action === "run-script") {
        const targetId = !rule.target || rule.target === "__self__" ? sourceId : rule.target
        result.effects.push({ type: "runScript", targetId, payload: resolvePayload(rule.actionPayload) })
        continue
      }
      if (typeof rule.action === "string" && rule.action.startsWith("control-custom:")) {
        const targetId = !rule.target || rule.target === "__self__" ? sourceId : rule.target
        const command = rule.action.slice("control-custom:".length)
        const payload = resolvePayload(rule.actionPayload)
        result.effects.push({ type: "controlCustom", targetId, command, payload })
        if (command === "openPopup" || command === "closePopup" || command === "hide-popup" || command === "toggle-popup") {
          const popupTarget = board.scene.cuboids?.find((l) => l.id === targetId)
          if (popupTarget && !popupTarget.kit) {
            const patches = this.patches.get(board.id) ?? new Map<string, LayerPatch>()
            const previous = patches.get(targetId) ?? {}
            const curHidden = previous.hidden ?? popupTarget.hidden ?? false
            const nextHidden =
              command === "openPopup"
                ? false
                : command === "toggle-popup"
                  ? !curHidden
                  : true
            if (nextHidden !== curHidden) {
              patches.set(targetId, { ...previous, hidden: nextHidden })
              this.patches.set(board.id, patches)
              result.changed = true
            }
          }
        }
        continue
      }
      if (rule.action === "switch-state") {
        const stateName = (rule.targetStateId || rule.actionPayload || "default").trim() || "default"
        const rawTarget = (rule.target ?? "").trim()
        const sepIdx = rawTarget.indexOf("::")
        const nodeId = sepIdx >= 0 ? rawTarget.slice(sepIdx + 2).trim() : rawTarget === "__self__" ? sourceId : rawTarget
        const slotId = sepIdx >= 0 ? (rawTarget.slice(0, sepIdx).trim() === "__self__" ? sourceId : rawTarget.slice(0, sepIdx).trim()) : ""
        result.effects.push({ type: "switchNodeState", slotId, nodeId, stateName })
        continue
      }
      const targetId = !rule.target || rule.target === "__self__" ? sourceId : rule.target
      const target = board.scene.cuboids?.find((layer) => layer.id === targetId)
      if (rule.action === "control-popup") {
        result.effects.push({ type: "controlPopup", targetId, payload: rule.actionPayload })
        if (!target || target.kit) continue
        const patches = this.patches.get(board.id) ?? new Map<string, LayerPatch>()
        const previous = patches.get(targetId) ?? {}
        const hidden = previous.hidden ?? target.hidden ?? false
        const mode = (rule.actionPayload ?? "").trim().toLowerCase()
        const nextHidden = mode === "close" || mode === "hide" ? true : mode === "open" || mode === "show" ? false : !hidden
        if (nextHidden !== hidden) {
          patches.set(targetId, { ...previous, hidden: nextHidden })
          this.patches.set(board.id, patches)
          result.changed = true
        }
        continue
      }
      if (!target) {
        if (isVisibilityAction(rule.action)) {
          const layers = board.scene.cuboids ?? []
          const hit = findInteractionNode(layers, targetId)
          if (!hit) continue
          const slot = layers.find(layer => layer.id === hit.slotId)
          if (!slot?.twinScene?.nodes) continue
          const patches = this.patches.get(board.id) ?? new Map<string, LayerPatch>()
          const previous = patches.get(hit.slotId) ?? {}
          const nodes = patchedNodes(slot.twinScene.nodes, previous)
          const next = nodes.map(node => {
            if (node.id !== hit.node.id) return node
            const visible = rule.action === "toggle-layer" ? node.visible === false : rule.action === "show-layer"
            return (node.visible !== false) === visible ? node : { ...node, visible }
          })
          if (next.some((node, index) => node !== nodes[index])) {
            patches.set(hit.slotId, patchNodes(previous, nodes, next))
            this.patches.set(board.id, patches)
            result.changed = true
          }
        }
        continue
      }
      const patches = this.patches.get(board.id) ?? new Map<string, LayerPatch>()
      const previous = patches.get(targetId) ?? {}
      let next: LayerPatch
      if (rule.action === "componentCustom" && (rule.actionPayload === "playChart" || rule.id === "chart-play")) {
        if (!isRacingChart(target)) continue
        next = { ...previous, racingPlayRevision: ((previous.racingPlayRevision ?? 0) % 0xffffffff) + 1 }
      } else if (rule.action === "update-setting") {
        const rawField = rule.settingField?.trim() || "text"
        const value = resolvePayload(rule.actionPayload).slice(0, 4096)
        const mergedTarget = {
          ...target,
          ...previous,
          widgetConfig: { ...target.widgetConfig, ...previous.widgetConfig },
        }
        const applied = applyOptionPropertyValue(
          mergedTarget as Parameters<typeof applyOptionPropertyValue>[0],
          rawField,
          value,
        )
        next = {
          ...previous,
          ...(applied.opacity !== target.opacity ? { opacity: applied.opacity } : {}),
          ...(applied.hidden !== target.hidden ? { hidden: applied.hidden } : {}),
          ...(applied.panelBackground !== target.panelBackground ? { panelBackground: applied.panelBackground } : {}),
          ...(applied.fontSize !== target.fontSize ? { fontSize: applied.fontSize } : {}),
          ...(applied.borderColor !== target.borderColor ? { borderColor: applied.borderColor } : {}),
          ...(applied.borderWidth !== target.borderWidth ? { borderWidth: applied.borderWidth } : {}),
          ...(applied.borderRadius !== target.borderRadius ? { borderRadius: applied.borderRadius } : {}),
          ...(applied.rotation !== target.rotation ? { rotation: applied.rotation } : {}),
          widgetConfig: {
            ...previous.widgetConfig,
            ...applied.widgetConfig,
            ...(rawField === "dataFilterValue" || rawField === "scriptParam" ? { [rawField]: value } : {}),
          },
        }
      } else if (rule.action === "show-layer" || rule.action === "hide-layer" || rule.action === "toggle-layer") {
        const hidden = previous.hidden ?? target.hidden ?? false
        const nextHidden = rule.action === "toggle-layer" ? !hidden : rule.action === "hide-layer"
        if (nextHidden === hidden) continue
        next = { ...previous, hidden: nextHidden }
      } else {
        continue
      }
      patches.set(targetId, next)
      this.patches.set(board.id, patches)
      result.changed = true
    }
    return result
  }
}

function parseHexRgbForNodeState(hex: string): [number, number, number] | null {
  const clean = hex.trim().replace(/^#/, "")
  if (/^[0-9a-fA-F]{3}$/.test(clean) || /^[0-9a-fA-F]{4}$/.test(clean)) {
    return [
      parseInt(clean[0]! + clean[0]!, 16) / 255,
      parseInt(clean[1]! + clean[1]!, 16) / 255,
      parseInt(clean[2]! + clean[2]!, 16) / 255,
    ]
  }
  if (/^[0-9a-fA-F]{6}$/.test(clean) || /^[0-9a-fA-F]{8}$/.test(clean)) {
    return [
      parseInt(clean.slice(0, 2), 16) / 255,
      parseInt(clean.slice(2, 4), 16) / 255,
      parseInt(clean.slice(4, 6), 16) / 255,
    ]
  }
  return null
}

function applySingleTwinNodeStateToScene(
  scene: Scene,
  rawNodeId: string,
  stateName: string,
): Scene {
  const stateTrimmed = stateName.trim()
  const sepIdx = rawNodeId.indexOf("::")
  const baseNodeId = sepIdx >= 0 ? rawNodeId.slice(0, sepIdx) : rawNodeId
  const itemKeyFilter = sepIdx >= 0 ? rawNodeId.slice(sepIdx + 2) : null
  if (!baseNodeId) return scene

  const isDefault =
    stateTrimmed.toLowerCase() === "default" || stateTrimmed === "默认状态"
  const activeStateVal = isDefault ? "default" : stateTrimmed

  let changed = false
  let nextNodes = scene.nodes
  if (Array.isArray(scene.nodes) && scene.nodes.some((n) => n.id === baseNodeId)) {
    nextNodes = scene.nodes.map((node) => {
      if (node.id !== baseNodeId) return node
      changed = true
      const prevProps = node.props ?? {}
      const nextProps: Record<string, unknown> = {
        ...prevProps,
        activeState: activeStateVal,
        "style-state": activeStateVal,
      }
      if (node.kind === "marker" && Array.isArray(prevProps.items)) {
        nextProps.items = prevProps.items.map((rawItem) => {
          if (!rawItem || typeof rawItem !== "object") return rawItem
          const item = rawItem as Record<string, unknown>
          if (itemKeyFilter !== null && item.key !== itemKeyFilter) return rawItem
          return { ...item, stateId: stateTrimmed }
        })
      }
      let nextVisible = node.visible
      let nextMaterialId = node.materialId
      let nextOpacity = node.opacity

      const visVal = prevProps[`state:${stateTrimmed}:visible`]
      if (typeof visVal === "boolean") {
        nextVisible = visVal
      } else if (stateTrimmed.toLowerCase() === "hidden") {
        nextVisible = false
      } else if (stateTrimmed.toLowerCase() === "visible") {
        nextVisible = true
      }

      const matVal =
        prevProps[`state:${stateTrimmed}:materialId`] ??
        prevProps[`state:${stateTrimmed}:material_id`]
      if (typeof matVal === "string" && matVal) {
        nextMaterialId = matVal
      }

      const colorVal = prevProps[`state:${stateTrimmed}:color`]
      if (typeof colorVal === "string" && colorVal) {
        nextProps.color = colorVal
      }

      const opVal = prevProps[`state:${stateTrimmed}:opacity`]
      if (typeof opVal === "number" && Number.isFinite(opVal)) {
        nextProps.opacity = opVal
        nextOpacity = Math.max(0, Math.min(1, opVal))
      }

      return {
        ...node,
        visible: nextVisible,
        materialId: nextMaterialId,
        opacity: nextOpacity,
        props: nextProps,
      }
    })
  }

  let nextCuboids = scene.cuboids
  if (Array.isArray(scene.cuboids) && scene.cuboids.some((c) => c.id === baseNodeId)) {
    nextCuboids = scene.cuboids.map((cuboid) => {
      if (cuboid.id !== baseNodeId) return cuboid
      changed = true
      const prevExt = cuboid.nodeExt ?? {}
      const nextExt: Record<string, unknown> = {
        ...prevExt,
        activeState: activeStateVal,
        "style-state": activeStateVal,
      }
      if (isDefault) {
        return { ...cuboid, nodeExt: nextExt }
      }
      let nextHidden = cuboid.hidden
      let nextMaterialId = cuboid.materialId
      let nextColor = cuboid.color
      let nextOpacity = cuboid.opacity

      const visVal = prevExt[`state:${stateTrimmed}:visible`]
      if (typeof visVal === "boolean") {
        nextHidden = !visVal
      } else if (stateTrimmed.toLowerCase() === "hidden") {
        nextHidden = true
      } else if (stateTrimmed.toLowerCase() === "visible") {
        nextHidden = false
      }

      const matVal =
        prevExt[`state:${stateTrimmed}:materialId`] ??
        prevExt[`state:${stateTrimmed}:material_id`]
      if (typeof matVal === "string" && matVal) {
        nextMaterialId = matVal
      }

      const colorVal = prevExt[`state:${stateTrimmed}:color`]
      if (typeof colorVal === "string") {
        const parsed = parseHexRgbForNodeState(colorVal)
        if (parsed) nextColor = parsed
      }

      const opVal = prevExt[`state:${stateTrimmed}:opacity`]
      if (typeof opVal === "number" && Number.isFinite(opVal)) {
        nextOpacity = Math.max(0, Math.min(1, opVal))
      }

      return {
        ...cuboid,
        hidden: nextHidden,
        materialId: nextMaterialId,
        color: nextColor,
        opacity: nextOpacity,
        nodeExt: nextExt,
      }
    })
  }

  if (!changed) return scene
  return {
    ...scene,
    ...(nextNodes !== scene.nodes ? { nodes: nextNodes } : {}),
    ...(nextCuboids !== scene.cuboids ? { cuboids: nextCuboids } : {}),
  }
}

/**
 * Applies recorded 3D node state overrides (`slotId::nodeId -> stateName`) to a Scene
 * so subsequent `host.update(...)` re-syncs preserve switched 3D node states in both Preview and `/publish/`.
 */
export function applyTwinNodeStateOverridesToScene(
  scene: Scene,
  overrides: Record<string, string> | undefined,
): Scene {
  if (!overrides) return scene
  const entries = Object.entries(overrides)
  if (entries.length === 0) return scene

  let nextScene = scene
  for (const [key, stateName] of entries) {
    const sep = key.indexOf("::")
    const slotId = sep >= 0 ? key.slice(0, sep) : ""
    const nodeId = sep >= 0 ? key.slice(sep + 2) : key
    if (!nodeId) continue
    if (slotId) {
      const cuboids = nextScene.cuboids ?? []
      const targetIdx = cuboids.findIndex((c) => c.id === slotId && Boolean(c.twinScene))
      if (targetIdx >= 0) {
        const targetLayer = cuboids[targetIdx]!
        const updatedTwin = applySingleTwinNodeStateToScene(
          targetLayer.twinScene!,
          nodeId,
          stateName,
        )
        if (updatedTwin !== targetLayer.twinScene) {
          const nextCuboids = cuboids.map((c, idx) =>
            idx === targetIdx ? { ...c, twinScene: updatedTwin } : c,
          )
          nextScene = { ...nextScene, cuboids: nextCuboids }
        }
      }
    } else {
      nextScene = applySingleTwinNodeStateToScene(nextScene, nodeId, stateName)
    }
  }
  return nextScene
}
