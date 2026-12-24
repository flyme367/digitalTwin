/**
 * FlatBuffers `DTKT` kit snapshot encoder for native Bevy/egui rendering.
 * Publish-safe: NEVER imports React, shadcn, or src/kits/data/*.json.
 */

import * as flatbuffers from "flatbuffers"
import {
  BINARY_ASSET_EXT_RE,
  extractProjectAssetMime,
  isBinaryAssetUrl,
  isBrowserImageProjectAssetUrl,
  isNonImageMediaUrl,
  isVideoTextureUrl,
} from "@/lib/canvasImages"
import type { EditableLayer } from "@/lib/editorTypes"
import { normalizeKitPieceAssetUrls, type KitScene3dPayload } from "@/lib/kitScene3dBridge"
import {
  hasUnsafeUriScheme,
  isBuiltinSchemeUri,
  isKitScene3dUrlKey,
  isSafeDataImageUri,
  isSafeMediaStreamUrl,
  isSafeWireUrl,
  optSafeAssetUrl,
  optSafeMediaStreamUrl,
} from "@/lib/urlSafety"
import {
  KitAlign,
  KitBorderStyle,
  KitButtonStateStyleT,
  KitFillStyleT,
  KitGradientStopT,
  KitImageFit,
  KitItemT,
  KitKind,
  KitNinePatchT,
  KitOptBoolT,
  KitOptFileT,
  KitOptFloatT,
  KitOptIntT,
  KitOptMapT,
  KitOptStrT,
  KitOptValue,
  KitOptValueBoxT,
  KitOptVecT,
  KitOptionEntryT,
  KitPiece3dT,
  KitScene3dT,
  KitShapeKind,
  KitSnapshot,
  KitSnapshotT,
  KitStateOptionsEntryT,
  KitTabPosition,
  KitTableRowT,
  KitTextStyleT,
  KitVAlign,
} from "./protocol/kit"
import type { ReferenceKitPiece } from "./types"
import { filteredKitRows } from "./chartAdapter"
import {
  collectKitTextureUrls,
  extractKitTreeItems,
  kitBoolean,
  kitChoiceItems,
  kitColorRgba,
  kitFileUrl,
  kitGradient,
  kitNumber,
  kitPair,
  kitRecord,
  kitString,
  kitTabIndex,
  kitTabLabels,
  kitTextFont,
  kitWidgetKind,
  resolveKitTextContent,
} from "./runtime"
import { defaultKitWeatherSample } from "./weather"
import { readTopologyConnectorBinding, resolveTopologyFlowBinding } from "@/lib/topologyRuntime"

const MAX_ITEMS = 256
const MAX_ROWS = 256
const MAX_COLS = 32
const MAX_STOPS = 16
const MAX_TEXT = 4096
const MAX_SCENE3D_DEPTH = 40
const SCENE3D_IMAGE_EXT_RE = /\.(webp|png|jpe?g|svg|gif|bmp)(\?.*)?$/i

const KIT_KIND_BY_WIDGET_TYPE: Record<string, KitKind> = {
  "widget.group.panel": KitKind.Panel,
  "widget.group.popup": KitKind.Popup,
  "widget.basic.card": KitKind.Card,
  "widget.basic.card-v2": KitKind.Card,
  "widget.basic.button": KitKind.Button,
  "widget.basic.button-v2": KitKind.Button,
  "widget.group.buttons": KitKind.ButtonGroup,
  "widget.group.buttons-v2": KitKind.ButtonGroup,
  "widget.group.panel-tab": KitKind.PanelTab,
  "widget.group.tab": KitKind.PanelTab,
  "widget.basic.weather-v2": KitKind.Weather,
  "widget.basic.table-v2": KitKind.Table,
  "widget.basic.table-v3": KitKind.Table,
  "widget.basic.text": KitKind.Text,
  "widget.basic.paragraph": KitKind.Text,
  "widget.basic.trend": KitKind.Trend,
  "widget.group.list": KitKind.List,
  "widget.group.list-v2": KitKind.List,
  "widget.basic.graphical": KitKind.Graphical,
  "widget.3d.city-builder": KitKind.Scene3D,
  "widget.basic.main-video1": KitKind.MainVisual,
  "widget.basic.main-video2": KitKind.MainVisual,
  "widget.basic.main-video3": KitKind.MainVisual,
  "widget.basic.dropdown-v2": KitKind.Dropdown,
  "widget.basic.search": KitKind.Search,
  "widget.basic.progress-bar": KitKind.ProgressBar,
  "widget.basic.iframe": KitKind.Iframe,
  "widget.basic.timer": KitKind.Clock,
  "widget.basic.timer-v2": KitKind.Clock,
  "widget.basic.calendar": KitKind.Calendar,
  "widget.basic.timing": KitKind.Timing,
  "widget.basic.time-scale": KitKind.TimeScale,
  "widget.basic.timeSelect": KitKind.TimeSelect,
  "widget.basic.calendar-selector": KitKind.TimeRange,
  "widget.basic.ai-chat": KitKind.AiChat,
  "widget.map.gis2d": KitKind.Gis2d,
  "widget.basic.checkbox": KitKind.Checkbox,
  "widget.basic.input": KitKind.Input,
  "widget.basic.switch": KitKind.Switch,
  "widget.basic.number-slider": KitKind.NumberSlider,
  "widget.basic.time-slider": KitKind.TimeSlider,
  "widget.basic.color": KitKind.ColorPicker,
  "widget.basic.upload": KitKind.Upload,
  "widget.basic.tree": KitKind.Tree,
  "widget.25d.equipment": KitKind.ProcessEquipment25d,
  "widget.25d.process-chain": KitKind.ProcessChain25d,
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

function boundText(value: string): string {
  return value.length > MAX_TEXT ? value.slice(0, MAX_TEXT) : value
}

/** Pack a CSS/hex/gradient color input into Bevy's big-endian `0xRRGGBBAA` uint32. */
function packColorUint32(value: unknown, fallback = 0): number {
  if (value === undefined || value === null) return fallback
  const rgba = kitColorRgba(value)
  if (!rgba) return fallback
  const r = Math.max(0, Math.min(255, Math.round(rgba.r)))
  const g = Math.max(0, Math.min(255, Math.round(rgba.g)))
  const b = Math.max(0, Math.min(255, Math.round(rgba.b)))
  const a = Math.max(0, Math.min(255, Math.round(rgba.a * 255)))
  return (((r & 0xff) << 24) | ((g & 0xff) << 16) | ((b & 0xff) << 8) | (a & 0xff)) >>> 0
}

function mapAlign(raw?: string, fallback: KitAlign = KitAlign.Center): KitAlign {
  const low = (raw ?? "").toLowerCase()
  if (low === "left" || low === "flex-start" || low === "start") return KitAlign.Left
  if (low === "right" || low === "flex-end" || low === "end") return KitAlign.Right
  if (low === "center") return KitAlign.Center
  return fallback
}

function mapVAlign(raw?: string, fallback: KitVAlign = KitVAlign.Middle): KitVAlign {
  const low = (raw ?? "").toLowerCase()
  if (low === "top" || low === "flex-start" || low === "start") return KitVAlign.Top
  if (low === "bottom" || low === "flex-end" || low === "end") return KitVAlign.Bottom
  if (low === "middle" || low === "center") return KitVAlign.Middle
  return fallback
}

function mapBorderStyle(raw?: string): KitBorderStyle {
  const low = (raw ?? "").toLowerCase()
  if (low === "dashed") return KitBorderStyle.Dashed
  if (low === "dotted") return KitBorderStyle.Dotted
  if (low === "none") return KitBorderStyle.None
  return KitBorderStyle.Solid
}

function mapImageFit(rawFit: string, useNinePatch: boolean): KitImageFit {
  if (useNinePatch) return KitImageFit.NinePatch
  const low = rawFit.toLowerCase()
  if (low === "contain") return KitImageFit.Contain
  if (low === "cover") return KitImageFit.Cover
  if (low === "tile" || low === "repeat") return KitImageFit.Tile
  return KitImageFit.Stretch
}

function mapNinePatch(raw: unknown): KitNinePatchT | null {
  const rec = kitRecord(raw)
  if (!rec) return null
  return new KitNinePatchT(
    clamp(kitNumber(rec.top, 0), 0, 4096),
    clamp(kitNumber(rec.right, 0), 0, 4096),
    clamp(kitNumber(rec.bottom, 0), 0, 4096),
    clamp(kitNumber(rec.left, 0), 0, 4096),
  )
}

function mapTabPosition(raw: unknown): KitTabPosition {
  const low = kitString(raw, "top").toLowerCase()
  if (low === "bottom") return KitTabPosition.Bottom
  if (low === "left") return KitTabPosition.Left
  if (low === "right") return KitTabPosition.Right
  return KitTabPosition.Top
}

function mapShapeKind(raw: unknown): KitShapeKind {
  const low = kitString(raw, "rectangle").toLowerCase()
  if (low.includes("circle")) return KitShapeKind.Circle
  if (low.includes("ellipse")) return KitShapeKind.Ellipse
  if (low.includes("lozenge") || low.includes("diamond")) return KitShapeKind.Diamond
  if (low.includes("triangle")) return KitShapeKind.Triangle
  if (low.includes("trapezoid") || low.includes("ladder")) return KitShapeKind.Trapezoid
  if (low.includes("parallelogram")) return KitShapeKind.Parallelogram
  if (low.includes("svg")) return KitShapeKind.Svg
  if (low.includes("line")) return KitShapeKind.Line
  return KitShapeKind.Rect
}

function extractRawUrlCandidate(raw: unknown): string {
  if (typeof raw === "string") return raw
  const rec = kitRecord(raw)
  if (!rec) return ""
  return kitString(rec.url ?? rec.relativePath ?? rec.path ?? rec.src)
}

function registerUrl(raw: unknown, mediaUrls: Map<string, string>): string {
  const candidate = extractRawUrlCandidate(raw)
  if (!candidate || !isSafeWireUrl(candidate)) return ""
  const normalized = isBuiltinSchemeUri(candidate) ? candidate : kitFileUrl(candidate)
  if (!normalized) return ""
  const bounded = boundText(normalized)
  if (isBuiltinSchemeUri(bounded)) return bounded
  const safeAsset = optSafeAssetUrl(bounded)
  if (!safeAsset) return ""
  mediaUrls.set(safeAsset, safeAsset)
  return safeAsset
}

function registerScene3dAssetUrl(
  rawUrl: string,
  mediaUrls: Map<string, string>,
  binaryAssetUrls: Map<string, string>,
): void {
  if (!rawUrl || !isSafeWireUrl(rawUrl) || isBuiltinSchemeUri(rawUrl)) return
  const normalized = kitFileUrl(rawUrl)
  if (!normalized) return
  const bounded = optSafeAssetUrl(boundText(normalized))
  if (!bounded) return
  const cleanPath = bounded.split(/[?#]/)[0] ?? ""
  if (isBinaryAssetUrl(bounded, { allowOctetStream: true })) {
    if (!binaryAssetUrls.has(bounded)) {
      binaryAssetUrls.set(bounded, bounded)
    }
    return
  }
  if (isVideoTextureUrl(bounded)) {
    if (!mediaUrls.has(bounded)) {
      mediaUrls.set(bounded, bounded)
    }
    return
  }
  if (!isNonImageMediaUrl(bounded) || bounded.startsWith("data:image/")) {
    if (
      bounded.startsWith("data:image/") ||
      bounded.startsWith("/kits/") ||
      SCENE3D_IMAGE_EXT_RE.test(cleanPath) ||
      isBrowserImageProjectAssetUrl(bounded)
    ) {
      if (!mediaUrls.has(bounded)) {
        mediaUrls.set(bounded, bounded)
      }
    }
  }
}

function collectScene3dAssetUrls(
  value: unknown,
  mediaUrls: Map<string, string>,
  binaryAssetUrls: Map<string, string>,
  depth = 0,
): void {
  if (!value || depth > MAX_SCENE3D_DEPTH) return
  if (typeof value === "string") {
    if (!isSafeWireUrl(value)) return
    const cleanPath = value.split(/[?#]/)[0] ?? ""
    if (
      value.startsWith("/kits/") ||
      value.startsWith("./kits/") ||
      value.startsWith("kits/") ||
      /^data:image\//i.test(value) ||
      BINARY_ASSET_EXT_RE.test(cleanPath) ||
      isVideoTextureUrl(value) ||
      SCENE3D_IMAGE_EXT_RE.test(cleanPath) ||
      extractProjectAssetMime(value) !== null
    ) {
      registerScene3dAssetUrl(value, mediaUrls, binaryAssetUrls)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectScene3dAssetUrls(item, mediaUrls, binaryAssetUrls, depth + 1)
    }
    return
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    if (rec.__opt_type === "file" || rec.relativePath !== undefined || rec.url !== undefined) {
      const rawCandidate = extractRawUrlCandidate(rec)
      if (rawCandidate) registerScene3dAssetUrl(rawCandidate, mediaUrls, binaryAssetUrls)
    }
    for (const entry of Object.values(rec)) {
      collectScene3dAssetUrls(entry, mediaUrls, binaryAssetUrls, depth + 1)
    }
  }
}

function buildFillStyle(
  opts: {
    bgRaw?: unknown
    bgEnabled?: boolean
    bgImageRaw?: unknown
    bgFit?: string
    useNinePatch?: boolean
    ninePatchRaw?: unknown
    borderColorRaw?: unknown
    borderWidth?: number
    borderStyle?: string
    borderRadius?: number
  },
  mediaUrls: Map<string, string>,
): KitFillStyleT {
  const bgEnabled = opts.bgEnabled !== false
  const gradient = bgEnabled ? kitGradient(opts.bgRaw) : undefined
  let bgColor = 0
  let gradientAngle = 0
  let gradientStops: KitGradientStopT[] = []

  if (bgEnabled && gradient && gradient.colors.length > 1) {
    gradientAngle = gradient.radial ? -9999 : clamp(gradient.angle, -3600, 3600)
    gradientStops = gradient.colors
      .slice(0, MAX_STOPS)
      .map((s) => new KitGradientStopT(packColorUint32(s.color, 0), clamp(s.position, 0, 1)))
  } else if (bgEnabled && opts.bgRaw !== undefined) {
    bgColor = packColorUint32(opts.bgRaw, 0)
  }

  const bgImageKey = registerUrl(opts.bgImageRaw, mediaUrls)
  const useNP = Boolean(opts.useNinePatch)
  const ninePatch = useNP ? mapNinePatch(opts.ninePatchRaw) : null
  const bgFit = mapImageFit(opts.bgFit ?? "stretch", useNP && ninePatch !== null)

  const borderStyle = mapBorderStyle(opts.borderStyle)
  const rawBorderColor =
    borderStyle === KitBorderStyle.None ? 0 : packColorUint32(opts.borderColorRaw, 0)
  const rawBorderWidth =
    rawBorderColor === 0 || borderStyle === KitBorderStyle.None
      ? 0
      : clamp(opts.borderWidth ?? 0, 0, 64)

  return new KitFillStyleT(
    bgColor,
    gradientAngle,
    gradientStops,
    bgImageKey,
    bgFit,
    ninePatch,
    rawBorderColor,
    rawBorderWidth,
    borderStyle,
    clamp(opts.borderRadius ?? 0, 0, 1024),
  )
}

function buildTextStyle(opts: {
  fontRaw?: unknown
  fallbackSize?: number
  fallbackColor?: string
  align?: unknown
  vAlign?: unknown
  letterSpacing?: unknown
  lineHeight?: unknown
  shadowColor?: unknown
  shadowBlur?: unknown
  shadowOffset?: unknown
  defaultAlign?: KitAlign
  defaultVAlign?: KitVAlign
}): KitTextStyleT {
  const rec = kitRecord(opts.fontRaw)
  const parsed = kitTextFont(opts.fontRaw, opts.fallbackSize ?? 14, opts.fallbackColor ?? "#ffffff")
  const color = rec?.color !== undefined
    ? packColorUint32(rec.color, 0xffffffff)
    : packColorUint32(opts.fallbackColor ?? "#ffffff", 0xffffffff)
  const align = mapAlign(kitString(opts.align, parsed.align ?? ""), opts.defaultAlign ?? KitAlign.Center)
  const vAlign = mapVAlign(
    kitString(opts.vAlign, parsed.vAlign ?? ""),
    opts.defaultVAlign ?? KitVAlign.Middle,
  )
  const blur = kitNumber(opts.shadowBlur, 0)
  const glowColor = blur > 0 ? packColorUint32(opts.shadowColor, 0) : 0
  const [offX, offY] = kitPair(opts.shadowOffset, [0, 0])

  return new KitTextStyleT(
    clamp(parsed.size, 1, 512),
    color,
    parsed.bold,
    parsed.italic,
    parsed.underline,
    parsed.lineThrough,
    clamp(kitNumber(opts.letterSpacing, 0), -64, 256),
    clamp(kitNumber(opts.lineHeight ?? parsed.lineHeight, 1.2), 0.5, 10),
    align,
    vAlign,
    glowColor,
    clamp(Math.max(0, blur), 0, 128),
    clamp(offX, -256, 256),
    clamp(offY, -256, 256),
  )
}

function buildStateStyle(
  fillOpts: Parameters<typeof buildFillStyle>[0],
  textOpts: Parameters<typeof buildTextStyle>[0],
  mediaUrls: Map<string, string>,
): KitButtonStateStyleT {
  return new KitButtonStateStyleT(buildFillStyle(fillOpts, mediaUrls), buildTextStyle(textOpts))
}

function extractEffectiveSource(layer: EditableLayer): {
  source: NonNullable<EditableLayer["kit"]>["source"]
  opts: Record<string, unknown>
} {
  const source = layer.kit!.source
  const baseOpts = kitRecord(source.options) ?? {}
  const stateKey = layer.kit?.activeStateId ?? kitString(source.state, "")
  const statesOpts = kitRecord(source.statesOptions)
  const stateOverlay = stateKey && statesOpts ? kitRecord(statesOpts[stateKey]) : undefined
  return {
    source,
    opts: stateOverlay ? { ...baseOpts, ...stateOverlay } : { ...baseOpts },
  }
}

function buildBaseContainerFill(
  layer: EditableLayer,
  opts: Record<string, unknown>,
  mediaUrls: Map<string, string>,
): KitFillStyleT {
  const bgColorRaw = opts["background-color"] ?? opts["bg-color"] ?? layer.panelBackground
  const bgEnabled = opts.background !== false && !(layer.kit?.transparentBg && !opts["background-color"] && !opts["bg-color"])
  return buildFillStyle(
    {
      bgRaw: bgColorRaw,
      bgEnabled,
      bgImageRaw:
        layer.kit?.panelBackgroundImage ??
        layer.kit?.bgImage ??
        opts["background-default-image"] ??
        opts["background-image"],
      bgFit: layer.kit?.panelBackgroundFillMode ?? layer.kit?.bgFit ?? kitString(opts["background-fill-type"], "stretch"),
      useNinePatch: Boolean(layer.kit?.ninePatch) || kitBoolean(opts["use-nine-patch"] ?? opts["use-nine-patch-default"], false),
      ninePatchRaw: layer.kit?.ninePatch ?? opts["nine-patch"] ?? opts["nine-patch-default"],
      borderColorRaw: layer.borderColor ?? opts["border-color"] ?? opts["border-default-color"],
      borderWidth: layer.borderWidth ?? kitNumber(opts["border-width"] ?? opts["border-size"] ?? opts["border-default-width"], 0),
      borderStyle: layer.kit?.borderStyle ?? kitString(opts["border-style"] ?? opts["border-default-style"], "solid"),
      borderRadius: layer.borderRadius ?? kitNumber(opts["border-radius"] ?? opts["border-default-radius"], 0),
    },
    mediaUrls,
  )
}

function encodeTableFields(
  layer: EditableLayer,
  source: NonNullable<EditableLayer["kit"]>["source"],
  opts: Record<string, unknown>,
  mediaUrls: Map<string, string>,
): {
  columns: string[]
  rows: KitTableRowT[]
  showIndex: boolean
  indexTitle: string
  headerHeight: number
  rowHeight: number
  rowGap: number
  headerFill: KitFillStyleT
  headerText: KitTextStyleT
  oddBg: number
  evenBg: number
  gridColor: number
  pageIndex: number
  pageCount: number
  showPager: boolean
  sliceStart: number
  allObjects: Record<string, unknown>[]
} {
  const rawCols = layer.widgetConfig?.textColumns ?? []
  const rawRows = layer.widgetConfig?.textRows ?? []
  const pd = kitRecord(source.privateData)
  const pdFields = Array.isArray(pd?.fields) ? pd.fields : []
  const filteredObjs = filteredKitRows(source)
  const columns = (
    rawCols.length > 0
      ? rawCols
      : pdFields.length > 0
        ? pdFields.map((f, idx) => {
            const rec = kitRecord(f)
            return kitString(rec?.alias ?? rec?.uid, `列${idx + 1}`)
          })
        : filteredObjs[0]
          ? Object.keys(filteredObjs[0]).filter((k) => !k.startsWith("__"))
          : []
  )
    .slice(0, MAX_COLS)
    .map((c) => boundText(kitString(c)))

  const allRowCells =
    rawRows.length > 0
      ? rawRows
      : filteredObjs.map((r) => columns.map((col, idx) => kitString(r[col] ?? Object.values(r)[idx], "")))

  const pageSize = Math.floor(kitNumber(opts["row-count"] ?? opts["page-size"], 0))
  const totalRows = allRowCells.length
  const pageCount = pageSize > 0 && totalRows > 0 ? Math.max(1, Math.ceil(totalRows / pageSize)) : 1
  const pageIndex = clamp(layer.kit?.activePageIndex ?? 0, 0, pageCount - 1)
  const sliceStart = pageSize > 0 ? pageIndex * pageSize : 0
  const sliceEnd = pageSize > 0 ? sliceStart + pageSize : MAX_ROWS
  const pagedRows = allRowCells.slice(sliceStart, sliceEnd).slice(0, MAX_ROWS)

  const tableRows = pagedRows.map(
    (cells) => new KitTableRowT(cells.slice(0, MAX_COLS).map((cell) => boundText(kitString(cell)))),
  )

  const rowBodyCluster = kitRecord(opts["table-row-body-cluster"])
  const firstRowIdx = Array.isArray(rowBodyCluster?.indexes) ? kitString(rowBodyCluster.indexes[0]) : ""
  const firstRowStyle = firstRowIdx ? kitRecord(rowBodyCluster?.[firstRowIdx]) : undefined

  const headerFill = buildFillStyle(
    {
      bgRaw: opts["header-bg-color"] ?? "#1e3a5f",
      bgImageRaw: opts["header-bg-image"],
      bgFit: kitString(opts["header-bg-image-fill-type"], "stretch"),
      useNinePatch: kitBoolean(opts["header-bg-image-use-nine-patch"], false),
      ninePatchRaw: opts["header-bg-image-nine-patch"],
      borderColorRaw: opts["table-header-line-horizontal-color"],
      borderWidth: kitNumber(opts["table-header-line-horizontal-width"], 0),
    },
    mediaUrls,
  )

  const headerText = buildTextStyle({
    fontRaw: opts["header-font"],
    fallbackSize: 13,
    fallbackColor: "#e2e8f0",
    align: opts["header-align"] ?? "center",
    defaultAlign: KitAlign.Center,
  })

  return {
    columns,
    rows: tableRows,
    showIndex: kitBoolean(opts.orderCols ?? opts["order-fixed"], false),
    indexTitle: boundText(kitString(opts["order-name"], "#")),
    headerHeight: clamp(kitNumber(opts["header-height"], 32), 4, 512),
    rowHeight: clamp(kitNumber(opts["table-row-height"] ?? opts["row-heihgt"] ?? opts["row-height"], 30), 4, 512),
    rowGap: clamp(kitNumber(opts["row-spacing"], 0), 0, 256),
    headerFill,
    headerText,
    oddBg: packColorUint32(opts["row-bg-color-odd"] ?? firstRowStyle?.["row-bg-color"] ?? opts["row-bg-color"], 0),
    evenBg: packColorUint32(opts["row-bg-color-even"] ?? opts["row-bg-color"], 0),
    gridColor: packColorUint32(
      opts["table-cell-line-horizontal-color"] ?? opts["table-cell-line-vertical-color"],
      0,
    ),
    pageIndex,
    pageCount,
    showPager: kitBoolean(opts.pagination, pageCount > 1),
    sliceStart,
    allObjects: filteredObjs,
  }
}

function formatMainVisualKpiValue(
  rawVal: unknown,
  formatSpec?: Record<string, unknown>,
): string {
  const str = kitString(rawVal, "").trim()
  if (!str) return ""
  const num = Number(str)
  if (!Number.isFinite(num) || !formatSpec) return str
  const isPercent = kitString(formatSpec["number-percentage-format"]) === "percent"
  const unitText = kitString(formatSpec["number-unit-text"], "")
  const decimals = Math.max(
    0,
    Math.min(6, Math.floor(kitNumber(formatSpec["number-decimal-places"], 2))),
  )
  const padZero = kitBoolean(formatSpec["number-complete-zero"], false)
  if (isPercent && Math.abs(num) <= 1.0) {
    const scaled = num * 100
    const formatted = padZero
      ? scaled.toFixed(decimals)
      : String(Number(scaled.toFixed(decimals)))
    return `${formatted}${unitText || "%"}`
  }
  const formatted = padZero
    ? num.toFixed(decimals)
    : String(Number(num.toFixed(decimals)))
  return unitText ? `${formatted}${unitText}` : formatted
}

function encodeKitOptValue(
  raw: unknown,
  depth: number,
): [KitOptValue, KitOptBoolT | KitOptFileT | KitOptFloatT | KitOptIntT | KitOptMapT | KitOptStrT | KitOptVecT | null] {
  if (depth > MAX_SCENE3D_DEPTH || raw === null || raw === undefined) {
    return [KitOptValue.NONE, null]
  }
  if (typeof raw === "boolean") {
    return [KitOptValue.KitOptBool, new KitOptBoolT(raw)]
  }
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return [KitOptValue.NONE, null]
    if (Number.isSafeInteger(raw)) {
      return [KitOptValue.KitOptInt, new KitOptIntT(BigInt(raw))]
    }
    return [KitOptValue.KitOptFloat, new KitOptFloatT(raw)]
  }
  if (typeof raw === "string") {
    if (
      hasUnsafeUriScheme(raw) ||
      (/^data:image\//i.test(raw.trim()) && !isSafeDataImageUri(raw))
    ) {
      return [KitOptValue.NONE, null]
    }
    return [KitOptValue.KitOptStr, new KitOptStrT(raw)]
  }
  if (Array.isArray(raw)) {
    if (depth + 1 > MAX_SCENE3D_DEPTH) return [KitOptValue.NONE, null]
    const boxes: KitOptValueBoxT[] = []
    for (const item of raw) {
      const [vt, vv] = encodeKitOptValue(item, depth + 1)
      if (vt !== KitOptValue.NONE && vv !== null) {
        boxes.push(new KitOptValueBoxT(vt, vv))
      }
    }
    return [KitOptValue.KitOptVec, new KitOptVecT(boxes)]
  }
  if (typeof raw === "object") {
    const rec = raw as Record<string, unknown>
    const keys = Object.keys(rec)
    const explicitFileWithPath =
      (rec.__opt_type === "file" || rec.optType === "file") &&
      !Array.isArray(rec.elementPath) &&
      (typeof rec.relativePath === "string" ||
        typeof rec.elementPath === "string" ||
        typeof rec.relativeDir === "string")
    const allowlistedFileObj =
      keys.length > 0 &&
      !Array.isArray(rec.elementPath) &&
      ("__opt_type" in rec || "optType" in rec || "relativePath" in rec || "relativeDir" in rec) &&
      keys.every(
        (k) =>
          k === "__opt_type" ||
          k === "optType" ||
          k === "relativePath" ||
          k === "elementPath" ||
          k === "relativeDir",
      )
    const isFileObj = explicitFileWithPath || allowlistedFileObj
    if (isFileObj) {
      const optType =
        typeof rec.__opt_type === "string"
          ? rec.__opt_type
          : typeof rec.optType === "string"
            ? rec.optType
            : null
      const relativePath =
        typeof rec.relativePath === "string" ? optSafeMediaStreamUrl(rec.relativePath) : null
      const elementPath =
        typeof rec.elementPath === "string" ? optSafeMediaStreamUrl(rec.elementPath) : null
      const relativeDir =
        typeof rec.relativeDir === "string" ? optSafeMediaStreamUrl(rec.relativeDir) : null
      return [
        KitOptValue.KitOptFile,
        new KitOptFileT(optType, relativePath, elementPath, relativeDir),
      ]
    }
    if (depth + 1 > MAX_SCENE3D_DEPTH) return [KitOptValue.NONE, null]
    return [KitOptValue.KitOptMap, new KitOptMapT(encodeKitOptionEntries(rec, depth + 1))]
  }
  return [KitOptValue.NONE, null]
}

function encodeKitOptionEntries(
  record: Record<string, unknown> | undefined,
  depth: number,
): KitOptionEntryT[] {
  if (!record || depth > MAX_SCENE3D_DEPTH) return []
  const entries: KitOptionEntryT[] = []
  for (const [key, raw] of Object.entries(record)) {
    if (typeof raw === "string" && isKitScene3dUrlKey(key) && !isSafeMediaStreamUrl(raw)) {
      continue
    }
    const [vt, vv] = encodeKitOptValue(raw, depth + 1)
    if (vt !== KitOptValue.NONE && vv !== null) {
      entries.push(new KitOptionEntryT(key, vt, vv))
    }
  }
  return entries
}

function encodeKitPiece3d(raw: unknown, depth: number): KitPiece3dT | null {
  if (depth > MAX_SCENE3D_DEPTH) return null
  const rec = kitRecord(raw)
  if (!rec) return null
  const uid = typeof rec.uid === "string" && rec.uid ? rec.uid : null
  const name = typeof rec.name === "string" && rec.name ? rec.name : null
  const pieceType = kitString(rec.type ?? rec.pieceType, "transform-node") || "transform-node"
  const options = encodeKitOptionEntries(kitRecord(rec.options), depth + 1)
  const rawStates = kitRecord(rec.statesOptions)
  const statesOptions: KitStateOptionsEntryT[] = []
  if (rawStates) {
    for (const [stateKey, stateVal] of Object.entries(rawStates)) {
      const stateRec = kitRecord(stateVal)
      if (!stateRec) continue
      statesOptions.push(
        new KitStateOptionsEntryT(stateKey, encodeKitOptionEntries(stateRec, depth + 1)),
      )
    }
  }
  const rawChildren = Array.isArray(rec.pieces)
    ? rec.pieces
    : Array.isArray(rec.pieceData)
      ? rec.pieceData
      : []
  const pieces: KitPiece3dT[] = []
  if (depth < MAX_SCENE3D_DEPTH) {
    for (const child of rawChildren) {
      const encodedChild = encodeKitPiece3d(child, depth + 1)
      if (encodedChild) pieces.push(encodedChild)
    }
  }
  return new KitPiece3dT(uid, name, pieceType, options, statesOptions, pieces)
}

function decodeKitOptUnionValue(
  valType: KitOptValue,
  val: KitOptBoolT | KitOptFileT | KitOptFloatT | KitOptIntT | KitOptMapT | KitOptStrT | KitOptVecT | null,
): unknown {
  if (!val) return undefined
  switch (valType) {
    case KitOptValue.KitOptBool:
      return (val as KitOptBoolT).val
    case KitOptValue.KitOptInt:
      return Number((val as KitOptIntT).val)
    case KitOptValue.KitOptFloat:
      return (val as KitOptFloatT).val
    case KitOptValue.KitOptStr: {
      const s = (val as KitOptStrT).val
      return typeof s === "string" ? s : s ? new TextDecoder().decode(s) : ""
    }
    case KitOptValue.KitOptFile: {
      const f = val as KitOptFileT
      const out: Record<string, unknown> = {}
      if (typeof f.optType === "string" && f.optType) out.__opt_type = f.optType
      if (typeof f.relativePath === "string" && f.relativePath) out.relativePath = f.relativePath
      if (typeof f.elementPath === "string" && f.elementPath) out.elementPath = f.elementPath
      if (typeof f.relativeDir === "string" && f.relativeDir) out.relativeDir = f.relativeDir
      return out
    }
    case KitOptValue.KitOptVec:
      return (val as KitOptVecT).items.map((box) => decodeKitOptUnionValue(box.valType, box.val))
    case KitOptValue.KitOptMap:
      return decodeKitOptionEntries((val as KitOptMapT).entries)
    default:
      return undefined
  }
}

function decodeKitOptionEntries(entries: readonly KitOptionEntryT[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const entry of entries) {
    if (typeof entry.key !== "string") continue
    const decoded = decodeKitOptUnionValue(entry.valType, entry.val)
    if (decoded !== undefined) {
      out[entry.key] = decoded
    }
  }
  return out
}

function decodeKitPiece3d(piece: KitPiece3dT): ReferenceKitPiece {
  const statesOptions: Record<string, Record<string, unknown>> = {}
  for (const st of piece.statesOptions) {
    if (typeof st.stateKey === "string") {
      statesOptions[st.stateKey] = decodeKitOptionEntries(st.options)
    }
  }
  return {
    ...(typeof piece.uid === "string" && piece.uid ? { uid: piece.uid } : {}),
    ...(typeof piece.name === "string" && piece.name ? { name: piece.name } : {}),
    type: typeof piece.pieceType === "string" ? piece.pieceType : "transform-node",
    options: decodeKitOptionEntries(piece.options),
    ...(Object.keys(statesOptions).length > 0 ? { statesOptions } : {}),
    ...(piece.pieces.length > 0 ? { pieces: piece.pieces.map(decodeKitPiece3d) } : {}),
  }
}

/** Decode a native FlatBuffers `KitScene3dT` table back into a `KitScene3dPayload`. */
export function decodeKitScene3dPayload(
  scene3d: KitScene3dT | null | undefined,
): KitScene3dPayload | null {
  if (!scene3d) return null
  return {
    widgetType:
      typeof scene3d.widgetType === "string" ? scene3d.widgetType : "widget.3d.city-builder",
    baseAssetsUrl:
      typeof scene3d.baseAssetsUrl === "string" ? scene3d.baseAssetsUrl : "/kits/assets/",
    options: decodeKitOptionEntries(scene3d.options),
    pieces: scene3d.pieces.map(decodeKitPiece3d),
  }
}

/**
 * Encode a kit `EditableLayer` into a bounded FlatBuffers `DTKT` binary snapshot (`Uint8Array`)
 * plus a `Map<string, string>` of all referenced texture URLs for preloading.
 * Returns `null` when `!layer.kit` or when the widget is rendered via `DTCH`/`DTMD`/`DTCT`/`Text`/`Map`.
 */
export function encodeKitSnapshot(
  layer: EditableLayer,
): { snapshot: Uint8Array; mediaUrls: Map<string, string>; binaryAssetUrls: Map<string, string> } | null {
  if (!layer.kit || layer.chart) return null

  const widgetType = layer.kit.widgetType || kitWidgetKind(layer.kit.source)
  const { source, opts } = extractEffectiveSource(layer)

  const hasForegroundImage =
    (layer.media?.srcs && layer.media.srcs.length > 0) ||
    Boolean(layer.media?.selectedSrc) ||
    Boolean(
      kitFileUrl(opts.image) ||
        kitFileUrl(opts["image-file"]) ||
        kitFileUrl(opts["image-selected"]) ||
        kitFileUrl(opts["selected-image"]),
    )

  const isBackgroundOnlyImage = widgetType === "widget.basic.image" && !hasForegroundImage
  const isMainVisual = widgetType.startsWith("widget.basic.main-video")
  if (layer.media && !isBackgroundOnlyImage && !isMainVisual) return null

  const kind = isBackgroundOnlyImage ? KitKind.Panel : KIT_KIND_BY_WIDGET_TYPE[widgetType]
  if (kind === undefined) return null

  const mediaUrls = new Map<string, string>()
  const binaryAssetUrls = new Map<string, string>()

  const [rawW, rawH] = kitPair(source.size ?? opts.size, [
    Math.max(1, layer.size[0] * 120),
    Math.max(1, layer.size[2] * 120),
  ])
  const designWidth = clamp(rawW, 1, 16384)
  const designHeight = clamp(rawH, 1, 16384)
  const visible = !layer.hidden
  const passThrough = Boolean(layer.widgetConfig?.mouseThrough ?? opts["no-events"])

  let fill = buildBaseContainerFill(layer, opts, mediaUrls)
  let textStyle = buildTextStyle({
    fontRaw: opts["text-default-font"] ?? opts["text-font"] ?? opts.font,
    fallbackSize: layer.fontSize ?? 14,
    fallbackColor: "#e2e8f0",
    align: opts["text-align"] ?? opts["text-default-position"] ?? layer.widgetConfig?.textAlign,
    vAlign: opts["text-vertical"] ?? opts["text-default-vertical"] ?? layer.widgetConfig?.vAlign,
    letterSpacing: opts["font-spacing"] ?? opts["font-default-spacing"] ?? layer.widgetConfig?.fontSpacing,
    lineHeight: opts["font-line-height"],
    shadowColor: opts["font-shadow-color"] ?? opts["font-default-shadow-color"] ?? layer.widgetConfig?.glowColor,
    shadowBlur: opts["font-shadow-blur"] ?? opts["font-default-shadow-blur"] ?? layer.widgetConfig?.glowBlur,
    shadowOffset: opts["font-shadow-offset"] ?? opts["font-default-shadow-offset"],
  })

  let text = boundText(kitString(layer.widgetConfig?.content ?? opts.text ?? layer.name))
  let subtext = boundText(kitString(layer.widgetConfig?.subtitle))
  let value = boundText(kitString(layer.widgetConfig?.value))
  let unit = boundText(kitString(layer.widgetConfig?.unit))
  let unitStyle: KitTextStyleT | null = null
  let hoverStyle: KitButtonStateStyleT | null = null
  let activeStyle: KitButtonStateStyleT | null = null
  let checked = Boolean(layer.kit.selected ?? opts["show-selected"] ?? layer.control?.active)
  const showHover = kitBoolean(opts["show-hover"] ?? opts["tabs-hover-show"] ?? opts["item-hover-enable"], false)
  let showSelected = kitBoolean(
    opts["show-select"] ?? opts["show-selected"] ?? opts["show-click"],
    checked || (source.states?.length ?? 0) > 1,
  )
  let items: KitItemT[] = []
  let activeIndex = 0
  let rowsCount = 1
  let colsCount = 1
  let itemGapX = 8
  let itemGapY = 8
  let tabPosition = KitTabPosition.Top
  let tabWidth = 80
  let tabHeight = 32
  let maskColor = 0

  let weatherCity = ""
  let weatherCondition = ""
  let weatherTemp = ""
  let weatherWind = ""
  let weatherIconKey = ""
  let weatherColumn = false
  let weatherReverse = false
  let weatherIconSize = 48

  let tableColumns: string[] = []
  let tableRows: KitTableRowT[] = []
  let tableShowIndex = false
  let tableIndexTitle = ""
  let tableHeaderHeight = 32
  let tableRowHeight = 30
  let tableRowGap = 0
  let tableHeaderFill: KitFillStyleT | null = null
  let tableHeaderText: KitTextStyleT | null = null
  let tableOddBg = 0
  let tableEvenBg = 0
  let tableGridColor = 0

  let flipDigits = false
  let trendDirection = 0
  let shapeKind = KitShapeKind.Rect
  let shapeSvgPath = ""
  let shapeLineArrowStart = false
  let shapeLineArrowEnd = false
  let shapeAnimKind = 0
  let pageIndex = 0
  let pageCount = 1
  let showPager = false
  let singleLine = false
  let itemDefaultFill: KitFillStyleT | null = null
  let mainElementImageKey = ""
  let mainElementWidth = 260
  let mainElementHeight = 260
  let mainElementOffsetX = 0
  let mainElementOffsetY = 0
  let kpiItems: KitItemT[] = []
  let kpiTitleStyle: KitTextStyleT | null = null
  let kpiValueStyle: KitTextStyleT | null = null
  let menuBgImageKey = ""
  let menuIconKey = ""
  let animationSpeed = 15
  let animateEnabled = true
  let controlMin = 0
  let controlMax = 100
  let controlValue = 0
  let controlRatio = 0
  let controlFlags = 0
  let controlRadius = 0
  let controlSize = 0
  let controlBorderWidth = 0
  let controlOffsetX = 0
  let controlOffsetY = 0
  let controlPadTop = 0
  let controlPadRight = 0
  let controlPadBottom = 0
  let controlPadLeft = 0
  const nowDate = new Date()
  let calYear = nowDate.getFullYear()
  let calMonth = nowDate.getMonth() + 1
  let calFirstWeekday = new Date(calYear, calMonth - 1, 1).getDay()
  let calDaysInMonth = new Date(calYear, calMonth, 0).getDate()
  let calToday = nowDate.getDate()
  let scene3d: KitScene3dT | null = null

  switch (kind) {
    case KitKind.Popup: {
      maskColor = packColorUint32(opts["background-mask-color"], 0)
      const hasExplicitTitle =
        (typeof opts.title === "string" && opts.title.trim().length > 0) ||
        (typeof opts["popup-title"] === "string" && opts["popup-title"].trim().length > 0)
      const hasChildWidgets = Array.isArray(source.widgets) && source.widgets.length > 0
      text =
        hasChildWidgets && !hasExplicitTitle
          ? ""
          : boundText(kitString(opts.title ?? opts["popup-title"] ?? layer.name, "弹窗的标题"))
      controlFlags = (kitBoolean(opts["close-btn-show"], true) ? 4 : 0) | (hasChildWidgets ? 8 : 0)
      controlSize = clamp(kitNumber(opts["close-btn-size"], 15), 8, 48)
      controlOffsetX = clamp(kitNumber(opts["close-btn-offsetX"], 12), -200, 200)
      controlOffsetY = clamp(kitNumber(opts["close-btn-offsetY"], 16), -200, 200)
      tableEvenBg = packColorUint32(opts["close-btn-color"], 0xcbd5e1ff)
      tableGridColor = packColorUint32(opts["border-color"], 0x1087e499)
      break
    }

    case KitKind.Panel: {
      text = ""
      const hasWidgets = Array.isArray(source.widgets) && source.widgets.length > 0
      if (!hasWidgets && !layer.kit.parentUid) {
        subtext = "未添加组件\n请先添加到当前分组面板中\n双击组件进入编辑状态"
      }
      break
    }

    case KitKind.Text: {
      const isMulti = widgetType === "widget.basic.paragraph"
      singleLine = !isMulti
      const shadowOffsetRaw =
        opts["font-shadow-offset"] ??
        (opts["font-shadow-offset-x"] !== undefined || opts["font-shadow-offset-y"] !== undefined
          ? [kitNumber(opts["font-shadow-offset-x"], 0), kitNumber(opts["font-shadow-offset-y"], 0)]
          : undefined)
      textStyle = buildTextStyle({
        fontRaw: opts["text-font2"] ?? opts["text-font"] ?? opts.font,
        fallbackSize: layer.fontSize ?? (isMulti ? 13 : 16),
        fallbackColor: "#e2e8f0",
        align:
          opts["text-align"] ??
          opts["text-position"] ??
          layer.widgetConfig?.textAlign ??
          (isMulti ? "left" : "center"),
        vAlign:
          opts["text-vertical"] ??
          opts["vertical-align"] ??
          layer.widgetConfig?.vAlign ??
          (isMulti ? "top" : "middle"),
        letterSpacing: opts["font-spacing"],
        lineHeight: opts["font-line-height"],
        shadowColor: opts["font-shadow-color"],
        shadowBlur: opts["font-shadow-blur"],
        shadowOffset: shadowOffsetRaw,
        defaultAlign: isMulti ? KitAlign.Left : KitAlign.Center,
        defaultVAlign: isMulti ? KitVAlign.Top : KitVAlign.Middle,
      })
      text = boundText(
        layer.widgetConfig?.content !== undefined && layer.widgetConfig.content !== (layer.name ?? "")
          ? kitString(layer.widgetConfig.content)
          : resolveKitTextContent(source, opts, layer.widgetConfig?.content ?? layer.name ?? ""),
      )
      break
    }

    case KitKind.Card: {
      const cardType = kitString(opts.type, "normal").toLowerCase()
      flipDigits = cardType === "lcd" || cardType === "card"
      text = boundText(kitString(layer.widgetConfig?.title, ""))
      value = boundText(kitString(layer.widgetConfig?.value ?? opts["axis-value"] ?? opts.placeholder, "0"))
      unit = boundText(kitString(layer.widgetConfig?.unit ?? opts["unit-text"]))
      singleLine = text === "" && subtext === ""
      textStyle = buildTextStyle({
        fontRaw: opts.font,
        fallbackSize: layer.fontSize ?? 24,
        fallbackColor: "#f8fafc",
        align: opts["text-align"] ?? opts["text-position"] ?? "center",
        letterSpacing: opts["font-spacing"] ?? opts["card-font-spacing"],
        shadowColor: opts["font-shadow-color"],
        shadowBlur: opts["font-shadow-blur"],
        shadowOffset: opts["font-shadow-offset"],
      })
      unitStyle = buildTextStyle({
        fontRaw: opts["unit-font"],
        fallbackSize: Math.max(10, Math.round(textStyle.size * 0.55)),
        fallbackColor: "#cbd5e1",
        shadowColor: opts["unit-shadow-color"],
        shadowBlur: opts["unit-shadow-blur"],
      })
      controlOffsetX = clamp(kitNumber(opts["unit-offsetX"], 4), -256, 256)
      controlOffsetY = clamp(kitNumber(opts["unit-offsetY"], 0), -256, 256)
      break
    }

    case KitKind.Trend: {
      const numVal = kitNumber(layer.widgetConfig?.value ?? opts["axis-value"], 0)
      trendDirection = numVal > 0 ? 1 : numVal < 0 ? -1 : 0
      text = boundText(kitString(source.name, ""))
      value = boundText(kitString(layer.widgetConfig?.value, "0"))
      unit = boundText(kitString(layer.widgetConfig?.unit ?? opts.unit, "%"))
      const activeFontRaw =
        trendDirection > 0
          ? opts["data-rise-font"]
          : trendDirection < 0
            ? opts["data-derise-font"]
            : opts["data-constant-font"]
      textStyle = buildTextStyle({
        fontRaw: activeFontRaw ?? opts.font,
        fallbackSize: layer.fontSize ?? 18,
        fallbackColor: "#cbd5e1",
      })
      break
    }

    case KitKind.Button: {
      text = boundText(kitString(layer.widgetConfig?.buttonText ?? opts.text, source.name ?? "按钮"))
      hoverStyle = buildStateStyle(
        {
          bgRaw: opts["background-hover-color"],
          bgImageRaw: opts["background-hover-image"],
          bgFit: kitString(opts["background-hover-fill-type"], "stretch"),
          useNinePatch: kitBoolean(opts["use-nine-patch-hover"], false),
          ninePatchRaw: opts["nine-patch-hover"],
          borderColorRaw: opts["border-hover-color"],
          borderWidth: kitNumber(opts["border-hover-width"], 0),
          borderStyle: kitString(opts["border-hover-style"], "solid"),
          borderRadius: kitNumber(opts["border-hover-radius"], 0),
        },
        {
          fontRaw: opts["text-hover-font"],
          fallbackSize: textStyle.size,
          align: opts["text-hover-position"],
          vAlign: opts["text-hover-vertical"],
          letterSpacing: opts["font-hover-spacing"],
          shadowColor: opts["font-hover-shadow-color"],
          shadowBlur: opts["font-hover-shadow-blur"],
          shadowOffset: opts["font-hover-shadow-offset"],
        },
        mediaUrls,
      )
      activeStyle = buildStateStyle(
        {
          bgRaw: opts["background-select-color"] ?? opts["background-click-color"],
          bgImageRaw: opts["background-select-image"] ?? opts["selected-image"] ?? opts["background-click-image"],
          bgFit: kitString(opts["background-select-fill-type"] ?? opts["background-click-fill-type"], "stretch"),
          useNinePatch: kitBoolean(opts["use-nine-patch-select"] ?? opts["use-nine-patch-click"], false),
          ninePatchRaw: opts["nine-patch-select"] ?? opts["nine-patch-click"],
          borderColorRaw: opts["border-select-color"] ?? opts["border-click-color"],
          borderWidth: kitNumber(opts["border-select-width"] ?? opts["border-click-width"], 0),
          borderStyle: kitString(opts["border-select-style"] ?? opts["border-click-style"], "solid"),
          borderRadius: kitNumber(opts["border-select-radius"] ?? opts["border-click-radius"], 0),
        },
        {
          fontRaw: opts["text-select-font"] ?? opts["text-click-font"],
          fallbackSize: textStyle.size,
          align: opts["text-select-position"] ?? opts["text-click-position"],
          vAlign: opts["text-select-vertical"] ?? opts["text-click-vertical"],
          letterSpacing: opts["font-select-spacing"] ?? opts["font-click-spacing"],
          shadowColor: opts["font-select-shadow-color"] ?? opts["font-click-shadow-color"],
          shadowBlur: opts["font-select-shadow-blur"] ?? opts["font-click-shadow-blur"],
          shadowOffset: opts["font-select-shadow-offset"] ?? opts["font-click-shadow-offset"],
        },
        mediaUrls,
      )
      break
    }

    case KitKind.ButtonGroup: {
      const choiceItems = kitChoiceItems(source).slice(0, MAX_ITEMS)
      const selectedKey = kitString(opts["selected-key"], "")
      const rawButtonList = Array.isArray(opts["last-button-list"]) ? opts["last-button-list"] : []
      let resolvedDefaultActive = layer.control?.active ?? 0
      if (selectedKey) {
        const byList = rawButtonList.findIndex((entry) => {
          const rec = kitRecord(entry)
          return rec && (kitString(rec.key) === selectedKey || kitString(rec.label) === selectedKey)
        })
        if (byList >= 0) {
          resolvedDefaultActive = byList
        } else {
          const byChoice = choiceItems.findIndex((ci) => ci.label === selectedKey)
          if (byChoice >= 0) resolvedDefaultActive = byChoice
        }
      }
      activeIndex = clamp(
        layer.kit.activeItemIndex ?? resolvedDefaultActive,
        0,
        Math.max(0, choiceItems.length - 1),
      )
      items = choiceItems.map((ci, idx) =>
        new KitItemT(
          boundText(ci.label),
          boundText(ci.label),
          "",
          idx === activeIndex,
          -1,
          0,
        ),
      )
      const layoutArr = Array.isArray(opts.layout) ? opts.layout : undefined
      const layout = kitRecord(opts.layout)
      const dir = kitString(opts["button-direction"] ?? opts.direction).toLowerCase()
      const vertical = dir === "vertical" || dir === "column"
      rowsCount = clamp(
        kitNumber(
          layoutArr?.[0] ?? layout?.rows ?? layout?.row,
          vertical ? Math.max(1, items.length) : 1,
        ),
        1,
        MAX_ITEMS,
      )
      colsCount = clamp(
        kitNumber(
          layoutArr?.[1] ?? layout?.cols ?? layout?.col,
          vertical ? 1 : Math.max(1, items.length),
        ),
        1,
        MAX_ITEMS,
      )
      itemGapX = clamp(kitNumber(opts.spacing ?? opts["item-gap-x"], 8), 0, 512)
      itemGapY = clamp(kitNumber(opts.spacing ?? opts["item-gap-y"], 8), 0, 512)

      const cluster = kitRecord(opts["item-style-cluster"])
      const firstKey = Array.isArray(cluster?.indexes) ? kitString(cluster.indexes[0]) : ""
      const styleItem = (firstKey ? kitRecord(cluster?.[firstKey]) : undefined) ?? opts
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: styleItem["background-color-default"] ?? opts["background-color-default"],
          bgImageRaw: styleItem["background-image-default"] ?? opts["background-image-default"],
          bgFit: kitString(
            styleItem["background-image-fill-default"] ?? opts["background-image-fill-default"],
            "stretch",
          ),
          useNinePatch: kitBoolean(
            styleItem["use-nine-patch-default"] ?? opts["use-nine-patch-default"],
            false,
          ),
          ninePatchRaw: styleItem["nine-patch-default"] ?? opts["nine-patch-default"],
          borderColorRaw: styleItem["border-color-default"] ?? opts["border-color-default"],
          borderWidth: kitNumber(styleItem["border-size-default"] ?? opts["border-size-default"], 0),
          borderStyle: kitString(
            styleItem["border-style-default"] ?? opts["border-style-default"],
            "solid",
          ),
          borderRadius: kitNumber(
            styleItem["border-radius-default"] ?? opts["border-radius-default"],
            0,
          ),
        },
        mediaUrls,
      )
      textStyle = buildTextStyle({
        fontRaw: styleItem["font-default"] ?? opts["font-default"],
        fallbackSize: 14,
        fallbackColor: "#e2e8f0",
      })
      hoverStyle = buildStateStyle(
        {
          bgRaw: styleItem["background-color-hover"] ?? opts["background-color-hover"],
          bgImageRaw: styleItem["background-image-hover"] ?? opts["background-image-hover"],
          bgFit: kitString(styleItem["background-image-fill-hover"] ?? opts["background-image-fill-hover"], "stretch"),
          useNinePatch: kitBoolean(styleItem["use-nine-patch-hover"] ?? opts["use-nine-patch-hover"], false),
          ninePatchRaw: styleItem["nine-patch-hover"] ?? opts["nine-patch-hover"],
          borderColorRaw: styleItem["border-color-hover"] ?? opts["border-color-hover"],
          borderWidth: kitNumber(styleItem["border-size-hover"] ?? opts["border-size-hover"], 0),
          borderStyle: kitString(styleItem["border-style-hover"] ?? opts["border-style-hover"], "solid"),
          borderRadius: kitNumber(styleItem["border-radius-hover"] ?? opts["border-radius-hover"], 0),
        },
        {
          fontRaw: styleItem["font-hover"] ?? opts["font-hover"],
          fallbackSize: textStyle.size,
        },
        mediaUrls,
      )
      activeStyle = buildStateStyle(
        {
          bgRaw: styleItem["background-color-selected"] ?? opts["background-color-selected"],
          bgImageRaw: styleItem["background-image-selected"] ?? opts["background-image-selected"],
          bgFit: kitString(styleItem["background-image-fill-selected"] ?? opts["background-image-fill-selected"], "stretch"),
          useNinePatch: kitBoolean(styleItem["use-nine-patch-selected"] ?? opts["use-nine-patch-selected"], false),
          ninePatchRaw: styleItem["nine-patch-selected"] ?? opts["nine-patch-selected"],
          borderColorRaw: styleItem["border-color-selected"] ?? opts["border-color-selected"],
          borderWidth: kitNumber(styleItem["border-size-selected"] ?? opts["border-size-selected"], 0),
          borderStyle: kitString(styleItem["border-style-selected"] ?? opts["border-style-selected"], "solid"),
          borderRadius: kitNumber(styleItem["border-radius-selected"] ?? opts["border-radius-selected"], 0),
        },
        {
          fontRaw: styleItem["font-selected"] ?? opts["font-selected"],
          fallbackSize: textStyle.size,
        },
        mediaUrls,
      )
      break
    }

    case KitKind.PanelTab: {
      const labels = kitTabLabels(source).slice(0, MAX_ITEMS)
      activeIndex = clamp(kitTabIndex(source, layer), 0, Math.max(0, labels.length - 1))
      items = labels.map((lbl, idx) =>
        new KitItemT(boundText(lbl), boundText(lbl), "", idx === activeIndex, -1, 0),
      )
      tabPosition = mapTabPosition(opts["tabs-tag-position"])
      tabWidth = clamp(kitNumber(opts["tabs-tag-width"], 88), 4, 2048)
      tabHeight = clamp(kitNumber(opts["tabs-tag-height"], 34), 4, 2048)
      const spacing = clamp(kitNumber(opts["tabs-spacing"], 8), 0, 512)
      itemGapX = spacing
      itemGapY = spacing
      textStyle = buildTextStyle({
        fontRaw: opts["tabs-text-font"],
        fallbackSize: 13,
        fallbackColor: "#cbd5e1",
        align: opts["tabs-text-align"],
        vAlign: opts["tabs-vertical-align"],
      })
      if (opts["tabs-background-color"] !== undefined || opts["tabs-background-image"] !== undefined) {
        fill = buildFillStyle(
          {
            bgRaw: opts["tabs-background-color"],
            bgImageRaw: opts["tabs-background-image"],
            bgFit: kitString(opts["tabs-background-fill-type"], "stretch"),
            useNinePatch: kitBoolean(opts["tabs-use-nine-patch"], false),
            ninePatchRaw: opts["tabs-nine-patch"],
            borderColorRaw: opts["tabs-border-color"],
            borderWidth: kitNumber(opts["tabs-border-size"], 0),
            borderStyle: kitString(opts["tabs-border-style"], "solid"),
            borderRadius: kitNumber(opts["tabs-border-radius"], 0),
          },
          mediaUrls,
        )
      }
      hoverStyle = buildStateStyle(
        {
          bgRaw: opts["tabs-background-color-hover"],
          bgImageRaw: opts["tabs-background-image-hover"],
          bgFit: kitString(opts["tabs-background-fill-type-hover"], "stretch"),
          useNinePatch: kitBoolean(opts["tabs-use-nine-patch-hover"], false),
          ninePatchRaw: opts["tabs-nine-patch-hover"],
          borderColorRaw: opts["tabs-border-color-hover"],
          borderWidth: kitNumber(opts["tabs-border-size-hover"], 0),
          borderStyle: kitString(opts["tabs-border-style-hover"], "solid"),
          borderRadius: kitNumber(opts["tabs-border-radius-hover"], 0),
        },
        {
          fontRaw: opts["tabs-text-font-hover"],
          fallbackSize: textStyle.size,
          align: opts["tabs-text-align-hover"],
          vAlign: opts["tabs-vertical-align-hover"],
        },
        mediaUrls,
      )
      activeStyle = buildStateStyle(
        {
          bgRaw: opts["tabs-background-color-selected"],
          bgImageRaw: opts["tabs-background-image-selected"],
          bgFit: kitString(opts["tabs-background-fill-type-selected"], "stretch"),
          useNinePatch: kitBoolean(opts["tabs-use-nine-patch-selected"], false),
          ninePatchRaw: opts["tabs-nine-patch-selected"],
          borderColorRaw: opts["tabs-border-color-selected"],
          borderWidth: kitNumber(opts["tabs-border-size-selected"], 0),
          borderStyle: kitString(opts["tabs-border-style-selected"], "solid"),
          borderRadius: kitNumber(opts["tabs-border-radius-selected"], 0),
        },
        {
          fontRaw: opts["tabs-text-font-selected"],
          fallbackSize: textStyle.size,
          align: opts["tabs-text-align-selected"],
          vAlign: opts["tabs-vertical-align-selected"],
        },
        mediaUrls,
      )
      break
    }

    case KitKind.Weather: {
      const boundWeatherRow = filteredKitRows(source)[0]
      const sample = defaultKitWeatherSample(opts, undefined, boundWeatherRow)
      weatherCity = boundText(sample.city)
      weatherCondition = boundText(kitBoolean(opts["weather-name"], true) ? sample.condition : "")
      weatherTemp = boundText(kitBoolean(opts.temperature, true) ? sample.temperature : "")
      weatherWind = boundText(kitBoolean(opts.wind, true) ? sample.wind : "")
      const iconList = kitRecord(opts["icon-list"])
      const iconKeys = Array.isArray(iconList?.indexes) ? iconList.indexes.map((k) => kitString(k)) : []
      let matchedIconEntry: Record<string, unknown> | undefined
      const matchNeedles = new Set(
        [sample.condition, sample.conditionKey, sample.iconKey]
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      )
      for (const key of iconKeys) {
        const entry = kitRecord(iconList?.[key])
        if (!entry) continue
        const candidates = [
          key,
          kitString(entry["weather-name"]),
          kitString(entry.weather),
          kitString(entry.condition),
          kitString(entry.type),
          kitString(entry.label),
          kitString(entry.name),
        ]
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean)
        if (candidates.some((c) => matchNeedles.has(c))) {
          matchedIconEntry = entry
          break
        }
      }
      const fallbackIconKey = iconKeys[0] ?? ""
      const fallbackIconEntry = fallbackIconKey ? kitRecord(iconList?.[fallbackIconKey]) : undefined
      const chosenIconEntry = matchedIconEntry ?? fallbackIconEntry
      weatherIconKey =
        registerUrl(
          opts["weather-icon"] ?? opts["icon-image"] ?? chosenIconEntry?.["change-image"] ?? "",
          mediaUrls,
        ) || boundText(sample.iconKey)
      weatherColumn = kitString(opts["weather-direction"], "row").toLowerCase() === "column"
      weatherReverse = kitBoolean(opts.reverse, false)
      weatherIconSize = clamp(kitNumber(opts["image-size"], 48), 4, 512)
      textStyle = buildTextStyle({
        fontRaw: opts["weather-text-font"] ?? opts["weather-temperature-font"],
        fallbackSize: layer.fontSize ?? 14,
        fallbackColor: "#e2e8f0",
      })
      break
    }

    case KitKind.Table: {
      const tbl = encodeTableFields(layer, source, opts, mediaUrls)
      tableColumns = tbl.columns
      tableRows = tbl.rows
      tableShowIndex = tbl.showIndex
      tableIndexTitle = tbl.indexTitle
      tableHeaderHeight = tbl.headerHeight
      tableRowHeight = tbl.rowHeight
      tableRowGap = tbl.rowGap
      tableHeaderFill = tbl.headerFill
      tableHeaderText = tbl.headerText
      tableOddBg = tbl.oddBg
      tableEvenBg = tbl.evenBg
      tableGridColor = tbl.gridColor
      pageIndex = tbl.pageIndex
      pageCount = tbl.pageCount
      showPager = tbl.showPager
      let tableActiveRow =
        typeof layer.kit.activeItemIndex === "number" && Number.isFinite(layer.kit.activeItemIndex)
          ? Math.trunc(layer.kit.activeItemIndex)
          : -1
      if (
        tableActiveRow < 0 &&
        layer.widgetConfig?.activeSelectionTransfer &&
        typeof layer.widgetConfig.activeSelectionTransfer === "object"
      ) {
        const selEntries = Object.entries(
          layer.widgetConfig.activeSelectionTransfer as Record<string, unknown>,
        ).filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== "")
        if (selEntries.length > 0) {
          if (tbl.allObjects.length > 0) {
            tableActiveRow = tbl.allObjects.findIndex((row) =>
              selEntries.some(([k, v]) => {
                const valStr = String(v)
                if (Object.prototype.hasOwnProperty.call(row, k)) {
                  return String(row[k] ?? "") === valStr
                }
                return Object.values(row).some((cell) => String(cell ?? "") === valStr)
              }),
            )
          } else if (tableRows.length > 0) {
            tableActiveRow = tableRows.findIndex((row) =>
              selEntries.some(([k, v]) => {
                const valStr = String(v)
                const ci = tableColumns.indexOf(k)
                if (ci >= 0) return String(row.cells[ci] ?? "") === valStr
                return row.cells.some((c) => String(c ?? "") === valStr)
              }),
            )
          }
        }
      }
      const localTableActiveRow = tableActiveRow >= 0 ? tableActiveRow - tbl.sliceStart : -1
      if (localTableActiveRow >= 0 && localTableActiveRow < tableRows.length) {
        activeIndex = localTableActiveRow
        if (layer.widgetConfig?.activeSelectionTransfer) {
          showSelected = true
        }
      } else if (layer.widgetConfig?.activeSelectionTransfer) {
        showSelected = false
      }
      const rowCluster = kitRecord(opts["table-row-body-cluster"])
      const firstRowKey = Array.isArray(rowCluster?.indexes) ? kitString(rowCluster.indexes[0]) : ""
      const firstRowStyle = firstRowKey ? kitRecord(rowCluster?.[firstRowKey]) : undefined
      textStyle = buildTextStyle({
        fontRaw: firstRowStyle?.["row-font"] ?? opts["row-font"] ?? opts["row-font-odd"],
        fallbackSize: 13,
        fallbackColor: "#cbd5e1",
        align: opts["col-align"] ?? "center",
      })
      break
    }

    case KitKind.List: {
      const hasChildWidgets = Array.isArray(source.widgets) && source.widgets.length > 0
      if (hasChildWidgets) {
        items = []
        pageCount = Math.max(1, kitNumber(opts["page-count"], 5))
        pageIndex = clamp(layer.kit.activePageIndex ?? 0, 0, pageCount - 1)
        showPager = kitBoolean(opts["is-show-switch-button"], true)
        break
      }
      const allRows = filteredKitRows(source)
      const listDisplayCount = Math.floor(kitNumber(opts["list-display-count"], 0))
      pageCount =
        listDisplayCount > 0 && allRows.length > 0
          ? Math.max(1, Math.ceil(allRows.length / listDisplayCount))
          : 1
      pageIndex = clamp(layer.kit.activePageIndex ?? 0, 0, pageCount - 1)
      const sliceStart = listDisplayCount > 0 ? pageIndex * listDisplayCount : 0
      const sliceEnd = listDisplayCount > 0 ? sliceStart + listDisplayCount : MAX_ITEMS
      const sliceRows = allRows.slice(sliceStart, sliceEnd).slice(0, MAX_ITEMS)

      activeIndex = clamp(layer.kit.activeItemIndex ?? 0, 0, Math.max(0, sliceRows.length - 1))
      const maxVal = Math.max(
        1,
        ...allRows.map((r) => kitNumber(r.f_value ?? r.value ?? r.f_2 ?? 0, 0)),
      )
      items = sliceRows.map((row, idx) => {
        const label = kitString(row.f_name ?? row.name ?? row.f_1 ?? Object.values(row)[0], `项${idx + 1}`)
        const numVal = kitNumber(row.f_value ?? row.value ?? row.f_2, NaN)
        const ratio = Number.isFinite(numVal) ? clamp(numVal / maxVal, 0, 1) : -1
        const iconUrl = registerUrl(row.icon ?? row.f_icon, mediaUrls)
        return new KitItemT(
          boundText(label),
          Number.isFinite(numVal) ? boundText(String(numVal)) : "",
          iconUrl,
          idx === activeIndex,
          ratio,
          0,
        )
      })
      showPager = kitBoolean(opts["is-show-switch-button"], pageCount > 1)
      break
    }

    case KitKind.Graphical: {
      const selected = kitBoolean(opts["show-select"], false) && Boolean(opts.__dt_selected)
      shapeKind = mapShapeKind(selected && opts["graphicalType-select"] ? opts["graphicalType-select"] : opts.graphicalType)
      const strokeW = kitNumber(
        selected && opts["strokeWidth-select"] !== undefined ? opts["strokeWidth-select"] : opts.strokeWidth,
        10,
      )
      const rawBorderStyle =
        typeof opts["border-style"] === "string"
          ? opts["border-style"]
          : typeof opts.borderStyle === "string"
            ? opts.borderStyle
            : opts.dashed === true
              ? "dashed"
              : strokeW > 0
                ? "solid"
                : "none"
      const textureUrl =
        selected && opts["graphicalBackground-select"]
          ? opts["graphicalBackground-select"]
          : opts.graphicalTexture ?? (kitBoolean(opts.showBackground, false) ? opts.graphicalBackground : undefined)
      fill = buildFillStyle(
        {
          bgRaw: selected && opts["graphicalColor-select"] ? opts["graphicalColor-select"] : (opts.graphicalColor ?? "#FFFFFFFF"),
          bgImageRaw: textureUrl,
          borderColorRaw: selected && opts["strokeColor-select"] ? opts["strokeColor-select"] : (opts.strokeColor ?? "#0075FF"),
          borderWidth: strokeW,
          borderStyle: rawBorderStyle,
          borderRadius: layer.borderRadius ?? 0,
        },
        mediaUrls,
      )
      shapeSvgPath = boundText(
        kitString(selected && opts["svgPath-select"] ? opts["svgPath-select"] : opts.svgPath, ""),
      )
      shapeLineArrowStart = kitBoolean(opts.arrowStart ?? opts.lineArrowStart, false)
      shapeLineArrowEnd = kitBoolean(opts.arrowEnd ?? opts.lineArrowEnd, false)
      if (kitBoolean(opts["animation-displays"], false)) {
        const animRaw = kitString(opts["animation-type"], "").toLowerCase()
        if (animRaw.includes("pulse") || animRaw.includes("scale")) shapeAnimKind = 1
        else if (animRaw.includes("breath")) shapeAnimKind = 2
        else if (animRaw.includes("flash") || animRaw.includes("blink")) shapeAnimKind = 3
        else if (animRaw.includes("rotat") || animRaw.includes("spin")) shapeAnimKind = 4
        else if (animRaw.includes("flow")) shapeAnimKind = 5
        else shapeAnimKind = 1
      }
      if (opts.__dt_topo_conn || layer.widgetConfig?.topologyConnector) {
        const topoBinding = readTopologyConnectorBinding(layer)
        if (topoBinding) {
          const flow = resolveTopologyFlowBinding(layer)
          if (flow.flowEnabled && flow.flowDirection !== "stopped") {
            shapeAnimKind = 5
            animateEnabled = true
            animationSpeed = clamp(flow.flowSpeed * (flow.flowDirection === "reverse" ? -15 : 15), -360, 360)
          } else if (topoBinding.flowEnabled === false || flow.flowDirection === "stopped") {
            animateEnabled = false
            animationSpeed = 0
          }
        }
      }
      break
    }

    case KitKind.Scene3D: {
      const thumbUrl = registerUrl(
        layer.kit.bgImage ??
          layer.kit.panelBackgroundImage ??
          opts["cover-path"] ??
          opts["background-image"] ??
          layer.kit.thumbnail,
        mediaUrls,
      )
      fill = new KitFillStyleT(
        fill.bgColor,
        fill.gradientAngleDeg,
        fill.gradientStops,
        thumbUrl,
        KitImageFit.Cover,
        null,
        fill.borderColor,
        fill.borderWidth,
        fill.borderStyle,
        fill.borderRadius,
      )
      text = boundText(kitString(layer.widgetConfig?.title ?? layer.kit.label ?? source.name, "3D 场景"))
      const rawPieces = Array.isArray(source.pieces)
        ? source.pieces
        : Array.isArray(source.pieceData)
          ? source.pieceData
          : []
      try {
        const normalizedOpts = kitRecord(normalizeKitPieceAssetUrls(opts))
        const normalizedPieces = normalizeKitPieceAssetUrls(rawPieces)
        collectScene3dAssetUrls(normalizedOpts, mediaUrls, binaryAssetUrls)
        collectScene3dAssetUrls(normalizedPieces, mediaUrls, binaryAssetUrls)
        for (const url of collectKitTextureUrls(layer)) {
          registerScene3dAssetUrl(url, mediaUrls, binaryAssetUrls)
        }
        const encodedPieces = Array.isArray(normalizedPieces)
          ? normalizedPieces
              .map((piece) => encodeKitPiece3d(piece, 0))
              .filter((piece): piece is KitPiece3dT => piece !== null)
          : []
        scene3d = new KitScene3dT(
          widgetType,
          "/kits/assets/",
          encodeKitOptionEntries(normalizedOpts, 0),
          encodedPieces,
        )
      } catch {
        scene3d = null
      }
      break
    }

    case KitKind.MainVisual: {
      text = ""
      fill = buildFillStyle(
        {
          bgRaw: opts["background-color"] ?? opts["bg-color"],
          bgEnabled:
            opts.background !== false &&
            Boolean(opts["background-color"] ?? opts["bg-color"]),
          bgImageRaw: opts["background-image"],
          bgFit: kitString(opts["background-fill-type"], "stretch"),
          borderColorRaw: layer.borderColor ?? opts["border-color"],
          borderWidth: layer.borderWidth ?? kitNumber(opts["border-width"], 0),
          borderStyle: layer.kit.borderStyle,
          borderRadius: layer.borderRadius ?? kitNumber(opts["border-radius"], 0),
        },
        mediaUrls,
      )
      mainElementImageKey = registerUrl(opts["main-element-path"], mediaUrls)
      const [meW, meH] = kitPair(opts["main-element-size"], [260, 260])
      mainElementWidth = clamp(meW, 1, 16384)
      mainElementHeight = clamp(meH, 1, 16384)
      const [meOffX, meOffY] = kitPair(opts["main-element-position"], [0, 0])
      mainElementOffsetX = clamp(meOffX, -16384, 16384)
      mainElementOffsetY = clamp(meOffY, -16384, 16384)

      menuBgImageKey = registerUrl(opts["title-background-image"], mediaUrls)
      menuIconKey = registerUrl(opts["title-default-icon-image"] ?? opts["icon-image"], mediaUrls)
      animationSpeed = clamp(kitNumber(opts["animation-speed"], 15), 0, 360)
      animateEnabled = opts["main-video-animation"] !== false

      const kpiTitles = Array.isArray(opts["text-display"]) ? opts["text-display"] : []
      const kpiNumbers = Array.isArray(opts["number-display"]) ? opts["number-display"] : []
      const kpiFormats = kitRecord(opts["number-digit-format-cluster-setting"])
      const kpiCount = Math.min(4, Math.max(kpiTitles.length, kpiNumbers.length))
      for (let i = 0; i < kpiCount; i++) {
        const title = boundText(kitString(kpiTitles[i], ""))
        const fmtSpec = kitRecord(kpiFormats?.[`数值${i + 1}`])
        const formattedVal = boundText(formatMainVisualKpiValue(kpiNumbers[i], fmtSpec))
        if (title || formattedVal) {
          kpiItems.push(new KitItemT(title, formattedVal, "", false, -1, 0))
        }
      }
      kpiTitleStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 18,
        fallbackColor: "#ffffff",
      })
      kpiValueStyle = buildTextStyle({
        fontRaw: opts["number-text-font"] ?? opts["number-font"],
        fallbackSize: 32,
        fallbackColor: "#86d0ff",
        letterSpacing: opts["number-font-spacing"],
        shadowColor: opts["number-font-shadow-color"],
        shadowBlur: opts["number-font-shadow-blur"],
      })
      textStyle = buildTextStyle({
        fontRaw: opts["title-default-font"] ?? opts["title-text-font"] ?? opts["title-font"],
        fallbackSize: 20,
        fallbackColor: "#8ccdf2",
        letterSpacing: opts["title-font-spacing"] ?? opts["font-spacing"],
      })
      if (opts["title-selected-font"] || opts["title-select-text-font"]) {
        activeStyle = buildStateStyle(
          {},
          {
            fontRaw: opts["title-selected-font"] ?? opts["title-select-text-font"],
            fallbackSize: textStyle.size,
            fallbackColor: "#ffffff",
          },
          mediaUrls,
        )
      }
      const menuTitles = Array.isArray(opts["title-display"]) ? opts["title-display"] : []
      activeIndex = clamp(
        layer.kit.activeItemIndex ?? 0,
        0,
        Math.max(0, menuTitles.length - 1),
      )
      const isMainVideo2 = widgetType === "widget.basic.main-video2"
      if (isMainVideo2) {
        controlFlags = 1
        controlSize = clamp(kitNumber(opts["title-default-icon-size"], 128), 16, 1024)
        const [bgW, bgH] = kitPair(opts["title-default-font-background-size"], [140, 36])
        tabWidth = clamp(bgW, 24, 1024)
        tabHeight = clamp(bgH, 12, 512)
        const iconCluster = kitRecord(opts["title-default-icon-cluster-setting"])
        const titleElements = Array.isArray(opts["title-element"]) ? opts["title-element"] : []
        const defaultIconPos = kitPair(opts["title-default-icon-position"], [0, 0])
        items = menuTitles.slice(0, MAX_ITEMS).map((t, idx) => {
          const titleStr = kitString(t)
          const clusterEntry =
            kitRecord(iconCluster?.[`${titleStr}-${idx}`]) ??
            (iconCluster
              ? Object.entries(iconCluster)
                  .map(([k, v]) => (k.endsWith(`-${idx}`) ? kitRecord(v) : undefined))
                  .find(Boolean)
              : undefined)
          const iconRaw =
            clusterEntry?.["icon-item-image"] ??
            titleElements[idx] ??
            opts["title-default-icon-image"]
          const iconKey = registerUrl(iconRaw, mediaUrls)
          const [dx, dy] = kitPair(clusterEntry?.["icon-item-position"], defaultIconPos)
          return new KitItemT(
            boundText(titleStr),
            `${Math.round(dx)},${Math.round(dy)}`,
            iconKey,
            idx === activeIndex,
            -1,
            0,
          )
        })
      } else {
        items = menuTitles.slice(0, MAX_ITEMS).map((t, idx) =>
          new KitItemT(boundText(kitString(t)), "", "", idx === activeIndex, -1, 0),
        )
      }
      break
    }

    case KitKind.Dropdown: {
      const choices = kitChoiceItems(source)
      const explicitIdx = layer.kit.activeItemIndex
      activeIndex =
        explicitIdx !== undefined
          ? clamp(explicitIdx, 0, Math.max(0, choices.length - 1))
          : clamp(layer.control?.active ?? 0, 0, Math.max(0, choices.length - 1))
      items = choices.slice(0, MAX_ITEMS).map((item, idx) =>
        new KitItemT(boundText(item.label), "", "", idx === activeIndex, -1, 0),
      )
      const showDefaultPrompt = kitBoolean(opts["show-default-option"], true)
      const placeholderText = kitString(opts["prompt-text"] ?? opts.placeholder, "请选择")
      subtext = boundText(placeholderText)
      text = boundText(
        explicitIdx !== undefined && choices[activeIndex]
          ? choices[activeIndex].label
          : showDefaultPrompt
            ? placeholderText
            : (choices[activeIndex]?.label ?? placeholderText),
      )
      tabHeight = clamp(kitNumber(opts["dropdown-selected-box-height"], 36), 16, 200)
      tableRowHeight = clamp(kitNumber(opts["dropdown-option-height"], 28), 16, 120)
      rowsCount = clamp(Math.floor(kitNumber(opts["dropdown-drop-options-number"], 3)), 1, 16)
      controlOffsetX = clamp(kitNumber(opts["dropdown-menu-icon-margin"], 24), 0, 200)
      const [padL, padR] = kitPair(opts["dropdown-select-padding"], [0, 0])
      controlPadLeft = clamp(padL + kitNumber(opts["text-indent"], 0), 0, 200)
      controlPadRight = clamp(padR, 0, 200)
      menuIconKey = registerUrl(opts["dropdown-menu-icon"], mediaUrls)
      menuBgImageKey = registerUrl(opts["dropdown-option-background-image"], mediaUrls)
      const hasDropdownBgImg = Boolean(kitFileUrl(opts["dropdown-background-image"]))
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: opts["dropdown-background-color"] ?? (hasDropdownBgImg ? undefined : "#141c28e6"),
          bgEnabled: Boolean(opts["dropdown-background-color"] || !hasDropdownBgImg),
          bgImageRaw: opts["dropdown-background-image"],
          bgFit: kitString(opts["dropdown-background-image-type"], "stretch"),
          useNinePatch: kitBoolean(opts["dropdown-use-nine-patch-default"], false),
          ninePatchRaw: opts["dropdown-nine-patch-default"],
          borderColorRaw: opts["options-border-color"] ?? "#6996d7ff",
          borderWidth: kitNumber(opts["options-border-width"], opts["options-border-style"] === "none" ? 0 : 1),
          borderStyle: kitString(opts["options-border-style"], "solid"),
          borderRadius: kitNumber(opts["options-border-radius"], 4),
        },
        mediaUrls,
      )
      hoverStyle = buildStateStyle(
        {
          bgRaw: opts["dropdown-option-background-color"] ?? "#0e1522eb",
          bgEnabled: true,
          bgImageRaw: opts["dropdown-option-background-image"],
          bgFit: kitString(opts["dropdown-option-background-image-type"], "stretch"),
          useNinePatch: kitBoolean(opts["dropdown-option-use-nine-patch-default"], false),
          ninePatchRaw: opts["dropdown-option-nine-patch-default"],
          borderColorRaw: opts["options-drop-border-color"] ?? "#4d81b9ff",
          borderWidth: kitNumber(opts["options-drop-border-width"], 0),
          borderStyle: kitString(opts["options-drop-border-style"], "none"),
          borderRadius: kitNumber(opts["options-drop-border-radius"], 0),
        },
        {
          fontRaw: opts["text-font"],
          fallbackSize: 12,
          fallbackColor: "#c5dff1ff",
          align: opts["text-position"] ?? "left",
        },
        mediaUrls,
      )
      activeStyle = buildStateStyle(
        {
          bgRaw: opts["dropdown-hover-background-color"] ?? "#1a488755",
          bgEnabled: true,
        },
        {
          fontRaw: opts["text-font"],
          fallbackSize: 12,
          fallbackColor: kitString(opts["dropdown-hover-font-color"], "#ffffff"),
          align: opts["text-position"] ?? "left",
        },
        mediaUrls,
      )
      textStyle = buildTextStyle({
        fontRaw: opts["top-fonts"] ?? opts["text-font"],
        fallbackSize: 14,
        fallbackColor: "#c5dff1ff",
        align: opts["text-position"] ?? "left",
        letterSpacing: opts["font-spacing"],
      })
      unitStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 12,
        fallbackColor: "#c5dff1ff",
        align: opts["text-position"] ?? "left",
        letterSpacing: opts["font-spacing"],
      })
      controlFlags =
        (showDefaultPrompt ? 1 : 0) |
        (kitBoolean(opts["use-multiple"], false) ? 64 : 0)
      break
    }

    case KitKind.Search: {
      const showBtn = kitBoolean(opts["button-show"], true)
      subtext = boundText(kitString(opts.placeholderText ?? opts.placeholder, "请输入..."))
      text = boundText(kitString(layer.control?.value ?? opts["current-value"], ""))
      value = boundText(kitString(opts["button-text"], ""))
      const btnSize = kitPair(opts["button-size"], [0, 0])
      tabWidth = clamp(
        kitNumber(opts["button-width"], btnSize[0] > 0 ? btnSize[0] : 36),
        18,
        240,
      )
      controlPadLeft = clamp(kitNumber(opts["placeholder-text-indent"] ?? opts["text-indent"], 12), 0, 120)
      controlSize = clamp(kitNumber(opts["clear-size"], 16), 8, 64)
      controlOffsetX = clamp(kitNumber(opts["clear-offset"], 10), 0, 120)
      const searchIcon = registerUrl(
        opts["button-icon"] ?? opts["search-icon"],
        mediaUrls,
      )
      menuIconKey = searchIcon
      const inputBgImg = opts["input-background-default-image"]
      const hasInputImg = Boolean(kitFileUrl(inputBgImg))
      const rawBorderW = kitNumber(opts["border-default-width"], hasInputImg ? 0 : 1)
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: opts["input-background-default-color"] ?? (hasInputImg ? "#00000000" : "#ffffff00"),
          bgEnabled: Boolean(opts["input-background-default-color"] || hasInputImg),
          bgImageRaw: inputBgImg,
          bgFit: kitString(opts["input-background-default-fill-type"], "stretch"),
          useNinePatch: kitBoolean(opts["input-background-default-use-nine-patch"], false),
          ninePatchRaw: opts["input-background-default-nine-patch"],
          borderColorRaw: opts["border-default-color"] ?? "#dcdcdcff",
          borderWidth: rawBorderW,
          borderStyle: kitString(opts["border-default-style"], rawBorderW > 0 ? "solid" : "none"),
          borderRadius: kitNumber(opts["border-default-radius"], 4),
        },
        mediaUrls,
      )
      hoverStyle = buildStateStyle(
        {
          bgRaw: opts["button-background-default-color"] ?? "#00000000",
          bgEnabled: Boolean(opts["button-background-default-color"] || kitFileUrl(opts["button-background-default-image"])),
          bgImageRaw: opts["button-background-default-image"],
          bgFit: kitString(opts["button-background-default-fill-type"], "stretch"),
          useNinePatch: kitBoolean(
            opts["button-use-nine-patch-default"] ??
              opts["button-use-nine-patch-hover"] ??
              opts["button-use-nine-patch-click"],
            false,
          ),
          ninePatchRaw:
            opts["button-nine-patch-default"] ??
            opts["button-nine-patch-hover"] ??
            opts["button-nine-patch-click"],
          borderColorRaw: opts["button-border-default-color"] ?? "#ffffff44",
          borderWidth: kitNumber(opts["button-border-default-width"], 0),
          borderStyle: kitString(opts["button-border-default-style"], "solid"),
          borderRadius: kitNumber(opts["button-border-default-radius"], 0),
        },
        {
          fontRaw: opts["button-text-default-font"],
          fallbackSize: 14,
          fallbackColor: "#ffffff",
          align: "center",
        },
        mediaUrls,
      )
      const hasBtnActiveOpts = Boolean(
        opts["button-show-hover"] ||
        opts["button-show-click"] ||
        opts["button-background-hover-color"] !== undefined ||
        opts["button-background-click-color"] !== undefined ||
        opts["button-background-hover-image"] !== undefined ||
        opts["button-background-click-image"] !== undefined ||
        opts["button-nine-patch-hover"] !== undefined ||
        opts["button-nine-patch-click"] !== undefined,
      )
      if (hasBtnActiveOpts) {
        const activeBgImg =
          opts["button-background-hover-image"] ??
          opts["button-background-click-image"] ??
          opts["button-background-default-image"]
        const activeBgColor =
          opts["button-background-hover-color"] ??
          opts["button-background-click-color"] ??
          opts["button-background-default-color"] ??
          "#00000000"
        activeStyle = buildStateStyle(
          {
            bgRaw: activeBgColor,
            bgEnabled: Boolean(
              opts["button-background-hover-color"] ||
              opts["button-background-click-color"] ||
              opts["button-background-default-color"] ||
              kitFileUrl(activeBgImg),
            ),
            bgImageRaw: activeBgImg,
            bgFit: kitString(
              opts["button-background-hover-fill-type"] ??
                opts["button-background-click-fill-type"] ??
                opts["button-background-default-fill-type"],
              "stretch",
            ),
            useNinePatch: kitBoolean(
              opts["button-use-nine-patch-hover"] ??
                opts["button-use-nine-patch-click"] ??
                opts["button-use-nine-patch-default"],
              false,
            ),
            ninePatchRaw:
              opts["button-nine-patch-hover"] ??
              opts["button-nine-patch-click"] ??
              opts["button-nine-patch-default"],
            borderColorRaw:
              opts["button-border-hover-color"] ??
              opts["button-border-click-color"] ??
              opts["button-border-default-color"] ??
              "#ffffff44",
            borderWidth: kitNumber(
              opts["button-border-hover-width"] ??
                opts["button-border-click-width"] ??
                opts["button-border-default-width"],
              0,
            ),
            borderStyle: kitString(
              opts["button-border-hover-style"] ??
                opts["button-border-click-style"] ??
                opts["button-border-default-style"],
              "solid",
            ),
            borderRadius: kitNumber(
              opts["button-border-hover-radius"] ??
                opts["button-border-click-radius"] ??
                opts["button-border-default-radius"],
              0,
            ),
          },
          {
            fontRaw:
              opts["button-text-hover-font"] ??
              opts["button-text-click-font"] ??
              opts["button-text-default-font"],
            fallbackSize: 14,
            fallbackColor: "#ffffff",
            align: "center",
          },
          mediaUrls,
        )
      }
      textStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 14,
        fallbackColor: "#ffffff",
        align: opts["text-position"] ?? "left",
        letterSpacing: opts["font-spacing"],
      })
      unitStyle = buildTextStyle({
        fontRaw: opts["placeholder-text-font"],
        fallbackSize: 14,
        fallbackColor: "#898989ff",
        align: opts["text-position"] ?? "left",
        letterSpacing: opts["placeholder-font-spacing"],
      })
      controlFlags = (showBtn ? 32 : 0) | 8
      break
    }

    case KitKind.ProgressBar: {
      controlMin = kitNumber(opts["min-value"], 0)
      controlMax = Math.max(controlMin + 0.0001, kitNumber(opts["max-value"], 100))
      const rawCurrent = kitNumber(opts["current-value"] ?? layer.control?.number, 58)
      controlValue = clamp(rawCurrent, controlMin, controlMax)
      controlRatio = clamp((controlValue - controlMin) / (controlMax - controlMin), 0, 1)
      tabHeight = clamp(kitNumber(opts["progress-size"], 4), 2, 64)
      controlSize = clamp(kitNumber(opts["point-radius"], 8), 2, 48)
      tableOddBg = packColorUint32(opts["background-color"], 0x4f535477)
      tableEvenBg = packColorUint32(opts["point-color"] ?? opts["progress-color"], 0x1087e4ff)
      activeStyle = buildStateStyle(
        {
          bgRaw: opts["progress-color"] ?? "#1087e4ff",
          bgEnabled: true,
        },
        {},
        mediaUrls,
      )
      textStyle = buildTextStyle({
        fontRaw: opts["node-name-font"],
        fallbackSize: 14,
        fallbackColor: "#ffffffff",
        align: "center",
      })
      checked = kitBoolean(opts.autoplay, false)
      animationSpeed = clamp(kitNumber(opts["autoplay-step"], 15), 1, 100)
      const nodeCluster = kitRecord(opts["node-basic-cluster"])
      const nodeIndexes = Array.isArray(nodeCluster?.indexes) ? nodeCluster.indexes : []
      items = nodeIndexes.slice(0, 64).map((key, idx) => {
        const rec = kitRecord(nodeCluster?.[kitString(key)])
        const nv = kitNumber(rec?.["node-value"], ((idx + 1) / (nodeIndexes.length + 1)) * controlMax)
        const r = clamp((nv - controlMin) / (controlMax - controlMin), 0, 1)
        return new KitItemT(boundText(kitString(rec?.["node-name"], `节点${idx + 1}`)), String(nv), "", nv <= controlValue, r, 0)
      })
      controlFlags = kitBoolean(opts["node-enable"], items.length > 0) ? 2 : 0
      break
    }

    case KitKind.Iframe: {
      value = boundText(kitString(opts["iframe-link"] ?? layer.control?.url, ""))
      text = boundText(kitString(layer.name, "iframe"))
      break
    }

    case KitKind.Clock: {
      const fmt = kitString(opts["time-format"], "YYYY-MM-DD HH:mm:ss")
      const showWeek = kitBoolean(opts["show-weekday"], false)
      checked = showWeek
      unit = boundText(fmt)
      const pad2 = (n: number) => String(n).padStart(2, "0")
      const weeks = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"]
      const tzRaw = kitString(opts["time-zone"], "Etc/GMT-8").trim()
      const tzMatch = /^Etc\/GMT([+-]?\d+)$/i.exec(tzRaw)
      // POSIX Etc/GMT-8 表示 UTC+8（符号相反），默认与山海鲸一致采用东八区。
      const offsetHours = tzMatch ? -Number(tzMatch[1]) : 8
      const shifted = new Date(
        nowDate.getTime() + (Number.isFinite(offsetHours) ? offsetHours : 8) * 3_600_000,
      )
      let formatted = fmt
        .replace(/YYYY/g, String(shifted.getUTCFullYear()))
        .replace(/MM/g, pad2(shifted.getUTCMonth() + 1))
        .replace(/DD/g, pad2(shifted.getUTCDate()))
        .replace(/HH/g, pad2(shifted.getUTCHours()))
        .replace(/mm/g, pad2(shifted.getUTCMinutes()))
        .replace(/ss/g, pad2(shifted.getUTCSeconds()))
      if (showWeek) formatted = `${formatted} ${weeks[shifted.getUTCDay()]}`
      text = boundText(formatted)
      textStyle = buildTextStyle({
        fontRaw: opts.font,
        fallbackSize: 16,
        fallbackColor: "#a9b1c9ff",
        align: opts["text-align"] ?? "center",
        letterSpacing: opts["font-spacing"],
        shadowColor: opts["font-shadow-color"],
        shadowBlur: opts["font-shadow-blur"],
      })
      break
    }

    case KitKind.Calendar: {
      tableHeaderHeight = clamp(kitNumber(opts["calendar-header-height"], 40), 20, 120)
      fill = buildFillStyle(
        {
          bgRaw: opts["background-color"] ?? "rgba(22, 24, 28, 0.8)",
          bgEnabled: opts.background !== false,
          bgImageRaw: opts["background-image"],
          bgFit: kitString(opts["background-fill-type"], "stretch"),
          borderColorRaw: opts["border-color"] ?? "#1087e4ff",
          borderWidth: kitNumber(opts["border-width"], opts.border === false ? 0 : 1),
          borderStyle: kitString(opts["border-style"], "solid"),
          borderRadius: kitNumber(opts["border-radius"], 8),
        },
        mediaUrls,
      )
      unitStyle = buildTextStyle({
        fontRaw: opts["calendar-header-font"],
        fallbackSize: 12,
        fallbackColor: "#d5d5d6ff",
        align: "center",
      })
      textStyle = buildTextStyle({
        fontRaw: opts["cell-font"],
        fallbackSize: 12,
        fallbackColor: "#e2e8f0ff",
        align: "center",
      })
      kpiTitleStyle = buildTextStyle({
        fontRaw: opts["cell-today-font"],
        fallbackSize: 12,
        fallbackColor: "#1087e4ff",
        align: "center",
      })
      kpiValueStyle = buildTextStyle({
        fontRaw: opts["cell-other-font"],
        fallbackSize: 12,
        fallbackColor: "#878787ff",
        align: "center",
      })
      tableGridColor = packColorUint32(opts["calendar-header-border-bottom-color"], 0x9297c939)
      tableOddBg = packColorUint32(opts["cell-selected-bg-color"], 0x498dff2b)
      tableEvenBg = packColorUint32(opts["cell-hover-bg-color"], 0x1087e466)
      break
    }

    case KitKind.Timing: {
      const timingUnit = kitString(opts["timing-unit"], "seconds")
      const timingMode = kitString(opts["timing-mode"], "clockwise")
      const parseDurationSeconds = (raw: unknown): number => {
        if (typeof raw === "number" && Number.isFinite(raw)) return Math.max(0, raw)
        if (typeof raw === "string") {
          const trimmed = raw.trim()
          if (!trimmed) return 0
          const parts = trimmed.split(":").map((p) => Number(p))
          if (parts.length === 3 && parts.every((n) => Number.isFinite(n))) {
            return Math.max(0, parts[0]! * 3600 + parts[1]! * 60 + parts[2]!)
          }
          if (parts.length === 2 && parts.every((n) => Number.isFinite(n))) {
            return Math.max(0, parts[0]! * 60 + parts[1]!)
          }
          const num = Number(trimmed)
          if (Number.isFinite(num)) return Math.max(0, num)
        }
        return 0
      }
      const rawDuration =
        opts["timing-duration"] ??
        opts["countdown-seconds"] ??
        opts["countdown-time"] ??
        opts["initial-seconds"] ??
        opts["timing-start"] ??
        opts.duration
      const parsedDuration = parseDurationSeconds(rawDuration)
      const isCountdown = ["anticlockwise", "countdown", "down", "reverse", "倒计时"].includes(
        timingMode.trim().toLowerCase(),
      )
      controlMax = isCountdown ? (parsedDuration > 0 ? parsedDuration : 60) : parsedDuration
      controlValue = isCountdown ? 0 : Math.max(0, parseDurationSeconds(opts["start-seconds"] ?? 0))
      unit = boundText(timingUnit)
      subtext = boundText(timingMode)
      value = boundText(timingUnit === "seconds" ? "00:00:00" : timingUnit === "minutes" ? "00:00" : "00")
      flipDigits = kitString(opts["text-Type"], "text") === "card"
      textStyle = buildTextStyle({
        fontRaw: opts.font,
        fallbackSize: 24,
        fallbackColor: "#edededff",
        align: "center",
        letterSpacing: opts["font-spacing"],
        shadowColor: opts["font-shadow-color"],
        shadowBlur: Math.max(0, kitNumber(opts["font-shadow-blur"], 0)),
      })
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: opts["card-color"] ?? "#1c2636ff",
          bgEnabled: flipDigits,
          bgImageRaw: opts["card-image"],
          borderRadius: 4,
        },
        mediaUrls,
      )
      break
    }

    case KitKind.TimeScale: {
      controlValue = clamp(kitNumber(opts["current-time"], 7.2), 0, 24)
      controlRatio = clamp(controlValue / 24, 0, 1)
      controlSize = clamp(kitNumber(opts["cursor-size"], 24), 6, 80)
      controlOffsetY = clamp(kitNumber(opts["cursor-offset-y"], -4), -120, 120)
      tabHeight = clamp(kitNumber(opts["scale-height"], 30), 8, 120)
      controlPadLeft = clamp(kitNumber(opts["scale-padding"], 20), 0, 200)
      controlOffsetX = clamp(kitNumber(opts["scale-font-offset-y"], -8), -120, 120)
      controlBorderWidth = clamp(kitNumber(opts["scale-line-width"], 2), 0.5, 16)
      tableOddBg = packColorUint32(opts["scale-color"], 0xd0d0d0ff)
      tableGridColor = packColorUint32(opts["scale-line-color"], 0xd0d0d0ff)
      tableEvenBg = packColorUint32(opts["cursor-color"] ?? opts["scale-color"], 0x1087e4ff)
      textStyle = buildTextStyle({
        fontRaw: opts["scale-font"],
        fallbackSize: 14,
        fallbackColor: "#e2e8f0ff",
        align: "center",
      })
      break
    }

    case KitKind.TimeSelect: {
      const defSelect = kitString(opts["time-default-select"], "custom")
      const customContent = kitString(opts["time-custom-content"], "选择时间")
      const pad2 = (n: number) => String(n).padStart(2, "0")
      const applyFormatTokens = (fmt: string, dt: Date) => {
        const h24 = dt.getHours()
        const h12 = h24 % 12 || 12
        return fmt
          .replace(/YYYY/g, String(dt.getFullYear()))
          .replace(/MM/g, pad2(dt.getMonth() + 1))
          .replace(/DD/g, pad2(dt.getDate()))
          .replace(/HH/g, pad2(h24))
          .replace(/hh/g, pad2(h12))
          .replace(/mm/g, pad2(dt.getMinutes()))
          .replace(/ss/g, pad2(dt.getSeconds()))
      }
      const rawDateFmt = kitString(opts["date-format"], "YYYY-MM-DD")
      const dateFmt =
        rawDateFmt === "custom"
          ? kitString(opts["custom-date-format"], "YYYY-MM-DD")
          : rawDateFmt
      const rawTimeFmt = kitString(opts["time-format"], "HH:mm")
      const timeFmt =
        rawTimeFmt === "custom"
          ? kitString(opts["custom-time-format"], "HH:mm")
          : rawTimeFmt
      const showTime =
        opts["show-time"] !== false &&
        kitString(opts["time-select-type"], "").toLowerCase() !== "date"
      const formattedNow =
        showTime && timeFmt
          ? `${applyFormatTokens(dateFmt, nowDate)} ${applyFormatTokens(timeFmt, nowDate)}`.trim()
          : applyFormatTokens(dateFmt, nowDate)
      text = boundText(
        defSelect === "currentTime"
          ? formattedNow
          : customContent || "选择时间",
      )
      fill = buildFillStyle(
        {
          bgRaw: opts["background-color"] ?? opts["calendar-range-background-color"] ?? "#121722e6",
          bgEnabled: opts.background !== false,
          bgImageRaw: opts["background-image"],
          borderColorRaw: opts["border-color"] ?? opts["calendar-range-border-color"] ?? "#b8e1ffff",
          borderWidth: kitNumber(opts["border-width"] ?? opts["calendar-range-border-size"], 1.5),
          borderStyle: kitString(opts["border-style"], "solid"),
          borderRadius: kitNumber(opts["border-radius"], 4),
        },
        mediaUrls,
      )
      textStyle = buildTextStyle({
        fontRaw: opts["calendar-header-font"] ?? opts["text-font"],
        fallbackSize: 14,
        fallbackColor: "#e8f2ffff",
        align: "center",
      })
      menuIconKey = registerUrl(opts["calendar-icon"] ?? opts.icon, mediaUrls)
      tableOddBg = packColorUint32(opts["clear-icon-color"], 0x94a3b8ff)
      controlSize = clamp(kitNumber(opts["clear-icon-size"], 14), 8, 48)
      break
    }

    case KitKind.TimeRange: {
      subtext = boundText(kitString(opts["custom-start-time"], "选择起始时间"))
      value = boundText(kitString(opts["custom-end-time"], "选择结束时间"))
      unit = boundText(kitString(opts["calendar-range-separator"], "-"))
      fill = buildFillStyle(
        {
          bgRaw: opts["calendar-range-background-color"] ?? opts["background-color"] ?? "#121722e6",
          bgEnabled: true,
          bgImageRaw: opts["background-image"],
          borderColorRaw: opts["calendar-range-border-color"] ?? opts["border-color"] ?? "#d7e9ffff",
          borderWidth: kitNumber(opts["calendar-range-border-size"] ?? opts["border-width"], 1.5),
          borderStyle: kitString(opts["border-style"], "solid"),
          borderRadius: kitNumber(opts["border-radius"], 4),
        },
        mediaUrls,
      )
      textStyle = buildTextStyle({
        fontRaw: opts["calendar-header-font"] ?? opts["text-font"],
        fallbackSize: 13,
        fallbackColor: "#e8f2ffff",
        align: "center",
      })
      unitStyle = buildTextStyle({
        fontRaw: opts["calendar-range-separator-font"] ?? opts["calendar-header-font"],
        fallbackSize: 13,
        fallbackColor: "#94a3b8ff",
        align: "center",
      })
      menuIconKey = registerUrl(opts["calendar-icon"] ?? opts.icon, mediaUrls)
      break
    }

    case KitKind.AiChat: {
      mainElementImageKey = registerUrl(opts.image ?? layer.kit.bgImage, mediaUrls)
      text = boundText(kitString(opts["chat-title"], "鲸AI"))
      checked = !kitBoolean(opts["auto-hidden"], true)
      controlSize = clamp(kitNumber(opts["ball-size"], 60), 20, 200)
      textStyle = buildTextStyle({
        fontRaw: opts["font-style"] ?? opts["text-font"],
        fallbackSize: 14,
        fallbackColor: "#e8f4ffff",
        align: "center",
      })
      break
    }

    case KitKind.Gis2d: {
      let mapBg = ""
      let showScaleLine = false
      let mapZoom = 3.5
      let coordSys = "cartesian"
      const walkPieces = (pieces: unknown): void => {
        if (!Array.isArray(pieces)) return
        for (const piece of pieces) {
          const rec = kitRecord(piece)
          if (!rec) continue
          const pType = kitString(rec.type)
          const pOpts = kitRecord(rec.options)
          if (pType === "map" && pOpts) {
            showScaleLine = kitBoolean(pOpts["map-scaleline"], false)
            mapZoom = kitNumber(pOpts["map-zoom"], 3.5)
            coordSys = kitString(pOpts["coordinate-system"], "cartesian")
          }
          if (pType === "bottomImaLayer" && pOpts) {
            const url = registerUrl(pOpts.imageAddress, mediaUrls)
            if (url && !mapBg) mapBg = url
          }
          walkPieces(rec.pieces ?? rec.pieceData)
        }
      }
      walkPieces(source.pieces ?? source.pieceData)
      mainElementImageKey = mapBg || registerUrl(layer.kit.bgImage, mediaUrls)
      controlValue = mapZoom
      subtext = boundText(coordSys)
      text = boundText(kitString(layer.name, "二维孪生"))
      controlFlags = showScaleLine ? 512 : 0
      break
    }

    case KitKind.Checkbox: {
      checked =
        layer.kit.selected !== undefined
          ? Boolean(layer.kit.selected)
          : kitBoolean(opts.checked, false)
      text = boundText(kitString(opts.text, "启用"))
      const textRight = kitString(opts["text-position"], "left") === "right"
      itemGapX = clamp(kitNumber(opts.gap, 10), 0, 120)
      tabWidth = clamp(kitNumber(opts["label-width"], 0), 0, 500)
      controlOffsetX = clamp(kitNumber(opts["left-offset"], 0), 0, 200)
      controlOffsetY = clamp(kitNumber(opts["right-offset"], 0), 0, 200)
      controlSize = clamp(kitNumber(opts["checkbox-size"], 18), 10, 64)
      controlBorderWidth = clamp(kitNumber(opts["checkbox-border-width"], 1), 0, 12)
      controlRadius = clamp(kitNumber(opts["checkbox-border-radius"], 4), 0, 32)
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: opts["checkbox-background-color"] ?? "#ffffff",
          bgEnabled: true,
          borderColorRaw: opts["checkbox-border-color"] ?? "#cbd5e1ff",
          borderWidth: controlBorderWidth,
          borderStyle: controlBorderWidth > 0 ? "solid" : "none",
          borderRadius: controlRadius,
        },
        mediaUrls,
      )
      activeStyle = buildStateStyle(
        {
          bgRaw: opts["checkbox-checked-background-color"] ?? "#2492f7ff",
          bgEnabled: true,
          borderColorRaw: opts["checkbox-checked-border-color"] ?? "#2492f7ff",
          borderWidth: controlBorderWidth,
          borderStyle: controlBorderWidth > 0 ? "solid" : "none",
          borderRadius: controlRadius,
        },
        {},
        mediaUrls,
      )
      tableEvenBg = packColorUint32(opts["checkbox-check-color"], 0xffffffff)
      textStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 16,
        fallbackColor: "#ffffff",
        align: opts["text-align"] ?? (textRight ? "left" : "right"),
      })
      controlFlags =
        (textRight ? 1 : 0) |
        (text.length > 0 ? 2 : 0) |
        (kitBoolean(opts.disabled, false) ? 16 : 0)
      break
    }

    case KitKind.Input: {
      text = boundText(kitString(opts.text, ""))
      value = boundText(kitString(layer.control?.value ?? opts["current-value"], ""))
      subtext = boundText(kitString(opts.placeholder, "请输入"))
      const textRight = kitString(opts["text-position"], "left") === "right"
      itemGapX = clamp(kitNumber(opts.gap, 10), 0, 120)
      tabWidth = clamp(kitNumber(opts["label-width"], 0), 0, 500)
      tabHeight = clamp(kitNumber(opts["input-height"], 36), 18, 200)
      controlPadLeft = clamp(kitNumber(opts["input-padding-x"], 12), 0, 120)
      controlOffsetX = clamp(kitNumber(opts["left-offset"], 0), 0, 200)
      controlOffsetY = clamp(kitNumber(opts["right-offset"], 0), 0, 200)
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: opts["input-background-color"] ?? "#1e1e1eff",
          bgEnabled: true,
          borderColorRaw: opts["input-border-color"] ?? "#a2b1bf66",
          borderWidth: kitNumber(opts["input-border-width"], 1),
          borderStyle: "solid",
          borderRadius: kitNumber(opts["input-radius"], 4),
        },
        mediaUrls,
      )
      textStyle = buildTextStyle({
        fontRaw: opts["value-font"],
        fallbackSize: 14,
        fallbackColor: "#ffffff",
        align: opts["input-text-align"] ?? "left",
      })
      unitStyle = buildTextStyle({
        fontRaw: opts["placeholder-font"],
        fallbackSize: 14,
        fallbackColor: "#94a3b8ff",
        align: opts["input-text-align"] ?? "left",
      })
      kpiTitleStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 16,
        fallbackColor: "#ffffff",
        align: opts["text-align"] ?? (textRight ? "left" : "right"),
      })
      controlFlags =
        (textRight ? 1 : 0) |
        (text.length > 0 ? 2 : 0) |
        (kitBoolean(opts.disabled, false) ? 16 : 0)
      break
    }

    case KitKind.Switch: {
      checked =
        layer.kit.selected !== undefined
          ? Boolean(layer.kit.selected)
          : kitBoolean(opts.opened, false)
      text = boundText(kitString(opts.text, ""))
      const textRight = kitString(opts["text-position"], "right") === "right"
      tabWidth = clamp(kitNumber(opts["switch-width"], 42), 24, 240)
      tabHeight = clamp(kitNumber(opts["switch-height"], 24), 16, 120)
      controlRadius = clamp(kitNumber(opts["switch-radius"], 12), 0, 64)
      controlBorderWidth = clamp(kitNumber(opts["switch-border-width"], 1), 0, 12)
      controlSize = clamp(kitNumber(opts["thumb-size"], 18), 8, 100)
      tableRowGap = clamp(kitNumber(opts["thumb-radius"], Math.round(controlSize / 2)), 0, 64)
      itemGapX = clamp(kitNumber(opts.gap, 10), 0, 120)
      controlOffsetX = clamp(kitNumber(opts["left-offset"], 0), 0, 200)
      controlOffsetY = clamp(kitNumber(opts["right-offset"], 0), 0, 200)
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: opts["switch-background-color"] ?? "rgba(255,255,255,0.18)",
          bgEnabled: true,
          borderColorRaw: opts["switch-border-color"] ?? "rgba(255,255,255,0.2)",
          borderWidth: controlBorderWidth,
          borderStyle: controlBorderWidth > 0 ? "solid" : "none",
          borderRadius: controlRadius,
        },
        mediaUrls,
      )
      activeStyle = buildStateStyle(
        {
          bgRaw: opts["switch-active-background-color"] ?? "#2492f7ff",
          bgEnabled: true,
          borderColorRaw: opts["switch-active-border-color"] ?? "#2492f7ff",
          borderWidth: controlBorderWidth,
          borderStyle: controlBorderWidth > 0 ? "solid" : "none",
          borderRadius: controlRadius,
        },
        {},
        mediaUrls,
      )
      tableEvenBg = packColorUint32(opts["thumb-color"], 0xffffffff)
      tableOddBg = packColorUint32(opts["thumb-shadow-color"], 0x0000002e)
      textStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 16,
        fallbackColor: "#ffffff",
        align: opts["text-align"] ?? (textRight ? "left" : "right"),
      })
      controlFlags =
        (textRight ? 1 : 0) |
        (text.length > 0 ? 2 : 0) |
        (kitBoolean(opts.disabled, false) ? 16 : 0)
      break
    }

    case KitKind.NumberSlider: {
      text = boundText(kitString(opts.text, ""))
      const textRight = kitString(opts["text-position"], "left") === "right"
      controlMin = kitNumber(opts.min, 0)
      controlMax = Math.max(controlMin + 0.0001, kitNumber(opts.max, 1))
      const rawVal = kitNumber(opts["current-value"] ?? layer.control?.number, 0.8)
      controlValue = clamp(rawVal, controlMin, controlMax)
      controlRatio = clamp((controlValue - controlMin) / (controlMax - controlMin), 0, 1)
      value = boundText(String(Number(controlValue.toFixed(4))))
      const showValBox = kitBoolean(opts["show-value-box"], true)
      tabHeight = clamp(kitNumber(opts["track-height"], 4), 2, 32)
      controlRadius = clamp(kitNumber(opts["track-radius"], 2), 0, 32)
      controlSize = clamp(kitNumber(opts["thumb-size"], 14), 6, 48)
      controlBorderWidth = clamp(kitNumber(opts["thumb-border-width"], 0), 0, 12)
      tabWidth = clamp(kitNumber(opts["value-box-width"], 56), 24, 200)
      tableRowHeight = clamp(kitNumber(opts["value-box-height"], 30), 18, 100)
      itemGapX = clamp(kitNumber(opts.gap, 10), 0, 120)
      tableOddBg = packColorUint32(opts["track-background-color"], 0xffffff2e)
      tableEvenBg = packColorUint32(opts["thumb-color"], 0xffffffff)
      tableGridColor = packColorUint32(opts["thumb-border-color"], 0xffffffff)
      activeStyle = buildStateStyle(
        {
          bgRaw: opts["track-active-color"] ?? "#2492f7ff",
          bgEnabled: true,
        },
        {},
        mediaUrls,
      )
      hoverStyle = buildStateStyle(
        {
          bgRaw: opts["value-box-background-color"] ?? "#1e1e1eff",
          bgEnabled: true,
          borderColorRaw: opts["value-box-border-color"] ?? "#a2b1bf80",
          borderWidth: kitNumber(opts["value-box-border-width"], 1),
          borderStyle: "solid",
          borderRadius: kitNumber(opts["value-box-radius"], 4),
        },
        {
          fontRaw: opts["value-font"],
          fallbackSize: 15,
          fallbackColor: "#c7c7c7ff",
          align: "center",
        },
        mediaUrls,
      )
      textStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 16,
        fallbackColor: "#ffffff",
        align: opts["text-align"] ?? (textRight ? "left" : "right"),
      })
      unitStyle = buildTextStyle({
        fontRaw: opts["value-font"],
        fallbackSize: 15,
        fallbackColor: "#c7c7c7ff",
        align: "center",
      })
      controlFlags = (textRight ? 1 : 0) | (text.length > 0 ? 2 : 0) | (showValBox ? 4 : 0)
      break
    }

    case KitKind.TimeSlider: {
      const pad2 = (n: number) => String(Math.floor(n)).padStart(2, "0")
      const defaultDateStr = `${nowDate.getFullYear()}-${pad2(nowDate.getMonth() + 1)}-${pad2(nowDate.getDate())}`
      const dateStr = kitString(opts["selected-date"], defaultDateStr)
      const startH = clamp(kitNumber(opts["selected-hour"], 0), 0, 23)
      const spanH = clamp(kitNumber(opts["selected-span-hours"], 16), 1, 24)
      const hasExplicitCur =
        opts["current-time"] !== undefined &&
        opts["current-time"] !== null &&
        String(opts["current-time"]).trim() !== ""
      const curDate = hasExplicitCur
        ? new Date(kitNumber(opts["current-time"], nowDate.getTime()))
        : nowDate
      const safeCurDate = Number.isNaN(curDate.getTime()) ? nowDate : curDate
      const curH = safeCurDate.getHours() + safeCurDate.getMinutes() / 60
      const relH = clamp(curH - startH, 0, spanH)
      controlMin = startH
      controlMax = spanH
      controlValue = startH + relH
      controlRatio = clamp(relH / spanH, 0, 1)
      const dispH = Math.floor(controlValue) % 24
      const dispM = Math.floor((controlValue % 1) * 60)
      const dispS = safeCurDate.getSeconds()
      const formatWithTokens = (fmt: string, ymd: string) => {
        const [yy = String(nowDate.getFullYear()), mm = pad2(nowDate.getMonth() + 1), dd = pad2(nowDate.getDate())] =
          ymd.split(/[-/.]/)
        const h12 = dispH % 12 || 12
        return fmt
          .replace(/YYYY/g, yy)
          .replace(/MM/g, pad2(Number(mm) || 1))
          .replace(/DD/g, pad2(Number(dd) || 1))
          .replace(/HH/g, pad2(dispH))
          .replace(/hh/g, pad2(h12))
          .replace(/mm/g, pad2(dispM))
          .replace(/ss/g, pad2(dispS))
      }
      const dispDateFmt = kitString(opts["display-date-format"], "YYYY-MM-DD")
      const dispTimeFmt = kitString(opts["display-time-format"], "HH:mm")
      const formattedDate =
        dispDateFmt && dispDateFmt !== "custom" ? formatWithTokens(dispDateFmt, dateStr) : dateStr
      const formattedTime =
        dispTimeFmt && dispTimeFmt !== "custom"
          ? formatWithTokens(dispTimeFmt, dateStr)
          : `${pad2(dispH)}:${pad2(dispM)}`
      subtext = boundText(formattedDate)
      value = boundText(`${formattedDate} ${formattedTime}`)
      unit = boundText(`${spanH}h`)
      checked = kitBoolean(opts.autoplay, false)
      tabHeight = clamp(kitNumber(opts["track-height"], 5), 2, 24)
      controlSize = clamp(kitNumber(opts["handle-size"], 14), 6, 40)
      tableRowHeight = clamp(kitNumber(opts["picker-height"], 28), 18, 64)
      fill = buildFillStyle(
        {
          bgRaw: opts["panel-background-color"] ?? "#15192100",
          bgEnabled: Boolean(opts["panel-background-color"]),
          borderColorRaw: opts["panel-border-color"] ?? "#45454500",
          borderWidth: kitNumber(opts["panel-border-width"], 0),
          borderStyle: "solid",
          borderRadius: kitNumber(opts["panel-radius"], 6),
        },
        mediaUrls,
      )
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: opts["control-background-color"] ?? "#1e1e1eff",
          bgEnabled: true,
          borderColorRaw: opts["control-border-color"] ?? "#a2b1bfff",
          borderWidth: 1,
          borderStyle: "solid",
          borderRadius: 4,
        },
        mediaUrls,
      )
      activeStyle = buildStateStyle(
        {
          bgRaw: opts["track-active-color"] ?? "#2492f7ff",
          bgEnabled: true,
        },
        {},
        mediaUrls,
      )
      tableOddBg = packColorUint32(opts["track-background-color"], 0xffffff2e)
      tableEvenBg = packColorUint32(opts["button-background-color"], 0x2492f7ff)
      tableGridColor = packColorUint32(opts["tooltip-background-color"], 0x2492f7ff)
      textStyle = buildTextStyle({
        fontRaw: opts["control-font"],
        fallbackSize: 13,
        fallbackColor: "#f5f7faff",
        align: "center",
      })
      unitStyle = buildTextStyle({
        fontRaw: opts["hour-font"],
        fallbackSize: 13,
        fallbackColor: "#ffffffff",
        align: "center",
      })
      kpiTitleStyle = buildTextStyle({
        fontRaw: opts["tooltip-font"],
        fallbackSize: 12,
        fallbackColor: "#ffffffff",
        align: "center",
      })
      controlFlags = 256 | (checked ? 128 : 0)
      break
    }

    case KitKind.ColorPicker: {
      const showLabel = kitBoolean(opts["show-label"], false)
      const showValue = kitBoolean(opts["show-value"], true)
      const textRight = kitString(opts["text-position"], "left") === "right"
      const isCircle = kitString(opts["swatch-shape"], "square") === "circle"
      text = boundText(kitString(opts.text, "颜色"))
      value = boundText(kitString(opts["current-value"] ?? layer.control?.value, "#498DFFFF").toUpperCase())
      controlSize = clamp(kitNumber(opts["swatch-size"], 20), 8, 80)
      controlRadius = clamp(kitNumber(opts["swatch-radius"], 3), 0, 40)
      controlBorderWidth = clamp(kitNumber(opts["swatch-border-width"], 1), 0, 12)
      controlOffsetX = clamp(kitNumber(opts["swatch-offset-x"], 8), -100, 100)
      controlOffsetY = clamp(kitNumber(opts["swatch-offset-y"], 0), -100, 100)
      controlPadLeft = clamp(kitNumber(opts["value-offset-x"], 13), 0, 120)
      itemGapX = clamp(kitNumber(opts.gap, 10), 0, 120)
      tableEvenBg = packColorUint32(value, 0x498dffff)
      tableOddBg = packColorUint32(opts["swatch-border-color"], 0xffffff44)
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: opts["control-background"] ?? "#1e2430ff",
          bgEnabled: true,
          borderColorRaw: opts["control-border"] ?? "#546376aa",
          borderWidth: kitNumber(opts["control-border-width"], 1),
          borderStyle: "solid",
          borderRadius: kitNumber(opts["control-radius"], 4),
        },
        mediaUrls,
      )
      textStyle = buildTextStyle({
        fontRaw: opts["value-font"],
        fallbackSize: 15,
        fallbackColor: "#dce5efff",
        align: "left",
      })
      kpiTitleStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 15,
        fallbackColor: "#ffffffff",
        align: opts["text-align"] ?? "left",
      })
      controlFlags =
        (textRight ? 1 : 0) |
        (showLabel ? 2 : 0) |
        (showValue ? 4 : 0) |
        (isCircle ? 8 : 0)
      break
    }

    case KitKind.Upload: {
      const showLabel = kitBoolean(opts["show-label"], false)
      const textRight = kitString(opts["text-position"], "left") === "right"
      text = boundText(kitString(opts.text, "点击选择文件"))
      value = boundText(kitString(layer.control?.value, ""))
      controlPadLeft = clamp(kitNumber(opts["value-offset-x"], 12), 0, 120)
      itemGapX = clamp(kitNumber(opts.gap, 10), 0, 120)
      const hasBgImg = Boolean(kitFileUrl(opts["background-image"]))
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: opts["control-background"] ?? (hasBgImg ? "#313e4d00" : "#1e293bff"),
          bgEnabled: Boolean(opts["control-background"] || !hasBgImg),
          borderColorRaw: opts["control-border"] ?? (hasBgImg ? "#949ca400" : "#64748bff"),
          borderWidth: kitNumber(opts["control-border-width"], hasBgImg ? 0 : 1),
          borderStyle: hasBgImg ? "none" : "solid",
          borderRadius: kitNumber(opts["control-radius"], 4),
        },
        mediaUrls,
      )
      textStyle = buildTextStyle({
        fontRaw: opts["value-font"],
        fallbackSize: 14,
        fallbackColor: "#e3e3e3ff",
        align: "center",
      })
      kpiTitleStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 14,
        fallbackColor: "#ffffffff",
        align: "left",
      })
      controlFlags = (textRight ? 1 : 0) | (showLabel ? 2 : 0)
      break
    }

    case KitKind.Tree: {
      const treeRows = extractKitTreeItems(source, opts)
      activeIndex = clamp(
        layer.kit.activeItemIndex ?? layer.control?.active ?? Math.min(3, Math.max(0, treeRows.length - 1)),
        0,
        Math.max(0, treeRows.length - 1),
      )
      const collapsedKeys = new Set<string>(
        layer.kit.collapsedNodeKeys ??
          (Array.isArray(opts["collapsed-keys"])
            ? opts["collapsed-keys"].map((k) => String(k))
            : []),
      )
      items = treeRows.slice(0, MAX_ITEMS).map((item, idx, all) => {
        const depth = item.depth ?? 0
        const hasChildren = idx + 1 < all.length && (all[idx + 1].depth ?? 0) > depth
        const nodeKey = `${depth}:${item.label}:${idx}`
        const isCollapsed =
          collapsedKeys.has(nodeKey) ||
          collapsedKeys.has(item.label) ||
          collapsedKeys.has(String(idx))
        return new KitItemT(
          boundText(item.label),
          `${depth}|${hasChildren ? 1 : 0}|${isCollapsed ? 0 : 1}`,
          "",
          idx === activeIndex,
          -1,
          0,
        )
      })
      tableRowHeight = clamp(kitNumber(opts["tree-node-height"], 34), 16, 120)
      itemGapX = clamp(kitNumber(opts["tree-node-indent"], 29), 4, 120)
      controlSize = clamp(kitNumber(opts["tree-expand-icon-size"], 16), 8, 48)
      tableEvenBg = packColorUint32(opts["tree-expand-icon-color"], 0xffffffff)
      const rawPad = Array.isArray(opts["tree-padding"]) ? opts["tree-padding"] : [8, 8, 8, 8]
      controlPadTop = clamp(kitNumber(rawPad[0], 8), 0, 120)
      controlPadRight = clamp(kitNumber(rawPad[1], 8), 0, 120)
      controlPadBottom = clamp(kitNumber(rawPad[2], 8), 0, 120)
      controlPadLeft = clamp(kitNumber(rawPad[3], 8), 0, 120)
      fill = buildFillStyle(
        {
          bgRaw: opts["tree-background-color"] ?? "rgb(16, 20, 31)",
          bgEnabled: true,
          bgImageRaw: opts["tree-background-image"],
          borderColorRaw: opts["tree-border-color"] ?? "#ffffff00",
          borderWidth: kitNumber(opts["tree-border-width"], 0),
          borderStyle: kitString(opts["tree-border-style"], "none"),
          borderRadius: kitNumber(opts["tree-border-radius"], 4),
        },
        mediaUrls,
      )
      itemDefaultFill = buildFillStyle(
        {
          bgRaw: opts["tree-node-background-color"] ?? "#00000000",
          bgEnabled: Boolean(opts["tree-node-background-color"]),
        },
        mediaUrls,
      )
      hoverStyle = buildStateStyle(
        {
          bgRaw: opts["tree-node-hover-background-color"] ?? "rgb(36, 45, 63)",
          bgEnabled: true,
        },
        {},
        mediaUrls,
      )
      activeStyle = buildStateStyle(
        {
          bgRaw: opts["tree-node-selected-background-color"] ?? "rgba(30, 126, 252, 0.22)",
          bgEnabled: true,
        },
        {
          fontRaw: opts["tree-selected-font"],
          fallbackSize: 15,
          fallbackColor: "#ffffffff",
          align: opts["text-position"] ?? "left",
        },
        mediaUrls,
      )
      textStyle = buildTextStyle({
        fontRaw: opts["tree-font"],
        fallbackSize: 15,
        fallbackColor: "#ccccccff",
        align: opts["text-position"] ?? "left",
        letterSpacing: opts["font-spacing"],
      })
      kpiTitleStyle = buildTextStyle({
        fontRaw: opts["tree-selected-font"],
        fallbackSize: 15,
        fallbackColor: "#ffffffff",
        align: opts["text-position"] ?? "left",
        letterSpacing: opts["font-spacing"],
      })
      tableOddBg = packColorUint32(opts["tree-checkbox-checked-background-color"], 0x1e7efcff)
      controlFlags = kitBoolean(opts["use-multiple"], false) ? 64 : 0
      break
    }

    case KitKind.ProcessEquipment25d: {
      subtext = boundText(kitString(opts["equipment-type"], "blower"))
      activeIndex = clamp(Math.floor(kitNumber(opts["equipment-index"], 0)), 0, 27)
      text = boundText(kitString(opts.text ?? opts["label-text"], ""))
      animateEnabled = kitBoolean(opts.animate ?? layer.widgetConfig?.animate, true)
      animationSpeed = clamp(kitNumber(opts["animation-speed"], 18), 1, 120)
      controlRatio = clamp(kitNumber(opts["liquid-level"], 65) / 100, 0, 1)
      maskColor = packColorUint32(opts["accent-color"], 0x22d3eeff)
      textStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 13,
        fallbackColor: "#cbd5e1ff",
        align: "center",
      })
      const isPipe =
        subtext.trim().toLowerCase() === "pipe-flow" ||
        subtext.trim().toLowerCase() === "pipe" ||
        subtext.trim() === "管线" ||
        activeIndex === 26
      if (isPipe) {
        weatherCity = boundText(kitString(opts["from-layer"], ""))
        weatherCondition = boundText(kitString(opts["to-layer"], ""))
        weatherTemp = boundText(kitString(opts["from-anchor"], "auto"))
        weatherWind = boundText(kitString(opts["to-anchor"], "auto"))
        value = boundText(kitString(opts["route-mode"], "straight"))
        unit = boundText(kitString(opts["pipe-style"], "water"))
        controlSize = clamp(kitNumber(opts["pipe-width"], unit === "power" ? 5 : 9), 2, 28)
      }
      const showGrid = kitBoolean(opts["show-grid"], false)
      const showLabel = kitBoolean(opts["show-label"], !isPipe)
      const pillLabel = kitBoolean(opts["pill-label"], false)
      const reverseFlow = kitBoolean(opts["reverse-flow"], false)
      const showArrow = kitBoolean(opts["show-arrow"], isPipe)
      controlFlags =
        (showGrid ? 1 : 0) |
        (showLabel ? 2 : 0) |
        (pillLabel ? 16 : 0) |
        (reverseFlow ? 32 : 0) |
        (showArrow ? 64 : 0)
      break
    }

    case KitKind.ProcessChain25d: {
      const variant = kitString(opts["chain-variant"], "full").toLowerCase() === "compact" ? "compact" : "full"
      subtext = variant
      text = ""
      animateEnabled = kitBoolean(opts.animate ?? layer.widgetConfig?.animate, true)
      animationSpeed = clamp(kitNumber(opts["animation-speed"], 18), 1, 120)
      controlRatio = clamp(kitNumber(opts["liquid-level"], 65) / 100, 0, 1)
      maskColor = packColorUint32(opts["accent-color"], 0x22d3eeff)
      activeIndex = clamp(
        Math.floor(layer.kit.activeItemIndex ?? kitNumber(opts["selected-node"], 0)),
        0,
        31,
      )
      textStyle = buildTextStyle({
        fontRaw: opts["text-font"],
        fallbackSize: 13,
        fallbackColor: "#cbd5e1ff",
        align: "center",
      })
      kpiTitleStyle = buildTextStyle({
        fontRaw: opts["callout-title-font"],
        fallbackSize: 13,
        fallbackColor: "#cbd5e1ff",
        align: "left",
      })
      kpiValueStyle = buildTextStyle({
        fontRaw: opts["callout-value-font"],
        fallbackSize: 22,
        fallbackColor: "#f8fafcff",
        align: "left",
        shadowColor: "#22d3ee88",
        shadowBlur: 6,
      })

      const rawNodeLabels = Array.isArray(opts["node-labels"]) ? opts["node-labels"] : []
      items = rawNodeLabels.slice(0, MAX_ITEMS).map((entry, idx) => {
        if (entry && typeof entry === "object" && !Array.isArray(entry)) {
          const rec = entry as Record<string, unknown>
          return new KitItemT(
            boundText(kitString(rec.label)),
            boundText(kitString(rec.value)),
            "",
            Boolean(rec.selected) || (Boolean(layer.kit?.selected) && idx === activeIndex),
            rec.ratio !== undefined ? clamp(kitNumber(rec.ratio, -1), -1, 1) : -1,
            packColorUint32(rec.color, 0),
          )
        }
        return new KitItemT(
          boundText(kitString(entry)),
          "",
          "",
          Boolean(layer.kit?.selected) && idx === activeIndex,
          -1,
          0,
        )
      })

      const showCallouts = kitBoolean(opts["show-callouts"], variant === "compact")
      if (showCallouts && Array.isArray(opts["callout-items"])) {
        kpiItems = opts["callout-items"].slice(0, 6).map((entry) => {
          const rec = kitRecord(entry) ?? {}
          return new KitItemT(
            boundText(kitString(rec.label, "指标")),
            boundText(kitString(rec.value, "0")),
            registerUrl(rec.icon, mediaUrls),
            false,
            -1,
            packColorUint32(rec.color, 0),
          )
        })
      }

      const showGrid = kitBoolean(opts["show-grid"], true)
      const showLabel = kitBoolean(opts["show-label"], true)
      const showPower = kitBoolean(opts["show-power-line"], variant === "full")
      const pillLabel = kitBoolean(opts["pill-label"], variant === "compact")
      controlFlags =
        (showGrid ? 1 : 0) |
        (showLabel ? 2 : 0) |
        (showCallouts ? 4 : 0) |
        (showPower ? 8 : 0) |
        (pillLabel ? 16 : 0)
      break
    }
  }

  // Customizable selection-transfer highlight color for kit controls/tables/lists receiving selection transfer.
  const hasActiveSelTransfer = Boolean(layer.widgetConfig?.activeSelectionTransfer)
  const customSelHighlight =
    hasActiveSelTransfer &&
    typeof layer.widgetConfig?.selectionHighlightColor === "string" &&
    layer.widgetConfig.selectionHighlightColor.trim()
      ? layer.widgetConfig.selectionHighlightColor.trim()
      : ""
  const isTableOrListKit = kind === KitKind.Table || kind === KitKind.List
  if (
    hasActiveSelTransfer &&
    kind === KitKind.List &&
    typeof layer.kit?.activeItemIndex === "number" &&
    layer.kit.activeItemIndex >= 0
  ) {
    showSelected = true
  }
  const effectiveSelHighlight =
    customSelHighlight || (hasActiveSelTransfer && isTableOrListKit && showSelected ? "#38bdf8" : "")
  if (effectiveSelHighlight) {
    const packedHighlight = packColorUint32(effectiveSelHighlight, 0x38bdf8ff)
    if (activeStyle?.fill) {
      activeStyle.fill.bgColor = packedHighlight
      activeStyle.fill.borderColor = packedHighlight
      if (activeStyle.fill.borderWidth <= 0) activeStyle.fill.borderWidth = 1
    } else {
      activeStyle = buildStateStyle(
        {
          bgRaw: effectiveSelHighlight,
          bgEnabled: true,
          borderColorRaw: effectiveSelHighlight,
          borderWidth: 1,
        },
        { fallbackColor: "#ffffff" },
        mediaUrls,
      )
    }
  }

  const snapshotObj = new KitSnapshotT(
    kind,
    designWidth,
    designHeight,
    visible,
    passThrough,
    fill,
    textStyle,
    text,
    subtext,
    value,
    unit,
    unitStyle,
    hoverStyle,
    activeStyle,
    checked,
    showHover,
    showSelected,
    items,
    activeIndex,
    rowsCount,
    colsCount,
    itemGapX,
    itemGapY,
    tabPosition,
    tabWidth,
    tabHeight,
    maskColor,
    weatherCity,
    weatherCondition,
    weatherTemp,
    weatherWind,
    weatherIconKey,
    weatherColumn,
    weatherReverse,
    weatherIconSize,
    tableColumns,
    tableRows,
    tableShowIndex,
    tableIndexTitle,
    tableHeaderHeight,
    tableRowHeight,
    tableRowGap,
    tableHeaderFill,
    tableHeaderText,
    tableOddBg,
    tableEvenBg,
    tableGridColor,
    flipDigits,
    trendDirection,
    shapeKind,
    pageIndex,
    pageCount,
    showPager,
    singleLine,
    itemDefaultFill,
    mainElementImageKey,
    mainElementWidth,
    mainElementHeight,
    mainElementOffsetX,
    mainElementOffsetY,
    kpiItems,
    kpiTitleStyle,
    kpiValueStyle,
    menuBgImageKey,
    menuIconKey,
    animationSpeed,
    animateEnabled,
    controlMin,
    controlMax,
    controlValue,
    controlRatio,
    controlFlags,
    controlRadius,
    controlSize,
    controlBorderWidth,
    controlOffsetX,
    controlOffsetY,
    controlPadTop,
    controlPadRight,
    controlPadBottom,
    controlPadLeft,
    calYear,
    calMonth,
    calFirstWeekday,
    calDaysInMonth,
    calToday,
    scene3d,
    shapeSvgPath,
    shapeLineArrowStart,
    shapeLineArrowEnd,
    shapeAnimKind,
  )

  const builder = new flatbuffers.Builder(1024)
  const rootOffset = snapshotObj.pack(builder)
  KitSnapshot.finishKitSnapshotBuffer(builder, rootOffset)
  return {
    snapshot: builder.asUint8Array(),
    mediaUrls,
    binaryAssetUrls,
  }
}
