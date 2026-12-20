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
import { defaultMediaState } from "@/media/catalog"
import { filterConditionRows, type KitConditionContext } from "@/vendor/data-wind/data/dataConditions"

export type WhaleMapImageryProtocol =
  | "default"
  | "tianditu-wmts"
  | "mapbox-mvt"
  | "url-template"
  | "arcgis"
  | "supermap"
  | "wms"

export type WhaleMapTheme =
  | "satellite"
  | "basic"
  | "blackgold"
  | "blueblack"
  | "grassgreen"
  | "lightblue"
  | "darkblue"

export type WhaleMapMaskMode = "full" | "dim-outside" | "clip-inside"
export type WhaleMapProjectionMode = "web-mercator" | "plate-carree"
export type WhaleMapTiandituLayer = "vec_w" | "img_w" | "ter_w" | "cva_w" | "cia_w"
export type WhaleMapRegionScope = "china" | "world" | "usa" | "custom"
export type WhaleMapMeasureMode = "none" | "distance" | "area" | "coordinate"

export type WhaleMapMilitaryPlotKind =
  | "straight-arrow"
  | "double-arrow"
  | "attack-arrow"
  | "attack-arrow-swallow"
  | "diagonal-arrow"
  | "squad-combat"
  | "assault-direction"
  | "sector"
  | "gathering-place"

export type WhaleMap2dFilter = {
  enabled: boolean
  grayscale: number
  invert: number
  sepia: number
  hueRotate: number
  saturate: number
  brightness: number
  contrast: number
}

export type WhaleMap2dMarker = {
  id: string
  name: string
  lon: number
  lat: number
  value?: number
  color?: string
  hoverColor?: string
  selectedColor?: string
  shape?: "pin" | "circle" | "hex" | "diamond" | "pulse"
  size?: number
  iconUrl?: string
  popupLayerId?: string
  groupId?: string
  adcode?: string
}

export type WhaleMap2dPopupDisplayMode = "follow" | "fixed"

export type WhaleMap2dTextBgStyle = {
  mode: "none" | "color" | "image"
  color?: string
  imageUrl?: string
  width?: number
  height?: number
  offsetX?: number
  offsetY?: number
}

export type WhaleMap2dLabelStyle = {
  visible?: boolean
  fontFamily?: string
  fontSize?: number
  color?: string
  bold?: boolean
  align?: "left" | "center" | "right"
  offsetX?: number
  offsetY?: number
  bg?: WhaleMap2dTextBgStyle
}

export type WhaleMap2dFlyline = {
  id: string
  name: string
  from: [number, number]
  to: [number, number]
  color?: string
  hoverColor?: string
  selectedColor?: string
  curvature?: number
  speed?: number
  width?: number
  lineType?: "solid" | "dashed"
  lineStyle?: "curve" | "straight"
  animate?: boolean
  showFlyObject?: boolean
  flyObjectImageUrl?: string
  flyObjectSize?: [number, number]
  trailGlow?: boolean
  showLabel?: boolean
  popupLayerId?: string
}

export type WhaleMap2dPolyline = {
  id: string
  name: string
  points: Array<[number, number]>
  color?: string
  hoverColor?: string
  selectedColor?: string
  width?: number
  pattern?: "solid" | "dashed" | "stripe" | "arrow"
  lineType?: "solid" | "dashed"
  dashLength?: number
  dashGap?: number
  patternStyle?: "none" | "glow" | "arrow1" | "arrow2" | "arrow3" | "custom"
  patternColor?: string
  patternSize?: number
  patternImageUrl?: string
  lineAnimEnabled?: boolean
  lineAnimSpeed?: number
  patternAnimEnabled?: boolean
  patternAnimSpeed?: number
  showLabel?: boolean
  speed?: number
}

export type WhaleMap2dShape = {
  id: string
  name: string
  kind: "circle" | "polygon"
  center?: [number, number]
  radiusKm?: number
  points?: Array<[number, number]>
  fillColor?: string
  hoverFillColor?: string
  selectedFillColor?: string
  strokeColor?: string
  strokeWidth?: number
  lineType?: "solid" | "dashed"
  dashLength?: number
  dashGap?: number
  showLabel?: boolean
  popupLayerId?: string
}

export type WhaleMap2dMilitaryPlot = {
  id: string
  name: string
  kind: WhaleMapMilitaryPlotKind
  points: Array<[number, number]>
  fillColor?: string
  strokeColor?: string
  strokeWidth?: number
  animate?: boolean
  visible?: boolean
  zIndex?: number
  clickable?: boolean
  label?: string
  popupLayerId?: string
}

export type WhaleMap2dHeatPoint = {
  lon: number
  lat: number
  value: number
}

export type WhaleMap2dPathAnim = {
  id: string
  name: string
  points: Array<[number, number]>
  showTrack: boolean
  loopPlay: boolean
  playing?: boolean
  speed: number
  color?: string
  trackWidth?: number
  autoOrient?: boolean
  targetElementId?: string
}

export type WhaleMap2dClusterTier = {
  maxCount: number
  color: string
  radius: number
}

export type WhaleMap2dCameraPreset = {
  id: string
  name: string
  center: [number, number]
  zoom: number
  isDefault?: boolean
}

export type WhaleMap2dOutlineRange = {
  min?: number | null
  max?: number | null
  fillColor: string
  borderColor?: string
  borderWidth?: number
  textColor?: string
}

export type WhaleMap2dOutlineDatum = {
  name: string
  adcode?: string
  value: number
  lonLat?: [number, number]
}

export type WhaleMap2dRegionOverride = {
  adcode: string
  visible: boolean
  label?: string
  labelOffset?: [number, number]
  zIndex?: number
  fillColor?: string
  borderColor?: string
  textColor?: string
}

export type WhaleMap2dElement = {
  id: string
  name: string
  iconUrl: string
  lon: number
  lat: number
  size: number
  color?: string
  visible?: boolean
  zIndex?: number
  minZoom?: number
  maxZoom?: number
  clickable?: boolean
  width?: number
  height?: number
  rotationDeg?: number
  autoRotate?: boolean
  showLabel?: boolean
  popupLayerId?: string
  lockAspect?: boolean
  waterBallEnabled?: boolean
  waterBallValue?: number
  blendMode?: "normal" | "multiply" | "screen" | "overlay"
  filterEnabled?: boolean
  tintEnabled?: boolean
  grayscale?: number
  invert?: number
  sepia?: number
  hueRotate?: number
  saturate?: number
  brightness?: number
  contrast?: number
  blurPx?: number
}

export type Map2dSelectedTarget =
  | { kind: "scene" }
  | { kind: "service-root" }
  | { kind: "plot-root" }
  | { kind: "imagery" }
  | { kind: "admin-root" }
  | { kind: "admin-region"; adcode: string; name: string }
  | { kind: "world-outline" }
  | { kind: "usa-outline" }
  | { kind: "custom-geojson" }
  | { kind: "mvt" }
  | { kind: "wfs" }
  | { kind: "basemap" }
  | { kind: "wind-field" }
  | { kind: "weather-heatmap" }
  | { kind: "weather-wave" }
  | { kind: "weather-isoline" }
  | { kind: "markers" }
  | { kind: "marker"; id: string }
  | { kind: "flylines" }
  | { kind: "flyline"; id: string }
  | { kind: "polylines" }
  | { kind: "polyline"; id: string }
  | { kind: "circles" }
  | { kind: "circle"; id: string }
  | { kind: "polygons" }
  | { kind: "polygon"; id: string }
  | { kind: "military-plots" }
  | { kind: "military-plot"; id: string }
  | { kind: "heatmap" }
  | { kind: "measure" }
  | { kind: "path-anims" }
  | { kind: "path-anim"; id: string }
  | { kind: "elements" }
  | { kind: "element"; id: string }
  | null

export type WhaleMap2dOutlineTooltipConfig = {
  enabled?: boolean
  bgColor?: string
  bgImageUrl?: string
  bgBlur?: number
  paddingX?: number
  paddingY?: number
  borderRadius?: number
  rowHeight?: number
  showIcon?: boolean
  dataFormat?: "number" | "percent"
  thousandSeparator?: boolean
  decimalPlaces?: number
  zeroPad?: boolean
  nameColor?: string
  nameFontSize?: number
  valueColor?: string
  valueFontSize?: number
  showTitle?: boolean
  titleText?: string
  titleColor?: string
  titleFontSize?: number
  cycleTooltip?: boolean
  wordWrap?: boolean
  maxTextWidth?: number
  triggerLinkageOnCycle?: boolean
  perLineCustom?: boolean
}

export type WhaleMap2dOutlineLegendConfig = {
  enabled?: boolean
  type?: "plain" | "scroll"
  position?: "top-left" | "top-center" | "top-right" | "bottom-left" | "bottom-center" | "bottom-right"
  itemGap?: number
  maxTextLength?: number
  fontFamily?: string
  fontSize?: number
  textColor?: string
  textFitMode?: "auto" | "custom"
  textSpacing?: number
  iconShape?: "default" | "rect" | "circle" | "roundRect" | "triangle" | "diamond"
  iconSize?: number
  glowColor?: string
  glowBlur?: number
  glowOffsetX?: number
  glowOffsetY?: number
}

export type WhaleMap2dOutlinePadding = {
  topMode?: "auto" | "custom"
  topPx?: number
  rightMode?: "auto" | "custom"
  rightPx?: number
  bottomMode?: "auto" | "custom"
  bottomPx?: number
  leftMode?: "auto" | "custom"
  leftPx?: number
}

export type WhaleMap2dOutlineDisplayAnim = {
  enabled?: boolean
  triggerLinkage?: boolean
  delaySec?: number
  durationSec?: number
  loop?: boolean
  loopIntervalSec?: number
}

export type WhaleMap2dOutlineConfig = {
  showBase: boolean
  showBreathing: boolean
  showHeatmap: boolean
  showBars: boolean
  showRoutes: boolean
  showFlylines: boolean
  showMarkers: boolean
  colorMode: "adaptive" | "custom"
  /** Multi-stop ShanHaiBi `数据颜色` ramp. */
  dataColors?: string[]
  maxRangeMode?: "none" | "custom"
  maxRangeValue?: number
  fillType?: "color" | "image"
  fillImageUrl?: string
  fillImageMode?: "stretch" | "tile"
  baseFillColor: string
  hoverFillColor: string
  selectedFillColor: string
  borderColor: string
  borderWidth?: number
  borderStyle: "solid" | "dashed" | "dotted"
  outerBorderColor?: string
  outerBorderWidth?: number
  outerGlowStrength?: number
  outerGlowColor: string
  showShadow: boolean
  shadowColor: string
  shadowBlur: number
  showLabels: boolean
  forceShowLabels?: boolean
  labelFontFamily?: string
  labelBold?: boolean
  labelColor: string
  labelSize: number
  showMinimap: boolean
  showTooltip: boolean
  baseShowTooltip?: boolean
  showBackButton: boolean
  maxDrillDepth?: 1 | 2 | 3
  backButtonSize?: number
  backButtonColor?: string
  backButtonPosition?: "top-left" | "top-right" | "bottom-left" | "bottom-right"
  transparentBg: boolean
  renderMode?: "canvas" | "svg" | "webgpu"
  heatColors?: string[]
  heatRadius: number
  heatBlur: number
  heatOpacity: number
  heatMinOpacity?: number
  barMaxHeight: number
  barWidth: number
  barColor: string
  breathingColor: string
  breathingRadius: number
  breathingMinRadius?: number
  breathingMaxRadius?: number
  breathingShape?: "circle" | "rect" | "roundRect" | "triangle" | "diamond" | "pin" | "arrow"
  breathingShowName?: boolean
  breathingShowTooltip?: boolean
  routeColor: string
  routeWidth: number
  routeDashed?: boolean
  routePattern: "solid" | "dashed" | "stripe" | "arrow"
  flylineAnimType?: "flyline" | "route"
  flylineColor: string
  flylineHighlightColor?: string
  flylineWidth: number
  flylineCurvature: number
  flylineSpeed: number
  flylineSpeedLevel?: "slow" | "normal" | "fast"
  flylineSymbolStyle?: "arrow" | "circle" | "plane" | "pin" | "none"
  flylineSymbolWidth?: number
  flylineSymbolHeight?: number
  flylineShowTooltip?: boolean
  markerColor: string
  markerSize: number
  markerShape: "pin" | "circle" | "hex" | "diamond" | "pulse"
  markerImageUrl?: string
  markerWidth?: number
  markerHeight?: number
  markerOpacity?: number
  markerShowName?: boolean
  markerNameOffset?: [number, number]
  markerShowTooltip?: boolean
  showAxis?: boolean
  axisXLabel?: string
  axisYLabel?: string
  legend?: WhaleMap2dOutlineLegendConfig
  tooltip?: WhaleMap2dOutlineTooltipConfig
  displayAnim?: WhaleMap2dOutlineDisplayAnim
  padding?: WhaleMap2dOutlinePadding
  ranges: WhaleMap2dOutlineRange[]
  data: WhaleMap2dOutlineDatum[]
}

export type WhaleMap2dWeatherHeatmapConfig = {
  enabled: boolean
  zIndex?: number
  minZoom?: number
  maxZoom?: number
  radiusPx?: number
  blur?: number
  opacity?: number
  gradient?: string[]
}

export type WhaleMap2dWeatherWaveConfig = {
  enabled: boolean
  zIndex?: number
  minZoom?: number
  maxZoom?: number
  density?: number
  speed?: number
  lineWidth?: number
  opacity?: number
  color?: string
}

export type WhaleMap2dWeatherIsolineConfig = {
  enabled: boolean
  zIndex?: number
  minZoom?: number
  maxZoom?: number
  levels?: number
  interval?: number
  lineWidth?: number
  color?: string
  showLabels?: boolean
  labelFontSize?: number
  fillBands?: boolean
  opacity?: number
}

export type WhaleMap2dAdminStateStyle = {
  textShow?: boolean
  textFontFamily?: string
  textFontSize?: number
  textColor?: string
  textAlign?: "left" | "center" | "right"
  textOffset?: [number, number]
  outerBorderShow?: boolean
  outerBorderColor?: string
  outerBorderWidth?: number
  outerGlowColor?: string
  outerGlowBlur?: number
  innerBorderShow?: boolean
  innerBorderColor?: string
  innerBorderWidth?: number
  fillType?: "color" | "image"
  fillColor?: string
  fillImageUrl?: string
}

export type WhaleMap2dAdminLayerStyle = {
  enable3dShadow?: boolean
  multiSelect?: boolean
  backBtnWidth?: number
  backBtnHeight?: number
  backBtnX?: number
  backBtnY?: number
  backBtnFillType?: "color" | "image"
  backBtnBgColor?: string
  backBtnBgImageUrl?: string
  backBtnFontSize?: number
  backBtnTextColor?: string
  backBtnHAlign?: "left" | "center" | "right"
  backBtnVAlign?: "top" | "middle" | "bottom"
  minimapStyle?: "default" | "custom"
  minimapImageUrl?: string
  minimapOffset?: [number, number]
  popupDisplayMode?: WhaleMap2dPopupDisplayMode
  popupOffset?: [number, number]
  defaultState?: WhaleMap2dAdminStateStyle
  hoverState?: WhaleMap2dAdminStateStyle
  selectedState?: WhaleMap2dAdminStateStyle
}

export type WhaleMap2dMarkerLayerStyle = {
  visible?: boolean
  zIndex?: number
  minZoom?: number
  maxZoom?: number
  clickable?: boolean
  switchViewOnClick?: boolean
  switchDurationMs?: number
  switchZoom?: number
  multiSelect?: boolean
  clusterSwitchDurationMs?: number
  clusterPadding?: [number, number, number, number]
  clusterIconUrl?: string
  clusterIconSize?: [number, number]
  clusterFontSize?: number
  clusterTextColor?: string
  clusterTextOffset?: [number, number]
  clusterTextBg?: WhaleMap2dTextBgStyle
  iconUrl?: string
  iconSize?: [number, number]
  iconOffset?: [number, number]
  label?: WhaleMap2dLabelStyle
  hoverIconSize?: [number, number]
  selectedIconSize?: [number, number]
  popupLayerId?: string
  popupDisplayMode?: WhaleMap2dPopupDisplayMode
  popupOffset?: [number, number]
}

export type WhaleMap2dEndpointStyle = {
  visible?: boolean
  mode?: "color" | "image"
  color?: string
  imageUrl?: string
  size?: number
}

export type WhaleMap2dFlylineLayerStyle = {
  visible?: boolean
  clickable?: boolean
  multiSelect?: boolean
  start?: WhaleMap2dEndpointStyle
  end?: WhaleMap2dEndpointStyle
  lineType?: "solid" | "dashed"
  lineStyle?: "curve" | "straight"
  width?: number
  color?: string
  hoverColor?: string
  selectedColor?: string
  animate?: boolean
  showFlyObject?: boolean
  flyObjectImageUrl?: string
  flyObjectSize?: [number, number]
  label?: WhaleMap2dLabelStyle
  popupLayerId?: string
  popupDisplayMode?: WhaleMap2dPopupDisplayMode
  popupOffset?: [number, number]
}

export type WhaleMap2dPolylineLayerStyle = {
  visible?: boolean
  clickable?: boolean
  switchViewOnClick?: boolean
  switchDurationMs?: number
  switchZoom?: number
  multiSelect?: boolean
  lineAnimEnabled?: boolean
  lineAnimSpeed?: number
  patternAnimEnabled?: boolean
  patternAnimSpeed?: number
  lineType?: "solid" | "dashed"
  dashLength?: number
  dashGap?: number
  width?: number
  color?: string
  hoverColor?: string
  selectedColor?: string
  patternStyle?: "none" | "glow" | "arrow1" | "arrow2" | "arrow3" | "custom"
  patternColor?: string
  patternSize?: number
  patternImageUrl?: string
  label?: WhaleMap2dLabelStyle
  popupLayerId?: string
  popupDisplayMode?: WhaleMap2dPopupDisplayMode
  popupOffset?: [number, number]
}

export type WhaleMap2dShapeLayerStyle = {
  visible?: boolean
  clickable?: boolean
  switchViewOnClick?: boolean
  switchDurationMs?: number
  switchZoom?: number
  multiSelect?: boolean
  fillColor?: string
  hoverFillColor?: string
  selectedFillColor?: string
  lineType?: "solid" | "dashed"
  dashLength?: number
  dashGap?: number
  strokeWidth?: number
  strokeColor?: string
  label?: WhaleMap2dLabelStyle
  popupLayerId?: string
  popupDisplayMode?: WhaleMap2dPopupDisplayMode
  popupOffset?: [number, number]
}

export type WhaleMap2dVectorLayerStyle = {
  visible?: boolean
  zIndex?: number
  minZoom?: number
  maxZoom?: number
  clickable?: boolean
  switchViewOnClick?: boolean
  multiSelect?: boolean
  wfsLayerName?: string
  fillColor?: string
  hoverFillColor?: string
  selectedFillColor?: string
  lineType?: "solid" | "dashed"
  strokeWidth?: number
  strokeColor?: string
  textSourceField?: string
  colorSourceField?: string
  label?: WhaleMap2dLabelStyle
  popupLayerId?: string
  popupDisplayMode?: WhaleMap2dPopupDisplayMode
  popupOffset?: [number, number]
}

export type WhaleMap2dBasemapStyle = {
  zIndex?: number
  minZoom?: number
  maxZoom?: number
  imageUrl?: string
  bounds?: [number, number, number, number]
}

export type WhaleMap2dDataBindings = {
  // Outline 7 layers
  baseProvinceField?: string
  baseCityField?: string
  baseDistrictField?: string
  baseValueField?: string
  baseTooltipField?: string
  breathingLocationField?: string
  breathingValueField?: string
  breathingNameField?: string
  breathingTooltipField?: string
  breathingUseLonLat?: boolean
  heatLocationField?: string
  heatValueField?: string
  barLocationField?: string
  barValueField?: string
  routeLocationField?: string
  flylineFromField?: string
  flylineToField?: string
  flylineNameField?: string
  flylineTooltipField?: string
  markerLocationField?: string
  markerLonLatField?: string
  markerNameField?: string
  markerTooltipField?: string
  markerPopupField?: string
  // GIS sub-layer data fields
  geoLocationField?: string
  geoValueField?: string
  geoLinkageField?: string
  polylineNameField?: string
  polylinePointsField?: string
  shapeNameField?: string
  shapePointsField?: string
  shapeRadiusField?: string
  weatherDataField?: string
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
  version?: number
  theme?: WhaleMapTheme
  imageryProtocol: WhaleMapImageryProtocol
  showImagery?: boolean
  imageryZIndex?: number
  imageryMinZoom?: number
  imageryMaxZoom?: number
  tiandituLayer: WhaleMapTiandituLayer
  tiandituKey: string
  wmtsStyle: string
  wmtsTileMatrixSet: string
  mapboxAccessToken: string
  mapboxStyleUrl: string
  customServiceUrl: string
  wfsUrl: string
  regionScope: WhaleMapRegionScope
  projection?: WhaleMapProjectionMode
  geoJsonUrl: string
  customGeoJson?: string
  geoJsonKeyProp: string
  geoJsonClickable: boolean
  geoJsonRefreshSec: number
  maskMode?: WhaleMapMaskMode
  drillEnabled?: boolean
  rightClickBack?: boolean
  drillTrigger?: "double" | "single"
  drillDurationMs?: number
  drillPadding?: [number, number, number, number]
  adminZIndex?: number
  adminMinZoom?: number
  adminMaxZoom?: number
  adminPopupLayerId?: string
  showBackButton?: boolean
  lockCamera?: boolean
  drillDisabledAdcodes?: string[]
  regionOverrides?: WhaleMap2dRegionOverride[]
  activeAdcode?: string
  activeAdcodeName?: string
  backButtonText?: string
  enable3dContour?: boolean
  contourHeightPx?: number
  contourSideColor?: string
  filter?: WhaleMap2dFilter
  tileOpacity?: number
  renderResolution?: number
  basemapVisible?: boolean
  mvtUrl?: string
  mvtToken?: string
  mvtStyleUrl?: string
  showSouthChinaSea?: boolean
  showScaleBar?: boolean
  windFieldEnabled: boolean
  windFieldSpeed: number
  windFieldColor: string
  windFieldParticleCount?: number
  windFieldLineWidth?: number
  windFieldOpacity?: number
  windFieldUvJson?: string
  weatherHeatmap?: WhaleMap2dWeatherHeatmapConfig
  weatherWave?: WhaleMap2dWeatherWaveConfig
  weatherIsoline?: WhaleMap2dWeatherIsolineConfig
  adminLayerStyle?: WhaleMap2dAdminLayerStyle
  markerLayerStyle?: WhaleMap2dMarkerLayerStyle
  flylineLayerStyle?: WhaleMap2dFlylineLayerStyle
  polylineLayerStyle?: WhaleMap2dPolylineLayerStyle
  circleLayerStyle?: WhaleMap2dShapeLayerStyle
  polygonLayerStyle?: WhaleMap2dShapeLayerStyle
  mvtLayerStyle?: WhaleMap2dVectorLayerStyle
  wfsLayerStyle?: WhaleMap2dVectorLayerStyle
  geoJsonLayerStyle?: WhaleMap2dVectorLayerStyle
  basemapStyle?: WhaleMap2dBasemapStyle
  heatmapVisible?: boolean
  heatmapZIndex?: number
  heatmapMinZoom?: number
  heatmapMaxZoom?: number
  dataBindings?: WhaleMap2dDataBindings
  receiveSelection: boolean
  searchField: string
  focusedMarkerId?: string
  focusedMarkerName?: string
  focusedCenter?: [number, number]
  zoom: number
  center?: [number, number]
  minZoom?: number
  maxZoom?: number
  clusterEnabled?: boolean
  clusterDistancePx?: number
  hideMarkersOutsideRegion?: boolean
  clusterTiers?: WhaleMap2dClusterTier[]
  markers: WhaleMap2dMarker[]
  flylines: WhaleMap2dFlyline[]
  polylines?: WhaleMap2dPolyline[]
  shapes?: WhaleMap2dShape[]
  militaryPlots?: WhaleMap2dMilitaryPlot[]
  heatPoints?: WhaleMap2dHeatPoint[]
  heatmapRadiusPx?: number
  heatmapBlur?: number
  heatmapOpacity?: number
  heatmapGradient?: string[]
  pathAnimations?: WhaleMap2dPathAnim[]
  elements?: WhaleMap2dElement[]
  hiddenGroups?: string[]
  lockedGroups?: string[]
  cameraPresets?: WhaleMap2dCameraPreset[]
  outline?: WhaleMap2dOutlineConfig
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

export function inferWhaleMapThemeFromPreset(presetId?: string): WhaleMapTheme {
  switch (presetId) {
    case "map-gis-satellite":
      return "satellite"
    case "map-gis":
    case "map-gis-vector":
      return "basic"
    case "map-gis-blackgold":
      return "blackgold"
    case "map-gis-blueblack":
      return "blueblack"
    case "map-gis-grassgreen":
      return "grassgreen"
    case "map-gis-lightblue":
      return "lightblue"
    case "map-gis-darkblue":
    default:
      return "darkblue"
  }
}

export function isOutlineMapPreset(presetId?: string): boolean {
  return (
    presetId === "map-china" ||
    presetId === "map-world" ||
    presetId === "map-world-1" ||
    presetId === "map-world-2" ||
    presetId === "map-usa" ||
    presetId === "map-custom"
  )
}

/** Exact 7 ShanHaiBi GIS tile map presets that enter 鲸地图 edit mode on double-click. */
export const WHALE_MAP2D_TILE_PRESETS = [
  "map-gis-satellite",
  "map-gis",
  "map-gis-blackgold",
  "map-gis-blueblack",
  "map-gis-grassgreen",
  "map-gis-lightblue",
  "map-gis-darkblue",
] as const

/**
 * Strict double-click boundary aligned with ShanHaiBi `3d-1`:
 * only the 7 GIS tile maps enter the 鲸地图 `地图服务层 / 标绘层` edit sidebar.
 * Outline maps (`map-china`, `map-world*`, `map-usa`, `map-custom`) and 3D maps return `false`.
 */
export function isWhaleMap2dTilePreset(presetId?: string): boolean {
  return (
    presetId !== undefined &&
    (WHALE_MAP2D_TILE_PRESETS as readonly string[]).includes(presetId)
  )
}

export function isGisTileMapPreset(presetId?: string): boolean {
  return (
    isWhaleMap2dTilePreset(presetId) ||
    presetId === "map-gis-vector" ||
    presetId === "map-gis-custom"
  )
}

export function createDefaultWhaleMap2dFilter(): WhaleMap2dFilter {
  return {
    enabled: false,
    grayscale: 0,
    invert: 0,
    sepia: 0,
    hueRotate: 0,
    saturate: 100,
    brightness: 100,
    contrast: 100,
  }
}

export function defaultWhaleMapMarkerColor(theme?: WhaleMapTheme): string {
  switch (theme) {
    case "blackgold":
      return "#e8be60"
    case "basic":
      return "#1677ff"
    case "grassgreen":
      return "#34d399"
    case "darkblue":
      return "#00abff"
    case "blueblack":
      return "#70acff"
    case "lightblue":
      return "#148eeb"
    case "satellite":
    default:
      return "#6b9cf6"
  }
}

export function defaultWhaleMapOutlineStyleForTheme(theme?: WhaleMapTheme): {
  baseFillColor: string
  borderColor: string
  outerGlowColor: string
  labelColor: string
} {
  switch (theme) {
    case "blackgold":
      return {
        baseFillColor: "transparent",
        borderColor: "#e8be60",
        outerGlowColor: "#d9a740",
        labelColor: "#f8ecc8",
      }
    case "basic":
      return {
        baseFillColor: "transparent",
        borderColor: "#1677ff",
        outerGlowColor: "#1677ff",
        labelColor: "#1a2638",
      }
    case "satellite":
      return {
        baseFillColor: "transparent",
        borderColor: "#e8f5ff",
        outerGlowColor: "#94d6ff",
        labelColor: "#f8fafc",
      }
    case "blueblack":
      return {
        baseFillColor: "transparent",
        borderColor: "#d6e8ff",
        outerGlowColor: "#70acff",
        labelColor: "#e8f2ff",
      }
    case "grassgreen":
      return {
        baseFillColor: "transparent",
        borderColor: "#ecfff8",
        outerGlowColor: "#6cf2cc",
        labelColor: "#f5fffa",
      }
    case "lightblue":
      return {
        baseFillColor: "transparent",
        borderColor: "#148eeb",
        outerGlowColor: "#148eeb",
        labelColor: "#0f3e62",
      }
    case "darkblue":
    default:
      return {
        baseFillColor: "transparent",
        borderColor: "#00abff",
        outerGlowColor: "#00abff",
        labelColor: "#cde6ff",
      }
  }
}

export function applyWhaleMapThemeSwitch(
  prev: WhaleMap2dConfig,
  nextTheme: WhaleMapTheme,
): WhaleMap2dConfig {
  const prevTheme = prev.theme ?? "darkblue"
  if (prevTheme === nextTheme) return { ...prev, theme: nextTheme }
  const prevStyle = defaultWhaleMapOutlineStyleForTheme(prevTheme)
  const nextStyle = defaultWhaleMapOutlineStyleForTheme(nextTheme)
  const prevMkCol = defaultWhaleMapMarkerColor(prevTheme).toLowerCase()
  const nextMkCol = defaultWhaleMapMarkerColor(nextTheme)
  const isSame = (cur: string | undefined, def: string, legacy: readonly string[]) => {
    const c = (cur ?? "").trim().toLowerCase()
    return !c || c === def.toLowerCase() || legacy.includes(c)
  }
  const nextOutline = prev.outline
    ? {
        ...prev.outline,
        ...(isSame(prev.outline.borderColor, prevStyle.borderColor, ["#4fa0db", "#ffffff66"])
          ? { borderColor: nextStyle.borderColor }
          : {}),
        ...(isSame(prev.outline.outerGlowColor, prevStyle.outerGlowColor, ["#00abff"])
          ? { outerGlowColor: nextStyle.outerGlowColor }
          : {}),
        ...(isSame(prev.outline.labelColor, prevStyle.labelColor, ["#cde6ff", "#e2f1ff", "#0f172a"])
          ? { labelColor: nextStyle.labelColor }
          : {}),
      }
    : undefined
  const nextMarkers = prev.markers.map((m) => {
    const c = (m.color ?? "").trim().toLowerCase()
    if (!c || c === prevMkCol || c === "#6b9cf6" || c === "#38bdf8") {
      return { ...m, color: nextMkCol }
    }
    return m
  })
  return {
    ...prev,
    theme: nextTheme,
    ...(nextOutline ? { outline: nextOutline } : {}),
    markers: nextMarkers,
  }
}

export function createDefaultWhaleMap2dOutline(presetId?: string): WhaleMap2dOutlineConfig {
  const isWorldRelief = presetId === "map-world-1" || presetId === "map-world-2"
  const isGis = isGisTileMapPreset(presetId)
  const gisStyle = isGis
    ? defaultWhaleMapOutlineStyleForTheme(inferWhaleMapThemeFromPreset(presetId))
    : null
  return {
    showBase: true,
    showBreathing: false,
    showHeatmap: false,
    showBars: false,
    showRoutes: false,
    showFlylines: false,
    showMarkers: false,
    colorMode: "adaptive",
    baseFillColor: gisStyle ? gisStyle.baseFillColor : isWorldRelief ? "#00000000" : "#2688eb",
    hoverFillColor: "#38bdf8",
    selectedFillColor: "#f59e0b",
    borderColor: gisStyle ? gisStyle.borderColor : isWorldRelief ? "#ffffff33" : "#4fa0db",
    borderWidth: 1,
    borderStyle: isWorldRelief ? "dotted" : "solid",
    outerBorderColor: "",
    outerBorderWidth: 1.2,
    outerGlowStrength: 1,
    outerGlowColor: gisStyle ? gisStyle.outerGlowColor : "#00abff",
    showShadow: false,
    shadowColor: "#020617aa",
    shadowBlur: 6,
    showLabels: true,
    forceShowLabels: false,
    labelColor: gisStyle
      ? gisStyle.labelColor
      : presetId === "map-world-2"
        ? "#0f172a"
        : "#cde6ff",
    labelSize: 10.5,
    showMinimap: true,
    showTooltip: true,
    showBackButton: true,
    maxDrillDepth: 2,
    backButtonSize: 24,
    backButtonColor: "#ffffff",
    backButtonPosition: "top-left",
    transparentBg: true,
    renderMode: "canvas",
    heatRadius: 32,
    heatBlur: 0.85,
    heatOpacity: 0.82,
    barMaxHeight: 56,
    barWidth: 8,
    barColor: "#38bdf8",
    breathingColor: "#22d3ee",
    breathingRadius: 4.5,
    routeColor: "#22d3ee",
    routeWidth: 2.2,
    routePattern: "arrow",
    flylineColor: "#38bdf8",
    flylineWidth: 1.8,
    flylineCurvature: 0.24,
    flylineSpeed: 1,
    markerColor: "#38bdf8",
    markerSize: 1,
    markerShape: "pin",
    ranges: [],
    data: [],
  }
}

export function createDefaultWhaleMap2dConfig(presetId?: string): WhaleMap2dConfig {
  const scope = inferWhaleMapScopeFromPreset(presetId)
  const theme = inferWhaleMapThemeFromPreset(presetId)
  const isSatellite = presetId === "map-gis-satellite"
  // Compatibility aliases preserved for legacy `map-gis-custom` / `map-flyline` / `map-heatmap` saved boards
  const isCustom = presetId === "map-gis-custom"
  const isWorldRelief = presetId === "map-world-1" || presetId === "map-world-2"
  return {
    version: 2,
    theme,
    imageryProtocol: isCustom ? "url-template" : "default",
    showImagery: !isWorldRelief,
    imageryZIndex: 0,
    imageryMinZoom: 0,
    imageryMaxZoom: 19,
    tiandituLayer: isSatellite ? "img_w" : "vec_w",
    tiandituKey: "",
    wmtsStyle: "default",
    wmtsTileMatrixSet: "w",
    mapboxAccessToken: "",
    mapboxStyleUrl: "mapbox://styles/mapbox/dark-v11",
    customServiceUrl: "",
    wfsUrl: "",
    regionScope: scope,
    projection: isWorldRelief ? "plate-carree" : "web-mercator",
    geoJsonUrl: "",
    geoJsonKeyProp: "name",
    geoJsonClickable: true,
    geoJsonRefreshSec: 0,
    maskMode: "full",
    drillEnabled: true,
    rightClickBack: true,
    drillTrigger: isOutlineMapPreset(presetId) ? "single" : "double",
    drillDurationMs: 500,
    drillPadding: [150, 150, 150, 150],
    adminZIndex: 300,
    adminMinZoom: 0,
    adminMaxZoom: 19,
    showBackButton: true,
    lockCamera: false,
    drillDisabledAdcodes: [],
    regionOverrides: [],
    activeAdcode: scope === "china" ? "100000" : scope,
    backButtonText: "返回上一级",
    enable3dContour: false,
    contourHeightPx: 10,
    contourSideColor: "#0b3b66",
    filter: createDefaultWhaleMap2dFilter(),
    tileOpacity: 1,
    renderResolution: 1,
    basemapVisible: true,
    mvtUrl: "",
    mvtToken: "",
    mvtStyleUrl: "",
    showSouthChinaSea: scope === "china",
    showScaleBar: true,
    windFieldEnabled: false,
    windFieldSpeed: 1.0,
    windFieldColor: "#38bdf8",
    windFieldParticleCount: 140,
    windFieldLineWidth: 1.4,
    windFieldOpacity: 0.78,
    windFieldUvJson: "",
    receiveSelection: true,
    searchField: "name",
    zoom: isWorldRelief
      ? 2.0768
      : scope === "china" || scope === "custom"
        ? 4.65
        : scope === "usa"
          ? 2.2
          : 1.1,
    center: isWorldRelief
      ? [0.0, 0.0]
      : scope === "china" || scope === "custom"
        ? [105.95, 36.75]
        : scope === "usa"
          ? [-118.0, 48.0]
          : [12.0, 18.0],
    minZoom: scope === "china" ? 1.5 : 0.5,
    maxZoom: 18,
    clusterEnabled: false,
    clusterDistancePx: 48,
    hideMarkersOutsideRegion: false,
    clusterTiers: [
      { maxCount: 5, color: "#22d3ee", radius: 14 },
      { maxCount: 20, color: "#f59e0b", radius: 18 },
      { maxCount: 999999, color: "#ef4444", radius: 22 },
    ],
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
    polylines: [],
    shapes: [],
    militaryPlots: [],
    heatPoints: [],
    heatmapRadiusPx: 28,
    heatmapBlur: 0.85,
    heatmapOpacity: 0.82,
    heatmapGradient: [],
    pathAnimations: [],
    elements: [],
    hiddenGroups: [],
    lockedGroups: [],
    cameraPresets: [],
    outline: createDefaultWhaleMap2dOutline(presetId),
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
 * Creates ShanHaiBi's exact initial configuration when a user places one of the 7 GIS tile maps
 * onto the board (matching live `k-1`: centered on China `[105.95, 36.75]` Z4.65 with the single
 * default `多算科技` teardrop pin at Hangzhou `[119.992, 30.2797]`).
 */
export function createShanHaiBiInitialGisConfig(presetId?: string): WhaleMap2dConfig {
  const base = createDefaultWhaleMap2dConfig(presetId)
  const themeColor = defaultWhaleMapMarkerColor(base.theme)
  return {
    ...base,
    center: [105.95, 36.75],
    zoom: 4.65,
    markers: [
      {
        id: "wm-mk-duosuan",
        name: "多算科技",
        lon: 119.992,
        lat: 30.2797,
        value: 98,
        color: themeColor,
        shape: "pin",
        iconUrl: "/kits/map2d/icons/marker-default.webp",
      },
    ],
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
    version: 2,
    theme: parsedEnvelope?.theme ?? base.theme,
    filter: {
      ...(base.filter ?? createDefaultWhaleMap2dFilter()),
      ...parsedEnvelope?.filter,
    },
    outline: {
      ...(base.outline ?? createDefaultWhaleMap2dOutline(layer?.presetId)),
      ...parsedEnvelope?.outline,
      ranges: Array.isArray(parsedEnvelope?.outline?.ranges)
        ? parsedEnvelope.outline.ranges
        : (base.outline?.ranges ?? []),
      data: Array.isArray(parsedEnvelope?.outline?.data)
        ? parsedEnvelope.outline.data
        : (base.outline?.data ?? []),
    },
    markers: Array.isArray(parsedEnvelope?.markers) ? parsedEnvelope.markers : base.markers,
    flylines: Array.isArray(parsedEnvelope?.flylines) ? parsedEnvelope.flylines : base.flylines,
    polylines: Array.isArray(parsedEnvelope?.polylines) ? parsedEnvelope.polylines : (base.polylines ?? []),
    shapes: Array.isArray(parsedEnvelope?.shapes) ? parsedEnvelope.shapes : (base.shapes ?? []),
    militaryPlots: Array.isArray(parsedEnvelope?.militaryPlots) ? parsedEnvelope.militaryPlots : (base.militaryPlots ?? []),
    heatPoints: Array.isArray(parsedEnvelope?.heatPoints) ? parsedEnvelope.heatPoints : (base.heatPoints ?? []),
    pathAnimations: Array.isArray(parsedEnvelope?.pathAnimations) ? parsedEnvelope.pathAnimations : (base.pathAnimations ?? []),
    elements: Array.isArray(parsedEnvelope?.elements) ? parsedEnvelope.elements : (base.elements ?? []),
    hiddenGroups: Array.isArray(parsedEnvelope?.hiddenGroups) ? parsedEnvelope.hiddenGroups.map(String) : [],
    lockedGroups: Array.isArray(parsedEnvelope?.lockedGroups) ? parsedEnvelope.lockedGroups.map(String) : [],
    drillDisabledAdcodes: Array.isArray(parsedEnvelope?.drillDisabledAdcodes)
      ? parsedEnvelope.drillDisabledAdcodes.map(String)
      : [],
    regionOverrides: Array.isArray(parsedEnvelope?.regionOverrides)
      ? parsedEnvelope.regionOverrides
      : [],
    heatmapGradient: Array.isArray(parsedEnvelope?.heatmapGradient)
      ? parsedEnvelope.heatmapGradient.map(String)
      : [],
    cameraPresets: Array.isArray(parsedEnvelope?.cameraPresets) ? parsedEnvelope.cameraPresets : (base.cameraPresets ?? []),
    clusterTiers: Array.isArray(parsedEnvelope?.clusterTiers) ? parsedEnvelope.clusterTiers : (base.clusterTiers ?? []),
    measure: {
      ...base.measure,
      ...parsedEnvelope?.measure,
      points: Array.isArray(parsedEnvelope?.measure?.points)
        ? parsedEnvelope.measure.points
        : base.measure.points,
    },
  }

  // Self-heal legacy saved world/usa/custom configs poisoned with China's default activeAdcode.
  if (
    merged.regionScope !== "china" &&
    (!merged.activeAdcode || merged.activeAdcode === "100000")
  ) {
    merged.activeAdcode = merged.regionScope
    merged.activeAdcodeName = undefined
  }
  if (
    (layer?.presetId === "map-world-1" || layer?.presetId === "map-world-2") &&
    !parsedEnvelope?.projection
  ) {
    merged.projection = "plate-carree"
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
    ...(typeof nextConfig.drillEnabled === "boolean"
      ? { mapDrillEnabled: nextConfig.drillEnabled }
      : {}),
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
 * Exact Web Mercator / Plate Carrée unprojection matching `engine-rs/crates/map2d/src/proj.rs`.
 */
export function unprojectWhaleMapCameraToLonLat(
  localX: number,
  localY: number,
  width: number,
  height: number,
  camera: { lon: number; lat: number; zoom: number },
  projection: WhaleMapProjectionMode = "web-mercator",
): [number, number] {
  const maxMercLat = 85.05112878
  const world = 256 * Math.pow(2, Math.max(0.5, Math.min(20, camera.zoom)))
  const cx = Math.max(0, Math.min(1, (camera.lon + 180) / 360))
  const cy =
    projection === "plate-carree"
      ? Math.max(0, Math.min(1, (90 - Math.max(-90, Math.min(90, camera.lat))) / 180))
      : (() => {
          const rad = (Math.max(-maxMercLat, Math.min(maxMercLat, camera.lat)) * Math.PI) / 180
          return Math.max(0, Math.min(1, (1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) * 0.5))
        })()
  const yScale = projection === "plate-carree" ? 0.5 : 1.0
  const nx = Math.max(0, Math.min(1, cx + (localX - width * 0.5) / world))
  const ny = Math.max(0, Math.min(1, cy + (localY - height * 0.5) / (world * yScale)))
  const lon = nx * 360 - 180
  const lat =
    projection === "plate-carree"
      ? Math.max(-90, Math.min(90, 90 - ny * 180))
      : Math.max(
          -maxMercLat,
          Math.min(maxMercLat, (Math.atan(Math.sinh(Math.PI * (1 - 2 * ny))) * 180) / Math.PI),
        )
  return [Number(lon.toFixed(5)), Number(lat.toFixed(5))]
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

  const rawSrcSelMode = String(src.widgetConfig?.selectionMode ?? kitOpts["selection-mode"] ?? "all").toLowerCase()
  const srcSelTargets = (src.widgetConfig?.selectionElements ?? (Array.isArray(kitOpts["selection-elements"]) ? kitOpts["selection-elements"].map(String) : []))
  const srcAllowsTarget = (targetId: string): boolean => {
    if (rawSrcSelMode === "whitelist" || rawSrcSelMode === "include") {
      return srcSelTargets.includes(targetId)
    }
    if (rawSrcSelMode === "blacklist" || rawSrcSelMode === "exclude") {
      return !srcSelTargets.includes(targetId)
    }
    return true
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
    if (!srcAllowsTarget(layer.id)) continue
    const targetSelMode = String(layer.widgetConfig?.selectionMode ?? "all").toLowerCase()
    const targetSelSources = layer.widgetConfig?.selectionElements ?? []
    if ((targetSelMode === "whitelist" || targetSelMode === "include") && src.id && !targetSelSources.includes(src.id)) {
      continue
    }
    if ((targetSelMode === "blacklist" || targetSelMode === "exclude") && src.id && targetSelSources.includes(src.id)) {
      continue
    }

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

/**
 * Builds the ShanHaiBi v4.7.14 3-node group panel for `世界地图一` (dark shaded relief) and
 * `世界地图二` (light shaded relief):
 * - Group panel (`2560×1080`, centered on `1920×1080` board)
 * - Bottom `背景` (`media-video`, `2560×1080`, `resources/深色世界地图.w.dv` / `resources/浅色世界地图.w_1.dv`,
 *   backed by local `2560×1080` relief WebP + pure-Rust real-time drifting volumetric clouds/shadows/shimmer)
 * - Top `世界地图` (`map-world-1` / `map-world-2`, `1440×1080` centered, dotted country borders)
 */
export function buildWorldReliefGroupLayers(
  presetId: "map-world-1" | "map-world-2",
  baseId: string,
  options?: {
    center?: [number, number, number]
    toWorldSize?: (widthPx: number, heightPx: number) => [number, number, number]
  },
): EditableLayer[] {
  const isDark = presetId === "map-world-1"
  const groupId = `${baseId}-group`
  const bgId = `${baseId}-bg`
  const mapId = `${baseId}-outline`
  const label = isDark ? "世界地图一" : "世界地图二"
  const videoFileName = isDark ? "深色世界地图.w.dv" : "浅色世界地图.w_1.dv"
  const videoSrc = `resources/${videoFileName}`
  const center: [number, number, number] = options?.center ? [...options.center] : [0, 0, 0]
  const sizeOf = (w: number, h: number): [number, number, number] =>
    options?.toWorldSize ? options.toWorldSize(w, h) : [w, 1, h]
  const fullSize = sizeOf(2560, 1080)
  const mapSize = sizeOf(1440, 1080)

  const outlineCfg = createDefaultWhaleMap2dConfig(presetId)
  outlineCfg.showImagery = false
  outlineCfg.projection = "plate-carree"
  outlineCfg.activeAdcode = "world"
  outlineCfg.center = [0.0, 0.0]
  outlineCfg.zoom = 2.0768
  outlineCfg.outline = {
    ...createDefaultWhaleMap2dOutline(presetId),
    transparentBg: true,
    showBreathing: false,
    baseFillColor: "#00000000",
    borderColor: isDark ? "#ffffff33" : "#0f172a44",
    borderStyle: "dotted",
    labelColor: isDark ? "#e2f1ff" : "#0f172a",
  }

  return [
    {
      id: groupId,
      name: label,
      category: "suite",
      presetId: "board-group-panel",
      center: [...center],
      size: fullSize,
      color: [0, 0, 0],
      kit: {
        templateId: "local:board-group-panel",
        widgetType: "widget.group.panel",
        sourceUid: groupId,
        source: { uid: groupId, name: label, type: "widget.group.panel", options: {} },
        transparentBg: true,
      },
    },
    {
      id: bgId,
      name: "背景",
      parentId: groupId,
      category: "media",
      presetId: "media-video",
      center: [...center],
      size: fullSize,
      color: isDark ? [0.1, 0.14, 0.2] : [0.88, 0.91, 0.95],
      media: {
        ...defaultMediaState("video", [videoSrc]),
        srcNames: [videoFileName],
        objectFit: "stretch",
        autoplay: true,
        loop: true,
        loopStart: 0,
        playbackRate: 1,
        muted: true,
        hideControls: true,
        transparentBlack: false,
        preload: true,
        playMode: "pauseResume",
      },
      widgetConfig: {
        content: videoSrc,
      },
    },
    {
      id: mapId,
      name: "世界地图",
      parentId: groupId,
      category: "map",
      presetId,
      center: [...center],
      size: mapSize,
      color: [0.14, 0.52, 0.76],
      widgetConfig: writeWhaleMap2dConfigPatch(undefined, outlineCfg),
    },
  ]
}

/**
 * Builds the canonical same-origin tile endpoint URL for a map config and tile `(z, x, y)`.
 */
export function buildWhaleMap2dTileUrl(
  cfg: Pick<
    WhaleMap2dConfig,
    | "theme"
    | "imageryProtocol"
    | "tiandituLayer"
    | "tiandituKey"
    | "wmtsStyle"
    | "wmtsTileMatrixSet"
    | "mapboxAccessToken"
    | "mapboxStyleUrl"
    | "customServiceUrl"
  >,
  z: number,
  x: number,
  y: number,
): string {
  if (cfg.imageryProtocol === "default") {
    return `/api/map2d/tile/${cfg.theme ?? "darkblue"}/${z}/${x}/${y}`
  }
  const expanded = buildWhaleMapImageryServiceUrl(cfg)
    .replaceAll("{z}", String(z))
    .replaceAll("{x}", String(x))
    .replaceAll("{y}", String(y))
  if (!expanded) {
    return `/api/map2d/tile/${cfg.theme ?? "darkblue"}/${z}/${x}/${y}`
  }
  return expanded.startsWith("/")
    ? expanded
    : `/api/map2d/tile-proxy?url=${encodeURIComponent(expanded)}`
}

export type Map2dDrillTracker = {
  /** Tracks a `drillChanged` transition and returns the event name to dispatch (or `null` if suppressed after `backClicked`). */
  onDrillChanged(layerId: string, nextDepth: number): "map-drill-down" | "map-drill-up" | null
  /** Marks that `backClicked` already emitted `"map-drill-up"` so the immediately-following `drillChanged` does not double-emit. */
  onBackClicked(layerId: string): "map-drill-up"
  /**
   * Arms the tracker on `backClicked` so the immediately-following `drillChanged` (which carries
   * full `adcode`, `name`, and `depth` from Rust's `drill_back`) is forced to classify as
   * `"map-drill-up"` even on an unseeded/reloaded tracker, without emitting a premature event
   * missing `name`/`depth`.
   */
  armBackDrillUp(layerId: string): void
}

/**
 * Stateful per-layer drill-depth tracker ensuring `depth 2 -> 1` always classifies as `"map-drill-up"`
 * (never `"map-drill-down"`) and suppressing duplicate emits when `backClicked` precedes `drillChanged`.
 */
export function createMap2dDrillTracker(): Map2dDrillTracker {
  const prevDepthByLayer = new Map<string, number>()
  const suppressNextUp = new Set<string>()
  const forceNextUp = new Set<string>()
  return {
    onDrillChanged(layerId, nextDepth) {
      const prevDepth = prevDepthByLayer.get(layerId) ?? 0
      const safeNext = Number.isFinite(nextDepth) ? nextDepth : 0
      prevDepthByLayer.set(layerId, safeNext)
      if (suppressNextUp.delete(layerId)) {
        forceNextUp.delete(layerId)
        return null
      }
      if (forceNextUp.delete(layerId)) {
        return "map-drill-up"
      }
      const isUp = safeNext === 0 || safeNext < prevDepth
      return isUp ? "map-drill-up" : "map-drill-down"
    },
    onBackClicked(layerId) {
      forceNextUp.delete(layerId)
      suppressNextUp.add(layerId)
      return "map-drill-up"
    },
    armBackDrillUp(layerId) {
      suppressNextUp.delete(layerId)
      forceNextUp.add(layerId)
    },
  }
}

/**
 * Total static China administrative nodes in `chinaAdminCatalog.ts` (34 provinces + 498 cities/districts).
 * Kept here so outer inspector telemetry computes `子组件数` without statically importing `chinaAdminCatalog.ts`.
 */
export const CHINA_ADMIN_TOTAL_NODE_COUNT = 532

export type DynamicDistrictNode = {
  adcode: string
  name: string
  pos?: readonly [number, number]
}

export function countLoadedDistricts(
  loadedDistrictsByCity: Record<string, readonly DynamicDistrictNode[]>,
): number {
  let count = 0
  for (const list of Object.values(loadedDistrictsByCity)) {
    count += list.length
  }
  return count
}

/** Computes the footer `子组件数`, including dynamically loaded level-3 district rows. */
export function computeLayerTreeChildCount(params: {
  cfg: WhaleMap2dConfig
  adminTotal: number
  loadedDistrictsByCity: Record<string, readonly DynamicDistrictNode[]>
}): number {
  const circles = (params.cfg.shapes ?? []).filter((s) => s.kind === "circle")
  const polygons = (params.cfg.shapes ?? []).filter((s) => s.kind === "polygon")
  const weatherActiveCount =
    (params.cfg.weatherHeatmap?.enabled ? 1 : 0) +
    (params.cfg.weatherWave?.enabled ? 1 : 0) +
    (params.cfg.weatherIsoline?.enabled ? 1 : 0)
  return (
    9 +
    weatherActiveCount +
    params.adminTotal +
    countLoadedDistricts(params.loadedDistrictsByCity) +
    params.cfg.markers.length +
    params.cfg.flylines.length +
    (params.cfg.polylines?.length ?? 0) +
    circles.length +
    polygons.length +
    (params.cfg.militaryPlots?.length ?? 0) +
    (params.cfg.pathAnimations?.length ?? 0) +
    (params.cfg.elements?.length ?? 0)
  )
}

/** Returns whether a GIS tile theme renders over ArcGIS satellite terrain imagery in ShanHaiBi. */
export function isSatelliteBackedWhaleTheme(theme?: WhaleMapTheme): boolean {
  return (
    theme === "satellite" ||
    theme === "blackgold" ||
    theme === "blueblack" ||
    theme === "grassgreen"
  )
}

/** Returns ShanHaiBi's canonical imagery node name for the given GIS map configuration. */
export function getWhaleMapImageryLayerLabel(
  cfg: Pick<WhaleMap2dConfig, "theme" | "imageryProtocol">,
): string {
  if (cfg.imageryProtocol === "arcgis" || (cfg.imageryProtocol === "default" && isSatelliteBackedWhaleTheme(cfg.theme))) {
    return "ArcGis卫星影像"
  }
  return "Mapbox矢量影像"
}

/** Resolves header label & version badge for any WhaleMap2d sub-target without importing heavy inspector UI. */
export function resolveWhaleMap2dTargetMeta(
  selectedTarget: Map2dSelectedTarget,
  markers: readonly { id: string; name: string }[] = [],
  opts?: {
    theme?: WhaleMapTheme
    imageryProtocol?: WhaleMapImageryProtocol
    elements?: readonly { id: string; name: string }[]
  },
): { label: string; kindTag: string } {
  const targetId = selectedTarget && "id" in selectedTarget ? selectedTarget.id : undefined
  const selectedMarker =
    selectedTarget?.kind === "marker" && targetId
      ? markers.find((m) => m.id === targetId) ?? null
      : null
  const selectedElement =
    selectedTarget?.kind === "element" && targetId
      ? (opts?.elements ?? []).find((e) => e.id === targetId) ?? null
      : null
  const imageryLabel = opts?.theme || opts?.imageryProtocol
    ? getWhaleMapImageryLayerLabel({
        theme: opts.theme,
        imageryProtocol: opts.imageryProtocol ?? "default",
      })
    : "Mapbox矢量影像"
  switch (selectedTarget?.kind ?? "scene") {
    case "scene":
      return { label: "场景", kindTag: "场景 | v4.7.14" }
    case "service-root":
      return { label: "地图服务层", kindTag: "分组 | v4.7.14" }
    case "plot-root":
      return { label: "标绘层", kindTag: "分组 | v4.7.14" }
    case "imagery":
      return { label: imageryLabel, kindTag: `${imageryLabel} | v4.7.14` }
    case "admin-root":
      return { label: "中国各省市轮廓", kindTag: "geojson图层 | v4.7.14" }
    case "admin-region":
      return {
        label: selectedTarget?.kind === "admin-region" ? selectedTarget.name : "行政区划",
        kindTag: "地区 | v4.7.14",
      }
    case "world-outline":
      return { label: "世界各国轮廓", kindTag: "geojson图层 | v4.7.14" }
    case "usa-outline":
      return { label: "美国各州轮廓", kindTag: "geojson图层 | v4.7.14" }
    case "custom-geojson":
      return { label: "自定义GeoJSON", kindTag: "geojson图层 | v4.7.14" }
    case "mvt":
      return { label: "MVT矢量瓦片", kindTag: "矢量瓦片 | v4.7.14" }
    case "wfs":
      return { label: "WFS要素", kindTag: "WFS要素 | v4.7.14" }
    case "basemap":
      return { label: "底图", kindTag: "底图 | v4.7.14" }
    case "wind-field":
      return { label: "风场", kindTag: "气象风场 | v4.7.14" }
    case "weather-heatmap":
      return { label: "气象热力图", kindTag: "气象热力图 | v4.7.14" }
    case "weather-wave":
      return { label: "波浪", kindTag: "气象波浪 | v4.7.14" }
    case "weather-isoline":
      return { label: "等值线", kindTag: "气象等值线 | v4.7.14" }
    case "markers":
      return { label: "基础标记组", kindTag: "标记层 | v4.7.14" }
    case "marker":
      return {
        label: selectedMarker?.name || "标记",
        kindTag: "自由标记 | v4.7.14",
      }
    case "flylines":
      return { label: "基础飞线组", kindTag: "飞线层 | v4.7.14" }
    case "flyline":
      return { label: "飞线", kindTag: "自由飞线 | v4.7.14" }
    case "polylines":
      return { label: "基础线段组", kindTag: "线段层 | v4.7.14" }
    case "polyline":
      return { label: "线段", kindTag: "自由线段 | v4.7.14" }
    case "circles":
      return { label: "圆形组", kindTag: "图形层 | v4.7.14" }
    case "circle":
      return { label: "圆形", kindTag: "圆形 | v4.7.14" }
    case "polygons":
      return { label: "多边形组", kindTag: "图形层 | v4.7.14" }
    case "polygon":
      return { label: "多边形", kindTag: "多边形 | v4.7.14" }
    case "military-plots":
      return { label: "军事标记组", kindTag: "军事标记 | v4.7.14" }
    case "military-plot":
      return { label: "军事标记", kindTag: "军事标记 | v4.7.14" }
    case "heatmap":
      return { label: "热力图", kindTag: "热力层 | v4.7.14" }
    case "measure":
      return { label: "测绘", kindTag: "空间测绘 | v4.7.14" }
    case "path-anims":
      return { label: "路径动画", kindTag: "动效层 | v4.7.14" }
    case "path-anim":
      return { label: "路径动画项", kindTag: "路径动画 | v4.7.14" }
    case "elements":
      return { label: "元素层", kindTag: "元素层 | v4.7.14" }
    case "element":
      return {
        label: selectedElement?.name || "默认元素",
        kindTag: "默认元素 | v4.7.14",
      }
  }
}

export type Map2dDataHydrationSource = {
  id: string
  name: string
  sampleJson?: string
  tables?: ReadonlyArray<{
    id?: string
    name?: string
    rows?: ReadonlyArray<Record<string, unknown>>
  }>
}

export type Map2dDataHydrationTable = {
  id: string
  name?: string
  rows: ReadonlyArray<Record<string, unknown>>
}

export type Map2dDataHydrationLinkageSelection = {
  sourceLayerId?: string
  categoryField?: string
  categoryValue: string
}

export type Map2dDataHydrationContext = {
  dataSources?: ReadonlyArray<Map2dDataHydrationSource>
  resolvedTablesBySourceId?: ReadonlyMap<string, ReadonlyArray<Map2dDataHydrationTable>>
  linkageSelections?: ReadonlyArray<Map2dDataHydrationLinkageSelection>
  conditionContext?: KitConditionContext
}

function parseFieldBindingRef(raw?: string): { sourceOrTable?: string; field: string } | null {
  const trimmed = raw?.trim()
  if (!trimmed) return null
  const dot = trimmed.indexOf(".")
  if (dot > 0 && dot < trimmed.length - 1) {
    return {
      sourceOrTable: trimmed.slice(0, dot).trim(),
      field: trimmed.slice(dot + 1).trim(),
    }
  }
  return { field: trimmed }
}

function collectMap2dSourceRows(
  ctx: Map2dDataHydrationContext,
  preferredSourceName?: string,
): Record<string, unknown>[] {
  const sources = ctx.dataSources ?? []
  if (sources.length === 0) return []
  const ordered = preferredSourceName
    ? [
        ...sources.filter((s) => s.name === preferredSourceName || s.id === preferredSourceName),
        ...sources.filter((s) => s.name !== preferredSourceName && s.id !== preferredSourceName),
      ]
    : sources

  for (const ds of ordered) {
    const resolved = ctx.resolvedTablesBySourceId?.get(ds.id)
    if (resolved && resolved.length > 0) {
      const target =
        (preferredSourceName
          ? resolved.find((t) => t.name === preferredSourceName || t.id === preferredSourceName)
          : undefined) ?? resolved[0]
      if (target && target.rows.length > 0) {
        return target.rows.filter(
          (r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && !Array.isArray(r),
        )
      }
    }
    const inlineTable = ds.tables?.[0]
    if (inlineTable?.rows && inlineTable.rows.length > 0) {
      return inlineTable.rows.filter(
        (r): r is Record<string, unknown> => Boolean(r) && typeof r === "object" && !Array.isArray(r),
      )
    }
    if (ds.sampleJson) {
      try {
        const parsed: unknown = JSON.parse(ds.sampleJson)
        if (Array.isArray(parsed)) {
          const valid = parsed.filter(
            (r): r is Record<string, unknown> =>
              Boolean(r) && typeof r === "object" && !Array.isArray(r),
          )
          if (valid.length > 0) return valid
        }
      } catch {
        // ignore malformed sampleJson
      }
    }
  }
  return []
}

function readRowCell(row: Record<string, unknown>, rawRef?: string): unknown {
  const parsed = parseFieldBindingRef(rawRef)
  if (!parsed) return undefined
  if (parsed.field in row) return row[parsed.field]
  if (rawRef && rawRef.trim() in row) return row[rawRef.trim()]
  return undefined
}

function toFiniteNumber(val: unknown): number | null {
  if (typeof val === "number" && Number.isFinite(val)) return val
  if (typeof val === "string" && val.trim() !== "") {
    const n = Number(val.trim())
    if (Number.isFinite(n)) return n
  }
  return null
}

function parseLonLatPair(val: unknown): [number, number] | null {
  if (Array.isArray(val) && val.length >= 2) {
    const lon = toFiniteNumber(val[0])
    const lat = toFiniteNumber(val[1])
    if (lon !== null && lat !== null) return [lon, lat]
  }
  if (val && typeof val === "object" && !Array.isArray(val)) {
    const rec = val as Record<string, unknown>
    const lon = toFiniteNumber(rec.lon ?? rec.lng ?? rec.longitude ?? rec.x)
    const lat = toFiniteNumber(rec.lat ?? rec.latitude ?? rec.y)
    if (lon !== null && lat !== null) return [lon, lat]
  }
  if (typeof val === "string") {
    const trimmed = val.trim()
    if (!trimmed) return null
    if (trimmed.startsWith("[")) {
      try {
        return parseLonLatPair(JSON.parse(trimmed))
      } catch {
        return null
      }
    }
    const parts = trimmed.split(/[\s,，]+/).filter(Boolean)
    if (parts.length >= 2) {
      const lon = toFiniteNumber(parts[0])
      const lat = toFiniteNumber(parts[1])
      if (lon !== null && lat !== null) return [lon, lat]
    }
  }
  return null
}

function parseLonLatList(val: unknown): [number, number][] {
  if (Array.isArray(val)) {
    const pts: [number, number][] = []
    for (const item of val) {
      const p = parseLonLatPair(item)
      if (p) pts.push(p)
    }
    return pts
  }
  if (typeof val === "string") {
    const trimmed = val.trim()
    if (!trimmed) return []
    if (trimmed.startsWith("[")) {
      try {
        return parseLonLatList(JSON.parse(trimmed))
      } catch {
        return []
      }
    }
    const segs = trimmed.split(/[;|]+/).filter(Boolean)
    const pts: [number, number][] = []
    for (const seg of segs) {
      const p = parseLonLatPair(seg)
      if (p) pts.push(p)
    }
    return pts
  }
  return []
}

function applyMap2dRowFilter(
  rows: Record<string, unknown>[],
  widgetConfig: WidgetConfig | undefined,
  linkageSelections?: ReadonlyArray<Map2dDataHydrationLinkageSelection>,
  conditionContext?: KitConditionContext,
): Record<string, unknown>[] {
  let out = rows
  if (widgetConfig?.linkageIn && linkageSelections && linkageSelections.length > 0) {
    const needles = linkageSelections
      .map((s) => s.categoryValue?.trim())
      .filter((v): v is string => Boolean(v))
    if (needles.length > 0) {
      const linkField = parseFieldBindingRef(widgetConfig.linkageField)?.field
      const matched = out.filter((row) => {
        if (linkField && linkField in row) {
          const s = row[linkField] == null ? "" : String(row[linkField])
          return needles.some((needle) => s === needle || s.includes(needle))
        }
        return linkageSelections.some((sel) => {
          const field = sel.categoryField?.trim()
          if (field && Object.prototype.hasOwnProperty.call(row, field)) {
            const s = row[field] == null ? "" : String(row[field])
            return s === sel.categoryValue || s.includes(sel.categoryValue)
          }
          return false
        })
      })
      if (matched.length > 0) out = matched
    }
  }

  const filterEnabled =
    widgetConfig?.dataFilterEnabled !== undefined
      ? Boolean(widgetConfig.dataFilterEnabled)
      : (widgetConfig?.dataFilterMode ?? "no-condition") !== "no-condition"
  if (!filterEnabled) return out

  const mode = widgetConfig?.dataFilterMode ?? "no-condition"
  if (mode === "data-row") {
    const idx = Math.max(1, Math.round(widgetConfig?.dataFilterRowNum ?? 1)) - 1
    return idx < out.length ? [out[idx]!] : []
  }
  if (mode === "data-rows") {
    const start = Math.max(1, Math.round(widgetConfig?.dataFilterStartRowNum ?? 1)) - 1
    const count = Math.max(1, Math.round(widgetConfig?.dataFilterRowsCount ?? out.length))
    return out.slice(start, start + count)
  }
  if (mode === "data-condition") {
    const condId = widgetConfig?.dataFilterConditionId?.trim()
    if (condId && conditionContext) {
      const cond = conditionContext.conditions.find((c) => c.id === condId)
      if (cond) {
        return filterConditionRows(
          out.map((r) => ({ ...r })),
          cond,
          conditionContext,
        )
      }
    }
    return out
  }
  if (mode === "direct-judge" && widgetConfig?.dataFilterField) {
    const field = parseFieldBindingRef(widgetConfig.dataFilterField)?.field ?? widgetConfig.dataFilterField
    const op = widgetConfig.dataFilterOperator ?? "eq"
    const target = widgetConfig.dataFilterValue ?? ""
    const targetNum = toFiniteNumber(target)
    return out.filter((row) => {
      const raw = row[field]
      const rawStr = raw == null ? "" : String(raw)
      const rawNum = toFiniteNumber(raw)
      switch (op) {
        case "eq":
        case "=":
        case "==":
          return rawNum !== null && targetNum !== null ? rawNum === targetNum : rawStr === target
        case "ne":
        case "!=":
          return rawNum !== null && targetNum !== null ? rawNum !== targetNum : rawStr !== target
        case "gt":
        case ">":
          return rawNum !== null && targetNum !== null && rawNum > targetNum
        case "gte":
        case ">=":
          return rawNum !== null && targetNum !== null && rawNum >= targetNum
        case "lt":
        case "<":
          return rawNum !== null && targetNum !== null && rawNum < targetNum
        case "lte":
        case "<=":
          return rawNum !== null && targetNum !== null && rawNum <= targetNum
        case "contains":
          return rawStr.includes(target)
        case "not-contains":
          return !rawStr.includes(target)
        case "empty":
          return rawStr.trim() === ""
        case "not-empty":
          return rawStr.trim() !== ""
        default:
          return true
      }
    })
  }
  return out
}

/**
 * Hydrates a 2D map layer's runtime `WhaleMap2dConfig` from `cfg.dataBindings` against live project
 * `dataSources` & `resolvedTablesBySourceId` (Editor, Preview & Publish parity).
 * Returns the original `layer` reference untouched when no field bindings are active or no rows resolve.
 */
export function hydrateWhaleMap2dLayerData(
  layer: EditableLayer,
  ctx: Map2dDataHydrationContext,
): EditableLayer {
  if (layer.category !== "map") return layer
  const cfg = readWhaleMap2dConfig(layer)
  const b = cfg.dataBindings
  if (!b) return layer
  const boundStrings = Object.values(b).filter(
    (v): v is string => typeof v === "string" && v.trim().length > 0,
  )
  if (boundStrings.length === 0) return layer

  const firstRef = boundStrings
    .map((v) => parseFieldBindingRef(v))
    .find((r) => Boolean(r?.sourceOrTable))
  const rawRows = collectMap2dSourceRows(ctx, firstRef?.sourceOrTable)
  if (rawRows.length === 0) return layer
  const rows = applyMap2dRowFilter(rawRows, layer.widgetConfig, ctx.linkageSelections, ctx.conditionContext)

  let mutated = false
  let nextCfg: WhaleMap2dConfig = cfg

  // 1. Outline / Choropleth base region data — pick field strictly matching current drill depth!
  const activeAdcode = String(cfg.activeAdcode ?? "100000").trim()
  const drillDepth =
    !activeAdcode || activeAdcode === "100000"
      ? 0
      : activeAdcode.endsWith("0000")
        ? 1
        : activeAdcode.endsWith("00")
          ? 2
          : 3
  const levelLocField =
    drillDepth === 0
      ? b.baseProvinceField || b.baseCityField || b.baseDistrictField
      : drillDepth === 1
        ? b.baseCityField || b.baseDistrictField || b.baseProvinceField
        : b.baseDistrictField || b.baseCityField || b.baseProvinceField
  const regionLocField =
    levelLocField ||
    b.geoLocationField ||
    b.barLocationField ||
    b.breathingLocationField
  const regionValField =
    b.baseValueField || b.geoValueField || b.barValueField || b.breathingValueField
  if (regionLocField || regionValField) {
    const nextData: WhaleMap2dOutlineDatum[] = []
    for (const row of rows) {
      const rawLoc =
        readRowCell(row, levelLocField) ??
        readRowCell(row, b.geoLocationField) ??
        readRowCell(row, b.barLocationField) ??
        readRowCell(row, b.breathingLocationField)
      const lonLat = parseLonLatPair(rawLoc)
      const name = String(
        readRowCell(row, b.breathingNameField) ?? (lonLat ? "" : (rawLoc ?? "")),
      ).trim()
      if (!name && !lonLat) continue
      const val = toFiniteNumber(readRowCell(row, regionValField)) ?? 0
      const adcodeMatch = /^\d{6}$/.test(name) ? name : undefined
      nextData.push({
        name: name || (lonLat ? `${lonLat[0].toFixed(2)},${lonLat[1].toFixed(2)}` : ""),
        ...(adcodeMatch ? { adcode: adcodeMatch } : {}),
        ...(lonLat ? { lonLat } : {}),
        value: val,
      })
    }
    if (nextData.length > 0) {
      nextCfg = {
        ...nextCfg,
        outline: {
          ...(nextCfg.outline ?? createDefaultWhaleMap2dOutline(layer.presetId)),
          data: nextData,
        },
      }
      mutated = true
    }
  }

  // 2. Markers (`标记层字段` / GIS `标记点数据字段`)
  const mkLocField = b.markerLonLatField || b.markerLocationField
  if (mkLocField) {
    const nextMarkers: WhaleMap2dMarker[] = []
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!
      const pair = parseLonLatPair(readRowCell(row, mkLocField))
      if (!pair) continue
      const name = String(readRowCell(row, b.markerNameField) ?? `点位 ${i + 1}`).trim()
      const val = toFiniteNumber(readRowCell(row, b.baseValueField ?? b.geoValueField))
      nextMarkers.push({
        id: `data-mk-${i + 1}`,
        name,
        lon: pair[0],
        lat: pair[1],
        ...(val !== null ? { value: val } : {}),
      })
    }
    if (nextMarkers.length > 0) {
      nextCfg = { ...nextCfg, markers: nextMarkers }
      mutated = true
    }
  }

  // 3. Flylines (`飞线层字段` / GIS `飞线数据字段`)
  if (b.flylineFromField && b.flylineToField) {
    const nextFlylines: WhaleMap2dFlyline[] = []
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!
      const from = parseLonLatPair(readRowCell(row, b.flylineFromField))
      const to = parseLonLatPair(readRowCell(row, b.flylineToField))
      if (!from || !to) continue
      const name = String(readRowCell(row, b.flylineNameField) ?? `飞线 ${i + 1}`).trim()
      nextFlylines.push({
        id: `data-fl-${i + 1}`,
        name,
        from,
        to,
      })
    }
    if (nextFlylines.length > 0) {
      nextCfg = { ...nextCfg, flylines: nextFlylines }
      mutated = true
    }
  }

  // 4. Routes / Polylines (`路线层字段` / GIS `线段数据字段`)
  const plField = b.polylinePointsField || b.routeLocationField
  if (plField) {
    const nextPolylines: WhaleMap2dPolyline[] = []
    const seqPoints: [number, number][] = []
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!
      const cell = readRowCell(row, plField)
      const list = parseLonLatList(cell)
      if (list.length >= 2) {
        const name = String(readRowCell(row, b.polylineNameField) ?? `路线 ${i + 1}`).trim()
        nextPolylines.push({ id: `data-pl-${i + 1}`, name, points: list })
      } else {
        const single = parseLonLatPair(cell)
        if (single) seqPoints.push(single)
      }
    }
    if (nextPolylines.length === 0 && seqPoints.length >= 2) {
      nextPolylines.push({
        id: "data-pl-1",
        name: String(readRowCell(rows[0]!, b.polylineNameField) ?? "数据路线").trim() || "数据路线",
        points: seqPoints,
      })
    }
    if (nextPolylines.length > 0) {
      nextCfg = { ...nextCfg, polylines: nextPolylines }
      mutated = true
    }
  }

  // 5. Heatmap points (`热力层字段` / GIS `热力与气象数据字段`)
  if (b.heatLocationField) {
    const nextHeat: WhaleMap2dHeatPoint[] = []
    for (const row of rows) {
      const pair = parseLonLatPair(readRowCell(row, b.heatLocationField))
      if (!pair) continue
      const value = toFiniteNumber(readRowCell(row, b.heatValueField)) ?? 1
      nextHeat.push({ lon: pair[0], lat: pair[1], value })
    }
    if (nextHeat.length > 0) {
      nextCfg = { ...nextCfg, heatPoints: nextHeat }
      mutated = true
    }
  }

  if (!mutated) return layer
  return {
    ...layer,
    widgetConfig: writeWhaleMap2dConfigPatch(layer.widgetConfig, nextCfg),
  }
}
