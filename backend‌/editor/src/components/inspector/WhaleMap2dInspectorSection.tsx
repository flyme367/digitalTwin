import { useEffect, useRef, useState } from "react"
import { ChevronRight, MapPin, Plus, Ruler, Trash2, Wind, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { InspectorSection, PropertyRow } from "@/components/inspector/primitives"
import { Map2dImageryImportDialog } from "@/components/Map2dImageryImportDialog"
import type { WhaleMap2dPlotTool } from "@/components/WhaleMap2dEditHud"
import { Map2dSceneSection } from "@/components/inspector/whaleMap2d/Map2dSceneSection"
import { Map2dFilterAndPlotSection } from "@/components/inspector/whaleMap2d/Map2dFilterAndPlotSection"
import { OutlineMapInspector } from "@/components/inspector/whaleMap2d/OutlineMapInspector"
import {
  BasemapLayerEditor,
  CommitUrlInput,
  CustomGeoJsonEditor,
  ElementLayerEditor,
  FlylineLayerEditor,
  MilitaryPlotLayerEditor,
  MvtServiceEditor,
  PathAnimLayerEditor,
  PolylineLayerEditor,
  ShapeLayerEditor,
  WeatherHeatmapEditor,
  WeatherIsolineEditor,
  WeatherWaveEditor,
  WfsServiceEditor,
} from "@/components/inspector/whaleMap2d/Map2dPlotLayerEditors"
import type { EditableLayer, WidgetConfig } from "@/lib/editorTypes"
import {
  buildWhaleMapImageryServiceUrl,
  computeWhaleMapGeoArea,
  computeWhaleMapGeoDistance,
  createDefaultWhaleMap2dConfig,
  createDefaultWhaleMap2dFilter,
  createDefaultWhaleMap2dOutline,
  formatWhaleMapLonLat,
  isOutlineMapPreset,
  readWhaleMap2dConfig,
  resolveWhaleMap2dTargetMeta,
  writeWhaleMap2dConfigPatch,
  type Map2dSelectedTarget,
  type WhaleMap2dConfig,
  type WhaleMap2dFilter,
  type WhaleMapImageryProtocol,
  type WhaleMapMeasureMode,
  type WhaleMapRegionScope,
  type WhaleMapTiandituLayer,
} from "@/lib/whaleMap2dRuntime"

export { resolveWhaleMap2dTargetMeta }

export type WhaleMap2dInspectorSectionProps = {
  layer: EditableLayer
  boardLayers: readonly EditableLayer[]
  disabled?: boolean
  isEditing?: boolean
  selectedTarget?: Map2dSelectedTarget
  liveCamera?: { center: [number, number]; zoom: number } | null
  /** Suppress duplicate internal breadcrumb when InspectorPanel renders the unified top breadcrumb. */
  hideInternalBreadcrumb?: boolean
  onUpdateWidgetConfig: (patch: Partial<WidgetConfig>) => void
  onCaptureCamera?: () => { center: [number, number]; zoom: number } | null
  onJumpToPreset?: (center: [number, number], zoom: number) => void
  onDrillToRegion?: (adcode: string, name: string) => void
  onOpenImageryImport?: () => void
  onSelectTool?: (tool: WhaleMap2dPlotTool) => void
}

function resolveWhaleMapDraftNumber(
  raw: string,
  cur: { value: number; fallback?: number; min?: number; max?: number },
): number | null {
  const trimmed = raw.trim()
  if (!trimmed) {
    return cur.fallback !== undefined && !Object.is(cur.fallback, cur.value) ? cur.fallback : null
  }
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return null
  let next = parsed
  if (cur.min !== undefined) next = Math.max(cur.min, next)
  if (cur.max !== undefined) next = Math.min(cur.max, next)
  const normalized = next === 0 ? 0 : next
  return Object.is(normalized, cur.value) ? null : normalized
}

function WhaleMapDraftNumberInput({
  value,
  fallback,
  min,
  max,
  step = "any",
  disabled,
  ariaLabel,
  className,
  onCommit,
}: {
  value: number
  fallback?: number
  min?: number
  max?: number
  step?: string | number
  disabled?: boolean
  ariaLabel?: string
  className?: string
  onCommit: (next: number) => void
}) {
  const safeValue = Number.isFinite(value) ? value : (fallback ?? 0)
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const latestRef = useRef({ value: safeValue, fallback, min, max, onCommit })
  const committedRef = useRef(false)

  useEffect(() => {
    latestRef.current = { value: safeValue, fallback, min, max, onCommit }
  })

  const commit = () => {
    if (committedRef.current) return
    const pending = draftRef.current
    if (pending === null) return
    committedRef.current = true
    draftRef.current = null
    setDraft(null)
    const next = resolveWhaleMapDraftNumber(pending, latestRef.current)
    if (next !== null) latestRef.current.onCommit(next)
  }

  useEffect(() => {
    return () => {
      if (!committedRef.current && draftRef.current !== null) {
        const pending = draftRef.current
        draftRef.current = null
        const next = resolveWhaleMapDraftNumber(pending, latestRef.current)
        if (next !== null) latestRef.current.onCommit(next)
      }
    }
  }, [])

  return (
    <Input
      type="number"
      step={step}
      min={min}
      max={max}
      value={draft ?? String(safeValue)}
      disabled={disabled}
      aria-label={ariaLabel}
      className={className}
      onChange={(e) => {
        const text = e.target.value
        committedRef.current = false
        draftRef.current = text
        setDraft(text)
        const trimmed = text.trim()
        if (!trimmed) return
        const parsed = Number(trimmed)
        if (!Number.isFinite(parsed)) return
        if (min !== undefined && parsed < min) return
        if (max !== undefined && parsed > max) return
        const normalized = parsed === 0 ? 0 : parsed
        if (!Object.is(normalized, safeValue)) {
          onCommit(normalized)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commit()
        } else if (e.key === "Escape") {
          committedRef.current = false
          draftRef.current = null
          setDraft(null)
        }
      }}
      onBlur={commit}
    />
  )
}

export function WhaleMap2dInspectorSection({
  layer,
  boardLayers,
  disabled = false,
  isEditing = false,
  selectedTarget = null,
  liveCamera = null,
  hideInternalBreadcrumb = false,
  onUpdateWidgetConfig,
  onCaptureCamera,
  onJumpToPreset,
  onDrillToRegion,
  onOpenImageryImport,
  onSelectTool,
}: WhaleMap2dInspectorSectionProps) {
  const [serviceOpen, setServiceOpen] = useState(isEditing)
  const [overlayOpen, setOverlayOpen] = useState(isEditing)
  const [measureOpen, setMeasureOpen] = useState(isEditing)
  const [renderOpen, setRenderOpen] = useState(true)
  const [windOpen, setWindOpen] = useState(true)
  const [heatCfgOpen, setHeatCfgOpen] = useState(true)
  const [markerBasicOpen, setMarkerBasicOpen] = useState(true)
  const [regionNodeOpen, setRegionNodeOpen] = useState(true)
  const [regionStyleOpen, setRegionStyleOpen] = useState(false)
  const [adminBasicOpen, setAdminBasicOpen] = useState(true)
  const [adminDrillOpen, setAdminDrillOpen] = useState(true)
  const [adminGlobalStyleOpen, setAdminGlobalStyleOpen] = useState(true)
  const [adminDataStyleOpen, setAdminDataStyleOpen] = useState(false)
  const [adminPanelOpen, setAdminPanelOpen] = useState(false)
  const [adminStyleTab, setAdminStyleTab] = useState<"default" | "hover" | "selected">("default")
  const [markerGroupBasicOpen, setMarkerGroupBasicOpen] = useState(true)
  const [markerClusterOpen, setMarkerClusterOpen] = useState(false)
  const [markerStyleOpen, setMarkerStyleOpen] = useState(false)
  const [markerPanelOpen, setMarkerPanelOpen] = useState(false)
  const [markerStyleTab, setMarkerStyleTab] = useState<"default" | "hover" | "selected">("default")
  const [serviceGroupOpen, setServiceGroupOpen] = useState(true)
  const [imageryOpen, setImageryOpen] = useState(true)
  const [imageryFilterOpen, setImageryFilterOpen] = useState(true)
  const [importDialogOpen, setImportDialogOpen] = useState(false)

  const cfg = readWhaleMap2dConfig(layer)
  const latestCfgRef = useRef(cfg)
  const latestWidgetConfigRef = useRef(layer.widgetConfig)
  useEffect(() => {
    latestCfgRef.current = cfg
    latestWidgetConfigRef.current = layer.widgetConfig
  }, [cfg, layer.widgetConfig])
  const defaultCfg = createDefaultWhaleMap2dConfig(layer.presetId)
  const popupCandidates = boardLayers.filter(
    (item) =>
      item.id !== layer.id &&
      (item.presetId === "kit-popup" ||
        item.kit?.widgetType === "widget.group.popup" ||
        item.name?.includes("弹窗")),
  )

  const commitConfig = (updater: (prev: WhaleMap2dConfig) => WhaleMap2dConfig) => {
    const next = updater(latestCfgRef.current)
    const patched = writeWhaleMap2dConfigPatch(latestWidgetConfigRef.current, next)
    latestCfgRef.current = next
    latestWidgetConfigRef.current = patched
    onUpdateWidgetConfig(patched)
  }

  const resolvedUrl = buildWhaleMapImageryServiceUrl(cfg)
  const distStats = computeWhaleMapGeoDistance(cfg.measure.points)
  const areaStats = computeWhaleMapGeoArea(cfg.measure.points)

  const targetKind = isEditing ? (selectedTarget?.kind ?? "scene") : null
  const targetId =
    isEditing && selectedTarget && "id" in selectedTarget ? selectedTarget.id : undefined
  const isOutline = isOutlineMapPreset(layer.presetId)
  // In edit mode, each tree target opens ONLY its exact ShanHaiBi inspector (e.g. `scene` -> 地图基本设置 + 视角设置).
  const isEditScene = isEditing && !isOutline && targetKind === "scene"
  const isEditImagery = isEditing && !isOutline && targetKind === "imagery"
  const isEditServiceRoot = isEditing && !isOutline && targetKind === "service-root"
  const isEditSingleMarker = isEditing && targetKind === "marker" && Boolean(targetId)
  const isEditAdminOutline =
    isEditing &&
    !isOutline &&
    (targetKind === "admin-root" || targetKind === "world-outline" || targetKind === "usa-outline")
  const showAll = !isEditing
  const showService = !isOutline && showAll
  const showMarkers =
    (!isOutline && showAll) ||
    targetKind === "plot-root" ||
    targetKind === "markers"
  const showMeasure = (!isOutline && showAll) || targetKind === "measure"
  const showWind = targetKind === "wind-field" || (!isEditing && !isOutline && cfg.windFieldEnabled)
  const showHeatCfg = targetKind === "heatmap"
  const showScene = (!isOutline && showAll) || isEditScene
  const showFilterPlot = !isOutline && (showAll || targetKind === "plot-root")

  const selectedMarkerItem = isEditSingleMarker
    ? cfg.markers.find((m) => m.id === targetId) ?? null
    : null

  const targetMeta = resolveWhaleMap2dTargetMeta(selectedTarget, cfg.markers, {
    theme: cfg.theme,
    imageryProtocol: cfg.imageryProtocol,
    elements: cfg.elements,
  })
  const targetBreadcrumbLabel = targetMeta.label

  return (
    <div data-testid="whalemap-2d-inspector" className="flex flex-col gap-px">
      {isEditing && (
        <>
          {!hideInternalBreadcrumb && (
            <div
              data-testid="whalemap-2d-inspector-breadcrumb"
              className="flex h-8 items-center gap-1 border-b border-border bg-card px-2.5 text-[11px]"
            >
              <span className="max-w-36 truncate font-medium text-foreground">
                {layer.name || "鲸地图"}
              </span>
              <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="truncate text-sky-400">{targetBreadcrumbLabel}</span>
            </div>
          )}
          <div className="flex flex-col gap-0.5 border-b border-border bg-card/70 px-3 py-2">
            <span className="truncate text-xs font-medium text-foreground">
              {targetMeta.label}
            </span>
            <span className="text-[10px] text-muted-foreground">{targetMeta.kindTag}</span>
          </div>
        </>
      )}

      {/* Focused single marker editor matching ShanHaiBi `自由标记 | v4.7.14` */}
      {isEditSingleMarker && selectedMarkerItem && (
        <InspectorSection
          title="基本设置"
          open={markerBasicOpen}
          onOpenChange={setMarkerBasicOpen}
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            <PropertyRow label="位置" disabled={disabled}>
              <div className="grid flex-1 grid-cols-2 gap-1.5">
                <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1.5">
                  <span className="text-[10px] text-muted-foreground">X</span>
                  <WhaleMapDraftNumberInput
                    step="any"
                    value={selectedMarkerItem.lon}
                    disabled={disabled}
                    ariaLabel={`标记经度 ${selectedMarkerItem.name}`}
                    className="h-6 border-0 bg-transparent px-0 font-mono text-[11px] shadow-none focus-visible:ring-0"
                    onCommit={(lon) =>
                      commitConfig((prev) => ({
                        ...prev,
                        markers: prev.markers.map((item) =>
                          item.id === selectedMarkerItem.id ? { ...item, lon } : item,
                        ),
                      }))
                    }
                  />
                </div>
                <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1.5">
                  <span className="text-[10px] text-muted-foreground">Y</span>
                  <WhaleMapDraftNumberInput
                    step="any"
                    value={selectedMarkerItem.lat}
                    disabled={disabled}
                    ariaLabel={`标记纬度 ${selectedMarkerItem.name}`}
                    className="h-6 border-0 bg-transparent px-0 font-mono text-[11px] shadow-none focus-visible:ring-0"
                    onCommit={(lat) =>
                      commitConfig((prev) => ({
                        ...prev,
                        markers: prev.markers.map((item) =>
                          item.id === selectedMarkerItem.id ? { ...item, lat } : item,
                        ),
                      }))
                    }
                  />
                </div>
              </div>
            </PropertyRow>
            <PropertyRow label="图形文本" disabled={disabled}>
              <Input
                value={selectedMarkerItem.name}
                disabled={disabled}
                aria-label="标记图形文本"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  commitConfig((prev) => ({
                    ...prev,
                    markers: prev.markers.map((item) =>
                      item.id === selectedMarkerItem.id ? { ...item, name: e.target.value } : item,
                    ),
                  }))
                }
              />
            </PropertyRow>
            <PropertyRow label="标记颜色" disabled={disabled}>
              <Input
                value={selectedMarkerItem.color ?? "#6b9cf6"}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) =>
                  commitConfig((prev) => ({
                    ...prev,
                    markers: prev.markers.map((item) =>
                      item.id === selectedMarkerItem.id ? { ...item, color: e.target.value } : item,
                    ),
                  }))
                }
              />
            </PropertyRow>
            <div className="flex items-center gap-1.5 pt-1">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                className="flex-1"
                onClick={() =>
                  commitConfig((prev) => ({
                    ...prev,
                    focusedMarkerId: selectedMarkerItem.id,
                    focusedMarkerName: selectedMarkerItem.name,
                    focusedCenter: [selectedMarkerItem.lon, selectedMarkerItem.lat],
                  }))
                }
              >
                定位至此标记
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={disabled}
                aria-label={`删除标记 ${selectedMarkerItem.name}`}
                onClick={() =>
                  commitConfig((prev) => ({
                    ...prev,
                    markers: prev.markers.filter((item) => item.id !== selectedMarkerItem.id),
                  }))
                }
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          </FieldGroup>
        </InspectorSection>
      )}

      {/* Root non-edit: 渲染设置 -> 地图渲染分辨率 */}
      {!isEditing && (
        <InspectorSection title="渲染设置" open={renderOpen} onOpenChange={setRenderOpen}>
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="地图渲染分辨率" disabled={disabled}>
              <WhaleMapDraftNumberInput
                min={0.5}
                max={2}
                step="any"
                value={cfg.renderResolution ?? 1}
                fallback={1}
                disabled={disabled}
                ariaLabel="地图渲染分辨率"
                className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
                onCommit={(renderResolution) =>
                  commitConfig((prev) => ({ ...prev, renderResolution }))
                }
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>
      )}

      {/* Selected single admin region node (`地区 | v4.7.14`: 基本设置 + 图形样式 + 下钻设置) */}
      {isEditing && selectedTarget?.kind === "admin-region" && (() => {
        const curOv = (cfg.regionOverrides ?? []).find((r) => r.adcode === selectedTarget.adcode)
        const patchRegionOv = (
          patch: Partial<{
            visible: boolean
            label: string
            labelOffset: [number, number]
            zIndex: number
            fillColor?: string
            borderColor?: string
            textColor?: string
          }>,
        ) =>
          commitConfig((prev) => {
            const list = [...(prev.regionOverrides ?? [])]
            const idx = list.findIndex((r) => r.adcode === selectedTarget.adcode)
            const base =
              idx >= 0
                ? list[idx]!
                : { adcode: selectedTarget.adcode, visible: true, labelOffset: [0, 0] as [number, number], zIndex: 300 }
            const next = { ...base, ...patch }
            if (idx >= 0) list[idx] = next
            else list.push(next)
            return { ...prev, regionOverrides: list }
          })
        const hasCustomRegionStyle = Boolean(
          curOv?.fillColor?.trim() || curOv?.borderColor?.trim() || curOv?.textColor?.trim(),
        )
        return (
          <InspectorSection
            title={`区域 · ${selectedTarget.name}`}
            open={regionNodeOpen}
            onOpenChange={setRegionNodeOpen}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <PropertyRow label="是否显示" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={curOv?.visible !== false}
                  disabled={disabled}
                  aria-label={`显示区域 ${selectedTarget.name}`}
                  onCheckedChange={(visible) => patchRegionOv({ visible })}
                />
              </PropertyRow>
              <PropertyRow label="图层层级" disabled={disabled}>
                <WhaleMapDraftNumberInput
                  min={0}
                  max={999}
                  step={1}
                  value={curOv?.zIndex ?? 300}
                  fallback={300}
                  disabled={disabled}
                  ariaLabel="地区图层层级"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                  onCommit={(zIndex) => patchRegionOv({ zIndex: Math.round(zIndex) })}
                />
              </PropertyRow>
              <PropertyRow label="图形文本" disabled={disabled}>
                <Input
                  value={curOv?.label ?? selectedTarget.name}
                  disabled={disabled}
                  aria-label="地区图形文本"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => patchRegionOv({ label: e.target.value })}
                />
              </PropertyRow>
              <PropertyRow label="文字偏移" disabled={disabled}>
                <div className="grid flex-1 grid-cols-2 gap-1">
                  <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1">
                    <span className="text-[10px] text-muted-foreground">X</span>
                    <WhaleMapDraftNumberInput
                      min={-200}
                      max={200}
                      step={1}
                      value={curOv?.labelOffset?.[0] ?? 0}
                      fallback={0}
                      disabled={disabled}
                      ariaLabel="地区文字偏移X"
                      className="h-5 border-0 bg-transparent px-0 text-[11px] shadow-none focus-visible:ring-0"
                      onCommit={(x) => patchRegionOv({ labelOffset: [x, curOv?.labelOffset?.[1] ?? 0] })}
                    />
                  </div>
                  <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1">
                    <span className="text-[10px] text-muted-foreground">Y</span>
                    <WhaleMapDraftNumberInput
                      min={-200}
                      max={200}
                      step={1}
                      value={curOv?.labelOffset?.[1] ?? 0}
                      fallback={0}
                      disabled={disabled}
                      ariaLabel="地区文字偏移Y"
                      className="h-5 border-0 bg-transparent px-0 text-[11px] shadow-none focus-visible:ring-0"
                      onCommit={(y) => patchRegionOv({ labelOffset: [curOv?.labelOffset?.[0] ?? 0, y] })}
                    />
                  </div>
                </div>
              </PropertyRow>
              <PropertyRow label="图形样式" disabled={disabled}>
                <Button
                  type="button"
                  size="xs"
                  variant={regionStyleOpen || hasCustomRegionStyle ? "default" : "outline"}
                  disabled={disabled}
                  aria-expanded={regionStyleOpen}
                  aria-label="地区图形样式设置"
                  className="h-6 min-w-0 flex-1 text-[11px]"
                  onClick={() => setRegionStyleOpen((prev) => !prev)}
                >
                  {regionStyleOpen ? "收起样式" : hasCustomRegionStyle ? "已自定义 · 去设置" : "去设置"}
                </Button>
              </PropertyRow>
              {regionStyleOpen && (
                <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/80 bg-background/50 p-2">
                  <PropertyRow label="填充颜色" disabled={disabled}>
                    <Input
                      value={curOv?.fillColor ?? ""}
                      placeholder="跟随全局"
                      disabled={disabled}
                      aria-label="地区填充颜色"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                      onChange={(e) =>
                        patchRegionOv({ fillColor: e.target.value.trim() || undefined })
                      }
                    />
                  </PropertyRow>
                  <PropertyRow label="边框颜色" disabled={disabled}>
                    <Input
                      value={curOv?.borderColor ?? ""}
                      placeholder="跟随全局"
                      disabled={disabled}
                      aria-label="地区边框颜色"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                      onChange={(e) =>
                        patchRegionOv({ borderColor: e.target.value.trim() || undefined })
                      }
                    />
                  </PropertyRow>
                  <PropertyRow label="文字颜色" disabled={disabled}>
                    <Input
                      value={curOv?.textColor ?? ""}
                      placeholder="跟随全局"
                      disabled={disabled}
                      aria-label="地区文字颜色"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                      onChange={(e) =>
                        patchRegionOv({ textColor: e.target.value.trim() || undefined })
                      }
                    />
                  </PropertyRow>
                  {hasCustomRegionStyle && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={disabled}
                      onClick={() =>
                        patchRegionOv({
                          fillColor: undefined,
                          borderColor: undefined,
                          textColor: undefined,
                        })
                      }
                    >
                      恢复默认样式
                    </Button>
                  )}
                </div>
              )}
              <PropertyRow label="行政编码" disabled={disabled}>
                <span className="font-mono text-[11px] text-muted-foreground">
                  {selectedTarget.adcode}
                </span>
              </PropertyRow>
              <PropertyRow label="开启下钻" disabled={disabled}>
                <Switch
                  checked={!(cfg.drillDisabledAdcodes ?? []).includes(selectedTarget.adcode)}
                  disabled={disabled}
                  aria-label={`开启下钻 ${selectedTarget.name}`}
                  onCheckedChange={(checked) =>
                    commitConfig((prev) => {
                      const set = new Set(prev.drillDisabledAdcodes ?? [])
                      if (checked) set.delete(selectedTarget.adcode)
                      else set.add(selectedTarget.adcode)
                      return { ...prev, drillDisabledAdcodes: Array.from(set) }
                    })
                  }
                />
              </PropertyRow>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled || !selectedTarget.adcode.endsWith("00")}
                onClick={() => onDrillToRegion?.(selectedTarget.adcode, selectedTarget.name)}
              >
                {selectedTarget.adcode.endsWith("00") ? "下钻至此区域" : "已是末级行政区"}
              </Button>
            </FieldGroup>
          </InspectorSection>
        )
      })()}

      {/* Dedicated ShanHaiBi 1:1 edit-mode imagery inspector (`影像设置` + `地图滤镜`) */}
      {isEditImagery && (() => {
        const filter = cfg.filter ?? createDefaultWhaleMap2dFilter()
        const isTestImagery = cfg.imageryProtocol === "default"
        const IMAGERY_FILTERS: ReadonlyArray<{
          key: Exclude<keyof WhaleMap2dFilter, "enabled">
          label: string
          min: number
          max: number
        }> = [
          { key: "grayscale", label: "灰度", min: 0, max: 100 },
          { key: "invert", label: "反转", min: 0, max: 100 },
          { key: "sepia", label: "深褐色", min: 0, max: 100 },
          { key: "hueRotate", label: "色相旋转", min: -180, max: 180 },
          { key: "saturate", label: "饱和度", min: 0, max: 300 },
          { key: "brightness", label: "线性乘法", min: 0, max: 300 },
          { key: "contrast", label: "对比度", min: 0, max: 300 },
        ]
        return (
          <div data-testid="whalemap-2d-imagery-inspector" className="flex flex-col gap-px">
            <InspectorSection
              title="影像设置"
              open={imageryOpen}
              onOpenChange={setImageryOpen}
              onReset={() =>
                commitConfig((prev) => ({
                  ...prev,
                  showImagery: true,
                  imageryZIndex: 0,
                  imageryMinZoom: 0,
                  imageryMaxZoom: 19,
                  imageryProtocol: "default",
                }))
              }
            >
              <FieldGroup className="gap-1.5 px-2.5 py-2">
                <PropertyRow label="显示影像" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={cfg.showImagery !== false}
                    disabled={disabled}
                    aria-label="显示影像"
                    onCheckedChange={(showImagery) =>
                      commitConfig((prev) => ({ ...prev, showImagery }))
                    }
                  />
                </PropertyRow>
                <PropertyRow label="图层层级" disabled={disabled}>
                  <WhaleMapDraftNumberInput
                    min={-100}
                    max={999}
                    step={1}
                    value={cfg.imageryZIndex ?? 0}
                    fallback={0}
                    disabled={disabled}
                    ariaLabel="影像图层层级"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                    onCommit={(imageryZIndex) =>
                      commitConfig((prev) => ({ ...prev, imageryZIndex: Math.round(imageryZIndex) }))
                    }
                  />
                </PropertyRow>
                <PropertyRow label="显示层级" disabled={disabled}>
                  <div className="grid flex-1 grid-cols-2 gap-1.5">
                    <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1.5">
                      <span className="text-[10px] text-muted-foreground">min</span>
                      <WhaleMapDraftNumberInput
                        min={0}
                        max={19}
                        step="any"
                        value={cfg.imageryMinZoom ?? 0}
                        fallback={0}
                        disabled={disabled}
                        ariaLabel="影像最小显示层级"
                        className="h-6 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                        onCommit={(imageryMinZoom) =>
                          commitConfig((prev) => ({ ...prev, imageryMinZoom }))
                        }
                      />
                    </div>
                    <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1.5">
                      <span className="text-[10px] text-muted-foreground">max</span>
                      <WhaleMapDraftNumberInput
                        min={0}
                        max={19}
                        step="any"
                        value={cfg.imageryMaxZoom ?? 19}
                        fallback={19}
                        disabled={disabled}
                        ariaLabel="影像最大显示层级"
                        className="h-6 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                        onCommit={(imageryMaxZoom) =>
                          commitConfig((prev) => ({ ...prev, imageryMaxZoom }))
                        }
                      />
                    </div>
                  </div>
                </PropertyRow>
                <PropertyRow label="类型" disabled={disabled}>
                  <div className="grid flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-border">
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        commitConfig((prev) => ({ ...prev, imageryProtocol: "default" }))
                      }
                      className={`h-6 text-[11px] transition-colors ${
                        isTestImagery
                          ? "bg-[#1677ff] font-medium text-white"
                          : "bg-card text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      测试影像
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        commitConfig((prev) => ({
                          ...prev,
                          imageryProtocol:
                            prev.imageryProtocol === "default" ? "url-template" : prev.imageryProtocol,
                        }))
                      }
                      className={`h-6 text-[11px] transition-colors ${
                        !isTestImagery
                          ? "bg-[#1677ff] font-medium text-white"
                          : "bg-card text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      自定义
                    </button>
                  </div>
                </PropertyRow>
                {!isTestImagery && (
                  <>
                    <PropertyRow label="影像协议" disabled={disabled}>
                      <Select
                        value={cfg.imageryProtocol}
                        disabled={disabled}
                        onValueChange={(val) =>
                          commitConfig((prev) => ({
                            ...prev,
                            imageryProtocol: val as WhaleMapImageryProtocol,
                          }))
                        }
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label="自定义影像协议"
                          className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="url-template" className="text-xs">URL 模板 ({`{z}/{x}/{y}`})</SelectItem>
                          <SelectItem value="tianditu-wmts" className="text-xs">天地图 WMTS</SelectItem>
                          <SelectItem value="mapbox-mvt" className="text-xs">Mapbox MVT</SelectItem>
                          <SelectItem value="arcgis" className="text-xs">ArcGIS Rest</SelectItem>
                          <SelectItem value="supermap" className="text-xs">超图 SuperMap</SelectItem>
                          <SelectItem value="wms" className="text-xs">OGC WMS</SelectItem>
                        </SelectContent>
                      </Select>
                    </PropertyRow>
                    {cfg.imageryProtocol === "tianditu-wmts" ? (
                      <PropertyRow label="天地图 Key" disabled={disabled}>
                        <Input
                          value={cfg.tiandituKey}
                          disabled={disabled}
                          placeholder="填入天地图 tk"
                          className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                          onChange={(e) =>
                            commitConfig((prev) => ({ ...prev, tiandituKey: e.target.value }))
                          }
                        />
                      </PropertyRow>
                    ) : cfg.imageryProtocol === "mapbox-mvt" ? (
                      <PropertyRow label="Access Token" disabled={disabled}>
                        <Input
                          value={cfg.mapboxAccessToken}
                          disabled={disabled}
                          placeholder="pk.eyJ1..."
                          className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                          onChange={(e) =>
                            commitConfig((prev) => ({ ...prev, mapboxAccessToken: e.target.value }))
                          }
                        />
                      </PropertyRow>
                    ) : (
                      <PropertyRow label="服务地址" disabled={disabled}>
                        <CommitUrlInput
                          value={cfg.customServiceUrl}
                          disabled={disabled}
                          ariaLabel="影像自定义服务地址"
                          placeholder="https://.../{z}/{x}/{y}.png"
                          className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                          onCommit={(customServiceUrl) =>
                            commitConfig((prev) => ({ ...prev, customServiceUrl }))
                          }
                        />
                      </PropertyRow>
                    )}
                  </>
                )}
              </FieldGroup>
            </InspectorSection>

            <InspectorSection
              title="地图滤镜"
              open={imageryFilterOpen}
              onOpenChange={setImageryFilterOpen}
              onReset={() =>
                commitConfig((prev) => ({ ...prev, filter: createDefaultWhaleMap2dFilter() }))
              }
            >
              <FieldGroup className="gap-1.5 px-2.5 py-2">
                <PropertyRow label="使用滤镜" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={filter.enabled}
                    disabled={disabled}
                    aria-label="使用地图滤镜"
                    onCheckedChange={(enabled) =>
                      commitConfig((prev) => ({
                        ...prev,
                        filter: { ...(prev.filter ?? createDefaultWhaleMap2dFilter()), enabled },
                      }))
                    }
                  />
                </PropertyRow>
                {IMAGERY_FILTERS.map((f) => (
                  <PropertyRow key={f.key} label={f.label} disabled={disabled || !filter.enabled}>
                    <div className="flex min-w-0 flex-1 items-center gap-1.5">
                      <Slider
                        min={f.min}
                        max={f.max}
                        step={1}
                        disabled={disabled || !filter.enabled}
                        value={[filter[f.key]]}
                        onValueChange={([val]) =>
                          commitConfig((prev) => ({
                            ...prev,
                            filter: {
                              ...(prev.filter ?? createDefaultWhaleMap2dFilter()),
                              [f.key]: val ?? filter[f.key],
                            },
                          }))
                        }
                        className="min-w-0 flex-1"
                      />
                      <WhaleMapDraftNumberInput
                        min={f.min}
                        max={f.max}
                        step={1}
                        value={Math.round(filter[f.key])}
                        disabled={disabled || !filter.enabled}
                        ariaLabel={`滤镜 ${f.label}`}
                        className="h-5 w-12 shrink-0 rounded-[2px] px-1 text-right text-[10px]"
                        onCommit={(val) =>
                          commitConfig((prev) => ({
                            ...prev,
                            filter: {
                              ...(prev.filter ?? createDefaultWhaleMap2dFilter()),
                              [f.key]: val,
                            },
                          }))
                        }
                      />
                    </div>
                  </PropertyRow>
                ))}
              </FieldGroup>
            </InspectorSection>
          </div>
        )
      })()}

      {/* Wind vector field focused section */}
      {showWind && (
        <InspectorSection title="气象风场 · 双线性U/V粒子" open={windOpen} onOpenChange={setWindOpen}>
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="开启风场" disabled={disabled}>
              <Switch
                checked={cfg.windFieldEnabled}
                disabled={disabled}
                onCheckedChange={(v) => commitConfig((prev) => ({ ...prev, windFieldEnabled: v }))}
              />
            </PropertyRow>
            <PropertyRow label="粒子数 / 线宽" disabled={disabled}>
              <div className="flex flex-1 items-center gap-1">
                <WhaleMapDraftNumberInput
                  min={16}
                  max={420}
                  step="any"
                  value={cfg.windFieldParticleCount ?? 140}
                  fallback={140}
                  disabled={disabled}
                  ariaLabel="风场粒子数"
                  className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                  onCommit={(windFieldParticleCount) =>
                    commitConfig((prev) => ({ ...prev, windFieldParticleCount }))
                  }
                />
                <WhaleMapDraftNumberInput
                  min={0.6}
                  max={5}
                  step="any"
                  value={cfg.windFieldLineWidth ?? 1.4}
                  fallback={1.4}
                  disabled={disabled}
                  ariaLabel="风场线宽"
                  className="h-6 w-16 rounded-[2px] px-1.5 text-xs"
                  onCommit={(windFieldLineWidth) =>
                    commitConfig((prev) => ({ ...prev, windFieldLineWidth }))
                  }
                />
              </div>
            </PropertyRow>
            <PropertyRow label="速度 / 不透明" disabled={disabled}>
              <div className="flex flex-1 items-center gap-1">
                <WhaleMapDraftNumberInput
                  min={0.1}
                  max={5}
                  step="any"
                  value={cfg.windFieldSpeed ?? 1}
                  fallback={1}
                  disabled={disabled}
                  ariaLabel="风场速度"
                  className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                  onCommit={(windFieldSpeed) =>
                    commitConfig((prev) => ({ ...prev, windFieldSpeed }))
                  }
                />
                <WhaleMapDraftNumberInput
                  min={0.1}
                  max={1}
                  step="any"
                  value={cfg.windFieldOpacity ?? 0.78}
                  fallback={0.78}
                  disabled={disabled}
                  ariaLabel="风场不透明度"
                  className="h-6 w-16 rounded-[2px] px-1.5 text-xs"
                  onCommit={(windFieldOpacity) =>
                    commitConfig((prev) => ({ ...prev, windFieldOpacity }))
                  }
                />
              </div>
            </PropertyRow>
            <PropertyRow label="流线颜色" disabled={disabled}>
              <Input
                value={cfg.windFieldColor}
                disabled={disabled}
                className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) =>
                  commitConfig((prev) => ({ ...prev, windFieldColor: e.target.value }))
                }
              />
            </PropertyRow>
            <PropertyRow label="自定义U/V JSON" disabled={disabled}>
              <Input
                value={cfg.windFieldUvJson ?? ""}
                placeholder="留空使用内置东亚天气场"
                disabled={disabled}
                className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
                onChange={(e) =>
                  commitConfig((prev) => ({ ...prev, windFieldUvJson: e.target.value }))
                }
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>
      )}

      {/* Edit-mode 地图服务层 (`子组件组 | v4.7.14`) */}
      {isEditServiceRoot && (() => {
        const serviceHidden = (cfg.hiddenGroups ?? []).includes("service")
        const toggleHidden = (groupId: string, show: boolean) =>
          commitConfig((prev) => {
            const set = new Set(prev.hiddenGroups ?? [])
            if (show) set.delete(groupId)
            else set.add(groupId)
            return { ...prev, hiddenGroups: Array.from(set) }
          })
        return (
          <InspectorSection
            title="基本设置"
            open={serviceGroupOpen}
            onOpenChange={setServiceGroupOpen}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <PropertyRow label="是否显示" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={!serviceHidden}
                  disabled={disabled}
                  aria-label="显示地图服务层"
                  onCheckedChange={(checked) => toggleHidden("service", checked)}
                />
              </PropertyRow>
              <PropertyRow label="影像图层" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={cfg.showImagery !== false}
                  disabled={disabled}
                  onCheckedChange={(showImagery) => commitConfig((prev) => ({ ...prev, showImagery }))}
                />
              </PropertyRow>
              <PropertyRow label="气象热力图" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={Boolean(cfg.weatherHeatmap?.enabled)}
                  disabled={disabled}
                  onCheckedChange={(enabled) =>
                    commitConfig((prev) => ({
                      ...prev,
                      weatherHeatmap: { ...(prev.weatherHeatmap ?? { enabled }), enabled },
                    }))
                  }
                />
              </PropertyRow>
              <PropertyRow label="气象风场" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={cfg.windFieldEnabled}
                  disabled={disabled}
                  onCheckedChange={(windFieldEnabled) =>
                    commitConfig((prev) => ({ ...prev, windFieldEnabled }))
                  }
                />
              </PropertyRow>
              <PropertyRow label="波浪" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={Boolean(cfg.weatherWave?.enabled)}
                  disabled={disabled}
                  onCheckedChange={(enabled) =>
                    commitConfig((prev) => ({
                      ...prev,
                      weatherWave: { ...(prev.weatherWave ?? { enabled }), enabled },
                    }))
                  }
                />
              </PropertyRow>
              <PropertyRow label="等值线" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={Boolean(cfg.weatherIsoline?.enabled)}
                  disabled={disabled}
                  onCheckedChange={(enabled) =>
                    commitConfig((prev) => ({
                      ...prev,
                      weatherIsoline: { ...(prev.weatherIsoline ?? { enabled }), enabled },
                    }))
                  }
                />
              </PropertyRow>
            </FieldGroup>
          </InspectorSection>
        )
      })()}

      {/* KDE Heatmap focused section */}
      {showHeatCfg && (() => {
        const grad = cfg.heatmapGradient?.length
          ? cfg.heatmapGradient
          : ["#2563eb", "#06b6d4", "#22c55e", "#facc15", "#ef4444"]
        return (
          <div data-testid="whalemap-2d-heatmap-inspector" className="flex flex-col gap-px">
            <InspectorSection title="基本设置" open={heatCfgOpen} onOpenChange={setHeatCfgOpen}>
              <FieldGroup className="gap-1.5 px-2.5 py-2">
                <PropertyRow label="是否显示" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={cfg.heatmapVisible !== false}
                    disabled={disabled}
                    aria-label="显示热力图"
                    onCheckedChange={(heatmapVisible) =>
                      commitConfig((prev) => ({ ...prev, heatmapVisible }))
                    }
                  />
                </PropertyRow>
                <PropertyRow label="图层层级" disabled={disabled}>
                  <WhaleMapDraftNumberInput
                    min={-100}
                    max={999}
                    step={1}
                    value={cfg.heatmapZIndex ?? 60}
                    fallback={60}
                    disabled={disabled}
                    ariaLabel="热力图图层层级"
                    className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
                    onCommit={(heatmapZIndex) =>
                      commitConfig((prev) => ({ ...prev, heatmapZIndex: Math.round(heatmapZIndex) }))
                    }
                  />
                </PropertyRow>
                <PropertyRow label="显示层级" disabled={disabled}>
                  <div className="grid flex-1 grid-cols-2 gap-1">
                    <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1">
                      <span className="text-[10px] text-muted-foreground">min</span>
                      <WhaleMapDraftNumberInput
                        min={0}
                        max={22}
                        step="any"
                        value={cfg.heatmapMinZoom ?? 0}
                        fallback={0}
                        disabled={disabled}
                        ariaLabel="热力图最小显示层级"
                        className="h-5 border-0 bg-transparent px-0 text-[11px] shadow-none focus-visible:ring-0"
                        onCommit={(heatmapMinZoom) =>
                          commitConfig((prev) => ({ ...prev, heatmapMinZoom }))
                        }
                      />
                    </div>
                    <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1">
                      <span className="text-[10px] text-muted-foreground">max</span>
                      <WhaleMapDraftNumberInput
                        min={0}
                        max={22}
                        step="any"
                        value={cfg.heatmapMaxZoom ?? 19}
                        fallback={19}
                        disabled={disabled}
                        ariaLabel="热力图最大显示层级"
                        className="h-5 border-0 bg-transparent px-0 text-[11px] shadow-none focus-visible:ring-0"
                        onCommit={(heatmapMaxZoom) =>
                          commitConfig((prev) => ({ ...prev, heatmapMaxZoom }))
                        }
                      />
                    </div>
                  </div>
                </PropertyRow>
              </FieldGroup>
            </InspectorSection>
            <InspectorSection title="热力图设置" open={heatCfgOpen} onOpenChange={setHeatCfgOpen}>
              <FieldGroup className="gap-1.5 px-2.5 py-2">
                <PropertyRow label="热力圈大小 (px)" disabled={disabled}>
                  <WhaleMapDraftNumberInput
                    min={8}
                    max={160}
                    step="any"
                    value={cfg.heatmapRadiusPx ?? 28}
                    fallback={28}
                    disabled={disabled}
                    ariaLabel="热力半径"
                    className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
                    onCommit={(heatmapRadiusPx) =>
                      commitConfig((prev) => ({ ...prev, heatmapRadiusPx }))
                    }
                  />
                </PropertyRow>
                <PropertyRow label="模糊 / 透明度" disabled={disabled}>
                  <div className="flex flex-1 items-center gap-1">
                    <WhaleMapDraftNumberInput
                      min={0.15}
                      max={1.5}
                      step="any"
                      value={cfg.heatmapBlur ?? 0.85}
                      fallback={0.85}
                      disabled={disabled}
                      ariaLabel="热力模糊度"
                      className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                      onCommit={(heatmapBlur) =>
                        commitConfig((prev) => ({ ...prev, heatmapBlur }))
                      }
                    />
                    <WhaleMapDraftNumberInput
                      min={0.1}
                      max={1}
                      step="any"
                      value={cfg.heatmapOpacity ?? 0.82}
                      fallback={0.82}
                      disabled={disabled}
                      ariaLabel="热力透明度"
                      className="h-6 w-16 rounded-[2px] px-1.5 text-xs"
                      onCommit={(heatmapOpacity) =>
                        commitConfig((prev) => ({ ...prev, heatmapOpacity }))
                      }
                    />
                  </div>
                </PropertyRow>
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-muted-foreground">热力圈颜色</span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={disabled}
                      className="h-5 px-1.5 text-[10px]"
                      onClick={() =>
                        commitConfig((prev) => ({ ...prev, heatmapGradient: [...grad, "#ef4444"] }))
                      }
                    >
                      <Plus data-icon="inline-start" />
                      色标
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {grad.map((c, idx) => (
                      <div
                        key={`${idx}-${c}`}
                        className="flex items-center gap-0.5 rounded-[2px] border border-border bg-card px-1 py-0.5"
                      >
                        <input
                          type="color"
                          aria-label={`热力图色标 ${idx + 1}`}
                          disabled={disabled}
                          value={/^#[0-9a-fA-F]{6}$/.test(c) ? c : "#ef4444"}
                          onChange={(e) =>
                            commitConfig((prev) => ({
                              ...prev,
                              heatmapGradient: grad.map((x, i) => (i === idx ? e.target.value : x)),
                            }))
                          }
                          className="size-4 cursor-pointer rounded-[2px] border-0 bg-transparent p-0"
                        />
                        {grad.length > 2 && (
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label={`删除热力图色标 ${idx + 1}`}
                            onClick={() =>
                              commitConfig((prev) => ({
                                ...prev,
                                heatmapGradient: grad.filter((_, i) => i !== idx),
                              }))
                            }
                            className="text-muted-foreground hover:text-destructive"
                          >
                            <X className="size-2.5" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
                <PropertyRow label="色阶 (逗号分隔)" disabled={disabled}>
                  <Input
                    value={grad.join(",")}
                    placeholder="#2563eb,#06b6d4,#22c55e,#facc15,#ef4444"
                    disabled={disabled}
                    className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
                    onChange={(e) => {
                      const arr = e.target.value
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean)
                      commitConfig((prev) => ({ ...prev, heatmapGradient: arr }))
                    }}
                  />
                </PropertyRow>
              </FieldGroup>
            </InspectorSection>
          </div>
        )
      })()}

      {/* Meteorological GIS layers (气象热力图 / 波浪 / 等值线) */}
      {isEditing && targetKind === "weather-heatmap" && (
        <WeatherHeatmapEditor cfg={cfg} disabled={disabled} onCommit={commitConfig} />
      )}
      {isEditing && targetKind === "weather-wave" && (
        <WeatherWaveEditor cfg={cfg} disabled={disabled} onCommit={commitConfig} />
      )}
      {isEditing && targetKind === "weather-isoline" && (
        <WeatherIsolineEditor cfg={cfg} disabled={disabled} onCommit={commitConfig} />
      )}

      {/* Focused target editors for GIS service & plotting sub-layers */}
      {isEditing && targetKind === "mvt" && (
        <MvtServiceEditor
          cfg={cfg}
          disabled={disabled}
          popupCandidates={popupCandidates}
          onCommit={commitConfig}
        />
      )}
      {isEditing && targetKind === "wfs" && (
        <WfsServiceEditor
          cfg={cfg}
          disabled={disabled}
          popupCandidates={popupCandidates}
          onCommit={commitConfig}
        />
      )}
      {isEditing && targetKind === "custom-geojson" && (
        <CustomGeoJsonEditor
          cfg={cfg}
          disabled={disabled}
          popupCandidates={popupCandidates}
          onCommit={commitConfig}
        />
      )}
      {isEditing && targetKind === "basemap" && (
        <BasemapLayerEditor cfg={cfg} disabled={disabled} onCommit={commitConfig} />
      )}
      {isEditing && (targetKind === "flylines" || targetKind === "flyline") && (
        <FlylineLayerEditor
          cfg={cfg}
          selectedId={targetId}
          disabled={disabled}
          popupCandidates={popupCandidates}
          onCommit={commitConfig}
        />
      )}
      {isEditing && (targetKind === "polylines" || targetKind === "polyline") && (
        <PolylineLayerEditor
          cfg={cfg}
          selectedId={targetId}
          disabled={disabled}
          popupCandidates={popupCandidates}
          onCommit={commitConfig}
        />
      )}
      {isEditing && (targetKind === "circles" || targetKind === "circle") && (
        <ShapeLayerEditor
          cfg={cfg}
          kind="circle"
          selectedId={targetId}
          disabled={disabled}
          popupCandidates={popupCandidates}
          onCommit={commitConfig}
        />
      )}
      {isEditing && (targetKind === "polygons" || targetKind === "polygon") && (
        <ShapeLayerEditor
          cfg={cfg}
          kind="polygon"
          selectedId={targetId}
          disabled={disabled}
          popupCandidates={popupCandidates}
          onCommit={commitConfig}
        />
      )}
      {isEditing && (targetKind === "military-plots" || targetKind === "military-plot") && (
        <MilitaryPlotLayerEditor
          cfg={cfg}
          selectedId={targetId}
          disabled={disabled}
          popupCandidates={popupCandidates}
          onCommit={commitConfig}
        />
      )}
      {isEditing && (targetKind === "path-anims" || targetKind === "path-anim") && (
        <PathAnimLayerEditor
          cfg={cfg}
          selectedId={targetId}
          disabled={disabled}
          onCommit={commitConfig}
        />
      )}
      {isEditing && (targetKind === "elements" || targetKind === "element") && (
        <ElementLayerEditor
          cfg={cfg}
          selectedId={targetId}
          disabled={disabled}
          popupCandidates={popupCandidates}
          onCommit={commitConfig}
        />
      )}

      {showService && (
      <InspectorSection
        title="鲸地图 · 地图服务层"
        open={serviceOpen}
        onOpenChange={setServiceOpen}
        onReset={() =>
          commitConfig((prev) => ({
            ...defaultCfg,
            receiveSelection: prev.receiveSelection,
            markers: prev.markers,
            focusedMarkerId: prev.focusedMarkerId,
            focusedMarkerName: prev.focusedMarkerName,
            focusedCenter: prev.focusedCenter,
            measure: prev.measure,
          }))
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="影像接入协议" disabled={disabled}>
            <Select
              value={cfg.imageryProtocol}
              disabled={disabled}
              onValueChange={(val) =>
                commitConfig((prev) => ({
                  ...prev,
                  imageryProtocol: val as WhaleMapImageryProtocol,
                }))
              }
            >
              <SelectTrigger
                size="sm"
                aria-label="鲸地图影像协议"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="default" className="text-xs">
                  内置测试矢量底图
                </SelectItem>
                <SelectItem value="tianditu-wmts" className="text-xs">
                  标准协议 - WMTS (天地图)
                </SelectItem>
                <SelectItem value="mapbox-mvt" className="text-xs">
                  标准协议 - MVT (Mapbox)
                </SelectItem>
                <SelectItem value="url-template" className="text-xs">
                  URL 模板 ({`{z}/{x}/{y}`})
                </SelectItem>
                <SelectItem value="arcgis" className="text-xs">
                  ArcGIS Rest 服务
                </SelectItem>
                <SelectItem value="supermap" className="text-xs">
                  超图 SuperMap Rest
                </SelectItem>
                <SelectItem value="wms" className="text-xs">
                  标准协议 - WMS
                </SelectItem>
              </SelectContent>
            </Select>
          </PropertyRow>

          {cfg.imageryProtocol === "tianditu-wmts" && (
            <>
              <PropertyRow label="天地图图层" disabled={disabled}>
                <Select
                  value={cfg.tiandituLayer}
                  disabled={disabled}
                  onValueChange={(val) =>
                    commitConfig((prev) => ({
                      ...prev,
                      tiandituLayer: val as WhaleMapTiandituLayer,
                    }))
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="天地图图层"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="vec_w" className="text-xs">
                      矢量底图 (vec_w · 球面墨卡托)
                    </SelectItem>
                    <SelectItem value="img_w" className="text-xs">
                      卫星影像 (img_w · 球面墨卡托)
                    </SelectItem>
                    <SelectItem value="ter_w" className="text-xs">
                      地形晕渲 (ter_w · 球面墨卡托)
                    </SelectItem>
                    <SelectItem value="cva_w" className="text-xs">
                      矢量注记 (cva_w)
                    </SelectItem>
                    <SelectItem value="cia_w" className="text-xs">
                      影像注记 (cia_w)
                    </SelectItem>
                  </SelectContent>
                </Select>
              </PropertyRow>
              <PropertyRow label="天地图 Key" disabled={disabled}>
                <Input
                  value={cfg.tiandituKey}
                  disabled={disabled}
                  aria-label="天地图服务许可Key"
                  placeholder="填入天地图 tk 服务密钥"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) =>
                    commitConfig((prev) => ({ ...prev, tiandituKey: e.target.value }))
                  }
                />
              </PropertyRow>
            </>
          )}

          {cfg.imageryProtocol === "mapbox-mvt" && (
            <>
              <PropertyRow label="Access Token" disabled={disabled}>
                <Input
                  value={cfg.mapboxAccessToken}
                  disabled={disabled}
                  aria-label="Mapbox Access Token"
                  placeholder="pk.eyJ1Ijoi..."
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) =>
                    commitConfig((prev) => ({ ...prev, mapboxAccessToken: e.target.value }))
                  }
                />
              </PropertyRow>
              <PropertyRow label="Mapbox Style" disabled={disabled}>
                <Input
                  value={cfg.mapboxStyleUrl}
                  disabled={disabled}
                  aria-label="Mapbox Style URL"
                  placeholder="mapbox://styles/mapbox/dark-v11"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) =>
                    commitConfig((prev) => ({ ...prev, mapboxStyleUrl: e.target.value }))
                  }
                />
              </PropertyRow>
            </>
          )}

          {(cfg.imageryProtocol === "url-template" ||
            cfg.imageryProtocol === "arcgis" ||
            cfg.imageryProtocol === "supermap" ||
            cfg.imageryProtocol === "wms") && (
            <PropertyRow label="服务地址" disabled={disabled}>
              <CommitUrlInput
                value={cfg.customServiceUrl}
                disabled={disabled}
                ariaLabel="自定义地图服务地址"
                placeholder="https://.../{z}/{x}/{y}.png"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onCommit={(customServiceUrl) =>
                  commitConfig((prev) => ({ ...prev, customServiceUrl }))
                }
              />
            </PropertyRow>
          )}

          {resolvedUrl && (
            <div className="truncate rounded-[2px] border border-border/70 bg-card/50 px-1.5 py-1 font-mono text-[10px] text-muted-foreground" title={resolvedUrl}>
              {resolvedUrl}
            </div>
          )}

          <PropertyRow label="行政区划轮廓" disabled={disabled}>
            <Select
              value={cfg.regionScope}
              disabled={disabled}
              onValueChange={(val) =>
                commitConfig((prev) => ({
                  ...prev,
                  regionScope: val as WhaleMapRegionScope,
                }))
              }
            >
              <SelectTrigger
                size="sm"
                aria-label="行政区划轮廓范围"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="china" className="text-xs">
                  中国各省市轮廓
                </SelectItem>
                <SelectItem value="world" className="text-xs">
                  世界各国轮廓
                </SelectItem>
                <SelectItem value="usa" className="text-xs">
                  美国各州轮廓
                </SelectItem>
                <SelectItem value="custom" className="text-xs">
                  自定义区域 (GeoJSON)
                </SelectItem>
              </SelectContent>
            </Select>
          </PropertyRow>

          <PropertyRow label="GeoJSON地址" disabled={disabled}>
            <CommitUrlInput
              value={cfg.geoJsonUrl}
              disabled={disabled}
              ariaLabel="GeoJSON地址"
              placeholder="https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onCommit={(geoJsonUrl) =>
                commitConfig((prev) => ({ ...prev, geoJsonUrl }))
              }
            />
          </PropertyRow>

          <PropertyRow label="WFS要素服务" disabled={disabled}>
            <CommitUrlInput
              value={cfg.wfsUrl}
              disabled={disabled}
              ariaLabel="WFS GetFeature地址"
              placeholder="https://.../wfs?service=WFS&request=GetFeature..."
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onCommit={(wfsUrl) =>
                commitConfig((prev) => ({ ...prev, wfsUrl }))
              }
            />
          </PropertyRow>

          <PropertyRow label="动态风场流线" disabled={disabled}>
            <div className="flex items-center gap-1.5">
              <Wind className="size-3.5 text-sky-400" aria-hidden="true" />
              <Switch
                size="sm"
                checked={cfg.windFieldEnabled}
                disabled={disabled}
                aria-label="开启鲸地图风场"
                onCheckedChange={(v) =>
                  commitConfig((prev) => ({ ...prev, windFieldEnabled: v }))
                }
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
      )}

      {showMarkers && (() => {
        const mkStyle = cfg.markerLayerStyle ?? {}
        const patchMkStyle = (p: Partial<NonNullable<WhaleMap2dConfig["markerLayerStyle"]>>) =>
          commitConfig((prev) => ({
            ...prev,
            markerLayerStyle: { ...prev.markerLayerStyle, ...p },
          }))
        const mkLbl = mkStyle.label ?? {}
        return (
          <div data-testid="whalemap-2d-markers-inspector" className="flex flex-col gap-px">
            {isEditing && (
              <>
                <InspectorSection
                  title="基本设置"
                  open={markerGroupBasicOpen}
                  onOpenChange={setMarkerGroupBasicOpen}
                >
                  <FieldGroup className="gap-1.5 px-2.5 py-2">
                    <PropertyRow label="是否显示" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={mkStyle.visible !== false && !(cfg.hiddenGroups ?? []).includes("markers")}
                        disabled={disabled}
                        aria-label="显示基础标记组"
                        onCheckedChange={(visible) =>
                          commitConfig((prev) => ({
                            ...prev,
                            markerLayerStyle: { ...prev.markerLayerStyle, visible },
                            hiddenGroups: visible
                              ? (prev.hiddenGroups ?? []).filter((g) => g !== "markers")
                              : Array.from(new Set([...(prev.hiddenGroups ?? []), "markers"])),
                          }))
                        }
                      />
                    </PropertyRow>
                    <PropertyRow label="图层层级" disabled={disabled}>
                      <WhaleMapDraftNumberInput
                        min={-100}
                        max={999}
                        step={1}
                        value={mkStyle.zIndex ?? 100}
                        fallback={100}
                        disabled={disabled}
                        ariaLabel="标记组图层层级"
                        className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
                        onCommit={(zIndex) => patchMkStyle({ zIndex: Math.round(zIndex) })}
                      />
                    </PropertyRow>
                    <PropertyRow label="显示层级" disabled={disabled}>
                      <div className="grid flex-1 grid-cols-2 gap-1">
                        <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1">
                          <span className="text-[10px] text-muted-foreground">min</span>
                          <WhaleMapDraftNumberInput
                            min={0}
                            max={22}
                            step="any"
                            value={mkStyle.minZoom ?? 0}
                            fallback={0}
                            disabled={disabled}
                            ariaLabel="标记组最小层级"
                            className="h-5 border-0 bg-transparent px-0 text-[11px] shadow-none focus-visible:ring-0"
                            onCommit={(minZoom) => patchMkStyle({ minZoom })}
                          />
                        </div>
                        <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1">
                          <span className="text-[10px] text-muted-foreground">max</span>
                          <WhaleMapDraftNumberInput
                            min={0}
                            max={22}
                            step="any"
                            value={mkStyle.maxZoom ?? 19}
                            fallback={19}
                            disabled={disabled}
                            ariaLabel="标记组最大层级"
                            className="h-5 border-0 bg-transparent px-0 text-[11px] shadow-none focus-visible:ring-0"
                            onCommit={(maxZoom) => patchMkStyle({ maxZoom })}
                          />
                        </div>
                      </div>
                    </PropertyRow>
                    <PropertyRow label="是否可点击" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={mkStyle.clickable !== false}
                        disabled={disabled}
                        onCheckedChange={(clickable) => patchMkStyle({ clickable })}
                      />
                    </PropertyRow>
                    <PropertyRow label="点击切换视角" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={Boolean(mkStyle.switchViewOnClick)}
                        disabled={disabled}
                        onCheckedChange={(switchViewOnClick) => patchMkStyle({ switchViewOnClick })}
                      />
                    </PropertyRow>
                    {mkStyle.switchViewOnClick && (
                      <PropertyRow label="时长(ms) / 层级" disabled={disabled}>
                        <div className="grid flex-1 grid-cols-2 gap-1">
                          <WhaleMapDraftNumberInput
                            min={100}
                            max={3000}
                            step={50}
                            value={mkStyle.switchDurationMs ?? 500}
                            fallback={500}
                            disabled={disabled}
                            ariaLabel="标记切换时长"
                            className="h-6 rounded-[2px] px-1.5 text-xs"
                            onCommit={(switchDurationMs) => patchMkStyle({ switchDurationMs })}
                          />
                          <WhaleMapDraftNumberInput
                            min={1}
                            max={19}
                            step={0.5}
                            value={mkStyle.switchZoom ?? 12}
                            fallback={12}
                            disabled={disabled}
                            ariaLabel="标记切换层级"
                            className="h-6 rounded-[2px] px-1.5 text-xs"
                            onCommit={(switchZoom) => patchMkStyle({ switchZoom })}
                          />
                        </div>
                      </PropertyRow>
                    )}
                    <PropertyRow label="同时选中" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={Boolean(mkStyle.multiSelect)}
                        disabled={disabled}
                        onCheckedChange={(multiSelect) => patchMkStyle({ multiSelect })}
                      />
                    </PropertyRow>
                    <PropertyRow label="隐藏区域外标记" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={Boolean(cfg.hideMarkersOutsideRegion)}
                        disabled={disabled}
                        onCheckedChange={(hideMarkersOutsideRegion) =>
                          commitConfig((prev) => ({ ...prev, hideMarkersOutsideRegion }))
                        }
                      />
                    </PropertyRow>
                  </FieldGroup>
                </InspectorSection>

                <InspectorSection
                  title="聚合设置"
                  open={markerClusterOpen}
                  onOpenChange={setMarkerClusterOpen}
                  dimmed={!cfg.clusterEnabled}
                  switchControl={{
                    checked: Boolean(cfg.clusterEnabled),
                    disabled,
                    ariaLabel: "开启标记聚合",
                    onCheckedChange: (clusterEnabled) =>
                      commitConfig((prev) => ({ ...prev, clusterEnabled })),
                  }}
                >
                  <FieldGroup className="gap-1.5 px-2.5 py-2">
                    <PropertyRow label="聚合距离 (px)" disabled={disabled}>
                      <WhaleMapDraftNumberInput
                        min={16}
                        max={200}
                        step={4}
                        value={cfg.clusterDistancePx ?? 56}
                        fallback={56}
                        disabled={disabled}
                        ariaLabel="聚合距离"
                        className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
                        onCommit={(clusterDistancePx) =>
                          commitConfig((prev) => ({ ...prev, clusterDistancePx }))
                        }
                      />
                    </PropertyRow>
                    <PropertyRow label="切换时长 (ms)" disabled={disabled}>
                      <WhaleMapDraftNumberInput
                        min={100}
                        max={3000}
                        step={50}
                        value={mkStyle.clusterSwitchDurationMs ?? 450}
                        fallback={450}
                        disabled={disabled}
                        ariaLabel="聚合切换时长"
                        className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
                        onCommit={(clusterSwitchDurationMs) =>
                          patchMkStyle({ clusterSwitchDurationMs })
                        }
                      />
                    </PropertyRow>
                    <PropertyRow label="数字色 / 字号" disabled={disabled}>
                      <div className="flex flex-1 items-center gap-1">
                        <Input
                          value={mkStyle.clusterTextColor ?? "#ffffff"}
                          disabled={disabled}
                          className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                          onChange={(e) => patchMkStyle({ clusterTextColor: e.target.value })}
                        />
                        <WhaleMapDraftNumberInput
                          min={9}
                          max={24}
                          value={mkStyle.clusterFontSize ?? 12}
                          fallback={12}
                          disabled={disabled}
                          className="h-6 w-14 rounded-[2px] px-1 text-xs"
                          onCommit={(clusterFontSize) => patchMkStyle({ clusterFontSize })}
                        />
                      </div>
                    </PropertyRow>
                    <PropertyRow label="聚合图标" disabled={disabled}>
                      <CommitUrlInput
                        value={mkStyle.clusterIconUrl ?? ""}
                        placeholder="/kits/map2d/icons/..."
                        disabled={disabled}
                        ariaLabel="聚合标记图片"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
                        onCommit={(clusterIconUrl) => patchMkStyle({ clusterIconUrl })}
                      />
                    </PropertyRow>
                  </FieldGroup>
                </InspectorSection>

                <InspectorSection
                  title="标记样式"
                  open={markerStyleOpen}
                  onOpenChange={setMarkerStyleOpen}
                >
                  <FieldGroup className="gap-1.5 px-2.5 py-2">
                    <div className="grid grid-cols-3 gap-1 rounded-[2px] border border-border bg-muted/30 p-0.5">
                      {(
                        [
                          ["default", "默认"],
                          ["hover", "悬停时"],
                          ["selected", "选中后"],
                        ] as const
                      ).map(([tab, label]) => (
                        <button
                          key={tab}
                          type="button"
                          disabled={disabled}
                          onClick={() => setMarkerStyleTab(tab)}
                          className={`h-6 rounded-[2px] text-[11px] font-medium transition-colors ${
                            markerStyleTab === tab
                              ? "bg-[#1677ff] text-white"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <PropertyRow label="标记图片" disabled={disabled}>
                      <CommitUrlInput
                        value={mkStyle.iconUrl ?? ""}
                        placeholder="留空使用矢量图钉"
                        disabled={disabled}
                        ariaLabel="标记样式图片"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
                        onCommit={(iconUrl) => patchMkStyle({ iconUrl })}
                      />
                    </PropertyRow>
                    <PropertyRow label="图标尺寸 W / H" disabled={disabled}>
                      <div className="grid flex-1 grid-cols-2 gap-1">
                        <WhaleMapDraftNumberInput
                          min={8}
                          max={120}
                          value={
                            markerStyleTab === "hover"
                              ? (mkStyle.hoverIconSize?.[0] ?? 32)
                              : markerStyleTab === "selected"
                                ? (mkStyle.selectedIconSize?.[0] ?? 36)
                                : (mkStyle.iconSize?.[0] ?? 28)
                          }
                          fallback={28}
                          disabled={disabled}
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onCommit={(w) => {
                            if (markerStyleTab === "hover") {
                              patchMkStyle({ hoverIconSize: [w, mkStyle.hoverIconSize?.[1] ?? 32] })
                            } else if (markerStyleTab === "selected") {
                              patchMkStyle({
                                selectedIconSize: [w, mkStyle.selectedIconSize?.[1] ?? 36],
                              })
                            } else {
                              patchMkStyle({ iconSize: [w, mkStyle.iconSize?.[1] ?? 28] })
                            }
                          }}
                        />
                        <WhaleMapDraftNumberInput
                          min={8}
                          max={120}
                          value={
                            markerStyleTab === "hover"
                              ? (mkStyle.hoverIconSize?.[1] ?? 32)
                              : markerStyleTab === "selected"
                                ? (mkStyle.selectedIconSize?.[1] ?? 36)
                                : (mkStyle.iconSize?.[1] ?? 28)
                          }
                          fallback={28}
                          disabled={disabled}
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onCommit={(h) => {
                            if (markerStyleTab === "hover") {
                              patchMkStyle({ hoverIconSize: [mkStyle.hoverIconSize?.[0] ?? 32, h] })
                            } else if (markerStyleTab === "selected") {
                              patchMkStyle({
                                selectedIconSize: [mkStyle.selectedIconSize?.[0] ?? 36, h],
                              })
                            } else {
                              patchMkStyle({ iconSize: [mkStyle.iconSize?.[0] ?? 28, h] })
                            }
                          }}
                        />
                      </div>
                    </PropertyRow>
                    <PropertyRow label="显示文本" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={mkLbl.visible !== false}
                        disabled={disabled}
                        onCheckedChange={(visible) => patchMkStyle({ label: { ...mkLbl, visible } })}
                      />
                    </PropertyRow>
                    {mkLbl.visible !== false && (
                      <PropertyRow label="文字色 / 字号" disabled={disabled}>
                        <div className="flex flex-1 items-center gap-1">
                          <Input
                            value={mkLbl.color ?? "#f8fafc"}
                            disabled={disabled}
                            className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                            onChange={(e) =>
                              patchMkStyle({ label: { ...mkLbl, color: e.target.value } })
                            }
                          />
                          <WhaleMapDraftNumberInput
                            min={8}
                            max={24}
                            value={mkLbl.fontSize ?? 11}
                            fallback={11}
                            disabled={disabled}
                            className="h-6 w-14 rounded-[2px] px-1 text-xs"
                            onCommit={(fontSize) =>
                              patchMkStyle({ label: { ...mkLbl, fontSize } })
                            }
                          />
                        </div>
                      </PropertyRow>
                    )}
                  </FieldGroup>
                </InspectorSection>

                <InspectorSection
                  title="面板设置"
                  open={markerPanelOpen}
                  onOpenChange={setMarkerPanelOpen}
                >
                  <FieldGroup className="gap-1.5 px-2.5 py-2">
                    <PropertyRow label="绑定弹窗面板" disabled={disabled}>
                      <Select
                        value={mkStyle.popupLayerId || "__none__"}
                        disabled={disabled}
                        onValueChange={(v) =>
                          patchMkStyle({ popupLayerId: v === "__none__" ? undefined : v })
                        }
                      >
                        <SelectTrigger size="sm" aria-label="标记组绑定弹窗" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__" className="text-xs">未绑定弹窗</SelectItem>
                          {popupCandidates.map((pop) => (
                            <SelectItem key={pop.id} value={pop.id} className="text-xs">
                              {pop.name || pop.id}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </PropertyRow>
                    <PropertyRow label="显示方式" disabled={disabled}>
                      <div className="grid flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-border">
                        {(
                          [
                            ["follow", "二维跟随"],
                            ["fixed", "二维固定"],
                          ] as const
                        ).map(([mode, lbl]) => (
                          <button
                            key={mode}
                            type="button"
                            disabled={disabled}
                            onClick={() => patchMkStyle({ popupDisplayMode: mode })}
                            className={`h-6 text-[11px] transition-colors ${
                              (mkStyle.popupDisplayMode ?? "follow") === mode
                                ? "bg-[#1677ff] font-medium text-white"
                                : "bg-card text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                    </PropertyRow>
                    <PropertyRow label="面板偏移 X / Y" disabled={disabled}>
                      <div className="grid flex-1 grid-cols-2 gap-1">
                        <WhaleMapDraftNumberInput
                          value={mkStyle.popupOffset?.[0] ?? 0}
                          fallback={0}
                          disabled={disabled}
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onCommit={(x) =>
                            patchMkStyle({ popupOffset: [x, mkStyle.popupOffset?.[1] ?? -12] })
                          }
                        />
                        <WhaleMapDraftNumberInput
                          value={mkStyle.popupOffset?.[1] ?? -12}
                          fallback={-12}
                          disabled={disabled}
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onCommit={(y) =>
                            patchMkStyle({ popupOffset: [mkStyle.popupOffset?.[0] ?? 0, y] })
                          }
                        />
                      </div>
                    </PropertyRow>
                  </FieldGroup>
                </InspectorSection>
              </>
            )}

            <InspectorSection
              title="鲸地图 · 标绘与搜索定位联动"
              open={overlayOpen}
              onOpenChange={setOverlayOpen}
              onReset={() =>
                commitConfig((prev) => ({
                  ...prev,
                  receiveSelection: defaultCfg.receiveSelection,
                  markers: defaultCfg.markers,
                  focusedMarkerId: undefined,
                  focusedMarkerName: undefined,
                  focusedCenter: undefined,
                }))
              }
            >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="接收选中传递" disabled={disabled}>
            <Switch
              size="sm"
              checked={cfg.receiveSelection}
              disabled={disabled}
              aria-label="接收搜索框选中传递"
              onCheckedChange={(v) =>
                commitConfig((prev) => ({ ...prev, receiveSelection: v }))
              }
            />
          </PropertyRow>

          {cfg.focusedMarkerName && (
            <div className="flex items-center justify-between gap-1 rounded-[2px] border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] text-sky-200">
              <span className="truncate">
                已定位标记：{cfg.focusedMarkerName}
              </span>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={disabled}
                className="h-5 px-1.5 text-[10px]"
                onClick={() =>
                  commitConfig((prev) => ({
                    ...prev,
                    focusedMarkerId: undefined,
                    focusedMarkerName: undefined,
                    focusedCenter: undefined,
                  }))
                }
              >
                复位
              </Button>
            </div>
          )}

          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted-foreground">
              标记点列表 ({cfg.markers.length})
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              className="h-5 rounded-[2px] px-1.5 text-[10px]"
              onClick={() =>
                commitConfig((prev) => ({
                  ...prev,
                  markers: [
                    ...prev.markers,
                    {
                      id: `wm-mk-${Date.now().toString(36)}`,
                      name: `标记点${prev.markers.length + 1}`,
                      lon: 120.1551,
                      lat: 30.2741,
                      color: "#38bdf8",
                    },
                  ],
                }))
              }
            >
              <Plus className="mr-0.5 size-3" aria-hidden="true" />
              添加标记
            </Button>
          </div>

          <div className="flex flex-col gap-1">
            {cfg.markers.map((mk) => {
              const isFocused = cfg.focusedMarkerId === mk.id
              return (
                <div
                  key={mk.id}
                  className="flex flex-col gap-1 rounded-[2px] border border-border/80 bg-card/60 p-1.5"
                >
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={disabled}
                      title="点击定位至该标记点"
                      onClick={() =>
                        commitConfig((prev) => ({
                          ...prev,
                          focusedMarkerId: mk.id,
                          focusedMarkerName: mk.name,
                          focusedCenter: [mk.lon, mk.lat],
                        }))
                      }
                      className="shrink-0 text-sky-400 hover:text-sky-300"
                    >
                      <MapPin className="size-3.5" aria-hidden="true" />
                    </button>
                    <Input
                      value={mk.name}
                      disabled={disabled}
                      aria-label={`标记名称 ${mk.name}`}
                      className="h-5 min-w-0 flex-1 rounded-[2px] px-1 text-[11px]"
                      onChange={(e) =>
                        commitConfig((prev) => ({
                          ...prev,
                          markers: prev.markers.map((item) =>
                            item.id === mk.id ? { ...item, name: e.target.value } : item,
                          ),
                        }))
                      }
                    />
                    {isFocused && (
                      <Badge variant="outline" className="h-4 border-sky-400/50 px-1 text-[9px] text-sky-300">
                        定位中
                      </Badge>
                    )}
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={disabled}
                      aria-label={`删除标记 ${mk.name}`}
                      onClick={() =>
                        commitConfig((prev) => ({
                          ...prev,
                          markers: prev.markers.filter((item) => item.id !== mk.id),
                        }))
                      }
                    >
                      <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-1">
                    <WhaleMapDraftNumberInput
                      step="any"
                      value={mk.lon}
                      disabled={disabled}
                      ariaLabel={`标记经度 ${mk.name}`}
                      className="h-5 rounded-[2px] px-1 font-mono text-[10px]"
                      onCommit={(lon) =>
                        commitConfig((prev) => ({
                          ...prev,
                          markers: prev.markers.map((item) =>
                            item.id === mk.id ? { ...item, lon } : item,
                          ),
                        }))
                      }
                    />
                    <WhaleMapDraftNumberInput
                      step="any"
                      value={mk.lat}
                      disabled={disabled}
                      ariaLabel={`标记纬度 ${mk.name}`}
                      className="h-5 rounded-[2px] px-1 font-mono text-[10px]"
                      onCommit={(lat) =>
                        commitConfig((prev) => ({
                          ...prev,
                          markers: prev.markers.map((item) =>
                            item.id === mk.id ? { ...item, lat } : item,
                          ),
                        }))
                      }
                    />
                  </div>
                  {popupCandidates.length > 0 && (
                    <Select
                      value={mk.popupLayerId || "__none__"}
                      disabled={disabled}
                      onValueChange={(val) =>
                        commitConfig((prev) => ({
                          ...prev,
                          markers: prev.markers.map((item) =>
                            item.id === mk.id
                              ? { ...item, popupLayerId: val === "__none__" ? undefined : val }
                              : item,
                          ),
                        }))
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label={`标记弹窗 ${mk.name}`}
                        className="h-5 rounded-[2px] px-1 text-[10px] data-[size=sm]:h-5"
                      >
                        <SelectValue placeholder="绑定弹窗组件..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__" className="text-xs">
                          未绑定弹窗
                        </SelectItem>
                        {popupCandidates.map((pop) => (
                          <SelectItem key={pop.id} value={pop.id} className="text-xs">
                            {pop.name || pop.id}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              )
            })}
          </div>
        </FieldGroup>
      </InspectorSection>
          </div>
        )
      })()}

      {showMeasure && (
      <InspectorSection
        title="鲸地图 · 空间测绘 (距离 / 面积 / 坐标)"
        open={measureOpen}
        onOpenChange={setMeasureOpen}
        onReset={() =>
          commitConfig((prev) => ({
            ...prev,
            measure: defaultCfg.measure,
          }))
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="测绘工具" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              {(
                [
                  ["none", "关闭"],
                  ["distance", "距离"],
                  ["area", "面积"],
                  ["coordinate", "坐标"],
                ] as const
              ).map(([m, lbl]) => (
                <Button
                  key={m}
                  type="button"
                  size="xs"
                  variant={cfg.measure.mode === m ? "default" : "outline"}
                  disabled={disabled}
                  className="h-6 flex-1 rounded-[2px] px-1.5 text-[11px]"
                  onClick={() => {
                    commitConfig((prev) => ({
                      ...prev,
                      measure: {
                        ...prev.measure,
                        mode: m as WhaleMapMeasureMode,
                        points: m === prev.measure.mode ? prev.measure.points : [],
                      },
                    }))
                    if (isEditing && onSelectTool) {
                      onSelectTool(
                        m === "distance"
                          ? "measure-distance"
                          : m === "area"
                            ? "measure-area"
                            : m === "coordinate"
                              ? "measure-coordinate"
                              : "select",
                      )
                    }
                  }}
                >
                  {lbl}
                </Button>
              ))}
            </div>
          </PropertyRow>

          <PropertyRow label="显示测绘层" disabled={disabled}>
            <Switch
              size="sm"
              checked={cfg.measure.visible}
              disabled={disabled}
              aria-label="显示鲸地图测绘"
              onCheckedChange={(v) =>
                commitConfig((prev) => ({
                  ...prev,
                  measure: { ...prev.measure, visible: v },
                }))
              }
            />
          </PropertyRow>

          <PropertyRow label="线条宽度 / 点大小" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 gap-1">
              <WhaleMapDraftNumberInput
                step="any"
                min={1}
                max={16}
                value={cfg.measure.lineWidth}
                fallback={3}
                disabled={disabled}
                ariaLabel="测绘线条宽度"
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onCommit={(lineWidth) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, lineWidth },
                  }))
                }
              />
              <WhaleMapDraftNumberInput
                step="any"
                min={2}
                max={20}
                value={cfg.measure.pointSize}
                fallback={5}
                disabled={disabled}
                ariaLabel="测绘点大小"
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onCommit={(pointSize) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, pointSize },
                  }))
                }
              />
            </div>
          </PropertyRow>

          <PropertyRow label="线条颜色 / 经过点" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1.5">
              <Input
                value={cfg.measure.lineColor}
                disabled={disabled}
                aria-label="测绘线条颜色"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, lineColor: e.target.value },
                  }))
                }
              />
              <Switch
                size="sm"
                checked={cfg.measure.showPoints}
                disabled={disabled}
                aria-label="测绘显示经过点"
                onCheckedChange={(showPoints) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, showPoints },
                  }))
                }
              />
            </div>
          </PropertyRow>

          <PropertyRow label="点色 / 填充色" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 gap-1">
              <Input
                value={cfg.measure.pointColor}
                disabled={disabled}
                aria-label="测绘点颜色"
                className="h-6 rounded-[2px] px-1.5 font-mono text-[10px]"
                onChange={(e) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, pointColor: e.target.value },
                  }))
                }
              />
              <Input
                value={cfg.measure.areaFillColor}
                disabled={disabled}
                aria-label="测绘面积填充色"
                className="h-6 rounded-[2px] px-1.5 font-mono text-[10px]"
                onChange={(e) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, areaFillColor: e.target.value },
                  }))
                }
              />
            </div>
          </PropertyRow>

          <div className="pt-1 text-[10px] font-medium text-muted-foreground">文字样式</div>
          <PropertyRow label="文字色 / 字号" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <Input
                value={cfg.measure.textColor}
                disabled={disabled}
                aria-label="测绘文字颜色"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, textColor: e.target.value },
                  }))
                }
              />
              <WhaleMapDraftNumberInput
                min={8}
                max={28}
                value={cfg.measure.fontSize}
                fallback={12}
                disabled={disabled}
                ariaLabel="测绘文字字号"
                className="h-6 w-14 rounded-[2px] px-1 text-xs"
                onCommit={(fontSize) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, fontSize },
                  }))
                }
              />
            </div>
          </PropertyRow>
          <PropertyRow label="背景色 / 下标" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <Input
                value={cfg.measure.bgColor}
                disabled={disabled}
                aria-label="测绘文字背景色"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, bgColor: e.target.value },
                  }))
                }
              />
              <WhaleMapDraftNumberInput
                min={6}
                max={20}
                value={cfg.measure.subscriptSize}
                fallback={10}
                disabled={disabled}
                ariaLabel="测绘下标字号"
                className="h-6 w-14 rounded-[2px] px-1 text-xs"
                onCommit={(subscriptSize) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, subscriptSize },
                  }))
                }
              />
            </div>
          </PropertyRow>
          <PropertyRow label="偏移 (X / Y)" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 gap-1">
              <WhaleMapDraftNumberInput
                value={cfg.measure.offset[0]}
                fallback={0}
                disabled={disabled}
                ariaLabel="测绘文字X偏移"
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onCommit={(x) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, offset: [x, prev.measure.offset[1]] },
                  }))
                }
              />
              <WhaleMapDraftNumberInput
                value={cfg.measure.offset[1]}
                fallback={-14}
                disabled={disabled}
                ariaLabel="测绘文字Y偏移"
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onCommit={(y) =>
                  commitConfig((prev) => ({
                    ...prev,
                    measure: { ...prev.measure, offset: [prev.measure.offset[0], y] },
                  }))
                }
              />
            </div>
          </PropertyRow>

          {cfg.measure.points.length > 0 && (
            <div className="flex flex-col gap-1 rounded-[2px] border border-border/80 bg-card/60 p-1.5 text-[11px]">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1 font-medium text-sky-300">
                  <Ruler className="size-3" aria-hidden="true" />
                  {cfg.measure.mode === "area"
                    ? `面积: ${areaStats.formattedArea}`
                    : cfg.measure.mode === "coordinate"
                      ? `坐标: ${formatWhaleMapLonLat(cfg.measure.points[cfg.measure.points.length - 1]![0], cfg.measure.points[cfg.measure.points.length - 1]![1])}`
                      : `总距离: ${distStats.formattedTotal}`}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  className="h-5 px-1.5 text-[10px]"
                  onClick={() =>
                    commitConfig((prev) => ({
                      ...prev,
                      measure: { ...prev.measure, points: [] },
                    }))
                  }
                >
                  清空点位
                </Button>
              </div>
            </div>
          )}
        </FieldGroup>
      </InspectorSection>
      )}

      {isEditAdminOutline && (() => {
        const adminOutline = cfg.outline ?? createDefaultWhaleMap2dOutline(layer.presetId)
        const adminLayerStyle = cfg.adminLayerStyle ?? {}
        const patchAdminLayerStyle = (
          p: Partial<NonNullable<WhaleMap2dConfig["adminLayerStyle"]>>,
        ) =>
          commitConfig((prev) => ({
            ...prev,
            adminLayerStyle: { ...prev.adminLayerStyle, ...p },
          }))
        const adminGroupKey =
          targetKind === "world-outline"
            ? "world-outline"
            : targetKind === "usa-outline"
              ? "usa-outline"
              : "admin-china"
        const adminHidden = (cfg.hiddenGroups ?? []).includes(adminGroupKey)
        const drillPad = cfg.drillPadding ?? [150, 150, 150, 150]
        const patchAdminOutline = (patch: Partial<typeof adminOutline>) =>
          commitConfig((prev) => ({
            ...prev,
            outline: {
              ...(prev.outline ?? createDefaultWhaleMap2dOutline(layer.presetId)),
              ...patch,
            },
          }))
        const updatePadSide = (idx: 0 | 1 | 2 | 3, val: number) =>
          commitConfig((prev) => {
            const cur: [number, number, number, number] = [...(prev.drillPadding ?? [150, 150, 150, 150])]
            cur[idx] = val
            return { ...prev, drillPadding: cur }
          })
        return (
          <div data-testid="whalemap-2d-admin-inspector" className="flex flex-col gap-px">
            {/* 1. 基本设置 */}
            <InspectorSection
              title="基本设置"
              open={adminBasicOpen}
              onOpenChange={setAdminBasicOpen}
            >
              <FieldGroup className="gap-1.5 px-2.5 py-2">
                <PropertyRow label="是否显示" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={!adminHidden}
                    disabled={disabled}
                    aria-label="是否显示行政区划轮廓"
                    onCheckedChange={(checked) =>
                      commitConfig((prev) => {
                        const set = new Set(prev.hiddenGroups ?? [])
                        if (checked) set.delete(adminGroupKey)
                        else set.add(adminGroupKey)
                        return { ...prev, hiddenGroups: Array.from(set) }
                      })
                    }
                  />
                </PropertyRow>
                <PropertyRow label="开启3D模式" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={Boolean(cfg.enable3dContour || adminLayerStyle.enable3dShadow)}
                    disabled={disabled}
                    aria-label="行政区划开启3D模式"
                    onCheckedChange={(checked) =>
                      commitConfig((prev) => ({
                        ...prev,
                        enable3dContour: checked,
                        adminLayerStyle: { ...prev.adminLayerStyle, enable3dShadow: checked },
                      }))
                    }
                  />
                </PropertyRow>
                <PropertyRow label="图层层级" disabled={disabled}>
                  <WhaleMapDraftNumberInput
                    min={0}
                    max={9999}
                    step={1}
                    value={cfg.adminZIndex ?? 300}
                    fallback={300}
                    disabled={disabled}
                    ariaLabel="行政区划图层层级"
                    className="h-6 w-24 rounded-[2px] px-1.5 text-xs"
                    onCommit={(adminZIndex) =>
                      commitConfig((prev) => ({ ...prev, adminZIndex: Math.round(adminZIndex) }))
                    }
                  />
                </PropertyRow>
                <PropertyRow label="显示层级" disabled={disabled}>
                  <div className="grid flex-1 grid-cols-2 gap-1">
                    <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1">
                      <span className="text-[10px] text-muted-foreground">min</span>
                      <WhaleMapDraftNumberInput
                        min={0}
                        max={22}
                        step={0.5}
                        value={cfg.adminMinZoom ?? 0}
                        fallback={0}
                        disabled={disabled}
                        ariaLabel="最小显示层级"
                        className="h-6 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                        onCommit={(adminMinZoom) =>
                          commitConfig((prev) => ({ ...prev, adminMinZoom }))
                        }
                      />
                    </div>
                    <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1">
                      <span className="text-[10px] text-muted-foreground">max</span>
                      <WhaleMapDraftNumberInput
                        min={0}
                        max={22}
                        step={0.5}
                        value={cfg.adminMaxZoom ?? 19}
                        fallback={19}
                        disabled={disabled}
                        ariaLabel="最大显示层级"
                        className="h-6 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                        onCommit={(adminMaxZoom) =>
                          commitConfig((prev) => ({ ...prev, adminMaxZoom }))
                        }
                      />
                    </div>
                  </div>
                </PropertyRow>
                <PropertyRow label="可点击" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={cfg.geoJsonClickable !== false}
                    disabled={disabled}
                    aria-label="行政区划可点击"
                    onCheckedChange={(geoJsonClickable) =>
                      commitConfig((prev) => ({ ...prev, geoJsonClickable }))
                    }
                  />
                </PropertyRow>
                <PropertyRow label="区域可同时选中" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={Boolean(adminLayerStyle.multiSelect)}
                    disabled={disabled}
                    aria-label="区域可同时选中"
                    onCheckedChange={(multiSelect) => patchAdminLayerStyle({ multiSelect })}
                  />
                </PropertyRow>
              </FieldGroup>
            </InspectorSection>

            {/* 2. 下钻设置 */}
            <InspectorSection
              title="下钻设置"
              open={adminDrillOpen}
              onOpenChange={setAdminDrillOpen}
            >
              <FieldGroup className="gap-1.5 px-2.5 py-2">
                <PropertyRow label="下钻切换" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={cfg.drillEnabled !== false}
                    disabled={disabled}
                    aria-label="下钻切换"
                    onCheckedChange={(checked) =>
                      commitConfig((prev) => ({ ...prev, drillEnabled: checked }))
                    }
                  />
                </PropertyRow>
                <PropertyRow label="右键返回" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={cfg.rightClickBack !== false}
                    disabled={disabled}
                    aria-label="右键返回"
                    onCheckedChange={(checked) =>
                      commitConfig((prev) => ({ ...prev, rightClickBack: checked }))
                    }
                  />
                </PropertyRow>
                <PropertyRow label="下钻触发方式" disabled={disabled}>
                  <div className="grid flex-1 grid-cols-2 gap-1">
                    {(
                      [
                        ["double", "双击"],
                        ["single", "单击"],
                      ] as const
                    ).map(([mode, label]) => (
                      <Button
                        key={mode}
                        type="button"
                        size="xs"
                        variant={(cfg.drillTrigger ?? "double") === mode ? "default" : "outline"}
                        disabled={disabled}
                        aria-label={`下钻触发方式 ${label}`}
                        className="h-6 rounded-[2px] px-1.5 text-[11px]"
                        onClick={() =>
                          commitConfig((prev) => ({ ...prev, drillTrigger: mode }))
                        }
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                </PropertyRow>
                <PropertyRow label="切换时长" disabled={disabled}>
                  <div className="flex flex-1 items-center gap-1">
                    <WhaleMapDraftNumberInput
                      min={100}
                      max={3000}
                      step={50}
                      value={cfg.drillDurationMs ?? 500}
                      fallback={500}
                      disabled={disabled}
                      ariaLabel="下钻切换时长"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                      onCommit={(drillDurationMs) =>
                        commitConfig((prev) => ({ ...prev, drillDurationMs }))
                      }
                    />
                    <span className="shrink-0 text-[10px] text-muted-foreground">毫秒</span>
                  </div>
                </PropertyRow>
                <PropertyRow label="视窗内边距" disabled={disabled}>
                  <div className="grid flex-1 grid-cols-2 gap-1">
                    {(
                      [
                        [0, "上"],
                        [1, "右"],
                        [2, "下"],
                        [3, "左"],
                      ] as const
                    ).map(([idx, lbl]) => (
                      <div
                        key={lbl}
                        className="flex items-center gap-0.5 rounded-[2px] border border-border bg-background px-1"
                      >
                        <span className="text-[10px] text-muted-foreground">{lbl}</span>
                        <WhaleMapDraftNumberInput
                          min={0}
                          max={600}
                          step={10}
                          value={drillPad[idx] ?? 150}
                          fallback={150}
                          disabled={disabled}
                          ariaLabel={`视窗内边距${lbl}`}
                          className="h-5 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                          onCommit={(val) => updatePadSide(idx, val)}
                        />
                        <span className="text-[9px] text-muted-foreground">px</span>
                      </div>
                    ))}
                  </div>
                </PropertyRow>
                <PropertyRow label="瓦片裁剪模式" disabled={disabled}>
                  <Select
                    value={cfg.maskMode ?? "full"}
                    disabled={disabled}
                    onValueChange={(v) =>
                      commitConfig((prev) => ({
                        ...prev,
                        maskMode: v as WhaleMap2dConfig["maskMode"],
                      }))
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="行政区划瓦片裁剪模式"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="full" className="text-xs">全图瓦片</SelectItem>
                      <SelectItem value="dim-outside" className="text-xs">区域外暗化遮罩</SelectItem>
                      <SelectItem value="clip-inside" className="text-xs">仅显示下钻轮廓内瓦片</SelectItem>
                    </SelectContent>
                  </Select>
                </PropertyRow>
                <PropertyRow label="返回按钮" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={cfg.showBackButton !== false}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      commitConfig((prev) => ({ ...prev, showBackButton: checked }))
                    }
                  />
                </PropertyRow>
                {cfg.showBackButton !== false && (
                  <>
                    <PropertyRow label="返回文本" disabled={disabled}>
                      <Input
                        value={cfg.backButtonText ?? "返回上一级"}
                        disabled={disabled}
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                        onChange={(e) =>
                          commitConfig((prev) => ({ ...prev, backButtonText: e.target.value }))
                        }
                      />
                    </PropertyRow>
                    <PropertyRow label="按钮尺寸 W / H" disabled={disabled}>
                      <div className="grid flex-1 grid-cols-2 gap-1">
                        <WhaleMapDraftNumberInput
                          min={24}
                          max={240}
                          value={adminLayerStyle.backBtnWidth ?? 88}
                          fallback={88}
                          disabled={disabled}
                          ariaLabel="返回按钮宽度"
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onCommit={(backBtnWidth) => patchAdminLayerStyle({ backBtnWidth })}
                        />
                        <WhaleMapDraftNumberInput
                          min={20}
                          max={80}
                          value={adminLayerStyle.backBtnHeight ?? 28}
                          fallback={28}
                          disabled={disabled}
                          ariaLabel="返回按钮高度"
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onCommit={(backBtnHeight) => patchAdminLayerStyle({ backBtnHeight })}
                        />
                      </div>
                    </PropertyRow>
                    <PropertyRow label="按钮位置 X / Y" disabled={disabled}>
                      <div className="grid flex-1 grid-cols-2 gap-1">
                        <WhaleMapDraftNumberInput
                          min={0}
                          max={1200}
                          value={adminLayerStyle.backBtnX ?? 16}
                          fallback={16}
                          disabled={disabled}
                          ariaLabel="返回按钮X位置"
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onCommit={(backBtnX) => patchAdminLayerStyle({ backBtnX })}
                        />
                        <WhaleMapDraftNumberInput
                          min={0}
                          max={800}
                          value={adminLayerStyle.backBtnY ?? 16}
                          fallback={16}
                          disabled={disabled}
                          ariaLabel="返回按钮Y位置"
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onCommit={(backBtnY) => patchAdminLayerStyle({ backBtnY })}
                        />
                      </div>
                    </PropertyRow>
                    <PropertyRow label="按钮背景色" disabled={disabled}>
                      <Input
                        value={adminLayerStyle.backBtnBgColor ?? "#1677ffcc"}
                        disabled={disabled}
                        className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                        onChange={(e) => patchAdminLayerStyle({ backBtnBgColor: e.target.value })}
                      />
                    </PropertyRow>
                  </>
                )}
              </FieldGroup>
            </InspectorSection>

            {/* 3. 全局样式 */}
            <InspectorSection
              title="全局样式"
              open={adminGlobalStyleOpen}
              onOpenChange={setAdminGlobalStyleOpen}
            >
              <FieldGroup className="gap-1.5 px-2.5 py-2">
                <div className="grid grid-cols-3 gap-1 rounded-[2px] border border-border bg-muted/30 p-0.5">
                  {(
                    [
                      ["default", "默认"],
                      ["hover", "悬停时"],
                      ["selected", "选中后"],
                    ] as const
                  ).map(([tab, label]) => (
                    <button
                      key={tab}
                      type="button"
                      disabled={disabled}
                      onClick={() => setAdminStyleTab(tab)}
                      className={`h-6 rounded-[2px] text-[11px] font-medium transition-colors ${
                        adminStyleTab === tab
                          ? "bg-primary text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* 文字样式 */}
                <div className="pt-1 text-[10px] font-medium text-muted-foreground">文字样式</div>
                <PropertyRow label="显示区域文字" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={adminOutline.showLabels}
                    disabled={disabled}
                    onCheckedChange={(showLabels) => patchAdminOutline({ showLabels })}
                  />
                </PropertyRow>
                {adminOutline.showLabels && (
                  <PropertyRow label="文字色 / 字号" disabled={disabled}>
                    <div className="flex flex-1 items-center gap-1">
                      <Input
                        value={adminOutline.labelColor}
                        disabled={disabled}
                        aria-label="轮廓文字颜色"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                        onChange={(e) => patchAdminOutline({ labelColor: e.target.value })}
                      />
                      <WhaleMapDraftNumberInput
                        min={8}
                        max={20}
                        step={0.5}
                        value={adminOutline.labelSize}
                        fallback={10.5}
                        disabled={disabled}
                        ariaLabel="轮廓文字字号"
                        className="h-6 w-14 rounded-[2px] px-1 text-xs"
                        onCommit={(labelSize) => patchAdminOutline({ labelSize })}
                      />
                    </div>
                  </PropertyRow>
                )}

                {/* 边界样式 (外轮廓线 + 内分界线) */}
                <div className="pt-1 text-[10px] font-medium text-muted-foreground">边界样式</div>
                <PropertyRow label="内分界线 / 粗细" disabled={disabled}>
                  <div className="flex flex-1 items-center gap-1">
                    <Input
                      value={adminOutline.borderColor}
                      disabled={disabled}
                      aria-label="轮廓边界线颜色"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                      onChange={(e) => patchAdminOutline({ borderColor: e.target.value })}
                    />
                    <WhaleMapDraftNumberInput
                      min={0.5}
                      max={8}
                      step={0.5}
                      value={adminOutline.borderWidth ?? 1}
                      fallback={1}
                      disabled={disabled}
                      ariaLabel="内分界线线宽"
                      className="h-6 w-14 rounded-[2px] px-1 text-xs"
                      onCommit={(borderWidth) => patchAdminOutline({ borderWidth })}
                    />
                  </div>
                </PropertyRow>
                <PropertyRow label="外轮廓线 / 粗细" disabled={disabled}>
                  <div className="flex flex-1 items-center gap-1">
                    <Input
                      value={adminOutline.outerBorderColor || adminOutline.outerGlowColor}
                      disabled={disabled}
                      aria-label="轮廓外轮廓线颜色"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                      onChange={(e) => patchAdminOutline({ outerBorderColor: e.target.value })}
                    />
                    <WhaleMapDraftNumberInput
                      min={0}
                      max={8}
                      step={0.2}
                      value={adminOutline.outerBorderWidth ?? 1.4}
                      fallback={1.4}
                      disabled={disabled}
                      ariaLabel="外轮廓线线宽"
                      className="h-6 w-14 rounded-[2px] px-1 text-xs"
                      onCommit={(outerBorderWidth) => patchAdminOutline({ outerBorderWidth })}
                    />
                  </div>
                </PropertyRow>
                <PropertyRow label="外发光颜色 / 强度" disabled={disabled}>
                  <div className="flex flex-1 items-center gap-1">
                    <Input
                      value={adminOutline.outerGlowColor}
                      disabled={disabled}
                      aria-label="轮廓外发光颜色"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                      onChange={(e) => patchAdminOutline({ outerGlowColor: e.target.value })}
                    />
                    <WhaleMapDraftNumberInput
                      min={0}
                      max={4}
                      step={0.2}
                      value={adminOutline.outerGlowStrength ?? 1}
                      fallback={1}
                      disabled={disabled}
                      ariaLabel="轮廓外发光强度"
                      className="h-6 w-14 rounded-[2px] px-1 text-xs"
                      onCommit={(outerGlowStrength) => patchAdminOutline({ outerGlowStrength })}
                    />
                  </div>
                </PropertyRow>

                {/* 背景样式 */}
                <div className="pt-1 text-[10px] font-medium text-muted-foreground">背景样式</div>
                <PropertyRow label="填充类型" disabled={disabled}>
                  <div className="grid flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-border">
                    {(
                      [
                        ["color", "颜色"],
                        ["image", "图片"],
                      ] as const
                    ).map(([mode, lbl]) => (
                      <button
                        key={mode}
                        type="button"
                        disabled={disabled}
                        onClick={() => patchAdminOutline({ fillType: mode })}
                        className={`h-6 text-[11px] transition-colors ${
                          (adminOutline.fillType ?? "color") === mode
                            ? "bg-[#1677ff] font-medium text-white"
                            : "bg-card text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </PropertyRow>
                {adminOutline.fillType === "image" && (
                  <PropertyRow label="填充图片" disabled={disabled}>
                    <CommitUrlInput
                      value={adminOutline.fillImageUrl ?? ""}
                      placeholder="https://.../bg.png"
                      disabled={disabled}
                      ariaLabel="轮廓背景图片"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
                      onCommit={(fillImageUrl) => patchAdminOutline({ fillImageUrl })}
                    />
                  </PropertyRow>
                )}
                <PropertyRow
                  label={
                    adminStyleTab === "hover"
                      ? "悬停填充色"
                      : adminStyleTab === "selected"
                        ? "选中填充色"
                        : "区域填充色"
                  }
                  disabled={disabled}
                >
                  <Input
                    value={
                      adminStyleTab === "hover"
                        ? adminOutline.hoverFillColor
                        : adminStyleTab === "selected"
                          ? adminOutline.selectedFillColor
                          : adminOutline.baseFillColor
                    }
                    disabled={disabled}
                    aria-label="轮廓背景填充色"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                    onChange={(e) => {
                      const val = e.target.value
                      if (adminStyleTab === "hover") {
                        patchAdminOutline({ hoverFillColor: val })
                      } else if (adminStyleTab === "selected") {
                        patchAdminOutline({ selectedFillColor: val })
                      } else {
                        patchAdminOutline({ baseFillColor: val })
                      }
                    }}
                  />
                </PropertyRow>

                {/* 小地图 */}
                <div className="pt-1 text-[10px] font-medium text-muted-foreground">小地图</div>
                <PropertyRow label="南海诸岛小地图" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={cfg.showSouthChinaSea !== false}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      commitConfig((prev) => ({ ...prev, showSouthChinaSea: checked }))
                    }
                  />
                </PropertyRow>
              </FieldGroup>
            </InspectorSection>

            {/* 4. 数据样式 */}
            <InspectorSection
              title="数据样式"
              open={adminDataStyleOpen}
              onOpenChange={setAdminDataStyleOpen}
            >
              <FieldGroup className="gap-1.5 px-2.5 py-2">
                <PropertyRow label="色阶模式" disabled={disabled}>
                  <Select
                    value={adminOutline.colorMode ?? "adaptive"}
                    disabled={disabled}
                    onValueChange={(v) =>
                      patchAdminOutline({ colorMode: v as "adaptive" | "custom" })
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="行政区划数据色阶模式"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="adaptive" className="text-xs">自适应色阶</SelectItem>
                      <SelectItem value="custom" className="text-xs">自定义区间色阶</SelectItem>
                    </SelectContent>
                  </Select>
                </PropertyRow>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-muted-foreground">
                    色阶区间 ({adminOutline.ranges.length})
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    onClick={() =>
                      patchAdminOutline({
                        colorMode: "custom",
                        ranges: [...adminOutline.ranges, { max: 100, fillColor: "#2563eb" }],
                      })
                    }
                  >
                    <Plus data-icon="inline-start" />
                    添加区间
                  </Button>
                </div>
                {adminOutline.ranges.map((r, idx) => (
                  <div key={idx} className="flex items-center gap-1">
                    <Input
                      type="number"
                      placeholder="下限"
                      value={r.min ?? ""}
                      disabled={disabled}
                      className="h-5 w-12 rounded-[2px] px-1 text-[10px]"
                      onChange={(e) => {
                        const raw = e.target.value.trim()
                        patchAdminOutline({
                          ranges: adminOutline.ranges.map((x, i) =>
                            i === idx ? { ...x, min: raw === "" ? null : Number(raw) } : x,
                          ),
                        })
                      }}
                    />
                    <Input
                      type="number"
                      placeholder="上限"
                      value={r.max ?? ""}
                      disabled={disabled}
                      className="h-5 w-12 rounded-[2px] px-1 text-[10px]"
                      onChange={(e) => {
                        const raw = e.target.value.trim()
                        patchAdminOutline({
                          ranges: adminOutline.ranges.map((x, i) =>
                            i === idx ? { ...x, max: raw === "" ? null : Number(raw) } : x,
                          ),
                        })
                      }}
                    />
                    <Input
                      value={r.fillColor}
                      disabled={disabled}
                      className="h-5 min-w-0 flex-1 rounded-[2px] px-1 font-mono text-[10px]"
                      onChange={(e) =>
                        patchAdminOutline({
                          ranges: adminOutline.ranges.map((x, i) =>
                            i === idx ? { ...x, fillColor: e.target.value } : x,
                          ),
                        })
                      }
                    />
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={disabled}
                      aria-label={`删除数据色阶 ${idx + 1}`}
                      onClick={() =>
                        patchAdminOutline({
                          ranges: adminOutline.ranges.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  </div>
                ))}
                <div className="flex items-center justify-between border-t border-border/60 pt-1.5">
                  <span className="text-[11px] text-muted-foreground">
                    区域数据 ({adminOutline.data.length})
                  </span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    onClick={() =>
                      patchAdminOutline({
                        data: [
                          ...adminOutline.data,
                          { name: "浙江省", adcode: "330000", value: 96 },
                        ],
                      })
                    }
                  >
                    <Plus data-icon="inline-start" />
                    新增行
                  </Button>
                </div>
                {adminOutline.data.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-1">
                    <Input
                      value={row.name}
                      disabled={disabled}
                      placeholder="地区"
                      className="h-5 min-w-0 flex-1 rounded-[2px] px-1 text-[10px]"
                      onChange={(e) =>
                        patchAdminOutline({
                          data: adminOutline.data.map((x, i) =>
                            i === idx ? { ...x, name: e.target.value } : x,
                          ),
                        })
                      }
                    />
                    <Input
                      value={row.adcode ?? ""}
                      disabled={disabled}
                      placeholder="编码"
                      className="h-5 w-14 rounded-[2px] px-1 font-mono text-[10px]"
                      onChange={(e) =>
                        patchAdminOutline({
                          data: adminOutline.data.map((x, i) =>
                            i === idx ? { ...x, adcode: e.target.value } : x,
                          ),
                        })
                      }
                    />
                    <Input
                      type="number"
                      value={row.value}
                      disabled={disabled}
                      className="h-5 w-12 rounded-[2px] px-1 text-[10px]"
                      onChange={(e) =>
                        patchAdminOutline({
                          data: adminOutline.data.map((x, i) =>
                            i === idx ? { ...x, value: Number(e.target.value) || 0 } : x,
                          ),
                        })
                      }
                    />
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="ghost"
                      disabled={disabled}
                      aria-label={`删除行政数据行 ${idx + 1}`}
                      onClick={() =>
                        patchAdminOutline({
                          data: adminOutline.data.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      <Trash2 className="size-3" />
                    </Button>
                  </div>
                ))}
              </FieldGroup>
            </InspectorSection>

                {/* 5. 面板设置 */}
            <InspectorSection
              title="面板设置"
              open={adminPanelOpen}
              onOpenChange={setAdminPanelOpen}
            >
              <FieldGroup className="gap-1.5 px-2.5 py-2">
                <PropertyRow label="点击弹窗面板" disabled={disabled}>
                  <Select
                    value={cfg.adminPopupLayerId || "__none__"}
                    disabled={disabled}
                    onValueChange={(val) =>
                      commitConfig((prev) => ({
                        ...prev,
                        adminPopupLayerId: val === "__none__" ? undefined : val,
                      }))
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="行政区划弹窗面板"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue placeholder="未绑定弹窗面板" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__" className="text-xs">未绑定弹窗</SelectItem>
                      {popupCandidates.map((pop) => (
                        <SelectItem key={pop.id} value={pop.id} className="text-xs">
                          {pop.name || pop.id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </PropertyRow>
                <PropertyRow label="显示方式" disabled={disabled}>
                  <div className="grid flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-border">
                    {(
                      [
                        ["follow", "二维跟随"],
                        ["fixed", "二维固定"],
                      ] as const
                    ).map(([mode, lbl]) => (
                      <button
                        key={mode}
                        type="button"
                        disabled={disabled}
                        onClick={() => patchAdminLayerStyle({ popupDisplayMode: mode })}
                        className={`h-6 text-[11px] transition-colors ${
                          (adminLayerStyle.popupDisplayMode ?? "follow") === mode
                            ? "bg-[#1677ff] font-medium text-white"
                            : "bg-card text-muted-foreground hover:text-foreground"
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </PropertyRow>
                <PropertyRow label="面板偏移 X / Y" disabled={disabled}>
                  <div className="grid flex-1 grid-cols-2 gap-1">
                    <WhaleMapDraftNumberInput
                      value={adminLayerStyle.popupOffset?.[0] ?? 0}
                      fallback={0}
                      disabled={disabled}
                      ariaLabel="行政区划面板X偏移"
                      className="h-6 rounded-[2px] px-1.5 text-xs"
                      onCommit={(x) =>
                        patchAdminLayerStyle({
                          popupOffset: [x, adminLayerStyle.popupOffset?.[1] ?? -12],
                        })
                      }
                    />
                    <WhaleMapDraftNumberInput
                      value={adminLayerStyle.popupOffset?.[1] ?? -12}
                      fallback={-12}
                      disabled={disabled}
                      ariaLabel="行政区划面板Y偏移"
                      className="h-6 rounded-[2px] px-1.5 text-xs"
                      onCommit={(y) =>
                        patchAdminLayerStyle({
                          popupOffset: [adminLayerStyle.popupOffset?.[0] ?? 0, y],
                        })
                      }
                    />
                  </div>
                </PropertyRow>
              </FieldGroup>
            </InspectorSection>
          </div>
        )
      })()}

      {isOutline && (
        <OutlineMapInspector
          presetId={layer.presetId}
          cfg={cfg}
          disabled={disabled}
          popupCandidates={popupCandidates}
          onDrillToRegion={onDrillToRegion}
          onCommit={commitConfig}
        />
      )}

      {showScene && (
        <Map2dSceneSection
          cfg={cfg}
          disabled={disabled}
          sceneMode={isEditScene}
          liveCamera={liveCamera}
          onCommit={commitConfig}
          onCaptureCamera={onCaptureCamera}
          onJumpToPreset={onJumpToPreset}
        />
      )}

      {showFilterPlot && (
        <Map2dFilterAndPlotSection
          cfg={cfg}
          disabled={disabled}
          onCommit={commitConfig}
        />
      )}

      {!isOutline && (showAll || targetKind === "imagery" || targetKind === "service-root") && (
        <div className="px-2.5 py-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={disabled}
            className="w-full"
            onClick={() => {
              if (onOpenImageryImport) {
                onOpenImageryImport()
              } else {
                setImportDialogOpen(true)
              }
            }}
          >
            导入自定义影像服务...
          </Button>
        </div>
      )}

      {!onOpenImageryImport && (
        <Map2dImageryImportDialog
          open={importDialogOpen}
          initialConfig={cfg}
          onOpenChange={setImportDialogOpen}
          onImport={(patch) => commitConfig((prev) => ({ ...prev, ...patch }))}
        />
      )}
    </div>
  )
}
