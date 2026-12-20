/**
 * Pure-TypeScript unified data-linkage, strict cross-source matching, selection transfer propagation,
 * and linked image resolution engine (ZERO React/DOM imports — safe for publish `charts.js`).
 */

import type { DataSourceDef } from "@/lib/api"
import type { EditableLayer } from "@/lib/editorTypes"

export type PolicyListMode = "all" | "include" | "exclude"

export type UnifiedLinkagePolicy = {
  broadcastEnabled: boolean
  receiveEnabled: boolean
  broadcastMode: PolicyListMode
  broadcastTargetIds: string[]
  receiveMode: PolicyListMode
  receiveSourceIds: string[]
  matchMode: "auto" | "sameSource" | "crossSource"
  bindingMap?: Record<string, string>
}

export type UnifiedSelectionPolicy = {
  selectionOut: boolean
  selectionIn: boolean
  mode: PolicyListMode
  elements: string[]
  selectionFields: string[]
  relationshipField?: string
  linkageValues: string[]
}

export type UniversalLinkageSelection = {
  sourceLayerId: string
  sourceMode?: "local" | "public"
  publicSourceId?: string
  categoryField?: string
  categoryValue: string
}

export type SelectionTransferEntry = {
  sourceLayerId: string
  selection: Record<string, unknown> | null
  fieldName?: string
  value?: string
}

export type PropagatedSelectionResult = {
  tabIndexByLayerId: Map<string, number>
  activeRowIndexByLayerId: Map<string, number | null>
  activeKeyByLayerId: Map<string, string | null>
  selectionTransferByLayerId: Map<string, Record<string, unknown> | undefined>
  mapFocusQueryByLayerId: Map<string, string | null>
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function toStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value
    .map((item) => {
      if (typeof item === "string") return item.trim()
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>
        const raw = rec.id ?? rec.uid ?? rec.value ?? rec.name ?? rec.alias
        return typeof raw === "string" ? raw.trim() : ""
      }
      return ""
    })
    .filter(Boolean)
}

function normalizeListMode(raw: unknown): PolicyListMode {
  const s = typeof raw === "string" ? raw.trim().toLowerCase() : ""
  if (s === "whitelist" || s === "include") return "include"
  if (s === "blacklist" || s === "exclude") return "exclude"
  return "all"
}

function getKitOpts(layer: EditableLayer | undefined): Record<string, unknown> {
  return asRecord(layer?.kit?.source?.options) ?? asRecord((layer?.kit as Record<string, unknown> | undefined)?.options) ?? {}
}

/**
 * Unified reader for linkage policy across Charts (`chart.data.linkage`),
 * Kits (`kit.source.options["linkage-*"]`), and Native Widgets (`widgetConfig.linkage*`).
 */
export function readLayerLinkagePolicy(layer: EditableLayer | undefined): UnifiedLinkagePolicy {
  if (!layer) {
    return {
      broadcastEnabled: true,
      receiveEnabled: true,
      broadcastMode: "all",
      broadcastTargetIds: [],
      receiveMode: "all",
      receiveSourceIds: [],
      matchMode: "auto",
    }
  }
  const chartLinkage = asRecord(asRecord(layer.chart?.data)?.linkage)
  const kitOpts = getKitOpts(layer)
  const wc = layer.widgetConfig

  if (chartLinkage && Object.keys(chartLinkage).length > 0) {
    return {
      broadcastEnabled: chartLinkage.broadcastEnabled !== false,
      receiveEnabled: chartLinkage.receiveEnabled !== false,
      broadcastMode: normalizeListMode(chartLinkage.broadcastMode),
      broadcastTargetIds: toStringList(chartLinkage.broadcastTargetIds),
      receiveMode: normalizeListMode(chartLinkage.receiveMode),
      receiveSourceIds: toStringList(chartLinkage.receiveSourceIds),
      matchMode:
        chartLinkage.matchMode === "sameSource" || chartLinkage.matchMode === "crossSource"
          ? chartLinkage.matchMode
          : "auto",
      bindingMap: asRecord(chartLinkage.bindingMap) as Record<string, string> | undefined,
    }
  }

  const kitHasLinkage =
    "linkage-out" in kitOpts
    || "linkage-in" in kitOpts
    || "linkage-mode" in kitOpts
    || "linkage-elements" in kitOpts
  if (kitHasLinkage) {
    const mode = normalizeListMode(kitOpts["linkage-mode"])
    const elements = toStringList(kitOpts["linkage-elements"])
    return {
      broadcastEnabled: Boolean(kitOpts["linkage-out"]),
      receiveEnabled: Boolean(kitOpts["linkage-in"]),
      broadcastMode: kitOpts["linkage-advanced"] === false ? "all" : mode,
      broadcastTargetIds: elements,
      receiveMode: kitOpts["linkage-advanced"] === false ? "all" : mode,
      receiveSourceIds: elements,
      matchMode: "auto",
    }
  }

  const wcMode = wc?.linkageAdvanced === false ? "all" : normalizeListMode(wc?.linkageMode)
  const wcElements = toStringList(wc?.linkageElements)
  return {
    broadcastEnabled: wc?.linkageOut !== undefined ? Boolean(wc.linkageOut) : false,
    receiveEnabled: wc?.linkageIn !== undefined ? Boolean(wc.linkageIn) : false,
    broadcastMode: wcMode,
    broadcastTargetIds: wcElements,
    receiveMode: wcMode,
    receiveSourceIds: wcElements,
    matchMode: "auto",
  }
}

/**
 * Unified reader for selection-transfer policy across Kits (`selection-*`) and Native Widgets (`widgetConfig.selection*`).
 */
export function readLayerSelectionPolicy(layer: EditableLayer | undefined): UnifiedSelectionPolicy {
  if (!layer) {
    return {
      selectionOut: false,
      selectionIn: false,
      mode: "all",
      elements: [],
      selectionFields: [],
      linkageValues: [],
    }
  }
  const kitOpts = getKitOpts(layer)
  const wc = layer.widgetConfig
  const hasKitSelection =
    "selection-out" in kitOpts
    || "selection-in" in kitOpts
    || "selection-mode" in kitOpts
    || "selection-elements" in kitOpts
    || "pass-selection" in kitOpts
    || "receive-selection" in kitOpts

  const selectionOut = hasKitSelection
    ? Boolean(kitOpts["selection-out"] ?? kitOpts["pass-selection"] ?? wc?.selectionOut)
    : Boolean(wc?.selectionOut)
  const selectionIn = hasKitSelection
    ? Boolean(kitOpts["selection-in"] ?? kitOpts["receive-selection"] ?? wc?.selectionIn)
    : Boolean(wc?.selectionIn)
  const advanced = hasKitSelection
    ? kitOpts["selection-advanced"] !== false
    : wc?.selectionAdvanced !== false
  const mode = advanced
    ? normalizeListMode(kitOpts["selection-mode"] ?? wc?.selectionMode)
    : "all"
  const elements = toStringList(kitOpts["selection-elements"] ?? wc?.selectionElements)
  const selectionFields = [
    ...toStringList(wc?.selectionFields),
    ...toStringList(kitOpts["selection-fields"]),
    ...toStringList(kitOpts["select-field"]),
  ]
  const rawRel = kitOpts["relationship-field"] ?? wc?.linkageField
  const relationshipField =
    typeof rawRel === "string" && rawRel.trim()
      ? rawRel.trim()
      : Array.isArray(rawRel) && typeof rawRel[0] === "string"
        ? rawRel[0].trim()
        : asRecord(Array.isArray(rawRel) ? rawRel[0] : rawRel)?.uid
          ? String(asRecord(Array.isArray(rawRel) ? rawRel[0] : rawRel)?.uid)
          : undefined
  const linkageValues = toStringList(kitOpts["linkage-values"] ?? kitOpts["panel-button-name"])
  return {
    selectionOut,
    selectionIn,
    mode,
    elements: Array.from(new Set(elements)),
    selectionFields: Array.from(new Set(selectionFields)),
    ...(relationshipField ? { relationshipField } : {}),
    linkageValues,
  }
}

export function isLinkagePairAllowed(
  sourceLayer: EditableLayer | undefined,
  targetLayer: EditableLayer,
  selectionsSourceId: string,
): boolean {
  if (selectionsSourceId === targetLayer.id) return false
  const sourcePolicy = readLayerLinkagePolicy(sourceLayer)
  const targetPolicy = readLayerLinkagePolicy(targetLayer)
  if (sourceLayer && !sourcePolicy.broadcastEnabled) return false
  if (sourcePolicy.broadcastMode === "include" && !sourcePolicy.broadcastTargetIds.includes(targetLayer.id)) {
    return false
  }
  if (sourcePolicy.broadcastMode === "exclude" && sourcePolicy.broadcastTargetIds.includes(targetLayer.id)) {
    return false
  }
  if (targetPolicy.receiveMode === "include" && !targetPolicy.receiveSourceIds.includes(selectionsSourceId)) {
    return false
  }
  if (targetPolicy.receiveMode === "exclude" && targetPolicy.receiveSourceIds.includes(selectionsSourceId)) {
    return false
  }
  return true
}

export function isSelectionPairAllowed(
  sourceLayer: EditableLayer,
  targetLayer: EditableLayer,
): boolean {
  if (sourceLayer.id === targetLayer.id) return false
  const sourcePolicy = readLayerSelectionPolicy(sourceLayer)
  const targetPolicy = readLayerSelectionPolicy(targetLayer)
  if (!targetPolicy.selectionIn) return false
  if (sourcePolicy.mode === "include" && !sourcePolicy.elements.includes(targetLayer.id)) {
    return false
  }
  if (sourcePolicy.mode === "exclude" && sourcePolicy.elements.includes(targetLayer.id)) {
    return false
  }
  if (targetPolicy.mode === "include" && !targetPolicy.elements.includes(sourceLayer.id)) {
    return false
  }
  if (targetPolicy.mode === "exclude" && targetPolicy.elements.includes(sourceLayer.id)) {
    return false
  }
  return true
}

/**
 * Universal data-linkage row filter.
 * Enforces ShanHaiBi `ys0ky2`:
 * - Same-source linkage matches on `categoryField` or `targetCategoryCol`.
 * - **Cross-source linkage requires matching field name (`Object.hasOwn(row, sel.categoryField)`)
 *   or an explicit `bindingMap` entry** — never silently falling back to an unrelated column.
 */
export function evaluateUniversalLinkage<T extends Record<string, unknown>>(
  targetLayer: EditableLayer,
  sourceRows: readonly T[],
  selections: readonly UniversalLinkageSelection[],
  allLayers: readonly EditableLayer[],
  targetMeta?: {
    sourceMode?: "local" | "public"
    publicSourceId?: string
    targetCategoryCol?: string
  },
): { rows: T[]; linkedIndices: number[] } {
  const linkage = readLayerLinkagePolicy(targetLayer)
  if (!linkage.receiveEnabled || selections.length === 0) {
    return { rows: [...sourceRows], linkedIndices: sourceRows.map((_, i) => i) }
  }

  const targetSourceMode = targetMeta?.sourceMode ?? "local"
  const targetPublicSourceId = targetMeta?.publicSourceId
  const targetCategoryCol = targetMeta?.targetCategoryCol ?? targetLayer.widgetConfig?.linkageField ?? "name"

  const matchingSelections = selections.filter((sel) => {
    const sourceLayer = allLayers.find((l) => l.id === sel.sourceLayerId)
    return isLinkagePairAllowed(sourceLayer, targetLayer, sel.sourceLayerId)
  })
  if (matchingSelections.length === 0) {
    return { rows: [...sourceRows], linkedIndices: sourceRows.map((_, i) => i) }
  }

  const indexed = sourceRows.map((row, index) => ({ row, index }))
  const filtered = indexed.filter(({ row }) =>
    matchingSelections.every((sel) => {
      const sameSource =
        sel.sourceMode === "public"
        && targetSourceMode === "public"
        && Boolean(sel.publicSourceId)
        && sel.publicSourceId === targetPublicSourceId

      const boundTargetCol = linkage.bindingMap && sel.categoryField
        ? linkage.bindingMap[sel.categoryField]
        : undefined
      if (boundTargetCol && Object.prototype.hasOwnProperty.call(row, boundTargetCol)) {
        return String(row[boundTargetCol] ?? "") === sel.categoryValue
      }

      if (sameSource && linkage.matchMode !== "crossSource") {
        if (sel.categoryField && Object.prototype.hasOwnProperty.call(row, sel.categoryField)) {
          return String(row[sel.categoryField] ?? "") === sel.categoryValue
        }
        return String(row[targetCategoryCol] ?? row.name ?? "") === sel.categoryValue
      }

      // Strict cross-source matching: only match on identical field name.
      if (sel.categoryField && Object.prototype.hasOwnProperty.call(row, sel.categoryField)) {
        return String(row[sel.categoryField] ?? "") === sel.categoryValue
      }
      return false
    }),
  )

  return {
    rows: filtered.map((item) => item.row),
    linkedIndices: filtered.map((item) => item.index),
  }
}

function getLayerTableRows(
  layer: EditableLayer,
  dataSources?: readonly DataSourceDef[],
  resolvedTablesBySourceId?: ReadonlyMap<string, ReadonlyArray<{ id?: string; rows: Record<string, unknown>[] }>>,
): Record<string, unknown>[] {
  const kitSource = layer.kit?.source
  const kitOpts = getKitOpts(layer)
  const pubId =
    (typeof (layer.kit as unknown as Record<string, unknown> | undefined)?.publicSourceId === "string"
      ? String((layer.kit as unknown as Record<string, unknown>).publicSourceId)
      : "")
    || (typeof kitOpts.__dt_public_source_id === "string" ? kitOpts.__dt_public_source_id : "")
    || layer.widgetConfig?.dataFilterTableId
    || ""
  if (pubId) {
    const resolved = resolvedTablesBySourceId?.get(pubId)
    if (resolved && resolved.length > 0 && resolved[0]?.rows) {
      return resolved[0].rows
    }
    const ds = dataSources?.find((d) => d.id === pubId || d.name === pubId)
    if (ds?.tables?.[0]?.rows) {
      return ds.tables[0].rows as Record<string, unknown>[]
    }
  }
  const pd = asRecord(kitSource?.privateData)
  const pdRows = Array.isArray(pd?.rows) ? pd.rows : Array.isArray(pd?.data) ? pd.data : undefined
  if (pdRows && pdRows.length > 0) {
    return pdRows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
  }
  const rawData = asRecord(kitSource?.data)
  if (Array.isArray(rawData?.rows) && rawData.rows.length > 0) {
    return rawData.rows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
  }
  if (Array.isArray(layer.widgetConfig?.textRows) && Array.isArray(layer.widgetConfig?.textColumns)) {
    const cols = layer.widgetConfig.textColumns
    return layer.widgetConfig.textRows.map((cells) => {
      const obj: Record<string, unknown> = {}
      cols.forEach((col, i) => {
        obj[col] = cells[i] ?? ""
      })
      return obj
    })
  }
  return []
}

function getTabCandidateLabels(layer: EditableLayer): string[] {
  const opts = getKitOpts(layer)
  const explicitLinkageValues = toStringList(opts["linkage-values"])
  if (explicitLinkageValues.length > 0) return explicitLinkageValues
  const buttonNames = opts["panel-button-name"] ?? opts["tabs-name-option"] ?? opts.tabs
  if (Array.isArray(buttonNames) && buttonNames.length > 0) {
    return buttonNames.map((entry, idx) => {
      if (typeof entry === "string") return entry.trim()
      const rec = asRecord(entry)
      return String(rec?.label ?? rec?.name ?? rec?.title ?? `标签${idx + 1}`).trim()
    })
  }
  const widgets = layer.kit?.source?.widgets
  if (Array.isArray(widgets) && widgets.length > 0) {
    return widgets.map((w, idx) => String(w.name ?? `标签${idx + 1}`).trim())
  }
  return []
}

/**
 * Propagates selection transfer from `sourceLayer` (e.g., Dropdown, Menu, or Lua `applySelection` /
 * `withdrawSelection` on an intermediate component) to all eligible receiving components:
 * - `widget.group.panel-tab` / `widget.group.tab` -> switches active tab index
 * - `widget.basic.table-v2` / `table-v3` / `list` -> selects/clears matching row index
 * - `widget.group.buttons-v2` -> highlights/clears active button key
 * - 2D/3D Map (`category === "map"`) -> sets/clears focus query
 */
export function propagateSelectionTransfer(params: {
  sourceLayer: EditableLayer
  selection: Record<string, unknown> | null
  allLayers: readonly EditableLayer[]
  dataSources?: readonly DataSourceDef[]
  resolvedTablesBySourceId?: ReadonlyMap<string, ReadonlyArray<{ id?: string; rows: Record<string, unknown>[] }>>
  forceAllowOutgoing?: boolean
}): PropagatedSelectionResult {
  const result: PropagatedSelectionResult = {
    tabIndexByLayerId: new Map(),
    activeRowIndexByLayerId: new Map(),
    activeKeyByLayerId: new Map(),
    selectionTransferByLayerId: new Map(),
    mapFocusQueryByLayerId: new Map(),
  }

  const srcPolicy = readLayerSelectionPolicy(params.sourceLayer)
  if (!params.forceAllowOutgoing && !srcPolicy.selectionOut) {
    return result
  }

  const selection = params.selection
  const entries = selection ? Object.entries(selection).filter(([, v]) => v !== undefined && v !== null) : []
  const primaryValue = entries.length > 0 ? String(entries[0]![1]).trim() : ""

  for (const target of params.allLayers) {
    if (!isSelectionPairAllowed(params.sourceLayer, target)) continue

    if (!selection || entries.length === 0) {
      result.selectionTransferByLayerId.set(target.id, undefined)
      result.activeRowIndexByLayerId.set(target.id, null)
      result.activeKeyByLayerId.set(target.id, null)
      if (target.category === "map") {
        result.mapFocusQueryByLayerId.set(target.id, null)
      }
      continue
    }

    result.selectionTransferByLayerId.set(target.id, selection)
    const widgetType = target.kit?.widgetType ?? target.kit?.source?.type ?? ""
    const targetPolicy = readLayerSelectionPolicy(target)

    // 1. Switchable Group Panel (`可切换分组面板`)
    if (widgetType === "widget.group.panel-tab" || widgetType === "widget.group.tab" || target.presetId === "control-tabs") {
      const candidates = getTabCandidateLabels(target)
      const desiredVal =
        targetPolicy.relationshipField && Object.prototype.hasOwnProperty.call(selection, targetPolicy.relationshipField)
          ? String(selection[targetPolicy.relationshipField] ?? "").trim()
          : primaryValue
      const matchedIdx = candidates.findIndex(
        (label) => label === desiredVal || label.toLowerCase() === desiredVal.toLowerCase(),
      )
      if (matchedIdx >= 0) {
        result.tabIndexByLayerId.set(target.id, matchedIdx)
      }
      continue
    }

    // 2. Data Table / List row selection
    if (
      widgetType.includes("table")
      || widgetType.includes("list")
      || target.presetId === "text-table"
      || target.presetId === "control-list"
    ) {
      const rows = getLayerTableRows(target, params.dataSources, params.resolvedTablesBySourceId)
      const matchedRowIdx = rows.findIndex((row) =>
        entries.every(([field, val]) => {
          if (Object.prototype.hasOwnProperty.call(row, field)) {
            return String(row[field] ?? "") === String(val)
          }
          // Fallback to target's configured selection field when key differs
          if (targetPolicy.selectionFields.length > 0) {
            return targetPolicy.selectionFields.some(
              (sf) => Object.prototype.hasOwnProperty.call(row, sf) && String(row[sf] ?? "") === String(val),
            )
          }
          return false
        }),
      )
      result.activeRowIndexByLayerId.set(target.id, matchedRowIdx >= 0 ? matchedRowIdx : null)
      continue
    }

    // 3. Menu / Buttons highlight
    if (widgetType === "widget.group.buttons-v2" || widgetType === "widget.group.buttons") {
      result.activeKeyByLayerId.set(target.id, primaryValue || null)
      continue
    }

    // 4. 2D/3D Map focus
    if (target.category === "map" && primaryValue) {
      result.mapFocusQueryByLayerId.set(target.id, primaryValue)
    }
  }

  return result
}

const IMAGE_URL_COLUMN_RE = /(?:url|img|image|src|pic|photo|icon|图片|封面|图标)/i

/**
 * Resolves a linked image layer (`layer.media` or `widget.basic.image`) by filtering its bound table
 * rows against `linkageSelections` (supports `qtgqtt` map click/drill -> image swap).
 */
export function resolveLinkedImageLayer(
  layer: EditableLayer,
  selections: readonly UniversalLinkageSelection[],
  allLayers: readonly EditableLayer[],
  dataSources?: readonly DataSourceDef[],
  resolvedTablesBySourceId?: ReadonlyMap<string, ReadonlyArray<{ id?: string; rows: Record<string, unknown>[] }>>,
): EditableLayer {
  const widgetType = layer.kit?.widgetType ?? layer.kit?.source?.type ?? ""
  const isImageLayer =
    layer.category === "media"
    || Boolean(layer.media)
    || widgetType.includes("image")
    || widgetType.includes("picture")
  if (!isImageLayer || selections.length === 0) return layer

  const policy = readLayerLinkagePolicy(layer)
  if (!policy.receiveEnabled) return layer

  const rows = getLayerTableRows(layer, dataSources, resolvedTablesBySourceId)
  if (rows.length === 0) return layer

  const kitOpts = getKitOpts(layer)
  const pubId =
    (typeof (layer.kit as unknown as Record<string, unknown> | undefined)?.publicSourceId === "string"
      ? String((layer.kit as unknown as Record<string, unknown>).publicSourceId)
      : "")
    || (typeof kitOpts.__dt_public_source_id === "string" ? kitOpts.__dt_public_source_id : "")
    || layer.widgetConfig?.dataFilterTableId
    || ""

  const { rows: matchedRows } = evaluateUniversalLinkage(
    layer,
    rows,
    selections,
    allLayers,
    {
      sourceMode: pubId ? "public" : "local",
      publicSourceId: pubId || undefined,
      targetCategoryCol: layer.widgetConfig?.linkageField,
    },
  )
  const hitRow = matchedRows[0]
  if (!hitRow) return layer

  const explicitField = layer.widgetConfig?.linkageField
  let urlCandidate: string | undefined
  for (const [k, v] of Object.entries(hitRow)) {
    if (k === explicitField) continue
    if (typeof v === "string" && IMAGE_URL_COLUMN_RE.test(k) && v.trim()) {
      urlCandidate = v.trim()
      break
    }
  }
  if (!urlCandidate) {
    for (const v of Object.values(hitRow)) {
      if (typeof v === "string" && /^(https?:\/\/|\/|data:image\/)/i.test(v.trim())) {
        urlCandidate = v.trim()
        break
      }
    }
  }
  if (!urlCandidate) return layer

  return {
    ...layer,
    ...(layer.media ? { media: { ...layer.media, srcs: [urlCandidate], selectedSrc: urlCandidate } } : {}),
    widgetConfig: {
      ...layer.widgetConfig,
      value: urlCandidate,
      content: urlCandidate,
    },
    ...(layer.kit?.source
      ? {
          kit: {
            ...layer.kit,
            source: {
              ...layer.kit.source,
              options: {
                ...asRecord(layer.kit.source.options),
                "background-image": urlCandidate,
                "image-url": urlCandidate,
                url: urlCandidate,
              },
            },
          },
        }
      : {}),
  }
}
