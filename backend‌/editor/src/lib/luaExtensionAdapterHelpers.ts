/**
 * Shared pure-TS helpers connecting Preview, Publish, and Edit hosts to
 * `LuaExtensionBridge` and `createShanhaibiBoardScriptRegistry`.
 *
 * ZERO React / shadcn / `api.ts` imports.
 */

import type { EditableLayer } from "@/lib/editorTypes"
import type { LuaExtensionSceneNodeSnapshot } from "@/lib/luaExtensionBridge"
import {
  formatDatasetRows,
  normalizeBoundFieldList,
  normalizeOptionPath,
  type BoundFieldRef,
  type ScriptDataFormat,
  type ScriptOptionPath,
} from "@/lib/shanhaibiScriptRuntime"
import type { TwinSceneNode } from "@/lib/twinSceneTypes"

type PlainRec = Record<string, unknown>

function isPlain(v: unknown): v is PlainRec {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v)
}

function asRows(val: unknown): Record<string, unknown>[] {
  if (!Array.isArray(val)) return []
  return val.filter((row): row is Record<string, unknown> => isPlain(row))
}

function normalizeDataFormat(raw: unknown): ScriptDataFormat {
  if (raw === "object" || raw === "column" || raw === "row") return raw
  return "row"
}

export function readLayerTextOption(layer: Partial<EditableLayer> | null | undefined): string {
  if (!layer) return ""
  const kitOpts = isPlain(layer.kit?.source?.options)
    ? (layer.kit!.source.options as PlainRec)
    : undefined
  if (typeof kitOpts?.text === "string") return kitOpts.text
  if (typeof kitOpts?.["text-content"] === "string") return kitOpts["text-content"]
  if (typeof layer.control?.value === "string") return layer.control.value
  const wc = isPlain(layer.widgetConfig) ? (layer.widgetConfig as PlainRec) : undefined
  if (typeof wc?.text === "string") return wc.text
  if (typeof wc?.content === "string") return wc.content
  const chartOpt = isPlain(layer.chart?.data?.chart) ? (layer.chart!.data.chart as PlainRec) : undefined
  if (typeof chartOpt?.text === "string") return chartOpt.text
  return ""
}

export function buildLayerTextPatch(
  layer: EditableLayer,
  nextText: string,
): Partial<Omit<EditableLayer, "id">> {
  if (layer.kit) {
    const prevOpts = isPlain(layer.kit.source?.options)
      ? (layer.kit.source!.options as PlainRec)
      : {}
    const nextOpts: PlainRec = { ...prevOpts, text: nextText }
    if ("text-content" in prevOpts) {
      nextOpts["text-content"] = nextText
    }
    return {
      kit: {
        ...layer.kit,
        source: {
          ...layer.kit.source,
          options: nextOpts,
        },
      },
    }
  }
  if (layer.control) {
    return {
      control: {
        ...layer.control,
        value: nextText,
      },
    }
  }
  if (layer.chart) {
    const prevChart = isPlain(layer.chart.data?.chart)
      ? (layer.chart.data!.chart as PlainRec)
      : {}
    return {
      chart: {
        ...layer.chart,
        data: {
          ...layer.chart.data,
          chart: {
            ...prevChart,
            text: nextText,
          },
        },
      },
    }
  }
  const prevWc = isPlain(layer.widgetConfig) ? (layer.widgetConfig as PlainRec) : {}
  const nextWc: PlainRec = { ...prevWc, text: nextText }
  if ("content" in prevWc || layer.category === "text") {
    nextWc.content = nextText
  }
  return {
    widgetConfig: nextWc as EditableLayer["widgetConfig"],
  }
}

export function readExtendedLayerOption(
  layer: EditableLayer | undefined,
  path: ScriptOptionPath | undefined,
): unknown {
  if (!layer) return undefined
  const parts = normalizeOptionPath(path)
  const kitOpts = isPlain(layer.kit?.source?.options)
    ? (layer.kit!.source.options as PlainRec)
    : undefined
  const chartOpt = isPlain(layer.chart?.data?.chart)
    ? (layer.chart!.data.chart as PlainRec)
    : undefined
  const chartData = isPlain(layer.chart?.data) ? (layer.chart!.data as PlainRec) : undefined
  const widgetCfg = isPlain(layer.widgetConfig) ? (layer.widgetConfig as PlainRec) : undefined

  if (parts.length === 1 && parts[0] === "text") {
    return readLayerTextOption(layer)
  }
  if (parts.length === 1 && (parts[0] === "axis-fields" || parts[0] === "axisFields")) {
    const fields =
      chartData?.axisFields ??
      chartData?.tBarAxisFields ??
      widgetCfg?.axisFields ??
      chartOpt?.["axis-fields"]
    return fields !== undefined ? structuredClone(fields) : undefined
  }
  if (parts.length === 1 && parts[0] === "opacity") {
    return Math.round((layer.opacity ?? 1) * 100)
  }
  if (parts.length === 1 && parts[0] === "hidden") {
    return Boolean(layer.hidden)
  }
  if (parts.length === 1 && parts[0] === "rotation") {
    return layer.rotation ?? 0
  }
  if (layer.category === "map" && parts.length === 1) {
    const key = parts[0]
    if (
      key === "zoom" ||
      key === "center" ||
      key === "drill-path" ||
      key === "tile-mask-mode" ||
      key === "layers"
    ) {
      try {
        const raw = typeof widgetCfg?.content === "string" ? JSON.parse(widgetCfg.content) : null
        const env = isPlain(raw?.__whaleMap2d) ? (raw.__whaleMap2d as PlainRec) : undefined
        if (env) {
          if (key === "zoom") return env.zoom
          if (key === "center") return Array.isArray(env.center) ? [...env.center] : undefined
          if (key === "drill-path") {
            return typeof env.activeAdcode === "string" ? [env.activeAdcode] : ["100000"]
          }
          if (key === "tile-mask-mode") return env.maskMode ?? "full"
          if (key === "layers") {
            const hidden = new Set(Array.isArray(env.hiddenGroups) ? env.hiddenGroups.map(String) : [])
            return {
              imagery: env.showImagery !== false && !hidden.has("imagery"),
              windField: Boolean(env.windFieldEnabled) && !hidden.has("wind-field"),
              markers: !hidden.has("markers"),
              flylines: !hidden.has("flylines"),
              polylines: !hidden.has("polylines"),
              shapes: !hidden.has("shapes"),
              militaryPlots: !hidden.has("military-plots"),
              heatmap: !hidden.has("heatmap"),
              measure: !hidden.has("measure"),
              pathAnims: !hidden.has("path-anims"),
              elements: !hidden.has("elements"),
            }
          }
        }
      } catch {
        // ignore invalid map envelope JSON
      }
    }
  }
  if (parts.length >= 2 && parts[0] === "basic") {
    const k = parts[1]
    if (k === "opacity") return Math.round((layer.opacity ?? 1) * 100)
    if (k === "hidden") return Boolean(layer.hidden)
    if (k === "rotation") return layer.rotation ?? 0
    const c = layer.center ?? [0, 0, 0]
    const s = layer.size ?? [4, 1, 2]
    if (k === "x") return c[0]
    if (k === "y") return c[2]
    if (k === "width") return s[0]
    if (k === "height") return s[2]
  }

  const walk = (root: unknown): unknown => {
    let cur = root
    for (const seg of parts) {
      if (!isPlain(cur)) return undefined
      cur = cur[seg]
    }
    return cur !== undefined ? structuredClone(cur) : undefined
  }

  if (parts.length === 0) {
    return {
      ...(kitOpts ? structuredClone(kitOpts) : {}),
      ...(widgetCfg ? structuredClone(widgetCfg) : {}),
      ...(chartOpt ? structuredClone(chartOpt) : {}),
      text: readLayerTextOption(layer),
    }
  }

  return (
    walk(chartOpt) ??
    walk(kitOpts) ??
    walk(widgetCfg) ??
    walk(chartData)
  )
}

export function buildLuaSceneNodesSnapshot(
  cuboids: ReadonlyArray<EditableLayer>,
  extra?: {
    boundRowsByNode?: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>> | null
    nodes3d?: ReadonlyArray<TwinSceneNode> | null
  },
): Record<string, LuaExtensionSceneNodeSnapshot> {
  const result: Record<string, LuaExtensionSceneNodeSnapshot> = {}
  const childIdsByParent = new Map<string, string[]>()

  for (const layer of cuboids) {
    if (layer.groupId) {
      const list = childIdsByParent.get(layer.groupId) ?? []
      list.push(layer.id)
      childIdsByParent.set(layer.groupId, list)
    }
  }

  for (const layer of cuboids) {
    const chartOpt = isPlain(layer.chart?.data?.chart)
      ? (layer.chart!.data.chart as PlainRec)
      : undefined
    const kitOpts = isPlain(layer.kit?.source?.options)
      ? (layer.kit!.source.options as PlainRec)
      : undefined
    const widgetCfg = isPlain(layer.widgetConfig)
      ? (layer.widgetConfig as PlainRec)
      : undefined
    const boundRows = extra?.boundRowsByNode?.get(layer.id)
    const fullData = boundRows
      ? structuredClone(boundRows)
      : Array.isArray(layer.chart?.data?.rows)
        ? structuredClone(layer.chart!.data.rows)
        : undefined
    const textVal = readLayerTextOption(layer)
    const chartData = isPlain(layer.chart?.data) ? (layer.chart!.data as PlainRec) : undefined
    const axisFields = chartData?.axisFields ?? chartData?.tBarAxisFields ?? widgetCfg?.axisFields

    const c = layer.center ?? [0, 0, 0]
    const s = layer.size ?? [4, 1, 2]
    const opacityPct = Math.round((layer.opacity ?? 1) * 100)
    const basicOpts = {
      opacity: opacityPct,
      hidden: Boolean(layer.hidden),
      rotation: layer.rotation ?? 0,
      x: c[0],
      y: c[2],
      width: s[0],
      height: s[2],
    }

    result[layer.id] = {
      id: layer.id,
      key: layer.id,
      name: layer.name || layer.id,
      type: layer.kit?.widgetType ?? layer.chart?.kind ?? layer.control?.kind ?? "layer",
      visible: !layer.hidden,
      ...(layer.groupId ? { parentId: layer.groupId } : {}),
      childIds: childIdsByParent.get(layer.id) ?? [],
      options: {
        ...(widgetCfg ? (structuredClone(widgetCfg) as PlainRec) : {}),
        ...(kitOpts ? (structuredClone(kitOpts) as PlainRec) : {}),
        ...(chartOpt ? (structuredClone(chartOpt) as PlainRec) : {}),
        ...(chartOpt ? { chart: structuredClone(chartOpt) as PlainRec } : {}),
        basic: basicOpts,
        opacity: opacityPct,
        hidden: Boolean(layer.hidden),
        rotation: layer.rotation ?? 0,
        ...(axisFields !== undefined ? { "axis-fields": structuredClone(axisFields) } : {}),
        ...(textVal || layer.category === "text" ? { text: textVal } : {}),
      },
      ...(fullData !== undefined ? { fullData } : {}),
    }
  }

  if (Array.isArray(extra?.nodes3d)) {
    const children3d = new Map<string, string[]>()
    for (const n of extra.nodes3d) {
      if (n.parentId) {
        const list = children3d.get(n.parentId) ?? []
        list.push(n.id)
        children3d.set(n.parentId, list)
      }
    }
    for (const n of extra.nodes3d) {
      if (result[n.id]) continue
      result[n.id] = {
        id: n.id,
        key: n.id,
        name: n.name || n.id,
        type: "node3d",
        visible: n.visible !== false,
        ...(n.parentId ? { parentId: n.parentId } : {}),
        childIds: children3d.get(n.id) ?? [],
        options: {
          position: n.position ?? [0, 0, 0],
          rotation: n.rotationDeg ?? [0, 0, 0],
          scale: n.scale ?? [1, 1, 1],
          visible: n.visible !== false,
        },
      }
    }
  }

  return result
}

const SLOT_PATH_KEYS = new Set([
  "axis-fields",
  "axisFields",
  "dimension-fields",
  "dimensionFields",
  "measure-fields",
  "measureFields",
  "value-fields",
  "valueFields",
  "fields",
])

function extractColumnNamesFromSlot(rawSlot: unknown): string[] {
  if (!rawSlot) return []
  if (Array.isArray(rawSlot)) {
    const out: string[] = []
    for (const item of rawSlot) {
      if (typeof item === "string" && item.trim()) {
        out.push(item.trim())
      } else if (isPlain(item)) {
        const name = item.fieldName ?? item.name ?? item.column ?? item.key
        if (typeof name === "string" && name.trim()) out.push(name.trim())
      }
    }
    return out
  }
  return []
}

export function resolveDataSlotRowsForLayer(
  layer: EditableLayer | undefined,
  slotPath: ScriptOptionPath | undefined,
  boundRowsByNode?: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>> | null,
): Record<string, unknown>[] {
  if (!layer) return []
  const bound = boundRowsByNode?.get(layer.id)
  const rawRows = bound ? asRows(bound) : asRows(layer.chart?.data?.rows)
  if (rawRows.length === 0) return []

  const segs = normalizeOptionPath(slotPath)
  if (segs.length === 0) return rawRows.map((r) => ({ ...r }))

  const slotKey = segs[0]!
  const chartData = isPlain(layer.chart?.data) ? (layer.chart!.data as PlainRec) : undefined
  const widgetCfg = isPlain(layer.widgetConfig) ? (layer.widgetConfig as PlainRec) : undefined
  const colNames = isPlain(chartData?.chartColumnNames)
    ? (chartData!.chartColumnNames as PlainRec)
    : undefined

  let selectedCols: string[] = []
  if (SLOT_PATH_KEYS.has(slotKey)) {
    selectedCols = [
      ...extractColumnNamesFromSlot(chartData?.[slotKey]),
      ...extractColumnNamesFromSlot(chartData?.axisFields),
      ...extractColumnNamesFromSlot(chartData?.tBarAxisFields),
      ...extractColumnNamesFromSlot(widgetCfg?.[slotKey]),
    ]
    if (selectedCols.length === 0 && colNames) {
      selectedCols = Object.values(colNames).filter(
        (v): v is string => typeof v === "string" && v.trim().length > 0,
      )
    }
  } else {
    selectedCols = segs
  }

  const dedupCols = Array.from(new Set(selectedCols)).filter((col) =>
    rawRows.some((r) => col in r),
  )
  if (dedupCols.length === 0) {
    return rawRows.map((r) => ({ ...r }))
  }
  return rawRows.map((r) => {
    const projected: Record<string, unknown> = {}
    for (const col of dedupCols) {
      projected[col] = r[col]
    }
    return projected
  })
}

export function resolveExtensionDataForLayer(
  layer: EditableLayer | undefined,
  path: ScriptOptionPath | undefined,
  options: { dataFormat?: string } | undefined,
  boundRowsByNode?: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>> | null,
): unknown {
  const rows = resolveDataSlotRowsForLayer(layer, path, boundRowsByNode)
  return formatDatasetRows(rows, normalizeDataFormat(options?.dataFormat))
}

export function resolveExtensionFieldDataForLayer(
  layer: EditableLayer | undefined,
  fields: readonly BoundFieldRef[],
  options: { dataFormat?: string } | undefined,
  boundRowsByNode?: ReadonlyMap<string, ReadonlyArray<Record<string, unknown>>> | null,
  fallbackRows?: ReadonlyArray<Record<string, unknown>>,
): unknown {
  const normalized = normalizeBoundFieldList(fields)
  let baseRows =
    (layer && asRows(boundRowsByNode?.get(layer.id))) ||
    []
  if (baseRows.length === 0 && layer) {
    baseRows = asRows(layer.chart?.data?.rows)
  }
  if (baseRows.length === 0 && fallbackRows) {
    baseRows = asRows(fallbackRows)
  }
  if (baseRows.length === 0 && boundRowsByNode) {
    for (const f of normalized) {
      if (f.sourceId) {
        const hit = boundRowsByNode.get(f.sourceId)
        if (hit && hit.length > 0) {
          baseRows = asRows(hit)
          break
        }
      }
    }
  }
  if (normalized.length > 0 && baseRows.length > 0) {
    const wanted = normalized
      .map((f) => f.field)
      .filter((col) => col && baseRows.some((r) => col in r))
    if (wanted.length > 0) {
      return formatDatasetRows(baseRows, normalizeDataFormat(options?.dataFormat), wanted)
    }
  }
  return formatDatasetRows(baseRows, normalizeDataFormat(options?.dataFormat))
}

export interface EChartsMountedInstanceProxy {
  readonly __isEChartsOverlay: true
  setOption: (option: unknown, notMerge?: boolean, lazyUpdate?: boolean) => void
  set_option: (option: unknown, notMerge?: boolean, lazyUpdate?: boolean) => void
  getOption: () => unknown
  get_option: () => unknown
  clear: () => void
  resize: (opts?: unknown) => void
  dispatchAction: (payload: unknown) => void
  dispatch_action: (payload: unknown) => void
  showLoading: (kind?: string, cfg?: unknown) => void
  show_loading: (kind?: string, cfg?: unknown) => void
  hideLoading: () => void
  hide_loading: () => void
  on: (event: string, handler: (...args: unknown[]) => void) => void
  off: (event: string, handler?: (...args: unknown[]) => void) => void
}

export function createLayerEchartsProxy(
  layerId: string,
  callEcharts: (id: string, method: string, args: unknown[]) => void,
  onMarkOverlayActive: (id: string) => void,
): EChartsMountedInstanceProxy {
  let cachedOption: unknown = null
  const setOption = (option: unknown, notMerge?: boolean, lazyUpdate?: boolean) => {
    cachedOption = option
    onMarkOverlayActive(layerId)
    const args: unknown[] = [option]
    if (notMerge !== undefined) args.push(Boolean(notMerge))
    if (lazyUpdate !== undefined) args.push(Boolean(lazyUpdate))
    callEcharts(layerId, "setOption", args)
  }
  const getOption = () => cachedOption
  const clear = () => {
    cachedOption = null
    callEcharts(layerId, "clear", [])
  }
  const resize = (opts?: unknown) => {
    callEcharts(layerId, "resize", opts !== undefined ? [opts] : [])
  }
  const dispatchAction = (payload: unknown) => {
    callEcharts(layerId, "dispatchAction", [payload])
  }
  const showLoading = (kind = "default", cfg?: unknown) => {
    callEcharts(layerId, "showLoading", cfg !== undefined ? [kind, cfg] : [kind])
  }
  const hideLoading = () => {
    callEcharts(layerId, "hideLoading", [])
  }
  const on = (event: string, handler: (...args: unknown[]) => void) => {
    if (!event || typeof handler !== "function") return
    callEcharts(layerId, "on", [event, handler])
  }
  const off = (event: string, handler?: (...args: unknown[]) => void) => {
    if (!event) return
    callEcharts(layerId, "off", handler !== undefined ? [event, handler] : [event])
  }
  return {
    __isEChartsOverlay: true,
    setOption,
    set_option: setOption,
    getOption,
    get_option: getOption,
    clear,
    resize,
    dispatchAction,
    dispatch_action: dispatchAction,
    showLoading,
    show_loading: showLoading,
    hideLoading,
    hide_loading: hideLoading,
    on,
    off,
  }
}

export function buildClonedLayerEntry(
  sourceLayer: EditableLayer,
  explicitName?: string,
): EditableLayer {
  const cloneId = `${sourceLayer.id}-clone-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const copy = structuredClone(sourceLayer)
  return {
    ...copy,
    id: cloneId,
    name: explicitName && explicitName.trim() ? explicitName.trim() : `${sourceLayer.name}_副本`,
  }
}

function isArrayIndexSeg(seg: string): boolean {
  return /^(0|[1-9]\d*)$/.test(seg)
}

/**
 * Resolves a single `basic.*` option mutation (e.g. `basic.opacity`, `basic.hidden`,
 * `basic.x`, `basic.y`, `basic.width`, `basic.height`, `basic.rotation`) or object map
 * (`{ opacity, x, y, width, height, hidden, rotation }`) into a partial layer patch.
 */
export function buildBasicLayerPropPatch(
  layer: EditableLayer,
  propOrPatch: string | Record<string, unknown>,
  value?: unknown,
): Partial<EditableLayer> | null {
  const entries: Array<[string, unknown]> =
    typeof propOrPatch === "string"
      ? [[propOrPatch, value]]
      : Object.entries(propOrPatch)
  if (entries.length === 0) return null
  const patch: Partial<EditableLayer> = {}
  let center: [number, number, number] | null = null
  let size: [number, number, number] | null = null
  let changed = false

  for (const [k, v] of entries) {
    if (k === "opacity" && Number.isFinite(Number(v))) {
      patch.opacity = Math.max(0, Math.min(1, Number(v) / 100))
      changed = true
    } else if (k === "hidden") {
      patch.hidden = Boolean(v)
      changed = true
    } else if (k === "rotation" && Number.isFinite(Number(v))) {
      patch.rotation = Number(v)
      changed = true
    } else if ((k === "x" || k === "y") && Number.isFinite(Number(v))) {
      if (!center) {
        const cur = layer.center ?? [0, 0, 0]
        center = [cur[0], cur[1], cur[2]]
      }
      if (k === "x") center[0] = Number(v)
      else center[2] = Number(v)
      patch.center = center
      changed = true
    } else if ((k === "width" || k === "height") && Number.isFinite(Number(v))) {
      if (!size) {
        const cur = layer.size ?? [4, 1, 2]
        size = [cur[0], cur[1], cur[2]]
      }
      if (k === "width") size[0] = Number(v)
      else size[2] = Number(v)
      patch.size = size
      changed = true
    }
  }
  return changed ? patch : null
}

/**
 * Clones `root` and writes `value` at `parts` while preserving existing arrays (and
 * initializing missing numeric-index containers as arrays rather than plain objects).
 */
export function writeNestedOptionPreservingArrays(
  root: Record<string, unknown>,
  parts: readonly string[],
  value: unknown,
): Record<string, unknown> {
  const nextRoot = structuredClone(root)
  if (parts.length === 0) return nextRoot
  let cur: Record<string, unknown> | unknown[] = nextRoot
  for (let i = 0; i < parts.length - 1; i += 1) {
    const seg = parts[i]!
    const nextSeg = parts[i + 1]!
    const wantArray = isArrayIndexSeg(nextSeg)
    if (Array.isArray(cur)) {
      const idx = isArrayIndexSeg(seg) ? Number(seg) : -1
      if (idx < 0) return nextRoot
      const existing = cur[idx]
      if (!existing || typeof existing !== "object" || (!wantArray && Array.isArray(existing))) {
        cur[idx] = wantArray ? [] : {}
      }
      cur = cur[idx] as Record<string, unknown> | unknown[]
    } else {
      const existing = cur[seg]
      if (!existing || typeof existing !== "object" || (!wantArray && Array.isArray(existing))) {
        cur[seg] = wantArray ? [] : {}
      }
      cur = cur[seg] as Record<string, unknown> | unknown[]
    }
  }
  const leaf = parts[parts.length - 1]!
  if (Array.isArray(cur)) {
    if (isArrayIndexSeg(leaf)) {
      cur[Number(leaf)] = value
    }
  } else {
    cur[leaf] = value
  }
  return nextRoot
}

/**
 * Applies a chart option write at `parts` and returns both the full updated chart option
 * object and the minimal delta, keeping `color`/`colors` and `series`/`seriesLabels` aliases
 * synchronized for `charts/wire.ts`.
 */
export function applyChartOptionWriteWithAliases(
  prevChart: PlainRec,
  parts: readonly string[],
  value: unknown,
): { nextChart: PlainRec; patchDelta: PlainRec } {
  const chartParts = parts[0] === "chart" && parts.length > 1 ? parts.slice(1) : parts
  const nextChart = writeNestedOptionPreservingArrays(prevChart, chartParts, value)
  const topKey = chartParts[0]!
  const patchDelta: PlainRec = { [topKey]: nextChart[topKey] }

  if (topKey === "color" && chartParts.length === 1 && "colors" in prevChart) {
    delete nextChart.colors
    patchDelta.colors = undefined
  }
  if (topKey === "series" && Array.isArray(prevChart.seriesLabels)) {
    const nextLabels = [...prevChart.seriesLabels]
    if (
      chartParts.length === 3 &&
      chartParts[2] === "name" &&
      isArrayIndexSeg(chartParts[1]!)
    ) {
      nextLabels[Number(chartParts[1])] = value
    } else if (chartParts.length === 1 && Array.isArray(value)) {
      for (let i = 0; i < value.length; i += 1) {
        const entry = value[i]
        if (isPlain(entry) && typeof entry.name === "string") {
          nextLabels[i] = entry.name
        }
      }
    }
    nextChart.seriesLabels = nextLabels
    patchDelta.seriesLabels = nextLabels
  }

  return { nextChart, patchDelta }
}

/**
 * Builds a complete `Partial<Omit<EditableLayer, "id">>` for `element:set_option(path, value)`
 * across `basic.*`, `text`/`content`, chart options (preserving arrays + color/seriesLabels),
 * kit options, and generic `widgetConfig` properties.
 */
export function buildExtendedLayerOptionPatch(
  layer: EditableLayer,
  path: ScriptOptionPath | undefined,
  value: unknown,
): Partial<Omit<EditableLayer, "id">> | null {
  const segs = normalizeOptionPath(path)
  if (segs.length === 0) return null

  if (segs.length === 1 && (segs[0] === "text" || segs[0] === "content")) {
    return buildLayerTextPatch(layer, String(value ?? ""))
  }

  if (segs.length === 1 && (segs[0] === "opacity" || segs[0] === "hidden" || segs[0] === "rotation")) {
    return buildBasicLayerPropPatch(layer, segs[0], value)
  }

  if (segs[0] === "basic") {
    if (segs.length === 1 && isPlain(value)) {
      return buildBasicLayerPropPatch(layer, value)
    }
    if (segs.length >= 2) {
      return buildBasicLayerPropPatch(layer, segs[1]!, value)
    }
  }

  if (layer.category === "map" && segs.length === 1) {
    const key = segs[0]
    if (
      key === "zoom" ||
      key === "center" ||
      key === "drill-path" ||
      key === "tile-mask-mode" ||
      key === "layers"
    ) {
      const prevWc = isPlain(layer.widgetConfig) ? (layer.widgetConfig as PlainRec) : {}
      let rootObj: PlainRec = {}
      if (typeof prevWc.content === "string" && prevWc.content.trim().startsWith("{")) {
        try {
          const parsed = JSON.parse(prevWc.content)
          if (isPlain(parsed)) rootObj = parsed
        } catch {
          rootObj = {}
        }
      }
      const env: PlainRec = isPlain(rootObj.__whaleMap2d)
        ? { ...(rootObj.__whaleMap2d as PlainRec) }
        : {}
      if (key === "zoom" && typeof value === "number" && Number.isFinite(value)) {
        env.zoom = Math.max(1, Math.min(18, value))
      } else if (key === "center" && Array.isArray(value) && value.length >= 2) {
        const lon = Number(value[0])
        const lat = Number(value[1])
        if (Number.isFinite(lon) && Number.isFinite(lat)) {
          env.center = [lon, lat]
        }
      } else if (key === "drill-path") {
        const code = Array.isArray(value) ? String(value[value.length - 1] ?? "100000") : String(value ?? "100000")
        env.activeAdcode = code.trim() || "100000"
        delete env.activeAdcodeName
      } else if (key === "tile-mask-mode" && typeof value === "string") {
        if (value === "full" || value === "dim-outside" || value === "clip-inside") {
          env.maskMode = value
        }
      } else if (key === "layers" && isPlain(value)) {
        const hidden = new Set(Array.isArray(env.hiddenGroups) ? env.hiddenGroups.map(String) : [])
        const mapKeys: Record<string, string> = {
          imagery: "imagery",
          windField: "wind-field",
          markers: "markers",
          flylines: "flylines",
          polylines: "polylines",
          shapes: "shapes",
          militaryPlots: "military-plots",
          heatmap: "heatmap",
          measure: "measure",
          pathAnims: "path-anims",
          elements: "elements",
        }
        for (const [k, groupId] of Object.entries(mapKeys)) {
          if (typeof value[k] === "boolean") {
            if (value[k]) hidden.delete(groupId)
            else hidden.add(groupId)
            if (k === "imagery") env.showImagery = value[k]
            if (k === "windField") env.windFieldEnabled = value[k]
          }
        }
        env.hiddenGroups = Array.from(hidden)
      }
      return {
        widgetConfig: {
          ...prevWc,
          content: JSON.stringify({ ...rootObj, __whaleMap2d: env }),
        } as EditableLayer["widgetConfig"],
      }
    }
  }

  if (layer.chart) {
    const prevChart = isPlain(layer.chart.data?.chart)
      ? (layer.chart.data!.chart as PlainRec)
      : {}
    const { nextChart } = applyChartOptionWriteWithAliases(prevChart, segs, value)
    return {
      chart: {
        ...layer.chart,
        data: {
          ...layer.chart.data,
          chart: nextChart,
        },
      },
    }
  }

  if (layer.kit) {
    const prevOpts = isPlain(layer.kit.source?.options)
      ? (layer.kit.source!.options as PlainRec)
      : {}
    const nextOpts = writeNestedOptionPreservingArrays(prevOpts, segs, value)
    return {
      kit: {
        ...layer.kit,
        source: {
          ...layer.kit.source,
          options: nextOpts,
        },
      },
    }
  }

  const prevCfg = isPlain(layer.widgetConfig) ? (layer.widgetConfig as PlainRec) : {}
  const nextCfg = writeNestedOptionPreservingArrays(prevCfg, segs, value)
  return {
    widgetConfig: nextCfg as EditableLayer["widgetConfig"],
  }
}

const MAX_READ_FILE_BYTES = 2 * 1024 * 1024

function decodeDataUriToBytes(rawUri: string): { mime: string; bytes: Uint8Array } | null {
  const match = /^data:([^,]*),(.*)$/is.exec(rawUri)
  if (!match) return null
  const header = match[1] ?? ""
  const body = match[2] ?? ""
  const isBase64 = /;base64$/i.test(header)
  const mime = header.split(";")[0]?.trim() || "application/octet-stream"
  if (isBase64 && typeof atob === "function") {
    const bin = atob(body)
    if (bin.length > MAX_READ_FILE_BYTES) {
      throw new Error(`文件体积超过 2 MiB 安全上限 (${bin.length} bytes)`)
    }
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i)
    }
    return { mime, bytes }
  }
  const decoded = decodeURIComponent(body)
  const bytes = new TextEncoder().encode(decoded)
  if (bytes.byteLength > MAX_READ_FILE_BYTES) {
    throw new Error(`文件体积超过 2 MiB 安全上限 (${bytes.byteLength} bytes)`)
  }
  return { mime, bytes }
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa !== "function") return ""
  let bin = ""
  const chunkSize = 0x8000
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length))
    bin += String.fromCharCode(...slice)
  }
  return btoa(bin)
}

/**
 * Reads a `File.default(...)` asset (inline `{ content }`, `data:` URI, or `http(s)` / relative URL)
 * as `"text"`, `"json"`, or `"dataUrl"`, shared by Edit, Preview, and Publish hosts.
 */
export async function readExtensionFileContent(
  file: unknown,
  filePath: string,
  format: "text" | "json" | "dataUrl",
): Promise<unknown> {
  if (isPlain(file) && typeof file.content === "string") {
    const text = file.content
    if (format === "json") {
      return text.trim() ? JSON.parse(text) : {}
    }
    if (format === "dataUrl") {
      const mime = typeof file.type === "string" && file.type ? file.type : "text/plain;charset=utf-8"
      const b64 = bytesToBase64(new TextEncoder().encode(text))
      return `data:${mime};base64,${b64}`
    }
    return text
  }

  const rawUrl = (
    filePath ||
    (typeof file === "string" ? file : "") ||
    (isPlain(file) && typeof file.url === "string" ? file.url : "") ||
    (isPlain(file) && typeof file.dataUrl === "string" ? file.dataUrl : "") ||
    (isPlain(file) && typeof file.path === "string" ? file.path : "")
  ).trim()

  if (!rawUrl) {
    return format === "json" ? {} : ""
  }

  if (/^data:/i.test(rawUrl)) {
    if (format === "dataUrl") return rawUrl
    const parsed = decodeDataUriToBytes(rawUrl)
    const text = parsed ? new TextDecoder("utf-8").decode(parsed.bytes) : ""
    if (format === "json") {
      return text.trim() ? JSON.parse(text) : {}
    }
    return text
  }

  if (typeof fetch !== "function") {
    return format === "json" ? {} : ""
  }

  let resolvedUrl: URL
  if (rawUrl.startsWith("/") && typeof window !== "undefined" && window.location?.href) {
    resolvedUrl = new URL(rawUrl, window.location.href)
  } else {
    resolvedUrl = new URL(rawUrl)
  }
  if (resolvedUrl.protocol !== "http:" && resolvedUrl.protocol !== "https:") {
    throw new Error(`仅支持读取 data: 或 http(s) 文件，当前协议被拦截: ${resolvedUrl.protocol}`)
  }

  const res = await fetch(resolvedUrl.toString())
  if (!res.ok) {
    throw new Error(`读取文件失败 (HTTP ${res.status}): ${rawUrl}`)
  }
  const buf = new Uint8Array(await res.arrayBuffer())
  if (buf.byteLength > MAX_READ_FILE_BYTES) {
    throw new Error(`文件体积超过 2 MiB 安全上限 (${buf.byteLength} bytes)`)
  }
  if (format === "dataUrl") {
    const mime = res.headers.get("content-type")?.split(";")[0]?.trim() || "application/octet-stream"
    return `data:${mime};base64,${bytesToBase64(buf)}`
  }
  const text = new TextDecoder("utf-8").decode(buf)
  if (format === "json") {
    return text.trim() ? JSON.parse(text) : {}
  }
  return text
}
