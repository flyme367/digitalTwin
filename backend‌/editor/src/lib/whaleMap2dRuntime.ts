/**
 * Pure-TypeScript ShanHaiBi `电子地图（鲸地图）` 2D Runtime, Geo Measurement & Search Positioning Linkage.
 *
 * Implements official manual chapters 272–296:
 * - `vnhlhkfz4sy9` (`如何使用电子地图（鲸地图）`): 地图服务层 (影像 / WFS要素 / 行政区划 / 底图 / GeoJSON / 风场) & 标绘层 (标记点 / 飞线 / 弹窗面板)
 * - `cvhg7kh0hqc82kax` (`（鲸地图）如何添加天地图影像？`): 标准协议-WMTS (`vec_w` / `img_w` / `ter_w` / `cva_w` / `cia_w` + `Layer`/`Style`/`TileMatrixSetID`/`tk`)
 * - `fprnxa6hui7tu5rg` (`（鲸地图）如何添加Mapbox影像？`): 标准协议-MVT (`accessToken` + `styleUrl`)
 * - `obgngtcuk064g4z3` (`搜索和电子地图标记点的搜索定位联动`): 搜索框 (`选中传递 — 传递给其他组件`) -> 电子地图标记点 (`接收其他组件传递`) 自动定位视角与弹窗联动
 * - `mtw6lqq7be0yhslz` / `qvx65w39aouq4adx` / `at80ga4x4r3chbk7` (`测绘：距离 / 面积 / 坐标`): 两点及多点距起点距离、多边形球面面积、经纬度坐标拾取与线条/点/文字样式
 *
 * Persists losslessly inside `WidgetConfig` (`content` JSON envelope + existing `mapArea` / `mapDrillEnabled` /
 * `selectionIn` / `activeSelectionTransfer` fields) so 100% of settings survive `DTCD` & `DTPJ` FlatBuffers round-trips.
 *
 * ZERO React, DOM, or `src/kits/data/*.json` imports (100% publish-bundle safe).
 */

import type { EditableLayer, WidgetConfig } from "@/lib/editorTypes"
import type { TwinSceneNode } from "@/lib/twinSceneTypes"

export type WhaleMapImageryProtocol =
  | "default"
  | "tianditu-wmts"
  | "mapbox-mvt"
  | "url-template"
  | "arcgis"
  | "supermap"
  | "wms"

export type WhaleMapTiandituLayer = "vec_w" | "img_w" | "ter_w" | "cva_w" | "cia_w"
export type WhaleMapRegionScope = "china" | "world" | "usa" | "custom"
export type WhaleMapMeasureMode = "none" | "distance" | "area" | "coordinate"

export type WhaleMap2dMarker = {
  id: string
  name: string
  lon: number
  lat: number
  value?: number
  color?: string
  popupLayerId?: string
}

export type WhaleMap2dFlyline = {
  id: string
  name: string
  from: [number, number]
  to: [number, number]
  color?: string
  popupLayerId?: string
}

export type WhaleMap2dMeasureStyle = {
  mode: WhaleMapMeasureMode
  points: Array<[number, number]>
  visible: boolean
  lineWidth: number
  lineColor: string
  showPoints: boolean
  pointSize: number
  pointColor: string
  areaFillColor: string
  fontSize: number
  textColor: string
  bgColor: string
  bgPadding: [number, number]
  subscriptSize: number
  offset: [number, number]
}

export type WhaleMap2dConfig = {
  imageryProtocol: WhaleMapImageryProtocol
  tiandituLayer: WhaleMapTiandituLayer
  tiandituKey: string
  wmtsStyle: string
  wmtsTileMatrixSet: string
  mapboxAccessToken: string
  mapboxStyleUrl: string
  customServiceUrl: string
  wfsUrl: string
  regionScope: WhaleMapRegionScope
  geoJsonUrl: string
  geoJsonKeyProp: string
  geoJsonClickable: boolean
  geoJsonRefreshSec: number
  windFieldEnabled: boolean
  windFieldSpeed: number
  windFieldColor: string
  receiveSelection: boolean
  searchField: string
  focusedMarkerId?: string
  focusedMarkerName?: string
  focusedCenter?: [number, number]
  zoom: number
  markers: WhaleMap2dMarker[]
  flylines: WhaleMap2dFlyline[]
  measure: WhaleMap2dMeasureStyle
}

const EARTH_RADIUS_METERS = 6_371_008.8

const SCOPE_BOUNDS: Record<
  WhaleMapRegionScope,
  { minLon: number; maxLon: number; minLat: number; maxLat: number }
> = {
  china: { minLon: 73.5, maxLon: 135.1, minLat: 18.0, maxLat: 53.6 },
  world: { minLon: -180.0, maxLon: 180.0, minLat: -65.0, maxLat: 78.0 },
  usa: { minLon: -126.0, maxLon: -66.0, minLat: 24.0, maxLat: 50.0 },
  custom: { minLon: 73.5, maxLon: 135.1, minLat: 18.0, maxLat: 53.6 },
}

export function inferWhaleMapScopeFromPreset(presetId?: string): WhaleMapRegionScope {
  if (!presetId) return "china"
  if (presetId.startsWith("map-world")) return "world"
  if (presetId === "map-usa") return "usa"
  if (presetId === "map-custom") return "custom"
  return "china"
}

export function createDefaultWhaleMapMarkers(scope: WhaleMapRegionScope): WhaleMap2dMarker[] {
  if (scope === "world") {
    return [
      { id: "wm-mk-1", name: "杭州中心", lon: 120.1551, lat: 30.2741, value: 96, color: "#38bdf8" },
      { id: "wm-mk-2", name: "伦敦节点", lon: -0.1276, lat: 51.5072, value: 82, color: "#22d3ee" },
      { id: "wm-mk-3", name: "纽约节点", lon: -74.006, lat: 40.7128, value: 88, color: "#f59e0b" },
      { id: "wm-mk-4", name: "新加坡节点", lon: 103.8198, lat: 1.3521, value: 91, color: "#34d399" },
    ]
  }
  if (scope === "usa") {
    return [
      { id: "wm-mk-1", name: "旧金山节点", lon: -122.4194, lat: 37.7749, value: 92, color: "#38bdf8" },
      { id: "wm-mk-2", name: "芝加哥节点", lon: -87.6298, lat: 41.8781, value: 78, color: "#22d3ee" },
      { id: "wm-mk-3", name: "纽约节点", lon: -74.006, lat: 40.7128, value: 95, color: "#f59e0b" },
    ]
  }
  return [
    { id: "wm-mk-1", name: "杭州总部", lon: 120.1551, lat: 30.2741, value: 98, color: "#38bdf8" },
    { id: "wm-mk-2", name: "北京中心", lon: 116.3919, lat: 39.9071, value: 92, color: "#f59e0b" },
    { id: "wm-mk-3", name: "上海枢纽", lon: 121.4737, lat: 31.2304, value: 95, color: "#22d3ee" },
    { id: "wm-mk-4", name: "深圳节点", lon: 114.0579, lat: 22.5431, value: 89, color: "#34d399" },
  ]
}

export function createDefaultWhaleMap2dConfig(presetId?: string): WhaleMap2dConfig {
  const scope = inferWhaleMapScopeFromPreset(presetId)
  const isSatellite = presetId === "map-gis-satellite"
  // Compatibility aliases preserved for legacy `map-gis-custom` / `map-flyline` / `map-heatmap` saved boards
  const isCustom = presetId === "map-gis-custom"
  return {
    imageryProtocol: isSatellite ? "tianditu-wmts" : isCustom ? "url-template" : "default",
    tiandituLayer: isSatellite ? "img_w" : "vec_w",
    tiandituKey: "",
    wmtsStyle: "default",
    wmtsTileMatrixSet: "w",
    mapboxAccessToken: "",
    mapboxStyleUrl: "mapbox://styles/mapbox/dark-v11",
    customServiceUrl: "",
    wfsUrl: "",
    regionScope: scope,
    geoJsonUrl:
      scope === "china"
        ? "https://geo.datav.aliyun.com/areas_v3/bound/100000_full.json"
        : "",
    geoJsonKeyProp: "name",
    geoJsonClickable: true,
    geoJsonRefreshSec: 0,
    windFieldEnabled: false,
    windFieldSpeed: 1.0,
    windFieldColor: "#38bdf8",
    receiveSelection: true,
    searchField: "name",
    zoom: scope === "china" ? 4.5 : scope === "usa" ? 4.0 : 2.2,
    markers: createDefaultWhaleMapMarkers(scope),
    flylines:
      presetId === "map-flyline"
        ? [
            {
              id: "wm-fl-1",
              name: "北京-杭州干线",
              from: [116.3919, 39.9071],
              to: [120.1551, 30.2741],
              color: "#38bdf8",
            },
            {
              id: "wm-fl-2",
              name: "杭州-深圳干线",
              from: [120.1551, 30.2741],
              to: [114.0579, 22.5431],
              color: "#22d3ee",
            },
          ]
        : [],
    measure: {
      mode: "none",
      points: [],
      visible: true,
      lineWidth: 3,
      lineColor: "#38bdf8",
      showPoints: true,
      pointSize: 5,
      pointColor: "#facc15",
      areaFillColor: "rgba(56, 189, 248, 0.22)",
      fontSize: 11,
      textColor: "#f8fafc",
      bgColor: "rgba(15, 23, 42, 0.88)",
      bgPadding: [2, 2],
      subscriptSize: 8,
      offset: [0, -12],
    },
  }
}

/**
 * Parse `WhaleMap2dConfig` from `layer.widgetConfig` (reading `widgetConfig.content` JSON envelope
 * and merging top-level `selectionIn`, `activeSelectionTransfer`, `mapArea`).
 */
export function readWhaleMap2dConfig(
  layer: Pick<EditableLayer, "presetId" | "widgetConfig"> | undefined | null,
): WhaleMap2dConfig {
  const base = createDefaultWhaleMap2dConfig(layer?.presetId)
  const wc = layer?.widgetConfig
  if (!wc) return base

  let parsedEnvelope: Partial<WhaleMap2dConfig> | null = null
  if (typeof wc.content === "string" && wc.content.trim().startsWith("{")) {
    try {
      const obj = JSON.parse(wc.content) as Record<string, unknown>
      if (obj && typeof obj === "object" && obj.__whaleMap2d && typeof obj.__whaleMap2d === "object") {
        parsedEnvelope = obj.__whaleMap2d as Partial<WhaleMap2dConfig>
      }
    } catch {
      // ignore non-JSON content
    }
  }

  const merged: WhaleMap2dConfig = {
    ...base,
    ...parsedEnvelope,
    markers: Array.isArray(parsedEnvelope?.markers) ? parsedEnvelope.markers : base.markers,
    flylines: Array.isArray(parsedEnvelope?.flylines) ? parsedEnvelope.flylines : base.flylines,
    measure: {
      ...base.measure,
      ...parsedEnvelope?.measure,
      points: Array.isArray(parsedEnvelope?.measure?.points)
        ? parsedEnvelope.measure.points
        : base.measure.points,
    },
  }

  if (typeof wc.selectionIn === "boolean") {
    merged.receiveSelection = wc.selectionIn
  }
  if (
    wc.activeSelectionTransfer &&
    typeof wc.activeSelectionTransfer === "object"
  ) {
    const sel = wc.activeSelectionTransfer
    const candidateName = String(
      sel[merged.searchField] ?? sel.name ?? sel.名称 ?? Object.values(sel)[0] ?? "",
    ).trim()
    if (candidateName) {
      const hit = findMatchingWhaleMapMarker(merged.markers, candidateName)
      if (hit) {
        merged.focusedMarkerId = hit.id
        merged.focusedMarkerName = hit.name
        merged.focusedCenter = [hit.lon, hit.lat]
      }
    }
  }
  return merged
}

/**
 * Serialize `WhaleMap2dConfig` back into a `Partial<WidgetConfig>` patch for `DTCD` / `DTPJ` storage.
 */
export function writeWhaleMap2dConfigPatch(
  prevWidgetConfig: WidgetConfig | undefined,
  nextConfig: WhaleMap2dConfig,
): WidgetConfig {
  let existingObj: Record<string, unknown> = {}
  if (
    typeof prevWidgetConfig?.content === "string" &&
    prevWidgetConfig.content.trim().startsWith("{")
  ) {
    try {
      const parsed = JSON.parse(prevWidgetConfig.content)
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        existingObj = parsed as Record<string, unknown>
      }
    } catch {
      existingObj = {}
    }
  }
  return {
    ...prevWidgetConfig,
    selectionIn: nextConfig.receiveSelection,
    mapArea: nextConfig.regionScope,
    content: JSON.stringify({
      ...existingObj,
      __whaleMap2d: nextConfig,
    }),
  }
}

/**
 * Build the standardized WMTS / MVT / REST imagery service URL per official manual chapters 276 & 277.
 */
export function buildWhaleMapImageryServiceUrl(config: Pick<
  WhaleMap2dConfig,
  | "imageryProtocol"
  | "tiandituLayer"
  | "tiandituKey"
  | "wmtsStyle"
  | "wmtsTileMatrixSet"
  | "mapboxAccessToken"
  | "mapboxStyleUrl"
  | "customServiceUrl"
>): string {
  if (config.imageryProtocol === "tianditu-wmts") {
    const layer = config.tiandituLayer || "vec_w"
    const baseName = layer.replace(/_w$/, "")
    const style = config.wmtsStyle || "default"
    const matrix = config.wmtsTileMatrixSet || "w"
    const tk = config.tiandituKey.trim() || "{YOUR_TIANDITU_KEY}"
    return `https://t0.tianditu.gov.cn/${layer}/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${baseName}&STYLE=${style}&TILEMATRIXSET=${matrix}&FORMAT=tiles&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=${tk}`
  }
  if (config.imageryProtocol === "mapbox-mvt") {
    const rawStyle = config.mapboxStyleUrl.trim() || "mapbox://styles/mapbox/dark-v11"
    const stylePath = rawStyle.startsWith("mapbox://styles/")
      ? rawStyle.slice("mapbox://styles/".length)
      : rawStyle.replace(/^https?:\/\/api\.mapbox\.com\/styles\/v1\//, "")
    const token = config.mapboxAccessToken.trim() || "{YOUR_MAPBOX_ACCESS_TOKEN}"
    return `https://api.mapbox.com/styles/v1/${stylePath}/tiles/256/{z}/{x}/{y}@2x?access_token=${token}`
  }
  return config.customServiceUrl.trim()
}

/**
 * Project `[lon, lat]` into normalized `[u, v]` (`0..1`) inside a 2D WhaleMap viewport.
 */
export function projectWhaleMapLonLatToUv(
  lon: number,
  lat: number,
  scope: WhaleMapRegionScope = "china",
): [number, number] {
  const b = SCOPE_BOUNDS[scope] ?? SCOPE_BOUNDS.china
  const u = (lon - b.minLon) / Math.max(1e-6, b.maxLon - b.minLon)
  const v = 1 - (lat - b.minLat) / Math.max(1e-6, b.maxLat - b.minLat)
  return [Math.max(0.04, Math.min(0.96, u)), Math.max(0.08, Math.min(0.94, v))]
}

/**
 * Unproject normalized `[u, v]` (`0..1`) inside a 2D WhaleMap viewport back to `[lon, lat]`.
 */
export function unprojectWhaleMapUvToLonLat(
  u: number,
  v: number,
  scope: WhaleMapRegionScope = "china",
): [number, number] {
  const b = SCOPE_BOUNDS[scope] ?? SCOPE_BOUNDS.china
  const clampedU = Math.max(0, Math.min(1, u))
  const clampedV = Math.max(0, Math.min(1, v))
  const lon = Number((b.minLon + clampedU * (b.maxLon - b.minLon)).toFixed(4))
  const lat = Number((b.minLat + (1 - clampedV) * (b.maxLat - b.minLat)).toFixed(4))
  return [lon, lat]
}

function haversineDistanceMeters(a: [number, number], b: [number, number]): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180
  const dLat = toRad(b[1] - a[1])
  const dLon = toRad(b[0] - a[0])
  const lat1 = toRad(a[1])
  const lat2 = toRad(b[1])
  const sinDLat = Math.sin(dLat / 2)
  const sinDLon = Math.sin(dLon / 2)
  const h =
    sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLon * sinDLon
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function formatWhaleMapDistanceText(meters: number): string {
  if (!Number.isFinite(meters) || meters <= 0) return "0 m"
  if (meters >= 1000) {
    return `${(meters / 1000).toFixed(2)} km`
  }
  return `${meters.toFixed(1)} m`
}

/**
 * Official manual chapter `294_whalemap_distance`:
 * Supports both 2-point distance (`2.1`) and multi-point distance from origin + cumulative polyline (`2.2`).
 */
export function computeWhaleMapGeoDistance(points: readonly [number, number][]): {
  totalMeters: number
  segmentMeters: number[]
  fromOriginMeters: number[]
  formattedTotal: string
} {
  if (points.length < 2) {
    return {
      totalMeters: 0,
      segmentMeters: [],
      fromOriginMeters: points.length === 1 ? [0] : [],
      formattedTotal: "0 m",
    }
  }
  const origin = points[0]!
  const segmentMeters: number[] = []
  const fromOriginMeters: number[] = [0]
  let totalMeters = 0
  for (let i = 1; i < points.length; i += 1) {
    const seg = haversineDistanceMeters(points[i - 1]!, points[i]!)
    segmentMeters.push(seg)
    totalMeters += seg
    fromOriginMeters.push(haversineDistanceMeters(origin, points[i]!))
  }
  return {
    totalMeters,
    segmentMeters,
    fromOriginMeters,
    formattedTotal: formatWhaleMapDistanceText(totalMeters),
  }
}

/**
 * Official manual chapter `295_whalemap_area`:
 * Geodesic spherical polygon area in square meters & `km²` / `m²` display string.
 */
export function computeWhaleMapGeoArea(points: readonly [number, number][]): {
  sqMeters: number
  sqKilometers: number
  formattedArea: string
} {
  if (points.length < 3) {
    return { sqMeters: 0, sqKilometers: 0, formattedArea: "0 m²" }
  }
  const toRad = (deg: number) => (deg * Math.PI) / 180
  let sum = 0
  for (let i = 0; i < points.length; i += 1) {
    const p1 = points[i]!
    const p2 = points[(i + 1) % points.length]!
    sum +=
      toRad(p2[0] - p1[0]) *
      (2 + Math.sin(toRad(p1[1])) + Math.sin(toRad(p2[1])))
  }
  const sqMeters = Math.abs((sum * EARTH_RADIUS_METERS * EARTH_RADIUS_METERS) / 2)
  const sqKilometers = sqMeters / 1_000_000
  const formattedArea =
    sqMeters >= 1_000_000
      ? `${sqKilometers.toFixed(2)} km²`
      : `${sqMeters.toFixed(1)} m²`
  return { sqMeters, sqKilometers, formattedArea }
}

/**
 * Official manual chapter `296_whalemap_coord`:
 * Format geographic `[lon, lat]` coordinate badge string.
 */
export function formatWhaleMapLonLat(lon: number, lat: number): string {
  const ew = lon >= 0 ? "E" : "W"
  const ns = lat >= 0 ? "N" : "S"
  return `${Math.abs(lon).toFixed(4)}°${ew}, ${Math.abs(lat).toFixed(4)}°${ns}`
}

export function findMatchingWhaleMapMarker(
  markers: readonly WhaleMap2dMarker[],
  rawQuery: string,
): WhaleMap2dMarker | null {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return null
  const exact = markers.find((m) => m.name.trim().toLowerCase() === q)
  if (exact) return exact
  return (
    markers.find(
      (m) =>
        m.name.trim().toLowerCase().includes(q) ||
        q.includes(m.name.trim().toLowerCase()),
    ) ?? null
  )
}

export function isSearchControlLayer(layer: EditableLayer | undefined | null): boolean {
  if (!layer) return false
  return (
    layer.kit?.widgetType === "widget.basic.search" ||
    layer.control?.kind === "search" ||
    layer.presetId === "control-search" ||
    (layer.category === "control" && Boolean(layer.name?.includes("搜索")))
  )
}

export type SearchToMapLinkageResult = {
  query: string
  updatedMapConfigs: Array<{
    layerId: string
    widgetConfig: WidgetConfig
    matchedMarker: WhaleMap2dMarker | null
  }>
  popupLayerIdsToOpen: string[]
  matched3dTargets: Array<{
    slotLayerId: string
    nodeId: string
    name: string
  }>
  paramUpdate: { key: string; value: string } | null
}

/**
 * Official manual chapter `288_whalemap_search_link` (`搜索和电子地图标记点的搜索定位联动`):
 * Resolves search query selection transfer from a `搜索框` control to:
 * 1. All 2D `电子地图（鲸地图）` (`category === "map"`) layers with `receiveSelection` (`接收其他组件传递`) enabled;
 * 2. Bound 2D `弹窗` (`popupLayerId`) on matched markers;
 * 3. Any 3D `鲸孪生` (`twinScene`) marker or map-region nodes matching the search query.
 */
export function resolveSearchToMapLinkage(params: {
  searchLayer: EditableLayer | undefined | null
  rawQuery: string
  boardLayers: readonly EditableLayer[]
  standalone3dNodes?: readonly TwinSceneNode[]
}): SearchToMapLinkageResult {
  const query = params.rawQuery.trim()
  const result: SearchToMapLinkageResult = {
    query,
    updatedMapConfigs: [],
    popupLayerIdsToOpen: [],
    matched3dTargets: [],
    paramUpdate: null,
  }
  const src = params.searchLayer
  if (!src) return result

  const kitOpts = (src.kit?.source?.options ?? {}) as Record<string, unknown>
  const chartData = (src.chart?.data ?? {}) as Record<string, unknown>
  const selPass = chartData.selectionPass as
    | { enabled?: boolean; paramName?: string; field?: string }
    | undefined

  // Check if `传递给其他组件` is explicitly disabled
  const explicitlyDisabled =
    src.widgetConfig?.selectionOut === false &&
    kitOpts["pass-selection"] === false &&
    selPass?.enabled === false
  if (explicitlyDisabled) {
    return result
  }

  if (selPass?.enabled && selPass.paramName) {
    result.paramUpdate = { key: selPass.paramName, value: query }
  }

  const searchField =
    src.widgetConfig?.selectionFields?.[0] ||
    (typeof kitOpts["search-field"] === "string" && kitOpts["search-field"]) ||
    selPass?.field ||
    "name"

  // 1. Update 2D WhaleMap (`category === "map"`) layers
  for (const layer of params.boardLayers) {
    if (layer.category !== "map") continue
    const cfg = readWhaleMap2dConfig(layer)
    if (!cfg.receiveSelection) continue

    if (!query) {
      const clearedCfg: WhaleMap2dConfig = {
        ...cfg,
        focusedMarkerId: undefined,
        focusedMarkerName: undefined,
        focusedCenter: undefined,
      }
      const nextWc = {
        ...writeWhaleMap2dConfigPatch(layer.widgetConfig, clearedCfg),
        activeSelectionTransfer: undefined,
      }
      result.updatedMapConfigs.push({
        layerId: layer.id,
        widgetConfig: nextWc,
        matchedMarker: null,
      })
      continue
    }

    const hit = findMatchingWhaleMapMarker(cfg.markers, query)
    if (hit) {
      const nextCfg: WhaleMap2dConfig = {
        ...cfg,
        focusedMarkerId: hit.id,
        focusedMarkerName: hit.name,
        focusedCenter: [hit.lon, hit.lat],
        zoom: Math.max(cfg.zoom, 6.5),
      }
      const nextWc = {
        ...writeWhaleMap2dConfigPatch(layer.widgetConfig, nextCfg),
        activeSelectionTransfer: {
          [searchField]: hit.name,
          name: hit.name,
          lon: hit.lon,
          lat: hit.lat,
        },
      }
      result.updatedMapConfigs.push({
        layerId: layer.id,
        widgetConfig: nextWc,
        matchedMarker: hit,
      })
      if (hit.popupLayerId) {
        result.popupLayerIdsToOpen.push(hit.popupLayerId)
      }
    }
  }

  // 2. Match 3D WhaleTwin markers / map regions for live 3D camera fly-to positioning
  if (query) {
    const qLower = query.toLowerCase()
    const scan3dNodes = (nodes: readonly TwinSceneNode[], slotLayerId: string) => {
      for (const n of nodes) {
        if (
          n.id.startsWith("__cam_meta_") ||
          n.id === "__scene_meta__" ||
          n.id === "__sky_meta__" ||
          n.visible === false
        ) continue
        const isSearchable =
          n.kind === "marker" ||
          Boolean(n.props?.mapSubRegionName) ||
          Boolean(n.props?.adcode)
        if (!isSearchable) continue
        const labelCandidate = String(
          n.props?.label ?? n.props?.mapSubRegionName ?? n.name ?? "",
        ).trim()
        if (!labelCandidate) continue
        const lLower = labelCandidate.toLowerCase()
        if (lLower === qLower || lLower.includes(qLower)) {
          result.matched3dTargets.push({
            slotLayerId,
            nodeId: n.id,
            name: labelCandidate,
          })
        }
      }
    }
    if (params.standalone3dNodes?.length) {
      scan3dNodes(params.standalone3dNodes, "")
    }
    for (const layer of params.boardLayers) {
      if (layer.twinScene?.nodes?.length) {
        scan3dNodes(layer.twinScene.nodes, layer.id)
      }
    }
  }

  return result
}
