/**
 * Single-source-of-truth pure kit runtime & layer derivation engine.
 * Publish-safe: NEVER imports React, shadcn, or src/kits/data/*.json.
 */

import { newControl, type ControlItem, type ControlKind, type ControlState } from "@/controls/catalog"
import type {
  ComponentCategoryId,
  EditableLayer,
  InteractionRule,
  WidgetConfig,
  WidgetTextAlign,
} from "@/lib/editorTypes"
import { defaultMediaState, type MediaState } from "@/media/catalog"
import { MEDIA_SAMPLE_PATHS } from "@/media/mediaSamples"
import { extractProjectAssetMime } from "@/lib/canvasImages"
import { isBoardGroupPanel, resolveLayerParents } from "@/lib/layerHierarchy"
import { resolveSelectionActiveIndexForLayer } from "@/lib/linkageSelectionRuntime"
import type { KitConditionContext } from "@/vendor/data-wind/data/dataConditions"
import {
  filteredKitRows,
  kitBoolean,
  kitChartKindSpec,
  kitColorAlpha,
  kitColorCss,
  kitColorHex6,
  kitColorRgba,
  kitColorUnitRgb,
  kitFileUrl,
  kitGradient,
  kitNumber,
  kitPair,
  kitRecord,
  kitRows,
  kitString,
  kitTextFont,
  kitWidgetToChartState,
} from "./chartAdapter"
import type {
  KitGroupLockState,
  KitLayerMeta,
  KitNinePatchInsets,
  KitRuntimeOverrides,
  ReferenceKitPiece,
  ReferenceKitWidget,
} from "./types"
import {
  defaultKitWeatherSample,
  kitWeatherConditionKey,
  kitWeatherIconKey,
} from "./weather"

export {
  filteredKitRows,
  kitBoolean,
  kitColorAlpha,
  kitColorCss,
  kitColorHex6,
  kitColorRgba,
  kitColorUnitRgb,
  kitFileUrl,
  kitGradient,
  kitNumber,
  kitPair,
  kitRecord,
  kitRows,
  kitString,
  kitTextFont,
}

const VALID_HEX6 = /^#[0-9a-f]{6}$/i

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

function normalizeRotationDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0
  let r = deg % 360
  if (r > 180) r -= 360
  if (r < -180) r += 360
  return clamp(r, -360, 360)
}

function normalizeHex6OrUndefined(value: unknown): string | undefined {
  const hex = typeof value === "string" ? value.trim() : kitColorHex6(value)
  if (!hex || !VALID_HEX6.test(hex)) return undefined
  return hex.toLowerCase()
}

function cloneJson<T>(value: T): T {
  return typeof structuredClone === "function"
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T)
}

/** Return canonical shanhaibi widget type string from a kit source node. */
export function kitWidgetKind(source: ReferenceKitWidget): string {
  return kitString(source.type || source.widgetType, "widget.group.panel")
}

/** Return normalized groupStatus string key on a kit node or 3D piece. */
export function kitGroupStatusKey(node: { groupStatus?: unknown }): string {
  const status = node.groupStatus
  if (typeof status === "string") return status
  if (typeof status === "number") return String(status)
  return ""
}

/** Parse shanhaibi `groupStatus` lock/open/hidden flags on a widget or 3D piece. */
export function kitGroupLockState(node: {
  groupStatus?: unknown
  hidden?: unknown
  locked?: unknown
}): KitGroupLockState {
  const raw = node.groupStatus
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    return {
      locked: Boolean(rec.locked ?? rec.lock ?? node.locked),
      open: rec.open !== undefined ? Boolean(rec.open) : true,
      hidden: Boolean(rec.hidden ?? rec.hide ?? node.hidden),
    }
  }
  const key = kitGroupStatusKey(node).toLowerCase()
  return {
    locked: Boolean(node.locked) || key.includes("lock"),
    open: !key.includes("close"),
    hidden: Boolean(node.hidden) || key.includes("hide") || key.includes("hidden"),
  }
}

/** Look up a nested 3D piece at an integer path inside a kit widget. */
export function kitPieceAt(
  source: ReferenceKitWidget | ReferenceKitPiece | undefined,
  path: readonly number[] = [],
): ReferenceKitPiece | undefined {
  if (!source) return undefined
  if (path.length === 0) return source as ReferenceKitPiece
  let current: ReferenceKitWidget | ReferenceKitPiece | undefined = source
  for (const index of path) {
    if (!current) return undefined
    const list: ReferenceKitPiece[] = Array.isArray(current.pieces)
      ? current.pieces
      : "pieceData" in current && Array.isArray(current.pieceData)
        ? current.pieceData
        : []
    current = list[index]
  }
  return current as ReferenceKitPiece | undefined
}

/** Extract hierarchical flattened tree nodes from Shanhaibi tree `privateData` or custom text options. */
export function extractKitTreeItems(
  source: ReferenceKitWidget,
  opts: Record<string, unknown> = kitRecord(source.options) ?? {},
): ControlItem[] {
  const mode = kitString(opts["tree-option-setting"], "data")
  if (mode === "custom" && Array.isArray(opts["tree-value-text-option"])) {
    const out: ControlItem[] = []
    for (const raw of opts["tree-value-text-option"]) {
      const text = kitString(raw)
      if (!text.trim()) continue
      const indent = text.match(/^ */)?.[0].length ?? 0
      out.push({ label: text.trim(), depth: Math.min(8, Math.floor(indent / 2)) })
      if (out.length >= 128) break
    }
    if (out.length > 0) return out
  }
  const priv = kitRecord(source.privateData)
  const rawData = Array.isArray(priv?.data)
    ? priv.data
    : Array.isArray(priv?.rows)
      ? priv.rows
      : []
  if (rawData.length > 0) {
    // Build deduplicated prefix tree from tabular multi-level rows (e.g. [一级, 二级, 三级, 四级])
    type TreeNode = { label: string; depth: number; children: TreeNode[]; map: Map<string, TreeNode> }
    const roots: TreeNode[] = []
    const rootMap = new Map<string, TreeNode>()
    for (const row of rawData) {
      const cells: string[] = Array.isArray(row)
        ? row.map((cell) => kitString(cell).trim())
        : row && typeof row === "object"
          ? Object.values(row as Record<string, unknown>).map((cell) => kitString(cell).trim())
          : []
      let curList = roots
      let curMap = rootMap
      for (let d = 0; d < Math.min(8, cells.length); d++) {
        const val = cells[d]
        if (!val) break
        let node = curMap.get(val)
        if (!node) {
          node = { label: val, depth: d, children: [], map: new Map() }
          curMap.set(val, node)
          curList.push(node)
        }
        curList = node.children
        curMap = node.map
      }
    }
    const flat: ControlItem[] = []
    const walk = (nodes: TreeNode[]) => {
      for (const n of nodes) {
        if (flat.length >= 128) return
        flat.push({ label: n.label, depth: n.depth })
        walk(n.children)
      }
    }
    walk(roots)
    if (flat.length > 0) return flat
  }
  return [
    { label: "数据总览", depth: 0 },
    { label: "全局大屏", depth: 1 },
    { label: "设备态势", depth: 1 },
    { label: "指标看板", depth: 1 },
    { label: "设备监控", depth: 0 },
    { label: "状态监测", depth: 1 },
    { label: "在线设备", depth: 2 },
  ]
}

/** Return true if a kit source node is a tab or panel-tab container. */
export function isKitTabPanel(source: ReferenceKitWidget): boolean {
  const kind = kitWidgetKind(source)
  return kind === "widget.group.panel-tab" || kind === "widget.group.tab"
}

/** Extract display tab labels from a tab / panel-tab source widget. */
export function kitTabLabels(source: ReferenceKitWidget): string[] {
  const opts = kitRecord(source.options) ?? {}
  const candidate = opts["panel-button-name"] ?? opts["tabs-name-option"] ?? opts.tabs
  if (Array.isArray(candidate) && candidate.length > 0) {
    const labels = candidate
      .map((item, idx) => {
        if (typeof item === "string") return item
        const rec = kitRecord(item)
        return kitString(rec?.label ?? rec?.name ?? rec?.title, `标签${idx + 1}`)
      })
      .filter(Boolean)
    if (labels.length > 0) return labels
  }
  if (Array.isArray(source.widgets) && source.widgets.length > 0) {
    return source.widgets.map((child, idx) => kitString(child.name, `标签${idx + 1}`))
  }
  return ["标签1", "标签2"]
}

/** Resolve active tab index for a tab / panel-tab widget. */
export function kitTabIndex(source: ReferenceKitWidget, layer?: EditableLayer): number {
  const labels = kitTabLabels(source)
  const opts = kitRecord(source.options) ?? {}
  const rawIdx =
    layer?.kit?.activeTabIndex ??
    opts["default-selected"] ??
    opts.activeTabIndex ??
    opts.tabIndex ??
    0
  const idx = Math.floor(kitNumber(rawIdx, 0))
  return labels.length > 0 ? clamp(idx, 0, labels.length - 1) : 0
}

/** Extract flat `ControlItem[]` choices from `buttons`, `buttons-v2`, or `dropdown-v2` options. */
export function resolveKitTextContent(
  source: ReferenceKitWidget,
  opts: Record<string, unknown> = kitRecord(source.options) ?? {},
  fallback = "",
  conditionCtx?: KitConditionContext,
): string {
  const rows = filteredKitRows(source, conditionCtx)
  if (rows.length > 0) {
    const relatedFields = kitRecord(opts["related-fields"])
    let boundKey: string | undefined
    if (relatedFields) {
      const textBinding = relatedFields.text ?? Object.values(relatedFields)[0]
      const list = Array.isArray(textBinding) ? textBinding : [textBinding]
      for (const entry of list) {
        const rec = kitRecord(entry)
        if (rec && Array.isArray(rec.uid) && rec.uid.length > 0) {
          boundKey = kitString(rec.uid[rec.uid.length - 1]).trim() || undefined
          if (boundKey) break
        }
      }
    }
    const firstRow = rows[0]!
    if (boundKey && firstRow[boundKey] !== undefined && firstRow[boundKey] !== null) {
      return kitString(firstRow[boundKey], fallback)
    }
    if (opts.text === undefined || opts.text === null) {
      const pd = kitRecord(source.privateData)
      const pdFields = Array.isArray(pd?.fields) ? pd.fields : []
      for (const f of pdFields) {
        const uid = kitString(kitRecord(f)?.uid).trim()
        if (uid && firstRow[uid] !== undefined && firstRow[uid] !== null) {
          return kitString(firstRow[uid], fallback)
        }
      }
      const firstVal = Object.values(firstRow).find(
        (v) => v !== null && v !== undefined && (typeof v === "string" || typeof v === "number"),
      )
      if (firstVal !== undefined) return kitString(firstVal, fallback)
    }
  }
  return kitString(opts.text, fallback)
}

function extractChoiceFieldKeys(raw: unknown): string[] {
  if (typeof raw === "string" && raw.trim()) return [raw.trim()]
  const list = Array.isArray(raw) ? raw : raw ? [raw] : []
  const out: string[] = []
  for (const item of list) {
    if (typeof item === "string" && item.trim()) {
      out.push(item.trim())
      continue
    }
    const rec = kitRecord(item)
    if (!rec) continue
    if (Array.isArray(rec.uid) && rec.uid.length > 0) {
      const last = kitString(rec.uid[rec.uid.length - 1]).trim()
      if (last) out.push(last)
    } else if (typeof rec.uid === "string" && rec.uid.trim()) {
      out.push(rec.uid.trim())
    } else if (typeof rec.id === "string" && rec.id.trim()) {
      out.push(rec.id.trim())
    } else if (typeof rec.field === "string" && rec.field.trim()) {
      out.push(rec.field.trim())
    }
  }
  return out
}

function readRowChoiceLabel(
  row: Record<string, unknown>,
  fieldKeys: readonly string[],
  fallback: string,
): string {
  for (const key of fieldKeys) {
    if (Object.prototype.hasOwnProperty.call(row, key)) {
      const val = row[key]
      if (val !== null && val !== undefined && String(val).trim() !== "") {
        return String(val)
      }
    }
  }
  const conventional = row.label ?? row.name ?? row.opt_label ?? row.f_name ?? row.f_1
  if (conventional !== null && conventional !== undefined && String(conventional).trim() !== "") {
    return String(conventional)
  }
  for (const val of Object.values(row)) {
    if (
      val !== null &&
      val !== undefined &&
      (typeof val === "string" || typeof val === "number" || typeof val === "boolean") &&
      String(val).trim() !== ""
    ) {
      return String(val)
    }
  }
  return fallback
}

export function kitChoiceItems(
  source: ReferenceKitWidget,
  conditionCtx?: KitConditionContext,
): ControlItem[] {
  const opts = kitRecord(source.options) ?? {}
  const optionSetting = kitString(opts["dropdown-option-setting"], "").trim().toLowerCase()
  const boundFieldKeys = extractChoiceFieldKeys(
    opts["dropdown-item-fields"] ?? opts["axis-keys"] ?? opts["axis-category"],
  )
  const useDataDriven =
    optionSetting === "data" ||
    (boundFieldKeys.length > 0 && optionSetting !== "custom" && optionSetting !== "static")

  if (useDataDriven) {
    const rows = filteredKitRows(source, conditionCtx)
    if (rows.length > 0) {
      const seen = new Set<string>()
      const dataItems: ControlItem[] = []
      for (let idx = 0; idx < rows.length; idx++) {
        const label = readRowChoiceLabel(rows[idx]!, boundFieldKeys, `项${idx + 1}`)
        if (label && !seen.has(label)) {
          seen.add(label)
          dataItems.push({ label })
        }
      }
      if (dataItems.length > 0) {
        return dataItems
      }
    }
  }

  const dropdownOpts = opts["dropdown-value-text-option"]
  if (Array.isArray(dropdownOpts) && dropdownOpts.length > 0) {
    return dropdownOpts.map((val, idx) => ({
      label: kitString(val, `选项${idx + 1}`),
    }))
  }

  const buttonNameOpts = opts["button-name-option"] ?? opts["last-button-list"] ?? opts.items
  if (Array.isArray(buttonNameOpts) && buttonNameOpts.length > 0) {
    return buttonNameOpts.map((item, idx) => {
      if (typeof item === "string") return { label: item }
      const rec = kitRecord(item)
      return {
        label: kitString(rec?.label ?? rec?.name ?? rec?.text, `按钮${idx + 1}`),
      }
    })
  }

  const cluster = kitRecord(opts["item-style-cluster"])
  if (cluster && Array.isArray(cluster.indexes) && cluster.indexes.length > 0) {
    return cluster.indexes.map((idxKey, idx) => {
      const k = kitString(idxKey, String(idx))
      const item = kitRecord(cluster[k])
      return { label: kitString(item?.text ?? item?.label ?? item?.name, `选项${idx + 1}`) }
    })
  }

  const rows = filteredKitRows(source, conditionCtx)
  if (rows.length > 0) {
    return rows.map((row, idx) => ({
      label: readRowChoiceLabel(row, boundFieldKeys, `项${idx + 1}`),
    }))
  }

  return [{ label: "选项一" }, { label: "选项二" }]
}

/**
 * Hydrates a Kit layer whose data source mode is `public` (`__dt_public_source_id` /
 * `__dt_public_table_id`) with the latest resolved rows (preferring live polled tables from
 * `resolvedTablesBySourceId`, falling back to `dataSources`). Never mutates input layer.
 */
export function hydrateKitLayerPublicData(
  layer: EditableLayer,
  dataSources: readonly { id: string; name?: string; sampleJson?: string; tables?: readonly { id: string; name?: string; columns?: readonly unknown[]; rows?: readonly Record<string, unknown>[] }[] }[],
  resolvedTablesBySourceId?: ReadonlyMap<string, ReadonlyArray<{ id: string; name?: string; columns?: readonly string[]; rows: readonly Record<string, unknown>[] }>>,
  conditionCtx?: KitConditionContext,
): EditableLayer {
  if (!layer.kit?.source) return layer
  const source = layer.kit.source
  const opts = kitRecord(source.options) ?? {}
  const pdRec = kitRecord(source.privateData) ?? {}
  const kitRec = kitRecord(layer.kit)
  const directOpts = kitRecord(kitRec?.options) ?? {}
  const sourceMode = kitString(opts.__dt_source_mode ?? directOpts.__dt_source_mode ?? pdRec.__dt_source_mode, "")
  const publicSourceId =
    kitString(
      opts.__dt_public_source_id ??
        directOpts.__dt_public_source_id ??
        pdRec.__dt_public_source_id ??
        kitRec?.publicSourceId,
      "",
    ).trim()
  if (sourceMode === "local") return layer
  if (!publicSourceId && sourceMode !== "public") return layer

  const ds =
    (publicSourceId
      ? dataSources.find((d) => d.id === publicSourceId || d.name === publicSourceId)
      : undefined) ?? (sourceMode === "public" ? dataSources[0] : undefined)
  const effSourceId = ds?.id ?? publicSourceId
  if (!effSourceId) return layer

  const publicTableId = kitString(
    opts.__dt_public_table_id ?? directOpts.__dt_public_table_id ?? pdRec.__dt_public_table_id,
    "",
  ).trim()
  const resolvedTables = resolvedTablesBySourceId?.get(effSourceId)
  let rows: readonly Record<string, unknown>[] | undefined
  let cols: string[] = []

  if (resolvedTables && resolvedTables.length > 0) {
    const tbl = publicTableId
      ? resolvedTables.find((t) => t.id === publicTableId || t.name === publicTableId)
      : resolvedTables[0]
    if (tbl) {
      rows = tbl.rows
      cols = Array.isArray(tbl.columns) ? tbl.columns.map(String) : []
    } else if (publicTableId && resolvedTables.length > 1) {
      // DEF-BOARD-15: never fall back to tables[0] when explicit multi-table binding misses.
      rows = []
    }
  }
  if (!rows && ds?.tables && ds.tables.length > 0) {
    const tbl = publicTableId
      ? ds.tables.find((t) => t.id === publicTableId || t.name === publicTableId)
      : ds.tables[0]
    if (tbl && Array.isArray(tbl.rows)) {
      rows = tbl.rows
      cols = Array.isArray(tbl.columns)
        ? tbl.columns.map((c) => (typeof c === "string" ? c : String((c as { name?: string })?.name ?? ""))).filter(Boolean)
        : []
    } else if (publicTableId && ds.tables.length > 1) {
      rows = []
    }
  }
  if (!rows && ds?.sampleJson) {
    try {
      const parsed: unknown = JSON.parse(ds.sampleJson)
      if (Array.isArray(parsed)) {
        rows = parsed.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object" && !Array.isArray(r)))
      }
    } catch {
      // ignore malformed sampleJson
    }
  }
  if (!rows) return layer

  if (cols.length === 0 && rows[0]) {
    cols = Object.keys(rows[0])
  }
  const fields = cols.map((col) => {
    const sample = rows?.find((r) => r[col] !== null && r[col] !== undefined)?.[col]
    return {
      uid: col,
      alias: col,
      type: typeof sample === "number" ? "number" : "string",
    }
  })

  const nextSource: ReferenceKitWidget = {
    ...source,
    privateData: {
      ...kitRecord(source.privateData),
      fields,
      rows: rows as Record<string, unknown>[],
    },
  }
  const derived = deriveLayerFromKitSource(layer, nextSource, conditionCtx)
  return {
    ...derived,
    kit: derived.kit
      ? { ...derived.kit, source: nextSource }
      : { ...layer.kit, source: nextSource },
  }
}

/** Extract tree/grouped choice items if nested children exist in privateData. */
export function kitChoiceTree(source: ReferenceKitWidget, conditionCtx?: KitConditionContext): Record<string, unknown>[] {
  return filteredKitRows(source, conditionCtx)
}

/** Filter kit rows by exact/substring column match. */
export function filterKitRows(
  rows: readonly Record<string, unknown>[],
  fieldKey?: string,
  expected?: unknown,
): Record<string, unknown>[] {
  if (!fieldKey || expected === undefined || expected === "") return [...rows]
  return rows.filter((row) => String(row[fieldKey] ?? "") === String(expected))
}

function extractNinePatch(opts: Record<string, unknown>): KitNinePatchInsets | undefined {
  if (!kitBoolean(opts["use-nine-patch"] ?? opts["use-nine-patch-default"], false)) {
    return undefined
  }
  const raw = kitRecord(opts["nine-patch"] ?? opts["nine-patch-default"])
  if (!raw) return undefined
  return {
    top: kitNumber(raw.top, 0),
    right: kitNumber(raw.right, 0),
    bottom: kitNumber(raw.bottom, 0),
    left: kitNumber(raw.left, 0),
  }
}

function extractBorderStyle(opts: Record<string, unknown>): {
  borderWidth: number
  borderColor: string | undefined
  borderRadius: number
  borderStyle: string
} {
  const explicitDisabled = opts.border === false || opts["search-border"] === false
  const rawStyle = kitString(
    opts["border-style"] ?? opts["border-default-style"] ?? opts["options-border-style"],
    "",
  ).toLowerCase()
  const rawWidth = kitNumber(
    opts["border-width"] ??
      opts["border-size"] ??
      opts["border-default-width"] ??
      opts.strokeWidth,
    opts.border === true ? 1 : 0,
  )
  const rawColor =
    opts["border-color"] ?? opts["border-default-color"] ?? opts.strokeColor
  const borderAlpha = rawColor !== undefined ? kitColorAlpha(rawColor, 1) : 1
  const borderColor =
    !explicitDisabled && borderAlpha > 0.005 ? normalizeHex6OrUndefined(rawColor) : undefined

  const borderWidth =
    explicitDisabled || rawStyle === "none" || !borderColor ? 0 : clamp(rawWidth, 0, 24)
  const borderRadius = clamp(
    kitNumber(
      opts["border-radius"] ?? opts["border-default-radius"] ?? opts["options-border-radius"],
      0,
    ),
    0,
    200,
  )
  return {
    borderWidth,
    borderColor: borderWidth > 0 ? borderColor : undefined,
    borderRadius,
    borderStyle: rawStyle || (borderWidth > 0 ? "solid" : "none"),
  }
}

function extractBackgroundStyle(
  opts: Record<string, unknown>,
  preferTransparent = true,
): {
  panelBackground: string | undefined
  transparentBg: boolean
  bgImage: string | undefined
  bgFit: string
  bgBlur: number
  colorRgb: [number, number, number]
} {
  const bgEnabled = opts.background !== false
  const rawBgColor = opts["background-color"] ?? opts["bg-color"] ?? opts.graphicalColor
  const bgAlpha = rawBgColor !== undefined ? kitColorAlpha(rawBgColor, 1) : 0
  const candidateHex = bgEnabled && bgAlpha > 0.005 ? normalizeHex6OrUndefined(rawBgColor) : undefined

  const bgImageRaw =
    opts["background-image"] ??
    opts["background-default-image"]
  const bgImage = kitFileUrl(bgImageRaw) || undefined
  const bgFit = kitString(
    opts["background-fill-type"] ?? opts["fill-style"],
    "stretch",
  )
  const bgBlur = clamp(kitNumber(opts["background-blur"], 0), 0, 64)

  const transparentBg = candidateHex === undefined ? true : preferTransparent && bgAlpha < 0.01
  const panelBackground = transparentBg ? undefined : candidateHex
  const colorRgb = kitColorUnitRgb(
    rawBgColor ?? opts.graphicalColor ?? "#1e293b",
    [0.12, 0.16, 0.24],
  )

  return {
    panelBackground,
    transparentBg,
    bgImage,
    bgFit,
    bgBlur,
    colorRgb,
  }
}

function normalizeControlState(
  kind: ControlKind,
  patch: Partial<ControlState>,
  transparentBg: boolean,
  panelBackground?: string,
): ControlState {
  const base = newControl(kind)
  return {
    ...base,
    ...patch,
    kind,
    background: patch.background ?? (transparentBg ? "#00000000" : (panelBackground ?? base.background)),
  }
}

function extractSourceEffectiveOptions(
  source: ReferenceKitWidget,
  activeStateId?: string,
): Record<string, unknown> {
  const baseOpts = kitRecord(source.options) ?? {}
  const stateKey = activeStateId ?? kitString(source.state)
  const statesOpts = kitRecord(source.statesOptions)
  const activeOverlay = stateKey && statesOpts ? kitRecord(statesOpts[stateKey]) : undefined
  return activeOverlay ? { ...baseOpts, ...activeOverlay } : { ...baseOpts }
}

function buildEffectiveSource(
  source: ReferenceKitWidget,
  activeStateId?: string,
): ReferenceKitWidget {
  const stateKey = activeStateId ?? kitString(source.state)
  return {
    ...source,
    state: activeStateId !== undefined ? activeStateId : source.state,
    options: extractSourceEffectiveOptions(source, stateKey),
  }
}

function sanitizeLayerForSceneApi(layer: EditableLayer): EditableLayer {
  const [cx, cy, cz] = layer.center
  const [sw, sy, sd] = layer.size
  const [cr, cg, cb] = layer.color

  const borderColor = normalizeHex6OrUndefined(layer.borderColor)
  const panelBackground = normalizeHex6OrUndefined(layer.panelBackground)
  const borderWidth = borderColor ? clamp(layer.borderWidth ?? 0, 0, 24) : 0

  const kit: KitLayerMeta | undefined = layer.kit
    ? {
        ...layer.kit,
        transparentBg: panelBackground ? Boolean(layer.kit.transparentBg) : true,
      }
    : undefined

  return {
    ...layer,
    center: [clamp(cx, -10000, 10000), clamp(cy, -10000, 10000), clamp(cz, -10000, 10000)],
    size: [clamp(sw, 0.05, 10000), clamp(sy, 0.05, 10000), clamp(sd, 0.05, 10000)],
    color: [clamp(cr, 0, 1), clamp(cg, 0, 1), clamp(cb, 0, 1)],
    rotation: normalizeRotationDeg(layer.rotation ?? 0),
    opacity: clamp(layer.opacity ?? 1, 0, 1),
    borderRadius: clamp(layer.borderRadius ?? 0, 0, 200),
    borderWidth,
    borderColor: borderWidth > 0 ? borderColor : undefined,
    panelBackground,
    kit,
  }
}

function deriveTableColumnsAndRows(
  source: ReferenceKitWidget,
  conditionCtx?: KitConditionContext,
): {
  columns: string[]
  rows: string[][]
} {
  const pd = kitRecord(source.privateData)
  const rawFields = Array.isArray(pd?.fields) ? pd.fields : []
  const fields = rawFields
    .map((f) => kitRecord(f))
    .filter((f): f is Record<string, unknown> => Boolean(f && f.uid))
  const rawRows = filteredKitRows(source, conditionCtx)

  if (fields.length > 0) {
    const columns = fields.map((f) => kitString(f.alias || f.uid))
    const rows = rawRows.map((row) => fields.map((f) => kitString(row[kitString(f.uid)], "")))
    return { columns, rows }
  }

  const sample = rawRows[0]
  if (!sample) {
    return {
      columns: ["名称", "数值", "状态"],
      rows: [
        ["节点 A", "92", "正常"],
        ["节点 B", "78", "运行"],
      ],
    }
  }
  const keys = Object.keys(sample)
  return {
    columns: keys,
    rows: rawRows.map((row) => keys.map((k) => kitString(row[k], ""))),
  }
}

function mapMediaObjectFit(rawFit: string): MediaState["objectFit"] {
  const low = rawFit.toLowerCase()
  if (low === "center" || low === "contain" || low === "cover") return "center"
  return "stretch"
}

function mapMediaAnimType(rawAnim: string): MediaState["animType"] | undefined {
  const low = rawAnim.toLowerCase()
  if (low === "clockwise" || low === "cw") return "cw"
  if (low === "anti-clockwise" || low === "ccw") return "ccw"
  if (low.includes("blink") || low.includes("flash")) return "blink"
  if (low.includes("slide")) return "slide"
  if (low.includes("flip")) return "flip"
  return undefined
}

function deriveWidgetPresentation(
  baseLayer: EditableLayer,
  effectiveSource: ReferenceKitWidget,
  opts: Record<string, unknown>,
  conditionCtx?: KitConditionContext,
): {
  category: ComponentCategoryId
  presetId: string
  chart?: EditableLayer["chart"]
  control?: ControlState
  media?: MediaState
  widgetConfigPatch: Partial<WidgetConfig>
  extraKit?: Partial<KitLayerMeta>
  colorOverride?: [number, number, number]
  borderOverride?: { borderWidth?: number; borderColor?: string; borderRadius?: number }
  hiddenOverride?: boolean
} {
  const widgetType = kitWidgetKind(effectiveSource)
  const bg = extractBackgroundStyle(opts, true)

  // 1. ECharts -> ChartState (except wordle & map-*)
  if (widgetType.startsWith("widget.echarts.")) {
    const spec = kitChartKindSpec(widgetType)
    if (spec) {
      const chart = kitWidgetToChartState(effectiveSource, conditionCtx)
      if (chart) {
        return {
          category: "chart",
          presetId: `chart-${chart.kind}`,
          chart,
          widgetConfigPatch: {
            title: kitString(effectiveSource.name, baseLayer.name ?? "图表"),
          },
        }
      }
    }

    if (widgetType === "widget.echarts.wordle") {
      const rawRows = filteredKitRows(effectiveSource, conditionCtx)
      const textWords =
        rawRows.length > 0
          ? rawRows.map((r) => ({
              label: kitString(r.f_name ?? r.name, "词条"),
              weight: Math.max(1, kitNumber(r.f_value ?? r.value, 10)),
            }))
          : [
              { label: "数字孪生", weight: 90 },
              { label: "智慧园区", weight: 72 },
              { label: "实时监测", weight: 58 },
            ]
      const font = kitTextFont(opts["text-font"], 18, "#38bdf8")
      return {
        category: "text",
        presetId: "text-word-cloud",
        widgetConfigPatch: {
          textWords,
          fontSize: clamp(kitNumber(opts["min-font-size"], 14) + 6, 12, 22),
          fontFamily: font.family,
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#38bdf8"),
      }
    }

    // map-china, map-china-v3, map-country, map-global
    const coverImg = kitFileUrl(opts["cover-path"] ?? opts["background-image"])
    return {
      category: "map",
      presetId: "map-gis",
      widgetConfigPatch: {
        title: kitString(opts["map-name"] ?? effectiveSource.name, "地理地图"),
      },
      extraKit: coverImg ? { bgImage: coverImg } : undefined,
    }
  }

  // 2. Group containers (panel / popup / tab / panel-tab / list-v2 / buttons)
  switch (widgetType) {
    case "widget.group.panel":
      return {
        category: "suite",
        presetId: "kit-panel",
        widgetConfigPatch: {
          mouseThrough: kitBoolean(opts["no-events"], false),
        },
      }

    case "widget.group.popup": {
      const initialOpen = baseLayer.kit?.popupOpen ?? !effectiveSource.hidden
      return {
        category: "suite",
        presetId: "kit-popup",
        widgetConfigPatch: {
          title: kitString(effectiveSource.name, "弹窗"),
        },
        extraKit: {
          popupOpen: initialOpen,
          closeOnOutside: kitBoolean(
            opts["close-on-click-outside"] ?? opts["click-mask-close"] ?? true,
            true,
          ),
        },
        hiddenOverride: !initialOpen,
      }
    }

    case "widget.group.panel-tab":
    case "widget.group.tab": {
      const labels = kitTabLabels(effectiveSource)
      const activeIdx = kitTabIndex(effectiveSource, baseLayer)
      return {
        category: "suite",
        presetId: "kit-group",
        widgetConfigPatch: {
          options: labels,
          activeOption: activeIdx,
        },
        extraKit: { activeTabIndex: activeIdx },
      }
    }

    case "widget.group.list-v2": {
      const { columns, rows } = deriveTableColumnsAndRows(effectiveSource, conditionCtx)
      return {
        category: "suite",
        presetId: "kit-group",
        widgetConfigPatch: {
          textColumns: columns,
          textRows: rows,
        },
      }
    }

    case "widget.group.buttons":
    case "widget.group.buttons-v2": {
      const items = kitChoiceItems(effectiveSource, conditionCtx)
      const layoutArr = Array.isArray(opts.layout) ? opts.layout : undefined
      const layout = kitRecord(opts.layout)
      const rows = kitNumber(layoutArr?.[0] ?? layout?.rows ?? layout?.row, 1)
      const cols = kitNumber(layoutArr?.[1] ?? layout?.cols ?? layout?.col, items.length)
      const dir = kitString(opts["button-direction"] ?? opts.direction).toLowerCase()
      const vertical = dir === "vertical" || dir === "column" || rows > cols
      const kind: ControlKind = vertical ? "menuVertical" : "menuHorizontal"
      const selectedRaw = kitString(opts["selected-key"], "")
      let resolvedDefaultIdx = baseLayer.control?.active ?? 0
      if (selectedRaw) {
        const rawList = Array.isArray(opts["last-button-list"]) ? opts["last-button-list"] : []
        const byList = rawList.findIndex((entry) => {
          const rec = kitRecord(entry)
          return rec && (kitString(rec.key) === selectedRaw || kitString(rec.label) === selectedRaw)
        })
        if (byList >= 0) {
          resolvedDefaultIdx = byList
        } else {
          const byLabel = items.findIndex((item) => item.label === selectedRaw)
          if (byLabel >= 0) resolvedDefaultIdx = byLabel
        }
      }
      const activeIdx = clamp(
        baseLayer.kit?.activeItemIndex ?? resolvedDefaultIdx,
        0,
        Math.max(0, items.length - 1),
      )
      return {
        category: "control",
        presetId: vertical ? "control-menu-vertical" : "control-menu-horizontal",
        control: normalizeControlState(
          kind,
          {
            items,
            active: activeIdx,
            label: kitString(effectiveSource.name, "菜单"),
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          options: items.map((item) => item.label),
          activeOption: activeIdx,
        },
        extraKit: { activeItemIndex: activeIdx },
      }
    }

    // 3. Text widgets
    case "widget.basic.text":
    case "widget.basic.paragraph": {
      const isMulti = widgetType === "widget.basic.paragraph"
      const font = kitTextFont(
        opts["text-font2"] ?? opts["text-font"] ?? opts.font,
        isMulti ? 13 : 16,
        "#e2e8f0",
      )
      const resolvedText = resolveKitTextContent(effectiveSource, opts, effectiveSource.name ?? "", conditionCtx)
      return {
        category: "text",
        presetId: isMulti ? "text-multiline" : "text-single",
        widgetConfigPatch: {
          content: resolvedText,
          fontFamily: font.family,
          fontSize: font.size,
          textAlign: (font.align ??
            kitString(
              opts["text-position"] ?? opts["text-align"],
              isMulti ? "left" : "center",
            )) as WidgetTextAlign,
          vAlign:
            font.vAlign ??
            kitString(opts["text-vertical"] ?? opts["vertical-align"], isMulti ? "top" : "middle"),
          italic: font.italic,
          fontSpacing: kitNumber(opts["font-spacing"], 0),
          fontIndent: kitNumber(opts["text-indent"], 0),
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#e2e8f0"),
      }
    }

    case "widget.basic.card":
    case "widget.basic.card-v2": {
      const font = kitTextFont(opts.font, 24, "#f8fafc")
      const rows = filteredKitRows(effectiveSource, conditionCtx)
      const firstVal =
        rows.length > 0
          ? kitString(Object.values(rows[0]).find((v) => typeof v === "number" || typeof v === "string"))
          : undefined
      const rawValue = kitString(firstVal ?? opts["axis-value"] ?? opts.placeholder, "1,280")
      const unit = kitString(opts["unit-text"] ?? opts.unit, "")
      return {
        category: "text",
        presetId: "text-metric",
        widgetConfigPatch: {
          title: "",
          value: rawValue,
          unit,
          fontFamily: font.family,
          fontSize: font.size,
          fontSpacing: kitNumber(opts["font-spacing"] ?? opts["card-font-spacing"], 0),
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#f8fafc"),
      }
    }

    case "widget.basic.trend": {
      const rows = filteredKitRows(effectiveSource, conditionCtx)
      const firstRow = rows[0] ?? {}
      const numeric = kitNumber(opts["axis-value"] ?? firstRow.f_value ?? firstRow.value, 12.5)
      const presetId =
        numeric > 0 ? "text-change-up" : numeric < 0 ? "text-change-down" : "text-change-flat"
      const riseFont = kitTextFont(opts["data-rise-font"], 18, "#34d399")
      const dropFont = kitTextFont(opts["data-derise-font"], 18, "#fb7185")
      const flatFont = kitTextFont(opts["data-constant-font"], 18, "#cbd5e1")
      const activeFont = numeric > 0 ? riseFont : numeric < 0 ? dropFont : flatFont
      return {
        category: "text",
        presetId,
        widgetConfigPatch: {
          value: `${numeric > 0 ? "+" : ""}${numeric}`,
          unit: kitString(opts.unit, "%"),
          trend: numeric > 0 ? "up" : numeric < 0 ? "down" : "flat",
          fontSize: activeFont.size,
          fontFamily: activeFont.family,
        },
        colorOverride: kitColorUnitRgb(activeFont.color ?? "#cbd5e1"),
      }
    }

    case "widget.basic.table-v2":
    case "widget.basic.table-v3": {
      const { columns, rows } = deriveTableColumnsAndRows(effectiveSource, conditionCtx)
      const headerFont = kitTextFont(opts["header-font"], 13, "#e2e8f0")
      return {
        category: "text",
        presetId: "text-table",
        widgetConfigPatch: {
          textColumns: columns,
          textRows: rows,
          fontSize: headerFont.size,
          fontFamily: headerFont.family,
        },
      }
    }

    // 4. Media & Main Video widgets
    case "widget.basic.image": {
      const defaultUrl = kitFileUrl(opts.image ?? opts["background-image"])
      const selectedUrl = kitFileUrl(opts["selected-image"] ?? opts["click-image"])
      const showSelected = Boolean(
        baseLayer.kit?.selected ?? opts["show-selected"] ?? opts["show-click"],
      )
      const animType = mapMediaAnimType(kitString(opts["animation-type"]))
      const media: MediaState = {
        ...defaultMediaState("image", defaultUrl ? [defaultUrl] : []),
        selectedSrc: selectedUrl || undefined,
        showSelected,
        objectFit: mapMediaObjectFit(kitString(opts["fill-style"], "stretch")),
        centerMode: kitString(opts["center-mode"]) === "cover" ? "cover" : "contain",
        originalSize: kitBoolean(opts["image-reset-size"], false),
        playAnimation: Boolean(animType),
        animType,
        passThrough: kitBoolean(opts["no-events"], false),
      }
      return {
        category: "media",
        presetId: "media-image",
        media,
        widgetConfigPatch: {
          mouseThrough: kitBoolean(opts["no-events"], false),
        },
        extraKit: {
          bgImage: (showSelected && selectedUrl ? selectedUrl : defaultUrl) || bg.bgImage,
          selected: showSelected,
        },
      }
    }

    case "widget.basic.video": {
      const videoUrl = kitFileUrl(opts.video ?? opts["video-path"])
      const media: MediaState = {
        ...defaultMediaState("video", videoUrl ? [videoUrl] : []),
        hideControls: kitBoolean(opts["no-controls"], true),
        autoplay: true,
        loop: true,
      }
      return {
        category: "media",
        presetId: "media-video",
        media,
        widgetConfigPatch: {},
      }
    }

    case "widget.basic.monitor": {
      const protocolRaw = kitString(opts["protocal-type"], "hls").toLowerCase()
      const protocol =
        protocolRaw === "rtsp" || protocolRaw === "rtmp" || protocolRaw === "flv"
          ? protocolRaw
          : "hls"
      const hlsSrc = kitString(opts["hls-address"]).trim() || MEDIA_SAMPLE_PATHS.monitor
      const rtspSrc = kitString(opts["rtsp-address"]).trim()
      const rtmpSrc = kitString(opts["rtmp-address"]).trim()
      const flvSrc = kitString(opts["flv-address"]).trim()
      const activeSrc =
        protocol === "rtsp"
          ? rtspSrc
          : protocol === "rtmp"
            ? rtmpSrc
            : protocol === "flv"
              ? flvSrc
              : hlsSrc
      return {
        category: "media",
        presetId: "media-monitor",
        media: {
          ...defaultMediaState("monitor", activeSrc ? [activeSrc] : [MEDIA_SAMPLE_PATHS.monitor]),
          protocol,
          hlsSrc,
          ...(rtspSrc ? { rtspSrc } : {}),
          ...(rtmpSrc ? { rtmpSrc } : {}),
          ...(flvSrc ? { flvSrc } : {}),
        },
        widgetConfigPatch: {
          title: kitString(effectiveSource.name, "监控"),
        },
      }
    }

    case "widget.basic.carousel": {
      const rawList = Array.isArray(opts["carousel-image"]) ? opts["carousel-image"] : []
      const srcs = rawList.map((item) => kitFileUrl(item)).filter(Boolean)
      const media: MediaState = {
        ...defaultMediaState("carousel", srcs),
        objectFit: mapMediaObjectFit(kitString(opts["fill-style"], "stretch")),
        autoplay: true,
      }
      return {
        category: "media",
        presetId: "media-carousel",
        media,
        widgetConfigPatch: {},
      }
    }

    case "widget.basic.main-video1":
    case "widget.basic.main-video2":
    case "widget.basic.main-video3": {
      const videoUrl = kitFileUrl(opts["background-video-path"] ?? opts["background-video"])
      const imageUrl = kitFileUrl(
        opts["main-element-path"] ?? opts["background-image"] ?? opts["icon-image"],
      )
      if (videoUrl) {
        return {
          category: "media",
          presetId: "media-video",
          media: {
            ...defaultMediaState("video", [videoUrl]),
            backgroundSrc: imageUrl || undefined,
            hideControls: true,
            autoplay: true,
            loop: true,
          },
          widgetConfigPatch: {},
          extraKit: imageUrl ? { bgImage: imageUrl } : undefined,
        }
      }
      if (imageUrl) {
        return {
          category: "media",
          presetId: "media-image",
          media: defaultMediaState("image", [imageUrl]),
          widgetConfigPatch: {},
          extraKit: { bgImage: imageUrl },
        }
      }
      return {
        category: "suite",
        presetId: "kit-panel",
        widgetConfigPatch: {
          title: kitString(effectiveSource.name, "主视觉"),
        },
      }
    }

    // 5. Graphical / City Builder
    case "widget.basic.graphical": {
      const isCircle = kitString(opts.graphicalType).toLowerCase().includes("circle")
      const fillHex = normalizeHex6OrUndefined(opts.graphicalColor)
      const strokeHex =
        kitColorAlpha(opts.strokeColor, 0) > 0.005
          ? normalizeHex6OrUndefined(opts.strokeColor)
          : undefined
      const strokeW = clamp(kitNumber(opts.strokeWidth, 0), 0, 24)
      return {
        category: "suite",
        presetId: "kit-panel",
        widgetConfigPatch: {},
        colorOverride: kitColorUnitRgb(opts.graphicalColor ?? "#38bdf8"),
        extraKit: {
          transparentBg: !fillHex,
        },
        borderOverride: {
          borderWidth: strokeHex ? strokeW : 0,
          borderColor: strokeW > 0 ? strokeHex : undefined,
          borderRadius: isCircle ? 200 : undefined,
        },
      }
    }

    case "widget.3d.city-builder": {
      const coverImg = kitFileUrl(
        opts["cover-path"] ?? opts["background-image"] ?? baseLayer.kit?.thumbnail,
      )
      return {
        category: "3d",
        presetId: "kit-3d",
        widgetConfigPatch: {
          title: kitString(effectiveSource.name, baseLayer.kit?.label ?? "城市三维"),
        },
        extraKit: coverImg ? { bgImage: coverImg } : undefined,
      }
    }

    // 6. Controls & Weather
    case "widget.basic.button":
    case "widget.basic.button-v2": {
      const selected = Boolean(baseLayer.kit?.selected ?? opts["show-selected"])
      const stateKey = baseLayer.kit?.activeStateId ?? kitString(effectiveSource.state, "")
      const stateOverlay = stateKey
        ? kitRecord(effectiveSource.statesOptions?.[stateKey])
        : undefined
      const font = kitTextFont(
        stateOverlay?.["text-default-font"] !== undefined
          ? opts["text-default-font"]
          : selected
            ? (opts["text-select-font"] ??
              opts["text-default-font"] ??
              opts["text-click-font"] ??
              opts["text-font"])
            : (opts["text-default-font"] ?? opts["text-font"]),
        13,
        "#e2e8f0",
      )
      const label = kitString(opts.text, effectiveSource.name ?? "按钮")
      const bgImg = kitFileUrl(
        stateOverlay?.["background-default-image"] !== undefined
          ? opts["background-default-image"]
          : selected
            ? (opts["background-select-image"] ??
              opts["selected-image"] ??
              opts["background-click-image"] ??
              opts["background-default-image"] ??
              opts["background-image"])
            : (opts["background-default-image"] ?? opts["background-image"]),
      )
      return {
        category: "control",
        presetId: "control-button",
        control: normalizeControlState(
          "button",
          {
            label,
            value: label,
            active: selected ? 1 : 0,
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          buttonText: label,
          fontFamily: font.family,
          fontSize: font.size,
        },
        extraKit: {
          bgImage: bgImg || bg.bgImage,
          selected,
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#e2e8f0"),
      }
    }

    case "widget.basic.dropdown-v2": {
      const items = kitChoiceItems(effectiveSource, conditionCtx)
      return {
        category: "control",
        presetId: "control-select",
        control: normalizeControlState(
          "dropdown",
          {
            items,
            active: baseLayer.control?.active ?? 0,
            value: items[0]?.label ?? "",
            placeholder: "请选择",
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          options: items.map((item) => item.label),
          activeOption: 0,
        },
      }
    }

    case "widget.basic.search":
      return {
        category: "control",
        presetId: "control-search",
        control: normalizeControlState(
          "search",
          {
            placeholder: kitString(opts.placeholder, "请输入搜索内容"),
            value: "",
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {},
      }

    case "widget.basic.progress-bar": {
      const min = kitNumber(opts["min-value"], 0)
      const max = Math.max(min + 1, kitNumber(opts["max-value"], 100))
      const val = clamp(kitNumber(opts["current-value"], 60), min, max)
      return {
        category: "control",
        presetId: "control-progress",
        control: normalizeControlState(
          "progress",
          {
            min,
            max,
            number: val,
            value: String(val),
            unit: "%",
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {},
      }
    }

    case "widget.basic.calendar":
      return {
        category: "control",
        presetId: "control-calendar",
        control: normalizeControlState(
          "calendar",
          { value: kitString(opts["current-date"], "") },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {},
      }

    case "widget.basic.calendar-selector":
      return {
        category: "control",
        presetId: "control-timeRange",
        control: normalizeControlState(
          "timeRange",
          {
            items: [
              { label: kitString(opts["custom-start-time"], "选择起始时间") },
              { label: kitString(opts["custom-end-time"], "选择结束时间") },
            ],
            value: kitString(opts["time-format"], "YYYY-MM-DD HH:mm:ss"),
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          timeFormat: kitString(opts["time-format"], "YYYY-MM-DD HH:mm:ss"),
        },
      }

    case "widget.basic.timeSelect":
      return {
        category: "control",
        presetId: "control-timePicker",
        control: normalizeControlState(
          "timePicker",
          {
            label: kitString(opts["time-custom-content"], "选择时间"),
            value: kitString(opts["time-custom-content"], "选择时间"),
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          timeFormat: kitString(opts["time-format"], "YYYY-MM-DD HH:mm:ss"),
        },
      }

    case "widget.basic.iframe":
      return {
        category: "control",
        presetId: "control-iframe",
        control: normalizeControlState(
          "iframe",
          {
            label: kitString(effectiveSource.name, "iframe"),
            url: kitString(opts["iframe-link"], ""),
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {},
      }

    case "widget.basic.timing": {
      const font = kitTextFont(opts.font, 24, "#ededed")
      return {
        category: "control",
        presetId: "control-timer",
        control: normalizeControlState(
          "timer",
          {
            label: kitString(effectiveSource.name, "基础计时器"),
            unit: kitString(opts["timing-unit"], "seconds"),
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          fontFamily: font.family,
          fontSize: font.size,
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#ededed"),
      }
    }

    case "widget.basic.ai-chat": {
      const avatarUrl = kitFileUrl(opts.image)
      return {
        category: "control",
        presetId: "control-aiChat",
        control: normalizeControlState(
          "aiChat",
          {
            label: kitString(opts["chat-title"], "鲸AI"),
            value: kitString(opts["chat-title"], "AI助手"),
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          title: kitString(opts["chat-title"], "鲸AI"),
        },
        extraKit: avatarUrl ? { bgImage: avatarUrl } : undefined,
      }
    }

    case "widget.map.gis2d": {
      const findBottomImg = (pieces: unknown): string => {
        if (!Array.isArray(pieces)) return ""
        for (const piece of pieces) {
          const rec = kitRecord(piece)
          if (!rec) continue
          if (kitString(rec.type) === "bottomImaLayer") {
            const pOpts = kitRecord(rec.options)
            const url = kitFileUrl(pOpts?.imageAddress)
            if (url) return url
          }
          const nested = findBottomImg(rec.pieces ?? rec.pieceData)
          if (nested) return nested
        }
        return ""
      }
      const mapBg = findBottomImg(effectiveSource.pieces ?? effectiveSource.pieceData)
      return {
        category: "control",
        presetId: "control-twin2d",
        control: normalizeControlState(
          "twin2d",
          { label: kitString(effectiveSource.name, "二维孪生") },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          title: kitString(effectiveSource.name, "二维孪生"),
        },
        extraKit: mapBg ? { bgImage: mapBg } : undefined,
      }
    }

    case "widget.basic.checkbox": {
      const font = kitTextFont(opts["text-font"], 16, "#ffffff")
      const isChecked = kitBoolean(opts.checked, false)
      return {
        category: "control",
        presetId: "control-checkbox",
        control: normalizeControlState(
          "checkbox",
          {
            label: kitString(opts.text, "启用"),
            checked: isChecked,
          },
          true,
          undefined,
        ),
        widgetConfigPatch: {
          title: kitString(opts.text, "启用"),
          checked: isChecked,
          fontFamily: font.family,
          fontSize: font.size,
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#ffffff"),
      }
    }

    case "widget.basic.input": {
      const font = kitTextFont(opts["value-font"] ?? opts["text-font"], 14, "#ffffff")
      return {
        category: "control",
        presetId: "control-input",
        control: normalizeControlState(
          "input",
          {
            label: kitString(opts.text, ""),
            value: kitString(opts["current-value"], ""),
            placeholder: kitString(opts.placeholder, "请输入"),
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          title: kitString(opts.text, ""),
          value: kitString(opts["current-value"], ""),
          fontFamily: font.family,
          fontSize: font.size,
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#ffffff"),
      }
    }

    case "widget.basic.switch": {
      const font = kitTextFont(opts["text-font"], 16, "#ffffff")
      const isOpened = kitBoolean(opts.opened, false)
      return {
        category: "control",
        presetId: "control-switch",
        control: normalizeControlState(
          "switch",
          {
            label: kitString(opts.text, ""),
            checked: isOpened,
          },
          true,
          undefined,
        ),
        widgetConfigPatch: {
          title: kitString(opts.text, ""),
          checked: isOpened,
          fontFamily: font.family,
          fontSize: font.size,
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#ffffff"),
      }
    }

    case "widget.basic.number-slider": {
      const min = kitNumber(opts.min, 0)
      const max = Math.max(min + 0.0001, kitNumber(opts.max, 1))
      const step = Math.max(0.001, kitNumber(opts.step, 0.1))
      const val = clamp(kitNumber(opts["current-value"], 0.8), min, max)
      const font = kitTextFont(opts["value-font"] ?? opts["text-font"], 14, "#c7c7c7")
      return {
        category: "control",
        presetId: "control-slider",
        control: normalizeControlState(
          "slider",
          {
            label: kitString(opts.text, ""),
            min,
            max,
            step,
            number: val,
            value: String(val),
          },
          true,
          undefined,
        ),
        widgetConfigPatch: {
          title: kitString(opts.text, ""),
          value: String(val),
          fontFamily: font.family,
          fontSize: font.size,
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#c7c7c7"),
      }
    }

    case "widget.basic.time-slider": {
      const spanHours = clamp(kitNumber(opts["selected-span-hours"], 16), 1, 24)
      const startHour = clamp(kitNumber(opts["selected-hour"], 0), 0, 23)
      const curMs = kitNumber(opts["current-time"], Date.now())
      const dt = new Date(curMs)
      const relSec = clamp(
        (dt.getHours() - startHour) * 3600 + dt.getMinutes() * 60 + dt.getSeconds(),
        0,
        spanHours * 3600,
      )
      return {
        category: "control",
        presetId: "control-timeProgress",
        control: normalizeControlState(
          "timeProgress",
          {
            label: kitString(opts["selected-date"], ""),
            min: 0,
            max: spanHours * 3600,
            step: 60,
            number: relSec,
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {},
      }
    }

    case "widget.basic.color": {
      const rawColor = kitString(opts["current-value"], "#498DFFFF")
      const hex6 = kitColorHex6(rawColor, "#498dff")
      const font = kitTextFont(opts["value-font"] ?? opts["text-font"], 15, "#dce5ef")
      return {
        category: "control",
        presetId: "control-colorPicker",
        control: normalizeControlState(
          "colorPicker",
          {
            label: kitString(opts.text, "颜色"),
            value: hex6,
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          value: rawColor,
          fontFamily: font.family,
          fontSize: font.size,
        },
        colorOverride: kitColorUnitRgb(hex6),
      }
    }

    case "widget.basic.upload": {
      const font = kitTextFont(opts["value-font"] ?? opts["text-font"], 14, "#e3e3e3")
      return {
        category: "control",
        presetId: "control-upload",
        control: normalizeControlState(
          "upload",
          {
            label: kitString(opts.text, "点击选择文件"),
            accept: kitString(opts.accept, ""),
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          title: kitString(opts.text, "点击选择文件"),
          fontFamily: font.family,
          fontSize: font.size,
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#e3e3e3"),
      }
    }

    case "widget.basic.tree": {
      const treeItems = extractKitTreeItems(effectiveSource, opts)
      const activeIdx = clamp(
        baseLayer.kit?.activeItemIndex ?? baseLayer.control?.active ?? 0,
        0,
        Math.max(0, treeItems.length - 1),
      )
      return {
        category: "control",
        presetId: "control-tree",
        control: normalizeControlState(
          "tree",
          {
            label: kitString(effectiveSource.name, "树形控件"),
            items: treeItems,
            active: activeIdx,
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          options: treeItems.map((item) => item.label),
          activeOption: activeIdx,
        },
      }
    }

    case "widget.basic.timer":
    case "widget.basic.timer-v2": {
      const font = kitTextFont(opts.font, 16, "#e2e8f0")
      const format = kitString(opts["time-format"], "YYYY-MM-DD HH:mm:ss")
      return {
        category: "control",
        presetId: "control-clock",
        control: normalizeControlState(
          "clock",
          { value: format },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          timeFormat: format,
          fontFamily: font.family,
          fontSize: font.size,
        },
        colorOverride: kitColorUnitRgb(font.color ?? "#e2e8f0"),
      }
    }

    case "widget.basic.time-scale": {
      const rawTime = opts["current-time"]
      let formattedTime = "07:12"
      if (typeof rawTime === "number" && Number.isFinite(rawTime)) {
        const clamped = clamp(rawTime, 0, 24)
        const hh = Math.floor(clamped) % 24
        const mm = Math.round((clamped - Math.floor(clamped)) * 60) % 60
        formattedTime = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`
      } else if (typeof rawTime === "string" && rawTime.trim()) {
        const numeric = Number(rawTime.trim())
        if (Number.isFinite(numeric)) {
          const clamped = clamp(numeric, 0, 24)
          const hh = Math.floor(clamped) % 24
          const mm = Math.round((clamped - Math.floor(clamped)) * 60) % 60
          formattedTime = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`
        } else {
          formattedTime = rawTime.trim()
        }
      }
      return {
        category: "control",
        presetId: "control-timeline",
        control: normalizeControlState(
          "timeline",
          { value: formattedTime },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {},
      }
    }

    case "widget.basic.weather-v2": {
      const boundWeatherRow = filteredKitRows(effectiveSource)[0]
      const sample = defaultKitWeatherSample(opts, undefined, boundWeatherRow)
      const city = sample.city
      const condKey = kitWeatherConditionKey(sample.condition)
      const iconKey = kitWeatherIconKey(sample.condition)
      const textFont = kitTextFont(opts["weather-text-font"], 14, "#e2e8f0")
      return {
        category: "control",
        presetId: "control-weather",
        control: normalizeControlState(
          "weather",
          {
            label: city,
            value: `${sample.glyph} ${sample.condition} ${sample.temperature}`,
            unit: `${condKey}:${iconKey}`,
          },
          bg.transparentBg,
          bg.panelBackground,
        ),
        widgetConfigPatch: {
          title: city,
          value: sample.temperature,
          subtitle: `${sample.condition} ${sample.wind}`,
          fontSize: textFont.size,
          fontFamily: textFont.family,
        },
      }
    }

    case "widget.25d.equipment":
    case "widget.25d.process-chain": {
      const animate = kitBoolean(opts.animate, true)
      const activeIdx =
        widgetType === "widget.25d.process-chain"
          ? clamp(
              Math.floor(baseLayer.kit?.activeItemIndex ?? kitNumber(opts["selected-node"], 0)),
              0,
              31,
            )
          : undefined
      return {
        category: "suite",
        presetId: "kit-panel",
        widgetConfigPatch: {
          title: kitString(effectiveSource.name, "2.5D工艺组件"),
          animate,
          mouseThrough: kitBoolean(opts["no-events"], false),
        },
        colorOverride: kitColorUnitRgb(opts["accent-color"] ?? "#22d3ee", [0.13, 0.83, 0.93]),
        extraKit: {
          ...(activeIdx !== undefined ? { activeItemIndex: activeIdx } : {}),
          selected: Boolean(baseLayer.kit?.selected ?? opts["show-selected"]),
        },
      }
    }

    default:
      return {
        category: "suite",
        presetId: "kit-panel",
        widgetConfigPatch: {
          title: kitString(effectiveSource.name, widgetType),
        },
      }
  }
}

/**
 * Single source of truth: derive full renderable `EditableLayer` fields from a `ReferenceKitWidget`.
 * Guarantees compliance with all `api/src/scene.rs` numeric bounds and 6-digit hex color rules.
 */
export function deriveLayerFromKitSource(
  baseLayer: EditableLayer,
  source: ReferenceKitWidget,
  conditionCtx?: KitConditionContext,
): EditableLayer {
  const widgetType = kitWidgetKind(source)
  const activeStateId = baseLayer.kit?.activeStateId ?? kitString(source.state, "")
  const effectiveSource = buildEffectiveSource(source, activeStateId)
  const opts = kitRecord(effectiveSource.options) ?? {}

  const bg = extractBackgroundStyle(opts, true)
  const border = extractBorderStyle(opts)
  const ninePatch = extractNinePatch(opts)
  const presentation = deriveWidgetPresentation(baseLayer, effectiveSource, opts, conditionCtx)

  const opacityPct = kitNumber(opts.opacity ?? effectiveSource.opacity, 100)
  const opacity = opacityPct > 1 ? clamp(opacityPct / 100, 0, 1) : clamp(opacityPct, 0, 1)

  const rotateRaw = effectiveSource.rotate ?? effectiveSource.rotation ?? opts.rotate
  const rotation = Array.isArray(rotateRaw)
    ? kitNumber(rotateRaw[2], 0)
    : kitNumber(rotateRaw, baseLayer.rotation ?? 0)

  const graphicalBg =
    widgetType === "widget.basic.graphical"
      ? normalizeHex6OrUndefined(opts.graphicalColor)
      : bg.panelBackground

  const resolvedBgImage = presentation.extraKit?.bgImage ?? bg.bgImage
  const nextKit: KitLayerMeta = {
    templateId: baseLayer.kit?.templateId ?? "",
    familyId: baseLayer.kit?.familyId,
    familyLabel: baseLayer.kit?.familyLabel,
    label: baseLayer.kit?.label ?? effectiveSource.name,
    thumbnail: baseLayer.kit?.thumbnail,
    sourceUid: baseLayer.kit?.sourceUid ?? effectiveSource.uid,
    parentUid: baseLayer.kit?.parentUid,
    zIndex: baseLayer.kit?.zIndex,
    widgetType,
    source: cloneJson(source),
    transparentBg: graphicalBg ? Boolean(presentation.extraKit?.transparentBg ?? false) : true,
    borderStyle: border.borderStyle,
    bgImage: resolvedBgImage,
    bgFit: bg.bgFit,
    bgBlur: bg.bgBlur,
    panelBackgroundImage: resolvedBgImage,
    panelBackgroundFillMode: bg.bgFit,
    panelBackgroundBlur: bg.bgBlur,
    ninePatch,
    activeStateId,
    activeTabIndex: presentation.extraKit?.activeTabIndex ?? baseLayer.kit?.activeTabIndex,
    activeItemIndex: presentation.extraKit?.activeItemIndex ?? baseLayer.kit?.activeItemIndex,
    activePageIndex: baseLayer.kit?.activePageIndex,
    selected: presentation.extraKit?.selected ?? baseLayer.kit?.selected,
    popupOpen: presentation.extraKit?.popupOpen ?? baseLayer.kit?.popupOpen,
    closeOnOutside: presentation.extraKit?.closeOnOutside ?? baseLayer.kit?.closeOnOutside,
    collapsedNodeKeys: baseLayer.kit?.collapsedNodeKeys,
    interactionsByState: baseLayer.kit?.interactionsByState,
  }

  const effectiveStateKey = activeStateId || ""
  const stateInteractions = baseLayer.kit?.interactionsByState
    ? (baseLayer.kit.interactionsByState[effectiveStateKey] ??
      baseLayer.kit.interactionsByState[""] ??
      [])
    : baseLayer.interactions

  const nextLayer: EditableLayer = {
    ...baseLayer,
    name: kitString(effectiveSource.name, baseLayer.name ?? "套件组件"),
    hidden:
      presentation.hiddenOverride !== undefined
        ? presentation.hiddenOverride
        : Boolean(effectiveSource.hidden ?? baseLayer.hidden),
    locked: Boolean(effectiveSource.locked ?? baseLayer.locked),
    category: presentation.category,
    presetId: isBoardGroupPanel(baseLayer) ? baseLayer.presetId : presentation.presetId,
    color: presentation.colorOverride ?? bg.colorRgb,
    rotation,
    opacity,
    borderRadius: presentation.borderOverride?.borderRadius ?? border.borderRadius,
    borderWidth: presentation.borderOverride?.borderWidth ?? border.borderWidth,
    borderColor: presentation.borderOverride?.borderColor ?? border.borderColor,
    panelBackground: graphicalBg,
    fontSize: presentation.widgetConfigPatch.fontSize ?? baseLayer.fontSize,
    widgetConfig: {
      ...baseLayer.widgetConfig,
      ...presentation.widgetConfigPatch,
    },
    interactions:
      stateInteractions && stateInteractions.length > 0 ? stateInteractions : undefined,
    chart: presentation.chart,
    control: presentation.control,
    media: presentation.media,
    kit: nextKit,
  }

  return sanitizeLayerForSceneApi(nextLayer)
}

/** Switch an existing kit layer to a target state UID (re-deriving options from `statesOptions`). */
export function resolveKitStateLayer(
  layer: EditableLayer,
  stateId?: string,
  conditionCtx?: KitConditionContext,
): EditableLayer {
  const source = layer.kit?.source
  if (!source) return layer
  const nextBase: EditableLayer = {
    ...layer,
    kit: {
      ...layer.kit!,
      activeStateId: stateId ?? "",
    },
  }
  return deriveLayerFromKitSource(nextBase, source, conditionCtx)
}

/** Apply an option patch to a kit layer (optionally targeting a specific `statesOptions[stateId]`). */
export function applyKitOptionPatch(
  layer: EditableLayer,
  patch: Record<string, unknown>,
  stateId?: string,
): EditableLayer {
  const baseSource = layer.kit?.source
  if (!baseSource) return layer
  const nextSource = cloneJson(baseSource)
  const effectiveState = stateId ?? layer.kit?.activeStateId
  if (effectiveState && nextSource.statesOptions?.[effectiveState]) {
    nextSource.statesOptions[effectiveState] = {
      ...nextSource.statesOptions[effectiveState],
      ...patch,
    }
  } else {
    nextSource.options = {
      ...nextSource.options,
      ...patch,
    }
  }
  return deriveLayerFromKitSource(layer, nextSource)
}

/** Apply an option patch to a nested 3D piece inside `kit.source` at `piecePath`. */
export function applyKitPieceOptionPatch(
  layer: EditableLayer,
  piecePath: readonly number[],
  patch: Record<string, unknown>,
): EditableLayer {
  const baseSource = layer.kit?.source
  if (!baseSource) return layer
  const nextSource = cloneJson(baseSource)
  const target = kitPieceAt(nextSource, piecePath)
  if (target) {
    target.options = {
      ...target.options,
      ...patch,
    }
  }
  return deriveLayerFromKitSource(layer, nextSource)
}

/** Apply a `privateData` patch to a kit layer and re-derive chart/table/text output. */
export function applyKitPrivateDataPatch(
  layer: EditableLayer,
  privateDataPatch: Record<string, unknown>,
): EditableLayer {
  const baseSource = layer.kit?.source
  if (!baseSource) return layer
  const nextSource = cloneJson(baseSource)
  nextSource.privateData = {
    ...nextSource.privateData,
    ...privateDataPatch,
  }
  return deriveLayerFromKitSource(layer, nextSource)
}

const ASSET_EXTENSION_RE =
  /\.(webp|png|jpe?g|svg|gif|bmp|mp4|webm|mov|m4v|m3u8|glb|gltf|obj3|hdr|exr|ktx2|dds|obj|stl|ply|splat|3dl|cube|bin|geojson|json|b3dm|pnts|i3dm|cmpt)(\?.*)?$/i

function collectStringsAndFiles(value: unknown, out: Set<string>): void {
  if (!value) return
  if (typeof value === "string") {
    const trimmed = value.trim()
    if (
      trimmed.startsWith("/kits/") ||
      trimmed.startsWith("./kits/") ||
      trimmed.startsWith("kits/") ||
      ASSET_EXTENSION_RE.test(trimmed) ||
      extractProjectAssetMime(trimmed) !== null
    ) {
      const normalized = kitFileUrl(trimmed)
      const cleanPath = normalized.split(/[?#]/)[0] ?? ""
      if (normalized && cleanPath && !cleanPath.endsWith("/")) out.add(normalized)
    }
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringsAndFiles(item, out)
    return
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>
    if (rec.__opt_type === "file" || rec.relativePath !== undefined || rec.url !== undefined) {
      const url = kitFileUrl(rec)
      const cleanPath = url.split(/[?#]/)[0] ?? ""
      if (url && cleanPath && !cleanPath.endsWith("/")) out.add(url)
    }
    for (const v of Object.values(rec)) {
      collectStringsAndFiles(v, out)
    }
  }
}

function pushKitTextureUrl(raw: unknown, out: Set<string>): void {
  if (!raw) return
  const url = kitFileUrl(raw)
  if (!url) return
  const cleanPath = url.split(/[?#]/)[0] ?? ""
  if (!cleanPath || (!url.startsWith("data:") && cleanPath.endsWith("/"))) return
  out.add(url)
}

/** Collect all unique normalized texture/media asset URLs referenced by kit layers or widgets. */
export function collectKitTextureUrls(
  input:
    | EditableLayer
    | ReferenceKitWidget
    | readonly (EditableLayer | ReferenceKitWidget)[],
): string[] {
  const items = Array.isArray(input) ? input : [input]
  const out = new Set<string>()
  for (const item of items) {
    if (!item || typeof item !== "object") continue
    if ("center" in item && "size" in item) {
      const layer = item as EditableLayer
      pushKitTextureUrl(layer.kit?.bgImage, out)
      pushKitTextureUrl(layer.kit?.panelBackgroundImage, out)
      pushKitTextureUrl(layer.kit?.thumbnail, out)
      pushKitTextureUrl(layer.media?.selectedSrc, out)
      pushKitTextureUrl(layer.media?.backgroundSrc, out)
      for (const src of layer.media?.srcs ?? []) {
        pushKitTextureUrl(src, out)
      }
      const chartOpts = kitRecord(kitRecord(layer.chart?.data)?.chart)
      pushKitTextureUrl(chartOpts?.barTextureImageUrl, out)
      pushKitTextureUrl(chartOpts?.progressEndPointImage, out)
      if (layer.kit?.source) collectStringsAndFiles(layer.kit.source, out)
    } else {
      collectStringsAndFiles(item, out)
    }
  }
  return [...out].filter(Boolean)
}

function nextStateIdForToggle(source: ReferenceKitWidget, currentStateId?: string): string | undefined {
  const states = Array.isArray(source.states) ? source.states : []
  if (states.length < 2) return undefined
  const current = currentStateId ?? kitString(source.state, "")
  const idx = states.findIndex((s) => kitString(s.uid, "") === current)
  const next = states[(idx + 1) % states.length]
  return kitString(next?.uid, "")
}

function buildKitParentLookup(layers: readonly EditableLayer[]): {
  byGroupAndUid: Map<string, number>
  byUid: Map<string, number>
} {
  const byGroupAndUid = new Map<string, number>()
  const byUid = new Map<string, number>()
  for (let i = 0; i < layers.length; i++) {
    const uid = layers[i].kit?.sourceUid
    if (!uid) continue
    const groupKey = `${layers[i].groupId ?? ""}::${uid}`
    if (!byGroupAndUid.has(groupKey)) byGroupAndUid.set(groupKey, i)
    if (!byUid.has(uid)) byUid.set(uid, i)
  }
  return { byGroupAndUid, byUid }
}

function findKitParentIndex(
  layers: readonly EditableLayer[],
  layerIndex: number,
  lookup: { byGroupAndUid: Map<string, number>; byUid: Map<string, number> },
): number {
  const parentUid = layers[layerIndex]?.kit?.parentUid
  if (!parentUid) return -1
  const groupKey = `${layers[layerIndex].groupId ?? ""}::${parentUid}`
  const idx = lookup.byGroupAndUid.get(groupKey) ?? lookup.byUid.get(parentUid) ?? -1
  return idx === layerIndex ? -1 : idx
}

/** Find the direct parent layer ID within the same `groupId` matching `layer.kit?.parentUid`. */
export function resolveKitParentLayerId(
  layers: readonly EditableLayer[],
  layer: EditableLayer,
): string | undefined {
  const parentUid = layer.kit?.parentUid
  if (!parentUid) return undefined
  const groupKey = layer.groupId ?? ""
  const parent = layers.find(
    (candidate) =>
      candidate.id !== layer.id &&
      (candidate.groupId ?? "") === groupKey &&
      candidate.kit?.sourceUid === parentUid,
  )
  return parent?.id
}

/** Collect all descendant layer IDs under `rootLayerId` in a cycle-safe BFS scoped by `groupId`. */
export function collectKitDescendantIds(
  layers: readonly EditableLayer[],
  rootLayerId: string,
): string[] {
  const root = layers.find((l) => l.id === rootLayerId)
  const rootUid = root?.kit?.sourceUid
  if (!root || !rootUid) return []
  const groupKey = root.groupId ?? ""
  const childrenByParentUid = new Map<string, EditableLayer[]>()
  for (const candidate of layers) {
    const pUid = candidate.kit?.parentUid
    if (!pUid || (candidate.groupId ?? "") !== groupKey) continue
    const bucket = childrenByParentUid.get(pUid)
    if (bucket) bucket.push(candidate)
    else childrenByParentUid.set(pUid, [candidate])
  }
  const visitedIds = new Set<string>([rootLayerId])
  const queue: EditableLayer[] = [root]
  const descendants: string[] = []
  while (queue.length > 0) {
    const current = queue.shift()!
    const currentUid = current.kit?.sourceUid
    if (!currentUid) continue
    const children = childrenByParentUid.get(currentUid) ?? []
    for (const child of children) {
      if (visitedIds.has(child.id)) continue
      visitedIds.add(child.id)
      descendants.push(child.id)
      queue.push(child)
    }
  }
  return descendants
}

/** Collect the cycle-safe ancestor chain `[topmostAncestor, ..., directParent]` for `layer`, excluding `layer` itself. */
export function collectKitAncestorChain(
  layers: readonly EditableLayer[],
  layer: EditableLayer,
): EditableLayer[] {
  if (!layer.kit?.parentUid) return []
  const groupKey = layer.groupId ?? ""
  const byUid = new Map<string, EditableLayer>()
  for (const candidate of layers) {
    if ((candidate.groupId ?? "") !== groupKey) continue
    const uid = candidate.kit?.sourceUid
    if (uid && !byUid.has(uid)) byUid.set(uid, candidate)
  }
  const chain: EditableLayer[] = []
  const visitedIds = new Set<string>([layer.id])
  let cursorParentUid: string | undefined = layer.kit.parentUid
  while (cursorParentUid) {
    const parent = byUid.get(cursorParentUid)
    if (!parent || visitedIds.has(parent.id)) break
    visitedIds.add(parent.id)
    chain.push(parent)
    cursorParentUid = parent.kit?.parentUid
  }
  return chain.reverse()
}

/**
 * Apply runtime overrides (state, tabs, selection, popups, option/privateData patches, visibility)
 * non-destructively to a board's layer list, propagating `hidden` down kit ancestor chains.
 */
export function applyKitRuntimeToLayers(
  layers: readonly EditableLayer[],
  overrides: KitRuntimeOverrides,
): EditableLayer[] {
  const activeTabByGroupUid = new Map<string, { labels: string[]; activeIndex: number }>()
  const activeTabByUid = new Map<string, { labels: string[]; activeIndex: number }>()
  for (const layer of layers) {
    if (!layer.kit?.source || !isKitTabPanel(layer.kit.source)) continue
    const uid = layer.kit.sourceUid
    if (!uid) continue
    const tabIdx = overrides.tabByLayerId?.[layer.id] ?? layer.kit.activeTabIndex ?? 0
    const entry = {
      labels: kitTabLabels(layer.kit.source),
      activeIndex: tabIdx,
    }
    activeTabByGroupUid.set(`${layer.groupId ?? ""}::${uid}`, entry)
    if (!activeTabByUid.has(uid)) activeTabByUid.set(uid, entry)
  }

  const resolved = layers.map((layer) => {
    if (!layer.kit) return layer
    const id = layer.id
    const hasState = overrides.stateByLayerId?.[id] !== undefined
    const hasTab = overrides.tabByLayerId?.[id] !== undefined
    const hasSelected = overrides.selectedByLayerId?.[id] !== undefined
    const hasActiveKey = overrides.activeKeyByLayerId?.[id] !== undefined
    const hasActiveIdx = overrides.activeIndexByLayerId?.[id] !== undefined
    const hasPage = overrides.pageByLayerId?.[id] !== undefined
    const hasPopup = overrides.popupOpenByLayerId?.[id] !== undefined
    const hasCollapsedTree = overrides.collapsedTreeKeysByLayerId?.[id] !== undefined
    const hasOpts = overrides.optionsByLayerId?.[id] !== undefined
    const hasPd = overrides.privateDataByLayerId?.[id] !== undefined
    const hasHidden = overrides.hiddenByLayerId?.[id] !== undefined

    let next = layer
    if (
      hasState ||
      hasTab ||
      hasSelected ||
      hasActiveKey ||
      hasActiveIdx ||
      hasPage ||
      hasPopup ||
      hasCollapsedTree ||
      hasOpts ||
      hasPd
    ) {
      let nextSource = cloneJson(layer.kit.source)
      if (hasOpts) {
        nextSource.options = {
          ...nextSource.options,
          ...overrides.optionsByLayerId![id],
        }
      }
      if (hasPd) {
        nextSource.privateData = {
          ...nextSource.privateData,
          ...overrides.privateDataByLayerId![id],
        }
      }
      const nextKit: KitLayerMeta = {
        ...layer.kit,
        source: nextSource,
        activeStateId: hasState ? overrides.stateByLayerId![id] : layer.kit.activeStateId,
        activeTabIndex: hasTab ? overrides.tabByLayerId![id] : layer.kit.activeTabIndex,
        activeItemIndex: hasActiveIdx ? overrides.activeIndexByLayerId![id] : layer.kit.activeItemIndex,
        activePageIndex: hasPage ? overrides.pageByLayerId![id] : layer.kit.activePageIndex,
        selected: hasSelected ? overrides.selectedByLayerId![id] : layer.kit.selected,
        popupOpen: hasPopup ? overrides.popupOpenByLayerId![id] : layer.kit.popupOpen,
        collapsedNodeKeys: hasCollapsedTree
          ? overrides.collapsedTreeKeysByLayerId![id]
          : layer.kit.collapsedNodeKeys,
      }
      next = deriveLayerFromKitSource({ ...layer, kit: nextKit }, nextSource)

      if (hasActiveKey || hasActiveIdx) {
        const idx = resolveSelectionActiveIndexForLayer(
          next,
          hasActiveKey ? overrides.activeKeyByLayerId![id] : undefined,
          hasActiveIdx ? overrides.activeIndexByLayerId![id] : undefined,
        )
        if (idx >= 0) {
          const matchedLabel = next.control?.items[idx]?.label
          next = {
            ...next,
            kit: next.kit ? { ...next.kit, activeItemIndex: idx } : next.kit,
            ...(next.control
              ? {
                  control: {
                    ...next.control,
                    active: idx,
                    value:
                      matchedLabel ??
                      (hasActiveKey
                        ? String(overrides.activeKeyByLayerId![id])
                        : next.control.value),
                  },
                }
              : {}),
            widgetConfig: { ...next.widgetConfig, activeOption: idx },
          }
        }
      }
    }

    // Tab panel child visibility: if layer's parentUid is a tab panel, show only active tab child
    if (next.kit?.parentUid) {
      const parentTab =
        activeTabByGroupUid.get(`${next.groupId ?? ""}::${next.kit.parentUid}`) ??
        activeTabByUid.get(next.kit.parentUid)
      if (parentTab) {
        const siblings = layers.filter(
          (l) =>
            (l.groupId ?? "") === (next.groupId ?? "") &&
            l.kit?.parentUid === next.kit?.parentUid,
        )
        const myPos = siblings.findIndex((s) => s.id === layer.id)
        const tabCount = Math.max(1, parentTab.labels.length)
        if (siblings.length === tabCount && myPos >= 0) {
          const expectedVisible = myPos === (parentTab.activeIndex % tabCount)
          next = { ...next, hidden: !expectedVisible }
        }
      }
    }

    if (next.kit?.widgetType === "widget.group.popup" && hasPopup) {
      next = { ...next, hidden: !overrides.popupOpenByLayerId![id] }
    }
    if (hasHidden) {
      next = { ...next, hidden: overrides.hiddenByLayerId![id] }
    }

    return next
  })

  // Propagate `hidden: true` from any hidden ancestor down to all descendants (kit + non-kit children)
  const lookup = buildKitParentLookup(resolved)
  const parentsById = resolveLayerParents(resolved)
  const indexById = new Map(resolved.map((l, idx) => [l.id, idx]))
  const resolveParentIndex = (curIdx: number): number => {
    const curLayer = resolved[curIdx]
    if (!curLayer) return -1
    if (curLayer.kit) {
      const kitParent = findKitParentIndex(resolved, curIdx, lookup)
      if (kitParent >= 0) return kitParent
    }
    const pid = parentsById.get(curLayer.id)
    return pid !== undefined ? (indexById.get(pid) ?? -1) : -1
  }
  return resolved.map((layer, index) => {
    if (layer.hidden) return layer
    const visited = new Set<number>([index])
    let cursor = resolveParentIndex(index)
    while (cursor >= 0 && !visited.has(cursor)) {
      if (resolved[cursor].hidden) {
        return { ...layer, hidden: true }
      }
      visited.add(cursor)
      cursor = resolveParentIndex(cursor)
    }
    return layer
  })
}

/**
 * Collects descendant layer IDs that should be un-hidden when opening a `LayerList`-batch-hidden
 * popup (`rootId`), while preserving:
 * - nested `widget.group.popup` boundaries (never force-opens a nested popup or its descendants),
 * - direct managed tab-page children of `widget.group.panel-tab` / `widget.group.tab` containers
 *   (whose `hidden` flag is authoritatively managed by `applyKitRuntimeToLayers` from `activeTabIndex`,
 *   though grandchildren inside tab pages are still revealed so active tab contents show while
 *   inactive tab contents remain masked by their hidden tab-page parent).
 */
export function collectPopupRevealDescendantIds(
  layers: readonly EditableLayer[],
  rootId: string,
): string[] {
  const parents = resolveLayerParents(layers)
  const byId = new Map(layers.map((layer) => [layer.id, layer]))
  const children = new Map<string, string[]>()
  for (const [id, parent] of parents) {
    const siblings = children.get(parent) ?? []
    siblings.push(id)
    children.set(parent, siblings)
  }

  const managedTabChildIds = new Set<string>()
  for (const layer of layers) {
    if (!layer.kit?.source || !isKitTabPanel(layer.kit.source)) continue
    const uid = layer.kit.sourceUid
    if (!uid) continue
    const tabCount = Math.max(1, kitTabLabels(layer.kit.source).length)
    const siblings = layers.filter(
      (candidate) =>
        (candidate.groupId ?? "") === (layer.groupId ?? "") &&
        candidate.kit?.parentUid === uid,
    )
    if (siblings.length === tabCount) {
      for (const sibling of siblings) {
        managedTabChildIds.add(sibling.id)
      }
    }
  }

  const seen = new Set<string>([rootId])
  const queue: string[] = [rootId]
  const revealIds: string[] = []
  for (let i = 0; i < queue.length; i += 1) {
    const parentId = queue[i]!
    for (const childId of children.get(parentId) ?? []) {
      if (seen.has(childId)) continue
      seen.add(childId)
      const childLayer = byId.get(childId)
      if (childLayer?.kit?.widgetType === "widget.group.popup") continue
      if (!managedTabChildIds.has(childId)) {
        revealIds.push(childId)
      }
      queue.push(childId)
    }
  }
  return revealIds
}

export interface KitClickOptions {
  tabIndex?: number
  itemKey?: string | number
  itemIndex?: number
  expandIndex?: number
  pageIndex?: number
  outside?: boolean
  command?: string
}

function normalizeKitClickPayload(
  raw?: KitClickOptions | string | Record<string, unknown>,
): KitClickOptions {
  if (!raw) return {}
  if (typeof raw === "string") {
    const trimmed = raw.trim()
    if (trimmed.startsWith("tab:")) {
      const idx = Number(trimmed.slice(4))
      return Number.isFinite(idx) ? { tabIndex: Math.floor(idx), command: trimmed } : { command: trimmed }
    }
    if (trimmed.startsWith("item:")) {
      const idx = Number(trimmed.slice(5))
      return Number.isFinite(idx) ? { itemIndex: Math.floor(idx), command: trimmed } : { command: trimmed }
    }
    if (trimmed.startsWith("expand:")) {
      const idx = Number(trimmed.slice(7))
      return Number.isFinite(idx) ? { expandIndex: Math.floor(idx), command: trimmed } : { command: trimmed }
    }
    if (trimmed.startsWith("page:")) {
      const idx = Number(trimmed.slice(5))
      return Number.isFinite(idx) ? { pageIndex: Math.floor(idx), command: trimmed } : { command: trimmed }
    }
    return { command: trimmed }
  }
  const rec = raw as Record<string, unknown>
  const tabIndex =
    typeof rec.tabIndex === "number"
      ? rec.tabIndex
      : typeof rec.__kitTabIndex === "number"
        ? rec.__kitTabIndex
        : undefined
  const itemIndex =
    typeof rec.itemIndex === "number"
      ? rec.itemIndex
      : typeof rec.__kitItemIndex === "number"
        ? rec.__kitItemIndex
        : undefined
  const expandIndex =
    typeof rec.expandIndex === "number" ? rec.expandIndex : undefined
  const pageIndex =
    typeof rec.pageIndex === "number"
      ? rec.pageIndex
      : typeof rec.__kitPageIndex === "number"
        ? rec.__kitPageIndex
        : undefined
  const itemKey =
    typeof rec.itemKey === "string" || typeof rec.itemKey === "number" ? rec.itemKey : undefined
  return {
    tabIndex,
    itemIndex,
    expandIndex,
    pageIndex,
    itemKey,
    outside: Boolean(rec.outside),
    command: typeof rec.command === "string" ? rec.command : undefined,
  }
}

function resolveTargetLayerId(
  layers: readonly EditableLayer[],
  rawTarget: string,
  selfLayer: EditableLayer,
): string | undefined {
  if (!rawTarget || rawTarget === "__self__") return selfLayer.id
  const byId = layers.find((l) => l.id === rawTarget)
  if (byId) return byId.id
  const sameGroup = layers.find(
    (l) =>
      (l.groupId ?? "") === (selfLayer.groupId ?? "") && l.kit?.sourceUid === rawTarget,
  )
  if (sameGroup) return sameGroup.id
  const bySourceUid = layers.find((l) => l.kit?.sourceUid === rawTarget)
  return bySourceUid?.id
}

function resolveActiveClickRules(
  layers: readonly EditableLayer[],
  clicked: EditableLayer,
  currentStateKey: string,
): InteractionRule[] {
  const byState = clicked.kit?.interactionsByState
  if (byState) {
    const stateRules = byState[currentStateKey] ?? byState[""] ?? []
    return stateRules.filter(
      (rule) =>
        rule.enabled &&
        (rule.trigger === "click" || rule.trigger === "select" || rule.trigger === "itemClick"),
    )
  }
  const clickRules = (clicked.interactions ?? []).filter(
    (rule) =>
      rule.enabled &&
      (rule.trigger === "click" || rule.trigger === "select" || rule.trigger === "itemClick"),
  )
  // Legacy fallback: avoid running an opposing inactive self switch-state rule on the same click
  let pickedSelfSwitch = false
  return clickRules.filter((rule) => {
    if (rule.action !== "switch-state") return true
    const targetId = resolveTargetLayerId(layers, rule.target, clicked)
    if (targetId !== clicked.id) return true
    if ((rule.targetStateId ?? "") === currentStateKey) return false
    if (pickedSelfSwitch) return false
    pickedSelfSwitch = true
    return true
  })
}

function collectExcludedPopupIds(
  layers: readonly EditableLayer[],
  clicked: EditableLayer,
  activeRules: readonly InteractionRule[],
): Set<string> {
  const excluded = new Set<string>()
  const lookup = buildKitParentLookup(layers)
  const startIdx = layers.findIndex((l) => l.id === clicked.id)
  if (startIdx >= 0) {
    const visited = new Set<number>()
    let cursor = startIdx
    while (cursor >= 0 && !visited.has(cursor)) {
      visited.add(cursor)
      const current = layers[cursor]
      if (current.kit?.widgetType === "widget.group.popup") {
        excluded.add(current.id)
      }
      cursor = findKitParentIndex(layers, cursor, lookup)
    }
  }
  for (const rule of activeRules) {
    const isCustomPopup =
      (rule.action === "widget-custom" || rule.action === "componentCustom") &&
      (rule.actionPayload === "openPopup" || rule.actionPayload === "toggle-popup")
    if (
      rule.action !== "control-popup" &&
      rule.action !== "toggle-layer" &&
      rule.action !== "show-layer" &&
      !isCustomPopup
    ) {
      continue
    }
    const targetId = resolveTargetLayerId(layers, rule.target, clicked)
    if (targetId) excluded.add(targetId)
  }
  return excluded
}

/**
 * Compute updated `KitRuntimeOverrides` when a kit layer is clicked (or clicked outside).
 * Supports both `(layers, clickedLayerId, prevOverrides, eventOrOpts)` and
 * `(layers, prevOverrides, clickedLayerId, eventOrOpts)` call forms, plus Bevy `kind: "kit"`
 * command strings (`"tab:<idx>"`, `"item:<idx>"`, `"page:<idx>"`, `"toggle"`, `"click"`)
 * and object payloads (`{ __kitTabIndex }`, etc.).
 */
export function handleKitLayerClick(
  layers: readonly EditableLayer[],
  clickedLayerId: string | null,
  prevOverrides?: KitRuntimeOverrides,
  clickOpts?: KitClickOptions | string | Record<string, unknown>,
): KitRuntimeOverrides
export function handleKitLayerClick(
  layers: readonly EditableLayer[],
  prevOverrides: KitRuntimeOverrides,
  clickedLayerId: string | null,
  eventValue?: KitClickOptions | string | Record<string, unknown>,
): KitRuntimeOverrides
export function handleKitLayerClick(
  layers: readonly EditableLayer[],
  clickedOrOverrides: string | null | KitRuntimeOverrides,
  overridesOrClicked: KitRuntimeOverrides | string | null = {},
  rawClickOpts: KitClickOptions | string | Record<string, unknown> = {},
): KitRuntimeOverrides {
  let clickedLayerId: string | null
  let prevOverrides: KitRuntimeOverrides
  if (clickedOrOverrides === null || typeof clickedOrOverrides === "string") {
    clickedLayerId = clickedOrOverrides
    prevOverrides =
      overridesOrClicked && typeof overridesOrClicked === "object"
        ? overridesOrClicked
        : {}
  } else {
    prevOverrides = clickedOrOverrides
    clickedLayerId = typeof overridesOrClicked === "string" ? overridesOrClicked : null
  }
  const clickOpts = normalizeKitClickPayload(rawClickOpts)

  const next: KitRuntimeOverrides = {
    hiddenByLayerId: { ...prevOverrides.hiddenByLayerId },
    stateByLayerId: { ...prevOverrides.stateByLayerId },
    tabByLayerId: { ...prevOverrides.tabByLayerId },
    selectedByLayerId: { ...prevOverrides.selectedByLayerId },
    activeKeyByLayerId: { ...prevOverrides.activeKeyByLayerId },
    activeIndexByLayerId: { ...prevOverrides.activeIndexByLayerId },
    pageByLayerId: { ...prevOverrides.pageByLayerId },
    popupOpenByLayerId: { ...prevOverrides.popupOpenByLayerId },
    collapsedTreeKeysByLayerId: { ...prevOverrides.collapsedTreeKeysByLayerId },
    optionsByLayerId: { ...prevOverrides.optionsByLayerId },
    privateDataByLayerId: { ...prevOverrides.privateDataByLayerId },
  }

  const closeOutsidePopups = (excludeIds?: ReadonlySet<string>) => {
    for (const layer of layers) {
      if (!layer.kit || layer.kit.widgetType !== "widget.group.popup") continue
      if (excludeIds?.has(layer.id)) continue
      if (layer.kit.closeOnOutside === false) continue
      const isOpen = next.popupOpenByLayerId![layer.id] ?? layer.kit.popupOpen ?? !layer.hidden
      if (isOpen) {
        next.popupOpenByLayerId![layer.id] = false
        next.hiddenByLayerId![layer.id] = true
      }
    }
  }

  if (clickOpts.outside || !clickedLayerId) {
    closeOutsidePopups()
    return next
  }

  const clicked = layers.find((l) => l.id === clickedLayerId)
  if (!clicked || !clicked.kit) {
    closeOutsidePopups(
      clicked
        ? collectExcludedPopupIds(
            layers,
            clicked,
            (clicked.interactions ?? []).filter((r) => r.enabled !== false),
          )
        : undefined,
    )
    return next
  }

  const currentStateKey =
    prevOverrides.stateByLayerId?.[clicked.id] ??
    clicked.kit.activeStateId ??
    kitString(clicked.kit.source.state, "")
  const activeRules = resolveActiveClickRules(layers, clicked, currentStateKey)
  const hasExplicitSelfStateRule = activeRules.some(
    (rule) =>
      rule.action === "switch-state" &&
      resolveTargetLayerId(layers, rule.target, clicked) === clicked.id,
  )

  const widgetType = clicked.kit.widgetType
  closeOutsidePopups(collectExcludedPopupIds(layers, clicked, activeRules))

  // Handle widget-specific click behavior & Bevy `kind: "kit"` string commands
  if (clickOpts.pageIndex !== undefined) {
    next.pageByLayerId![clicked.id] = Math.max(0, Math.floor(clickOpts.pageIndex))
  }

  if (widgetType === "widget.group.panel-tab" || widgetType === "widget.group.tab") {
    const labels = kitTabLabels(clicked.kit.source)
    const currentIdx = next.tabByLayerId![clicked.id] ?? clicked.kit.activeTabIndex ?? 0
    const nextIdx =
      clickOpts.tabIndex !== undefined
        ? clamp(Math.floor(clickOpts.tabIndex), 0, Math.max(0, labels.length - 1))
        : (currentIdx + 1) % Math.max(1, labels.length)
    next.tabByLayerId![clicked.id] = nextIdx
  } else if (widgetType === "widget.group.popup") {
    if (clickOpts.command === "close") {
      next.popupOpenByLayerId![clicked.id] = false
      next.hiddenByLayerId![clicked.id] = true
    } else {
      const currentlyOpen =
        next.popupOpenByLayerId![clicked.id] ?? clicked.kit.popupOpen ?? !clicked.hidden
      const toggled = !currentlyOpen
      next.popupOpenByLayerId![clicked.id] = toggled
      next.hiddenByLayerId![clicked.id] = !toggled
    }
  } else if (
    widgetType === "widget.basic.button-v2" ||
    widgetType === "widget.basic.button" ||
    widgetType === "widget.basic.image"
  ) {
    const opts = kitRecord(clicked.kit.source.options) ?? {}
    const canSelect =
      clickOpts.command === "toggle" ||
      kitBoolean(opts["show-selected"] ?? opts["show-click"], false) ||
      Boolean(opts["selected-image"]) ||
      (clicked.kit.source.states?.length ?? 0) > 1
    if (canSelect) {
      const prevSelected = next.selectedByLayerId![clicked.id] ?? clicked.kit.selected ?? false
      next.selectedByLayerId![clicked.id] = !prevSelected
    }
    if (!hasExplicitSelfStateRule) {
      const nextState = nextStateIdForToggle(clicked.kit.source, currentStateKey)
      if (nextState !== undefined) {
        next.stateByLayerId![clicked.id] = nextState
      }
    }
  } else if (widgetType === "widget.group.buttons" || widgetType === "widget.group.buttons-v2") {
    const items = kitChoiceItems(clicked.kit.source)
    if (items.length > 0) {
      const currentKey = String(
        next.activeKeyByLayerId![clicked.id] ??
          clicked.control?.items[clicked.control.active]?.label ??
          items[0].label,
      )
      if (clickOpts.itemIndex !== undefined) {
        const clampedIdx = clamp(Math.floor(clickOpts.itemIndex), 0, items.length - 1)
        next.activeIndexByLayerId![clicked.id] = clampedIdx
        next.activeKeyByLayerId![clicked.id] = items[clampedIdx].label
      } else if (clickOpts.itemKey !== undefined) {
        const idx = items.findIndex((item) => item.label === String(clickOpts.itemKey))
        if (idx >= 0) next.activeIndexByLayerId![clicked.id] = idx
        next.activeKeyByLayerId![clicked.id] = clickOpts.itemKey
      } else {
        const curIdx = items.findIndex((item) => item.label === currentKey)
        const nextIdx = (Math.max(0, curIdx) + 1) % items.length
        next.activeIndexByLayerId![clicked.id] = nextIdx
        next.activeKeyByLayerId![clicked.id] = items[nextIdx].label
      }
    }
  } else if (widgetType === "widget.basic.switch" || widgetType === "widget.basic.checkbox") {
    const opts = kitRecord(clicked.kit.source.options) ?? {}
    const defaultVal =
      widgetType === "widget.basic.switch"
        ? kitBoolean(opts.opened, false)
        : kitBoolean(opts.checked, false)
    const prevSelected = next.selectedByLayerId![clicked.id] ?? clicked.kit.selected ?? defaultVal
    next.selectedByLayerId![clicked.id] = !prevSelected
  } else if (
    widgetType === "widget.basic.dropdown-v2" ||
    widgetType === "widget.basic.tree" ||
    widgetType === "widget.basic.progress-bar"
  ) {
    if (widgetType === "widget.basic.tree" && clickOpts.expandIndex !== undefined) {
      const idx = Math.max(0, Math.floor(clickOpts.expandIndex))
      const treeItems = extractKitTreeItems(
        clicked.kit.source,
        kitRecord(clicked.kit.source.options) ?? {},
      )
      const targetItem = treeItems[idx]
      const nodeKey = targetItem
        ? `${targetItem.depth ?? 0}:${targetItem.label}:${idx}`
        : String(idx)
      const currentCollapsed = new Set(
        next.collapsedTreeKeysByLayerId![clicked.id] ?? clicked.kit.collapsedNodeKeys ?? [],
      )
      if (currentCollapsed.has(nodeKey)) {
        currentCollapsed.delete(nodeKey)
      } else {
        currentCollapsed.add(nodeKey)
      }
      next.collapsedTreeKeysByLayerId![clicked.id] = [...currentCollapsed]
    } else if (clickOpts.itemIndex !== undefined) {
      const clampedIdx = Math.max(0, Math.floor(clickOpts.itemIndex))
      next.activeIndexByLayerId![clicked.id] = clampedIdx
    } else if (widgetType === "widget.basic.dropdown-v2") {
      const items = kitChoiceItems(clicked.kit.source)
      if (items.length > 0) {
        const curIdx = next.activeIndexByLayerId![clicked.id] ?? clicked.kit.activeItemIndex ?? 0
        next.activeIndexByLayerId![clicked.id] = (curIdx + 1) % items.length
      }
    }
  } else if (widgetType.startsWith("widget.basic.main-video")) {
    if (clickOpts.itemIndex !== undefined) {
      const opts = kitRecord(clicked.kit.source.options) ?? {}
      const titles = Array.isArray(opts["title-display"]) ? opts["title-display"] : []
      const clampedIdx =
        titles.length > 0
          ? clamp(Math.floor(clickOpts.itemIndex), 0, titles.length - 1)
          : Math.max(0, Math.floor(clickOpts.itemIndex))
      next.activeIndexByLayerId![clicked.id] = clampedIdx
      if (titles[clampedIdx] !== undefined) {
        next.activeKeyByLayerId![clicked.id] = kitString(titles[clampedIdx])
      }
    }
  } else if (
    widgetType === "widget.group.list-v2" ||
    widgetType === "widget.group.list" ||
    widgetType === "widget.basic.table-v2" ||
    widgetType === "widget.basic.table-v3"
  ) {
    if (clickOpts.itemIndex !== undefined) {
      next.activeIndexByLayerId![clicked.id] = Math.max(0, Math.floor(clickOpts.itemIndex))
    }
  } else if (widgetType === "widget.25d.equipment") {
    const prevSelected = next.selectedByLayerId![clicked.id] ?? clicked.kit.selected ?? false
    next.selectedByLayerId![clicked.id] = !prevSelected
  } else if (widgetType === "widget.25d.process-chain") {
    if (clickOpts.itemIndex !== undefined) {
      const idx = Math.max(0, Math.floor(clickOpts.itemIndex))
      next.activeIndexByLayerId![clicked.id] = idx
      next.selectedByLayerId![clicked.id] = true
    } else if (clickOpts.command === "click") {
      next.selectedByLayerId![clicked.id] = false
    }
  }

  // Dispatch active state's remapped click InteractionRules attached to this layer
  for (const rule of activeRules) {
    const targetId = resolveTargetLayerId(layers, rule.target, clicked)
    if (!targetId) continue
    const targetLayer = layers.find((l) => l.id === targetId)

    switch (rule.action) {
      case "switch-state":
        if (rule.targetStateId !== undefined) {
          next.stateByLayerId![targetId] = rule.targetStateId
          if ((targetLayer?.kit?.source.states?.length ?? 0) > 1) {
            next.selectedByLayerId![targetId] = rule.targetStateId !== ""
          }
        }
        break
      case "control-popup": {
        const op = kitString(rule.actionPayload, "toggle").toLowerCase()
        const currentlyOpen =
          next.popupOpenByLayerId![targetId] ?? targetLayer?.kit?.popupOpen ?? !targetLayer?.hidden
        const openNext = op === "show" || op === "open" ? true : op === "hide" || op === "close" ? false : !currentlyOpen
        next.popupOpenByLayerId![targetId] = openNext
        next.hiddenByLayerId![targetId] = !openNext
        break
      }
      case "show-layer":
        next.hiddenByLayerId![targetId] = false
        break
      case "hide-layer":
        next.hiddenByLayerId![targetId] = true
        break
      case "toggle-layer":
        next.hiddenByLayerId![targetId] = !(
          next.hiddenByLayerId![targetId] ?? targetLayer?.hidden ?? false
        )
        break
      case "widget-custom":
      case "componentCustom": {
        const payload = kitString(rule.actionPayload)
        if (payload.startsWith("switchTab:") && targetLayer?.kit) {
          const labels = kitTabLabels(targetLayer.kit.source)
          const curIdx = next.tabByLayerId![targetId] ?? targetLayer.kit.activeTabIndex ?? 0
          const arg = payload.slice("switchTab:".length)
          const nextIdx =
            arg === "next"
              ? (curIdx + 1) % Math.max(1, labels.length)
              : arg === "previous" || arg === "prev"
                ? (curIdx - 1 + Math.max(1, labels.length)) % Math.max(1, labels.length)
                : clamp(Math.floor(kitNumber(arg, 0)), 0, Math.max(0, labels.length - 1))
          next.tabByLayerId![targetId] = nextIdx
        }
        break
      }
      default:
        break
    }
  }

  return next
}
