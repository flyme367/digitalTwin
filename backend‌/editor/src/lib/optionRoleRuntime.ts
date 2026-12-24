import type { DataConditionDef, DataSourceDef } from "@/lib/api"
import {
  applyUniversalRowFilter,
  evaluateDirectJudgeRowFilter,
  type DataFilterConfig,
  type ResolvedTable,
  type Row,
} from "@/lib/dataEngine"
import type {
  EditableLayer,
  OptionConditionStyleEntry,
  OptionRelatedFieldEntry,
} from "@/lib/editorTypes"
import {
  filterConditionRows,
  type KitConditionContext,
} from "@/vendor/data-wind/data/dataConditions"

export type OptionRoleRuntimeContext = {
  dataSources: readonly DataSourceDef[]
  resolvedTablesBySourceId?: ReadonlyMap<string, ReadonlyArray<ResolvedTable>>
  dataConditions?: readonly DataConditionDef[]
  conditionContext: KitConditionContext
  layerRows?: readonly Row[]
  layerRowsAlreadyFiltered?: boolean
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value.trim())
    if (Number.isFinite(n)) return n
  }
  return null
}

function setNestedPath(
  root: Record<string, unknown>,
  pathParts: readonly string[],
  value: unknown,
): Record<string, unknown> {
  if (pathParts.length === 0) return root
  const [head, ...rest] = pathParts
  if (!head) return root
  if (rest.length === 0) {
    return { ...root, [head]: value }
  }
  const existing = asRecord(root[head]) ?? {}
  return {
    ...root,
    [head]: setNestedPath(existing, rest, value),
  }
}

function coerceBoolean(value: unknown): boolean {
  if (typeof value === "boolean") return value
  if (typeof value === "number") return value !== 0
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase()
    if (lower === "true" || lower === "1" || lower === "yes" || lower === "on") return true
    if (lower === "false" || lower === "0" || lower === "no" || lower === "off" || lower === "") {
      return false
    }
  }
  return Boolean(value)
}

/**
 * Pure helper: applies a single option-role property key/value update onto a cloned layer snapshot.
 * Shared across Editor live preview, Inspector immediate bind preview, Standalone Preview, and Publish.
 */
function toMediaSrcList(value: unknown, multi: boolean): string[] {
  if (Array.isArray(value)) {
    const cleaned = value.map((item) => (item == null ? "" : String(item).trim())).filter(Boolean)
    return multi ? cleaned : cleaned.slice(0, 1)
  }
  const str = value == null ? "" : String(value).trim()
  if (!str) return []
  if (multi) {
    return str
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
  }
  return [str]
}

function isMultiSourceMediaKey(layer: EditableLayer, key: string): boolean {
  if (!layer.media) return false
  if (key === "carousel-image" || key === "media.srcs" || key === "srcs") {
    return layer.media.kind === "carousel" || layer.media.kind === "carouselVideo"
  }
  if (key === "video" && layer.media.kind === "carouselVideo") return true
  return false
}

function applyMediaOptionPropertyValue(
  layer: EditableLayer,
  key: string,
  value: unknown,
): EditableLayer | null {
  const media = layer.media
  if (!media) return null
  const updateMedia = (patch: Partial<NonNullable<EditableLayer["media"]>>): EditableLayer => ({
    ...layer,
    media: { ...media, ...patch },
  })
  const multi = isMultiSourceMediaKey(layer, key)
  switch (key) {
    case "image":
    case "video":
    case "audio":
    case "pdf":
    case "carousel-image":
    case "media.srcs":
    case "srcs":
      return updateMedia({ srcs: toMediaSrcList(value, multi) })
    case "hls-address":
      return updateMedia({ srcs: toMediaSrcList(value, false), hlsSrc: value == null ? "" : String(value).trim() })
    case "rtsp-address":
      return updateMedia({ srcs: toMediaSrcList(value, false), rtspSrc: value == null ? "" : String(value).trim() })
    case "rtmp-address":
      return updateMedia({ srcs: toMediaSrcList(value, false), rtmpSrc: value == null ? "" : String(value).trim() })
    case "flv-address":
      return updateMedia({ srcs: toMediaSrcList(value, false), flvSrc: value == null ? "" : String(value).trim() })
    case "image-selected":
      return updateMedia({ selectedSrc: value == null ? "" : String(value).trim() })
    case "fill-style-selected": {
      const s = String(value ?? "").trim()
      if (s === "center" || s === "居中") return updateMedia({ selectedFit: "center" })
      if (s === "stretch" || s === "拉伸填充" || s === "拉伸") return updateMedia({ selectedFit: "stretch" })
      return layer
    }
    case "show-selected":
      return updateMedia({ showSelected: coerceBoolean(value) })
    case "no-events":
      return updateMedia({ passThrough: coerceBoolean(value) })
    case "image-allow-zoom":
      return updateMedia({ allowZoom: coerceBoolean(value) })
    case "image-original-size":
      return updateMedia({ originalSize: coerceBoolean(value) })
    case "image-no-cache":
      return updateMedia({ disableCache: coerceBoolean(value) })
    case "fill-style": {
      const s = String(value ?? "").trim()
      if (s === "center" || s === "居中") return updateMedia({ objectFit: "center" })
      if (s === "tile" || s === "平铺") return updateMedia({ objectFit: "tile" })
      if (s === "stretch" || s === "拉伸填充" || s === "拉伸") return updateMedia({ objectFit: "stretch" })
      return layer
    }
    case "center-mode": {
      const s = String(value ?? "").trim()
      if (s === "cover" || s === "长边居中") return updateMedia({ centerMode: "cover" })
      if (s === "contain" || s === "短边居中") return updateMedia({ centerMode: "contain" })
      return layer
    }
    case "outline-follow-image-size":
      return updateMedia({ frameFollowsImage: coerceBoolean(value) })
    case "contrast":
    case "saturate":
    case "hue":
    case "brightness": {
      const num = toFiniteNumber(value)
      if (num === null) return layer
      const post = media.postProcess ?? { contrast: 1, saturate: 1, brightness: 1, hue: 0, blur: 0 }
      return updateMedia({ postProcess: { ...post, [key]: num } })
    }
    case "animation-display":
    case "carousel-display":
      return updateMedia({ playAnimation: coerceBoolean(value) })
    case "animation-type": {
      const s = String(value ?? "").trim()
      const map: Record<string, NonNullable<EditableLayer["media"]>["animType"]> = {
        cw: "cw", 顺时针旋转: "cw",
        ccw: "ccw", 逆时针旋转: "ccw",
        blink: "blink", 闪烁: "blink",
        slide: "slide", 平移: "slide",
        flip: "flip", 翻转: "flip",
      }
      const next = map[s]
      return next ? updateMedia({ animType: next }) : layer
    }
    case "animation-easing":
      return updateMedia({ easing: String(value ?? "none") })
    case "animation-delay": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ animDelay: Math.max(0, num) })
    }
    case "animation-duration": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ animDuration: Math.max(0.1, num) })
    }
    case "carousel-duration": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ interval: Math.max(0.1, num) })
    }
    case "animation-loop":
    case "carousel-loop":
      return updateMedia({ animLoop: coerceBoolean(value) })
    case "animation-interval": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ animInterval: Math.max(0, num) })
    }
    case "set-mix-blend-mode":
      return updateMedia({ transparentBlack: coerceBoolean(value) })
    case "preload-when-hidden":
      return updateMedia({ preload: coerceBoolean(value) })
    case "autoplay":
      return updateMedia({ autoplay: coerceBoolean(value) })
    case "loop":
      return updateMedia({ loop: coerceBoolean(value) })
    case "loop-start-time": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ loopStart: Math.max(0, num) })
    }
    case "start-time": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ startTime: Math.max(0, num) })
    }
    case "volume": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ volume: Math.max(0, Math.min(100, num)) })
    }
    case "speed": {
      const num = toFiniteNumber(String(value ?? "").replace(/x$/i, ""))
      return num === null ? layer : updateMedia({ playbackRate: Math.max(0.25, Math.min(4, num)) })
    }
    case "muted":
      return updateMedia({ muted: coerceBoolean(value) })
    case "no-controls":
      return updateMedia({ hideControls: coerceBoolean(value) })
    case "pause-to-continue": {
      const s = String(value ?? "").trim()
      if (s === "restart" || s === "从头播放" || s === "从开始播放" || value === false) {
        return updateMedia({ playMode: "restart" })
      }
      if (s === "pauseResume" || s === "暂停继续" || value === true) {
        return updateMedia({ playMode: "pauseResume" })
      }
      return layer
    }
    case "protocal-type": {
      const s = String(value ?? "").trim().toLowerCase()
      if (s === "hls" || s === "rtsp" || s === "rtmp" || s === "flv") {
        return updateMedia({ protocol: s })
      }
      return layer
    }
    case "rtsp-transport-protocol": {
      const s = String(value ?? "").trim()
      const map: Record<string, NonNullable<EditableLayer["media"]>["rtspTransport"]> = {
        tcp: "tcp", TCP: "tcp",
        udp: "udp", UDP: "udp",
        udpMulticast: "udpMulticast", UDP_MULTICAST: "udpMulticast",
        http: "http", HTTP: "http",
      }
      const next = map[s]
      return next ? updateMedia({ rtspTransport: next }) : layer
    }
    case "allow-h265":
      return updateMedia({ h265: coerceBoolean(value) })
    case "resolution":
      return updateMedia({ limitResolution: coerceBoolean(value) })
    case "no-buffer":
      return updateMedia({ noBuffer: coerceBoolean(value) })
    case "show-controls":
      return updateMedia({ showControls: coerceBoolean(value) })
    case "wait-time": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ destroyDelay: Math.max(0, num) })
    }
    case "keep-stream-when-hidden":
      return updateMedia({ keepStreamWhenHidden: coerceBoolean(value) })
    case "load-timeout": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ loadTimeout: Math.max(1, num) })
    }
    case "auto-size":
      return updateMedia({ autoSize: coerceBoolean(value) })
    case "loading-background-color":
      return updateMedia({ loadingColor: value == null ? "#333333" : String(value) })
    case "btn-size": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ pdfButtonSize: Math.max(12, Math.min(200, num)) })
    }
    case "btn-click":
      return updateMedia({ clickNext: coerceBoolean(value) })
    case "carousel-style": {
      const s = String(value ?? "").trim()
      if (s === "card" || s === "卡片") return updateMedia({ displayStyle: "card" })
      if (s === "none" || s === "无") return updateMedia({ displayStyle: "none" })
      return layer
    }
    case "carousel-direction": {
      const s = String(value ?? "").trim()
      if (s === "vertical" || s === "竖直") return updateMedia({ direction: "vertical" })
      if (s === "horizontal" || s === "水平") return updateMedia({ direction: "horizontal" })
      return layer
    }
    case "carousel-indicator-position": {
      const s = String(value ?? "").trim()
      if (s === "outside" || s === "外部") return updateMedia({ buttonPosition: "outside" })
      if (s === "inside" || s === "内部") return updateMedia({ buttonPosition: "inside" })
      return layer
    }
    case "carousel-indicator-color":
      return updateMedia({ buttonColor: value == null ? "#ffffff" : String(value) })
    case "carousel-indicator-border-radius": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ buttonRadius: Math.max(0, num) })
    }
    case "carousel-arrow-type": {
      const s = String(value ?? "").trim()
      if (s === "always" || s === "常显示") return updateMedia({ arrows: "always" })
      if (s === "hover" || s === "移入显示") return updateMedia({ arrows: "hover" })
      if (s === "never" || s === "不显示") return updateMedia({ arrows: "never" })
      return layer
    }
    case "border-style": {
      const s = String(value ?? "").trim()
      const map: Record<string, NonNullable<EditableLayer["media"]>["borderStyle"]> = {
        solid: "solid", 实线: "solid",
        dashed: "dashed", 虚线: "dashed",
        dotted: "dotted", 点状线: "dotted",
        none: "none", 无边框: "none",
      }
      const next = map[s]
      return next ? updateMedia({ borderStyle: next }) : layer
    }
    case "background-image":
      return updateMedia({ backgroundSrc: value == null ? "" : String(value).trim() })
    case "background-fill-type": {
      const s = String(value ?? "").trim()
      if (s === "stretch" || s === "拉伸") return updateMedia({ backgroundFit: "stretch" })
      if (s === "tile" || s === "平铺") return updateMedia({ backgroundFit: "tile" })
      if (s === "none" || s === "不填充") return updateMedia({ backgroundFit: "none" })
      return layer
    }
    case "use-nine-patch":
      return updateMedia({ useNinePatch: coerceBoolean(value) })
    case "background-blur": {
      const num = toFiniteNumber(value)
      return num === null ? layer : updateMedia({ backgroundBlur: Math.max(0, num) })
    }
    case "responsive-x": {
      const s = String(value ?? "").trim()
      const valid = ["left", "right", "center", "left-right", "scale"] as const
      return (valid as readonly string[]).includes(s)
        ? updateMedia({ responsiveX: s as NonNullable<EditableLayer["media"]>["responsiveX"] })
        : layer
    }
    case "responsive-y": {
      const s = String(value ?? "").trim()
      const valid = ["top", "bottom", "middle", "top-bottom", "scale"] as const
      return (valid as readonly string[]).includes(s)
        ? updateMedia({ responsiveY: s as NonNullable<EditableLayer["media"]>["responsiveY"] })
        : layer
    }
    case "show-border":
      return updateMedia({ showBorder: coerceBoolean(value) })
    case "show-background":
      return updateMedia({ showBackground: coerceBoolean(value) })
    default:
      return null
  }
}

export function applyOptionPropertyValue(
  layer: EditableLayer,
  optionKey: string,
  value: unknown,
): EditableLayer {
  const key = optionKey.trim()
  if (!key) return layer

  if (layer.media) {
    const mediaResult = applyMediaOptionPropertyValue(layer, key, value)
    if (mediaResult !== null) return mediaResult
  }

  if (key === "opacity") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    const normalized = num > 1 ? num / 100 : num
    return { ...layer, opacity: Math.max(0, Math.min(1, normalized)) }
  }
  if (key === "hidden" || key === "isHidden") {
    return { ...layer, hidden: coerceBoolean(value) }
  }
  if (key === "visible") {
    return { ...layer, hidden: !coerceBoolean(value) }
  }
  if (key === "rotation" || key === "angle") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    return { ...layer, rotation: num }
  }
  if (key === "borderRadius" || key === "border-radius" || key === "radius") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    return { ...layer, borderRadius: Math.max(0, num) }
  }
  if (key === "panelBackground" || key === "panel-background" || key === "backgroundColor" || key === "background-color") {
    const str = value == null ? null : String(value)
    return {
      ...layer,
      panelBackground: str && str.trim() ? str : null,
      widgetConfig: {
        ...layer.widgetConfig,
        ...(str !== null ? { panelBackground: str } : {}),
      } as EditableLayer["widgetConfig"],
    }
  }
  if (key === "panelBorderColor" || key === "panel-border-color" || key === "borderColor" || key === "border-color") {
    const str = value == null ? null : String(value)
    return { ...layer, borderColor: str && str.trim() ? str : null }
  }
  if (key === "panelBorderWidth" || key === "panel-border-width" || key === "borderWidth" || key === "border-width") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    return { ...layer, borderWidth: Math.max(0, num) }
  }
  if (key === "title") {
    const str = value == null ? "" : String(value)
    const nextWc = { ...layer.widgetConfig, title: str }
    if (layer.kit?.source?.options) {
      return {
        ...layer,
        widgetConfig: nextWc,
        kit: {
          ...layer.kit,
          source: {
            ...layer.kit.source,
            options: {
              ...asRecord(layer.kit.source.options),
              title: str,
            },
          },
        },
      }
    }
    return { ...layer, widgetConfig: nextWc }
  }
  if (key === "unit") {
    const str = value == null ? "" : String(value)
    return {
      ...layer,
      widgetConfig: {
        ...layer.widgetConfig,
        unit: str,
      },
    }
  }
  if (key === "trend") {
    const str = value == null ? "" : String(value)
    return {
      ...layer,
      widgetConfig: {
        ...layer.widgetConfig,
        trend: str,
      },
    }
  }
  if (key === "topology.flowSpeed" || key === "topology.flowDirection") {
    const prev = layer.widgetConfig?.topologyConnector ?? {}
    const nextTopo = { ...prev }
    if (key === "topology.flowSpeed") {
      const n = Number(value)
      if (Number.isFinite(n)) {
        nextTopo.flowEnabled = n !== 0
        nextTopo.flowSpeed = Math.abs(n)
        nextTopo.flowDirection = n < 0 ? "reverse" : n === 0 ? "stopped" : "forward"
      }
    } else {
      const dir = String(value ?? "").trim().toLowerCase()
      nextTopo.flowDirection =
        dir === "reverse" || dir === "backward" || dir === "-1" || dir === "反向"
          ? "reverse"
          : dir === "stopped" || dir === "stop" || dir === "0" || dir === "停止"
            ? "stopped"
            : "forward"
      nextTopo.flowEnabled = nextTopo.flowDirection !== "stopped"
    }
    const nextKit = layer.kit
      ? {
          ...layer.kit,
          source: {
            ...layer.kit.source,
            options: {
              ...asRecord(layer.kit.source.options),
              __dt_topo_conn: JSON.stringify(nextTopo),
            },
          },
        }
      : undefined
    return {
      ...layer,
      widgetConfig: { ...layer.widgetConfig, topologyConnector: nextTopo },
      ...(nextKit ? { kit: nextKit } : {}),
    }
  }
  if (key === "value" || key === "value-text") {
    const str = value == null ? "" : String(value)
    const nextWc = { ...layer.widgetConfig, value: str }
    if (layer.kit?.source?.options) {
      return {
        ...layer,
        widgetConfig: nextWc,
        kit: {
          ...layer.kit,
          source: {
            ...layer.kit.source,
            options: {
              ...asRecord(layer.kit.source.options),
              value: str,
              text: str,
            },
          },
        },
      }
    }
    return { ...layer, widgetConfig: nextWc }
  }
  if (key === "text" || key === "content") {
    const str = value == null ? "" : String(value)
    const isMetricLike =
      layer.presetId === "text-metric" ||
      layer.presetId === "text-flip-counter" ||
      layer.presetId === "text-change-up" ||
      layer.presetId === "text-change-down"
    const nextWc = {
      ...layer.widgetConfig,
      content: str,
      ...(key === "text" && (isMetricLike || layer.widgetConfig?.value !== undefined)
        ? { value: str }
        : {}),
    }
    if (layer.kit?.source?.options) {
      return {
        ...layer,
        widgetConfig: nextWc,
        kit: {
          ...layer.kit,
          source: {
            ...layer.kit.source,
            options: {
              ...asRecord(layer.kit.source.options),
              text: str,
            },
          },
        },
      }
    }
    return { ...layer, widgetConfig: nextWc }
  }
  if (key === "color" || key === "textColor" || key === "text-color" || key === "fontColor" || key === "font-color") {
    const str = value == null ? "" : String(value)
    const nextWc: Record<string, unknown> = {
      ...layer.widgetConfig,
      textColor: str,
      color: str,
    }
    if (layer.kit?.source?.options) {
      return {
        ...layer,
        widgetConfig: nextWc as EditableLayer["widgetConfig"],
        kit: {
          ...layer.kit,
          source: {
            ...layer.kit.source,
            options: {
              ...asRecord(layer.kit.source.options),
              color: str,
              "font-color": str,
            },
          },
        },
      }
    }
    return { ...layer, widgetConfig: nextWc as EditableLayer["widgetConfig"] }
  }
  if (key === "fontSize" || key === "font-size") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    return {
      ...layer,
      fontSize: num,
      widgetConfig: {
        ...layer.widgetConfig,
        fontSize: num,
      },
    }
  }
  if (key === "fontWeight" || key === "font-weight") {
    const str = value == null ? "" : String(value)
    return {
      ...layer,
      widgetConfig: {
        ...layer.widgetConfig,
        fontWeight: str,
      } as EditableLayer["widgetConfig"],
    }
  }
  if (key === "mediaUrl" || key === "imageUrl" || key === "image-url" || key === "src") {
    const list = toMediaSrcList(
      value,
      Boolean(layer.media && (layer.media.kind === "carousel" || layer.media.kind === "carouselVideo")),
    )
    const str = list[0] ?? (value == null ? "" : String(value))
    return {
      ...layer,
      ...(layer.media ? { media: { ...layer.media, srcs: list } } : {}),
      widgetConfig: {
        ...layer.widgetConfig,
        value: str,
        content: str,
      },
    }
  }
  if (key === "progressValue" || key === "progress-value" || key === "percent") {
    const num = toFiniteNumber(value)
    if (num === null) return layer
    return {
      ...layer,
      widgetConfig: {
        ...layer.widgetConfig,
        value: String(num),
      },
    }
  }

  // Explicit dotted paths: chart.*, kit.*, widgetConfig.*
  if (key.startsWith("chart.") && layer.chart) {
    const parts = key.slice("chart.".length).split(".").filter(Boolean)
    const baseData = asRecord(layer.chart.data) ?? {}
    const baseChart = asRecord(baseData.chart) ?? {}
    const nextChart = setNestedPath(baseChart, parts, value)
    return {
      ...layer,
      chart: {
        ...layer.chart,
        data: {
          ...baseData,
          chart: nextChart,
        },
      },
    }
  }
  if (key.startsWith("kit.") && layer.kit?.source) {
    const parts = key.slice("kit.".length).split(".").filter(Boolean)
    const baseOpts = asRecord(layer.kit.source.options) ?? {}
    const nextOpts = setNestedPath(baseOpts, parts, value)
    return {
      ...layer,
      kit: {
        ...layer.kit,
        source: {
          ...layer.kit.source,
          options: nextOpts,
        },
      },
    }
  }
  if (key.startsWith("widgetConfig.")) {
    const parts = key.slice("widgetConfig.".length).split(".").filter(Boolean)
    const baseWc = (layer.widgetConfig ?? {}) as Record<string, unknown>
    return {
      ...layer,
      widgetConfig: setNestedPath(baseWc, parts, value) as EditableLayer["widgetConfig"],
    }
  }

  // Fallback: write to chart options if layer is a chart, kit options if kit, else widgetConfig
  if (layer.chart) {
    const baseData = asRecord(layer.chart.data) ?? {}
    const baseChart = asRecord(baseData.chart) ?? {}
    return {
      ...layer,
      chart: {
        ...layer.chart,
        data: {
          ...baseData,
          chart: setNestedPath(baseChart, key.split(".").filter(Boolean), value),
        },
      },
    }
  }
  if (layer.kit?.source) {
    const baseOpts = asRecord(layer.kit.source.options) ?? {}
    return {
      ...layer,
      kit: {
        ...layer.kit,
        source: {
          ...layer.kit.source,
          options: setNestedPath(baseOpts, key.split(".").filter(Boolean), value),
        },
      },
    }
  }
  return {
    ...layer,
    widgetConfig: setNestedPath(
      (layer.widgetConfig ?? {}) as Record<string, unknown>,
      key.split(".").filter(Boolean),
      value,
    ) as EditableLayer["widgetConfig"],
  }
}

function resolveSourceTable(
  sourceId: string | undefined,
  ctx: OptionRoleRuntimeContext,
  tableId?: string,
  tableName?: string,
  preferredField?: string,
): { columns: string[]; rows: readonly Row[] } | null {
  if (!sourceId) return null
  const ds = ctx.dataSources.find((d) => d.id === sourceId || d.name === sourceId)
  const effectiveSourceId = ds?.id ?? sourceId
  const resolved = ctx.resolvedTablesBySourceId?.get(effectiveSourceId)

  const pickTable = <T extends { id?: string; name?: string; columns?: unknown[]; rows?: unknown[] }>(
    list: readonly T[] | undefined,
  ): T | undefined => {
    if (!list || list.length === 0) return undefined
    if (tableId) {
      const byId = list.find((t) => t.id === tableId || t.name === tableId)
      if (byId) return byId
      const def = ds?.tables?.find((d) => d.id === tableId || d.name === tableId)
      if (def) {
        const byDef = list.find(
          (t) =>
            (def.id && (t.id === def.id || t.name === def.id)) ||
            (def.name && (t.name === def.name || t.id === def.name)),
        )
        if (byDef) return byDef
      }
      if (list.length > 1 || (ds?.tables && ds.tables.length > 1)) return undefined
    }
    if (tableName) {
      const byName = list.find((t) => t.name === tableName || t.id === tableName)
      if (byName) return byName
      const def = ds?.tables?.find((d) => d.name === tableName || d.id === tableName)
      if (def) {
        const byDef = list.find(
          (t) =>
            (def.id && (t.id === def.id || t.name === def.id)) ||
            (def.name && (t.name === def.name || t.id === def.name)),
        )
        if (byDef) return byDef
      }
      if (list.length > 1 || (ds?.tables && ds.tables.length > 1)) return undefined
    }
    if (preferredField) {
      const byField = list.find((t) => {
        const rows = Array.isArray(t.rows) ? t.rows : []
        if (
          rows.some(
            (r) =>
              r &&
              typeof r === "object" &&
              Object.prototype.hasOwnProperty.call(r, preferredField),
          )
        ) {
          return true
        }
        return (
          Array.isArray(t.columns) &&
          t.columns.some((c) => (typeof c === "string" ? c : (c as { name?: string })?.name) === preferredField)
        )
      })
      if (byField) return byField
    }
    return list[0]
  }

  const pickedResolved = pickTable(resolved)
  if (pickedResolved && Array.isArray(pickedResolved.rows)) {
    const cols = Array.isArray(pickedResolved.columns)
      ? pickedResolved.columns.map((c) => (typeof c === "string" ? c : String(c)))
      : []
    return { columns: cols, rows: pickedResolved.rows }
  }

  const pickedStatic = pickTable(ds?.tables)
  if (pickedStatic && Array.isArray(pickedStatic.rows)) {
    const cols = Array.isArray(pickedStatic.columns)
      ? pickedStatic.columns.map((c) => (typeof c === "string" ? c : String((c as { name?: string })?.name ?? "")))
      : []
    return { columns: cols.filter(Boolean), rows: pickedStatic.rows as Row[] }
  }

  if (ds?.sampleJson) {
    try {
      const parsed: unknown = JSON.parse(ds.sampleJson)
      if (Array.isArray(parsed)) {
        const rows = parsed.filter((r): r is Row => Boolean(r && typeof r === "object" && !Array.isArray(r)))
        const cols = rows[0] ? Object.keys(rows[0]) : []
        return { columns: cols, rows }
      }
    } catch {
      // Ignore malformed sample JSON
    }
  }
  return null
}

function getSourceRowsForBinding(
  sourceId: string | undefined,
  ctx: OptionRoleRuntimeContext,
  tableId?: string,
  tableName?: string,
  preferredField?: string,
): readonly Row[] {
  if (!sourceId) return ctx.layerRows ?? []
  const tbl = resolveSourceTable(sourceId, ctx, tableId, tableName, preferredField)
  if (tbl) return tbl.rows
  return ctx.layerRows ?? []
}

function parseFieldBindingToken(
  rawField: string,
  explicitSourceId: string | undefined,
  explicitTableId: string | undefined,
  explicitTableName: string | undefined,
  dataSources: readonly DataSourceDef[],
): {
  sourceId?: string
  tableId?: string
  tableName?: string
  fieldName: string
} {
  const trimmed = rawField.trim()
  if (!trimmed) return { sourceId: explicitSourceId, tableId: explicitTableId, tableName: explicitTableName, fieldName: "" }
  const parts = trimmed.split(".")
  if (parts.length >= 3) {
    const dsName = parts[0]!
    const tblName = parts[1]!
    const fieldName = parts.slice(2).join(".")
    const matchedDs =
      (explicitSourceId ? dataSources.find((d) => d.id === explicitSourceId) : undefined) ??
      dataSources.find((d) => d.name === dsName || d.id === dsName)
    return {
      sourceId: explicitSourceId ?? matchedDs?.id,
      tableId: explicitTableId,
      tableName: explicitTableName ?? tblName,
      fieldName,
    }
  }
  if (parts.length === 2) {
    const first = parts[0]!
    const second = parts[1]!
    const matchedDs =
      (explicitSourceId ? dataSources.find((d) => d.id === explicitSourceId) : undefined) ??
      dataSources.find((d) => d.name === first || d.id === first)
    if (matchedDs) {
      return {
        sourceId: matchedDs.id,
        tableId: explicitTableId,
        tableName: explicitTableName,
        fieldName: second,
      }
    }
    return {
      sourceId: explicitSourceId,
      tableId: explicitTableId,
      tableName: explicitTableName ?? first,
      fieldName: second,
    }
  }
  return {
    sourceId: explicitSourceId,
    tableId: explicitTableId,
    tableName: explicitTableName,
    fieldName: trimmed,
  }
}

/**
 * Resolves the latest dynamic value for a `relatedFields` entry (`生成数据字段`).
 */
export function resolveOptionRoleDynamicValue(
  entry: OptionRelatedFieldEntry,
  ctx: OptionRoleRuntimeContext,
  options?: { collectAllRows?: boolean },
): { found: boolean; value: unknown } {
  const field = entry.boundField?.trim()
  if (!field) return { found: false, value: undefined }
  const parsed = parseFieldBindingToken(
    field,
    entry.boundSourceId,
    entry.boundTableId,
    entry.boundTableName,
    ctx.dataSources,
  )
  const fieldName = parsed.fieldName || (field.includes(".") ? field.slice(field.lastIndexOf(".") + 1) : field)
  const hasExplicitTable = Boolean(parsed.tableId || parsed.tableName)

  const readCell = (row: Row | undefined): { found: boolean; value: unknown } => {
    if (!row) return { found: false, value: undefined }
    if (Object.prototype.hasOwnProperty.call(row, field)) return { found: true, value: row[field] }
    if (fieldName !== field && Object.prototype.hasOwnProperty.call(row, fieldName)) {
      return { found: true, value: row[fieldName] }
    }
    return { found: false, value: undefined }
  }

  const extractFromRows = (rows: readonly Row[]): { found: boolean; value: unknown } => {
    if (rows.length === 0) return { found: false, value: undefined }
    if (options?.collectAllRows) {
      const values: unknown[] = []
      let anyFound = false
      for (const row of rows) {
        const cell = readCell(row)
        if (cell.found) {
          anyFound = true
          if (cell.value !== undefined && cell.value !== null && String(cell.value).trim() !== "") {
            values.push(cell.value)
          }
        }
      }
      if (anyFound) return { found: true, value: values }
      return { found: false, value: undefined }
    }
    const cell = readCell(rows[0])
    if (cell.found) return cell
    for (let i = 1; i < rows.length; i++) {
      const c = readCell(rows[i])
      if (c.found && c.value !== undefined && c.value !== null) return c
    }
    return { found: false, value: undefined }
  }

  const sourceRows = parsed.sourceId
    ? getSourceRowsForBinding(parsed.sourceId, ctx, parsed.tableId, parsed.tableName, fieldName)
    : []
  const primaryRows =
    hasExplicitTable && sourceRows.length > 0
      ? sourceRows
      : ctx.layerRows && ctx.layerRows.length > 0
        ? ctx.layerRows
        : sourceRows

  const firstAttempt = extractFromRows(primaryRows)
  if (firstAttempt.found) return firstAttempt

  if (sourceRows !== primaryRows && sourceRows.length > 0) {
    const secondAttempt = extractFromRows(sourceRows)
    if (secondAttempt.found) return secondAttempt
  }

  // Cross-source fallback if user typed bare field name without picking sourceId
  if (!parsed.sourceId) {
    for (const ds of ctx.dataSources) {
      const candidateRows = getSourceRowsForBinding(ds.id, ctx, undefined, undefined, fieldName)
      const hit = extractFromRows(candidateRows)
      if (hit.found) return hit
    }
  }
  return { found: false, value: undefined }
}

/**
 * Evaluates a single `OptionConditionStyleEntry` (`扩展设置 -> 条件样式`) against rows.
 * Returns `{ matched: true, value }` when a branch or fallback applies.
 */
export function evaluateConditionStyleEntry(
  entry: OptionConditionStyleEntry,
  rows: readonly Row[],
  conditionContext: KitConditionContext,
): { matched: boolean; value: unknown } {
  const safeRows = rows.map((r) => ({ ...r }))
  for (const branch of entry.branches) {
    if (branch.conditionId === "__direct__") {
      if (!branch.directField) continue
      const hit = evaluateDirectJudgeRowFilter(safeRows, {
        field: branch.directField,
        operator: branch.directOperator ?? "eq",
        value: branch.directValue ?? "",
      })
      if (hit.length > 0) {
        return { matched: true, value: branch.value }
      }
      continue
    }
    const cond = conditionContext.conditions.find((c) => c.id === branch.conditionId)
    if (!cond) continue
    const hit = filterConditionRows(safeRows, cond, conditionContext)
    if (hit.length > 0) {
      return { matched: true, value: branch.value }
    }
  }
  if (entry.fallbackValue !== undefined) {
    return { matched: true, value: entry.fallbackValue }
  }
  return { matched: false, value: undefined }
}

function compareDraftRule(
  cellValue: unknown,
  op: string,
  target: string | number,
  maxValue?: string | number,
): boolean {
  const cNum = toFiniteNumber(cellValue)
  const tNum = toFiniteNumber(target)
  const cStr = cellValue == null ? "" : String(cellValue)
  const tStr = String(target ?? "")
  switch (op) {
    case "=":
    case "==":
    case "eq":
      return cNum !== null && tNum !== null ? cNum === tNum : cStr === tStr
    case "!=":
    case "neq":
      return cNum !== null && tNum !== null ? cNum !== tNum : cStr !== tStr
    case ">":
    case "gt":
      return cNum !== null && tNum !== null && cNum > tNum
    case ">=":
    case "gte":
      return cNum !== null && tNum !== null && cNum >= tNum
    case "<":
    case "lt":
      return cNum !== null && tNum !== null && cNum < tNum
    case "<=":
    case "lte":
      return cNum !== null && tNum !== null && cNum <= tNum
    case "between": {
      const mNum = toFiniteNumber(maxValue)
      return cNum !== null && tNum !== null && mNum !== null && cNum >= tNum && cNum <= mNum
    }
    default:
      return false
  }
}

function extractChartPropertyConditionMatch(
  rules: readonly Record<string, unknown>[],
  rows: readonly Row[],
  conditionContext: KitConditionContext,
): { matched: boolean; value: unknown } {
  for (const rule of rules) {
    const condId = typeof rule.conditionId === "string" ? rule.conditionId : ""
    const ruleValue = "color" in rule ? rule.color : rule.value
    if (condId && condId !== "__direct__") {
      const cond = conditionContext.conditions.find((c) => c.id === condId)
      if (!cond) continue
      const hit = filterConditionRows(
        rows.map((r) => ({ ...r })),
        cond,
        conditionContext,
      )
      if (hit.length > 0 && ruleValue !== undefined) {
        return { matched: true, value: ruleValue }
      }
      continue
    }
    const mode = typeof rule.mode === "string" ? rule.mode : "value"
    const op = typeof rule.op === "string" ? rule.op : "="
    const targetVal = rule.value as string | number
    const maxVal = rule.maxValue as string | number | undefined
    if (mode === "value" && rows.length > 0) {
      const hit = rows.some((row) =>
        Object.values(row).some((cell) => compareDraftRule(cell, op, targetVal, maxVal)),
      )
      if (hit && ruleValue !== undefined) return { matched: true, value: ruleValue }
    }
  }
  return { matched: false, value: undefined }
}

function resolveLayerFallbackRows(layer: EditableLayer, ctx: OptionRoleRuntimeContext): readonly Row[] {
  if (ctx.layerRows !== undefined) return ctx.layerRows
  const chartData = asRecord(layer.chart?.data)
  if (chartData) {
    if (typeof chartData.publicSourceId === "string" && chartData.publicSourceId) {
      const tblId = typeof chartData.publicTableId === "string" ? chartData.publicTableId : undefined
      const rows = getSourceRowsForBinding(chartData.publicSourceId, ctx, tblId)
      if (rows.length > 0) return rows
    }
    if (Array.isArray(chartData.rows) && chartData.rows.length > 0) {
      return chartData.rows as Row[]
    }
  }
  const kitRec = asRecord(layer.kit)
  const kitSourceId =
    (typeof kitRec?.publicSourceId === "string" ? kitRec.publicSourceId : "")
    || (typeof asRecord(kitRec?.options)?.__dt_public_source_id === "string"
      ? String(asRecord(kitRec?.options)?.__dt_public_source_id)
      : "")
    || (typeof asRecord(layer.kit?.source?.options)?.__dt_public_source_id === "string"
      ? String(asRecord(layer.kit?.source?.options)?.__dt_public_source_id)
      : "")
  if (kitSourceId) {
    const rows = getSourceRowsForBinding(kitSourceId, ctx)
    if (rows.length > 0) return rows
  }
  if (layer.widgetConfig?.dataFilterTableId) {
    const rows = getSourceRowsForBinding(layer.widgetConfig.dataFilterTableId, ctx)
    if (rows.length > 0) return rows
  }
  const relatedFields = layer.widgetConfig?.optionRoleMeta?.relatedFields
  if (relatedFields) {
    for (const entry of Object.values(relatedFields)) {
      if (entry?.boundSourceId) {
        const rows = getSourceRowsForBinding(entry.boundSourceId, ctx)
        if (rows.length > 0) return rows
      }
    }
  }
  return []
}

export function applyWidgetConfigRowFilter(
  layer: EditableLayer,
  rows: readonly Row[],
  ctx: OptionRoleRuntimeContext,
): readonly Row[] {
  const wc = layer.widgetConfig
  const filterEnabled =
    wc?.dataFilterEnabled !== undefined
      ? Boolean(wc.dataFilterEnabled)
      : (wc?.dataFilterMode ?? "no-condition") !== "no-condition"
  if (!filterEnabled || !wc?.dataFilterMode || wc.dataFilterMode === "no-condition") {
    return rows
  }
  let spec: DataFilterConfig | undefined
  if (wc.dataFilterMode === "data-row") {
    spec = {
      enabled: true,
      mode: "rowIndex",
      rowIndex: Number(wc.dataFilterRowNum ?? wc.dataFilterValue) || 1,
    }
  } else if (wc.dataFilterMode === "data-rows") {
    const rawCount =
      wc.dataFilterRowsCount ??
      (wc.dataFilterValue !== undefined && wc.dataFilterValue !== ""
        ? Number(wc.dataFilterValue)
        : undefined)
    spec = {
      enabled: true,
      mode: "limit",
      startRow: Number(wc.dataFilterStartRowNum) || 1,
      limitCount: rawCount,
    }
  } else if (wc.dataFilterMode === "data-condition") {
    spec = { enabled: true, mode: "condition", conditionId: wc.dataFilterConditionId }
  } else if (wc.dataFilterMode === "direct-judge") {
    spec = {
      enabled: true,
      mode: "direct",
      directSourceId: wc.dataFilterSourceId,
      directTableId: wc.dataFilterTableId,
      directField: wc.dataFilterField,
      directOperator: wc.dataFilterOperator ?? "eq",
      directValue: wc.dataFilterDirectValue ?? wc.dataFilterValue ?? "",
    }
  }
  if (!spec) return rows
  return applyUniversalRowFilter(rows, spec, ctx.conditionContext, undefined, {
    primarySourceId: wc.dataBinding?.sourceId ?? wc.fieldMappings?.[0]?.sourceId,
    primaryTableId: wc.dataBinding?.tableId ?? wc.fieldMappings?.[0]?.tableId,
    dataSources: ctx.dataSources,
    resolvedTablesBySourceId: ctx.resolvedTablesBySourceId,
  })
}

/**
 * Evaluates all dynamic property overrides on a layer in deterministic order:
 * 0) `widgetConfig.dataBinding` (表格 / 报表 / 词云外部数据表绑定) & `reportCellBindings` & `fieldMappings`
 * 1) `optionRoleMeta.relatedFields` (动态数据项)
 * 2) `optionRoleMeta.conditionStyles` (扩展设置 -> 条件样式)
 * 3) `chart.data.propertyConditionStyles` (图表属性条件样式)
 * Never mutates `layer` in place.
 */
export function evaluateOptionRoleOverrides(
  layer: EditableLayer,
  ctx: OptionRoleRuntimeContext,
): EditableLayer {
  const wc = layer.widgetConfig
  const meta = wc?.optionRoleMeta
  const chartData = asRecord(layer.chart?.data)
  const nestedChartObj = asRecord(chartData?.chart)
  // DEF-BOARD-34: canonical path is `chart.data.propertyConditionStyles`, with legacy fallback.
  const propCondStyles =
    asRecord(chartData?.propertyConditionStyles) ?? asRecord(nestedChartObj?.propertyConditionStyles)
  const hasFieldMappings = Boolean(wc?.fieldMappings && wc.fieldMappings.length > 0)
  const hasDataBinding = Boolean(wc?.dataBinding?.sourceId)
  const hasReportCellBindings = Boolean(
    wc?.reportCellBindings && Object.keys(wc.reportCellBindings).length > 0,
  )
  const hasRelated = Boolean(meta?.relatedFields && Object.keys(meta.relatedFields).length > 0)
  const hasCondStyles = Boolean(meta?.conditionStyles && Object.keys(meta.conditionStyles).length > 0)
  const hasPropCondStyles = Boolean(propCondStyles && Object.keys(propCondStyles).length > 0)
  if (
    !hasFieldMappings &&
    !hasDataBinding &&
    !hasReportCellBindings &&
    !hasRelated &&
    !hasCondStyles &&
    !hasPropCondStyles
  ) {
    return layer
  }

  let nextLayer = layer
  const rawFallbackRows = resolveLayerFallbackRows(layer, ctx)
  const effectiveRows = ctx.layerRowsAlreadyFiltered
    ? rawFallbackRows
    : applyWidgetConfigRowFilter(nextLayer, rawFallbackRows, ctx)

  // 0a) External table / wordCloud binding (`widgetConfig.dataBinding`)
  if (hasDataBinding && wc?.dataBinding?.sourceId) {
    const binding = wc.dataBinding
    const tbl = resolveSourceTable(binding.sourceId, ctx, binding.tableId)
    if (tbl) {
      const filteredRows = applyWidgetConfigRowFilter(nextLayer, tbl.rows, ctx)
      if (nextLayer.presetId === "text-word-cloud") {
        const inferredCols =
          tbl.columns.length > 0
            ? tbl.columns
            : filteredRows[0]
              ? Object.keys(filteredRows[0])
              : []
        const wordCol = binding.wordField || inferredCols[0] || ""
        const weightCol = binding.weightField || inferredCols[1] || ""
        if (wordCol) {
          const words: { label: string; weight: number }[] = []
          for (const row of filteredRows) {
            const rawLabel = row[wordCol]
            const label = rawLabel == null ? "" : String(rawLabel).trim()
            if (!label) continue
            const rawWeight = weightCol ? toFiniteNumber(row[weightCol]) : 50
            const weight = rawWeight !== null && rawWeight > 0 ? rawWeight : 10
            words.push({ label, weight })
          }
          if (words.length > 0) {
            nextLayer = {
              ...nextLayer,
              widgetConfig: {
                ...nextLayer.widgetConfig,
                textWords: words,
              },
            }
          }
        }
      } else if (
        nextLayer.presetId === "text-table" ||
        nextLayer.presetId === "text-table-index" ||
        nextLayer.presetId === "text-report"
      ) {
        const allCols =
          tbl.columns.length > 0
            ? tbl.columns
            : filteredRows[0]
              ? Object.keys(filteredRows[0])
              : []
        const cols =
          binding.columns && binding.columns.length > 0
            ? binding.columns.filter((c) => allCols.includes(c) || filteredRows.some((r) => c in r))
            : allCols
        if (cols.length > 0) {
          const textRows = filteredRows.map((row) =>
            cols.map((col) => {
              const v = row[col]
              if (v === null || v === undefined) return ""
              return typeof v === "object" ? JSON.stringify(v) : String(v)
            }),
          )
          nextLayer = {
            ...nextLayer,
            widgetConfig: {
              ...nextLayer.widgetConfig,
              textColumns: cols,
              textRows,
            },
          }
        }
      }
    }
  }

  // 0b) Report per-cell independent bindings (`widgetConfig.reportCellBindings`)
  if (hasReportCellBindings && wc?.reportCellBindings) {
    const baseRows = (nextLayer.widgetConfig?.textRows ?? []).map((r) => [...r])
    let modified = false
    for (const [cellKey, cellBinding] of Object.entries(wc.reportCellBindings)) {
      const [rStr, cStr] = cellKey.split(",")
      const rIdx = Number(rStr)
      const cIdx = Number(cStr)
      if (!Number.isInteger(rIdx) || !Number.isInteger(cIdx) || rIdx < 0 || cIdx < 0) continue
      const tbl = resolveSourceTable(cellBinding.sourceId, ctx, cellBinding.tableId, undefined, cellBinding.field)
      if (!tbl || tbl.rows.length === 0) continue
      const row = tbl.rows[Math.max(0, Math.min(cellBinding.rowIndex ?? 0, tbl.rows.length - 1))]
      if (!row || !Object.prototype.hasOwnProperty.call(row, cellBinding.field)) continue
      while (baseRows.length <= rIdx) baseRows.push([])
      while (baseRows[rIdx]!.length <= cIdx) baseRows[rIdx]!.push("")
      const rawVal = row[cellBinding.field]
      baseRows[rIdx]![cIdx] = rawVal == null ? "" : String(rawVal)
      modified = true
    }
    if (modified) {
      nextLayer = {
        ...nextLayer,
        widgetConfig: {
          ...nextLayer.widgetConfig,
          textRows: baseRows,
        },
      }
    }
  }

  // 0c) Persisted field mappings (`widgetConfig.fieldMappings`)
  if (hasFieldMappings && wc?.fieldMappings) {
    for (const mapping of wc.fieldMappings) {
      const srcField = mapping.sourceField?.trim()
      const targetProp = mapping.targetProp?.trim()
      if (!targetProp) continue
      const collectAllRows = isMultiSourceMediaKey(nextLayer, targetProp)
      let resolved: { found: boolean; value: unknown } = { found: false, value: undefined }
      if (srcField) {
        const entry: OptionRelatedFieldEntry = {
          key: targetProp,
          label: targetProp,
          boundSourceId: mapping.sourceId,
          boundTableId: mapping.tableId,
          boundField: srcField,
        }
        resolved = resolveOptionRoleDynamicValue(
          entry,
          { ...ctx, layerRows: effectiveRows },
          collectAllRows ? { collectAllRows: true } : undefined,
        )
      }
      if (resolved.found) {
        nextLayer = applyOptionPropertyValue(nextLayer, targetProp, resolved.value)
      } else if (mapping.defaultValue !== undefined && mapping.defaultValue !== "") {
        nextLayer = applyOptionPropertyValue(nextLayer, targetProp, mapping.defaultValue)
      }
    }
  }

  // 1) Dynamic data items (`relatedFields`)
  if (hasRelated && meta?.relatedFields) {
    for (const [optKey, entry] of Object.entries(meta.relatedFields)) {
      if (!entry?.boundField) continue
      const collectAllRows = isMultiSourceMediaKey(nextLayer, optKey)
      const resolved = resolveOptionRoleDynamicValue(
        entry,
        { ...ctx, layerRows: effectiveRows },
        collectAllRows ? { collectAllRows: true } : undefined,
      )
      if (resolved.found) {
        nextLayer = applyOptionPropertyValue(nextLayer, optKey, resolved.value)
      }
    }
  }

  // 2) Extension hover condition styles (`optionRoleMeta.conditionStyles`)
  if (hasCondStyles && meta?.conditionStyles) {
    for (const [optKey, entry] of Object.entries(meta.conditionStyles)) {
      if (!entry || !Array.isArray(entry.branches) || entry.branches.length === 0) continue
      const match = evaluateConditionStyleEntry(entry, effectiveRows, ctx.conditionContext)
      if (match.matched) {
        nextLayer = applyOptionPropertyValue(nextLayer, optKey, match.value)
      }
    }
  }

  // 3) Chart property condition styles (`chart.data.propertyConditionStyles`)
  if (hasPropCondStyles && propCondStyles) {
    for (const [fieldKey, rawEntry] of Object.entries(propCondStyles)) {
      if (fieldKey === "colors") continue
      if (Array.isArray(rawEntry)) {
        const hit = extractChartPropertyConditionMatch(
          rawEntry.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object")),
          effectiveRows,
          ctx.conditionContext,
        )
        if (hit.matched) {
          nextLayer = applyOptionPropertyValue(nextLayer, `chart.${fieldKey}`, hit.value)
        }
      } else if (rawEntry && typeof rawEntry === "object") {
        const entry = rawEntry as OptionConditionStyleEntry
        if (Array.isArray(entry.branches) && entry.branches.length > 0) {
          const hit = evaluateConditionStyleEntry(entry, effectiveRows, ctx.conditionContext)
          if (hit.matched) {
            nextLayer = applyOptionPropertyValue(nextLayer, `chart.${fieldKey}`, hit.value)
          }
        }
      }
    }
  }

  return nextLayer
}
