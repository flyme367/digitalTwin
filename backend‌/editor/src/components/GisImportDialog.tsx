import { useRef, useState, type ChangeEvent, type FormEvent } from "react"
import { Compass, Globe2, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"

export type GisImportKind = "imagery" | "terrain" | "tiles3d" | "vector"

export type GisImageryImportProvider =
  | "urlTemplate"
  | "arcgis"
  | "wmts"
  | "supermap"
  | "cesiumIon"

export type GisTerrainImportProvider = "cesiumTerrain" | "arcgis" | "urlTemplate"

export interface GisImportSubmitPayload {
  kind: GisImportKind
  presetId: string
  name: string
  nodeProps: Record<string, unknown>
  alignWorldOrigin: boolean
  originLon: number
  originLat: number
  originAlt: number
}

interface RegionQuickPreset {
  id: string
  label: string
  lon: number
  lat: number
}

const REGION_QUICK_PRESETS: readonly RegionQuickPreset[] = [
  { id: "hangzhou", label: "杭州 (120.16°E, 30.27°N)", lon: 120.1551, lat: 30.2741 },
  { id: "xian", label: "西安 (108.94°E, 34.34°N)", lon: 108.9398, lat: 34.3416 },
  { id: "ninghai", label: "宁海 (121.43°E, 29.29°N)", lon: 121.4307, lat: 29.2884 },
  { id: "beijing", label: "北京 (116.41°E, 39.90°N)", lon: 116.4074, lat: 39.9042 },
  { id: "urumqi", label: "乌鲁木齐 (87.62°E, 43.83°N)", lon: 87.6168, lat: 43.8256 },
]

interface TiandituQuickLayer {
  id: string
  label: string
  layer: string
  matrixSet: "w" | "c"
  projection: "webMercator" | "plateCarree"
}

const TIANDITU_QUICK_LAYERS: readonly TiandituQuickLayer[] = [
  { id: "img_w", label: "天地图卫星影像", layer: "img", matrixSet: "w", projection: "webMercator" },
  { id: "vec_w", label: "天地图矢量底图", layer: "vec", matrixSet: "w", projection: "webMercator" },
  { id: "ter_w", label: "天地图地形晕渲", layer: "ter", matrixSet: "w", projection: "webMercator" },
  { id: "cia_w", label: "天地图影像注记", layer: "cia", matrixSet: "w", projection: "webMercator" },
]

export function buildTiandituWmtsUrl(
  layer: string,
  style: string,
  matrixSet: string,
  tk: string,
): string {
  const safeLayer = layer.trim() || "img"
  const safeStyle = style.trim() || "default"
  const safeMatrix = matrixSet.trim() || "w"
  const tokenParam = tk.trim() ? `&tk=${encodeURIComponent(tk.trim())}` : ""
  return `https://t0.tianditu.gov.cn/${safeLayer}_${safeMatrix}/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${safeLayer}&STYLE=${safeStyle}&TILEMATRIXSET=${safeMatrix}&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}${tokenParam}`
}

const KIND_META: Record<
  GisImportKind,
  {
    title: string
    defaultName: string
    presetId: string
    urlPlaceholder: string
    accept: string
  }
> = {
  imagery: {
    title: "导入 GIS 影像服务",
    defaultName: "自定义影像图层",
    presetId: "3d-gis-url-template",
    urlPlaceholder:
      "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    accept: ".png,.jpg,.jpeg,.webp",
  },
  terrain: {
    title: "导入 GIS 地形高程",
    defaultName: "自定义 DEM 地形",
    presetId: "3d-gis-terrain-cesium",
    urlPlaceholder: "/kits/assets/dem-heightmap.png 或 https://terrain.example.com/{z}/{x}/{y}.png",
    accept: ".png,.jpg,.jpeg,.webp",
  },
  tiles3d: {
    title: "导入倾斜摄影 3D Tiles",
    defaultName: "倾斜摄影 3D Tiles",
    presetId: "3d-gis-tiles3d",
    urlPlaceholder: "/kits/assets/tileset.json",
    accept: ".json,.b3dm,.pnts,.i3dm,.cmpt,.glb",
  },
  vector: {
    title: "导入 GIS 矢量数据",
    defaultName: "GIS 矢量要素层",
    presetId: "3d-gis-vector",
    urlPlaceholder: "/kits/assets/vector.geojson",
    accept: ".geojson,.json,.shp,.mvt,.pbf,.gml,.xml",
  },
}

function parseFloatDraft(
  raw: string,
  fallback: number,
  min?: number,
  max?: number,
): number {
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return fallback
  let next = parsed
  if (min !== undefined) next = Math.max(min, next)
  if (max !== undefined) next = Math.min(max, next)
  return next === 0 ? 0 : next
}

function parseIntDraft(
  raw: string,
  fallback: number,
  min?: number,
  max?: number,
): number {
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return fallback
  let next = Math.trunc(parsed)
  if (min !== undefined) next = Math.max(min, next)
  if (max !== undefined) next = Math.min(max, next)
  return next === 0 ? 0 : next
}

export interface GisImportDialogProps {
  open: boolean
  initialKind: GisImportKind
  currentOrigin?: { lon?: number; lat?: number; alt?: number } | null
  onOpenChange: (open: boolean) => void
  onSubmit: (payload: GisImportSubmitPayload) => void
}

export function GisImportDialog({
  open,
  initialKind,
  currentOrigin,
  onOpenChange,
  onSubmit,
}: GisImportDialogProps) {
  const [kind, setKind] = useState<GisImportKind>(initialKind)
  const [name, setName] = useState(KIND_META[initialKind].defaultName)
  const [url, setUrl] = useState(initialKind === "tiles3d" ? "/kits/assets/tileset.json" : "")

  // Imagery state
  const [imageryProvider, setImageryProvider] = useState<GisImageryImportProvider>("urlTemplate")
  const [projection, setProjection] = useState<"webMercator" | "plateCarree">("webMercator")
  const [maxLodDraft, setMaxLodDraft] = useState("18")
  const [wmtsLayer, setWmtsLayer] = useState("img")
  const [wmtsStyle, setWmtsStyle] = useState("default")
  const [wmtsTileMatrixSet, setWmtsTileMatrixSet] = useState("w")
  const [tiandituKey, setTiandituKey] = useState("")
  const [cesiumAssetId, setCesiumAssetId] = useState("2")
  const [cesiumToken, setCesiumToken] = useState("")

  // Terrain state
  const [terrainProvider, setTerrainProvider] = useState<GisTerrainImportProvider>("cesiumTerrain")
  const [terrainAssetId, setTerrainAssetId] = useState("1")
  const [exaggerationDraft, setExaggerationDraft] = useState("1.2")
  const [terrainHeightOffsetDraft, setTerrainHeightOffsetDraft] = useState("0")
  const [enableFlattenPad, setEnableFlattenPad] = useState(false)
  const [flattenHeightDraft, setFlattenHeightDraft] = useState("0")

  // 3D Tiles state
  const [maxSseDraft, setMaxSseDraft] = useState("16")
  const [cacheMbDraft, setCacheMbDraft] = useState("512")
  const [secondaryCacheMbDraft, setSecondaryCacheMbDraft] = useState("1024")
  const [skipLod, setSkipLod] = useState(true)
  const [preferLeafTiles, setPreferLeafTiles] = useState(false)
  const [preloadHidden, setPreloadHidden] = useState(false)

  // Vector state
  const [vectorFormat, setVectorFormat] = useState<"geojson" | "wfs" | "mvt" | "shapefile">(
    "geojson",
  )
  const [vectorColor, setVectorColor] = useState("#38bdf8")
  const [selectedColor, setSelectedColor] = useState("#facc15")
  const [extrudeField, setExtrudeField] = useState("height")
  const [extrudeScaleDraft, setExtrudeScaleDraft] = useState("1")
  const [decimalPrecisionDraft, setDecimalPrecisionDraft] = useState("6")
  const [showLabel, setShowLabel] = useState(true)
  const [disableDepthTest, setDisableDepthTest] = useState(true)

  const safeOriginLon =
    typeof currentOrigin?.lon === "number" && Number.isFinite(currentOrigin.lon)
      ? currentOrigin.lon
      : 120.1551
  const safeOriginLat =
    typeof currentOrigin?.lat === "number" && Number.isFinite(currentOrigin.lat)
      ? currentOrigin.lat
      : 30.2741
  const safeOriginAlt =
    typeof currentOrigin?.alt === "number" && Number.isFinite(currentOrigin.alt)
      ? currentOrigin.alt
      : 0

  // ENU World origin alignment
  const [alignWorldOrigin, setAlignWorldOrigin] = useState(true)
  const [originLonDraft, setOriginLonDraft] = useState(String(safeOriginLon))
  const [originLatDraft, setOriginLatDraft] = useState(String(safeOriginLat))
  const [originAltDraft, setOriginAltDraft] = useState(String(safeOriginAlt))
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  function handleKindSelect(next: GisImportKind) {
    setKind(next)
    setName(KIND_META[next].defaultName)
    if (next === "tiles3d" && !url.trim()) {
      setUrl("/kits/assets/tileset.json")
    }
  }

  function handleApplyTiandituQuick(preset: TiandituQuickLayer) {
    setImageryProvider("wmts")
    setName(preset.label)
    setWmtsLayer(preset.layer)
    setWmtsStyle("default")
    setWmtsTileMatrixSet(preset.matrixSet)
    setProjection(preset.projection)
    setUrl(buildTiandituWmtsUrl(preset.layer, "default", preset.matrixSet, tiandituKey))
  }

  function handleLocalFileChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    const baseName = file.name.replace(/\.[^.]+$/, "")
    if (baseName) setName(baseName)
    const lower = file.name.toLowerCase()
    if (kind === "vector") {
      if (lower.endsWith(".shp")) setVectorFormat("shapefile")
      else if (lower.endsWith(".mvt") || lower.endsWith(".pbf")) setVectorFormat("mvt")
      else if (lower.endsWith(".gml") || lower.endsWith(".xml")) setVectorFormat("wfs")
      else setVectorFormat("geojson")
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setUrl(reader.result)
        if (kind === "vector" && (lower.endsWith(".geojson") || lower.endsWith(".json"))) {
          try {
            const text = file.size <= 2_000_000 ? atob(reader.result.split(",")[1] ?? "") : ""
            const match = text.match(/\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/)
            if (match) {
              const lon = Number(match[1])
              const lat = Number(match[2])
              if (
                Math.abs(lon) <= 180 &&
                Math.abs(lat) <= 85 &&
                (Math.abs(lon) > 1 || Math.abs(lat) > 1)
              ) {
                setOriginLonDraft(String(Number(lon.toFixed(6))))
                setOriginLatDraft(String(Number(lat.toFixed(6))))
              }
            }
          } catch {
            // Keep manual coordinates if GeoJSON coordinate sniff fails
          }
        }
      }
    }
    reader.readAsDataURL(file)
  }

  function handleConfirm(event?: FormEvent) {
    event?.preventDefault()
    const meta = KIND_META[kind]
    const trimmedName = name.trim() || meta.defaultName
    const trimmedUrl = url.trim()
    const originLon = parseFloatDraft(originLonDraft, safeOriginLon, -180, 180)
    const originLat = parseFloatDraft(originLatDraft, safeOriginLat, -90, 90)
    const originAlt = parseFloatDraft(originAltDraft, safeOriginAlt)
    let nodeProps: Record<string, unknown> = {}

    if (kind === "imagery") {
      const resolvedUrl =
        imageryProvider === "wmts" && !trimmedUrl
          ? buildTiandituWmtsUrl(wmtsLayer, wmtsStyle, wmtsTileMatrixSet, tiandituKey)
          : trimmedUrl
      nodeProps = {
        provider: imageryProvider,
        projection,
        ...(resolvedUrl ? { urlTemplate: resolvedUrl, url: resolvedUrl } : {}),
        ...(imageryProvider === "wmts"
          ? {
              wmtsLayer: wmtsLayer.trim() || "img",
              wmtsStyle: wmtsStyle.trim() || "default",
              wmtsTileMatrixSet: wmtsTileMatrixSet.trim() || "w",
              ...(tiandituKey.trim() ? { tiandituKey: tiandituKey.trim() } : {}),
            }
          : {}),
        ...(imageryProvider === "cesiumIon"
          ? {
              assetId: cesiumAssetId.trim() || "2",
              ...(cesiumToken.trim() ? { cesiumToken: cesiumToken.trim() } : {}),
            }
          : {}),
        mapCenter: [originLon, originLat],
        maxLod: parseIntDraft(maxLodDraft, 18, 1, 22),
      }
    } else if (kind === "terrain") {
      const exaggeration = parseFloatDraft(exaggerationDraft, 1.2, 0.1, 20)
      const terrainHeightOffset = parseFloatDraft(terrainHeightOffsetDraft, 0)
      const flattenHeight = parseFloatDraft(flattenHeightDraft, 0)
      nodeProps = {
        provider: terrainProvider,
        exaggeration,
        heightOffset: terrainHeightOffset,
        ...(trimmedUrl ? { url: trimmedUrl, "url-template": trimmedUrl } : {}),
        ...(terrainProvider === "cesiumTerrain"
          ? {
              assetId: terrainAssetId.trim() || "1",
              ...(cesiumToken.trim() ? { cesiumToken: cesiumToken.trim() } : {}),
            }
          : {}),
        ...(enableFlattenPad
          ? {
              flattenPolygons: true,
              flattenHeight,
            }
          : {}),
      }
    } else if (kind === "tiles3d") {
      const maxSse = parseFloatDraft(maxSseDraft, 16, 1, 128)
      const cacheMb = parseIntDraft(cacheMbDraft, 512, 64, 8192)
      const secondaryCacheMb = parseIntDraft(secondaryCacheMbDraft, 1024, 64, 16384)
      nodeProps = {
        tilesetUrl: trimmedUrl || "/kits/assets/tileset.json",
        maximumScreenSpaceError: maxSse,
        cacheMb,
        secondaryCacheMb,
        skipLevelOfDetail: skipLod,
        preferLeafTiles,
        preloadHidden,
        exposure: 1,
        brightness: 1,
      }
    } else {
      const safeExtrude = extrudeField.trim() || "height"
      const extrudeScale = parseFloatDraft(extrudeScaleDraft, 1, 0.01)
      const decimalPrecision = parseIntDraft(decimalPrecisionDraft, 6, 0, 10)
      nodeProps = {
        format: vectorFormat,
        ...(trimmedUrl ? { url: trimmedUrl } : {}),
        color: vectorColor,
        overlayColor: vectorColor,
        selectedColor,
        extrudeField: safeExtrude,
        heightProperty: safeExtrude,
        extrudeScale,
        decimalPrecision,
        showLabel,
        disableDepthTest,
        labelTemplate: "{name}",
      }
    }

    onSubmit({
      kind,
      presetId: meta.presetId,
      name: trimmedName,
      nodeProps,
      alignWorldOrigin,
      originLon,
      originLat,
      originAlt,
    })
    onOpenChange(false)
  }

  const meta = KIND_META[kind]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[86dvh] w-[540px] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[540px]"
        showCloseButton
      >
        <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <Globe2 className="size-4 text-primary" aria-hidden="true" />
            {meta.title}
          </DialogTitle>
          <DialogDescription className="text-xs">
            支持天地图 WMTS、Cesium Ion、ArcGIS、超图 SuperMap、自定义 15 占位符 URL 与本地切片/矢量导入，并一键配准 ENU 地理原点。
          </DialogDescription>
        </DialogHeader>

        <form noValidate onSubmit={handleConfirm} className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto px-5 py-4 text-xs">
          <div className="grid grid-cols-4 gap-1 rounded bg-muted/50 p-1">
            {(
              [
                ["imagery", "影像"],
                ["terrain", "地形"],
                ["tiles3d", "3D Tiles"],
                ["vector", "矢量"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => handleKindSelect(k)}
                className={`h-7 rounded text-xs font-medium transition-colors ${
                  kind === k
                    ? "bg-primary/15 text-primary ring-1 ring-primary/40"
                    : "text-muted-foreground hover:text-foreground"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center justify-between gap-2">
            <label htmlFor="gis-import-name" className="w-20 shrink-0 text-muted-foreground">
              图层名称
            </label>
            <Input
              id="gis-import-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="h-7 flex-1 text-xs"
              placeholder={meta.defaultName}
            />
          </div>

          {kind === "imagery" && (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="w-20 shrink-0 text-muted-foreground">服务协议</span>
                <Select
                  value={imageryProvider}
                  onValueChange={(v) => setImageryProvider(v as GisImageryImportProvider)}
                >
                  <SelectTrigger
                    aria-label="影像服务协议"
                    size="sm"
                    className="h-7 flex-1 text-xs data-[size=sm]:h-7"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="urlTemplate" className="text-xs">
                      XYZ / URL 模板 ({`{z}/{x}/{y}`})
                    </SelectItem>
                    <SelectItem value="wmts" className="text-xs">
                      天地图 / OGC WMTS 服务
                    </SelectItem>
                    <SelectItem value="arcgis" className="text-xs">
                      ArcGIS MapServer
                    </SelectItem>
                    <SelectItem value="supermap" className="text-xs">
                      超图 SuperMap iServer
                    </SelectItem>
                    <SelectItem value="cesiumIon" className="text-xs">
                      Cesium Ion 影像资产
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div className="flex items-center gap-2">
                  <span className="w-14 shrink-0 text-muted-foreground">投影</span>
                  <Select
                    value={projection}
                    onValueChange={(v) => setProjection(v as "webMercator" | "plateCarree")}
                  >
                    <SelectTrigger
                      aria-label="影像投影方式"
                      size="sm"
                      className="h-7 flex-1 text-xs data-[size=sm]:h-7"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="webMercator" className="text-xs">
                        Web 墨卡托 (3857)
                      </SelectItem>
                      <SelectItem value="plateCarree" className="text-xs">
                        经纬度直投 (4326)
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex items-center gap-2">
                  <label htmlFor="gis-import-max-lod" className="w-16 shrink-0 text-muted-foreground">
                    最大层级
                  </label>
                  <Input
                    id="gis-import-max-lod"
                    type="number"
                    step={1}
                    min={1}
                    max={22}
                    value={maxLodDraft}
                    onChange={(e) => setMaxLodDraft(e.target.value)}
                    onBlur={() =>
                      setMaxLodDraft(String(parseIntDraft(maxLodDraft, 18, 1, 22)))
                    }
                    className="h-7 flex-1 font-mono text-xs"
                  />
                </div>
              </div>

              {imageryProvider === "wmts" && (
                <div className="flex flex-col gap-2 rounded border border-border/60 bg-muted/20 p-2">
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="mr-1 text-[11px] text-muted-foreground">天地图快捷底图:</span>
                    {TIANDITU_QUICK_LAYERS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleApplyTiandituQuick(preset)}
                        className="rounded border border-border/60 bg-background/70 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:border-primary/50 hover:text-primary"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <div className="flex flex-col gap-0.5">
                      <label htmlFor="gis-wmts-layer" className="text-[10px] text-muted-foreground">
                        Layer 图层
                      </label>
                      <Input
                        id="gis-wmts-layer"
                        value={wmtsLayer}
                        onChange={(e) => setWmtsLayer(e.target.value)}
                        className="h-6 px-1.5 font-mono text-xs"
                        placeholder="img"
                      />
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <label htmlFor="gis-wmts-style" className="text-[10px] text-muted-foreground">
                        Style 样式
                      </label>
                      <Input
                        id="gis-wmts-style"
                        value={wmtsStyle}
                        onChange={(e) => setWmtsStyle(e.target.value)}
                        className="h-6 px-1.5 font-mono text-xs"
                        placeholder="default"
                      />
                    </div>
                    <div className="flex flex-col gap-0.5">
                      <label htmlFor="gis-wmts-matrix" className="text-[10px] text-muted-foreground">
                        TileMatrixSet
                      </label>
                      <Input
                        id="gis-wmts-matrix"
                        value={wmtsTileMatrixSet}
                        onChange={(e) => setWmtsTileMatrixSet(e.target.value)}
                        className="h-6 px-1.5 font-mono text-xs"
                        placeholder="w"
                      />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <label htmlFor="gis-tianditu-tk" className="w-20 shrink-0 text-[11px] text-muted-foreground">
                      天地图 tk
                    </label>
                    <Input
                      id="gis-tianditu-tk"
                      value={tiandituKey}
                      onChange={(e) => {
                        const nextKey = e.target.value
                        setTiandituKey(nextKey)
                        if (!url.trim() || url.includes("tianditu.gov.cn")) {
                          setUrl(
                            buildTiandituWmtsUrl(
                              wmtsLayer,
                              wmtsStyle,
                              wmtsTileMatrixSet,
                              nextKey,
                            ),
                          )
                        }
                      }}
                      className="h-6 flex-1 font-mono text-xs"
                      placeholder="选填：天地图开发者密钥 tk"
                    />
                  </div>
                </div>
              )}

              {imageryProvider === "cesiumIon" && (
                <div className="flex flex-col gap-1.5 rounded border border-border/60 bg-muted/20 p-2">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="gis-cesium-asset" className="w-20 shrink-0 text-muted-foreground">
                      Asset ID
                    </label>
                    <Input
                      id="gis-cesium-asset"
                      value={cesiumAssetId}
                      onChange={(e) => setCesiumAssetId(e.target.value)}
                      className="h-6 flex-1 font-mono text-xs"
                      placeholder="2 (Bing Maps Aerial)"
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="gis-cesium-token" className="w-20 shrink-0 text-muted-foreground">
                      Ion Token
                    </label>
                    <Input
                      id="gis-cesium-token"
                      value={cesiumToken}
                      onChange={(e) => setCesiumToken(e.target.value)}
                      className="h-6 flex-1 font-mono text-xs"
                      placeholder="Cesium Ion Access Token"
                    />
                  </div>
                </div>
              )}

              {imageryProvider === "urlTemplate" && (
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  支持 15 类标准占位符：<code className="text-primary">{`{x} {y} {z} {reverseX} {reverseY} {reverseZ} {westDegrees}..{northDegrees} {westProjected}..{northProjected} {width} {height}`}</code>
                </p>
              )}
            </>
          )}

          {kind === "terrain" && (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="w-20 shrink-0 text-muted-foreground">地形类型</span>
                <Select
                  value={terrainProvider}
                  onValueChange={(v) => setTerrainProvider(v as GisTerrainImportProvider)}
                >
                  <SelectTrigger
                    aria-label="地形服务类型"
                    size="sm"
                    className="h-7 flex-1 text-xs data-[size=sm]:h-7"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cesiumTerrain" className="text-xs">
                      Cesium Ion / Quantized-Mesh 地形
                    </SelectItem>
                    <SelectItem value="arcgis" className="text-xs">
                      ArcGIS World Elevation
                    </SelectItem>
                    <SelectItem value="urlTemplate" className="text-xs">
                      自定义 DEM / Terrain-RGB URL
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {terrainProvider === "cesiumTerrain" && (
                <div className="flex flex-col gap-1.5 rounded border border-border/60 bg-muted/20 p-2">
                  <div className="flex items-center gap-1">
                    <span className="text-[11px] text-muted-foreground">快捷预设:</span>
                    <button
                      type="button"
                      onClick={() => {
                        setName("Cesium全球地形")
                        setTerrainAssetId("1")
                      }}
                      className="rounded border border-border/60 bg-background/70 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:border-primary/50 hover:text-primary"
                    >
                      全球地形 (Asset 1)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setName("杭州示范区高精地形")
                        setTerrainAssetId("3956")
                        setOriginLonDraft("120.1551")
                        setOriginLatDraft("30.2741")
                      }}
                      className="rounded border border-border/60 bg-background/70 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:border-primary/50 hover:text-primary"
                    >
                      杭州地形
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <div className="flex items-center gap-1.5">
                      <label htmlFor="gis-terrain-asset" className="w-14 shrink-0 text-[11px] text-muted-foreground">
                        Asset ID
                      </label>
                      <Input
                        id="gis-terrain-asset"
                        value={terrainAssetId}
                        onChange={(e) => setTerrainAssetId(e.target.value)}
                        className="h-6 flex-1 font-mono text-xs"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <label htmlFor="gis-terrain-token" className="w-12 shrink-0 text-[11px] text-muted-foreground">
                        Token
                      </label>
                      <Input
                        id="gis-terrain-token"
                        value={cesiumToken}
                        onChange={(e) => setCesiumToken(e.target.value)}
                        className="h-6 flex-1 font-mono text-xs"
                        placeholder="选填 Ion Token"
                      />
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div className="flex items-center gap-2">
                  <label htmlFor="gis-import-exaggeration" className="w-16 shrink-0 text-muted-foreground">
                    高程夸张
                  </label>
                  <Input
                    id="gis-import-exaggeration"
                    type="number"
                    step="any"
                    min={0.1}
                    max={20}
                    value={exaggerationDraft}
                    onChange={(e) => setExaggerationDraft(e.target.value)}
                    onBlur={() =>
                      setExaggerationDraft(String(parseFloatDraft(exaggerationDraft, 1.2, 0.1, 20)))
                    }
                    className="h-7 flex-1 font-mono text-xs"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <label htmlFor="gis-import-terrain-offset" className="w-16 shrink-0 text-muted-foreground">
                    高度偏移
                  </label>
                  <Input
                    id="gis-import-terrain-offset"
                    type="number"
                    step="any"
                    value={terrainHeightOffsetDraft}
                    onChange={(e) => setTerrainHeightOffsetDraft(e.target.value)}
                    onBlur={() =>
                      setTerrainHeightOffsetDraft(
                        String(parseFloatDraft(terrainHeightOffsetDraft, 0)),
                      )
                    }
                    className="h-7 flex-1 font-mono text-xs"
                  />
                </div>
              </div>

              <div className="flex items-center justify-between gap-2 rounded border border-border/50 bg-muted/15 px-2 py-1.5">
                <label htmlFor="gis-terrain-flatten" className="text-muted-foreground">
                  启用场地默认压平区 (120m×120m)
                </label>
                <div className="flex items-center gap-2">
                  {enableFlattenPad && (
                    <Input
                      aria-label="压平基准高度"
                      type="number"
                      step="any"
                      value={flattenHeightDraft}
                      onChange={(e) => setFlattenHeightDraft(e.target.value)}
                      onBlur={() =>
                        setFlattenHeightDraft(String(parseFloatDraft(flattenHeightDraft, 0)))
                      }
                      className="h-6 w-20 font-mono text-xs"
                    />
                  )}
                  <Switch
                    id="gis-terrain-flatten"
                    checked={enableFlattenPad}
                    onCheckedChange={setEnableFlattenPad}
                  />
                </div>
              </div>
            </>
          )}

          {kind === "tiles3d" && (
            <div className="flex flex-col gap-2">
              <div className="grid grid-cols-3 gap-2">
                <div className="flex flex-col gap-0.5">
                  <label htmlFor="gis-import-sse" className="text-[11px] text-muted-foreground">
                    屏幕误差 SSE
                  </label>
                  <Input
                    id="gis-import-sse"
                    type="number"
                    step="any"
                    min={1}
                    max={128}
                    value={maxSseDraft}
                    onChange={(e) => setMaxSseDraft(e.target.value)}
                    onBlur={() => setMaxSseDraft(String(parseFloatDraft(maxSseDraft, 16, 1, 128)))}
                    className="h-7 font-mono text-xs"
                  />
                </div>
                <div className="flex flex-col gap-0.5">
                  <label htmlFor="gis-import-cache-l1" className="text-[11px] text-muted-foreground">
                    一级缓存 (MB)
                  </label>
                  <Input
                    id="gis-import-cache-l1"
                    type="number"
                    min={64}
                    max={8192}
                    step={1}
                    value={cacheMbDraft}
                    onChange={(e) => setCacheMbDraft(e.target.value)}
                    onBlur={() =>
                      setCacheMbDraft(String(parseIntDraft(cacheMbDraft, 512, 64, 8192)))
                    }
                    className="h-7 font-mono text-xs"
                  />
                </div>
                <div className="flex flex-col gap-0.5">
                  <label htmlFor="gis-import-cache-l2" className="text-[11px] text-muted-foreground">
                    二级缓存 (MB)
                  </label>
                  <Input
                    id="gis-import-cache-l2"
                    type="number"
                    min={64}
                    max={16384}
                    step={1}
                    value={secondaryCacheMbDraft}
                    onChange={(e) => setSecondaryCacheMbDraft(e.target.value)}
                    onBlur={() =>
                      setSecondaryCacheMbDraft(
                        String(parseIntDraft(secondaryCacheMbDraft, 1024, 64, 16384)),
                      )
                    }
                    className="h-7 font-mono text-xs"
                  />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 rounded border border-border/50 bg-muted/15 px-2 py-1.5">
                <div className="flex items-center justify-between gap-1">
                  <label htmlFor="gis-tiles-skip-lod" className="text-[11px] text-muted-foreground">
                    跳级加载
                  </label>
                  <Switch
                    id="gis-tiles-skip-lod"
                    checked={skipLod}
                    onCheckedChange={setSkipLod}
                  />
                </div>
                <div className="flex items-center justify-between gap-1">
                  <label htmlFor="gis-tiles-leaf" className="text-[11px] text-muted-foreground">
                    优先叶子瓦片
                  </label>
                  <Switch
                    id="gis-tiles-leaf"
                    checked={preferLeafTiles}
                    onCheckedChange={setPreferLeafTiles}
                  />
                </div>
                <div className="flex items-center justify-between gap-1">
                  <label htmlFor="gis-tiles-preload" className="text-[11px] text-muted-foreground">
                    隐藏预加载
                  </label>
                  <Switch
                    id="gis-tiles-preload"
                    checked={preloadHidden}
                    onCheckedChange={setPreloadHidden}
                  />
                </div>
              </div>
            </div>
          )}

          {kind === "vector" && (
            <div className="grid grid-cols-2 gap-2">
              <div className="flex items-center gap-2">
                <span className="w-16 shrink-0 text-muted-foreground">矢量格式</span>
                <Select
                  value={vectorFormat}
                  onValueChange={(v) =>
                    setVectorFormat(v as "geojson" | "wfs" | "mvt" | "shapefile")
                  }
                >
                  <SelectTrigger
                    aria-label="矢量数据格式"
                    size="sm"
                    className="h-7 flex-1 text-xs data-[size=sm]:h-7"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="geojson" className="text-xs">
                      GeoJSON
                    </SelectItem>
                    <SelectItem value="wfs" className="text-xs">
                      WFS / GML
                    </SelectItem>
                    <SelectItem value="mvt" className="text-xs">
                      MVT (.pbf)
                    </SelectItem>
                    <SelectItem value="shapefile" className="text-xs">
                      Shapefile (.shp)
                    </SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="gis-import-vec-color" className="w-12 shrink-0 text-muted-foreground">
                  填充色
                </label>
                <Input
                  id="gis-import-vec-color"
                  type="color"
                  value={vectorColor}
                  onChange={(e) => setVectorColor(e.target.value)}
                  className="h-7 flex-1 cursor-pointer p-0.5"
                />
                <label htmlFor="gis-import-vec-sel-color" className="w-12 shrink-0 text-muted-foreground">
                  选中色
                </label>
                <Input
                  id="gis-import-vec-sel-color"
                  type="color"
                  value={selectedColor}
                  onChange={(e) => setSelectedColor(e.target.value)}
                  className="h-7 flex-1 cursor-pointer p-0.5"
                />
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="gis-import-vec-extrude" className="w-16 shrink-0 text-muted-foreground">
                  拉伸字段
                </label>
                <Input
                  id="gis-import-vec-extrude"
                  value={extrudeField}
                  onChange={(e) => setExtrudeField(e.target.value)}
                  className="h-7 flex-1 font-mono text-xs"
                  placeholder="height"
                />
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="gis-import-vec-scale" className="w-16 shrink-0 text-muted-foreground">
                  拉伸倍率
                </label>
                <Input
                  id="gis-import-vec-scale"
                  type="number"
                  step="any"
                  min={0.01}
                  value={extrudeScaleDraft}
                  onChange={(e) => setExtrudeScaleDraft(e.target.value)}
                  onBlur={() =>
                    setExtrudeScaleDraft(String(parseFloatDraft(extrudeScaleDraft, 1, 0.01)))
                  }
                  className="h-7 flex-1 font-mono text-xs"
                />
              </div>
              <div className="flex items-center gap-2">
                <label htmlFor="gis-import-vec-prec" className="w-16 shrink-0 text-muted-foreground">
                  小数位数
                </label>
                <Input
                  id="gis-import-vec-prec"
                  type="number"
                  step={1}
                  min={0}
                  max={10}
                  value={decimalPrecisionDraft}
                  onChange={(e) => setDecimalPrecisionDraft(e.target.value)}
                  onBlur={() =>
                    setDecimalPrecisionDraft(String(parseIntDraft(decimalPrecisionDraft, 6, 0, 10)))
                  }
                  className="h-7 flex-1 font-mono text-xs"
                />
              </div>
              <div className="flex items-center justify-between gap-2 px-1">
                <label htmlFor="gis-import-vec-label" className="text-muted-foreground">
                  显示标注
                </label>
                <Switch
                  id="gis-import-vec-label"
                  checked={showLabel}
                  onCheckedChange={setShowLabel}
                />
                <label htmlFor="gis-import-vec-depthtest" className="text-muted-foreground">
                  禁深度遮挡
                </label>
                <Switch
                  id="gis-import-vec-depthtest"
                  checked={disableDepthTest}
                  onCheckedChange={setDisableDepthTest}
                />
              </div>
            </div>
          )}

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between">
              <label htmlFor="gis-import-url" className="text-muted-foreground">
                数据源 URL 或本地文件
              </label>
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1 text-[11px] text-primary hover:text-primary/80"
              >
                <Upload className="size-3" />
                上传本地文件
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept={meta.accept}
                onChange={handleLocalFileChange}
                className="hidden"
              />
            </div>
            <Input
              id="gis-import-url"
              value={
                url.startsWith("data:")
                  ? `[本地文件已载入 · ${(url.length / 1024).toFixed(1)} KB]`
                  : url
              }
              onChange={(e) => setUrl(e.target.value)}
              placeholder={meta.urlPlaceholder}
              className="h-7 font-mono text-xs"
            />
          </div>

          <div className="rounded border border-border/60 bg-muted/25 p-2.5">
            <div className="mb-2 flex items-center justify-between">
              <label
                htmlFor="gis-import-align-origin"
                className="flex items-center gap-1.5 font-medium text-foreground"
              >
                <Compass className="size-3.5 text-amber-400" />
                自动对齐场景地理原点 (worldOrigin)
              </label>
              <Switch
                id="gis-import-align-origin"
                checked={alignWorldOrigin}
                onCheckedChange={setAlignWorldOrigin}
              />
            </div>
            <div className="mb-2 flex flex-wrap gap-1">
              {REGION_QUICK_PRESETS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setOriginLonDraft(String(r.lon))
                    setOriginLatDraft(String(r.lat))
                  }}
                  className="rounded border border-border/60 bg-background/60 px-1.5 py-0.5 text-[11px] text-muted-foreground hover:border-primary/50 hover:text-primary"
                >
                  {r.label.split(" ")[0]}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="flex flex-col gap-0.5">
                <label htmlFor="gis-import-lon" className="text-[10px] text-muted-foreground">
                  经度 Lon (°)
                </label>
                <Input
                  id="gis-import-lon"
                  type="number"
                  step="any"
                  value={originLonDraft}
                  onChange={(e) => setOriginLonDraft(e.target.value)}
                  onBlur={() =>
                    setOriginLonDraft(
                      String(parseFloatDraft(originLonDraft, safeOriginLon, -180, 180)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-xs"
                />
              </div>
              <div className="flex flex-col gap-0.5">
                <label htmlFor="gis-import-lat" className="text-[10px] text-muted-foreground">
                  纬度 Lat (°)
                </label>
                <Input
                  id="gis-import-lat"
                  type="number"
                  step="any"
                  value={originLatDraft}
                  onChange={(e) => setOriginLatDraft(e.target.value)}
                  onBlur={() =>
                    setOriginLatDraft(
                      String(parseFloatDraft(originLatDraft, safeOriginLat, -90, 90)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-xs"
                />
              </div>
              <div className="flex flex-col gap-0.5">
                <label htmlFor="gis-import-alt" className="text-[10px] text-muted-foreground">
                  海拔 Alt (m)
                </label>
                <Input
                  id="gis-import-alt"
                  type="number"
                  step="any"
                  value={originAltDraft}
                  onChange={(e) => setOriginAltDraft(e.target.value)}
                  onBlur={() =>
                    setOriginAltDraft(
                      String(parseFloatDraft(originAltDraft, safeOriginAlt)),
                    )
                  }
                  className="h-6 px-1.5 font-mono text-xs"
                />
              </div>
            </div>
          </div>
        </div>

        <DialogFooter className="m-0 mx-0 mb-0 shrink-0 rounded-none border-t border-border bg-muted/50 px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit" size="sm">
            确认导入
          </Button>
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
