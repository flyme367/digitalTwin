import { useState } from "react"
import { Camera, ChevronDown, ChevronRight, Trash2 } from "lucide-react"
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
import { cn } from "@/lib/utils"
import {
  applyWhaleMapThemeSwitch,
  type WhaleMap2dConfig,
  type WhaleMapMaskMode,
  type WhaleMapProjectionMode,
  type WhaleMapTheme,
} from "@/lib/whaleMap2dRuntime"

export type Map2dSceneSectionProps = {
  cfg: WhaleMap2dConfig
  disabled?: boolean
  /** When true (edit mode `场景` target), renders ShanHaiBi's exact `地图基本设置` + `视角设置` panels. */
  sceneMode?: boolean
  /** Live WASM camera synced from pan/zoom/drill events (overrides persisted cfg for display). */
  liveCamera?: { center: [number, number]; zoom: number } | null
  onCommit: (updater: (prev: WhaleMap2dConfig) => WhaleMap2dConfig) => void
  onCaptureCamera?: () => { center: [number, number]; zoom: number } | null
  onJumpToPreset?: (center: [number, number], zoom: number) => void
}

const THEME_LABELS: ReadonlyArray<{ id: WhaleMapTheme; label: string }> = [
  { id: "satellite", label: "GIS卫星地图（卫星）" },
  { id: "basic", label: "GIS电子地图（基础）" },
  { id: "blackgold", label: "GIS地图（黑金）" },
  { id: "blueblack", label: "GIS地图（蓝黑）" },
  { id: "grassgreen", label: "GIS地图（草绿）" },
  { id: "lightblue", label: "GIS地图（浅蓝）" },
  { id: "darkblue", label: "GIS地图（深蓝）" },
]

export function Map2dSceneSection({
  cfg,
  disabled = false,
  sceneMode = false,
  liveCamera = null,
  onCommit,
  onCaptureCamera,
  onJumpToPreset,
}: Map2dSceneSectionProps) {
  const [open, setOpen] = useState(false)
  const [basicOpen, setBasicOpen] = useState(true)
  const [viewOpen, setViewOpen] = useState(true)
  const [currentViewOpen, setCurrentViewOpen] = useState(true)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const [coverOpen, setCoverOpen] = useState(false)
  const [coverSavedAt, setCoverSavedAt] = useState<string | null>(null)
  const presets = cfg.cameraPresets ?? []
  const defaultPresetId = presets.find((p) => p.isDefault)?.id ?? "__current__"

  if (sceneMode) {
    const isGeographic = (cfg.projection ?? "web-mercator") === "web-mercator"
    const minZ = cfg.minZoom ?? 0
    const maxZ = cfg.maxZoom ?? 19
    const rawZoom =
      liveCamera && Number.isFinite(liveCamera.zoom)
        ? liveCamera.zoom
        : Number.isFinite(cfg.zoom)
          ? cfg.zoom
          : 4.65
    const liveZoom = Number(rawZoom.toFixed(2))
    const rawLon =
      liveCamera && Number.isFinite(liveCamera.center[0])
        ? liveCamera.center[0]
        : (cfg.center?.[0] ?? 105.95)
    const centerLon = Number(rawLon.toFixed(4))
    const rawLat =
      liveCamera && Number.isFinite(liveCamera.center[1])
        ? liveCamera.center[1]
        : (cfg.center?.[1] ?? 36.75)
    const centerLat = Number(rawLat.toFixed(4))

    return (
      <div data-testid="whalemap-2d-scene-inspector" className="flex flex-col gap-px">
        <InspectorSection
          title="地图基本设置"
          open={basicOpen}
          onOpenChange={setBasicOpen}
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            {/* ShanHaiBi `坐标系` segmented toggle (`地理坐标系` | `平面坐标系`) */}
            <PropertyRow label="坐标系" disabled={disabled}>
              <div className="grid flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-border">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    onCommit((prev) => ({ ...prev, projection: "web-mercator" }))
                  }
                  className={cn(
                    "h-6 text-[11px] transition-colors",
                    isGeographic
                      ? "bg-[#1677ff] font-medium text-white"
                      : "bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  地理坐标系
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() =>
                    onCommit((prev) => ({ ...prev, projection: "plate-carree" }))
                  }
                  className={cn(
                    "h-6 text-[11px] transition-colors",
                    !isGeographic
                      ? "bg-[#1677ff] font-medium text-white"
                      : "bg-card text-muted-foreground hover:text-foreground",
                  )}
                >
                  平面坐标系
                </button>
              </div>
            </PropertyRow>

            <PropertyRow label="比例尺" disabled={disabled}>
              <Switch
                size="sm"
                checked={cfg.showScaleBar !== false}
                disabled={disabled}
                aria-label="显示比例尺"
                onCheckedChange={(checked) =>
                  onCommit((prev) => ({ ...prev, showScaleBar: checked }))
                }
              />
            </PropertyRow>

            <PropertyRow label="地图层级区间" disabled={disabled}>
              <div className="grid flex-1 grid-cols-2 gap-1.5">
                <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1.5">
                  <span className="text-[10px] text-muted-foreground">min</span>
                  <Input
                    type="number"
                    min={0}
                    max={18}
                    step="any"
                    value={minZ}
                    disabled={disabled}
                    aria-label="最小地图层级"
                    className="h-6 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                    onChange={(e) => {
                      const v = Math.max(0, Math.min(18, Number(e.target.value) || 0))
                      onCommit((prev) => ({ ...prev, minZoom: v }))
                    }}
                  />
                </div>
                <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1.5">
                  <span className="text-[10px] text-muted-foreground">max</span>
                  <Input
                    type="number"
                    min={1}
                    max={19}
                    step="any"
                    value={maxZ}
                    disabled={disabled}
                    aria-label="最大地图层级"
                    className="h-6 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                    onChange={(e) => {
                      const v = Math.max(1, Math.min(19, Number(e.target.value) || 19))
                      onCommit((prev) => ({ ...prev, maxZoom: v }))
                    }}
                  />
                </div>
              </div>
            </PropertyRow>

            <PropertyRow label="地图投影" disabled={disabled}>
              <Select
                value={cfg.projection ?? "web-mercator"}
                disabled={disabled}
                onValueChange={(v) =>
                  onCommit((prev) => ({ ...prev, projection: v as WhaleMapProjectionMode }))
                }
              >
                <SelectTrigger
                  size="sm"
                  aria-label="鲸地图投影"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value="web-mercator" className="text-xs">
                      Web墨卡托 (3857)
                    </SelectItem>
                    <SelectItem value="plate-carree" className="text-xs">
                      平面投影 (4326)
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>

            <PropertyRow label="启用3D外轮廓" disabled={disabled}>
              <Switch
                size="sm"
                checked={Boolean(cfg.enable3dContour)}
                disabled={disabled}
                aria-label="启用3D外轮廓"
                onCheckedChange={(checked) =>
                  onCommit((prev) => ({ ...prev, enable3dContour: checked }))
                }
              />
            </PropertyRow>

            {cfg.enable3dContour && (
              <PropertyRow label="侧壁高度 / 颜色" disabled={disabled}>
                <div className="flex flex-1 items-center gap-1">
                  <Input
                    type="number"
                    min={2}
                    max={40}
                    step="any"
                    value={cfg.contourHeightPx ?? 10}
                    disabled={disabled}
                    className="h-6 w-16 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) =>
                      onCommit((prev) => ({
                        ...prev,
                        contourHeightPx: Math.max(2, Math.min(40, Number(e.target.value) || 10)),
                      }))
                    }
                  />
                  <Input
                    value={cfg.contourSideColor ?? "#0b3b66"}
                    disabled={disabled}
                    className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                    onChange={(e) =>
                      onCommit((prev) => ({ ...prev, contourSideColor: e.target.value }))
                    }
                  />
                </div>
              </PropertyRow>
            )}

            <PropertyRow label="主题配色" disabled={disabled}>
              <Select
                value={cfg.theme ?? "darkblue"}
                disabled={disabled}
                onValueChange={(v) =>
                  onCommit((prev) => applyWhaleMapThemeSwitch(prev, v as WhaleMapTheme))
                }
              >
                <SelectTrigger
                  size="sm"
                  aria-label="鲸地图主题配色"
                  className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {THEME_LABELS.map((item) => (
                      <SelectItem key={item.id} value={item.id} className="text-xs">
                        {item.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="视角设置"
          open={viewOpen}
          onOpenChange={setViewOpen}
        >
          <div className="flex flex-col gap-2 px-2.5 py-2">
            {/* ShanHaiBi `当前视角` framed sub-card */}
            <div className="rounded-[2px] border border-border bg-card/40">
              <button
                type="button"
                onClick={() => setCurrentViewOpen((v) => !v)}
                className="flex h-7 w-full items-center gap-1.5 border-b border-border/60 px-2 text-xs text-muted-foreground hover:text-foreground"
              >
                {currentViewOpen ? (
                  <ChevronDown className="size-3" aria-hidden="true" />
                ) : (
                  <ChevronRight className="size-3" aria-hidden="true" />
                )}
                <span>当前视角</span>
              </button>
              {currentViewOpen && (
                <FieldGroup className="gap-2 p-2">
                  <PropertyRow label="锁定视角" disabled={disabled}>
                    <Switch
                      size="sm"
                      checked={Boolean(cfg.lockCamera)}
                      disabled={disabled}
                      aria-label="锁定视角"
                      onCheckedChange={(checked) =>
                        onCommit((prev) => ({ ...prev, lockCamera: checked }))
                      }
                    />
                  </PropertyRow>

                  <PropertyRow label="地图层级" disabled={disabled}>
                    <div className="flex flex-1 items-center gap-2">
                      <Slider
                        min={0}
                        max={19}
                        step={0.1}
                        disabled={disabled}
                        value={[liveZoom]}
                        onValueChange={([val]) => {
                          if (typeof val === "number" && Number.isFinite(val)) {
                            onCommit((prev) => ({
                              ...prev,
                              center: [centerLon, centerLat],
                              zoom: Number(val.toFixed(2)),
                            }))
                          }
                        }}
                        className="flex-1"
                      />
                      <Input
                        type="number"
                        step="any"
                        min={0}
                        max={19}
                        value={Number(liveZoom.toFixed(2))}
                        disabled={disabled}
                        aria-label="当前地图层级"
                        className="h-6 w-16 rounded-[2px] px-1.5 font-mono text-[11px]"
                        onChange={(e) => {
                          const v = Number(e.target.value)
                          if (Number.isFinite(v)) {
                            onCommit((prev) => ({
                              ...prev,
                              center: [centerLon, centerLat],
                              zoom: Math.max(0, Math.min(19, v)),
                            }))
                          }
                        }}
                      />
                    </div>
                  </PropertyRow>

                  <PropertyRow label="地图中心点" disabled={disabled}>
                    <div className="grid flex-1 grid-cols-2 gap-1">
                      <Input
                        type="number"
                        min={-180}
                        max={180}
                        step="any"
                        value={Number(centerLon.toFixed(2))}
                        disabled={disabled}
                        aria-label="地图中心经度"
                        className="h-6 rounded-[2px] px-1 font-mono text-[10px]"
                        onChange={(e) => {
                          const lon = Number(e.target.value)
                          if (Number.isFinite(lon)) {
                            onCommit((prev) => ({
                              ...prev,
                              center: [Math.max(-180, Math.min(180, lon)), centerLat],
                              zoom: liveZoom,
                            }))
                          }
                        }}
                      />
                      <Input
                        type="number"
                        min={-85}
                        max={85}
                        step="any"
                        value={Number(centerLat.toFixed(2))}
                        disabled={disabled}
                        aria-label="地图中心纬度"
                        className="h-6 rounded-[2px] px-1 font-mono text-[10px]"
                        onChange={(e) => {
                          const lat = Number(e.target.value)
                          if (Number.isFinite(lat)) {
                            onCommit((prev) => ({
                              ...prev,
                              center: [centerLon, Math.max(-85, Math.min(85, lat))],
                              zoom: liveZoom,
                            }))
                          }
                        }}
                      />
                    </div>
                  </PropertyRow>
                </FieldGroup>
              )}
            </div>

            {/* ShanHaiBi `预设视角` sub-card */}
            <div className="rounded-[2px] border border-border bg-card/40">
              <div className="flex h-7 items-center justify-between px-2">
                <button
                  type="button"
                  onClick={() => setPresetsOpen((v) => !v)}
                  className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
                >
                  {presetsOpen ? (
                    <ChevronDown className="size-3" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="size-3" aria-hidden="true" />
                  )}
                  <span>预设视角</span>
                  {presets.length > 0 && (
                    <span className="font-mono text-[10px]">({presets.length})</span>
                  )}
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  disabled={disabled}
                  className="h-5 px-1.5 text-[10px]"
                  onClick={() => {
                    const live = onCaptureCamera?.() ?? {
                      center: [centerLon, centerLat] as [number, number],
                      zoom: liveZoom,
                    }
                    setPresetsOpen(true)
                    onCommit((prev) => ({
                      ...prev,
                      cameraPresets: [
                        ...(prev.cameraPresets ?? []),
                        {
                          id: `vp-${Date.now()}`,
                          name: `视角 ${(prev.cameraPresets?.length ?? 0) + 1}`,
                          center: live.center,
                          zoom: Number(live.zoom.toFixed(2)),
                        },
                      ],
                    }))
                  }}
                >
                  <Camera data-icon="inline-start" />
                  获取当前视角
                </Button>
              </div>
              {presetsOpen && (
                <div className="flex flex-col gap-1.5 border-t border-border/60 p-2">
                  <PropertyRow label="初始视角" disabled={disabled}>
                    <Select
                      value={defaultPresetId}
                      disabled={disabled}
                      onValueChange={(val) =>
                        onCommit((prev) => ({
                          ...prev,
                          cameraPresets: (prev.cameraPresets ?? []).map((p) => ({
                            ...p,
                            isDefault: val !== "__current__" && p.id === val,
                          })),
                        }))
                      }
                    >
                      <SelectTrigger
                        size="sm"
                        aria-label="初始视角"
                        className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectGroup>
                          <SelectItem value="__current__" className="text-xs">当前视角</SelectItem>
                          {presets.map((vp) => (
                            <SelectItem key={vp.id} value={vp.id} className="text-xs">
                              {vp.name}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                  </PropertyRow>
                  {presets.length === 0 && (
                    <span className="text-[11px] text-muted-foreground">
                      暂无预设视角，点击右上角保存当前视角
                    </span>
                  )}
                  {presets.map((vp) => (
                    <div
                      key={vp.id}
                      className="flex items-center justify-between gap-1 rounded-[2px] border border-border px-1.5 py-1 text-[11px]"
                    >
                      <button
                        type="button"
                        className="min-w-0 flex-1 truncate text-left hover:underline"
                        onClick={() => onJumpToPreset?.(vp.center, vp.zoom)}
                      >
                        {vp.name} · Z{vp.zoom}
                        {vp.isDefault ? " (初始)" : ""}
                      </button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        disabled={disabled}
                        aria-label={`删除视角 ${vp.name}`}
                        onClick={() =>
                          onCommit((prev) => ({
                            ...prev,
                            cameraPresets: (prev.cameraPresets ?? []).filter((p) => p.id !== vp.id),
                          }))
                        }
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </InspectorSection>

        <InspectorSection
          title="封面设置"
          open={coverOpen}
          onOpenChange={setCoverOpen}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="封面截屏" disabled={disabled}>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                aria-label="截取地图封面"
                className="h-6 flex-1 text-[11px]"
                onClick={() => {
                  const live = onCaptureCamera?.()
                  if (live) {
                    onCommit((prev) => ({ ...prev, center: live.center, zoom: live.zoom }))
                  }
                  setCoverSavedAt(new Date().toLocaleTimeString())
                }}
              >
                <Camera data-icon="inline-start" />
                {coverSavedAt ? `已更新封面 (${coverSavedAt})` : "截取当前画布封面"}
              </Button>
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  return (
    <InspectorSection
      title="鲸地图 · 场景与下钻设置"
      open={open}
      onOpenChange={setOpen}
    >
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        <PropertyRow label="主题配色" disabled={disabled}>
          <Select
            value={cfg.theme ?? "darkblue"}
            disabled={disabled}
            onValueChange={(v) =>
              onCommit((prev) => applyWhaleMapThemeSwitch(prev, v as WhaleMapTheme))
            }
          >
            <SelectTrigger
              size="sm"
              aria-label="鲸地图主题配色"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {THEME_LABELS.map((item) => (
                  <SelectItem key={item.id} value={item.id} className="text-xs">
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </PropertyRow>

        <PropertyRow label="投影方式" disabled={disabled}>
          <Select
            value={cfg.projection ?? "web-mercator"}
            disabled={disabled}
            onValueChange={(v) =>
              onCommit((prev) => ({ ...prev, projection: v as WhaleMapProjectionMode }))
            }
          >
            <SelectTrigger
              size="sm"
              aria-label="鲸地图投影"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="web-mercator" className="text-xs">
                  Web 墨卡托 (EPSG:3857)
                </SelectItem>
                <SelectItem value="plate-carree" className="text-xs">
                  平面 Carree (EPSG:4326)
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </PropertyRow>

        <PropertyRow label="瓦片裁剪模式" disabled={disabled}>
          <Select
            value={cfg.maskMode ?? "full"}
            disabled={disabled}
            onValueChange={(v) =>
              onCommit((prev) => ({ ...prev, maskMode: v as WhaleMapMaskMode }))
            }
          >
            <SelectTrigger
              size="sm"
              aria-label="瓦片裁剪模式"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="full" className="text-xs">
                  全图瓦片
                </SelectItem>
                <SelectItem value="dim-outside" className="text-xs">
                  区域外暗化遮罩
                </SelectItem>
                <SelectItem value="clip-inside" className="text-xs">
                  仅显示下钻省市轮廓内瓦片
                </SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
        </PropertyRow>

        <PropertyRow label="显示底图影像" disabled={disabled}>
          <Switch
            checked={cfg.showImagery !== false}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onCommit((prev) => ({ ...prev, showImagery: checked }))
            }
          />
        </PropertyRow>

        <PropertyRow label="开启下钻" disabled={disabled}>
          <Switch
            checked={cfg.drillEnabled !== false}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onCommit((prev) => ({ ...prev, drillEnabled: checked }))
            }
          />
        </PropertyRow>

        <PropertyRow label="返回按钮文本" disabled={disabled}>
          <Input
            value={cfg.backButtonText ?? "返回上一级"}
            disabled={disabled}
            className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
            onChange={(e) =>
              onCommit((prev) => ({ ...prev, backButtonText: e.target.value }))
            }
          />
        </PropertyRow>

        <PropertyRow label="南海诸岛附图" disabled={disabled}>
          <Switch
            checked={cfg.showSouthChinaSea !== false}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onCommit((prev) => ({ ...prev, showSouthChinaSea: checked }))
            }
          />
        </PropertyRow>

        <PropertyRow label="比例尺" disabled={disabled}>
          <Switch
            checked={cfg.showScaleBar !== false}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onCommit((prev) => ({ ...prev, showScaleBar: checked }))
            }
          />
        </PropertyRow>

        <PropertyRow label="启用3D外轮廓" disabled={disabled}>
          <Switch
            checked={Boolean(cfg.enable3dContour)}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onCommit((prev) => ({ ...prev, enable3dContour: checked }))
            }
          />
        </PropertyRow>

        {cfg.enable3dContour && (
          <PropertyRow label="侧壁高度 / 颜色" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <Input
                type="number"
                min={2}
                max={40}
                step="any"
                value={cfg.contourHeightPx ?? 10}
                disabled={disabled}
                className="h-6 w-16 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  onCommit((prev) => ({
                    ...prev,
                    contourHeightPx: Math.max(2, Math.min(40, Number(e.target.value) || 10)),
                  }))
                }
              />
              <Input
                value={cfg.contourSideColor ?? "#0b3b66"}
                disabled={disabled}
                className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) =>
                  onCommit((prev) => ({ ...prev, contourSideColor: e.target.value }))
                }
              />
            </div>
          </PropertyRow>
        )}

        <div className="flex items-center justify-between pt-1">
          <span className="text-[11px] font-medium text-muted-foreground">预设视角</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={disabled}
            onClick={() => {
              const live = onCaptureCamera?.() ?? {
                center: cfg.center ?? [105.95, 36.75],
                zoom: cfg.zoom,
              }
              onCommit((prev) => ({
                ...prev,
                cameraPresets: [
                  ...(prev.cameraPresets ?? []),
                  {
                    id: `vp-${Date.now()}`,
                    name: `视角 ${(prev.cameraPresets?.length ?? 0) + 1}`,
                    center: live.center,
                    zoom: Number(live.zoom.toFixed(2)),
                  },
                ],
              }))
            }}
          >
            <Camera data-icon="inline-start" />
            获取当前视角
          </Button>
        </div>

        {presets.map((vp) => (
          <div
            key={vp.id}
            className="flex items-center justify-between gap-1 rounded-[2px] border border-border px-1.5 py-1 text-[11px]"
          >
            <button
              type="button"
              className="min-w-0 flex-1 truncate text-left hover:underline"
              onClick={() => onJumpToPreset?.(vp.center, vp.zoom)}
            >
              {vp.name} · Z{vp.zoom}
            </button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label={`删除视角 ${vp.name}`}
              onClick={() =>
                onCommit((prev) => ({
                  ...prev,
                  cameraPresets: (prev.cameraPresets ?? []).filter((p) => p.id !== vp.id),
                }))
              }
            >
              <Trash2 />
            </Button>
          </div>
        ))}
      </FieldGroup>
    </InspectorSection>
  )
}
