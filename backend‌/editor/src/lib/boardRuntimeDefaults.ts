import type { BoardSettings, EditorStateItem } from "@/lib/editorTypes"
import type { Cuboid, Vector } from "@/lib/projects"

export function isWhaleTwinPreset(presetId?: string): boolean {
  return Boolean(presetId && (presetId === "3d-whaletwin" || presetId.startsWith("3d-whaletwin-")))
}

export function isWhaleTwinLayer(
  layer?: (Pick<Cuboid, "presetId" | "twinScene"> & { kit?: { widgetType?: string } }) | null,
): boolean {
  if (!layer) return false
  return (
    Boolean(layer.twinScene) ||
    isWhaleTwinPreset(layer.presetId) ||
    layer.kit?.widgetType === "widget.3d.city-builder"
  )
}

export const DEFAULT_BOARD_SETTINGS: BoardSettings = {
  widthPx: 1920,
  heightPx: 1080,
  displayMode: "stretch",
  layoutMode: "static",
  fluidDirection: "vertical",
  fluidGapMode: "fixed",
  fluidGapPx: 10,
  fluidAlignX: "left",
  fluidAlignY: "top",
  fluidPadding: [2, 2, 2, 2],
  fillColor: "#000000",
  carouselEnabled: false,
  carouselAnimation: "none",
  carouselDurationSec: 1,
  carouselIntervalSec: 3,
  backgroundEnabled: true,
  backgroundMediaName: "",
  backgroundMediaUrl: "",
  backgroundFillMode: "tile",
  backgroundBlurPx: 0,
  backgroundAudioName: "",
  backgroundAudioVolume: 80,
  coverEnabled: false,
  coverDataUrl: "",
  guidesVisible: true,
  guidesLocked: false,
}

export const DEFAULT_EDITOR_STATES: EditorStateItem[] = [
  { id: "default", name: "默认状态", builtin: true },
]

export function colorHex(color: Vector): string {
  const channels = color.map((value) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
    return Math.round(clamped * 255)
      .toString(16)
      .padStart(2, "0")
  })
  return `#${channels.join("")}`
}
