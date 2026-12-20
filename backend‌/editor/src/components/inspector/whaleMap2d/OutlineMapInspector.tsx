import { useEffect, useRef, useState } from "react"
import { Plus, Trash2, Upload, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { InspectorSection, PropertyRow } from "@/components/inspector/primitives"
import { CommitUrlInput } from "@/components/inspector/whaleMap2d/Map2dPlotLayerEditors"
import { SHANHAIBI_TOOLTIPS } from "@/lib/shanhaibiTooltips"
import {
  createDefaultWhaleMap2dOutline,
  type WhaleMap2dConfig,
  type WhaleMap2dOutlineConfig,
  type WhaleMapProjectionMode,
  type WhaleMapRegionScope,
} from "@/lib/whaleMap2dRuntime"

export type OutlineMapInspectorProps = {
  presetId?: string
  cfg: WhaleMap2dConfig
  disabled?: boolean
  outerMode?: boolean
  layerOpacity?: number
  mouseThrough?: boolean
  popupCandidates?: ReadonlyArray<{ id: string; name?: string }>
  onUpdateOpacity?: (opacity: number) => void
  onUpdateMouseThrough?: (checked: boolean) => void
  onDrillToRegion?: (adcode: string, name: string) => void
  onCommit: (updater: (prev: WhaleMap2dConfig) => WhaleMap2dConfig) => void
}

/** Lightweight 35-item ShanHaiBi `中国地图V3 -> 地图区域` list (keeps 532-node `chinaAdminCatalog` lazy). */
const CHINA_OUTLINE_AREA_OPTIONS: ReadonlyArray<readonly [string, string]> = [
  ["100000", "全国"],
  ["110000", "北京市"],
  ["120000", "天津市"],
  ["130000", "河北省"],
  ["140000", "山西省"],
  ["150000", "内蒙古自治区"],
  ["210000", "辽宁省"],
  ["220000", "吉林省"],
  ["230000", "黑龙江省"],
  ["310000", "上海市"],
  ["320000", "江苏省"],
  ["330000", "浙江省"],
  ["340000", "安徽省"],
  ["350000", "福建省"],
  ["360000", "江西省"],
  ["370000", "山东省"],
  ["410000", "河南省"],
  ["420000", "湖北省"],
  ["430000", "湖南省"],
  ["440000", "广东省"],
  ["450000", "广西壮族自治区"],
  ["460000", "海南省"],
  ["500000", "重庆市"],
  ["510000", "四川省"],
  ["520000", "贵州省"],
  ["530000", "云南省"],
  ["540000", "西藏自治区"],
  ["610000", "陕西省"],
  ["620000", "甘肃省"],
  ["630000", "青海省"],
  ["640000", "宁夏回族自治区"],
  ["650000", "新疆维吾尔自治区"],
  ["710000", "台湾省"],
  ["810000", "香港特别行政区"],
  ["820000", "澳门特别行政区"],
]

export function OutlineMapInspector({
  presetId,
  cfg,
  disabled = false,
  outerMode = false,
  layerOpacity = 1,
  mouseThrough = false,
  popupCandidates,
  onUpdateOpacity,
  onUpdateMouseThrough,
  onDrillToRegion,
  onCommit,
}: OutlineMapInspectorProps) {
  const [basicOpen, setBasicOpen] = useState(true)
  const [dataColorOpen, setDataColorOpen] = useState(false)
  const [baseOpen, setBaseOpen] = useState(!outerMode)
  const [breathingOpen, setBreathingOpen] = useState(false)
  const [heatOpen, setHeatOpen] = useState(false)
  const [barOpen, setBarOpen] = useState(false)
  const [routeOpen, setRouteOpen] = useState(false)
  const [flylineOpen, setFlylineOpen] = useState(false)
  const [markerOpen, setMarkerOpen] = useState(false)
  const [axisOpen, setAxisOpen] = useState(false)
  const [legendOpen, setLegendOpen] = useState(false)
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const [displayOpen, setDisplayOpen] = useState(false)
  const [paddingOpen, setPaddingOpen] = useState(false)
  const [dataOpen, setDataOpen] = useState(false)
  const [dataJsonDraft, setDataJsonDraft] = useState("")
  const [dataJsonError, setDataJsonError] = useState<string | null>(null)
  const [geoUploadError, setGeoUploadError] = useState<string | null>(null)
  const [resolvedDrillName, setResolvedDrillName] = useState<{ code: string; name: string } | null>(null)
  const geoFileInputRef = useRef<HTMLInputElement | null>(null)
  const outline = cfg.outline ?? createDefaultWhaleMap2dOutline(presetId)
  const opacityPercent = Math.round(Math.max(0, Math.min(1, layerOpacity)) * 100)

  const activeChinaCode = cfg.activeAdcode ?? "100000"
  const isKnownChinaProvinceOrRoot = CHINA_OUTLINE_AREA_OPTIONS.some(
    ([code]) => code === activeChinaCode,
  )
  const explicitActiveName = cfg.activeAdcodeName?.trim() || ""
  // Lazily resolve city/district names from `chinaAdminCatalog` (and `/api/map2d/geo/{adcode}` for
  // rural depth-3 counties absent from the 532-node catalog) only when drilled below province level
  // and no explicit `activeAdcodeName` was already supplied by Rust's `DrillChanged` event.
  useEffect(() => {
    if (
      presetId !== "map-china" ||
      isKnownChinaProvinceOrRoot ||
      explicitActiveName ||
      !/^\d{6}$/.test(activeChinaCode)
    ) {
      return
    }
    let cancelled = false
    void import("@/lib/chinaAdminCatalog")
      .then(async (mod) => {
        if (cancelled) return
        const found = mod.findChinaRegionByCode(activeChinaCode)
        if (found) {
          setResolvedDrillName({ code: activeChinaCode, name: found.name })
          return
        }
        if (
          typeof window !== "undefined" &&
          typeof fetch === "function" &&
          window.location?.origin?.startsWith("http")
        ) {
          try {
            const resp = await fetch(`/api/map2d/geo/${activeChinaCode}`)
            if (!resp.ok || cancelled) return
            const data = (await resp.json()) as {
              features?: Array<{ properties?: { name?: unknown } }>
            }
            const geoName =
              typeof data?.features?.[0]?.properties?.name === "string"
                ? data.features[0].properties.name.trim()
                : ""
            if (geoName && !cancelled) {
              setResolvedDrillName({ code: activeChinaCode, name: geoName })
            }
          } catch {
            // ignore network/abort errors in offline or test environments
          }
        }
      })
      .catch(() => {
        // ignore dynamic import failure in minimal test environments
      })
    return () => {
      cancelled = true
    }
  }, [presetId, activeChinaCode, isKnownChinaProvinceOrRoot, explicitActiveName])

  const activeDrilledDisplayName = (() => {
    const exact = CHINA_OUTLINE_AREA_OPTIONS.find(([code]) => code === activeChinaCode)
    if (exact) return exact[1]
    if (explicitActiveName && explicitActiveName !== activeChinaCode) return explicitActiveName
    if (resolvedDrillName?.code === activeChinaCode) return resolvedDrillName.name
    return activeChinaCode
  })()

  const patchOutline = (patch: Partial<WhaleMap2dOutlineConfig>) => {
    onCommit((prev) => ({
      ...prev,
      outline: {
        ...(prev.outline ?? createDefaultWhaleMap2dOutline(presetId)),
        ...patch,
      },
    }))
  }

  return (
    <div data-testid="outline-map-inspector" className="flex flex-col gap-px">
      {/* 基本设置 */}
      <InspectorSection
        title="基本设置"
        open={basicOpen}
        onOpenChange={setBasicOpen}
        onReset={() =>
          onCommit((prev) => ({
            ...prev,
            outline: createDefaultWhaleMap2dOutline(presetId),
          }))
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          {outerMode && (
            <>
              <PropertyRow label="不透明度" disabled={disabled}>
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <Slider
                    min={0}
                    max={100}
                    step={1}
                    value={[opacityPercent]}
                    disabled={disabled}
                    onValueChange={([pct]) =>
                      onUpdateOpacity?.(Math.max(0, Math.min(1, (pct ?? 100) / 100)))
                    }
                    className="min-w-0 flex-1"
                  />
                  <div className="flex w-14 shrink-0 items-center rounded-[2px] border border-border bg-background px-1">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      aria-label="不透明度"
                      disabled={disabled}
                      value={opacityPercent}
                      onChange={(e) => {
                        const pct = Number(e.target.value)
                        if (Number.isFinite(pct)) {
                          onUpdateOpacity?.(Math.max(0, Math.min(1, pct / 100)))
                        }
                      }}
                      className="h-5 w-full min-w-0 bg-transparent text-right text-xs tabular-nums outline-none"
                    />
                    <span className="pl-0.5 text-[10px] text-muted-foreground">%</span>
                  </div>
                </div>
              </PropertyRow>
              <PropertyRow
                label="鼠标穿透"
                tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
                disabled={disabled}
              >
                <Switch
                  size="sm"
                  checked={mouseThrough}
                  disabled={disabled}
                  aria-label="鼠标穿透"
                  onCheckedChange={(checked) => onUpdateMouseThrough?.(checked)}
                />
              </PropertyRow>
              <PropertyRow label="渲染模式" disabled={disabled}>
                <Select
                  value={outline.renderMode ?? "canvas"}
                  disabled={disabled}
                  onValueChange={(v) =>
                    patchOutline({ renderMode: v as "canvas" | "svg" | "webgpu" })
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="轮廓地图渲染模式"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="canvas" className="text-xs">Canvas</SelectItem>
                      <SelectItem value="webgpu" className="text-xs">WebGPU</SelectItem>
                      <SelectItem value="svg" className="text-xs">SVG</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </PropertyRow>
            </>
          )}

          <PropertyRow label={outerMode ? "地图投影方式" : "投影方式"} disabled={disabled}>
            <Select
              value={cfg.projection ?? "web-mercator"}
              disabled={disabled}
              onValueChange={(v) =>
                onCommit((prev) => ({ ...prev, projection: v as WhaleMapProjectionMode }))
              }
            >
              <SelectTrigger
                size="sm"
                aria-label="轮廓地图投影方式"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="web-mercator" className="text-xs">
                    墨卡托 (EPSG:3857)
                  </SelectItem>
                  <SelectItem value="plate-carree" className="text-xs">
                    平面 (EPSG:4326)
                  </SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>

          <PropertyRow label="显示返回按钮" disabled={disabled}>
            <Switch
              size="sm"
              checked={outline.showBackButton !== false}
              disabled={disabled}
              aria-label="显示返回按钮"
              onCheckedChange={(checked) => patchOutline({ showBackButton: checked })}
            />
          </PropertyRow>

          {outline.showBackButton !== false && (
            <>
              <PropertyRow label="按钮尺寸" disabled={disabled}>
                <div className="flex w-20 items-center rounded-[2px] border border-border bg-background px-1.5">
                  <input
                    type="number"
                    min={18}
                    max={48}
                    step={1}
                    aria-label="返回按钮尺寸"
                    disabled={disabled}
                    value={outline.backButtonSize ?? 24}
                    onChange={(e) => {
                      const val = Number(e.target.value)
                      if (Number.isFinite(val)) {
                        patchOutline({ backButtonSize: Math.max(18, Math.min(48, val)) })
                      }
                    }}
                    className="h-5 w-full min-w-0 bg-transparent text-right text-xs tabular-nums outline-none"
                  />
                  <span className="pl-1 text-[10px] text-muted-foreground">px</span>
                </div>
              </PropertyRow>
              <PropertyRow label="按钮颜色" disabled={disabled}>
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <input
                    type="color"
                    aria-label="返回按钮色块"
                    disabled={disabled}
                    value={/^#[0-9a-fA-F]{6}$/.test(outline.backButtonColor ?? "") ? outline.backButtonColor : "#ffffff"}
                    onChange={(e) => patchOutline({ backButtonColor: e.target.value })}
                    className="h-5 w-6 shrink-0 cursor-pointer rounded-[2px] border border-border bg-transparent p-0"
                  />
                  <Input
                    value={outline.backButtonColor ?? "#ffffff"}
                    disabled={disabled}
                    aria-label="返回按钮颜色"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                    onChange={(e) => patchOutline({ backButtonColor: e.target.value })}
                  />
                </div>
              </PropertyRow>
              <PropertyRow label="按钮位置" disabled={disabled}>
                <Select
                  value={outline.backButtonPosition ?? "top-left"}
                  disabled={disabled}
                  onValueChange={(v) =>
                    patchOutline({
                      backButtonPosition: v as "top-left" | "top-right" | "bottom-left" | "bottom-right",
                    })
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="返回按钮位置"
                    className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="top-left" className="text-xs">左上角</SelectItem>
                      <SelectItem value="top-right" className="text-xs">右上角</SelectItem>
                      <SelectItem value="bottom-left" className="text-xs">左下角</SelectItem>
                      <SelectItem value="bottom-right" className="text-xs">右下角</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </PropertyRow>
            </>
          )}

          {presetId === "map-china" ? (
            <PropertyRow label="地图区域" disabled={disabled}>
              <Select
                value={activeChinaCode}
                disabled={disabled}
                onValueChange={(code) => {
                  const found = CHINA_OUTLINE_AREA_OPTIONS.find(([c]) => c === code)
                  const name = found?.[1] ?? (code === activeChinaCode ? activeDrilledDisplayName : "全国")
                  onCommit((prev) => ({
                    ...prev,
                    regionScope: "china",
                    activeAdcode: code,
                    activeAdcodeName:
                      found?.[1] ?? (code === activeChinaCode ? prev.activeAdcodeName : undefined),
                  }))
                  onDrillToRegion?.(code, name)
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="中国地图区域"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  <SelectGroup>
                    {!isKnownChinaProvinceOrRoot && activeChinaCode && (
                      <SelectItem value={activeChinaCode} className="text-xs">
                        {activeDrilledDisplayName !== activeChinaCode
                          ? `${activeDrilledDisplayName} (${activeChinaCode})`
                          : `下钻区域 (${activeChinaCode})`}
                      </SelectItem>
                    )}
                    {CHINA_OUTLINE_AREA_OPTIONS.map(([code, label]) => (
                      <SelectItem key={code} value={code} className="text-xs">
                        {label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>
          ) : (
            <PropertyRow label="地图区域" disabled={disabled}>
              <Select
                value={cfg.regionScope}
                disabled={disabled}
                onValueChange={(v) =>
                  onCommit((prev) => ({ ...prev, regionScope: v as WhaleMapRegionScope }))
                }
              >
                <SelectTrigger
                  size="sm"
                  aria-label="轮廓地图区域"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="china" className="text-xs">中国 (100000)</SelectItem>
                    <SelectItem value="world" className="text-xs">世界</SelectItem>
                    <SelectItem value="usa" className="text-xs">美国</SelectItem>
                    <SelectItem value="custom" className="text-xs">自定义</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>
          )}

          {!outerMode && (
            <PropertyRow label="行政编码" disabled={disabled}>
              <Input
                value={cfg.activeAdcode ?? "100000"}
                disabled={disabled}
                aria-label="轮廓地图行政编码"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    activeAdcode: e.target.value.trim(),
                    activeAdcodeName: undefined,
                  }))
                }
              />
            </PropertyRow>
          )}

          <PropertyRow label="地图下钻" disabled={disabled}>
            <Switch
              size="sm"
              checked={cfg.drillEnabled !== false}
              disabled={disabled}
              aria-label="地图下钻"
              onCheckedChange={(checked) =>
                onCommit((prev) => ({ ...prev, drillEnabled: checked }))
              }
            />
          </PropertyRow>

          {cfg.drillEnabled !== false && (
            <PropertyRow label="最大下钻层级" disabled={disabled}>
              <Select
                value={String(outline.maxDrillDepth ?? 2)}
                disabled={disabled}
                onValueChange={(v) => {
                  const depth = Number(v)
                  patchOutline({ maxDrillDepth: depth === 1 ? 1 : depth === 3 ? 3 : 2 })
                }}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="最大下钻层级"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="1" className="text-xs">1（省 / 直辖市）</SelectItem>
                    <SelectItem value="2" className="text-xs">2（地级市 / 区县）</SelectItem>
                    <SelectItem value="3" className="text-xs">3（全层级）</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>
          )}

          {presetId === "map-china" && cfg.activeAdcode && cfg.activeAdcode !== "100000" && (
            <PropertyRow label="当前下钻" disabled={disabled}>
              <div className="flex min-w-0 flex-1 items-center justify-between gap-1.5">
                <span className="truncate font-mono text-[11px] text-sky-400">
                  {activeDrilledDisplayName !== cfg.activeAdcode
                    ? `${activeDrilledDisplayName} (${cfg.activeAdcode})`
                    : cfg.activeAdcode}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  className="h-5 shrink-0 px-1.5 text-[10px]"
                  onClick={() => {
                    onCommit((prev) => ({
                      ...prev,
                      activeAdcode: "100000",
                      activeAdcodeName: "全国",
                    }))
                    onDrillToRegion?.("100000", "全国")
                  }}
                >
                  返回全国
                </Button>
              </div>
            </PropertyRow>
          )}

          {!outerMode && (
            <PropertyRow label="透明背景" disabled={disabled}>
              <Switch
                size="sm"
                checked={outline.transparentBg}
                disabled={disabled}
                onCheckedChange={(checked) => patchOutline({ transparentBg: checked })}
              />
            </PropertyRow>
          )}

          {!outerMode && popupCandidates && (
            <PropertyRow label="点击弹窗面板" disabled={disabled}>
              <Select
                value={cfg.adminPopupLayerId || "__none__"}
                disabled={disabled}
                onValueChange={(val) =>
                  onCommit((prev) => ({
                    ...prev,
                    adminPopupLayerId: val === "__none__" ? undefined : val,
                  }))
                }
              >
                <SelectTrigger
                  size="sm"
                  aria-label="轮廓地图弹窗面板"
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
          )}

          {cfg.regionScope === "custom" && (
            <>
              <PropertyRow label="GeoJSON地址" disabled={disabled}>
                <CommitUrlInput
                  value={cfg.geoJsonUrl}
                  disabled={disabled}
                  ariaLabel="自定义轮廓GeoJSON地址"
                  placeholder="https://.../custom.geojson"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
                  onCommit={(geoJsonUrl) =>
                    onCommit((prev) => ({ ...prev, geoJsonUrl }))
                  }
                />
              </PropertyRow>
              <PropertyRow label="导入GeoJSON" disabled={disabled}>
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                  <input
                    ref={geoFileInputRef}
                    type="file"
                    accept=".geojson,.json,application/geo+json,application/json"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      e.target.value = ""
                      if (!file) return
                      const reader = new FileReader()
                      reader.onload = () => {
                        const text = typeof reader.result === "string" ? reader.result : ""
                        try {
                          const parsed = JSON.parse(text) as { features?: unknown; geometry?: unknown }
                          if (!Array.isArray(parsed?.features) && !parsed?.geometry) {
                            setGeoUploadError("GeoJSON 缺少 features 数组")
                            return
                          }
                          setGeoUploadError(null)
                          onCommit((prev) => ({
                            ...prev,
                            regionScope: "custom",
                            customGeoJson: text,
                          }))
                        } catch {
                          setGeoUploadError("GeoJSON 解析失败，请检查 JSON 格式")
                        }
                      }
                      reader.readAsText(file)
                    }}
                  />
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    className="h-6 min-w-0 flex-1 whitespace-nowrap px-1.5 text-[11px]"
                    onClick={() => geoFileInputRef.current?.click()}
                  >
                    <Upload data-icon="inline-start" />
                    {cfg.customGeoJson ? "替换文件" : "上传 .geojson"}
                  </Button>
                  {(cfg.customGeoJson || cfg.geoJsonUrl) && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      disabled={disabled}
                      className="h-6 shrink-0 whitespace-nowrap px-1.5 text-[11px]"
                      onClick={() => {
                        setGeoUploadError(null)
                        onCommit((prev) => ({
                          ...prev,
                          customGeoJson: undefined,
                          geoJsonUrl: "",
                        }))
                      }}
                    >
                      恢复示例
                    </Button>
                  )}
                </div>
              </PropertyRow>
              {geoUploadError && (
                <div className="text-[10px] text-destructive">{geoUploadError}</div>
              )}
            </>
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 0. 数据颜色 (山海鲸 1:1 多色标色带 + 区间最大值) */}
      <InspectorSection
        title="数据颜色"
        open={dataColorOpen}
        onOpenChange={setDataColorOpen}
        onReset={() =>
          patchOutline({
            dataColors: ["#0b3b75", "#1967c2", "#2688eb", "#38bdf8", "#7dd3fc"],
            maxRangeMode: "none",
            maxRangeValue: undefined,
          })
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          {(() => {
            const colors = outline.dataColors?.length
              ? outline.dataColors
              : ["#0b3b75", "#1967c2", "#2688eb", "#38bdf8", "#7dd3fc"]
            return (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-muted-foreground">色阶色带 ({colors.length})</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    aria-label="新增数据颜色"
                    className="h-5 px-1.5 text-[10px]"
                    onClick={() => patchOutline({ dataColors: [...colors, "#38bdf8"] })}
                  >
                    <Plus data-icon="inline-start" />
                    添加色标
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {colors.map((c, idx) => (
                    <div
                      key={`${idx}-${c}`}
                      className="flex items-center gap-0.5 rounded-[2px] border border-border bg-card px-1 py-0.5"
                    >
                      <input
                        type="color"
                        aria-label={`数据色标 ${idx + 1}`}
                        disabled={disabled}
                        value={/^#[0-9a-fA-F]{6}$/.test(c) ? c : "#2688eb"}
                        onChange={(e) =>
                          patchOutline({
                            dataColors: colors.map((x, i) => (i === idx ? e.target.value : x)),
                          })
                        }
                        className="size-4 cursor-pointer rounded-[2px] border-0 bg-transparent p-0"
                      />
                      <span className="font-mono text-[9px] text-muted-foreground">{c}</span>
                      {colors.length > 2 && (
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label={`删除数据色标 ${idx + 1}`}
                          onClick={() =>
                            patchOutline({ dataColors: colors.filter((_, i) => i !== idx) })
                          }
                          className="text-muted-foreground hover:text-destructive"
                        >
                          <X className="size-2.5" />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <PropertyRow label="区间最大值" disabled={disabled}>
                  <div className="flex min-w-0 flex-1 items-center gap-1">
                    <Select
                      value={outline.maxRangeMode ?? "none"}
                      disabled={disabled}
                      onValueChange={(v) =>
                        patchOutline({ maxRangeMode: v as "none" | "custom" })
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="数据颜色区间最大值模式"
                        className="h-6 w-20 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="none" className="text-xs">无</SelectItem>
                          <SelectItem value="custom" className="text-xs">自定义</SelectItem>
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    {outline.maxRangeMode === "custom" && (
                      <Input
                        type="number"
                        value={outline.maxRangeValue ?? 100}
                        disabled={disabled}
                        aria-label="数据颜色区间最大值"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          if (Number.isFinite(v)) patchOutline({ maxRangeValue: v })
                        }}
                      />
                    )}
                  </div>
                </PropertyRow>
              </>
            )
          })()}
        </FieldGroup>
      </InspectorSection>

      {/* 1. 底图层 */}
      <InspectorSection title="底图层" open={baseOpen} onOpenChange={setBaseOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="显示底图层" disabled={disabled}>
            <Switch
              checked={outline.showBase}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showBase: checked })}
            />
          </PropertyRow>
          <PropertyRow label="底图提示信息" disabled={disabled}>
            <Switch
              size="sm"
              checked={outline.baseShowTooltip !== false}
              disabled={disabled}
              aria-label="底图层提示信息"
              onCheckedChange={(checked) => patchOutline({ baseShowTooltip: checked })}
            />
          </PropertyRow>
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
                  onClick={() => patchOutline({ fillType: mode })}
                  className={`h-6 text-[11px] transition-colors ${
                    (outline.fillType ?? "color") === mode
                      ? "bg-[#1677ff] font-medium text-white"
                      : "bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </PropertyRow>
          {outline.fillType === "image" && (
            <>
              <PropertyRow label="背景图片" disabled={disabled}>
                <CommitUrlInput
                  value={outline.fillImageUrl ?? ""}
                  disabled={disabled}
                  ariaLabel="底图背景图片地址"
                  placeholder="https://.../texture.png"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
                  onCommit={(fillImageUrl) => patchOutline({ fillImageUrl })}
                />
              </PropertyRow>
              <PropertyRow label="填充方式" disabled={disabled}>
                <Select
                  value={outline.fillImageMode ?? "stretch"}
                  disabled={disabled}
                  onValueChange={(v) =>
                    patchOutline({ fillImageMode: v as "stretch" | "tile" })
                  }
                >
                  <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="stretch" className="text-xs">拉伸填充</SelectItem>
                      <SelectItem value="tile" className="text-xs">平铺重复</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </PropertyRow>
            </>
          )}
          <PropertyRow label="色阶模式" disabled={disabled}>
            <Select
              value={outline.colorMode ?? "adaptive"}
              disabled={disabled}
              onValueChange={(v) =>
                patchOutline({ colorMode: v as "adaptive" | "custom" })
              }
            >
              <SelectTrigger
                size="sm"
                aria-label="底图色阶模式"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="adaptive" className="text-xs">自适应色阶</SelectItem>
                  <SelectItem value="custom" className="text-xs">自定义区间色阶</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          <PropertyRow label="默认填充色" disabled={disabled}>
            <Input
              value={outline.baseFillColor}
              disabled={disabled}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
              onChange={(e) => patchOutline({ baseFillColor: e.target.value })}
            />
          </PropertyRow>
          <PropertyRow label="高亮填充色" disabled={disabled}>
            <Input
              value={outline.hoverFillColor}
              disabled={disabled}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
              onChange={(e) => patchOutline({ hoverFillColor: e.target.value })}
            />
          </PropertyRow>
          <PropertyRow label="选中填充色" disabled={disabled}>
            <Input
              value={outline.selectedFillColor}
              disabled={disabled}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
              onChange={(e) => patchOutline({ selectedFillColor: e.target.value })}
            />
          </PropertyRow>
          <PropertyRow label="分界线样式" disabled={disabled}>
            <Select
              value={outline.borderStyle ?? "solid"}
              disabled={disabled}
              onValueChange={(v) =>
                patchOutline({ borderStyle: v as "solid" | "dashed" | "dotted" })
              }
            >
              <SelectTrigger
                size="sm"
                aria-label="分界线样式"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="solid" className="text-xs">实线</SelectItem>
                  <SelectItem value="dashed" className="text-xs">虚线</SelectItem>
                  <SelectItem value="dotted" className="text-xs">点线</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          <PropertyRow label="边界线颜色" disabled={disabled}>
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <Input
                value={outline.borderColor}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => patchOutline({ borderColor: e.target.value })}
              />
              <Input
                type="number"
                min={0.5}
                max={8}
                step={0.5}
                aria-label="分界线粗细"
                value={outline.borderWidth ?? 1}
                disabled={disabled}
                className="h-6 w-12 rounded-[2px] px-1 text-xs"
                onChange={(e) =>
                  patchOutline({
                    borderWidth: Math.max(0.5, Math.min(8, Number(e.target.value) || 1)),
                  })
                }
              />
            </div>
          </PropertyRow>
          <PropertyRow label="外轮廓线" disabled={disabled}>
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <Input
                value={outline.outerBorderColor ?? ""}
                placeholder="跟随发光色"
                disabled={disabled}
                aria-label="外轮廓线颜色"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => patchOutline({ outerBorderColor: e.target.value })}
              />
              <Input
                type="number"
                min={0}
                max={8}
                step={0.2}
                aria-label="外轮廓线粗细"
                value={outline.outerBorderWidth ?? 1.2}
                disabled={disabled}
                className="h-6 w-12 rounded-[2px] px-1 text-xs"
                onChange={(e) =>
                  patchOutline({
                    outerBorderWidth: Math.max(0, Math.min(8, Number(e.target.value) || 0)),
                  })
                }
              />
            </div>
          </PropertyRow>
          <PropertyRow label="外发光颜色" disabled={disabled}>
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <Input
                value={outline.outerGlowColor}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => patchOutline({ outerGlowColor: e.target.value })}
              />
              <Input
                type="number"
                min={0}
                max={4}
                step={0.2}
                aria-label="外轮廓线发光强度"
                value={outline.outerGlowStrength ?? 1}
                disabled={disabled}
                className="h-6 w-12 rounded-[2px] px-1 text-xs"
                onChange={(e) =>
                  patchOutline({
                    outerGlowStrength: Math.max(0, Math.min(4, Number(e.target.value) || 0)),
                  })
                }
              />
            </div>
          </PropertyRow>
          <PropertyRow label="启用阴影" disabled={disabled}>
            <Switch
              checked={Boolean(outline.showShadow)}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showShadow: checked })}
            />
          </PropertyRow>
          {outline.showShadow && (
            <PropertyRow label="阴影色 / 偏移" disabled={disabled}>
              <div className="flex flex-1 items-center gap-1">
                <Input
                  value={outline.shadowColor ?? "#020617aa"}
                  disabled={disabled}
                  className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                  onChange={(e) => patchOutline({ shadowColor: e.target.value })}
                />
                <Input
                  type="number"
                  min={1}
                  max={24}
                  value={outline.shadowBlur ?? 6}
                  disabled={disabled}
                  className="h-6 w-14 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) =>
                    patchOutline({ shadowBlur: Math.max(1, Math.min(24, Number(e.target.value) || 6)) })
                  }
                />
              </div>
            </PropertyRow>
          )}
          <PropertyRow label="显示区域文字" disabled={disabled}>
            <Switch
              checked={outline.showLabels}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showLabels: checked })}
            />
          </PropertyRow>
          {outline.showLabels && (
            <>
              <PropertyRow label="强制显示名称" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={Boolean(outline.forceShowLabels)}
                  disabled={disabled}
                  aria-label="强制显示所有区域名称"
                  onCheckedChange={(checked) => patchOutline({ forceShowLabels: checked })}
                />
              </PropertyRow>
              <PropertyRow label="名称字体" disabled={disabled}>
                <div className="flex min-w-0 flex-1 items-center gap-1">
                  <Select
                    value={outline.labelFontFamily ?? "sans-serif"}
                    disabled={disabled}
                    onValueChange={(v) => patchOutline({ labelFontFamily: v })}
                  >
                    <SelectTrigger size="sm" aria-label="区域名称字体" className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="sans-serif" className="text-xs">默认无衬线</SelectItem>
                        <SelectItem value="Microsoft YaHei" className="text-xs">微软雅黑</SelectItem>
                        <SelectItem value="PingFang SC" className="text-xs">苹方</SelectItem>
                        <SelectItem value="SimHei" className="text-xs">黑体</SelectItem>
                        <SelectItem value="monospace" className="text-xs">等宽数字</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    size="xs"
                    variant={outline.labelBold ? "default" : "outline"}
                    disabled={disabled}
                    aria-label="区域名称加粗"
                    className="h-6 w-6 shrink-0 px-0 font-bold text-[11px]"
                    onClick={() => patchOutline({ labelBold: !outline.labelBold })}
                  >
                    B
                  </Button>
                </div>
              </PropertyRow>
              <PropertyRow label="文字色 / 字号" disabled={disabled}>
                <div className="flex flex-1 items-center gap-1">
                  <Input
                    value={outline.labelColor}
                    disabled={disabled}
                    className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                    onChange={(e) => patchOutline({ labelColor: e.target.value })}
                  />
                  <Input
                    type="number"
                    min={8}
                    max={20}
                    step="any"
                    value={outline.labelSize}
                    disabled={disabled}
                    className="h-6 w-14 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) =>
                      patchOutline({ labelSize: Math.max(8, Math.min(20, Number(e.target.value) || 10.5)) })
                    }
                  />
                </div>
              </PropertyRow>
            </>
          )}
          <PropertyRow label="南海小地图" disabled={disabled}>
            <Switch
              checked={outline.showMinimap !== false}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showMinimap: checked })}
            />
          </PropertyRow>
          <PropertyRow label="提示信息" disabled={disabled}>
            <Switch
              checked={outline.showTooltip !== false}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showTooltip: checked })}
            />
          </PropertyRow>

          {outline.colorMode === "custom" && (
            <div className="flex flex-col gap-1 border-t border-border/60 pt-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-muted-foreground">
                  自定义色阶区间 ({outline.ranges.length})
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() =>
                    patchOutline({
                      ranges: [
                        ...outline.ranges,
                        { max: 100, fillColor: "#2563eb" },
                      ],
                    })
                  }
                >
                  <Plus data-icon="inline-start" />
                  区间
                </Button>
              </div>
              {outline.ranges.map((r, idx) => (
                <div key={idx} className="flex items-center gap-1">
                  <Input
                    type="number"
                    placeholder="下限"
                    aria-label={`色阶 ${idx + 1} 下限`}
                    value={r.min ?? ""}
                    disabled={disabled}
                    className="h-5 w-14 rounded-[2px] px-1 text-[10px]"
                    onChange={(e) => {
                      const raw = e.target.value.trim()
                      if (raw === "") {
                        patchOutline({
                          ranges: outline.ranges.map((x, i) => (i === idx ? { ...x, min: null } : x)),
                        })
                        return
                      }
                      const nextVal = Number(raw)
                      if (!Number.isFinite(nextVal)) return
                      patchOutline({
                        ranges: outline.ranges.map((x, i) => (i === idx ? { ...x, min: nextVal } : x)),
                      })
                    }}
                  />
                  <Input
                    type="number"
                    placeholder="上限"
                    aria-label={`色阶 ${idx + 1} 上限`}
                    value={r.max ?? ""}
                    disabled={disabled}
                    className="h-5 w-14 rounded-[2px] px-1 text-[10px]"
                    onChange={(e) => {
                      const raw = e.target.value.trim()
                      if (raw === "") {
                        patchOutline({
                          ranges: outline.ranges.map((x, i) => (i === idx ? { ...x, max: null } : x)),
                        })
                        return
                      }
                      const nextVal = Number(raw)
                      if (!Number.isFinite(nextVal)) return
                      patchOutline({
                        ranges: outline.ranges.map((x, i) => (i === idx ? { ...x, max: nextVal } : x)),
                      })
                    }}
                  />
                  <Input
                    value={r.fillColor}
                    aria-label={`色阶 ${idx + 1} 填充色`}
                    disabled={disabled}
                    className="h-5 min-w-0 flex-1 rounded-[2px] px-1 font-mono text-[10px]"
                    onChange={(e) =>
                      patchOutline({
                        ranges: outline.ranges.map((x, i) =>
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
                    aria-label={`删除色阶 ${idx + 1}`}
                    onClick={() =>
                      patchOutline({ ranges: outline.ranges.filter((_, i) => i !== idx) })
                    }
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 2. 呼吸点层 */}
      <InspectorSection
        title="呼吸点层"
        open={breathingOpen}
        onOpenChange={setBreathingOpen}
        dimmed={!outline.showBreathing}
        switchControl={{
          checked: outline.showBreathing,
          disabled,
          ariaLabel: "呼吸点层开关",
          onCheckedChange: (checked) => patchOutline({ showBreathing: checked }),
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="显示呼吸点" disabled={disabled}>
            <Switch
              checked={outline.showBreathing}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showBreathing: checked })}
            />
          </PropertyRow>
          <PropertyRow label="提示信息" disabled={disabled}>
            <Switch
              size="sm"
              checked={outline.breathingShowTooltip !== false}
              disabled={disabled}
              aria-label="呼吸点提示信息"
              onCheckedChange={(checked) => patchOutline({ breathingShowTooltip: checked })}
            />
          </PropertyRow>
          <PropertyRow label="显示名称" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(outline.breathingShowName)}
              disabled={disabled}
              aria-label="呼吸点显示名称"
              onCheckedChange={(checked) => patchOutline({ breathingShowName: checked })}
            />
          </PropertyRow>
          <PropertyRow label="呼吸点形状" disabled={disabled}>
            <Select
              value={outline.breathingShape ?? "circle"}
              disabled={disabled}
              onValueChange={(v) =>
                patchOutline({
                  breathingShape: v as NonNullable<WhaleMap2dOutlineConfig["breathingShape"]>,
                })
              }
            >
              <SelectTrigger size="sm" aria-label="呼吸点形状" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="circle" className="text-xs">圆形</SelectItem>
                  <SelectItem value="rect" className="text-xs">矩形</SelectItem>
                  <SelectItem value="roundRect" className="text-xs">圆角矩形</SelectItem>
                  <SelectItem value="triangle" className="text-xs">三角形</SelectItem>
                  <SelectItem value="diamond" className="text-xs">菱形</SelectItem>
                  <SelectItem value="pin" className="text-xs">图钉</SelectItem>
                  <SelectItem value="arrow" className="text-xs">箭头</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          <PropertyRow label="颜色" disabled={disabled}>
            <Input
              value={outline.breathingColor}
              disabled={disabled}
              className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
              onChange={(e) => patchOutline({ breathingColor: e.target.value })}
            />
          </PropertyRow>
          <PropertyRow label="半径 (px)" disabled={disabled}>
            <Slider
              min={2}
              max={16}
              step={0.5}
              disabled={disabled}
              value={[outline.breathingRadius]}
              onValueChange={([val]) => patchOutline({ breathingRadius: val ?? 4.5 })}
              className="flex-1"
            />
          </PropertyRow>
          <PropertyRow label="最小 / 最大半径" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 gap-1">
              <Input
                type="number"
                min={1}
                max={30}
                value={outline.breathingMinRadius ?? 3}
                disabled={disabled}
                aria-label="呼吸点最小半径"
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchOutline({ breathingMinRadius: Math.max(1, Number(e.target.value) || 3) })
                }
              />
              <Input
                type="number"
                min={2}
                max={60}
                value={outline.breathingMaxRadius ?? 12}
                disabled={disabled}
                aria-label="呼吸点最大半径"
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchOutline({ breathingMaxRadius: Math.max(2, Number(e.target.value) || 12) })
                }
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      {/* 3. 热力层 */}
      <InspectorSection
        title="热力层"
        open={heatOpen}
        onOpenChange={setHeatOpen}
        dimmed={!outline.showHeatmap}
        switchControl={{
          checked: outline.showHeatmap,
          disabled,
          ariaLabel: "热力层开关",
          onCheckedChange: (checked) => patchOutline({ showHeatmap: checked }),
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="显示热力层" disabled={disabled}>
            <Switch
              checked={outline.showHeatmap}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showHeatmap: checked })}
            />
          </PropertyRow>
          {(() => {
            const hColors = outline.heatColors?.length
              ? outline.heatColors
              : ["#2563eb", "#06b6d4", "#22c55e", "#facc15", "#ef4444"]
            return (
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-muted-foreground">热力圈颜色</span>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    className="h-5 px-1.5 text-[10px]"
                    onClick={() => patchOutline({ heatColors: [...hColors, "#ef4444"] })}
                  >
                    <Plus data-icon="inline-start" />
                    色标
                  </Button>
                </div>
                <div className="flex flex-wrap gap-1">
                  {hColors.map((c, idx) => (
                    <div
                      key={`${idx}-${c}`}
                      className="flex items-center gap-0.5 rounded-[2px] border border-border bg-card px-1 py-0.5"
                    >
                      <input
                        type="color"
                        aria-label={`热力色标 ${idx + 1}`}
                        disabled={disabled}
                        value={/^#[0-9a-fA-F]{6}$/.test(c) ? c : "#ef4444"}
                        onChange={(e) =>
                          patchOutline({
                            heatColors: hColors.map((x, i) => (i === idx ? e.target.value : x)),
                          })
                        }
                        className="size-4 cursor-pointer rounded-[2px] border-0 bg-transparent p-0"
                      />
                      {hColors.length > 2 && (
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label={`删除热力色标 ${idx + 1}`}
                          onClick={() =>
                            patchOutline({ heatColors: hColors.filter((_, i) => i !== idx) })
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
            )
          })()}
          <PropertyRow label="半径 (px)" disabled={disabled}>
            <Slider
              min={10}
              max={120}
              step={2}
              disabled={disabled}
              value={[outline.heatRadius ?? 32]}
              onValueChange={([val]) => patchOutline({ heatRadius: val ?? 32 })}
              className="flex-1"
            />
          </PropertyRow>
          <PropertyRow label="模糊度" disabled={disabled}>
            <Slider
              min={0.2}
              max={1.5}
              step={0.05}
              disabled={disabled}
              value={[outline.heatBlur ?? 0.85]}
              onValueChange={([val]) => patchOutline({ heatBlur: val ?? 0.85 })}
              className="flex-1"
            />
          </PropertyRow>
          <PropertyRow label="不透明度" disabled={disabled}>
            <Slider
              min={0.1}
              max={1}
              step={0.05}
              disabled={disabled}
              value={[outline.heatOpacity ?? 0.82]}
              onValueChange={([val]) => patchOutline({ heatOpacity: val ?? 0.82 })}
              className="flex-1"
            />
          </PropertyRow>
          <PropertyRow label="最小透明度" disabled={disabled}>
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <Slider
                min={0}
                max={100}
                step={5}
                disabled={disabled}
                value={[Math.round((outline.heatMinOpacity ?? 0.05) * 100)]}
                onValueChange={([val]) =>
                  patchOutline({ heatMinOpacity: Math.max(0, Math.min(1, (val ?? 5) / 100)) })
                }
                className="flex-1"
              />
              <span className="w-8 text-right font-mono text-[10px] text-muted-foreground">
                {Math.round((outline.heatMinOpacity ?? 0.05) * 100)}%
              </span>
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      {/* 4. 柱状层 */}
      <InspectorSection
        title="柱状层"
        open={barOpen}
        onOpenChange={setBarOpen}
        dimmed={!outline.showBars}
        switchControl={{
          checked: outline.showBars,
          disabled,
          ariaLabel: "柱状层开关",
          onCheckedChange: (checked) => patchOutline({ showBars: checked }),
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="显示柱状层" disabled={disabled}>
            <Switch
              checked={outline.showBars}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showBars: checked })}
            />
          </PropertyRow>
          <PropertyRow label="最高高度" disabled={disabled}>
            <Input
              type="number"
              min={12}
              max={140}
              value={outline.barMaxHeight}
              disabled={disabled}
              className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
              onChange={(e) =>
                patchOutline({ barMaxHeight: Math.max(12, Math.min(140, Number(e.target.value) || 56)) })
              }
            />
          </PropertyRow>
          <PropertyRow label="柱宽" disabled={disabled}>
            <Input
              type="number"
              min={3}
              max={24}
              value={outline.barWidth}
              disabled={disabled}
              className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
              onChange={(e) =>
                patchOutline({ barWidth: Math.max(3, Math.min(24, Number(e.target.value) || 8)) })
              }
            />
          </PropertyRow>
          <PropertyRow label="柱体颜色" disabled={disabled}>
            <Input
              value={outline.barColor}
              disabled={disabled}
              className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
              onChange={(e) => patchOutline({ barColor: e.target.value })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      {/* 5. 路线层 */}
      <InspectorSection
        title="路线层"
        open={routeOpen}
        onOpenChange={setRouteOpen}
        dimmed={!outline.showRoutes}
        switchControl={{
          checked: outline.showRoutes,
          disabled,
          ariaLabel: "路线层开关",
          onCheckedChange: (checked) => patchOutline({ showRoutes: checked }),
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="显示路线层" disabled={disabled}>
            <Switch
              checked={outline.showRoutes}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showRoutes: checked })}
            />
          </PropertyRow>
          <PropertyRow label="路线虚线" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(outline.routeDashed)}
              disabled={disabled}
              aria-label="路线虚线"
              onCheckedChange={(checked) =>
                patchOutline({
                  routeDashed: checked,
                  routePattern: checked ? "dashed" : outline.routePattern === "dashed" ? "solid" : outline.routePattern,
                })
              }
            />
          </PropertyRow>
          <PropertyRow label="线条样式" disabled={disabled}>
            <Select
              value={outline.routePattern ?? "arrow"}
              disabled={disabled}
              onValueChange={(v) =>
                patchOutline({ routePattern: v as "solid" | "dashed" | "stripe" | "arrow" })
              }
            >
              <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="solid" className="text-xs">实线</SelectItem>
                  <SelectItem value="dashed" className="text-xs">虚线</SelectItem>
                  <SelectItem value="stripe" className="text-xs">流光条纹</SelectItem>
                  <SelectItem value="arrow" className="text-xs">箭头流动</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          <PropertyRow label="颜色 / 宽度" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <Input
                value={outline.routeColor ?? "#22d3ee"}
                disabled={disabled}
                className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => patchOutline({ routeColor: e.target.value })}
              />
              <Input
                type="number"
                min={0.5}
                max={12}
                step="any"
                value={outline.routeWidth ?? 2.2}
                disabled={disabled}
                className="h-6 w-14 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchOutline({ routeWidth: Number(e.target.value) || 2.2 })}
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      {/* 6. 飞线层 */}
      <InspectorSection
        title="飞线层"
        open={flylineOpen}
        onOpenChange={setFlylineOpen}
        dimmed={!outline.showFlylines}
        switchControl={{
          checked: outline.showFlylines,
          disabled,
          ariaLabel: "飞线层开关",
          onCheckedChange: (checked) => patchOutline({ showFlylines: checked }),
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="显示飞线层" disabled={disabled}>
            <Switch
              checked={outline.showFlylines}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showFlylines: checked })}
            />
          </PropertyRow>
          <PropertyRow label="提示信息" disabled={disabled}>
            <Switch
              size="sm"
              checked={outline.flylineShowTooltip !== false}
              disabled={disabled}
              aria-label="飞线提示信息"
              onCheckedChange={(checked) => patchOutline({ flylineShowTooltip: checked })}
            />
          </PropertyRow>
          <PropertyRow label="动画类型" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-border">
              {(
                [
                  ["flyline", "飞线"],
                  ["route", "航线"],
                ] as const
              ).map(([mode, lbl]) => (
                <button
                  key={mode}
                  type="button"
                  disabled={disabled}
                  onClick={() => patchOutline({ flylineAnimType: mode })}
                  className={`h-6 text-[11px] transition-colors ${
                    (outline.flylineAnimType ?? "flyline") === mode
                      ? "bg-[#1677ff] font-medium text-white"
                      : "bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </PropertyRow>
          <PropertyRow label="飞线颜色" disabled={disabled}>
            <Input
              value={outline.flylineColor ?? "#38bdf8"}
              disabled={disabled}
              className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
              onChange={(e) => patchOutline({ flylineColor: e.target.value })}
            />
          </PropertyRow>
          <PropertyRow label="高亮颜色" disabled={disabled}>
            <Input
              value={outline.flylineHighlightColor ?? "#fde047"}
              disabled={disabled}
              aria-label="飞线高亮颜色"
              className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
              onChange={(e) => patchOutline({ flylineHighlightColor: e.target.value })}
            />
          </PropertyRow>
          <PropertyRow label="粗细 / 弧度" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <Input
                type="number"
                step={0.2}
                min={0.5}
                max={10}
                aria-label="飞线粗细"
                value={outline.flylineWidth ?? 1.8}
                disabled={disabled}
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchOutline({ flylineWidth: Math.max(0.5, Number(e.target.value) || 1.8) })}
              />
              <Input
                type="number"
                step="any"
                min={-0.6}
                max={0.6}
                aria-label="飞线弧度"
                value={outline.flylineCurvature ?? 0.24}
                disabled={disabled}
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchOutline({ flylineCurvature: Number(e.target.value) || 0.24 })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="飞行速度" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <Select
                value={outline.flylineSpeedLevel ?? "normal"}
                disabled={disabled}
                onValueChange={(v) => {
                  const speed = v === "slow" ? 0.5 : v === "fast" ? 2.2 : 1
                  patchOutline({
                    flylineSpeedLevel: v as "slow" | "normal" | "fast",
                    flylineSpeed: speed,
                  })
                }}
              >
                <SelectTrigger size="sm" aria-label="飞行速度档位" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="slow" className="text-xs">慢</SelectItem>
                    <SelectItem value="normal" className="text-xs">正常</SelectItem>
                    <SelectItem value="fast" className="text-xs">快</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
              <Input
                type="number"
                step="any"
                min={0.1}
                max={5}
                aria-label="飞线速度倍率"
                value={outline.flylineSpeed ?? 1}
                disabled={disabled}
                className="h-6 w-14 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchOutline({ flylineSpeed: Number(e.target.value) || 1 })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="飞行物样式" disabled={disabled}>
            <Select
              value={outline.flylineSymbolStyle ?? "arrow"}
              disabled={disabled}
              onValueChange={(v) =>
                patchOutline({
                  flylineSymbolStyle: v as NonNullable<WhaleMap2dOutlineConfig["flylineSymbolStyle"]>,
                })
              }
            >
              <SelectTrigger size="sm" aria-label="飞行物样式" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="arrow" className="text-xs">箭头</SelectItem>
                  <SelectItem value="circle" className="text-xs">圆点</SelectItem>
                  <SelectItem value="plane" className="text-xs">飞机</SelectItem>
                  <SelectItem value="pin" className="text-xs">图钉</SelectItem>
                  <SelectItem value="none" className="text-xs">无</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          <PropertyRow label="飞行物宽高" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 gap-1">
              <Input
                type="number"
                min={4}
                max={48}
                aria-label="飞行物宽度"
                value={outline.flylineSymbolWidth ?? 12}
                disabled={disabled}
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchOutline({ flylineSymbolWidth: Math.max(4, Number(e.target.value) || 12) })
                }
              />
              <Input
                type="number"
                min={4}
                max={48}
                aria-label="飞行物高度"
                value={outline.flylineSymbolHeight ?? 12}
                disabled={disabled}
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchOutline({ flylineSymbolHeight: Math.max(4, Number(e.target.value) || 12) })
                }
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      {/* 7. 标记层 */}
      <InspectorSection
        title="标记层"
        open={markerOpen}
        onOpenChange={setMarkerOpen}
        dimmed={!outline.showMarkers}
        switchControl={{
          checked: outline.showMarkers,
          disabled,
          ariaLabel: "标记层开关",
          onCheckedChange: (checked) => patchOutline({ showMarkers: checked }),
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="显示标记层" disabled={disabled}>
            <Switch
              checked={outline.showMarkers}
              disabled={disabled}
              onCheckedChange={(checked) => patchOutline({ showMarkers: checked })}
            />
          </PropertyRow>
          <PropertyRow label="提示信息" disabled={disabled}>
            <Switch
              size="sm"
              checked={outline.markerShowTooltip !== false}
              disabled={disabled}
              aria-label="标记层提示信息"
              onCheckedChange={(checked) => patchOutline({ markerShowTooltip: checked })}
            />
          </PropertyRow>
          <PropertyRow label="标记样式" disabled={disabled}>
            <Select
              value={outline.markerShape ?? "pin"}
              disabled={disabled}
              onValueChange={(v) =>
                patchOutline({
                  markerShape: v as "pin" | "circle" | "hex" | "diamond" | "pulse",
                })
              }
            >
              <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="pin" className="text-xs">图钉</SelectItem>
                  <SelectItem value="pulse" className="text-xs">呼吸点</SelectItem>
                  <SelectItem value="circle" className="text-xs">圆点</SelectItem>
                  <SelectItem value="hex" className="text-xs">六边形</SelectItem>
                  <SelectItem value="diamond" className="text-xs">菱形</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
          <PropertyRow label="自定义图片" disabled={disabled}>
            <CommitUrlInput
              value={outline.markerImageUrl ?? ""}
              disabled={disabled}
              ariaLabel="标记层自定义图片"
              placeholder="/kits/map2d/icons/..."
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
              onCommit={(markerImageUrl) => patchOutline({ markerImageUrl })}
            />
          </PropertyRow>
          <PropertyRow label="颜色 / 大小" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <Input
                value={outline.markerColor ?? "#38bdf8"}
                disabled={disabled}
                className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => patchOutline({ markerColor: e.target.value })}
              />
              <Input
                type="number"
                step="any"
                min={0.5}
                max={2.6}
                value={outline.markerSize ?? 1}
                disabled={disabled}
                className="h-6 w-14 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchOutline({ markerSize: Number(e.target.value) || 1 })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="宽高 (px)" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 gap-1">
              <Input
                type="number"
                min={8}
                max={120}
                aria-label="标记宽度"
                value={outline.markerWidth ?? 24}
                disabled={disabled}
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchOutline({ markerWidth: Math.max(8, Number(e.target.value) || 24) })
                }
              />
              <Input
                type="number"
                min={8}
                max={120}
                aria-label="标记高度"
                value={outline.markerHeight ?? 24}
                disabled={disabled}
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchOutline({ markerHeight: Math.max(8, Number(e.target.value) || 24) })
                }
              />
            </div>
          </PropertyRow>
          <PropertyRow label="透明度" disabled={disabled}>
            <Slider
              min={0}
              max={100}
              step={5}
              disabled={disabled}
              value={[Math.round((outline.markerOpacity ?? 1) * 100)]}
              onValueChange={([v]) =>
                patchOutline({ markerOpacity: Math.max(0, Math.min(1, (v ?? 100) / 100)) })
              }
              className="flex-1"
            />
          </PropertyRow>
          <PropertyRow label="显示名称" disabled={disabled}>
            <Switch
              size="sm"
              checked={outline.markerShowName !== false}
              disabled={disabled}
              aria-label="标记显示名称"
              onCheckedChange={(checked) => patchOutline({ markerShowName: checked })}
            />
          </PropertyRow>
          {outline.markerShowName !== false && (
            <PropertyRow label="名称偏移" disabled={disabled}>
              <div className="grid flex-1 grid-cols-2 gap-1">
                <Input
                  type="number"
                  aria-label="标记名称X偏移"
                  value={outline.markerNameOffset?.[0] ?? 0}
                  disabled={disabled}
                  className="h-6 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) =>
                    patchOutline({
                      markerNameOffset: [Number(e.target.value) || 0, outline.markerNameOffset?.[1] ?? -14],
                    })
                  }
                />
                <Input
                  type="number"
                  aria-label="标记名称Y偏移"
                  value={outline.markerNameOffset?.[1] ?? -14}
                  disabled={disabled}
                  className="h-6 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) =>
                    patchOutline({
                      markerNameOffset: [outline.markerNameOffset?.[0] ?? 0, Number(e.target.value) || 0],
                    })
                  }
                />
              </div>
            </PropertyRow>
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 8. 轴 (山海鲸 1:1 轮廓地图坐标系轴配置) */}
      <InspectorSection
        title="轴"
        open={axisOpen}
        onOpenChange={setAxisOpen}
        dimmed={!outline.showAxis}
        switchControl={{
          checked: Boolean(outline.showAxis),
          disabled,
          ariaLabel: "显示坐标轴",
          onCheckedChange: (checked) => patchOutline({ showAxis: checked }),
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="X轴标题" disabled={disabled}>
            <Input
              value={outline.axisXLabel ?? "经度 (°E)"}
              disabled={disabled}
              aria-label="地图X轴标题"
              className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchOutline({ axisXLabel: e.target.value })}
            />
          </PropertyRow>
          <PropertyRow label="Y轴标题" disabled={disabled}>
            <Input
              value={outline.axisYLabel ?? "纬度 (°N)"}
              disabled={disabled}
              aria-label="地图Y轴标题"
              className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchOutline({ axisYLabel: e.target.value })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      {/* 9. 图例 (山海鲸 1:1 完整图例配置) */}
      {(() => {
        const legend = outline.legend ?? {}
        const patchLegend = (p: Partial<NonNullable<WhaleMap2dOutlineConfig["legend"]>>) =>
          patchOutline({ legend: { ...legend, ...p } })
        return (
          <InspectorSection
            title="图例"
            open={legendOpen}
            onOpenChange={setLegendOpen}
            dimmed={!legend.enabled}
            switchControl={{
              checked: Boolean(legend.enabled),
              disabled,
              ariaLabel: "图例开关",
              onCheckedChange: (checked) => patchLegend({ enabled: checked }),
            }}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <PropertyRow label="图例类型" disabled={disabled}>
                <div className="grid flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-border">
                  {(
                    [
                      ["plain", "普通"],
                      ["scroll", "翻页"],
                    ] as const
                  ).map(([t, lbl]) => (
                    <button
                      key={t}
                      type="button"
                      disabled={disabled}
                      onClick={() => patchLegend({ type: t })}
                      className={`h-6 text-[11px] transition-colors ${
                        (legend.type ?? "plain") === t
                          ? "bg-[#1677ff] font-medium text-white"
                          : "bg-card text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </PropertyRow>
              <PropertyRow label="图例位置" disabled={disabled}>
                <Select
                  value={legend.position ?? "top-right"}
                  disabled={disabled}
                  onValueChange={(v) =>
                    patchLegend({
                      position: v as NonNullable<WhaleMap2dOutlineConfig["legend"]>["position"],
                    })
                  }
                >
                  <SelectTrigger size="sm" aria-label="图例位置" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="top-left" className="text-xs">左上角</SelectItem>
                      <SelectItem value="top-center" className="text-xs">顶部居中</SelectItem>
                      <SelectItem value="top-right" className="text-xs">右上角</SelectItem>
                      <SelectItem value="bottom-left" className="text-xs">左下角</SelectItem>
                      <SelectItem value="bottom-center" className="text-xs">底部居中</SelectItem>
                      <SelectItem value="bottom-right" className="text-xs">右下角</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </PropertyRow>
              <PropertyRow label="间隔 / 最长字数" disabled={disabled}>
                <div className="grid flex-1 grid-cols-2 gap-1">
                  <Input
                    type="number"
                    min={0}
                    max={48}
                    aria-label="图例间隔"
                    value={legend.itemGap ?? 10}
                    disabled={disabled}
                    className="h-6 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchLegend({ itemGap: Number(e.target.value) || 10 })}
                  />
                  <Input
                    type="number"
                    min={0}
                    max={40}
                    aria-label="图例最长文字数"
                    value={legend.maxTextLength ?? 12}
                    disabled={disabled}
                    className="h-6 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchLegend({ maxTextLength: Number(e.target.value) || 12 })}
                  />
                </div>
              </PropertyRow>
              <PropertyRow label="文字色 / 字号" disabled={disabled}>
                <div className="flex flex-1 items-center gap-1">
                  <Input
                    value={legend.textColor ?? "#e2e8f0"}
                    disabled={disabled}
                    aria-label="图例文字颜色"
                    className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                    onChange={(e) => patchLegend({ textColor: e.target.value })}
                  />
                  <Input
                    type="number"
                    min={8}
                    max={28}
                    aria-label="图例文字字号"
                    value={legend.fontSize ?? 11}
                    disabled={disabled}
                    className="h-6 w-14 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchLegend({ fontSize: Math.max(8, Number(e.target.value) || 11) })}
                  />
                </div>
              </PropertyRow>
              <PropertyRow label="图形 / 大小" disabled={disabled}>
                <div className="flex flex-1 items-center gap-1">
                  <Select
                    value={legend.iconShape ?? "rect"}
                    disabled={disabled}
                    onValueChange={(v) =>
                      patchLegend({
                        iconShape: v as NonNullable<WhaleMap2dOutlineConfig["legend"]>["iconShape"],
                      })
                    }
                  >
                    <SelectTrigger size="sm" aria-label="图例图形" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="default" className="text-xs">默认</SelectItem>
                        <SelectItem value="rect" className="text-xs">矩形</SelectItem>
                        <SelectItem value="circle" className="text-xs">圆形</SelectItem>
                        <SelectItem value="roundRect" className="text-xs">圆角矩形</SelectItem>
                        <SelectItem value="triangle" className="text-xs">三角形</SelectItem>
                        <SelectItem value="diamond" className="text-xs">菱形</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <Input
                    type="number"
                    min={6}
                    max={36}
                    aria-label="图例图形大小"
                    value={legend.iconSize ?? 12}
                    disabled={disabled}
                    className="h-6 w-14 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchLegend({ iconSize: Math.max(6, Number(e.target.value) || 12) })}
                  />
                </div>
              </PropertyRow>
              <PropertyRow label="发光色 / 模糊" disabled={disabled}>
                <div className="flex flex-1 items-center gap-1">
                  <Input
                    value={legend.glowColor ?? ""}
                    placeholder="无发光"
                    disabled={disabled}
                    aria-label="图例发光颜色"
                    className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                    onChange={(e) => patchLegend({ glowColor: e.target.value })}
                  />
                  <Input
                    type="number"
                    min={0}
                    max={24}
                    aria-label="图例发光模糊"
                    value={legend.glowBlur ?? 0}
                    disabled={disabled}
                    className="h-6 w-14 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchLegend({ glowBlur: Math.max(0, Number(e.target.value) || 0) })}
                  />
                </div>
              </PropertyRow>
            </FieldGroup>
          </InspectorSection>
        )
      })()}

      {/* 10. 提示信息 (山海鲸 1:1 完整 Tooltip 样式配置) */}
      {(() => {
        const tip = outline.tooltip ?? {}
        const tipEnabled = tip.enabled ?? outline.showTooltip !== false
        const patchTip = (p: Partial<NonNullable<WhaleMap2dOutlineConfig["tooltip"]>>) =>
          patchOutline({
            ...(p.enabled !== undefined ? { showTooltip: p.enabled } : {}),
            tooltip: { ...tip, ...p },
          })
        return (
          <InspectorSection
            title="提示信息"
            open={tooltipOpen}
            onOpenChange={setTooltipOpen}
            dimmed={!tipEnabled}
            switchControl={{
              checked: tipEnabled,
              disabled,
              ariaLabel: "提示信息开关",
              onCheckedChange: (checked) => patchTip({ enabled: checked }),
            }}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <PropertyRow label="背景颜色" disabled={disabled}>
                <Input
                  value={tip.bgColor ?? "#0f172ae6"}
                  disabled={disabled}
                  aria-label="提示信息背景颜色"
                  className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                  onChange={(e) => patchTip({ bgColor: e.target.value })}
                />
              </PropertyRow>
              <PropertyRow label="内边距 X / Y" disabled={disabled}>
                <div className="grid flex-1 grid-cols-2 gap-1">
                  <Input
                    type="number"
                    min={0}
                    max={32}
                    aria-label="提示信息横向内边距"
                    value={tip.paddingX ?? 10}
                    disabled={disabled}
                    className="h-6 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchTip({ paddingX: Math.max(0, Number(e.target.value) || 0) })}
                  />
                  <Input
                    type="number"
                    min={0}
                    max={32}
                    aria-label="提示信息纵向内边距"
                    value={tip.paddingY ?? 6}
                    disabled={disabled}
                    className="h-6 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchTip({ paddingY: Math.max(0, Number(e.target.value) || 0) })}
                  />
                </div>
              </PropertyRow>
              <PropertyRow label="圆角 / 行高" disabled={disabled}>
                <div className="grid flex-1 grid-cols-2 gap-1">
                  <Input
                    type="number"
                    min={0}
                    max={24}
                    aria-label="提示信息圆角"
                    value={tip.borderRadius ?? 4}
                    disabled={disabled}
                    className="h-6 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchTip({ borderRadius: Math.max(0, Number(e.target.value) || 0) })}
                  />
                  <Input
                    type="number"
                    min={14}
                    max={48}
                    aria-label="提示信息行高"
                    value={tip.rowHeight ?? 20}
                    disabled={disabled}
                    className="h-6 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchTip({ rowHeight: Math.max(14, Number(e.target.value) || 20) })}
                  />
                </div>
              </PropertyRow>
              <PropertyRow label="数据格式" disabled={disabled}>
                <div className="flex flex-1 items-center gap-1">
                  <Select
                    value={tip.dataFormat ?? "number"}
                    disabled={disabled}
                    onValueChange={(v) => patchTip({ dataFormat: v as "number" | "percent" })}
                  >
                    <SelectTrigger size="sm" aria-label="提示信息数据格式" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        <SelectItem value="number" className="text-xs">数值</SelectItem>
                        <SelectItem value="percent" className="text-xs">百分比</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  <Input
                    type="number"
                    min={0}
                    max={4}
                    aria-label="提示信息小数位数"
                    value={tip.decimalPlaces ?? 1}
                    disabled={disabled}
                    className="h-6 w-14 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) =>
                      patchTip({ decimalPlaces: Math.max(0, Math.min(4, Number(e.target.value) || 0)) })
                    }
                  />
                </div>
              </PropertyRow>
              <PropertyRow label="千位分隔符" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={Boolean(tip.thousandSeparator)}
                  disabled={disabled}
                  onCheckedChange={(checked) => patchTip({ thousandSeparator: checked })}
                />
              </PropertyRow>
              <PropertyRow label="显示标题" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={Boolean(tip.showTitle)}
                  disabled={disabled}
                  onCheckedChange={(checked) => patchTip({ showTitle: checked })}
                />
              </PropertyRow>
              {tip.showTitle && (
                <PropertyRow label="标题内容" disabled={disabled}>
                  <Input
                    value={tip.titleText ?? ""}
                    placeholder="区域数据详情"
                    disabled={disabled}
                    className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchTip({ titleText: e.target.value })}
                  />
                </PropertyRow>
              )}
              <PropertyRow label="名称色 / 字号" disabled={disabled}>
                <div className="flex flex-1 items-center gap-1">
                  <Input
                    value={tip.nameColor ?? "#f8fafc"}
                    disabled={disabled}
                    className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                    onChange={(e) => patchTip({ nameColor: e.target.value })}
                  />
                  <Input
                    type="number"
                    min={9}
                    max={24}
                    value={tip.nameFontSize ?? 12}
                    disabled={disabled}
                    className="h-6 w-14 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchTip({ nameFontSize: Math.max(9, Number(e.target.value) || 12) })}
                  />
                </div>
              </PropertyRow>
              <PropertyRow label="循环提示" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={Boolean(tip.cycleTooltip)}
                  disabled={disabled}
                  onCheckedChange={(checked) => patchTip({ cycleTooltip: checked })}
                />
              </PropertyRow>
            </FieldGroup>
          </InspectorSection>
        )
      })()}

      {/* 11. 展示设置 (山海鲸 1:1 动画设置 + 区域数据) */}
      <InspectorSection
        title={outerMode ? "展示设置" : `区域数据 (${outline.data.length})`}
        open={outerMode ? displayOpen : dataOpen}
        onOpenChange={outerMode ? setDisplayOpen : setDataOpen}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          {(() => {
            const anim = outline.displayAnim ?? {}
            const patchAnim = (p: Partial<NonNullable<WhaleMap2dOutlineConfig["displayAnim"]>>) =>
              patchOutline({ displayAnim: { ...anim, ...p } })
            return (
              <>
                <PropertyRow label="播放动画" disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={Boolean(anim.enabled)}
                    disabled={disabled}
                    aria-label="地图展示播放动画"
                    onCheckedChange={(checked) => patchAnim({ enabled: checked })}
                  />
                </PropertyRow>
                {anim.enabled && (
                  <>
                    <PropertyRow label="触发数据联动" disabled={disabled}>
                      <Switch
                        size="sm"
                        checked={Boolean(anim.triggerLinkage)}
                        disabled={disabled}
                        onCheckedChange={(checked) => patchAnim({ triggerLinkage: checked })}
                      />
                    </PropertyRow>
                    <PropertyRow label="延迟 / 持续 (s)" disabled={disabled}>
                      <div className="grid flex-1 grid-cols-2 gap-1">
                        <Input
                          type="number"
                          min={0}
                          max={30}
                          step={0.5}
                          aria-label="动画延迟时长"
                          value={anim.delaySec ?? 0}
                          disabled={disabled}
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onChange={(e) => patchAnim({ delaySec: Math.max(0, Number(e.target.value) || 0) })}
                        />
                        <Input
                          type="number"
                          min={0.5}
                          max={30}
                          step={0.5}
                          aria-label="单个滚动持续时长"
                          value={anim.durationSec ?? 2}
                          disabled={disabled}
                          className="h-6 rounded-[2px] px-1.5 text-xs"
                          onChange={(e) => patchAnim({ durationSec: Math.max(0.5, Number(e.target.value) || 2) })}
                        />
                      </div>
                    </PropertyRow>
                    <PropertyRow label="循环播放" disabled={disabled}>
                      <div className="flex flex-1 items-center gap-1.5">
                        <Switch
                          size="sm"
                          checked={anim.loop !== false}
                          disabled={disabled}
                          onCheckedChange={(checked) => patchAnim({ loop: checked })}
                        />
                        <Input
                          type="number"
                          min={0}
                          max={60}
                          step={0.5}
                          aria-label="循环间隔时长"
                          value={anim.loopIntervalSec ?? 3}
                          disabled={disabled}
                          className="h-6 w-16 rounded-[2px] px-1.5 text-xs"
                          onChange={(e) => patchAnim({ loopIntervalSec: Math.max(0, Number(e.target.value) || 0) })}
                        />
                        <span className="text-[10px] text-muted-foreground">秒</span>
                      </div>
                    </PropertyRow>
                  </>
                )}
              </>
            )
          })()}
          {outerMode && (
            <>
              <PropertyRow label="南海小地图" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={outline.showMinimap !== false}
                  disabled={disabled}
                  onCheckedChange={(checked) => patchOutline({ showMinimap: checked })}
                />
              </PropertyRow>
              <PropertyRow label="提示信息" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={outline.showTooltip !== false}
                  disabled={disabled}
                  onCheckedChange={(checked) => patchOutline({ showTooltip: checked })}
                />
              </PropertyRow>
              <PropertyRow label="透明背景" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={outline.transparentBg}
                  disabled={disabled}
                  onCheckedChange={(checked) => patchOutline({ transparentBg: checked })}
                />
              </PropertyRow>
              <PropertyRow label="行政编码" disabled={disabled}>
                <Input
                  value={cfg.activeAdcode ?? "100000"}
                  disabled={disabled}
                  aria-label="轮廓地图行政编码"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      activeAdcode: e.target.value.trim(),
                      activeAdcodeName: undefined,
                    }))
                  }
                />
              </PropertyRow>
              {popupCandidates && (
                <PropertyRow label="点击弹窗面板" disabled={disabled}>
                  <Select
                    value={cfg.adminPopupLayerId || "__none__"}
                    disabled={disabled}
                    onValueChange={(val) =>
                      onCommit((prev) => ({
                        ...prev,
                        adminPopupLayerId: val === "__none__" ? undefined : val,
                      }))
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="轮廓地图弹窗面板"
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
              )}
            </>
          )}
          <div className="flex items-center justify-between">
            <span className="text-[11px] text-muted-foreground">
              区域数据 ({outline.data.length})
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() =>
                patchOutline({
                  data: [...outline.data, { name: "浙江省", adcode: "330000", value: 100 }],
                })
              }
            >
              <Plus data-icon="inline-start" />
              新增行
            </Button>
          </div>
          {outline.data.map((row, idx) => (
            <div key={idx} className="flex items-center gap-1">
              <Input
                value={row.name}
                disabled={disabled}
                placeholder="地区"
                className="h-5 flex-1 rounded-[2px] px-1 text-[10px]"
                onChange={(e) =>
                  patchOutline({
                    data: outline.data.map((x, i) => (i === idx ? { ...x, name: e.target.value } : x)),
                  })
                }
              />
              <Input
                value={row.adcode ?? ""}
                disabled={disabled}
                placeholder="编码"
                className="h-5 w-16 rounded-[2px] px-1 font-mono text-[10px]"
                onChange={(e) =>
                  patchOutline({
                    data: outline.data.map((x, i) => (i === idx ? { ...x, adcode: e.target.value } : x)),
                  })
                }
              />
              <Input
                type="number"
                value={row.value}
                disabled={disabled}
                className="h-5 w-14 rounded-[2px] px-1 text-[10px]"
                onChange={(e) =>
                  patchOutline({
                    data: outline.data.map((x, i) =>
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
                aria-label={`删除数据行 ${idx + 1}`}
                onClick={() => patchOutline({ data: outline.data.filter((_, i) => i !== idx) })}
              >
                <Trash2 />
              </Button>
            </div>
          ))}
          <textarea
            value={dataJsonDraft}
            onChange={(e) => {
              setDataJsonDraft(e.target.value)
              setDataJsonError(null)
            }}
            placeholder='[{"name":"浙江省","adcode":"330000","value":96}]'
            disabled={disabled}
            rows={3}
            className="w-full rounded-[2px] border border-border bg-background p-1.5 font-mono text-[10px] outline-none"
          />
          {dataJsonError && <span className="text-[10px] text-destructive">{dataJsonError}</span>}
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={disabled || !dataJsonDraft.trim()}
            onClick={() => {
              try {
                const parsed = JSON.parse(dataJsonDraft) as unknown
                if (!Array.isArray(parsed)) {
                  setDataJsonError("请输入 JSON 数组")
                  return
                }
                patchOutline({
                  data: parsed
                    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
                    .map((item) => ({
                      name: String(item.name ?? ""),
                      ...(typeof item.adcode === "string" ? { adcode: item.adcode } : {}),
                      value: Number(item.value) || 0,
                    })),
                })
                setDataJsonDraft("")
                setDataJsonError(null)
              } catch {
                setDataJsonError("JSON 解析失败")
              }
            }}
          >
            应用 JSON 数据
          </Button>
        </FieldGroup>
      </InspectorSection>

      {/* 12. 内边距 (山海鲸 1:1 上/右/下/左 自动或自定义 px) */}
      {(() => {
        const pad = outline.padding ?? {}
        const patchPad = (p: Partial<NonNullable<WhaleMap2dOutlineConfig["padding"]>>) =>
          patchOutline({ padding: { ...pad, ...p } })
        const sides = [
          { label: "上边距", modeKey: "topMode" as const, pxKey: "topPx" as const },
          { label: "右边距", modeKey: "rightMode" as const, pxKey: "rightPx" as const },
          { label: "下边距", modeKey: "bottomMode" as const, pxKey: "bottomPx" as const },
          { label: "左边距", modeKey: "leftMode" as const, pxKey: "leftPx" as const },
        ]
        return (
          <InspectorSection
            title="内边距"
            open={paddingOpen}
            onOpenChange={setPaddingOpen}
            onReset={() =>
              patchOutline({
                padding: {
                  topMode: "auto",
                  topPx: 0,
                  rightMode: "auto",
                  rightPx: 0,
                  bottomMode: "auto",
                  bottomPx: 0,
                  leftMode: "auto",
                  leftPx: 0,
                },
              })
            }
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              {sides.map(({ label, modeKey, pxKey }) => {
                const mode = pad[modeKey] ?? "auto"
                return (
                  <PropertyRow key={modeKey} label={label} disabled={disabled}>
                    <div className="flex min-w-0 flex-1 items-center gap-1">
                      <div className="grid w-24 shrink-0 grid-cols-2 overflow-hidden rounded-[2px] border border-border">
                        {(
                          [
                            ["auto", "自动"],
                            ["custom", "自定义"],
                          ] as const
                        ).map(([m, lbl]) => (
                          <button
                            key={m}
                            type="button"
                            disabled={disabled}
                            onClick={() => patchPad({ [modeKey]: m })}
                            className={`h-6 text-[10px] transition-colors ${
                              mode === m
                                ? "bg-[#1677ff] font-medium text-white"
                                : "bg-card text-muted-foreground hover:text-foreground"
                            }`}
                          >
                            {lbl}
                          </button>
                        ))}
                      </div>
                      {mode === "custom" && (
                        <div className="flex min-w-0 flex-1 items-center rounded-[2px] border border-border bg-background px-1">
                          <input
                            type="number"
                            min={0}
                            max={400}
                            aria-label={`内边距${label}`}
                            disabled={disabled}
                            value={pad[pxKey] ?? 0}
                            onChange={(e) =>
                              patchPad({ [pxKey]: Math.max(0, Number(e.target.value) || 0) })
                            }
                            className="h-5 w-full min-w-0 bg-transparent text-right text-xs tabular-nums outline-none"
                          />
                          <span className="pl-0.5 text-[10px] text-muted-foreground">px</span>
                        </div>
                      )}
                    </div>
                  </PropertyRow>
                )
              })}
            </FieldGroup>
          </InspectorSection>
        )
      })()}
    </div>
  )
}
