import { evaluateDataCondition } from "@/lib/data/operations"
import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import type { KitConditionContext } from "@/vendor/data-wind/data/dataConditions"

/**
 * Shared edge-triggered `data-condition` and lifecycle (`board-enter` / `componentEnter`)
 * scheduler used by both `ProjectPreview` and `publishedBoard` (`DEF-BOARD-31`).
 */
export function evaluateBoardDataConditionRules(params: {
  boardId: string
  projectInteractions: readonly InteractionRule[]
  layers: readonly EditableLayer[]
  conditionContext: KitConditionContext
  defaultRows: Record<string, unknown>[]
  stateMap: Map<string, boolean>
  getLayerRows: (layer: EditableLayer, defaultRows: Record<string, unknown>[]) => Record<string, unknown>[]
  runRule: (
    rule: InteractionRule,
    layerId: string,
    rows: Record<string, unknown>[],
  ) => void
}) {
  const {
    boardId,
    projectInteractions,
    layers,
    conditionContext,
    defaultRows,
    stateMap,
    getLayerRows,
    runRule,
  } = params

  const checkRule = (
    rule: InteractionRule,
    scopeKey: string,
    layerId: string,
    rows: Record<string, unknown>[],
  ) => {
    if (!rule.enabled || rule.trigger !== "data-condition" || !rule.dataConditionId) return
    const key = `${boardId}:${scopeKey}:${rule.id}`
    const condDef = conditionContext.conditions.find((c) => c.id === rule.dataConditionId)
    const matched = condDef ? evaluateDataCondition(condDef, rows, conditionContext).matched : false
    const prev = stateMap.get(key) === true
    stateMap.set(key, matched)
    if (!prev && matched) {
      runRule(rule, layerId, rows)
    }
  }

  for (const rule of projectInteractions) {
    checkRule(rule, "__board__", "__board__", defaultRows)
  }
  for (const layer of layers) {
    if (!Array.isArray(layer.interactions)) continue
    const rows = getLayerRows(layer, defaultRows)
    for (const rule of layer.interactions) {
      checkRule(rule, layer.id, layer.id, rows)
    }
  }
}

export function collectBoardEnterRules(
  projectInteractions: readonly InteractionRule[],
): InteractionRule[] {
  return projectInteractions.filter(
    (r) =>
      r.enabled &&
      (r.trigger === "board-enter" || r.trigger === "mount" || r.trigger === "load"),
  )
}

export function collectComponentEnterRules(
  layer: EditableLayer,
): InteractionRule[] {
  if (layer.hidden || !Array.isArray(layer.interactions)) return []
  return layer.interactions.filter((r) => r.enabled && r.trigger === "componentEnter")
}

/**
 * Maps a raw 2D map runtime event payload to Inspector trigger names (`DEF-BOARD-26`).
 */
export function resolveMap2dInteractionTriggers(
  parsed: Record<string, unknown>,
  drillEvName?: string | null,
): string[] {
  const ev = typeof parsed.event === "string" ? parsed.event : ""
  const out: string[] = []
  if (ev === "regionSelected") {
    const name = typeof parsed.name === "string" ? parsed.name.trim() : ""
    out.push(name ? "mapRegionSelect" : "mapRegionUnselect")
  } else if (ev === "markerClicked") {
    out.push("mapMarkerClick")
  } else if (ev === "elementClicked") {
    const kind = String(parsed.elementKind ?? parsed.kind ?? "").toLowerCase()
    if (kind.includes("fly")) out.push("mapFlylineClick")
    else out.push("mapAreaClick")
  } else if (ev === "drillChanged") {
    if (drillEvName === "map-drill-down" || drillEvName === "drillDown") {
      out.push("mapDrillDown")
    } else if (drillEvName === "map-drill-up" || drillEvName === "drillUp") {
      out.push("mapDrillUp")
    }
    out.push("mapLevelChange")
  }
  return out
}

export interface ResolvedMap2dLinkageBinding {
  field: string
  publicSourceId?: string
  publicTableId?: string
}

/**
 * Parses a WhaleMap2D field binding token such as `"ds-1::province"`, `"ds-1:tbl-2::province"`,
 * `"tbl-2.province"`, or raw `"province"` into a clean field name plus optional source/table IDs (`DEF-BOARD-27`).
 */
export function parseMap2dLinkageBindingToken(
  raw: string | undefined,
  fallbackField: string,
): ResolvedMap2dLinkageBinding {
  const trimmed = (raw ?? "").trim()
  if (!trimmed) return { field: fallbackField }
  const sep = trimmed.indexOf("::")
  if (sep > 0) {
    const head = trimmed.slice(0, sep).trim()
    const col = trimmed.slice(sep + 2).trim() || fallbackField
    const delimIdx = head.includes(":") ? head.indexOf(":") : head.indexOf("|")
    if (delimIdx > 0) {
      return {
        field: col,
        publicSourceId: head.slice(0, delimIdx).trim() || undefined,
        publicTableId: head.slice(delimIdx + 1).trim() || undefined,
      }
    }
    return { field: col, publicSourceId: head || undefined }
  }
  const dot = trimmed.indexOf(".")
  if (dot > 0 && dot < trimmed.length - 1) {
    return {
      field: trimmed.slice(dot + 1).trim() || fallbackField,
      publicTableId: trimmed.slice(0, dot).trim() || undefined,
    }
  }
  return { field: trimmed }
}

/**
 * Resolves the linkage column name & source metadata for a 2D map drill event (`DEF-BOARD-27`).
 * Depth 1 = province view (just drilled into a province), 2 = city view, >=3 = district view.
 */
export function resolveMap2dLinkageBindingForDrill(
  depth: number,
  bindings?: {
    baseProvinceField?: string
    baseCityField?: string
    baseDistrictField?: string
  },
): ResolvedMap2dLinkageBinding | null {
  if (depth <= 0) return null
  if (depth === 1) return parseMap2dLinkageBindingToken(bindings?.baseProvinceField, "一级地点")
  if (depth === 2) return parseMap2dLinkageBindingToken(bindings?.baseCityField, "二级地点")
  return parseMap2dLinkageBindingToken(bindings?.baseDistrictField, "三级地点")
}

/**
 * Resolves the linkage column name for a 2D map drill/click event (`DEF-BOARD-27`).
 * Depth 1 = province view (just drilled into a province), 2 = city view, >=3 = district view.
 */
export function resolveMap2dLinkageFieldForDrill(
  depth: number,
  bindings?: {
    baseProvinceField?: string
    baseCityField?: string
    baseDistrictField?: string
  },
): string | null {
  return resolveMap2dLinkageBindingForDrill(depth, bindings)?.field ?? null
}

/**
 * Resolves the linkage column name & source metadata for a clicked region inside `containerAdcode`.
 */
export function resolveMap2dLinkageBindingForRegion(
  containerAdcode: string | undefined,
  bindings?: {
    baseProvinceField?: string
    baseCityField?: string
    baseDistrictField?: string
  },
): ResolvedMap2dLinkageBinding {
  const code = String(containerAdcode ?? "100000").trim()
  if (!code || code === "100000") {
    return parseMap2dLinkageBindingToken(bindings?.baseProvinceField, "一级地点")
  }
  if (code.endsWith("0000")) {
    return parseMap2dLinkageBindingToken(bindings?.baseCityField, "二级地点")
  }
  return parseMap2dLinkageBindingToken(bindings?.baseDistrictField, "三级地点")
}

/**
 * Resolves the linkage column name for a clicked region inside container `containerAdcode`.
 */
export function resolveMap2dLinkageFieldForRegion(
  containerAdcode: string | undefined,
  bindings?: {
    baseProvinceField?: string
    baseCityField?: string
    baseDistrictField?: string
  },
): string {
  return resolveMap2dLinkageBindingForRegion(containerAdcode, bindings).field
}

/**
 * Collects `board-leave` / `componentLeave` interaction rules (`DEF-BOARD-32`).
 */
export function collectBoardLeaveRules(
  projectInteractions: readonly InteractionRule[],
): InteractionRule[] {
  return projectInteractions.filter(
    (r) =>
      r.enabled &&
      (r.trigger === "board-leave" || r.trigger === "boardLeave" || r.trigger === "unmount"),
  )
}

export function collectComponentLeaveRules(
  layer: EditableLayer,
): InteractionRule[] {
  if (!Array.isArray(layer.interactions)) return []
  return layer.interactions.filter(
    (r) => r.enabled && (r.trigger === "componentLeave" || r.trigger === "component-leave"),
  )
}
