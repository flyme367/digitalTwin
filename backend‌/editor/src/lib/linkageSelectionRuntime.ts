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
  tabIndexByLayerId: Map<string, number | null>
  activeRowIndexByLayerId: Map<string, number | null>
  activeKeyByLayerId: Map<string, string | null>
  selectionTransferByLayerId: Map<string, Record<string, unknown> | undefined>
  mapFocusQueryByLayerId: Map<string, string | null>
  chartHighlightIndicesByLayerId: Map<string, number[] | null>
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
      receiveEnabled: Boolean(chartLinkage.receiveEnabled),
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
  const chartData = asRecord(layer.chart?.data)
  const chartSelectionPass = asRecord(chartData?.selectionPass)
  const hasChartSelection = Boolean(chartData && chartSelectionPass && Object.keys(chartSelectionPass).length > 0)
  const hasKitSelection =
    "selection-out" in kitOpts
    || "selection-in" in kitOpts
    || "selection-mode" in kitOpts
    || "selection-elements" in kitOpts
    || "pass-selection" in kitOpts
    || "receive-selection" in kitOpts

  const selectionOut = hasKitSelection
    ? Boolean(kitOpts["selection-out"] ?? kitOpts["pass-selection"] ?? wc?.selectionOut)
    : hasChartSelection
      ? Boolean(chartSelectionPass?.selectionOut ?? chartSelectionPass?.enabled ?? wc?.selectionOut)
      : Boolean(wc?.selectionOut)
  const selectionIn = hasKitSelection
    ? Boolean(kitOpts["selection-in"] ?? kitOpts["receive-selection"] ?? wc?.selectionIn)
    : hasChartSelection
      ? Boolean(chartSelectionPass?.selectionIn ?? chartSelectionPass?.enabled ?? wc?.selectionIn)
      : Boolean(wc?.selectionIn)
  const advanced = hasKitSelection
    ? kitOpts["selection-advanced"] !== false
    : wc?.selectionAdvanced !== false
  const mode = advanced
    ? normalizeListMode(kitOpts["selection-mode"] ?? chartSelectionPass?.mode ?? wc?.selectionMode)
    : "all"
  const elements = [
    ...toStringList(kitOpts["selection-elements"]),
    ...toStringList(chartSelectionPass?.elements),
    ...toStringList(wc?.selectionElements),
  ]
  const selectionFields = [
    ...toStringList(wc?.selectionFields),
    ...toStringList(kitOpts["selection-fields"]),
    ...toStringList(kitOpts["select-field"]),
    ...toStringList(chartSelectionPass?.selectionFields),
    ...(typeof chartSelectionPass?.field === "string" && chartSelectionPass.field.trim()
      ? [chartSelectionPass.field.trim()]
      : []),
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
  resolvedTablesBySourceId?: ReadonlyMap<string, ReadonlyArray<{ id?: string; name?: string; rows: Record<string, unknown>[] }>>,
): Record<string, unknown>[] {
  const kitSource = layer.kit?.source
  const kitOpts = getKitOpts(layer)
  const chartData = asRecord(layer.chart?.data)
  const pubId =
    (typeof (layer.kit as unknown as Record<string, unknown> | undefined)?.publicSourceId === "string"
      ? String((layer.kit as unknown as Record<string, unknown>).publicSourceId)
      : "")
    || (typeof kitOpts.__dt_public_source_id === "string" ? kitOpts.__dt_public_source_id : "")
    || layer.widgetConfig?.dataBinding?.sourceId
    || (typeof chartData?.publicSourceId === "string" ? chartData.publicSourceId : "")
    || layer.widgetConfig?.dataFilterSourceId
    || layer.widgetConfig?.dataFilterTableId
    || ""
  const pubTableId =
    (typeof kitOpts.__dt_public_table_id === "string" ? kitOpts.__dt_public_table_id : "")
    || layer.widgetConfig?.dataBinding?.tableId
    || (typeof chartData?.publicTableId === "string" ? chartData.publicTableId : "")
    || (layer.widgetConfig?.dataFilterSourceId ? layer.widgetConfig?.dataFilterTableId : "")
    || ""
  if (pubId) {
    const resolved = resolvedTablesBySourceId?.get(pubId)
    if (resolved && resolved.length > 0) {
      const matched = pubTableId
        ? resolved.find((t) => t.id === pubTableId || t.name === pubTableId)
        : resolved[0]
      if (matched?.rows) return matched.rows
      if (pubTableId && resolved.length > 1) return []
    }
    const ds = dataSources?.find((d) => d.id === pubId || d.name === pubId)
    if (ds?.tables && ds.tables.length > 0) {
      const matched = pubTableId
        ? ds.tables.find((t) => t.id === pubTableId || t.name === pubTableId)
        : ds.tables[0]
      if (matched?.rows) return matched.rows as Record<string, unknown>[]
      if (pubTableId && ds.tables.length > 1) return []
    }
  }
  const wcRows = layer.widgetConfig?.textRows
  const wcCols = layer.widgetConfig?.textColumns
  if (Array.isArray(wcRows) && wcRows.length > 0 && Array.isArray(wcCols) && wcCols.length > 0) {
    return wcRows.map((cells) => {
      const row: Record<string, unknown> = {}
      wcCols.forEach((col, i) => {
        row[col] = cells[i] ?? ""
      })
      return row
    })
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
  const wcOptions = layer.widgetConfig?.options
  if (Array.isArray(wcOptions) && wcOptions.length > 0) {
    return wcOptions.map((opt) => String(opt ?? "").trim()).filter(Boolean)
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
    chartHighlightIndicesByLayerId: new Map(),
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
      result.tabIndexByLayerId.set(target.id, null)
      if (target.category === "map") {
        result.mapFocusQueryByLayerId.set(target.id, null)
      }
      if (target.chart) {
        result.chartHighlightIndicesByLayerId.set(target.id, null)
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

    // 2. Data Table / List / Dropdown row selection
    if (
      widgetType.includes("table")
      || widgetType.includes("list")
      || widgetType.includes("dropdown")
      || target.presetId === "text-table"
      || target.presetId === "text-table-index"
      || target.presetId === "control-list"
      || target.presetId === "control-dropdown"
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
      if (widgetType.includes("dropdown") || target.presetId === "control-dropdown") {
        result.activeKeyByLayerId.set(target.id, primaryValue || null)
      }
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
      continue
    }

    // 5. Chart visual highlight without filtering rows (`DEF-BOARD-17`)
    if (target.chart) {
      const chartData = asRecord(target.chart.data)
      const chartBindings = asRecord(chartData?.bindings)
      const dimCol = typeof chartBindings?.dimension === "string" ? chartBindings.dimension : undefined
      const chartRows = Array.isArray(chartData?.rows)
        ? chartData.rows.filter((r): r is Record<string, unknown> => Boolean(r && typeof r === "object"))
        : getLayerTableRows(target, params.dataSources, params.resolvedTablesBySourceId)
      const matchedIndices: number[] = []
      chartRows.forEach((row, rowIdx) => {
        const hit = entries.some(([field, val]) => {
          const valStr = String(val)
          if (Object.prototype.hasOwnProperty.call(row, field)) {
            return String(row[field] ?? "") === valStr
          }
          if (targetPolicy.selectionFields.length > 0) {
            return targetPolicy.selectionFields.some(
              (sf) => Object.prototype.hasOwnProperty.call(row, sf) && String(row[sf] ?? "") === valStr,
            )
          }
          if (dimCol && Object.prototype.hasOwnProperty.call(row, dimCol)) {
            return String(row[dimCol] ?? "") === valStr
          }
          return String(row.name ?? row.label ?? "") === valStr
        })
        if (hit) matchedIndices.push(rowIdx)
      })
      result.chartHighlightIndicesByLayerId.set(
        target.id,
        matchedIndices.length > 0 ? matchedIndices : null,
      )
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

/**
 * Applies universal data-linkage row filtering to non-chart/non-map layers (`text-table`,
 * `text-metric`, `text-single`, Kit lists/tables) when `linkageIn` / `linkage-in` is enabled (`DEF-BOARD-16`).
 */
export function filterNonChartRowsByLinkage<T extends Record<string, unknown>>(
  layer: EditableLayer,
  rows: readonly T[],
  selections: readonly UniversalLinkageSelection[],
  allLayers: readonly EditableLayer[],
): { rows: T[]; applied: boolean } {
  if (selections.length === 0 || rows.length === 0) {
    return { rows: [...rows], applied: false }
  }
  const policy = readLayerLinkagePolicy(layer)
  if (!policy.receiveEnabled) {
    return { rows: [...rows], applied: false }
  }
  const kitOpts = getKitOpts(layer)
  const pubId =
    (typeof (layer.kit as unknown as Record<string, unknown> | undefined)?.publicSourceId === "string"
      ? String((layer.kit as unknown as Record<string, unknown>).publicSourceId)
      : "")
    || (typeof kitOpts.__dt_public_source_id === "string" ? kitOpts.__dt_public_source_id : "")
    || layer.widgetConfig?.dataBinding?.sourceId
    || layer.widgetConfig?.fieldMappings?.find((m) => m.sourceId)?.sourceId
    || ""
  const { rows: filtered } = evaluateUniversalLinkage(layer, rows, selections, allLayers, {
    sourceMode: pubId ? "public" : "local",
    publicSourceId: pubId || undefined,
    targetCategoryCol: layer.widgetConfig?.linkageField,
  })
  return { rows: filtered, applied: true }
}

/**
 * Filters static `textRows` on native `text-table` / `text-table-index` layers when `linkageIn` is enabled
 * without a `dataBinding` (`DEF-BOARD-16`).
 */
export function resolveLinkedTableLayer(
  layer: EditableLayer,
  selections: readonly UniversalLinkageSelection[],
  allLayers: readonly EditableLayer[],
): EditableLayer {
  if (selections.length === 0) return layer
  const wc = layer.widgetConfig
  if (!wc?.linkageIn || wc.dataBinding?.sourceId) return layer
  if (!Array.isArray(wc.textRows) || !Array.isArray(wc.textColumns) || wc.textColumns.length === 0) {
    return layer
  }
  const cols = wc.textColumns
  const objs = wc.textRows.map((cells, idx) => {
    const obj: Record<string, unknown> = { __idx: idx }
    cols.forEach((c, i) => {
      obj[c] = cells[i] ?? ""
    })
    return obj
  })
  const { rows: kept, applied } = filterNonChartRowsByLinkage(layer, objs, selections, allLayers)
  if (!applied) return layer
  const keptIndices = new Set(kept.map((r) => Number(r.__idx)))
  const nextTextRows = wc.textRows.filter((_, idx) => keptIndices.has(idx))
  return {
    ...layer,
    widgetConfig: {
      ...wc,
      textRows: nextTextRows,
    },
  }
}

/**
 * Matches a selection-transfer `activeKey` (label, key, or value) — falling back to
 * `activeRowIndex` when `activeKey` does not match an item — for `widget.group.buttons-v2`,
 * `widget.group.buttons`, dropdowns, tabs, and generic control layers.
 */
export function resolveSelectionActiveIndexForLayer(
  layer: EditableLayer,
  activeKey: string | number | null | undefined,
  activeRowIndex?: number | null,
): number {
  const controlItems = layer.control?.items ?? []
  const opts = getKitOpts(layer)
  const wcOptions = Array.isArray(layer.widgetConfig?.options) ? layer.widgetConfig.options : []
  const itemCount = controlItems.length > 0 ? controlItems.length : wcOptions.length

  if (activeKey !== undefined && activeKey !== null) {
    const keyStr = String(activeKey).trim()
    if (keyStr) {
      const keyLower = keyStr.toLowerCase()
      // 1. Direct control item label match (exact then case-insensitive)
      let idx = controlItems.findIndex((item) => item.label === keyStr)
      if (idx < 0) {
        idx = controlItems.findIndex((item) => item.label.trim().toLowerCase() === keyLower)
      }
      // 2. Kit `last-button-list` / `buttons-data` key/value/label/name match (`buttons-v2`)
      if (idx < 0) {
        for (const listKey of ["last-button-list", "buttons-data"] as const) {
          const rawList = Array.isArray(opts[listKey]) ? opts[listKey] : []
          const listIdx = rawList.findIndex((entry) => {
            if (typeof entry === "string") {
              return entry.trim() === keyStr || entry.trim().toLowerCase() === keyLower
            }
            const rec = asRecord(entry)
            if (!rec) return false
            return [rec.key, rec.value, rec.label, rec.name].some(
              (cand) =>
                cand !== undefined &&
                cand !== null &&
                (String(cand).trim() === keyStr || String(cand).trim().toLowerCase() === keyLower),
            )
          })
          if (listIdx >= 0) {
            idx = listIdx
            break
          }
        }
      }
      // 3. WidgetConfig string options fallback
      if (idx < 0 && wcOptions.length > 0) {
        idx = wcOptions.findIndex((opt) => {
          const s = String(opt ?? "").trim()
          return s === keyStr || s.toLowerCase() === keyLower
        })
      }
      if (idx >= 0) {
        return itemCount > 0 ? Math.max(0, Math.min(idx, itemCount - 1)) : idx
      }
    }
  }

  if (typeof activeRowIndex === "number" && Number.isFinite(activeRowIndex) && activeRowIndex >= 0) {
    const floored = Math.floor(activeRowIndex)
    return itemCount > 0 ? Math.max(0, Math.min(floored, itemCount - 1)) : floored
  }

  return -1
}

/**
 * Builds the `EditableLayer` patch for design-time / runtime `applySelection` propagation,
 * keeping `SceneEditor.tsx` in parity with `ProjectPreview.tsx` and `publishedBoard.ts`
 * (including `activeKeyByLayerId` / label-key matching for `buttons-v2`).
 */
export function buildSelectionTransferLayerPatch(
  recv: EditableLayer,
  params: {
    transfer: Record<string, unknown> | undefined
    tabIdx?: number | null
    rowIdx?: number | null
    keyVal?: string | number | null
    mapFocus?: string | null
  },
): Partial<Omit<EditableLayer, "id">> {
  const { transfer, tabIdx, rowIdx, keyVal, mapFocus } = params
  const resolvedItemIdx = resolveSelectionActiveIndexForLayer(recv, keyVal, rowIdx)
  const hasResolvedItem = resolvedItemIdx >= 0
  const nextActiveOption =
    typeof tabIdx === "number"
      ? tabIdx
      : hasResolvedItem
        ? resolvedItemIdx
        : tabIdx === null || keyVal === null
          ? undefined
          : undefined
  const setActiveOption =
    typeof tabIdx === "number" || hasResolvedItem || tabIdx === null || keyVal === null

  const nextTransfer =
    mapFocus !== undefined && mapFocus !== null && transfer
      ? { ...transfer, __mapFocusQuery: mapFocus }
      : transfer

  const controlPatch =
    recv.control && hasResolvedItem
      ? {
          control: {
            ...recv.control,
            active: resolvedItemIdx,
            value:
              recv.control.items[resolvedItemIdx]?.label ??
              (keyVal !== undefined && keyVal !== null ? String(keyVal) : recv.control.value),
          },
        }
      : {}

  const kitNeedsPatch =
    Boolean(recv.kit) && (tabIdx !== undefined || rowIdx !== undefined || hasResolvedItem || keyVal === null)
  const kitPatch =
    kitNeedsPatch && recv.kit
      ? {
          kit: {
            ...recv.kit,
            ...(typeof tabIdx === "number"
              ? { activeTabIndex: tabIdx }
              : tabIdx === null
                ? { activeTabIndex: undefined }
                : {}),
            ...(hasResolvedItem
              ? { activeItemIndex: resolvedItemIdx }
              : keyVal === null || rowIdx === null
                ? { activeItemIndex: undefined }
                : {}),
          },
        }
      : {}

  return {
    widgetConfig: {
      ...recv.widgetConfig,
      activeSelectionTransfer: nextTransfer,
      ...(setActiveOption ? { activeOption: nextActiveOption } : {}),
      ...(mapFocus !== undefined ? { activeMapFocusQuery: mapFocus ?? undefined } : {}),
    } as EditableLayer["widgetConfig"],
    ...controlPatch,
    ...kitPatch,
  }
}

/**
 * Builds the `EditableLayer` patch for `withdrawSelection` propagation across tabs,
 * tables, maps, and `buttons-v2` menus.
 */
export function buildSelectionWithdrawLayerPatch(
  recv: EditableLayer,
  params: {
    tabCleared?: boolean
    rowCleared?: boolean
    keyCleared?: boolean
  },
): Partial<Omit<EditableLayer, "id">> {
  const clearOption = Boolean(params.tabCleared || params.keyCleared || params.rowCleared)
  return {
    widgetConfig: {
      ...recv.widgetConfig,
      activeSelectionTransfer: undefined,
      activeMapFocusQuery: undefined,
      ...(clearOption ? { activeOption: undefined } : {}),
    } as EditableLayer["widgetConfig"],
    ...(recv.control && clearOption
      ? {
          control: {
            ...recv.control,
            active: -1,
            value: "",
          },
        }
      : {}),
    ...(recv.kit
      ? {
          kit: {
            ...recv.kit,
            activeItemIndex: undefined,
            ...(params.tabCleared ? { activeTabIndex: undefined } : {}),
          },
        }
      : {}),
  }
}
