import { nodeSizePx } from "@/kits/importer"
import type { ReferenceKitWidget } from "@/kits/types"
import { boardHeight, boardPixelsPerUnit, boardWidth } from "@/lib/boardGeometry"
import { COMPONENT_PRESETS, type ComponentPreset, type Twin3DPreset } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"

/** Default 2D board size `[width, 1, height]` in world units for a component preset. */
export function presetBoardSize(preset: ComponentPreset): Vector {
  return [
    Math.min(boardWidth, Math.max(0.25, Number((preset.defaultSize2D[0] / boardPixelsPerUnit).toFixed(4)))),
    1,
    Math.min(boardHeight, Math.max(0.25, Number((preset.defaultSize2D[1] / boardPixelsPerUnit).toFixed(4)))),
  ]
}

function findLayerPreset(presetId?: string): ComponentPreset | undefined {
  return presetId ? COMPONENT_PRESETS.find((item) => item.id === presetId) : undefined
}

/** Resolve the preset display name for a layer when created from `COMPONENT_PRESETS`. */
export function defaultLayerPresetName(layer: { presetId?: string }): string | null {
  return findLayerPreset(layer.presetId)?.name ?? null
}

function findTwinPreset(presetId?: string): Twin3DPreset | undefined {
  return presetId ? TWIN_3D_PRESETS.find((item) => item.id === presetId) : undefined
}

/** Resolve the preset display name for a 3D node/layer (checking `TWIN_3D_PRESETS` then `COMPONENT_PRESETS`). */
export function defaultTwinPresetName(presetId?: string): string | null {
  return findTwinPreset(presetId)?.name ?? findLayerPreset(presetId)?.name ?? null
}

/** Resolve the default 3D size `[w, h, d]` for a `TWIN_3D_PRESETS` preset. */
export function defaultTwinLayerSize(presetId?: string): Vector | null {
  const preset = findTwinPreset(presetId)
  return preset ? [...preset.defaultSize3D] : null
}

/**
 * Resolve the default 2D size for a board layer while keeping its Y component intact.
 * Prefers `kit.source` dimensions when present so imported kits without `presetId` reset cleanly.
 */
export function defaultBoardLayerSize(layer: {
  presetId?: string
  size: Vector
  kit?: { source?: ReferenceKitWidget }
}): Vector | null {
  if (layer.kit?.source) {
    const [w, h] = nodeSizePx(layer.kit.source)
    return [
      Math.max(0.05, w / boardPixelsPerUnit),
      layer.size[1],
      Math.max(0.05, h / boardPixelsPerUnit),
    ]
  }
  const preset = findLayerPreset(layer.presetId)
  if (!preset) return null
  const size = presetBoardSize(preset)
  return [size[0], layer.size[1], size[2]]
}
