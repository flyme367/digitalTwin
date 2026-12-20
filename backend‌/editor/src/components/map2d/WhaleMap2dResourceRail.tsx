import { useMemo, useState } from "react"
import {
  Activity,
  Boxes,
  ChevronRight,
  Circle,
  Flame,
  Globe,
  Hexagon,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  MapPin,
  MoveRight,
  Plus,
  Route,
  Ruler,
  Search,
  Shield,
  Sparkles,
  Spline,
  Waves,
  Wind,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"
import {
  MAP2D_BASE_MARKERS,
  MAP2D_ELEMENT_CATEGORIES,
  MAP2D_ELEMENT_ICONS,
  MAP2D_FLYLINE_PRESETS,
  MAP2D_GIS_SERVICES,
  MAP2D_MEASURE_PRESETS,
  MAP2D_MILITARY_PRESETS,
  MAP2D_POI_ICONS,
  MAP2D_POLYLINE_PRESETS,
  MAP2D_SHAPE_PRESETS,
  type Map2dWeatherSubGroup,
} from "@/lib/whaleMap2dCatalog"
import type { WhaleMap2dPlotTool } from "@/components/WhaleMap2dEditHud"
import {
  applyWhaleMapThemeSwitch,
  type Map2dSelectedTarget,
  type WhaleMap2dConfig,
  type WhaleMapMilitaryPlotKind,
} from "@/lib/whaleMap2dRuntime"

export type WhaleMap2dRailTab = "all" | "element" | "gis" | "plot" | "motion"

export type WhaleMap2dResourceRailProps = {
  disabled?: boolean
  /** Defaults to `true` for standalone SSR/unit tests; pass `false` in live edit mode to match ShanHaiBi's collapsed rail. */
  defaultOpen?: boolean
  /** Live WASM camera center `[lon, lat]` so newly added elements & POI markers land in the current drilled-down viewport. */
  liveCameraCenter?: [number, number] | null
  onCommitConfig?: (updater: (prev: WhaleMap2dConfig) => WhaleMap2dConfig) => void
  onSelectTool?: (tool: WhaleMap2dPlotTool) => void
  onSelectMilitaryKind?: (kind: WhaleMapMilitaryPlotKind) => void
  onSelectTarget?: (target: Map2dSelectedTarget) => void
  onOpenImageryImport?: () => void
  onNotify?: (message: string) => void
  onDrawerOpenChange?: (open: boolean) => void
  className?: string
}

const ELEMENT_TAB_COUNT = MAP2D_ELEMENT_ICONS.length
/** Exact ShanHaiBi GIS count: 2 影像 + 3 行政区划 + 4 气象 + 1 图片 = 10. */
const GIS_TAB_COUNT = MAP2D_GIS_SERVICES.length
/** Exact ShanHaiBi 标绘 count: 52 标记 + 2 飞线 + 8 线段 + 2 图形 + 9 军事标记 + 1 热力图 + 3 测绘 = 77. */
const PLOT_TAB_COUNT =
  MAP2D_BASE_MARKERS.length +
  MAP2D_POI_ICONS.length +
  MAP2D_FLYLINE_PRESETS.length +
  MAP2D_POLYLINE_PRESETS.length +
  MAP2D_SHAPE_PRESETS.length +
  MAP2D_MILITARY_PRESETS.length +
  1 +
  MAP2D_MEASURE_PRESETS.length
const MOTION_TAB_COUNT = 1

const RAIL_TABS: ReadonlyArray<{
  id: WhaleMap2dRailTab
  label: string
  count: number
  icon: typeof LayoutGrid
}> = [
  {
    id: "all",
    label: "全部",
    count: ELEMENT_TAB_COUNT + GIS_TAB_COUNT + PLOT_TAB_COUNT + MOTION_TAB_COUNT,
    icon: LayoutGrid,
  },
  { id: "element", label: "元素", count: ELEMENT_TAB_COUNT, icon: Boxes },
  { id: "gis", label: "GIS", count: GIS_TAB_COUNT, icon: Globe },
  { id: "plot", label: "标绘", count: PLOT_TAB_COUNT, icon: MapPin },
  { id: "motion", label: "动效", count: MOTION_TAB_COUNT, icon: Sparkles },
]

const GIS_SUBTYPES = ["影像", "矢量", "行政区划", "气象", "图片"] as const
const WEATHER_GROUPS: readonly ("全部" | Map2dWeatherSubGroup)[] = ["全部", "热力图", "粒子", "等值线"]
const PLOT_SUBTYPES = ["标记", "飞线", "线段", "图形", "军事标记", "热力图", "测绘"] as const
const MARKER_GROUPS = ["全部", "主题标记", "通用标记"] as const

export function WhaleMap2dResourceRail({
  disabled = false,
  defaultOpen = true,
  liveCameraCenter = null,
  onCommitConfig,
  onSelectTool,
  onSelectMilitaryKind,
  onSelectTarget,
  onOpenImageryImport,
  onNotify,
  onDrawerOpenChange,
  className,
}: WhaleMap2dResourceRailProps) {
  const [activeTab, setActiveTab] = useState<WhaleMap2dRailTab | null>(
    defaultOpen ? "all" : null,
  )
  const [query, setQuery] = useState("")
  const [elementCategory, setElementCategory] = useState<string>(MAP2D_ELEMENT_CATEGORIES[0])
  const [gisSubType, setGisSubType] = useState<string>("影像")
  const [weatherGroup, setWeatherGroup] = useState<"全部" | Map2dWeatherSubGroup>("全部")
  const [plotSubType, setPlotSubType] = useState<string>("标记")
  const [markerGroup, setMarkerGroup] = useState<string>("全部")

  const q = query.trim().toLowerCase()
  const isFloatingDrawer = !defaultOpen

  const handleSelectTab = (tab: WhaleMap2dRailTab) => {
    const next = activeTab === tab && isFloatingDrawer ? null : tab
    setActiveTab(next)
    onDrawerOpenChange?.(next !== null)
  }

  const closeDrawer = () => {
    setActiveTab(null)
    onDrawerOpenChange?.(false)
  }

  const filteredElements = useMemo(
    () =>
      MAP2D_ELEMENT_ICONS.filter(
        (item) =>
          (activeTab === "all" || Boolean(q) || item.category === elementCategory) &&
          (!q || item.name.toLowerCase().includes(q) || item.category.toLowerCase().includes(q)),
      ),
    [activeTab, elementCategory, q],
  )

  const filteredPois = useMemo(
    () =>
      MAP2D_POI_ICONS.filter(
        (item) =>
          (markerGroup === "全部" || markerGroup === item.group) &&
          (!q || item.name.toLowerCase().includes(q)),
      ),
    [markerGroup, q],
  )

  const filteredBaseMarkers = useMemo(
    () =>
      MAP2D_BASE_MARKERS.filter(
        (item) =>
          markerGroup === "全部" && (!q || item.name.toLowerCase().includes(q)),
      ),
    [markerGroup, q],
  )

  const filteredGis = useMemo(
    () =>
      MAP2D_GIS_SERVICES.filter((item) => {
        if (activeTab === "gis" && item.subType !== gisSubType) return false
        if (
          activeTab === "gis" &&
          gisSubType === "气象" &&
          weatherGroup !== "全部" &&
          item.weatherGroup !== weatherGroup
        ) {
          return false
        }
        if (q && !item.name.toLowerCase().includes(q) && !item.desc.toLowerCase().includes(q)) {
          return false
        }
        return true
      }),
    [activeTab, gisSubType, weatherGroup, q],
  )

  const addElementIcon = (item: (typeof MAP2D_ELEMENT_ICONS)[number]) => {
    const newId = `el-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`
    onCommitConfig?.((prev) => ({
      ...prev,
      elements: [
        ...(prev.elements ?? []),
        {
          id: newId,
          name: item.name,
          iconUrl: item.url,
          lon: Number((liveCameraCenter?.[0] ?? prev.center?.[0] ?? 105.95).toFixed(4)),
          lat: Number((liveCameraCenter?.[1] ?? prev.center?.[1] ?? 36.75).toFixed(4)),
          size: 40,
          width: 40,
          height: 40,
          zIndex: 120,
          minZoom: 0,
          maxZoom: 19,
          visible: true,
          clickable: true,
          rotationDeg: 0,
          autoRotate: false,
          showLabel: true,
          color: "#38bdf8",
        },
      ],
    }))
    onSelectTarget?.({ kind: "element", id: newId })
    onNotify?.(`已添加元素「${item.name}」`)
    if (isFloatingDrawer) closeDrawer()
  }

  const armMilitaryPlot = (kind: WhaleMapMilitaryPlotKind, name: string) => {
    onSelectMilitaryKind?.(kind)
    onSelectTool?.("military")
    onSelectTarget?.({ kind: "military-plots" })
    onNotify?.(`已启用「${name}」标绘：在地图上依次点击落点，点击「完成」落图`)
    if (isFloatingDrawer) closeDrawer()
  }

  const handleGisClick = (id: string) => {
    if (id === "gis-arcgis-sat") {
      onCommitConfig?.((prev) => ({
        ...applyWhaleMapThemeSwitch(prev, "satellite"),
        imageryProtocol: "default",
        showImagery: true,
      }))
      onSelectTarget?.({ kind: "imagery" })
      onNotify?.("已切换影像底图为「ArcGIS卫星」")
    } else if (id === "gis-mapbox-vec") {
      onCommitConfig?.((prev) => ({
        ...applyWhaleMapThemeSwitch(prev, "blueblack"),
        imageryProtocol: "default",
        showImagery: true,
      }))
      onSelectTarget?.({ kind: "imagery" })
      onNotify?.("已切换影像底图为「Mapbox矢量」")
    } else if (id === "gis-admin-china") {
      onCommitConfig?.((prev) => ({ ...prev, regionScope: "china" }))
      onSelectTarget?.({ kind: "admin-root" })
      onNotify?.("已切换行政区划为「中国各省市轮廓」")
    } else if (id === "gis-admin-world") {
      onCommitConfig?.((prev) => ({ ...prev, regionScope: "world" }))
      onSelectTarget?.({ kind: "world-outline" })
      onNotify?.("已切换行政区划为「世界各国轮廓」")
    } else if (id === "gis-admin-usa") {
      onCommitConfig?.((prev) => ({ ...prev, regionScope: "usa" }))
      onSelectTarget?.({ kind: "usa-outline" })
      onNotify?.("已切换行政区划为「美国各州轮廓」")
    } else if (id === "gis-weather-heatmap") {
      onCommitConfig?.((prev) => ({
        ...prev,
        weatherHeatmap: {
          zIndex: 90,
          minZoom: 0,
          maxZoom: 19,
          radiusPx: 34,
          blur: 0.85,
          opacity: 0.72,
          ...prev.weatherHeatmap,
          enabled: true,
        },
      }))
      onSelectTarget?.({ kind: "weather-heatmap" })
      onNotify?.("已开启「气象热力图」图层")
    } else if (id === "gis-weather-wind") {
      onCommitConfig?.((prev) => ({ ...prev, windFieldEnabled: true }))
      onSelectTarget?.({ kind: "wind-field" })
      onNotify?.("已开启气象「风场」粒子流线")
    } else if (id === "gis-weather-wave") {
      onCommitConfig?.((prev) => ({
        ...prev,
        weatherWave: {
          zIndex: 92,
          minZoom: 0,
          maxZoom: 19,
          density: 84,
          speed: 1,
          lineWidth: 1.5,
          opacity: 0.75,
          color: "#38bdf8",
          ...prev.weatherWave,
          enabled: true,
        },
      }))
      onSelectTarget?.({ kind: "weather-wave" })
      onNotify?.("已开启气象「波浪」涌浪流场")
    } else if (id === "gis-weather-isoline") {
      onCommitConfig?.((prev) => ({
        ...prev,
        weatherIsoline: {
          zIndex: 94,
          minZoom: 0,
          maxZoom: 19,
          levels: 8,
          interval: 4,
          lineWidth: 1.3,
          color: "#7dd3fc",
          showLabels: true,
          labelFontSize: 10,
          fillBands: false,
          opacity: 0.85,
          ...prev.weatherIsoline,
          enabled: true,
        },
      }))
      onSelectTarget?.({ kind: "weather-isoline" })
      onNotify?.("已开启气象「等值线」等压轮廓")
    } else if (id === "gis-image-overlay") {
      onCommitConfig?.((prev) => ({ ...prev, basemapVisible: true }))
      onSelectTarget?.({ kind: "basemap" })
      onNotify?.("已选中「默认底图」图层")
    }
    if (isFloatingDrawer) closeDrawer()
  }

  const handleFlylinePreset = (preset: (typeof MAP2D_FLYLINE_PRESETS)[number]) => {
    const newId = `fl-${Date.now().toString(36)}`
    onCommitConfig?.((prev) => {
      const cx = liveCameraCenter?.[0] ?? prev.center?.[0] ?? 108.0
      const cy = liveCameraCenter?.[1] ?? prev.center?.[1] ?? 32.0
      return {
        ...prev,
        flylines: [
          ...prev.flylines,
          {
            id: newId,
            name: `${preset.name} ${prev.flylines.length + 1}`,
            from: [Number((cx - 4.5).toFixed(4)), Number((cy + 2.2).toFixed(4))],
            to: [Number((cx + 5.2).toFixed(4)), Number((cy - 1.8).toFixed(4))],
            color: preset.color,
            width: preset.width,
            speed: preset.speed,
            curvature: preset.curvature,
            lineStyle: preset.style,
            lineType: "solid",
            animate: true,
            trailGlow: preset.trailGlow,
            showLabel: false,
          },
        ],
      }
    })
    onSelectTool?.("flyline")
    onSelectTarget?.({ kind: "flylines" })
    onNotify?.(`已添加「${preset.name}」，可继续在地图上点击两点绘制飞线`)
    if (isFloatingDrawer) closeDrawer()
  }

  const handlePolylinePreset = (preset: (typeof MAP2D_POLYLINE_PRESETS)[number]) => {
    const newId = `pl-${Date.now().toString(36)}`
    onCommitConfig?.((prev) => {
      const cx = liveCameraCenter?.[0] ?? prev.center?.[0] ?? 108.0
      const cy = liveCameraCenter?.[1] ?? prev.center?.[1] ?? 32.0
      return {
        ...prev,
        polylines: [
          ...(prev.polylines ?? []),
          {
            id: newId,
            name: `${preset.name} ${(prev.polylines?.length ?? 0) + 1}`,
            points: [
              [Number((cx - 4.0).toFixed(4)), Number((cy - 1.5).toFixed(4))],
              [Number(cx.toFixed(4)), Number((cy + 1.8).toFixed(4))],
              [Number((cx + 4.5).toFixed(4)), Number((cy - 0.8).toFixed(4))],
            ],
            color: preset.color,
            width: preset.width,
            pattern: preset.pattern,
            lineType: preset.lineType,
            patternStyle: preset.patternStyle,
            speed: preset.speed,
            lineAnimEnabled: preset.pattern === "stripe" || preset.pattern === "arrow",
            patternAnimEnabled: preset.pattern === "arrow",
          },
        ],
      }
    })
    onSelectTool?.("polyline")
    onSelectTarget?.({ kind: "polylines" })
    onNotify?.(`已添加「${preset.name}」，可继续在地图上点击绘制线段`)
    if (isFloatingDrawer) closeDrawer()
  }

  const showElements = activeTab === "all" || activeTab === "element"
  const showGis = activeTab === "all" || activeTab === "gis"
  const showPlot = activeTab === "all" || activeTab === "plot"
  const showMotion = activeTab === "all" || activeTab === "motion"
  const showCol2 = activeTab === "element" || activeTab === "gis" || activeTab === "plot"

  return (
    <div
      data-testid="whalemap-2d-resource-rail"
      className={cn(
        "relative flex h-full min-h-0 shrink-0 border-r border-border bg-[#1b1d21]",
        className,
      )}
    >
      {/* Collapsed 48px slim ShanHaiBi orange-accented icon rail (`全部 / 元素 / GIS / 标绘 / 动效`) */}
      <nav
        aria-label="鲸地图资源分类"
        className="flex w-12 shrink-0 flex-col items-center gap-1 border-r border-white/8 bg-[#1b1d21] py-2"
      >
        <button
          type="button"
          aria-label="搜索鲸地图资源"
          onClick={() => handleSelectTab("all")}
          className="mb-1 flex size-8 items-center justify-center rounded-[3px] text-[#9aa0ab] transition-colors hover:bg-white/8 hover:text-white"
        >
          <Search className="size-4" aria-hidden="true" />
        </button>
        {RAIL_TABS.map(({ id, label, icon: Icon }) => {
          const active = activeTab === id
          return (
            <button
              key={id}
              type="button"
              aria-pressed={active}
              onClick={() => handleSelectTab(id)}
              className={cn(
                "flex w-10 flex-col items-center gap-0.5 rounded-[3px] py-1.5 text-[10px] transition-colors",
                active
                  ? "bg-[#c8620b] font-medium text-white shadow-sm"
                  : "text-[#aeb4bf] hover:bg-white/8 hover:text-white",
              )}
            >
              <Icon
                className={cn("size-4", active ? "text-white" : "text-[#e58a2d]")}
                aria-hidden="true"
              />
              <span>{label}</span>
            </button>
          )
        })}
      </nav>

      {/* Strict 1:1 ShanHaiBi 3-column Resource Library drawer:
          Top bar: [搜索组件] (Col 1) | Blue [资源库] tab (Col 2+3)
          Body: Col 1 (5 top categories, orange active) | Col 2 (clean sub-categories with `>`) | Col 3 (4-col dark thumbnail grid) */}
      {activeTab !== null && (
        <aside
          data-testid="whalemap-2d-resource-drawer"
          onPointerDown={(e) => e.stopPropagation()}
          className={cn(
            "flex h-full min-h-0 flex-col border-r border-white/10 bg-[#1a1b1f] text-[#d6dae2] shadow-2xl",
            isFloatingDrawer
              ? "absolute top-0 bottom-0 left-0 z-40 w-[684px]"
              : "w-[540px] shrink-0",
          )}
        >
          {/* Unified Top Header Row matching ShanHaiBi k-1 */}
          <div className="flex h-10 shrink-0 items-stretch border-b border-white/10 bg-[#18191d]">
            <div className="flex w-[148px] shrink-0 items-center border-r border-white/8 px-2">
              <InputGroup className="h-7 w-full rounded-[2px] border-white/12 bg-[#141518]">
                <InputGroupAddon>
                  <Search className="size-3.5 text-[#7c828d]" />
                </InputGroupAddon>
                <InputGroupInput
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索组件"
                  aria-label="搜索鲸地图资源"
                  className="h-7 px-1 text-xs text-[#e5e7eb] placeholder:text-[#7c828d]"
                />
                {query && (
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton
                      size="icon-xs"
                      aria-label="清空资源搜索"
                      onClick={() => setQuery("")}
                    >
                      <X />
                    </InputGroupButton>
                  </InputGroupAddon>
                )}
              </InputGroup>
            </div>
            <div className="flex min-w-0 flex-1 items-center justify-between bg-[#1c1d21]">
              <div className="flex h-full items-center bg-[#1677ff] px-6 text-xs font-medium text-white">
                资源库
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="收起鲸地图资源面板"
                onClick={closeDrawer}
                className="mr-2 text-[#9aa0ab] hover:bg-white/10 hover:text-white"
              >
                <X />
              </Button>
            </div>
          </div>

          {/* 3-Column Body */}
          <div className="flex min-h-0 flex-1">
            {/* Column 1: ONLY the 5 primary categories */}
            <div
              data-testid="whalemap-rail-col-primary"
              className="flex w-[148px] shrink-0 flex-col border-r border-white/8 bg-[#1b1c20] py-1.5"
            >
              {RAIL_TABS.map(({ id, label, count, icon: Icon }) => {
                const active = activeTab === id
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setActiveTab(id)}
                    className={cn(
                      "flex h-11 items-center justify-between px-3 text-xs transition-colors",
                      active
                        ? "bg-[#c8620b] font-medium text-white"
                        : "text-[#c4c9d4] hover:bg-white/5 hover:text-white",
                    )}
                  >
                    <span className="flex items-center gap-2">
                      <Icon
                        className={cn("size-4", active ? "text-white" : "text-[#e58a2d]")}
                        aria-hidden="true"
                      />
                      <span>{label}</span>
                    </span>
                    <span
                      className={cn(
                        "font-mono text-[11px] tabular-nums",
                        active ? "text-white/95" : "text-[#8c929f]",
                      )}
                    >
                      {count}
                    </span>
                  </button>
                )
              })}
            </div>

            {/* Column 2: Clean vertical sub-category rail (`>`) matching user screenshot */}
            {showCol2 && (
              <div
                data-testid="whalemap-rail-col-sub"
                className="flex w-[112px] shrink-0 flex-col border-r border-white/8 bg-[#151619]"
              >
                <ScrollArea className="min-h-0 flex-1">
                  <div className="flex flex-col py-1.5">
                    {activeTab === "element" &&
                      MAP2D_ELEMENT_CATEGORIES.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setElementCategory(cat)}
                          className={cn(
                            "flex h-9 items-center justify-between px-3 text-xs transition-colors",
                            elementCategory === cat
                              ? "font-medium text-[#2589ff]"
                              : "text-[#aeb4bf] hover:bg-white/4 hover:text-white",
                          )}
                        >
                          <span className="truncate">{cat}</span>
                          <ChevronRight className="size-3 shrink-0 opacity-50" aria-hidden="true" />
                        </button>
                      ))}
                    {activeTab === "gis" &&
                      GIS_SUBTYPES.map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setGisSubType(st)}
                          className={cn(
                            "flex h-9 items-center justify-between px-3 text-xs transition-colors",
                            gisSubType === st
                              ? "font-medium text-[#2589ff]"
                              : "text-[#aeb4bf] hover:bg-white/4 hover:text-white",
                          )}
                        >
                          <span className="truncate">{st}</span>
                          <ChevronRight className="size-3 shrink-0 opacity-50" aria-hidden="true" />
                        </button>
                      ))}
                    {activeTab === "plot" &&
                      PLOT_SUBTYPES.map((st) => (
                        <button
                          key={st}
                          type="button"
                          onClick={() => setPlotSubType(st)}
                          className={cn(
                            "flex h-9 items-center justify-between px-3 text-xs transition-colors",
                            plotSubType === st
                              ? "font-medium text-[#2589ff]"
                              : "text-[#aeb4bf] hover:bg-white/4 hover:text-white",
                          )}
                        >
                          <span className="truncate">{st}</span>
                          <ChevronRight className="size-3 shrink-0 opacity-50" aria-hidden="true" />
                        </button>
                      ))}
                  </div>
                </ScrollArea>
              </div>
            )}

            {/* Column 3: Clean visual card grid matching ShanHaiBi k-1 & user screenshot */}
            <div
              data-testid="whalemap-rail-col-cards"
              className="flex min-w-0 flex-1 flex-col bg-[#1a1b1e]"
            >
              <ScrollArea className="min-h-0 flex-1">
                <div className="flex flex-col gap-3 p-3.5">
                  {/* GIS Section */}
                  {showGis && (
                    <section className="flex flex-col gap-2.5">
                      {activeTab === "all" && (
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-[#e5e8ef]">GIS</span>
                          <span className="font-mono text-[11px] text-[#7c828d]">{GIS_TAB_COUNT}</span>
                        </div>
                      )}

                      {activeTab === "gis" && gisSubType === "气象" && (
                        <div className="flex flex-wrap gap-1.5">
                          {WEATHER_GROUPS.map((g) => (
                            <button
                              key={g}
                              type="button"
                              onClick={() => setWeatherGroup(g)}
                              className={cn(
                                "h-6 rounded-[2px] px-2.5 text-[11px] transition-colors",
                                weatherGroup === g
                                  ? "bg-[#1677ff] font-medium text-white"
                                  : "bg-[#25262b] text-[#aeb4bf] hover:text-white",
                              )}
                            >
                              {g}
                            </button>
                          ))}
                        </div>
                      )}

                      {activeTab === "gis" && gisSubType === "矢量" ? (
                        <div className="grid grid-cols-3 gap-2.5">
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              onSelectTarget?.({ kind: "custom-geojson" })
                              onNotify?.("已选择矢量图层：请在右侧配置 GeoJSON / WFS / MVT 服务地址")
                              if (isFloatingDrawer) closeDrawer()
                            }}
                            className="flex aspect-square flex-col items-center justify-center gap-1.5 rounded-[2px] border border-dashed border-white/25 bg-white/[0.02] text-[#aeb4bf] transition-colors hover:border-[#2589ff] hover:text-white"
                          >
                            <Plus className="size-6" aria-hidden="true" />
                            <span className="text-[11px]">导入矢量</span>
                          </button>
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              onSelectTarget?.({ kind: "mvt" })
                              onNotify?.("已打开「MVT矢量瓦片」服务配置")
                              if (isFloatingDrawer) closeDrawer()
                            }}
                            className="group flex flex-col items-center gap-1.5"
                          >
                            <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] text-sm font-semibold text-[#60a5fa] transition-colors group-hover:bg-[#2c2e34]">
                              MVT
                            </div>
                            <span className="w-full truncate text-center text-[11px] text-[#cfd3dc]">
                              MVT矢量瓦片
                            </span>
                          </button>
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              onSelectTarget?.({ kind: "wfs" })
                              onNotify?.("已打开「WFS要素服务」配置")
                              if (isFloatingDrawer) closeDrawer()
                            }}
                            className="group flex flex-col items-center gap-1.5"
                          >
                            <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] text-sm font-semibold text-[#38bdf8] transition-colors group-hover:bg-[#2c2e34]">
                              WFS
                            </div>
                            <span className="w-full truncate text-center text-[11px] text-[#cfd3dc]">
                              WFS要素服务
                            </span>
                          </button>
                        </div>
                      ) : (
                        <div className="grid grid-cols-3 gap-2.5">
                          {(activeTab === "all" || gisSubType === "影像") && (
                            <button
                              type="button"
                              disabled={disabled}
                              aria-label="导入影像"
                              onClick={() => {
                                onSelectTarget?.({ kind: "imagery" })
                                onOpenImageryImport?.()
                                if (isFloatingDrawer) closeDrawer()
                              }}
                              className="flex aspect-square flex-col items-center justify-center gap-1 rounded-[2px] border border-dashed border-white/25 bg-white/[0.02] text-[#aeb4bf] transition-colors hover:border-[#2589ff] hover:text-white"
                            >
                              <Plus className="size-6" aria-hidden="true" />
                              <span className="text-[11px]">导入影像</span>
                            </button>
                          )}
                          {activeTab === "gis" && gisSubType === "行政区划" && (
                            <button
                              type="button"
                              disabled={disabled}
                              aria-label="导入自定义区域"
                              onClick={() => {
                                onCommitConfig?.((prev) => ({ ...prev, regionScope: "custom" }))
                                onSelectTarget?.({ kind: "custom-geojson" })
                                onNotify?.("已切换到自定义区域：请在右侧上传或填写 GeoJSON")
                                if (isFloatingDrawer) closeDrawer()
                              }}
                              className="flex aspect-square flex-col items-center justify-center gap-1 rounded-[2px] border border-dashed border-white/25 bg-white/[0.02] text-[#aeb4bf] transition-colors hover:border-[#2589ff] hover:text-white"
                            >
                              <Plus className="size-6" aria-hidden="true" />
                              <span className="text-[11px]">自定义区域</span>
                            </button>
                          )}
                          {activeTab === "gis" && gisSubType === "图片" && (
                            <button
                              type="button"
                              disabled={disabled}
                              aria-label="导入图片底图"
                              onClick={() => {
                                onSelectTarget?.({ kind: "basemap" })
                                onNotify?.("已打开底图配置：请在右侧设置图片地址或上传底图")
                                if (isFloatingDrawer) closeDrawer()
                              }}
                              className="flex aspect-square flex-col items-center justify-center gap-1 rounded-[2px] border border-dashed border-white/25 bg-white/[0.02] text-[#aeb4bf] transition-colors hover:border-[#2589ff] hover:text-white"
                            >
                              <Plus className="size-6" aria-hidden="true" />
                              <span className="text-[11px]">导入图片</span>
                            </button>
                          )}
                          {filteredGis.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              disabled={disabled}
                              title={item.desc}
                              onClick={() => handleGisClick(item.id)}
                              className="group flex flex-col items-center gap-1.5"
                            >
                              <div className="relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-[2px] bg-[#242529] transition-colors group-hover:bg-[#2c2e34]">
                                {item.thumb ? (
                                  <img
                                    src={item.thumb}
                                    alt={item.name}
                                    loading="lazy"
                                    className="size-full object-cover transition-transform duration-200 group-hover:scale-105"
                                  />
                                ) : item.id === "gis-weather-heatmap" ? (
                                  <Flame className="size-8 text-orange-400" aria-hidden="true" />
                                ) : item.id === "gis-weather-wind" ? (
                                  <Wind className="size-8 text-sky-400" aria-hidden="true" />
                                ) : item.id === "gis-weather-wave" ? (
                                  <Waves className="size-8 text-cyan-400" aria-hidden="true" />
                                ) : item.id === "gis-weather-isoline" ? (
                                  <Activity className="size-8 text-blue-400" aria-hidden="true" />
                                ) : item.subType === "图片" ? (
                                  <ImageIcon className="size-8 text-sky-400" aria-hidden="true" />
                                ) : (
                                  <Layers className="size-8 text-sky-400" aria-hidden="true" />
                                )}
                              </div>
                              <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                                {item.name}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  {/* 标绘 Section (exact 77 items) */}
                  {showPlot && (
                    <section className="flex flex-col gap-2.5">
                      {activeTab === "all" && (
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-[#e5e8ef]">标绘</span>
                          <span className="font-mono text-[11px] text-[#7c828d]">{PLOT_TAB_COUNT}</span>
                        </div>
                      )}

                      {(activeTab === "all" || plotSubType === "标记") && (
                        <div className="flex flex-col gap-2.5">
                          <div className="flex flex-wrap gap-1.5">
                            {MARKER_GROUPS.map((g) => (
                              <button
                                key={g}
                                type="button"
                                onClick={() => setMarkerGroup(g)}
                                className={cn(
                                  "h-6 rounded-[2px] px-2.5 text-[11px] transition-colors",
                                  markerGroup === g
                                    ? "bg-[#1677ff] font-medium text-white"
                                    : "bg-[#25262b] text-[#aeb4bf] hover:text-white",
                                )}
                              >
                                {g}
                              </button>
                            ))}
                          </div>
                          <div className="grid grid-cols-4 gap-2.5">
                            {filteredBaseMarkers.map((mk) => (
                              <button
                                key={mk.id}
                                type="button"
                                disabled={disabled}
                                onClick={() => {
                                  onSelectTool?.("marker")
                                  onSelectTarget?.({ kind: "markers" })
                                  onNotify?.(`已启用「${mk.name}」工具：点击地图添加标记`)
                                  if (isFloatingDrawer) closeDrawer()
                                }}
                                className="group flex flex-col items-center gap-1.5"
                              >
                                <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] p-3 transition-colors group-hover:bg-[#2c2e34]">
                                  <img
                                    src={mk.thumb}
                                    alt={mk.name}
                                    loading="lazy"
                                    className="size-10 object-contain"
                                  />
                                </div>
                                <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                                  {mk.name}
                                </span>
                              </button>
                            ))}
                            {filteredPois.map((poi) => (
                              <button
                                key={poi.id}
                                type="button"
                                disabled={disabled}
                                title={poi.name}
                                onClick={() => {
                                  const newId = `mk-${Date.now().toString(36)}`
                                  onCommitConfig?.((prev) => ({
                                    ...prev,
                                    markers: [
                                      ...prev.markers,
                                      {
                                        id: newId,
                                        name: poi.name,
                                        lon: Number((liveCameraCenter?.[0] ?? prev.center?.[0] ?? 105.95).toFixed(4)),
                                        lat: Number((liveCameraCenter?.[1] ?? prev.center?.[1] ?? 36.75).toFixed(4)),
                                        shape: "pin",
                                        color: "#38bdf8",
                                        iconUrl: poi.url,
                                      },
                                    ],
                                  }))
                                  onSelectTarget?.({ kind: "marker", id: newId })
                                  onNotify?.(`已添加图标标记「${poi.name}」`)
                                  if (isFloatingDrawer) closeDrawer()
                                }}
                                className="group flex flex-col items-center gap-1.5"
                              >
                                <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] p-3 transition-colors group-hover:bg-[#2c2e34]">
                                  <img
                                    src={poi.url}
                                    alt={poi.name}
                                    loading="lazy"
                                    className="size-9 object-contain"
                                  />
                                </div>
                                <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                                  {poi.name}
                                </span>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}

                      {(activeTab === "all" || plotSubType === "飞线") && (
                        <div className="grid grid-cols-3 gap-2.5">
                          {MAP2D_FLYLINE_PRESETS.filter(
                            (p) => !q || p.name.toLowerCase().includes(q),
                          ).map((preset) => (
                            <button
                              key={preset.id}
                              type="button"
                              disabled={disabled}
                              onClick={() => handleFlylinePreset(preset)}
                              className="group flex flex-col items-center gap-1.5"
                            >
                              <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] transition-colors group-hover:bg-[#2c2e34]">
                                <MoveRight
                                  className="size-7"
                                  style={{ color: preset.color }}
                                  aria-hidden="true"
                                />
                              </div>
                              <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                                {preset.name}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {(activeTab === "all" || plotSubType === "线段") && (
                        <div className="grid grid-cols-4 gap-2.5">
                          {MAP2D_POLYLINE_PRESETS.filter(
                            (p) => !q || p.name.toLowerCase().includes(q),
                          ).map((preset) => (
                            <button
                              key={preset.id}
                              type="button"
                              disabled={disabled}
                              onClick={() => handlePolylinePreset(preset)}
                              className="group flex flex-col items-center gap-1.5"
                            >
                              <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] p-3 transition-colors group-hover:bg-[#2c2e34]">
                                <svg
                                  viewBox="0 0 64 40"
                                  className="h-10 w-14"
                                  aria-hidden="true"
                                >
                                  <path
                                    d="M6 30 Q 22 8, 34 22 T 58 12"
                                    fill="none"
                                    stroke={preset.color}
                                    strokeWidth={Math.min(4.5, preset.width)}
                                    strokeDasharray={
                                      preset.lineType === "dashed" ? "6 4" : undefined
                                    }
                                    strokeLinecap="round"
                                  />
                                  <Spline className="hidden" />
                                </svg>
                              </div>
                              <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                                {preset.name}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {(activeTab === "all" || plotSubType === "图形") && (
                        <div className="grid grid-cols-3 gap-2.5">
                          {MAP2D_SHAPE_PRESETS.filter(
                            (p) => !q || p.name.toLowerCase().includes(q),
                          ).map((sh) => (
                            <button
                              key={sh.id}
                              type="button"
                              disabled={disabled}
                              onClick={() => {
                                onSelectTool?.(sh.tool)
                                onSelectTarget?.({
                                  kind: sh.id === "circle" ? "circles" : "polygons",
                                })
                                onNotify?.(`已启用「${sh.name}」绘制工具`)
                                if (isFloatingDrawer) closeDrawer()
                              }}
                              className="group flex flex-col items-center gap-1.5"
                            >
                              <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] transition-colors group-hover:bg-[#2c2e34]">
                                {sh.id === "circle" ? (
                                  <Circle className="size-8 text-[#38bdf8]" aria-hidden="true" />
                                ) : (
                                  <Hexagon className="size-8 text-[#38bdf8]" aria-hidden="true" />
                                )}
                              </div>
                              <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                                {sh.name}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {(activeTab === "all" || plotSubType === "军事标记") && (
                        <div className="grid grid-cols-3 gap-2.5">
                          {MAP2D_MILITARY_PRESETS.filter(
                            (p) => !q || p.name.toLowerCase().includes(q),
                          ).map((mp) => (
                            <button
                              key={mp.kind}
                              type="button"
                              disabled={disabled}
                              onClick={() => armMilitaryPlot(mp.kind, mp.name)}
                              className="group flex flex-col items-center gap-1.5"
                            >
                              <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] transition-colors group-hover:bg-[#2c2e34]">
                                <Shield className="size-7 text-rose-400" aria-hidden="true" />
                              </div>
                              <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                                {mp.name}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}

                      {(activeTab === "all" || plotSubType === "热力图") && (
                        <div className="grid grid-cols-3 gap-2.5">
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              onCommitConfig?.((prev) => ({
                                ...prev,
                                heatmapVisible: true,
                                heatPoints:
                                  (prev.heatPoints?.length ?? 0) > 0
                                    ? prev.heatPoints
                                    : [
                                        { lon: 116.39, lat: 39.91, value: 88 },
                                        { lon: 121.47, lat: 31.23, value: 94 },
                                        { lon: 113.26, lat: 23.13, value: 82 },
                                        { lon: 120.15, lat: 30.27, value: 90 },
                                      ],
                              }))
                              onSelectTool?.("heatmap")
                              onSelectTarget?.({ kind: "heatmap" })
                              onNotify?.("已开启「热力图」标绘：点击地图添加热力点位")
                              if (isFloatingDrawer) closeDrawer()
                            }}
                            className="group flex flex-col items-center gap-1.5"
                          >
                            <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] transition-colors group-hover:bg-[#2c2e34]">
                              <Flame className="size-8 text-orange-400" aria-hidden="true" />
                            </div>
                            <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                              热力图
                            </span>
                          </button>
                        </div>
                      )}

                      {(activeTab === "all" || plotSubType === "测绘") && (
                        <div className="grid grid-cols-3 gap-2.5">
                          {MAP2D_MEASURE_PRESETS.filter(
                            (p) => !q || p.name.toLowerCase().includes(q),
                          ).map((ms) => (
                            <button
                              key={ms.tool}
                              type="button"
                              disabled={disabled}
                              onClick={() => {
                                onSelectTool?.(ms.tool)
                                onSelectTarget?.({ kind: "measure" })
                                onNotify?.(`已启用「${ms.name}」测绘工具`)
                                if (isFloatingDrawer) closeDrawer()
                              }}
                              className="group flex flex-col items-center gap-1.5"
                            >
                              <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] transition-colors group-hover:bg-[#2c2e34]">
                                <Ruler className="size-7 text-amber-400" aria-hidden="true" />
                              </div>
                              <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                                {ms.name}
                              </span>
                            </button>
                          ))}
                        </div>
                      )}
                    </section>
                  )}

                  {/* 动效 Section (exact 1 item: 路径动画) */}
                  {showMotion && (
                    <section className="flex flex-col gap-2.5">
                      {activeTab === "all" && (
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-[#e5e8ef]">动效</span>
                          <span className="font-mono text-[11px] text-[#7c828d]">1</span>
                        </div>
                      )}
                      <div className="grid grid-cols-3 gap-2.5">
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            onSelectTool?.("path-anim")
                            onSelectTarget?.({ kind: "path-anims" })
                            onNotify?.("已启用「路径动画」：依次点击地图绘制运动轨迹")
                            if (isFloatingDrawer) closeDrawer()
                          }}
                          className="group flex flex-col items-center gap-1.5"
                        >
                          <div className="flex aspect-square w-full items-center justify-center rounded-[2px] bg-[#242529] transition-colors group-hover:bg-[#2c2e34]">
                            <Route className="size-8 text-[#38bdf8]" aria-hidden="true" />
                          </div>
                          <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                            路径动画
                          </span>
                        </button>
                      </div>
                    </section>
                  )}

                  {/* 元素 Section (all 35 ShanHaiBi categories, 4-col isometric visual cards matching user screenshot) */}
                  {showElements && (
                    <section className="flex flex-col gap-2.5">
                      {activeTab === "all" && (
                        <div className="flex items-center justify-between">
                          <span className="text-xs font-medium text-[#e5e8ef]">
                            元素 ({filteredElements.length})
                          </span>
                        </div>
                      )}
                      <div className="grid grid-cols-4 gap-3">
                        {activeTab === "element" && elementCategory === "元素" && !q && (
                          <button
                            type="button"
                            disabled={disabled}
                            aria-label="添加自定义元素"
                            title="添加自定义图片元素"
                            onClick={() => {
                              const newId = `el-custom-${Date.now().toString(36)}`
                              onCommitConfig?.((prev) => ({
                                ...prev,
                                elements: [
                                  ...(prev.elements ?? []),
                                  {
                                    id: newId,
                                    name: "自定义元素",
                                    iconUrl: "",
                                    lon: Number((liveCameraCenter?.[0] ?? prev.center?.[0] ?? 105.95).toFixed(4)),
                                    lat: Number((liveCameraCenter?.[1] ?? prev.center?.[1] ?? 36.75).toFixed(4)),
                                    size: 40,
                                    width: 40,
                                    height: 40,
                                    zIndex: 120,
                                    minZoom: 0,
                                    maxZoom: 19,
                                    visible: true,
                                    clickable: true,
                                    rotationDeg: 0,
                                    autoRotate: false,
                                    showLabel: true,
                                    color: "#38bdf8",
                                  },
                                ],
                              }))
                              onSelectTarget?.({ kind: "element", id: newId })
                              onNotify?.("已创建自定义元素：可在右侧面板设置图片地址与样式")
                              if (isFloatingDrawer) closeDrawer()
                            }}
                            className="group flex flex-col items-center gap-1.5"
                          >
                            <div className="flex aspect-square w-full items-center justify-center rounded-[2px] border border-dashed border-white/25 bg-white/[0.02] text-[#aeb4bf] transition-colors group-hover:border-[#2589ff] group-hover:text-white">
                              <Plus className="size-6" aria-hidden="true" />
                            </div>
                            <span className="w-full truncate text-center text-[11px] text-[#aeb4bf] group-hover:text-white">
                              自定义元素
                            </span>
                          </button>
                        )}
                        {filteredElements.map((item) => {
                          const isIsometricCard = item.url.includes("/kits/modellib/")
                          return (
                            <button
                              key={item.id}
                              type="button"
                              disabled={disabled}
                              title={`${item.category} · ${item.name}`}
                              onClick={() => addElementIcon(item)}
                              className="group flex flex-col items-center gap-1.5"
                            >
                              <div
                                className={cn(
                                  "flex aspect-square w-full items-center justify-center overflow-hidden rounded-[2px] transition-colors",
                                  isIsometricCard
                                    ? "bg-[#1d2837] p-0 ring-1 ring-white/5 group-hover:ring-[#2589ff]/70"
                                    : "bg-[#242529] p-2.5 group-hover:bg-[#2d2f36]",
                                )}
                              >
                                <img
                                  src={item.url}
                                  alt={item.name}
                                  loading="lazy"
                                  className={cn(
                                    "size-full transition-transform duration-150 group-hover:scale-105",
                                    isIsometricCard ? "object-cover" : "object-contain",
                                  )}
                                />
                              </div>
                              <span className="w-full truncate text-center text-[11px] text-[#cfd3dc] group-hover:text-white">
                                {item.name}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    </section>
                  )}
                </div>
              </ScrollArea>
            </div>
          </div>
        </aside>
      )}
    </div>
  )
}
