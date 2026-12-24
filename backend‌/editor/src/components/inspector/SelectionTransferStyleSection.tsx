import { useState } from "react"
import { ColorPickerRow, InspectorSection, PropertyRow } from "@/components/inspector/primitives"
import {
  DEFAULT_SELECTION_HIGHLIGHT_COLOR,
  isWhaleTwinLayer,
  type EditableLayer,
} from "@/lib/editorTypes"
import { isBoardGroupPanel } from "@/lib/layerHierarchy"
import { readLayerSelectionPolicy } from "@/lib/linkageSelectionRuntime"
import { cn } from "@/lib/utils"

const PRESET_HIGHLIGHT_COLORS = [
  { label: "天青（默认）", hex: DEFAULT_SELECTION_HIGHLIGHT_COLOR },
  { label: "翡翠绿", hex: "#10b981" },
  { label: "琥珀黄", hex: "#f59e0b" },
  { label: "玫红", hex: "#f43f5e" },
  { label: "紫罗兰", hex: "#a855f7" },
] as const

export function resolveLayerSelectionHighlightColor(layer: EditableLayer): string {
  const wcColor =
    typeof layer.widgetConfig?.selectionHighlightColor === "string"
      ? layer.widgetConfig.selectionHighlightColor.trim()
      : ""
  if (wcColor) return wcColor
  const chartData =
    layer.chart?.data && typeof layer.chart.data === "object"
      ? (layer.chart.data as Record<string, unknown>)
      : undefined
  const selPass =
    chartData?.selectionPass && typeof chartData.selectionPass === "object"
      ? (chartData.selectionPass as Record<string, unknown>)
      : undefined
  const chartColor = typeof selPass?.highlightColor === "string" ? selPass.highlightColor.trim() : ""
  return chartColor || DEFAULT_SELECTION_HIGHLIGHT_COLOR
}

export function buildSelectionHighlightColorPatch(
  layer: EditableLayer,
  nextColor: string | undefined,
): Partial<Omit<EditableLayer, "id">> {
  const normalized = nextColor?.trim() || undefined
  const nextWc = {
    ...layer.widgetConfig,
    selectionHighlightColor: normalized,
  } as EditableLayer["widgetConfig"]

  if (layer.chart) {
    const rawData =
      layer.chart.data && typeof layer.chart.data === "object"
        ? (layer.chart.data as Record<string, unknown>)
        : {}
    const rawSelPass =
      rawData.selectionPass && typeof rawData.selectionPass === "object"
        ? (rawData.selectionPass as Record<string, unknown>)
        : {}
    const nextSelPass: Record<string, unknown> = { ...rawSelPass }
    if (normalized) nextSelPass.highlightColor = normalized
    else delete nextSelPass.highlightColor
    return {
      widgetConfig: nextWc,
      chart: {
        ...layer.chart,
        data: {
          ...rawData,
          selectionPass: nextSelPass,
        },
      },
    }
  }

  return { widgetConfig: nextWc }
}

/**
 * Style-panel section allowing users to customize the selection-transfer highlight color
 * (with clear default `#38bdf8`) for any board component receiving selection transfer.
 */
export function SelectionTransferStyleSection({
  layer,
  disabled = false,
  onUpdateLayer,
}: {
  layer: EditableLayer
  disabled?: boolean
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
}) {
  const selectionPolicy = readLayerSelectionPolicy(layer)
  const receivesSelection = selectionPolicy.selectionIn
  const [userOpen, setUserOpen] = useState<boolean | null>(null)
  const isOpen = userOpen ?? receivesSelection

  // Group panels and embedded 3D twin canvases do not display 2D row/series selection highlight.
  if (isBoardGroupPanel(layer) || isWhaleTwinLayer(layer)) {
    return null
  }

  const explicitColor =
    (typeof layer.widgetConfig?.selectionHighlightColor === "string" &&
      layer.widgetConfig.selectionHighlightColor.trim()) ||
    (layer.chart?.data &&
    typeof layer.chart.data === "object" &&
    typeof ((layer.chart.data as Record<string, unknown>).selectionPass as Record<string, unknown> | undefined)
      ?.highlightColor === "string"
      ? String(
          ((layer.chart.data as Record<string, unknown>).selectionPass as Record<string, unknown>)
            .highlightColor,
        ).trim()
      : "")
  const effectiveColor = explicitColor || DEFAULT_SELECTION_HIGHLIGHT_COLOR
  const locked = Boolean(layer.locked)
  const ctrlDisabled = disabled || locked

  const commitColor = (nextColor: string | undefined) => {
    onUpdateLayer(layer.id, buildSelectionHighlightColorPatch(layer, nextColor))
  }

  return (
    <InspectorSection
      title="选中传递高亮"
      open={isOpen}
      onOpenChange={setUserOpen}
      onReset={() => commitColor(undefined)}
    >
      <div className="panel-body">
        <div className="flex items-center justify-between gap-2 px-0.5 text-[10px] text-muted-foreground">
          <span>
            {receivesSelection
              ? "已开启接收选中传递，目标项将使用下方高亮色"
              : "开启「数据 → 选中传递 → 接收」后生效（默认天青高亮）"}
          </span>
          <span
            aria-hidden="true"
            data-selection-highlight-preview={effectiveColor}
            className="inline-flex h-3.5 w-6 shrink-0 rounded-[2px] border border-white/30"
            style={{ backgroundColor: effectiveColor }}
          />
        </div>
        <ColorPickerRow
          id={`selection-highlight-color-${layer.id}`}
          label="高亮颜色"
          value={explicitColor || DEFAULT_SELECTION_HIGHLIGHT_COLOR}
          fallbackHex={DEFAULT_SELECTION_HIGHLIGHT_COLOR}
          disabled={ctrlDisabled}
          canReset={Boolean(explicitColor)}
          onChange={(hex) => commitColor(hex)}
          onReset={() => commitColor(undefined)}
        />
        <PropertyRow label="快捷色板" disabled={ctrlDisabled}>
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            {PRESET_HIGHLIGHT_COLORS.map((preset) => {
              const normColor = effectiveColor.toLowerCase().replace(/^(#[0-9a-f]{6})ff$/, "$1")
              const active = normColor === preset.hex.toLowerCase()
              return (
                <button
                  key={preset.hex}
                  type="button"
                  disabled={ctrlDisabled}
                  title={`${preset.label} (${preset.hex})`}
                  aria-label={`选中传递高亮预设 ${preset.label}`}
                  aria-pressed={active}
                  onClick={() =>
                    commitColor(
                      preset.hex === DEFAULT_SELECTION_HIGHLIGHT_COLOR ? undefined : preset.hex,
                    )
                  }
                  className={cn(
                    "size-5 rounded-[2px] border transition-transform hover:scale-105 disabled:opacity-50",
                    active ? "border-white ring-1 ring-primary" : "border-white/25",
                  )}
                  style={{ backgroundColor: preset.hex }}
                />
              )
            })}
          </div>
        </PropertyRow>
      </div>
    </InspectorSection>
  )
}
