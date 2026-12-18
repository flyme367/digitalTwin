/** Kit template importer: flattens nested widgets, maps XZ coordinates, remaps interacts, and derives layers. */

import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import { kitComponentData, kitComponentMeta } from "./optionSchema"
import { remapPipeConnections } from "./pipeConnect"
import {
  deriveLayerFromKitSource,
  kitNumber,
  kitPair,
  kitRecord,
  kitString,
  kitWidgetKind,
} from "./runtime"
import type {
  KitCatalogEntry,
  KitImportOptions,
  ReferenceKitWidget,
} from "./types"

const BOARD_WORLD_WIDTH = 16
const BOARD_WORLD_HEIGHT = 9

interface FlattenedKitNode {
  id: string
  sourceUid: string
  parentSourceUid?: string
  node: ReferenceKitWidget
  absX: number
  absY: number
  width: number
  height: number
  zIndex: number
}

function generateUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `kit-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`
}

function clampDelay(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(120_000, Math.round(value)))
}

export function nodeSizePx(node: ReferenceKitWidget): [number, number] {
  const opts = kitRecord(node.options)
  const rawSize = node.size ?? opts?.size
  const [w, h] = kitPair(rawSize, [320, 180])
  const [sx, sy] = kitPair(node.scale ?? opts?.scale, [1, 1])
  return [
    Math.max(1, Math.abs(w * (sx || 1))),
    Math.max(1, Math.abs(h * (sy || 1))),
  ]
}

function nodePositionPx(node: ReferenceKitWidget): [number, number] {
  const opts = kitRecord(node.options)
  return kitPair(node.position ?? opts?.position, [0, 0])
}

function flattenKitTree(root: ReferenceKitWidget): FlattenedKitNode[] {
  const out: FlattenedKitNode[] = []
  let zCounter = 0

  const visit = (
    node: ReferenceKitWidget,
    parentX: number,
    parentY: number,
    parentSourceUid?: string,
  ): void => {
    const [lx, ly] = nodePositionPx(node)
    const [width, height] = nodeSizePx(node)
    const absX = parentX + lx
    const absY = parentY + ly
    const rawUid = kitString(node.uid).trim()
    const sourceUid = rawUid || `uid-${zCounter}`
    out.push({
      id: generateUuid(),
      sourceUid,
      parentSourceUid,
      node,
      absX,
      absY,
      width,
      height,
      zIndex: zCounter++,
    })

    if (Array.isArray(node.widgets)) {
      for (const child of node.widgets) {
        if (child && typeof child === "object") {
          visit(child, absX, absY, sourceUid)
        }
      }
    }
  }

  visit(root, 0, 0)
  return out
}

function mapInteractTrigger(rawName: string): string {
  switch (rawName) {
    case "click":
      return "click"
    case "mouseEnter":
      return "mouseenter"
    case "mouseLeave":
      return "mouseleave"
    case "select":
    case "selectTrigger":
      return "select"
    case "unselect":
    case "unSelectTrigger":
      return "unselect"
    case "appear":
      return "appear"
    case "disappear":
      return "disappear"
    case "receiveBehaviorEvent":
      return "custom"
    default:
      return rawName || "click"
  }
}

function extractElementTargetUids(rawElement: unknown): string[] {
  if (!rawElement) return []
  if (Array.isArray(rawElement)) {
    return rawElement.flatMap(extractElementTargetUids)
  }
  const rec = kitRecord(rawElement)
  if (!rec) return []
  if (Array.isArray(rec.elementPath) && rec.elementPath.length > 0) {
    const last = kitString(rec.elementPath[rec.elementPath.length - 1])
    return last ? [last] : []
  }
  const uid = kitString(rec.uid)
  return uid ? [uid] : []
}

function collectRawInteractItems(rawInteracts: unknown): Record<string, unknown>[] {
  if (!rawInteracts) return []
  const items: Record<string, unknown>[] = []
  const entries = Array.isArray(rawInteracts)
    ? rawInteracts
    : typeof rawInteracts === "object"
      ? Object.values(rawInteracts)
      : []

  for (const entry of entries) {
    const rec = kitRecord(entry)
    if (!rec) continue
    if (Array.isArray(rec.interacts)) {
      items.push(...collectRawInteractItems(rec.interacts))
    } else if (rec.action !== undefined) {
      items.push(rec)
    }
  }
  return items
}

function remapInteractBucket(
  bucket: unknown,
  selfLayerId: string,
  uidToLayerId: ReadonlyMap<string, string>,
): InteractionRule[] {
  const rules: InteractionRule[] = []
  for (const item of collectRawInteractItems(bucket)) {
    const triggerObj = kitRecord(item.trigger)
    const actionObj = kitRecord(item.action)
    if (!actionObj) continue
    const trigger = mapInteractTrigger(kitString(triggerObj?.name, "click"))
    const actionName = kitString(actionObj.name)
    const actionOpts = kitRecord(actionObj.options) ?? {}
    const order: "parallel" | "sequential" =
      kitString(actionOpts.start) === "meanwhile" ? "parallel" : "sequential"
    const delayMs = clampDelay(kitNumber(actionOpts.delay, 0))
    const alias = kitString(item.alias) || undefined

    const targetUids = extractElementTargetUids(actionOpts.popupUid ?? actionOpts.element)
    const resolvedTargets =
      targetUids.length > 0
        ? targetUids.map((uid) => uidToLayerId.get(uid) ?? "__self__")
        : [selfLayerId]

    for (const target of resolvedTargets) {
      let action = "widget-custom"
      let targetStateId: string | undefined
      let actionPayload: string | undefined
      let eventName: string | undefined

      switch (actionName) {
        case "switchState":
          action = "switch-state"
          targetStateId = kitString(actionOpts.state, "")
          break
        case "switchPopup":
          action = "control-popup"
          actionPayload = kitString(actionOpts.operate, "toggle")
          break
        case "appear":
          action = "show-layer"
          break
        case "disappear":
          action = "hide-layer"
          break
        case "reloadData":
          action = "refresh-data"
          break
        case "changeOption":
          action = "update-setting"
          actionPayload = JSON.stringify({ optionKey: actionOpts.optionKey })
          break
        case "sendBehaviorEvent":
          action = "widget-custom"
          eventName = kitString(actionOpts.eventName)
          break
        case "custom":
          action = "widget-custom"
          actionPayload =
            kitString(actionOpts.custom) === "switchTab"
              ? `switchTab:${kitString(actionOpts.tab_index, "next")}`
              : kitString(actionOpts.custom, "custom")
          break
        case "transfer":
          action = "widget-custom"
          actionPayload = kitString(actionOpts.trigger)
          break
        default:
          action = "widget-custom"
          actionPayload = actionName || undefined
          break
      }

      rules.push({
        id: generateUuid(),
        name: alias,
        enabled: true,
        trigger,
        eventName,
        action,
        target,
        targetStateId,
        order,
        delayMs,
        actionPayload,
      })
    }
  }
  return rules
}

function remapNodeInteractsByState(
  node: ReferenceKitWidget,
  selfLayerId: string,
  uidToLayerId: ReadonlyMap<string, string>,
): {
  initialInteractions: InteractionRule[]
  interactionsByState: Record<string, InteractionRule[]> | undefined
} {
  const defaultRules = remapInteractBucket(node.options?.interacts, selfLayerId, uidToLayerId)
  const byState: Record<string, InteractionRule[]> = { "": defaultRules }

  if (node.statesOptions && typeof node.statesOptions === "object") {
    for (const [stateKey, stOpts] of Object.entries(node.statesOptions)) {
      if (stOpts && typeof stOpts === "object" && "interacts" in stOpts) {
        byState[stateKey] = remapInteractBucket(
          (stOpts as Record<string, unknown>).interacts,
          selfLayerId,
          uidToLayerId,
        )
      }
    }
  }

  const initialState = kitString(node.state, "")
  const initialInteractions = byState[initialState] ?? byState[""] ?? []
  const hasAny =
    defaultRules.length > 0 ||
    Object.values(byState).some((rules) => rules.length > 0)
  return {
    initialInteractions,
    interactionsByState: hasAny ? byState : undefined,
  }
}

function withBackfilledPrivateData(node: ReferenceKitWidget): ReferenceKitWidget {
  const pd = kitRecord(node.privateData)
  if (pd && Array.isArray(pd.rows) && pd.rows.length > 0) return node
  const fallbackData = kitComponentData(kitWidgetKind(node))
  if (!fallbackData) return node
  return {
    ...node,
    privateData: fallbackData,
  }
}

function uniqueLayerName(baseName: string, usedNames: Set<string>): string {
  const clean = baseName.trim() || "套件组件"
  if (!usedNames.has(clean)) {
    usedNames.add(clean)
    return clean
  }
  let idx = 2
  while (usedNames.has(`${clean} (${idx})`)) {
    idx++
  }
  const unique = `${clean} (${idx})`
  usedNames.add(unique)
  return unique
}

/**
 * Flatten a loaded kit template (`template` + nested `widgets`) into `EditableLayer[]`
 * positioned in digitalTwin's 16x9 XZ world space, with fresh UUIDs, shared `groupId`
 * when multi-layer, remapped `InteractionRule[]`, and derived renderable properties.
 */
export function importKitToLayers(
  entry: KitCatalogEntry,
  template: ReferenceKitWidget,
  options: KitImportOptions,
): EditableLayer[] {
  const boardWidthPx = options.boardWidthPx > 0 ? options.boardWidthPx : 1920
  const boardHeightPx = options.boardHeightPx > 0 ? options.boardHeightPx : 1080
  const sx = boardWidthPx / BOARD_WORLD_WIDTH
  const sy = boardHeightPx / BOARD_WORLD_HEIGHT

  const flattened = flattenKitTree(template)
  if (flattened.length === 0) return []

  const uidToLayerId = new Map<string, string>()
  for (const item of flattened) {
    uidToLayerId.set(item.sourceUid, item.id)
  }

  const worldBoxes = flattened.map((item) => {
    const cx = (item.absX + item.width / 2) / sx - BOARD_WORLD_WIDTH / 2
    const cz = (item.absY + item.height / 2) / sy - BOARD_WORLD_HEIGHT / 2
    const sw = Math.max(0.05, item.width / sx)
    const sh = Math.max(0.05, item.height / sy)
    return { cx, cz, sw, sh }
  })

  let offsetX = 0
  let offsetZ = 0
  if (options.center) {
    const minX = Math.min(...worldBoxes.map((b) => b.cx - b.sw / 2))
    const maxX = Math.max(...worldBoxes.map((b) => b.cx + b.sw / 2))
    const minZ = Math.min(...worldBoxes.map((b) => b.cz - b.sh / 2))
    const maxZ = Math.max(...worldBoxes.map((b) => b.cz + b.sh / 2))
    const groupCenterX = (minX + maxX) / 2
    const groupCenterZ = (minZ + maxZ) / 2
    offsetX = options.center[0] - groupCenterX
    offsetZ = options.center[2] - groupCenterZ
  }

  const isMultiLayer = flattened.length > 1
  const sharedGroupId = isMultiLayer ? generateUuid() : undefined
  const usedNames = new Set(
    (options.existingLayers ?? []).map((layer) => layer.name?.trim()).filter(Boolean) as string[],
  )

  const importedLayers = flattened.map((item, idx) => {
    const box = worldBoxes[idx]
    const enrichedSource = withBackfilledPrivateData(item.node)
    const { initialInteractions, interactionsByState } = remapNodeInteractsByState(
      item.node,
      item.id,
      uidToLayerId,
    )
    const fallbackName =
      idx === 0 ? entry.label : (kitComponentMeta(kitWidgetKind(enrichedSource)).name || entry.label)
    const layerName = uniqueLayerName(kitString(item.node.name, fallbackName), usedNames)

    const baseLayer: EditableLayer = {
      id: item.id,
      name: layerName,
      groupId: sharedGroupId,
      groupName: isMultiLayer ? entry.label : undefined,
      center: [box.cx + offsetX, 0, box.cz + offsetZ],
      size: [box.sw, 1, box.sh],
      color: [0.12, 0.16, 0.24],
      interactions: initialInteractions.length > 0 ? initialInteractions : undefined,
      kit: {
        templateId: entry.id,
        familyId: entry.familyId,
        familyLabel: entry.familyLabel,
        label: entry.label,
        thumbnail: entry.thumbnail,
        sourceUid: item.sourceUid,
        parentUid: item.parentSourceUid,
        zIndex: item.zIndex,
        widgetType: kitWidgetKind(enrichedSource),
        source: enrichedSource,
        interactionsByState,
      },
    }

    const derived = deriveLayerFromKitSource(baseLayer, enrichedSource)
    return {
      ...derived,
      name: layerName,
      interactions: derived.interactions ?? baseLayer.interactions,
    }
  })

  return remapPipeConnections(importedLayers, uidToLayerId)
}
