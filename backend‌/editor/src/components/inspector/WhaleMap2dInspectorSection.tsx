import { useEffect, useRef, useState } from "react"
import { MapPin, Plus, Ruler, Trash2, Wind } from "lucide-react"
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
import { Switch } from "@/components/ui/switch"
import { InspectorSection, PropertyRow } from "@/components/inspector/primitives"
import type { EditableLayer, WidgetConfig } from "@/lib/editorTypes"
import {
  buildWhaleMapImageryServiceUrl,
  computeWhaleMapGeoArea,
  computeWhaleMapGeoDistance,
  createDefaultWhaleMap2dConfig,
  formatWhaleMapLonLat,
  readWhaleMap2dConfig,
  writeWhaleMap2dConfigPatch,
  type WhaleMap2dConfig,
  type WhaleMapImageryProtocol,
  type WhaleMapMeasureMode,
  type WhaleMapRegionScope,
  type WhaleMapTiandituLayer,
} from "@/lib/whaleMap2dRuntime"

export type WhaleMap2dInspectorSectionProps = {
  layer: EditableLayer
  boardLayers: readonly EditableLayer[]
  disabled?: boolean
  onUpdateWidgetConfig: (patch: Partial<WidgetConfig>) => void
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
  onUpdateWidgetConfig,
}: WhaleMap2dInspectorSectionProps) {
  const [serviceOpen, setServiceOpen] = useState(true)
  const [overlayOpen, setOverlayOpen] = useState(true)
  const [measureOpen, setMeasureOpen] = useState(false)

  const cfg = readWhaleMap2dConfig(layer)
  const defaultCfg = createDefaultWhaleMap2dConfig(layer.presetId)
  const popupCandidates = boardLayers.filter(
    (item) =>
      item.id !== layer.id &&
      (item.presetId === "kit-popup" ||
        item.kit?.widgetType === "widget.group.popup" ||
        item.name?.includes("弹窗")),
  )

  const commitConfig = (updater: (prev: WhaleMap2dConfig) => WhaleMap2dConfig) => {
    const next = updater(cfg)
    const patched = writeWhaleMap2dConfigPatch(layer.widgetConfig, next)
    onUpdateWidgetConfig(patched)
  }

  const resolvedUrl = buildWhaleMapImageryServiceUrl(cfg)
  const distStats = computeWhaleMapGeoDistance(cfg.measure.points)
  const areaStats = computeWhaleMapGeoArea(cfg.measure.points)

  return (
    <div data-testid="whalemap-2d-inspector" className="flex flex-col gap-px">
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
              <Input
                value={cfg.customServiceUrl}
                disabled={disabled}
                aria-label="自定义地图服务地址"
                placeholder="https://.../{z}/{x}/{y}.png"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  commitConfig((prev) => ({ ...prev, customServiceUrl: e.target.value }))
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
            <Input
              value={cfg.geoJsonUrl}
              disabled={disabled}
              aria-label="GeoJSON地址"
              placeholder="https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) =>
                commitConfig((prev) => ({ ...prev, geoJsonUrl: e.target.value }))
              }
            />
          </PropertyRow>

          <PropertyRow label="WFS要素服务" disabled={disabled}>
            <Input
              value={cfg.wfsUrl}
              disabled={disabled}
              aria-label="WFS GetFeature地址"
              placeholder="https://.../wfs?service=WFS&request=GetFeature..."
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) =>
                commitConfig((prev) => ({ ...prev, wfsUrl: e.target.value }))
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
                      disabled={disabled || cfg.markers.length <= 1}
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
                  onClick={() =>
                    commitConfig((prev) => ({
                      ...prev,
                      measure: {
                        ...prev.measure,
                        mode: m as WhaleMapMeasureMode,
                        points: m === prev.measure.mode ? prev.measure.points : [],
                      },
                    }))
                  }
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
    </div>
  )
}
