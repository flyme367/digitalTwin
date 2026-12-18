/**
 * Publish-safe pure engine for component-to-component 2.5D animated flowing pipelines.
 * Handles endpoint resolution, bounding-box synchronization, import/paste ID remapping,
 * and one-click connected pipe layer creation.
 *
 * Publish-safe: NEVER imports React, shadcn, or src/kits/data/*.json.
 */

import type { EditableLayer } from "@/lib/editorTypes"
import {
  deriveLayerFromKitSource,
  kitRecord,
  kitString,
  kitWidgetKind,
} from "./runtime"
import type { ReferenceKitWidget } from "./types"

export type PipeStyleKind = "water" | "power" | "dual"
export type PipeRouteMode = "straight" | "iso" | "iso-alt" | "ortho-h" | "ortho-v" | "curve"
export type PipeAnchorKind =
  | "auto"
  | "center"
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right"

export interface PipeEndpoints {
  fromLayerId: string
  toLayerId: string
}

export interface CreateConnectedPipeOptions {
  pipeStyle?: PipeStyleKind
  routeMode?: PipeRouteMode
  fromAnchor?: PipeAnchorKind
  toAnchor?: PipeAnchorKind
  pipeWidth?: number
  showArrow?: boolean
  reverseFlow?: boolean
  accentColor?: string
  labelText?: string
  name?: string
  existingLayers?: readonly EditableLayer[]
  generateId?: () => string
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.max(min, Math.min(max, value))
}

function defaultUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `pipe-${Math.random().toString(36).slice(2, 10)}-${Date.now().toString(36)}`
}

function readPipeOptions(layer: EditableLayer): Record<string, unknown> | undefined {
  const source = layer.kit?.source
  if (!source) return undefined
  const base = kitRecord(source.options)
  const stateKey = layer.kit?.activeStateId
  if (stateKey && source.statesOptions && typeof source.statesOptions === "object") {
    const stateOpts = kitRecord((source.statesOptions as Record<string, unknown>)[stateKey])
    if (stateOpts) {
      return { ...base, ...stateOpts }
    }
  }
  return base
}

/** Returns `true` when `layer` is a 2.5D flowing pipeline (`widget.25d.equipment` + `pipe-flow`). */
export function isPipeFlowLayer(layer: EditableLayer | undefined): boolean {
  if (!layer?.kit?.source) return false
  if (kitWidgetKind(layer.kit.source) !== "widget.25d.equipment") return false
  const opts = readPipeOptions(layer)
  const eqType = kitString(opts?.["equipment-type"], "").trim().toLowerCase()
  return eqType === "pipe-flow" || eqType === "pipe" || eqType === "管线"
}

/** Returns `true` when `layer` is a standalone 2.5D equipment model (excluding pipe & grid floor). */
export function isEquipment25dLayer(layer: EditableLayer | undefined): boolean {
  if (!layer?.kit?.source) return false
  if (kitWidgetKind(layer.kit.source) !== "widget.25d.equipment") return false
  const opts = readPipeOptions(layer)
  const eqType = kitString(opts?.["equipment-type"], "blower").trim().toLowerCase()
  return (
    eqType !== "pipe-flow" &&
    eqType !== "pipe" &&
    eqType !== "管线" &&
    eqType !== "iso-grid" &&
    eqType !== "grid" &&
    eqType !== "网格底板"
  )
}

/** Extracts bound `(fromLayerId, toLayerId)` for a flowing pipeline layer, or empty strings if free. */
export function getPipeEndpoints(layer: EditableLayer | undefined): PipeEndpoints {
  if (!layer || !isPipeFlowLayer(layer)) {
    return { fromLayerId: "", toLayerId: "" }
  }
  const opts = readPipeOptions(layer)
  return {
    fromLayerId: kitString(opts?.["from-layer"], "").trim(),
    toLayerId: kitString(opts?.["to-layer"], "").trim(),
  }
}

/**
 * Computes a scene-bounds-safe 2D board bounding box spanning two connected layers so the
 * pipeline layer has an accurate editor selection frame and hit target.
 */
export function computePipeBoundingBox(
  fromLayer: EditableLayer,
  toLayer: EditableLayer,
): { center: [number, number, number]; size: [number, number, number] } {
  const x0 = Number.isFinite(fromLayer.center[0]) ? fromLayer.center[0] : 0
  const z0 = Number.isFinite(fromLayer.center[2]) ? fromLayer.center[2] : 0
  const x1 = Number.isFinite(toLayer.center[0]) ? toLayer.center[0] : 0
  const z1 = Number.isFinite(toLayer.center[2]) ? toLayer.center[2] : 0

  const minX = Math.min(x0, x1)
  const maxX = Math.max(x0, x1)
  const minZ = Math.min(z0, z1)
  const maxZ = Math.max(z0, z1)

  const cx = clamp((minX + maxX) / 2, -9999, 9999)
  const cz = clamp((minZ + maxZ) / 2, -9999, 9999)
  const sw = clamp(Math.max(0.42, maxX - minX + 0.24), 0.1, 9999)
  const sh = clamp(Math.max(0.42, maxZ - minZ + 0.24), 0.1, 9999)

  return {
    center: [cx, fromLayer.center[1] ?? 0, cz],
    size: [sw, 1, sh],
  }
}

/**
 * Synchronizes `center` and `size` of every connected `pipe-flow` layer whose endpoints exist
 * in `layers`. Returns the original array reference untouched if nothing changed.
 */
export function syncConnectedPipeBounds(layers: EditableLayer[]): EditableLayer[] {
  if (layers.length < 2) return layers

  let hasConnectedPipe = false
  for (const layer of layers) {
    const ep = getPipeEndpoints(layer)
    if (ep.fromLayerId && ep.toLayerId && ep.fromLayerId !== ep.toLayerId) {
      hasConnectedPipe = true
      break
    }
  }
  if (!hasConnectedPipe) return layers

  const byId = new Map<string, EditableLayer>()
  for (const layer of layers) {
    byId.set(layer.id, layer)
  }

  let changed = false
  const next = layers.map((layer) => {
    const { fromLayerId, toLayerId } = getPipeEndpoints(layer)
    if (!fromLayerId || !toLayerId || fromLayerId === toLayerId) {
      return layer
    }
    const fromLayer = byId.get(fromLayerId)
    const toLayer = byId.get(toLayerId)
    if (!fromLayer || !toLayer) {
      return layer
    }
    const box = computePipeBoundingBox(fromLayer, toLayer)
    const eps = 1e-4
    const sameCenter =
      Math.abs((layer.center[0] ?? 0) - box.center[0]) <= eps &&
      Math.abs((layer.center[2] ?? 0) - box.center[2]) <= eps
    const sameSize =
      Math.abs((layer.size[0] ?? 0) - box.size[0]) <= eps &&
      Math.abs((layer.size[2] ?? 0) - box.size[2]) <= eps
    if (sameCenter && sameSize) {
      return layer
    }
    changed = true
    return {
      ...layer,
      center: box.center,
      size: box.size,
    }
  })

  return changed ? next : layers
}

/**
 * Remaps `from-layer-uid`/`from-layer` and `to-layer-uid`/`to-layer` options on all `pipe-flow`
 * layers using `idMap` (used both during kit template import and clipboard copy/paste).
 */
export function remapPipeConnections(
  layers: EditableLayer[],
  idMap: ReadonlyMap<string, string>,
): EditableLayer[] {
  if (layers.length === 0 || idMap.size === 0) return layers
  let changed = false
  const remapped = layers.map((layer) => {
    if (!isPipeFlowLayer(layer) || !layer.kit?.source) return layer
    const srcOpts = kitRecord(layer.kit.source.options)
    if (!srcOpts) return layer

    const rawFromUid = kitString(srcOpts["from-layer-uid"], "").trim()
    const rawToUid = kitString(srcOpts["to-layer-uid"], "").trim()
    const rawFromId = kitString(srcOpts["from-layer"], "").trim()
    const rawToId = kitString(srcOpts["to-layer"], "").trim()

    const mappedFrom =
      (rawFromUid ? idMap.get(rawFromUid) : undefined) ??
      (rawFromId ? idMap.get(rawFromId) : undefined) ??
      rawFromId
    const mappedTo =
      (rawToUid ? idMap.get(rawToUid) : undefined) ??
      (rawToId ? idMap.get(rawToId) : undefined) ??
      rawToId

    const needsUpdate =
      mappedFrom !== rawFromId ||
      mappedTo !== rawToId ||
      "from-layer-uid" in srcOpts ||
      "to-layer-uid" in srcOpts

    if (!needsUpdate) return layer
    changed = true

    const nextOptions: Record<string, unknown> = { ...srcOpts }
    delete nextOptions["from-layer-uid"]
    delete nextOptions["to-layer-uid"]
    if (mappedFrom) {
      nextOptions["from-layer"] = mappedFrom
    } else {
      delete nextOptions["from-layer"]
    }
    if (mappedTo) {
      nextOptions["to-layer"] = mappedTo
    } else {
      delete nextOptions["to-layer"]
    }

    return {
      ...layer,
      kit: {
        ...layer.kit,
        source: {
          ...layer.kit.source,
          options: nextOptions,
        },
      },
    }
  })

  return changed ? syncConnectedPipeBounds(remapped) : layers
}

function uniquePipeName(baseName: string, existingLayers?: readonly EditableLayer[]): string {
  const clean = baseName.trim() || "2.5D动态流向管线"
  const used = new Set(
    (existingLayers ?? []).map((layer) => layer.name?.trim()).filter(Boolean) as string[],
  )
  if (!used.has(clean)) return clean
  let idx = 2
  while (used.has(`${clean} (${idx})`)) {
    idx++
  }
  return `${clean} (${idx})`
}

/**
 * Creates a fully derived `widget.25d.equipment` (`pipe-flow`) layer bound between
 * `fromLayer` and `toLayer`, ready to be inserted into `scene.cuboids`.
 */
export function createConnectedPipeLayer(
  fromLayer: EditableLayer,
  toLayer: EditableLayer,
  options: CreateConnectedPipeOptions = {},
): EditableLayer {
  const id = (options.generateId ?? defaultUuid)()
  const pipeStyle: PipeStyleKind = options.pipeStyle ?? "water"
  const routeMode: PipeRouteMode = options.routeMode ?? "iso"
  const fromAnchor: PipeAnchorKind = options.fromAnchor ?? "auto"
  const toAnchor: PipeAnchorKind = options.toAnchor ?? "auto"
  const pipeWidth = clamp(options.pipeWidth ?? (pipeStyle === "power" ? 5 : 9), 2, 28)
  const showArrow = options.showArrow ?? true
  const reverseFlow = options.reverseFlow ?? false
  const accentColor = options.accentColor ?? "#22d3ee"
  const labelText = options.labelText ?? ""

  const fromLabel = fromLayer.name?.trim() || fromLayer.id
  const toLabel = toLayer.name?.trim() || toLayer.id
  const baseName =
    options.name ??
    (pipeStyle === "power" ? `电力线:${fromLabel}→${toLabel}` : `管线:${fromLabel}→${toLabel}`)
  const layerName = uniquePipeName(baseName, options.existingLayers)

  const box = computePipeBoundingBox(fromLayer, toLayer)
  const source: ReferenceKitWidget = {
    uid: id,
    name: layerName,
    type: "widget.25d.equipment",
    options: {
      "equipment-type": "pipe-flow",
      "equipment-index": 26,
      "from-layer": fromLayer.id,
      "to-layer": toLayer.id,
      "from-anchor": fromAnchor,
      "to-anchor": toAnchor,
      "route-mode": routeMode,
      "pipe-style": pipeStyle,
      "pipe-width": pipeWidth,
      "show-arrow": showArrow,
      "reverse-flow": reverseFlow,
      "show-label": Boolean(labelText),
      text: labelText,
      animate: true,
      "animation-speed": 18,
      "accent-color": accentColor,
      "show-grid": false,
      "pill-label": true,
    },
  }

  const baseLayer: EditableLayer = {
    id,
    name: layerName,
    center: box.center,
    size: box.size,
    color: [0.13, 0.83, 0.93],
    kit: {
      templateId: "wastewater-004",
      familyId: "wastewater",
      familyLabel: "污水处理厂套件",
      label: "2.5D动态流向管线",
      thumbnail: "/kits/thumbs/wastewater-004.webp",
      sourceUid: id,
      zIndex: 0,
      widgetType: "widget.25d.equipment",
      source,
    },
  }

  const derived = deriveLayerFromKitSource(baseLayer, source)
  return {
    ...derived,
    name: layerName,
    center: box.center,
    size: box.size,
  }
}

/** Finds all `pipe-flow` layers on `layers` connected to `targetLayerId` as either source or target. */
export function findPipesConnectedToLayer(
  layers: readonly EditableLayer[],
  targetLayerId: string,
): Array<{ pipe: EditableLayer; direction: "out" | "in"; peerLayer?: EditableLayer }> {
  if (!targetLayerId) return []
  const byId = new Map(layers.map((l) => [l.id, l]))
  const matches: Array<{ pipe: EditableLayer; direction: "out" | "in"; peerLayer?: EditableLayer }> =
    []
  for (const layer of layers) {
    const ep = getPipeEndpoints(layer)
    if (!ep.fromLayerId || !ep.toLayerId) continue
    if (ep.fromLayerId === targetLayerId) {
      matches.push({ pipe: layer, direction: "out", peerLayer: byId.get(ep.toLayerId) })
    } else if (ep.toLayerId === targetLayerId) {
      matches.push({ pipe: layer, direction: "in", peerLayer: byId.get(ep.fromLayerId) })
    }
  }
  return matches
}
