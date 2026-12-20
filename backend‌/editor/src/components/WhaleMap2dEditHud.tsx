import { useMemo, useState } from "react"
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Crosshair,
  Flame,
  LogOut,
  MapPin,
  Ruler,
  Search,
  Square,
  Undo2,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  CHINA_PINYIN_INITIALS,
  filterChinaAdminRegions,
  findChinaRegionByCode,
} from "@/lib/chinaAdminCatalog"
import { cn } from "@/lib/utils"

export type WhaleMap2dPlotTool =
  | "select"
  | "marker"
  | "flyline"
  | "polyline"
  | "circle"
  | "polygon"
  | "military"
  | "heatmap"
  | "measure-distance"
  | "measure-area"
  | "measure-coordinate"
  | "path-anim"

export type WhaleMap2dEditHudProps = {
  layerName: string
  activeAdcode: string
  activeAdcodeName?: string
  activeTool: WhaleMap2dPlotTool
  /** Live viewport rectangle of the editing map widget so `< 选择区域` & test-URL notice anchor INSIDE the map bounds (ShanHaiBi 1:1). */
  mapViewportRect?: { vpX: number; vpY: number; vpW: number; vpH: number } | null
  /** Whether to show ShanHaiBi's dismissible default test-URL reminder inside the top-left of the map. */
  showTestUrlNotice?: boolean
  draftVertexCount?: number
  onFinishDraft?: () => void
  onUndoDraft?: () => void
  onCancelDraft?: () => void
  onSelectTool: (tool: WhaleMap2dPlotTool) => void
  onSelectRegion: (adcode: string, name: string, pos?: readonly [number, number]) => void
  onExitEdit: () => void
  onOpenImageryImport?: () => void
}

const SINGLE_TOOL_HINTS: Partial<Record<WhaleMap2dPlotTool, { label: string; hint: string; icon: typeof MapPin }>> = {
  marker: { label: "自由标记", hint: "点击地图放置标记点", icon: MapPin },
  circle: { label: "圆形区域", hint: "点击地图放置圆形覆盖区", icon: Circle },
  heatmap: { label: "热力点位", hint: "点击地图添加热力采样点", icon: Flame },
  "measure-distance": { label: "距离测绘", hint: "依次点击地图测量距离", icon: Ruler },
  "measure-area": { label: "面积测绘", hint: "依次点击至少 3 点测量面积", icon: Square },
  "measure-coordinate": { label: "坐标拾取", hint: "点击地图拾取经纬度坐标", icon: Crosshair },
}

const MULTI_VERTEX_HINTS: Partial<Record<WhaleMap2dPlotTool, string>> = {
  flyline: "依次点击起点和终点绘制飞线",
  polyline: "依次点击添加折线顶点，完成后点击「完成」",
  polygon: "依次点击添加至少 3 个多边形顶点",
  military: "依次点击 2–4 个控制点绘制战术军标",
  "path-anim": "依次点击添加至少 2 个轨迹路径节点",
}

export function WhaleMap2dEditHud({
  layerName,
  activeAdcode,
  activeAdcodeName,
  activeTool,
  mapViewportRect = null,
  showTestUrlNotice = false,
  draftVertexCount = 0,
  onFinishDraft,
  onUndoDraft,
  onCancelDraft,
  onSelectTool,
  onSelectRegion,
  onExitEdit,
}: WhaleMap2dEditHudProps) {
  const [regionDrawerOpen, setRegionDrawerOpen] = useState(false)
  const [regionQuery, setRegionQuery] = useState("")
  const [activeInitial, setActiveInitial] = useState("")
  const [noticeDismissed, setNoticeDismissed] = useState(false)

  const isDrilledDown = Boolean(activeAdcode && activeAdcode !== "100000")
  const currentRegion = findChinaRegionByCode(activeAdcode)
  const currentRegionLabel = isDrilledDown
    ? currentRegion?.name || activeAdcodeName?.trim() || ""
    : ""
  const filteredProvinces = useMemo(
    () => filterChinaAdminRegions({ query: regionQuery, initial: activeInitial }),
    [regionQuery, activeInitial],
  )
  const groupedProvinces = useMemo(() => {
    const groups: Array<{ initial: string; items: typeof filteredProvinces }> = []
    const byLetter = new Map<string, (typeof filteredProvinces)[number][]>()
    for (const prov of filteredProvinces) {
      const list = byLetter.get(prov.initial)
      if (list) list.push(prov)
      else byLetter.set(prov.initial, [prov])
    }
    for (const [initial, items] of byLetter.entries()) {
      groups.push({ initial, items })
    }
    groups.sort((a, b) => a.initial.localeCompare(b.initial))
    return groups
  }, [filteredProvinces])

  const multiHint = MULTI_VERTEX_HINTS[activeTool]
  const singleToolMeta = SINGLE_TOOL_HINTS[activeTool]
  const minVertices = activeTool === "polygon" ? 3 : 2
  const activeBannerHint =
    multiHint ??
    (singleToolMeta ? `${singleToolMeta.label}：${singleToolMeta.hint}` : undefined)
  const hasMapRect = Boolean(
    mapViewportRect && mapViewportRect.vpW >= 120 && mapViewportRect.vpH >= 80,
  )

  const regionPickerNode = (
    <div
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className="pointer-events-auto flex flex-col items-end"
    >
      <button
        type="button"
        aria-expanded={regionDrawerOpen}
        onClick={() => setRegionDrawerOpen((prev) => !prev)}
        className={cn(
          "flex h-7 items-center justify-between gap-2 rounded-[2px] border border-white/12 bg-[#1e2024]/94 px-2.5 text-xs text-[#d6dae2] shadow-md transition-all hover:bg-[#272a30]",
          regionDrawerOpen ? "w-[332px] rounded-b-none border-b-white/8" : "min-w-[104px]",
        )}
      >
        {regionDrawerOpen ? (
          <ChevronRight className="size-3.5 shrink-0 text-[#9aa0ab]" aria-hidden="true" />
        ) : (
          <ChevronLeft className="size-3.5 shrink-0 text-[#9aa0ab]" aria-hidden="true" />
        )}
        <span className="truncate">
          {currentRegionLabel && !regionDrawerOpen ? currentRegionLabel : "选择区域"}
        </span>
      </button>

      {regionDrawerOpen && (
        <div
          data-testid="whalemap-2d-region-drawer"
          className="flex w-[332px] flex-col gap-2 rounded-b-[2px] border border-t-0 border-white/12 bg-[#1e2024]/96 p-2.5 text-[#d6dae2] shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-[#7c828d]"
                aria-hidden="true"
              />
              <Input
                value={regionQuery}
                onChange={(e) => {
                  setRegionQuery(e.target.value)
                  if (activeInitial) setActiveInitial("")
                }}
                placeholder="搜索区域"
                aria-label="搜索行政区域"
                className="h-7 rounded-[2px] border-white/12 bg-[#15171a] pl-7 text-xs text-[#e5e7eb] placeholder:text-[#7c828d]"
              />
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 shrink-0 rounded-[2px] border-white/15 bg-[#25282e] px-2 text-xs text-[#d6dae2] hover:bg-[#31353e]"
              onClick={() => {
                setRegionQuery("")
                setActiveInitial("")
                onSelectRegion("100000", "全国", [105.95, 36.75])
              }}
            >
              全国
            </Button>
          </div>

          {/* Main alphabetical list + right-edge A-Z vertical rail matching ShanHaiBi */}
          <div className="relative flex min-h-0">
            <ScrollArea className="h-[340px] flex-1 pr-5">
              <div className="flex flex-col gap-3 py-0.5">
                {groupedProvinces.map((group) => (
                  <div key={group.initial} className="flex items-start gap-2.5">
                    <span className="w-4 shrink-0 pt-0.5 text-sm font-semibold text-[#8c929e]">
                      {group.initial}
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      {group.items.map((prov) => {
                        const provSelected = String(prov.code) === activeAdcode
                        return (
                          <div key={prov.code} className="flex flex-col gap-1">
                            <button
                              type="button"
                              onClick={() =>
                                onSelectRegion(String(prov.code), prov.name, prov.pos)
                              }
                              className={cn(
                                "w-fit text-left text-xs font-medium transition-colors hover:text-[#38bdf8]",
                                provSelected ? "text-[#38bdf8]" : "text-[#e5e8ef]",
                              )}
                            >
                              {prov.name}
                            </button>
                            {prov.children.length > 0 && (
                              <div className="flex flex-wrap gap-x-2 gap-y-1">
                                {prov.children.map((child) => {
                                  const childSelected = String(child.code) === activeAdcode
                                  return (
                                    <button
                                      key={child.code}
                                      type="button"
                                      onClick={() =>
                                        onSelectRegion(
                                          String(child.code),
                                          child.name,
                                          child.pos ?? prov.pos,
                                        )
                                      }
                                      className={cn(
                                        "text-[11px] transition-colors hover:text-white",
                                        childSelected
                                          ? "font-medium text-[#38bdf8]"
                                          : "text-[#9ca2ae]",
                                      )}
                                    >
                                      {child.name}
                                    </button>
                                  )
                                })}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </div>
                ))}
                {filteredProvinces.length === 0 && (
                  <span className="py-8 text-center text-xs text-[#7c828d]">
                    未找到匹配行政区
                  </span>
                )}
              </div>
            </ScrollArea>

            {/* Right-pinned vertical A-Z index bar */}
            <div className="flex w-4 shrink-0 flex-col items-center justify-between py-0.5 text-[10px]">
              {CHINA_PINYIN_INITIALS.map((letter) => {
                const active = activeInitial === letter
                return (
                  <button
                    key={letter}
                    type="button"
                    onClick={() =>
                      setActiveInitial((prev) => (prev === letter ? "" : letter))
                    }
                    className={cn(
                      "leading-tight transition-colors hover:text-white",
                      active ? "font-semibold text-[#38bdf8]" : "text-[#6f7580]",
                    )}
                  >
                    {letter}
                  </button>
                )
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  )

  return (
    <div
      data-testid="whalemap-2d-edit-hud"
      className="pointer-events-none absolute inset-0 z-30 flex flex-col justify-between"
    >
      {/* Top ShanHaiBi 1:1 Edit Banner */}
      <div className="flex flex-col">
        <div
          onPointerDown={(e) => e.stopPropagation()}
          onDoubleClick={(e) => e.stopPropagation()}
          className="pointer-events-auto flex h-9 items-center justify-between gap-3 border-b border-white/10 bg-[#14161a]/90 px-4 select-none backdrop-blur-sm"
        >
          <div className="flex min-w-0 items-center gap-2 text-xs text-[#a3a7b0]">
            <span className="truncate">
              {activeBannerHint ?? "进入编辑状态会自动隐藏其他组件图层，双击空白区域退出编辑状态"}
            </span>
            {currentRegion && (
              <span className="hidden shrink-0 rounded-[2px] bg-white/8 px-1.5 py-0.5 text-[11px] text-[#e2e6ee] md:inline">
                {layerName} · {currentRegion.name}
              </span>
            )}
          </div>
          <Button
            type="button"
            size="sm"
            onClick={onExitEdit}
            className="h-7 shrink-0 gap-1.5 rounded-[2px] border-transparent bg-orange-500 px-3 text-xs font-medium text-white shadow-sm hover:bg-orange-600"
          >
            <LogOut className="size-3.5" aria-hidden="true" />
            退出编辑
          </Button>
        </div>

        {/* Fallback placement when mapViewportRect is unavailable (SSR / unit tests) */}
        {!hasMapRect && <div className="flex justify-end pr-3 pt-1.5">{regionPickerNode}</div>}
      </div>

      {/* ShanHaiBi 1:1 In-Map Anchored Overlay (`< 选择区域` top-right + dismissible test-URL reminder top-left inside map bounds) */}
      {hasMapRect && mapViewportRect && (
        <div
          data-testid="whalemap-2d-inmap-hud"
          style={{
            left: `${Math.max(0, mapViewportRect.vpX)}px`,
            top: `${Math.max(40, mapViewportRect.vpY)}px`,
            width: `${Math.max(120, mapViewportRect.vpW)}px`,
            height: `${Math.max(80, mapViewportRect.vpH)}px`,
          }}
          className="pointer-events-none absolute overflow-visible"
        >
          {showTestUrlNotice && !noticeDismissed && mapViewportRect.vpW >= 420 && (
            <div
              data-testid="whalemap-2d-test-url-notice"
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              style={{ left: isDrilledDown ? "134px" : "12px", top: "12px" }}
              className="pointer-events-auto absolute flex max-w-[calc(100%-260px)] items-center gap-1.5 rounded-[2px] border border-amber-400/25 bg-[#1b180e]/88 px-2 py-1 text-[11px] text-amber-300 shadow-sm backdrop-blur-sm"
            >
              <AlertCircle className="size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
              <span className="truncate">
                当前地图服务中使用的是测试地址，仅供测试参考，请修改为您自己注册的地图服务地址
              </span>
              <button
                type="button"
                aria-label="关闭测试地址提示"
                onClick={() => setNoticeDismissed(true)}
                className="ml-0.5 flex size-4 shrink-0 items-center justify-center rounded-full text-amber-200/80 hover:bg-white/10 hover:text-white"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </div>
          )}
          <div className="absolute top-2 right-2">{regionPickerNode}</div>
        </div>
      )}

      {/* Floating Drafting / Active-Tool Bar — ONLY visible while a plotting or measure tool is armed */}
      {(multiHint || draftVertexCount > 0 || singleToolMeta) && (
        <div className="flex flex-col items-center gap-1.5 pb-3">
          {(multiHint || draftVertexCount > 0) && (
            <div
              data-testid="whalemap-2d-draft-toolbar"
              onPointerDown={(e) => e.stopPropagation()}
              className="pointer-events-auto flex items-center gap-2 rounded-[3px] border border-white/12 bg-[#16181c]/95 px-2.5 py-1 text-xs text-[#d6dae2] shadow-lg backdrop-blur-sm"
            >
              <span className="text-[#9ca2ae]">
                已拾取 <strong className="font-mono text-white">{draftVertexCount}</strong> 点
                {multiHint ? ` · ${multiHint}` : ""}
              </span>
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={draftVertexCount < minVertices}
                onClick={onFinishDraft}
              >
                <Check data-icon="inline-start" />
                完成
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={draftVertexCount === 0}
                onClick={onUndoDraft}
              >
                <Undo2 data-icon="inline-start" />
                撤销上一点
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={onCancelDraft ?? (() => onSelectTool("select"))}
              >
                <X data-icon="inline-start" />
                取消
              </Button>
            </div>
          )}

          {singleToolMeta && !multiHint && (
            <div
              data-testid="whalemap-2d-plot-toolbar"
              onPointerDown={(e) => e.stopPropagation()}
              className="pointer-events-auto flex items-center gap-2 rounded-[3px] border border-white/12 bg-[#16181c]/95 px-2.5 py-1 text-xs text-[#d6dae2] shadow-lg backdrop-blur-sm"
            >
              <singleToolMeta.icon className="size-3.5 shrink-0 text-[#38bdf8]" aria-hidden="true" />
              <span className="font-medium text-white">{singleToolMeta.label}</span>
              <span className="text-[#9ca2ae]">{singleToolMeta.hint}</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onSelectTool("select")}
              >
                <X data-icon="inline-start" />
                结束工具
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
