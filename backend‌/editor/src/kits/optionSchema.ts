/** Kit option schema registry with inheritance resolution, piece options, and weather cities. */

import rawOptionData from "./data/kitOptionDefinitions.json"
import rawPieceData from "./data/kitPieceOptionDefinitions.json"
import rawWeatherCities from "./data/kitWeatherCities.json"
export { kitGroupLockState, kitGroupStatusKey, kitPieceAt } from "./runtime"
import type {
  KitOptionChoice,
  KitOptionDefinition,
  KitVisibleWhen,
  KitVisibleWhenClause,
} from "./types"
import type { TwinNodeKind } from "@/lib/twinSceneTypes"
import { resolveDocUrl } from "@/lib/docsConfig"
import { resolveShanhaibi3dPieceTooltip } from "@/lib/shanhaibiTooltips"

export type { KitOptionDefinition }

export const emptyBackgroundInsets = { left: 0, right: 0, top: 0, bottom: 0 } as const
export const defaultBackgroundSlices = { left: 20, right: 20, top: 20, bottom: 20 } as const
export const KIT_CANVAS_LINE_TYPE = "widget.canvas.line" as const

interface RawOptionEntry {
  label?: string
  tooltip?: string
  group?: string
  tab?: string
  type?: string
  defaultValue?: unknown
  options?: KitOptionChoice[]
  min?: number
  max?: number
  step?: number
  unit?: string
  hidden?: boolean
  nested?: boolean
  children?: string[]
  visibleWhen?: KitVisibleWhen
}

interface RawOptionSchemaFile {
  definitions: Record<string, Record<string, RawOptionEntry>>
  inheritance: Record<string, string>
  components: Record<string, { name?: string; version?: string }>
  privateData: Record<string, Record<string, unknown>>
}

const schemaData = rawOptionData as RawOptionSchemaFile
const pieceSchemaData = rawPieceData as Record<string, Record<string, RawOptionEntry>>

export interface KitOptionGroup {
  group: string
  tab: string
  options: KitOptionDefinition[]
}

export interface KitWeatherCityItem {
  adcode: number
  name: string
  province: string
}

type RawCityTuple = [number, string, [number, string][]?]

export const kitWeatherCities: KitWeatherCityItem[] = (() => {
  const out: KitWeatherCityItem[] = []
  for (const [provCode, provName, subCities] of rawWeatherCities as RawCityTuple[]) {
    if (!subCities || subCities.length === 0) {
      out.push({ adcode: provCode, name: provName, province: provName })
      continue
    }
    for (const [cityCode, cityName] of subCities) {
      out.push({ adcode: cityCode, name: cityName, province: provName })
    }
  }
  return out
})()

export const kitWeatherCityMap = new Map<number, string>(
  kitWeatherCities.map((item) => [item.adcode, item.name]),
)

const MAP_AREA_CHOICES: KitOptionChoice[] = [
  { label: "全国", value: 100000 },
  ...(rawWeatherCities as RawCityTuple[]).map(([provCode, provName]) => ({
    label: provName,
    value: provCode,
  })),
]

const GROUP_LABEL_NORMALIZATION: Record<string, string> = {
  monitorSetting: "监控设置",
  linkage: "数据联动",
  selection: "选中传递",
  route_geo: "路线层字段",
  drill: "地图下钻",
  basic: "基础设置",
  relation: "关联绑定",
  relationship: "数据关联",
  bump: "凹凸贴图",
  tooltip: "提示信息",
  fieldsSetting: "字段设置",
  fields: "数据字段",
  sort: "排序",
  axis: "轴",
  "label-group": "图形文本",
  label: "图形文本",
  "series-shape": "图形形状",
  seriesShape: "图形形状",
  legend: "图例",
  "series-color": "数据颜色",
  padding: "内边距",
  basicSetting: "基础设置",
  scale: "刻度量表",
  textName: "名称文本",
  textValue: "数值文本",
  percentValue: "百分比文本",
  overlayBottom: "底图层",
  overlayMark: "标记层",
  overlayPoint: "呼吸点层",
  overlayHeatmap: "热力层",
  overlayColumn: "柱状层",
  overlayRoute: "路线层",
  overlayLayLine: "飞线层",
  axisPoint: "呼吸点层字段",
  axisHeatMap: "热力层字段",
  axisColumn: "柱状层字段",
  axisRoute: "路线层字段",
  axisLayline: "飞线层字段",
  axisMark: "标记层字段",
}

const RAW_LABEL_NORMALIZATION: Record<string, string> = {
  protocalType: "协议类型",
  hlsAddress: "HLS地址",
  rtspAddress: "RTSP地址",
  rtspTransportProtocol: "RTSP传输协议",
  flvAddress: "FLV地址",
  rtmpAddress: "RTMP地址",
  allowH265: "允许H.265",
  noBuffer: "无缓存",
  resolution: "分辨率",
  scale: "画面比例",
  showControls: "显示控制栏",
  waitTime: "重连等待时间",
  keepStreamWhenHidden: "隐藏时保持拉流",
  loadTimeout: "加载超时",
  muted: "静音",
  autoSize: "自适应尺寸",
  "global.carouselType": "轮播方式",
  "global.listWheelScroll": "滚轮滚动",
  "global.listPageDirection": "翻页方向",
  "global.listScrollDirection": "滚动方向",
  "global.listDisplayCount": "每页显示数量",
  "global.listDisplayCountGrid": "行列显示数量",
  "global.RowEvenlyDistribute": "行均匀分布",
  "global.hideEmptyTip": "隐藏空数据提示",
  "common.shouldLoad": "默认加载",
  "z-distance": "Z轴距离",
  "pointer-lock": "移动锁定鼠标",
  "pbrMaterialPiece.useLightmapAsShadowmap": "光照贴图作为阴影贴图",
  "use-lightmap-as-shadowmap": "光照贴图作为阴影贴图",
  "material-alpha": "不透明度",
  alpha: "不透明度",
  "bump-texture": "凹凸贴图",
  "bump-texture-uvScale": "凹凸贴图 UV 缩放",
  "bump-texture-uvOffset": "凹凸贴图 UV 偏移",
  "bump-texture-level": "凹凸强度",
  "bump-texture-animation-speed": "凹凸动画速度",
  "bump-texture-mix-level": "凹凸混合比例",
  "child-selection-exclusive": "子节点互斥选中",
  relationshipField: "关联字段",
  relationshipValue: "关联值",
  "relationship-field": "关联字段",
  "relationship-value": "关联值",
  "sync-rotation": "跟随路径旋转",
  alphaIndex: "透明渲染层级",
  "shallow-water-alpha-index": "透明渲染层级",
  "camera-distance-check": "开启距离检测",
  tooltipUnitName: "显示单位名称",
  tooltipUnitY: "y轴单位",
  tooltipUnitYRight: "右轴单位",
  tooltipUnitColor: "单位颜色",
  tooltipUnitSize: "单位大小",
  axisGroup: "系列字段",
  sort: "排序",
  rankingTextOffset: "排名文本偏移",
  topShapeImageCluster: "顶部图形图片",
  "label-position": "文本位置",
  axisX: "X轴字段",
  labelTilt: "文本倾斜角度",
  "series-color": "数据颜色",
  seriesShapeStyle: "显示样式",
  padding: "内边距",
  labelNameVisibleOutside: "外部显示名称",
  labelNameTruncate: "名称超长截断",
  labelNameMaxLength: "名称最大长度",
  "label-font": "字体",
  axisValue: "取值字段",
  axis_value_field: "字段值",
  scaleMax: "最大刻度",
  scaleMin: "最小刻度",
  scaleStep: "刻度步长",
  gaugeSize: "仪表盘大小",
  gaugeStartAngle: "起始角度",
  gaugeEndAngle: "结束角度",
  shapeGaugeStyle: "仪表盘样式",
  shapeGaugeAxisShape: "轴线形状",
  shapeGaugeWidth: "轴线宽度",
  shapeBurstWidth: "分隔线宽度",
  shapeBurstLength: "分隔线长度",
  shapeGaugeFillByValue: "按数值填充颜色",
  scaleColorSection: "分段颜色区间",
  showShapePoint: "显示指针",
  shapePointColorType: "指针颜色类型",
  shapePointColor: "指针颜色",
  shapePointType: "指针样式",
  imageUrl: "指针图片",
  shapePointLength: "指针长度",
  shapePointLineWidth: "指针线宽",
  shapePointLineOffset: "指针偏移",
  shapePointRadius: "指针圆心半径",
  shapePointWidth: "指针宽度",
  shapePointTop: "指针置顶",
  scaleTicklineDisplay: "显示刻度线",
  scaleTicklineColor: "刻度线颜色",
  scaleTicklineWidth: "刻度线宽度",
  scaleTicklineLength: "刻度线长度",
  scalePercentDisplay: "按百分比显示刻度",
  scaleColorFollow: "刻度颜色跟随分段",
  scaleTextOffset: "刻度文本偏移",
  scaleFont: "刻度文本",
  textCompleteZero: "刻度小数补零",
  textDecimalPlaces: "刻度小数位数",
  textName: "名称文本",
  textNameCustomizeDisplay: "自定义名称文本",
  textNameCustomize: "名称内容",
  textNameFont: "名称字体",
  textNameCustomizeOffset: "名称垂直偏移",
  textValue: "数值文本",
  unit: "显示单位",
  unitText: "单位",
  textValueFont: "数值字体",
  displayShadowColor: "文字阴影颜色",
  displayShadowBlur: "文字阴影模糊",
  displayShadowOffset: "文字阴影偏移",
  texValueOffset: "数值垂直偏移",
  percentValue: "百分比文本",
  completeZero: "小数补零",
  decimalPlaces: "小数位数",
  textValuePrefixDisplay: "显示前缀文本",
  textValuePrefix: "前缀内容",
  textPercentFont: "百分比字体",
  "border-palette": "边框配色",
  "shadow-out-palette": "外阴影配色",
  basic: "基础配置",
  axisLine: "Y轴字段",
  axisY: "右侧Y轴字段",
  "map-name": "地图名称",
  tooltipTextType: "数据显示格式",
  tooltipDecimalPlaces: "小数位数",
  tooltipCompleteZero: "小数补零",
  overlayMark: "标记层",
  markShape: "选择图片",
  markImgSize: "图片宽高",
  markImgOpacity: "图片透明度",
  markApplyLinkage: "点击触发联动",
  markTextDisplay: "显示名称",
  markTextFont: "名称字体",
  markTextOffset: "名称偏移",
  overlayMarkTooltip: "标记层提示信息",
  tooltipBackgroundColor: "提示信息背景颜色",
  tooltipBgImage: "提示信息背景图片",
  tooltipPaddingWidth: "提示信息左右内边距",
  tooltipPaddingHeight: "提示信息上下内边距",
  tooltipLineHeight: "行高",
  tooltipRadius: "提示信息圆角",
  tooltipNameFont: "名称字体",
  tooltipValueFont: "数值字体",
  tooltipTitle: "显示标题",
  tooltipTitleText: "标题文本",
  tooltipTitleFont: "标题字体",
  tooltipLoop: "循环显示提示",
  tooltipNewline: "开启文字换行",
  tooltipNewlineWidth: "文字最大长度",
  tooltipWithLinkage: "轮播时触发联动",
  axisBottomLocation: "地点字段",
  axisBottomValue: "取值字段",
  axisBottomTip: "提示信息字段",
  axisPointLocation: "地点字段",
  axisPointValue: "取值字段",
  axisPointLocationName: "地点名称字段",
  axisPointTip: "提示信息字段",
  axisHeatMapLocation: "地点字段",
  axisHeatMapValue: "取值字段",
  axisColumnLocation: "地点字段",
  axisColumnValue: "取值字段",
  axisRouteCluster: "路线层",
  axisLaylineCluster: "飞线层",
  axisMarkCluster: "标记层",
  mapProjection: "地图投影方式",
  bottomBgColorCluster: "底图颜色",
  bottomDefaultColor: "默认颜色",
  bottomHighlightColor: "高亮颜色",
  bottomSelectedColor: "选中时的颜色",
  bottomStrokeColor: "分界线颜色",
  bottomStrokeSize: "分界线粗细",
  bottomStrokeType: "分界线类型",
  bottomShadowSize: "阴影大小",
  bottomShadowColor: "阴影颜色",
  bottomShowLocationName: "区域名称",
  bottomLocationNameFont: "名称字体",
  bottomTooltip: "底图层提示信息",
  tooltipIcon: "显示图标",
  tooltipSeriesCustom: "每行信息单独设置",
  overlayPoint: "呼吸点层",
  pointTextDisplay: "显示名称",
  pointTextFont: "名称字体",
  pointStyle: "呼吸点形状",
  pointSize: "呼吸点最小半径",
  pointSizeMax: "呼吸点最大半径",
  pointColor: "呼吸点颜色",
  overlayPointTooltip: "呼吸点层提示信息",
  overlayHeatmap: "热力层",
  heatmapColor: "热力圈颜色",
  heatmapSize: "热力圈大小",
  heatmapBlur: "热力圈模糊程度",
  overlayColumn: "柱状层",
  columnMaxHeight: "最大高度",
  columnSize: "宽度",
  columnColor: "颜色",
  overlayRoute: "路线层",
  overlayRouteColor: "路线颜色",
  overlayRouteSize: "路线粗细",
  overlayRouteDashes: "路线虚线",
  overlayLayLine: "飞线层",
  layLineAnimationType: "动画类型",
  layLineColor: "飞线颜色",
  layLineHoverColor: "飞线高亮颜色",
  layLineWidth: "飞线粗细",
  layLineRouteSpeed: "飞行速度",
  layLineRouteStyle: "飞行物样式",
  routeImage: "飞行物图片",
  routeImageSize: "飞行物宽高",
  overlayLayLineTooltip: "飞线层提示信息",
}

const WIDGET_KEY_LABEL_OVERRIDES: Record<string, string> = {
  "widget.group.list-v2::list-row-direction": "排列方向",
  "widget.group.list-v2::list-page-direction": "翻页方向",
  "widget.3d.city-builder::shouldLoad": "默认加载",
  "widget.basic.button::text": "文本",
  "widget.echarts.map-china::map-name": "地图名称",
  "widget.echarts.map-china::drill": "地图下钻",
  "widget.echarts.map-china-v3::map-name": "地图名称",
}

const STATIC_SELECT_OPTIONS: Record<string, KitOptionChoice[]> = {
  "widget.group.panel::icon-position": [
    { label: "右上", value: "right_top" },
    { label: "左上", value: "left_top" },
    { label: "右下", value: "right_bottom" },
    { label: "左下", value: "left_bottom" },
  ],
  "widget.basic.timer-v2::time-format": [
    { label: "YYYY-MM-DD HH:mm:ss", value: "YYYY-MM-DD HH:mm:ss" },
    { label: "YYYY/MM/DD HH:mm:ss", value: "YYYY/MM/DD HH:mm:ss" },
    { label: "YYYY年MM月DD日 HH:mm:ss", value: "YYYY年MM月DD日 HH:mm:ss" },
    { label: "YYYY-MM-DD", value: "YYYY-MM-DD" },
    { label: "YYYY/MM/DD", value: "YYYY/MM/DD" },
    { label: "YYYY年MM月DD日", value: "YYYY年MM月DD日" },
    { label: "HH:mm:ss", value: "HH:mm:ss" },
    { label: "HH:mm", value: "HH:mm" },
    { label: "自定义", value: "customise" },
  ],
  "widget.basic.calendar-selector::date-format": [
    { label: "YYYY年MM月DD日", value: "YYYY年MM月DD日" },
    { label: "YYYY-MM-DD", value: "YYYY-MM-DD" },
    { label: "YYYY/MM/DD", value: "YYYY/MM/DD" },
    { label: "YYYY.MM.DD", value: "YYYY.MM.DD" },
    { label: "MM-DD", value: "MM-DD" },
    { label: "自定义", value: "custom" },
  ],
  "widget.basic.calendar-selector::time-format": [
    { label: "HH时mm分ss秒", value: "HH时mm分ss秒" },
    { label: "HH:mm:ss", value: "HH:mm:ss" },
    { label: "HH:mm", value: "HH:mm" },
    { label: "hh:mm:ss", value: "hh:mm:ss" },
    { label: "自定义", value: "custom" },
  ],
  "widget.basic.timeSelect::date-format": [
    { label: "YYYY年MM月DD日", value: "YYYY年MM月DD日" },
    { label: "YYYY-MM-DD", value: "YYYY-MM-DD" },
    { label: "YYYY/MM/DD", value: "YYYY/MM/DD" },
    { label: "YYYY.MM.DD", value: "YYYY.MM.DD" },
    { label: "MM-DD", value: "MM-DD" },
    { label: "自定义", value: "custom" },
  ],
  "widget.basic.timeSelect::time-format": [
    { label: "HH时mm分ss秒", value: "HH时mm分ss秒" },
    { label: "HH:mm:ss", value: "HH:mm:ss" },
    { label: "HH:mm", value: "HH:mm" },
    { label: "hh:mm:ss", value: "hh:mm:ss" },
    { label: "自定义", value: "custom" },
  ],
  "widget.echarts.map-china-v3::map-area-select": MAP_AREA_CHOICES,
  "widget.basic.time-slider::display-date-format": [
    { label: "YYYY年MM月DD日", value: "YYYY年MM月DD日" },
    { label: "YYYY-MM-DD", value: "YYYY-MM-DD" },
    { label: "YYYY/MM/DD", value: "YYYY/MM/DD" },
    { label: "YYYY.MM.DD", value: "YYYY.MM.DD" },
    { label: "MM-DD", value: "MM-DD" },
    { label: "自定义", value: "custom" },
  ],
  "widget.basic.time-slider::display-time-format": [
    { label: "HH时mm分ss秒", value: "HH时mm分ss秒" },
    { label: "HH:mm:ss", value: "HH:mm:ss" },
    { label: "HH:mm", value: "HH:mm" },
    { label: "hh:mm:ss", value: "hh:mm:ss" },
    { label: "自定义", value: "custom" },
  ],
  "widget.basic.weather-v2::data-city": kitWeatherCities.map((item) => ({
    label: item.name,
    value: item.adcode,
  })),
  "widget.group.buttons::selected-key": [{ label: "不选中", value: "" }],
  "widget.group.buttons-v2::selected-key": [{ label: "不选中", value: "" }],
  "widget.basic.dropdown-v2::dropdown-default-value": [
    { label: "默认", value: "___default___" },
  ],
  "widget.basic.table-v3::sort-object": [{ label: "请选择", value: "toChoose" }],
  "widget.basic.table-v3::new-filter-condition-select": [{ label: "未选择", value: "" }],
  "widget.basic.table-v2::linkage-key": [{ label: "未选择", value: "" }],
  "widget.echarts.progress::category_spotlight": [{ label: "默认首项", value: "default" }],
  "widget.echarts.liquid::category_spotlight": [{ label: "默认首项", value: "default" }],
  "widget.echarts.progress-v2::axis-value-field": [{ label: "默认数值字段", value: "" }],
  "widget.echarts.gauge::axis-value-field": [{ label: "默认数值字段", value: "" }],
}

const resolvedWidgetCache = new Map<string, KitOptionDefinition[]>()
const resolvedPieceCache = new Map<string, KitOptionDefinition[]>()
const commonOptionMap = new Map<string, KitOptionDefinition>()

function normalizeOptionEntry(
  key: string,
  entry: RawOptionEntry,
  prev?: KitOptionDefinition,
  skipCommonFallback = false,
): KitOptionDefinition {
  const rawGroup = entry.group ?? prev?.group ?? "基本设置"
  const group = GROUP_LABEL_NORMALIZATION[rawGroup] ?? rawGroup
  const commonDef = prev || skipCommonFallback ? undefined : commonOptionMap.get(key)
  const commonSameGroup =
    commonDef && commonDef.group === group ? commonDef : undefined
  const base = prev ?? commonSameGroup
  const rawLabel = entry.label
  const label =
    rawLabel && rawLabel !== key
      ? rawLabel
      : base?.label && base.label !== key
        ? base.label
        : (rawLabel ?? key)
  const normalizedLabel = RAW_LABEL_NORMALIZATION[label] ?? label
  return {
    key,
    label: normalizedLabel,
    group,
    tab: entry.tab ?? base?.tab ?? "style",
    type: entry.type ?? base?.type ?? "text",
    defaultValue: entry.defaultValue !== undefined ? entry.defaultValue : base?.defaultValue,
    options: entry.options ?? base?.options,
    min: entry.min ?? base?.min,
    max: entry.max ?? base?.max,
    step: entry.step ?? base?.step,
    unit: entry.unit ?? base?.unit,
    hidden: entry.hidden,
    nested: entry.nested ?? prev?.nested,
    children: entry.children ?? prev?.children,
    visibleWhen: "visibleWhen" in entry ? entry.visibleWhen : prev?.visibleWhen,
  }
}

for (const [key, entry] of Object.entries(schemaData.definitions["@common"] ?? {})) {
  if (!key) continue
  commonOptionMap.set(key, normalizeOptionEntry(key, entry, undefined, true))
}

function finalizeWidgetOption(
  widgetType: string,
  def: KitOptionDefinition,
): KitOptionDefinition {
  const qualified = `${widgetType}::${def.key}`
  const overrideLabel = WIDGET_KEY_LABEL_OVERRIDES[qualified]
  const staticOptions =
    def.type === "select" && (!def.options || def.options.length === 0)
      ? STATIC_SELECT_OPTIONS[qualified]
      : undefined
  // Map widgets inherit unused `axis-fields` from `widget.echarts.basic`; their real
  // bindings live under `底图层字段` / `呼吸点层字段` / `热力层字段` / etc.
  const hideInheritedMapAxisFields =
    (widgetType === "widget.echarts.map-china" || widgetType === "widget.echarts.map-china-v3") &&
    def.key === "axis-fields"
  if (!overrideLabel && !staticOptions && !hideInheritedMapAxisFields) {
    return def
  }
  return {
    ...def,
    label: overrideLabel ?? def.label,
    options: staticOptions ?? def.options,
    hidden: hideInheritedMapAxisFields ? true : def.hidden,
  }
}

function collectInheritanceChain(widgetType: string): string[] {
  const chain: string[] = []
  const visited = new Set<string>()
  let cursor: string | undefined = widgetType
  while (cursor && !visited.has(cursor)) {
    visited.add(cursor)
    chain.push(cursor)
    cursor = schemaData.inheritance[cursor]
  }
  return chain.reverse()
}

function resolveOptionMap(widgetType: string): Map<string, KitOptionDefinition> {
  const merged = new Map<string, KitOptionDefinition>()
  for (const typeName of collectInheritanceChain(widgetType)) {
    const rawMap = schemaData.definitions[typeName]
    if (!rawMap) continue
    for (const [key, entry] of Object.entries(rawMap)) {
      if (!key) continue
      merged.set(key, normalizeOptionEntry(key, entry, merged.get(key)))
    }
  }
  for (const [key, def] of merged.entries()) {
    merged.set(key, finalizeWidgetOption(widgetType, def))
  }
  return merged
}

/** Return `@common` default value for a shared Shanhaibi option key (e.g. `no-events`, `fluid-height-type`). */
export function kitCommonOptionDefault(key: string): unknown {
  return commonOptionMap.get(key)?.defaultValue
}

/** Return true if a widget explicitly hides a canonical `@common` section/key (e.g. `button-v2` hiding `border`/`background`). */
export function kitIsCanonicalOptionHidden(widgetType: string, key: string): boolean {
  const def = kitOptionDefinitionsFor(widgetType).find((entry) => entry.key === key)
  return Boolean(def?.hidden)
}

/**
 * Evaluate Shanhaibi `visibleWhen` visibility recursively, rejecting hidden dependencies
 * and falling back to `@common` defaults when a dependency lives outside the widget map.
 */
export function isKitOptionVisible(
  def: KitOptionDefinition,
  effectiveOptions: Record<string, unknown>,
  defsByKey: ReadonlyMap<string, KitOptionDefinition>,
  visited = new Set<string>(),
): boolean {
  if (def.hidden) return false
  if (!def.visibleWhen) return true
  const matchesClause = (clause: KitVisibleWhenClause): boolean => {
    const depKey = clause.key
    if (visited.has(depKey)) return true
    const depDef = defsByKey.get(depKey)
    if (depDef?.hidden) return false
    if (depDef?.visibleWhen) {
      const nextVisited = new Set(visited)
      nextVisited.add(def.key)
      if (!isKitOptionVisible(depDef, effectiveOptions, defsByKey, nextVisited)) {
        return false
      }
    }
    const actual =
      effectiveOptions[depKey] !== undefined
        ? effectiveOptions[depKey]
        : depDef !== undefined
          ? depDef.defaultValue
          : kitCommonOptionDefault(depKey)
    if (clause.equals !== undefined && actual !== clause.equals) {
      return false
    }
    if (clause.notEquals !== undefined && actual === clause.notEquals) {
      return false
    }
    if (clause.oneOf !== undefined && !clause.oneOf.includes(actual)) {
      return false
    }
    if (
      clause.matchesPattern !== undefined &&
      (typeof actual !== "string" || !new RegExp(clause.matchesPattern, "i").test(actual))
    ) {
      return false
    }
    return true
  }
  const primaryMatches =
    matchesClause(def.visibleWhen) &&
    (def.visibleWhen.and === undefined || matchesClause(def.visibleWhen.and))
  if (primaryMatches) return true
  return def.visibleWhen.or !== undefined && matchesClause(def.visibleWhen.or)
}

/** Return resolved option definitions for a widget type (following schema inheritance). */
export function kitOptionDefinitionsFor(
  widgetType: string,
  tab?: string,
): KitOptionDefinition[] {
  let all = resolvedWidgetCache.get(widgetType)
  if (!all) {
    all = [...resolveOptionMap(widgetType).values()]
    resolvedWidgetCache.set(widgetType, all)
  }
  if (!tab) return all
  return all.filter((def) => def.tab === tab)
}

const DEFAULT_STATE_SELECT_OPTIONS: KitOptionChoice[] = [
  { label: "默认状态", value: "default" },
  { label: "选中状态", value: "selected" },
  { label: "悬浮状态", value: "hover" },
  { label: "告警状态", value: "alarm" },
]

const STATIC_PIECE_SELECT_OPTIONS: Record<string, KitOptionChoice[]> = {
  "scene-mode": [
    { label: "仅使用3D场景", value: "only3d" },
    { label: "仅使用2.5D场景", value: "hybrid25d" },
  ],
  "time-zone": Array.from({ length: 25 }, (_, idx) => {
    const offset = idx - 12
    const sign = offset < 0 ? "-" : "+"
    const absH = String(Math.abs(offset)).padStart(2, "0")
    return { label: `UTC${sign}${absH}:00`, value: offset }
  }),
  "PrePass-position-type": [
    { label: "低", value: "low" },
    { label: "高", value: "high" },
  ],
  "PrePass-color-type": [
    { label: "低", value: "low" },
    { label: "高", value: "high" },
  ],
  "PrePass-depth-type": [
    { label: "低", value: "low" },
    { label: "高", value: "high" },
  ],
  "camera-mode": [
    { label: "透视视图", value: "perspective" },
    { label: "正交视图", value: "ortho" },
  ],
  shape: [
    { label: "盒子", value: "box" },
    { label: "球体", value: "sphere" },
    { label: "圆柱", value: "cylinder" },
    { label: "胶囊体", value: "capsule" },
    { label: "凸包", value: "convexHull" },
    { label: "网格", value: "mesh" },
  ],
  "blend-mode": [
    { label: "叠加发光 (Additive)", value: "additive" },
    { label: "标准透明 (Alpha)", value: "alpha" },
    { label: "正片叠底 (Multiply)", value: "multiply" },
  ],
  "origin-current": [{ label: "位置1", value: 0 }],
  "origin-point-index": [{ label: "位置1", value: 0 }],
  "active-camera": [
    { label: "鸟瞰相机", value: "cam-main" },
    { label: "Cesium相机", value: "__cesium__" },
  ],
  "check-camera": [{ label: "鸟瞰相机", value: "cam-main" }],
  "check-frustum-camera": [{ label: "鸟瞰相机", value: "cam-main" }],
  "follow-camera": [
    { label: "跟随主相机", value: "" },
    { label: "鸟瞰相机", value: "cam-main" },
  ],
  "check-target": [
    { label: "主相机", value: "camera" },
    { label: "指定目标", value: "target" },
  ],
  "fast3d-index": [{ label: "请选择...", value: -1 }],
  "perspective-init": [{ label: "当前视角", value: "" }],
  "target-id": [{ label: "未绑定（无）", value: "" }],
  "target-building": [{ label: "未绑定（无）", value: "" }],
  "target-group": [{ label: "未绑定（无）", value: "" }],
  "follow-mesh": [{ label: "未绑定（无）", value: "" }],
  "style-state": DEFAULT_STATE_SELECT_OPTIONS,
  "click-style-state": DEFAULT_STATE_SELECT_OPTIONS,
  "hover-style-state": DEFAULT_STATE_SELECT_OPTIONS,
  "panel-select-state": DEFAULT_STATE_SELECT_OPTIONS,
  "panel-hover-state": DEFAULT_STATE_SELECT_OPTIONS,
  "marker-panel-select-state": DEFAULT_STATE_SELECT_OPTIONS,
  "marker-panel-hover-state": DEFAULT_STATE_SELECT_OPTIONS,
  "base-default-state": DEFAULT_STATE_SELECT_OPTIONS,
  "base-click-state": DEFAULT_STATE_SELECT_OPTIONS,
  "base-hover-state": DEFAULT_STATE_SELECT_OPTIONS,
  "mark-default-state": DEFAULT_STATE_SELECT_OPTIONS,
  "mark-click-state": DEFAULT_STATE_SELECT_OPTIONS,
  "mark-hover-state": DEFAULT_STATE_SELECT_OPTIONS,
}

function buildSurfaceBasicEntries(opts: { omitOrigin?: boolean } = {}): Record<string, RawOptionEntry> {
  return {
    ...(opts.omitOrigin
      ? {}
      : {
          "independent-origin-enable": {
            label: "使用独立原点",
            group: "基础设置",
            type: "boolean",
            defaultValue: false,
          } satisfies RawOptionEntry,
          "origin-current": {
            label: "选择原点",
            group: "基础设置",
            type: "select",
            defaultValue: "0",
            options: [{ label: "位置1", value: "0" }],
          } satisfies RawOptionEntry,
          "independent-origin-point": {
            label: "独立原点",
            group: "基础设置",
            type: "json",
            defaultValue: [120, 30.28, 0],
            visibleWhen: { key: "independent-origin-enable", equals: true },
          } satisfies RawOptionEntry,
        }),
    enable: { label: "是否显示", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅在夜晚显示", group: "基础设置", type: "boolean", defaultValue: false },
    "sync-rotation": { label: "跟随路径旋转", group: "基础设置", type: "boolean", defaultValue: true },
    pickable: { label: "是否可选中", group: "基础设置", type: "boolean", defaultValue: false },
    "highlight-on-pick": {
      label: "选中高亮",
      group: "基础设置",
      type: "boolean",
      defaultValue: true,
      visibleWhen: { key: "pickable", equals: true },
    },
    "allow-unhighlight-on-pick": {
      label: "允许取消高亮",
      group: "基础设置",
      type: "boolean",
      defaultValue: true,
      visibleWhen: { key: "pickable", equals: true, and: { key: "highlight-on-pick", equals: true } },
    },
    "highlight-color": {
      label: "高亮颜色",
      group: "基础设置",
      type: "color",
      defaultValue: "#38bdf8",
      visibleWhen: { key: "pickable", equals: true, and: { key: "highlight-on-pick", equals: true } },
    },
    "receive-decal": { label: "接受贴花", group: "基础设置", type: "boolean", defaultValue: true },
    collision: { label: "碰撞检测", group: "基础设置", type: "boolean", defaultValue: false },
    billboard: {
      label: "转向相机",
      group: "基础设置",
      type: "select",
      defaultValue: "none",
      options: [
        { label: "不转向相机", value: "none" },
        { label: "永远面向相机", value: "all" },
        { label: "垂直转向相机", value: "y" },
      ],
    },
    castShadows: { label: "产生阴影", group: "基础设置", type: "boolean", defaultValue: true },
    receiveShadows: { label: "接受阴影", group: "基础设置", type: "boolean", defaultValue: true },
    opacity: { label: "不透明度(%)", group: "基础设置", type: "number", defaultValue: 100, min: 0, max: 100, step: 1 },
    "exclude-from-shallow-water": { label: "不参与浅水模拟", group: "基础设置", type: "boolean", defaultValue: false },
    "use-vertex-color": { label: "使用顶点颜色", group: "基础设置", type: "boolean", defaultValue: false },
    "vertex-color": {
      label: "顶点颜色",
      group: "基础设置",
      type: "color",
      defaultValue: "#ffffff",
      visibleWhen: { key: "use-vertex-color", equals: true },
    },
    alphaIndex: { label: "alphaIndex", group: "基础设置", type: "number", defaultValue: 0, step: 1 },
    "custom-SSR-depth": { label: "设置反射厚度", group: "基础设置", type: "boolean", defaultValue: false },
    ssrThickness: {
      label: "反射厚度",
      group: "基础设置",
      type: "number",
      defaultValue: 10,
      min: 0,
      max: 100,
      step: 0.5,
      visibleWhen: { key: "custom-SSR-depth", equals: true },
    },
    "is-floor": { label: "VR地面", group: "基础设置", type: "boolean", defaultValue: false },
    "heat-distortion": { label: "热扭曲", group: "基础设置", type: "boolean", defaultValue: false },
  }
}

function buildSurfacePanelEntries(): Record<string, RawOptionEntry> {
  return {
    "panel-enable": { label: "启用面板", group: "面板", type: "boolean", defaultValue: false },
    "mark-panel-uid": {
      label: "选择弹窗",
      group: "面板",
      type: "text",
      defaultValue: "",
      visibleWhen: { key: "panel-enable", equals: true },
    },
    "mark-panel-preview": {
      label: "查看面板详情",
      group: "面板",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "panel-enable", equals: true },
    },
    "mark-panel-way": {
      label: "显示方式",
      group: "面板",
      type: "select",
      defaultValue: "3D",
      options: [
        { label: "三维跟随", value: "3D" },
        { label: "二维跟随", value: "2D" },
        { label: "二维固定", value: "2D_static" },
      ],
      visibleWhen: { key: "panel-enable", equals: true },
    },
    "mark-panel-size": {
      label: "尺寸",
      group: "面板",
      type: "json",
      defaultValue: [240, 140],
      visibleWhen: { key: "panel-enable", equals: true },
    },
    "mark-panel-offset": {
      label: "偏移",
      group: "面板",
      type: "json",
      defaultValue: [0, 10, 0],
      visibleWhen: { key: "panel-enable", equals: true },
    },
    "mark-panel-face-mode": {
      label: "弹窗朝向",
      group: "面板",
      type: "select",
      defaultValue: "all",
      options: [
        { label: "普通", value: "normal" },
        { label: "面朝上", value: "face-sky" },
        { label: "垂直转向摄像机", value: "y" },
        { label: "一直面向摄像机", value: "all" },
      ],
      visibleWhen: { key: "panel-enable", equals: true },
    },
    "panel-rotation-3D": {
      label: "面板旋转",
      group: "面板",
      type: "json",
      defaultValue: [0, 0, 0],
      visibleWhen: { key: "panel-enable", equals: true, and: { key: "mark-panel-face-mode", equals: "normal" } },
    },
    "panel-use-ancestor-rotation": {
      label: "应用父级旋转",
      group: "面板",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "panel-enable", equals: true, and: { key: "mark-panel-face-mode", equals: "normal" } },
    },
    "mark-panel-show-mode": {
      label: "显示模式",
      group: "面板",
      type: "select",
      defaultValue: "all-show",
      options: [
        { label: "默认显示", value: "all-show" },
        { label: "悬停显示", value: "hover-show" },
        { label: "点击显示", value: "click-show" },
      ],
      visibleWhen: { key: "panel-enable", equals: true },
    },
    "mark-panel-select-state": {
      label: "面板选中状态",
      group: "面板",
      type: "text",
      defaultValue: "",
      visibleWhen: { key: "panel-enable", equals: true },
    },
    "mark-panel-hover-state": {
      label: "面板悬停状态",
      group: "面板",
      type: "text",
      defaultValue: "",
      visibleWhen: { key: "panel-enable", equals: true },
    },
    "marker-panel-click-enabled": {
      label: "同步点击悬停",
      group: "面板",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "panel-enable", equals: true },
    },
  }
}

function buildSurfaceSpatialEntries(opts: {
  includeDistanceRange?: boolean
  includeHideInOut?: boolean
  includeCheckCamera?: boolean
} = {}): Record<string, RawOptionEntry> {
  return {
    "camera-distance-check": { label: "开启距离检测", group: "空间位置检测", type: "boolean", defaultValue: false },
    "check-target": {
      label: "检测对象",
      group: "空间位置检测",
      type: "select",
      defaultValue: "camera",
      options: [
        { label: "主相机", value: "camera" },
        { label: "任意目标", value: "target" },
      ],
      visibleWhen: { key: "camera-distance-check", equals: true },
    },
    ...(opts.includeCheckCamera
      ? {
          "check-camera": {
            label: "检测相机",
            group: "空间位置检测",
            type: "select",
            defaultValue: "cam-main",
            options: [{ label: "主相机", value: "cam-main" }],
            visibleWhen: { key: "camera-distance-check", equals: true },
          } satisfies RawOptionEntry,
        }
      : {}),
    ...(opts.includeDistanceRange
      ? {
          "distance-near": {
            label: "触发距离(近)",
            group: "空间位置检测",
            type: "number",
            defaultValue: 20,
            min: 0,
            max: 10000,
            step: 1,
            visibleWhen: { key: "camera-distance-check", equals: true },
          } satisfies RawOptionEntry,
          "distance-far": {
            label: "触发距离(远)",
            group: "空间位置检测",
            type: "number",
            defaultValue: 80,
            min: 0,
            max: 10000,
            step: 1,
            visibleWhen: { key: "camera-distance-check", equals: true },
          } satisfies RawOptionEntry,
        }
      : {}),
    "always-render": { label: "画面外也渲染", group: "空间位置检测", type: "boolean", defaultValue: false },
    "camera-frustum-check": { label: "视锥内外检测", group: "空间位置检测", type: "boolean", defaultValue: false },
    "check-frustum-camera": {
      label: "检测相机",
      group: "空间位置检测",
      type: "select",
      defaultValue: "__main__",
      options: [{ label: "主相机", value: "__main__" }],
      visibleWhen: { key: "camera-frustum-check", equals: true },
    },
    room: { label: "相机进入检测", group: "空间位置检测", type: "boolean", defaultValue: false },
    ...(opts.includeHideInOut
      ? {
          "hide-inside-when-outside": { label: "在外隐藏内部", group: "空间位置检测", type: "boolean", defaultValue: false } satisfies RawOptionEntry,
          "hide-outside-when-inside": { label: "在内隐藏外部", group: "空间位置检测", type: "boolean", defaultValue: false } satisfies RawOptionEntry,
        }
      : {}),
  }
}

function buildSurfacePhysicsEntries(): Record<string, RawOptionEntry> {
  return {
    "enable-physics": { label: "启用物理仿真", group: "物理仿真", type: "boolean", defaultValue: false },
    dynamic: {
      label: "是否动态",
      group: "物理仿真",
      type: "boolean",
      defaultValue: true,
      visibleWhen: { key: "enable-physics", equals: true },
    },
    "disable-sync": {
      label: "禁用同步",
      group: "物理仿真",
      type: "boolean",
      defaultValue: true,
      visibleWhen: { key: "enable-physics", equals: true },
    },
    mass: {
      label: "质量",
      group: "物理仿真",
      type: "number",
      defaultValue: 0,
      min: 0,
      max: 10000,
      step: 0.5,
      visibleWhen: { key: "enable-physics", equals: true },
    },
    shape: {
      label: "形状",
      group: "物理仿真",
      type: "select",
      defaultValue: "box",
      options: [
        { label: "盒子", value: "box" },
        { label: "凸包", value: "convex-hull" },
        { label: "网格", value: "mesh" },
      ],
      visibleWhen: { key: "enable-physics", equals: true },
    },
  }
}

function buildSurfaceTransformEntries(
  opts:
    | boolean
    | {
        position?: boolean
        rotation?: boolean
        scaling?: boolean
        offset?: boolean
        positionVisibleWhen?: KitVisibleWhen
        rotationVisibleWhen?: KitVisibleWhen
        scalingVisibleWhen?: KitVisibleWhen
        offsetVisibleWhen?: KitVisibleWhen
      } = true,
): Record<string, RawOptionEntry> {
  const cfg =
    typeof opts === "boolean"
      ? { position: true, rotation: opts, scaling: true, offset: false }
      : opts
  return {
    ...(cfg.position !== false
      ? {
          position: {
            label: "位置",
            group: "变换",
            type: "json",
            defaultValue: [0, 0, 0],
            ...(cfg.positionVisibleWhen ? { visibleWhen: cfg.positionVisibleWhen } : {}),
          } satisfies RawOptionEntry,
        }
      : {}),
    ...(cfg.rotation
      ? {
          rotation: {
            label: "旋转",
            group: "变换",
            type: "json",
            defaultValue: [0, 0, 0],
            ...(cfg.rotationVisibleWhen ? { visibleWhen: cfg.rotationVisibleWhen } : {}),
          } satisfies RawOptionEntry,
        }
      : {}),
    ...(cfg.scaling
      ? {
          scaling: {
            label: "缩放",
            group: "变换",
            type: "json",
            defaultValue: [1, 1, 1],
            ...(cfg.scalingVisibleWhen ? { visibleWhen: cfg.scalingVisibleWhen } : {}),
          } satisfies RawOptionEntry,
        }
      : {}),
    ...(cfg.offset
      ? {
          offset: {
            label: "偏移",
            group: "变换",
            type: "json",
            defaultValue: [0, 1, 0],
            ...(cfg.offsetVisibleWhen ? { visibleWhen: cfg.offsetVisibleWhen } : {}),
          } satisfies RawOptionEntry,
        }
      : {}),
  }
}

const SYNTHETIC_3D_PIECE_SCHEMAS: Record<string, Record<string, RawOptionEntry>> = {
  // 全景天空 (摄影半球 | v4.7.14)
  panorama: {
    enable: { label: "是否显示", group: "基础设置", type: "boolean", defaultValue: true },
    "panorama-texture-type": {
      label: "环境贴图类型",
      group: "基础设置",
      type: "select",
      defaultValue: "single",
      options: [
        { label: "单张贴图", value: "single" },
        { label: "立方体贴图", value: "multi" },
      ],
    },
    "panorama-type-video": {
      label: "贴图类型",
      group: "基础设置",
      type: "select",
      defaultValue: "image",
      options: [
        { label: "图片", value: "image" },
        { label: "视频", value: "video" },
      ],
      visibleWhen: { key: "panorama-texture-type", equals: "single" },
    },
    "panorama-texture": {
      label: "环境贴图",
      group: "基础设置",
      type: "file",
      defaultValue: "",
      visibleWhen: { key: "panorama-texture-type", equals: "single" },
    },
    "panorama-texture-video": {
      label: "视频贴图",
      group: "基础设置",
      type: "file",
      defaultValue: "",
      visibleWhen: { key: "panorama-texture-type", equals: "single" },
    },
    "panorama-textures-cluster": {
      label: "环境贴图",
      group: "基础设置",
      type: "json",
      defaultValue: {},
      visibleWhen: { key: "panorama-texture-type", equals: "multi" },
    },
    "panorama-color": {
      label: "环境颜色",
      group: "基础设置",
      type: "color",
      defaultValue: "#FFFFFFFF",
      visibleWhen: { key: "panorama-texture-type", equals: "single" },
    },
    "skybox-color": {
      label: "环境颜色",
      group: "基础设置",
      type: "color",
      defaultValue: "#000000",
      visibleWhen: { key: "panorama-texture-type", equals: "multi" },
    },
    "panorama-texture-intensity": {
      label: "环境贴图强度",
      group: "基础设置",
      type: "number",
      defaultValue: 1,
      min: 0,
      max: 100,
      step: 0.1,
    },
    "follow-camera": {
      label: "跟随相机",
      group: "摄影半球",
      type: "select",
      defaultValue: "cam-main",
    },
    "allow-pick": {
      label: "允许点击",
      group: "其他",
      type: "boolean",
      defaultValue: true,
    },
  },

  // P38: Volumetric Cloud
  "volumetric-cloud": {
    enable: { label: "启用体积云", group: "基础设置", type: "boolean", defaultValue: true },
    "cloud-density": { label: "云层密度", group: "体积云", type: "number", defaultValue: 1, min: 0, max: 5, step: 0.05 },
    "cloud-scale": { label: "云团缩放", group: "体积云", type: "number", defaultValue: 3, min: 0.1, max: 20, step: 0.1 },
    "cloud-speed": { label: "飘动速度", group: "体积云", type: "number", defaultValue: 0.5, min: 0, max: 10, step: 0.1 },
    "cloud-color": { label: "云体颜色", group: "体积云", type: "color", defaultValue: "#8FBBFF66" },
    "density-map": { label: "密度贴图", group: "体积云", type: "file", defaultValue: "" },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 120, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },

  // Canonical 1:1 ShanHaiBi v4.7.14 Camera Schemas live in CANONICAL_CAMERA_PIECE_SCHEMAS below.
  "cesium-camera": {
    enable: { label: "启用相机", group: "基础设置", type: "boolean", defaultValue: true },
    "earth-perspective": { label: "地球球面视角同步", group: "Cesium 同步", type: "boolean", defaultValue: true },
    fov: { label: "视场角 (FOV)", group: "基础设置", type: "number", defaultValue: 45, min: 5, max: 170 },
    "z-distance": { label: "裁剪面 (近/远)", group: "基础设置", type: "json", defaultValue: [0.5, 50000] },
    "screen-offset": { label: "屏幕偏移", group: "基础设置", type: "json", defaultValue: [0, 0] },
    "perspective-vector": { label: "经纬高视点参数", group: "Cesium 同步", type: "json", defaultValue: [120, 30.28, 1000] },
    "camera-distance-check": { label: "距离检测", group: "空间位置检测", type: "boolean", defaultValue: false },
    "check-camera": { label: "检测对象", group: "空间位置检测", type: "select", defaultValue: "cam-main", visibleWhen: { key: "camera-distance-check", equals: true } },
  },

  // P39 v2: Primitives & Parametric Lines
  sphere: {
    enable: { label: "显示模型", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    diameter: { label: "直径", group: "几何参数", type: "number", defaultValue: 1.5, min: 0.05, max: 10000, step: 0.1 },
    segments: { label: "分段数", group: "几何参数", type: "number", defaultValue: 24, min: 4, max: 128, step: 1 },
    hemisphere: { label: "截取半圆", group: "几何参数", type: "boolean", defaultValue: false },
    arc: { label: "水平弧度比例", group: "几何参数", type: "number", defaultValue: 1, min: 0.05, max: 1, step: 0.05 },
    slice: { label: "垂直切片比例", group: "几何参数", type: "number", defaultValue: 1, min: 0.05, max: 1, step: 0.05 },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
    pickable: { label: "允许拾取", group: "交互检测", type: "boolean", defaultValue: true },
    "highlight-on-pick": { label: "选中高亮", group: "交互检测", type: "boolean", defaultValue: false },
    "highlight-color": { label: "高亮颜色", group: "交互检测", type: "color", defaultValue: "#38bdf8", visibleWhen: { key: "highlight-on-pick", equals: true } },
    castShadows: { label: "投射阴影", group: "渲染", type: "boolean", defaultValue: true },
    receiveShadows: { label: "接收阴影", group: "渲染", type: "boolean", defaultValue: true },
    room: { label: "房间包围盒", group: "渲染", type: "boolean", defaultValue: false },
    "heat-distortion": { label: "热扭曲遮罩", group: "渲染", type: "boolean", defaultValue: false },
    "receive-decal": { label: "接收贴花", group: "渲染", type: "boolean", defaultValue: true },
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
  },
  cylinder: {
    enable: { label: "显示模型", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    height: { label: "高度", group: "几何参数", type: "number", defaultValue: 2.2, min: 0.05, max: 10000, step: 0.1 },
    diameterTop: { label: "顶部直径", group: "几何参数", type: "number", defaultValue: 1.4, min: 0, max: 10000, step: 0.1 },
    diameterBottom: { label: "底部直径", group: "几何参数", type: "number", defaultValue: 1.4, min: 0, max: 10000, step: 0.1 },
    tessellation: { label: "圆周细分", group: "几何参数", type: "number", defaultValue: 24, min: 3, max: 128, step: 1 },
    subdivisions: { label: "高度细分", group: "几何参数", type: "number", defaultValue: 1, min: 1, max: 64, step: 1 },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
    pickable: { label: "允许拾取", group: "交互检测", type: "boolean", defaultValue: true },
    castShadows: { label: "投射阴影", group: "渲染", type: "boolean", defaultValue: true },
    receiveShadows: { label: "接收阴影", group: "渲染", type: "boolean", defaultValue: true },
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
  },
  cone: {
    enable: { label: "显示模型", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    height: { label: "高度", group: "几何参数", type: "number", defaultValue: 2.2, min: 0.05, max: 10000, step: 0.1 },
    diameterBottom: { label: "底部直径", group: "几何参数", type: "number", defaultValue: 1.4, min: 0.05, max: 10000, step: 0.1 },
    tessellation: { label: "圆周细分", group: "几何参数", type: "number", defaultValue: 24, min: 3, max: 128, step: 1 },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
    pickable: { label: "允许拾取", group: "交互检测", type: "boolean", defaultValue: true },
    castShadows: { label: "投射阴影", group: "渲染", type: "boolean", defaultValue: true },
    receiveShadows: { label: "接收阴影", group: "渲染", type: "boolean", defaultValue: true },
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
  },
  "polygon-plane": {
    enable: { label: "显示模型", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    "polygon-points": { label: "顶点列表", group: "几何参数", type: "text", defaultValue: "" },
    sideOrientation: {
      label: "面朝向",
      group: "几何参数",
      type: "select",
      defaultValue: "double",
      options: [
        { label: "双面", value: "double" },
        { label: "正面", value: "front" },
        { label: "背面", value: "back" },
      ],
    },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
    pickable: { label: "允许拾取", group: "交互检测", type: "boolean", defaultValue: true },
    castShadows: { label: "投射阴影", group: "渲染", type: "boolean", defaultValue: false },
    receiveShadows: { label: "接收阴影", group: "渲染", type: "boolean", defaultValue: true },
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
  },
  "curved-patch": {
    enable: { label: "显示模型", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    width: { label: "宽度", group: "几何参数", type: "number", defaultValue: 2.8, min: 0.1, max: 10000, step: 0.1 },
    height: { label: "高度", group: "几何参数", type: "number", defaultValue: 1.8, min: 0.1, max: 10000, step: 0.1 },
    radius: { label: "曲率半径", group: "几何参数", type: "number", defaultValue: 3, min: 0.1, max: 10000, step: 0.1 },
    arc: { label: "包角比例", group: "几何参数", type: "number", defaultValue: 0.5, min: 0.05, max: 1, step: 0.05 },
    subdivisions: { label: "细分段数", group: "几何参数", type: "number", defaultValue: 24, min: 4, max: 128, step: 1 },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
    pickable: { label: "允许拾取", group: "交互检测", type: "boolean", defaultValue: true },
    castShadows: { label: "投射阴影", group: "渲染", type: "boolean", defaultValue: true },
    receiveShadows: { label: "接收阴影", group: "渲染", type: "boolean", defaultValue: true },
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
  },
  "parametric-line": {
    enable: { label: "显示线条", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    lineType: {
      label: "线条类型",
      group: "线条样式",
      type: "select",
      defaultValue: "solid",
      options: [
        { label: "实线", value: "solid" },
        { label: "虚线", value: "dashed" },
        { label: "线段组", value: "segmentGroup" },
      ],
    },
    color: { label: "线条颜色", group: "线条样式", type: "color", defaultValue: "#38bdf8" },
    lineWidth: { label: "线宽 (px)", group: "线条样式", type: "number", defaultValue: 2, min: 0.5, max: 50, step: 0.5 },
    dashSize: { label: "虚线实段", group: "线条样式", type: "number", defaultValue: 0.6, min: 0.05, max: 100, visibleWhen: { key: "lineType", equals: "dashed" } },
    gapSize: { label: "虚线间隔", group: "线条样式", type: "number", defaultValue: 0.4, min: 0.05, max: 100, visibleWhen: { key: "lineType", equals: "dashed" } },
    useVertexColor: { label: "使用顶点色", group: "线条样式", type: "boolean", defaultValue: false },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },

  // P39 v2: GIS / Terrain / Water / Surface
  "gis-layer": {
    enable: { label: "是否显示", group: "基础设置", type: "boolean", defaultValue: true },
    globeColor: { label: "地球颜色", group: "基础设置", type: "color", defaultValue: "#0b1628" },
    cesiumToken: { label: "Cesium 令牌 (Token)", group: "全局Token", type: "text", defaultValue: "" },
    arcgisToken: { label: "ArcGIS 令牌 (Token)", group: "全局Token", type: "text", defaultValue: "" },
    depthTestAgainstTerrain: { label: "地形产生遮挡", group: "Cesium 设置", type: "boolean", defaultValue: false },
    shadows: { label: "启用阴影", group: "Cesium 设置", type: "boolean", defaultValue: false },
    enableLighting: { label: "估算法向", group: "Cesium 设置", type: "boolean", defaultValue: false },
    wireframe: { label: "显示线框", group: "Cesium 设置", type: "boolean", defaultValue: false },
    infoBox: { label: "信息窗 (infoBox)", group: "Cesium 设置", type: "boolean", defaultValue: false },
    selectionIndicator: { label: "选中指示器 (selectionIndicator)", group: "Cesium 设置", type: "boolean", defaultValue: false },
    splitEnabled: { label: "启用分割线", group: "Cesium 设置", type: "boolean", defaultValue: false },
    coordCompat: { label: "坐标转换兼容", group: "Cesium 设置", type: "boolean", defaultValue: false },
    useFilter: { label: "使用滤镜", group: "地图滤镜", type: "boolean", defaultValue: false },
    filterGrayscale: { label: "灰度", group: "地图滤镜", type: "number", defaultValue: 0, min: 0, max: 100, step: 1 },
    filterInvert: { label: "反转", group: "地图滤镜", type: "number", defaultValue: 0, min: 0, max: 100, step: 1 },
    filterSepia: { label: "深褐色", group: "地图滤镜", type: "number", defaultValue: 0, min: 0, max: 100, step: 1 },
    filterHueRotate: { label: "色相旋转", group: "地图滤镜", type: "number", defaultValue: 0, min: -180, max: 180, step: 1 },
    filterSaturate: { label: "饱和度", group: "地图滤镜", type: "number", defaultValue: 100, min: 0, max: 300, step: 1 },
    filterBrightness: { label: "线性乘法", group: "地图滤镜", type: "number", defaultValue: 100, min: 0, max: 300, step: 1 },
    filterContrast: { label: "对比度", group: "地图滤镜", type: "number", defaultValue: 100, min: 0, max: 300, step: 1 },
  },
  "gis-imagery": {
    enable: { label: "显示影像", group: "影像服务", type: "boolean", defaultValue: true },
    serviceMode: {
      label: "影像服务",
      group: "影像服务",
      type: "select",
      defaultValue: "test",
      options: [
        { label: "测试地址", value: "test" },
        { label: "自定义", value: "custom" },
      ],
    },
    provider: {
      label: "服务类型",
      group: "影像服务",
      type: "select",
      defaultValue: "urlTemplate",
      options: [
        { label: "URL模板", value: "urlTemplate" },
        { label: "WMTS", value: "wmts" },
        { label: "ArcGIS", value: "arcgis" },
        { label: "SuperMap (超图)", value: "supermap" },
        { label: "Cesium Ion", value: "cesiumIon" },
        { label: "内置影像", value: "preset" },
      ],
    },
    urlTemplate: { label: "服务地址 (URL)", group: "影像服务", type: "text", defaultValue: "" },
    projection: {
      label: "地图投影",
      group: "影像服务",
      type: "select",
      defaultValue: "webMercator",
      options: [
        { label: "Web墨卡托投影", value: "webMercator" },
        { label: "平面Carree投影", value: "plateCarree" },
        { label: "自定义地方坐标系", value: "customLocal" },
      ],
    },
    maxLod: { label: "最大层级", group: "影像服务", type: "number", defaultValue: 18, min: 0, max: 24, step: 1 },
    level0TilesX: { label: "0级瓦片数量 X", group: "影像服务", type: "number", defaultValue: 1, min: 1, max: 16, step: 1 },
    level0TilesY: { label: "0级瓦片数量 Y", group: "影像服务", type: "number", defaultValue: 1, min: 1, max: 16, step: 1 },
    isTestImagery: { label: "内置测试影像", group: "影像服务", type: "boolean", defaultValue: false },
    opacity: { label: "不透明度", group: "色彩与透明度", type: "number", defaultValue: 1, min: 0, max: 1, step: 0.05 },
    brightness: { label: "亮度", group: "色彩与透明度", type: "number", defaultValue: 1, min: 0, max: 5, step: 0.05 },
    contrast: { label: "对比度", group: "色彩与透明度", type: "number", defaultValue: 1, min: 0, max: 5, step: 0.05 },
    saturation: { label: "饱和度", group: "色彩与透明度", type: "number", defaultValue: 1, min: 0, max: 5, step: 0.05 },
    hue: { label: "色相偏移", group: "色彩与透明度", type: "number", defaultValue: 0, min: -180, max: 180, step: 1 },
    wmtsLayer: { label: "WMTS 图层", group: "WMTS 与范围", type: "text", defaultValue: "" },
    wmtsStyle: { label: "WMTS 样式", group: "WMTS 与范围", type: "text", defaultValue: "default" },
    wmtsTileMatrixSet: { label: "瓦片矩阵集", group: "WMTS 与范围", type: "text", defaultValue: "w" },
    westDeg: { label: "西经边界", group: "WMTS 与范围", type: "number", defaultValue: -180, min: -180, max: 180, step: 0.1 },
    southDeg: { label: "南纬边界", group: "WMTS 与范围", type: "number", defaultValue: -85, min: -90, max: 90, step: 0.1 },
    eastDeg: { label: "东经边界", group: "WMTS 与范围", type: "number", defaultValue: 180, min: -180, max: 180, step: 0.1 },
    northDeg: { label: "北纬边界", group: "WMTS 与范围", type: "number", defaultValue: 85, min: -90, max: 90, step: 0.1 },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },
  "gis-terrain": {
    enable: { label: "显示地形", group: "基础设置", type: "boolean", defaultValue: true },
    serviceMode: {
      label: "地形服务",
      group: "GIS 地形",
      type: "select",
      defaultValue: "test",
      options: [
        { label: "测试地址", value: "test" },
        { label: "自定义", value: "custom" },
      ],
    },
    provider: {
      label: "地形源",
      group: "GIS 地形",
      type: "select",
      defaultValue: "cesiumTerrain",
      options: [
        { label: "Cesium 全球地形", value: "cesiumTerrain" },
        { label: "ArcGIS 地形", value: "arcgisTerrain" },
        { label: "内置地形", value: "preset" },
        { label: "URL 模板", value: "urlTemplate" },
      ],
    },
    "url-template": { label: "服务地址模板", group: "GIS 地形", type: "text", defaultValue: "", visibleWhen: { key: "provider", equals: "urlTemplate" } },
    requestVertexNormals: { label: "请求光照信息", group: "GIS 地形", type: "boolean", defaultValue: true },
    requestWaterMask: { label: "显示水面", group: "GIS 地形", type: "boolean", defaultValue: false },
    exaggeration: { label: "高程夸张系数", group: "GIS 地形", type: "number", defaultValue: 1, min: 0.1, max: 20, step: 0.1 },
    flattenPolygons: { label: "启用地形压平", group: "GIS 地形", type: "boolean", defaultValue: false },
    flattenHeight: { label: "压平目标高程", group: "GIS 地形", type: "number", defaultValue: 0, min: -5000, max: 9000, visibleWhen: { key: "flattenPolygons", equals: true } },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },
  tiles3d: {
    enable: { label: "显示倾斜摄影", group: "基础设置", type: "boolean", defaultValue: true },
    tilesetUrl: { label: "Tileset 清单路径", group: "3D Tiles", type: "file", defaultValue: "/kits/assets/tileset.json" },
    maximumScreenSpaceError: { label: "最大屏幕误差", group: "3D Tiles", type: "number", defaultValue: 16, min: 1, max: 128, step: 1 },
    skipLevelOfDetail: { label: "跳级 LOD 加载", group: "3D Tiles", type: "boolean", defaultValue: true },
    lightingOverride: { label: "覆盖模型自发光/光照", group: "3D Tiles", type: "boolean", defaultValue: false },
    monomerEnabled: { label: "开启单体化区块", group: "单体化", type: "boolean", defaultValue: false },
    monomerHighlightColor: { label: "单体化高亮色", group: "单体化", type: "color", defaultValue: "#38bdf888", visibleWhen: { key: "monomerEnabled", equals: true } },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },
  "gis-vector": {
    enable: { label: "显示矢量层", group: "基础设置", type: "boolean", defaultValue: true },
    format: {
      label: "数据格式",
      group: "矢量配置",
      type: "select",
      defaultValue: "geojson",
      options: [
        { label: "GeoJSON", value: "geojson" },
        { label: "WFS", value: "wfs" },
        { label: "MVT", value: "mvt" },
        { label: "Shapefile (.shp)", value: "shapefile" },
      ],
    },
    url: { label: "矢量数据源地址", group: "矢量配置", type: "file", defaultValue: "" },
    color: { label: "填充颜色", group: "矢量样式", type: "color", defaultValue: "#38bdf8" },
    strokeColor: { label: "描边颜色", group: "矢量样式", type: "color", defaultValue: "#ffffff" },
    strokeWidth: { label: "线宽", group: "矢量样式", type: "number", defaultValue: 2, min: 0.5, max: 20, step: 0.5 },
    extrudeField: { label: "拉伸高度字段", group: "矢量样式", type: "text", defaultValue: "height" },
    extrudeScale: { label: "拉伸倍率", group: "矢量样式", type: "number", defaultValue: 1, min: 0, max: 100, step: 0.1 },
    showLabel: { label: "显示要素标注", group: "标注", type: "boolean", defaultValue: false },
    labelField: { label: "标注字段", group: "标注", type: "text", defaultValue: "name" },
    labelTemplate: { label: "标注模板", group: "标注", type: "text", defaultValue: "{name}" },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },
  water: {
    ...buildSurfaceBasicEntries(),
    alphaIndex: { label: "alphaIndex", group: "基础设置", type: "number", defaultValue: Number.MAX_VALUE, step: 1 },
    "curve-polygon": {
      label: "曲线开关",
      group: "基础设置",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "waterKind", oneOf: ["lake", "pool"] },
    },
    "ground-size": {
      label: "尺寸",
      group: "水",
      type: "json",
      defaultValue: [1000, 1000],
      visibleWhen: { key: "waterKind", equals: "ocean" },
    },
    "ground-subdivisions": {
      label: "分段数",
      group: "水",
      type: "number",
      defaultValue: 100,
      min: 1,
      max: 512,
      step: 1,
      visibleWhen: { key: "waterKind", equals: "ocean" },
    },
    "width-scale": {
      label: "宽度比例",
      group: "曲线面片",
      type: "number",
      defaultValue: 1,
      min: 0.1,
      max: 20,
      step: 0.1,
      visibleWhen: { key: "waterKind", equals: "river" },
    },
    smooth: {
      label: "平滑度",
      group: "曲线面片",
      type: "number",
      defaultValue: 0.5,
      min: 0,
      max: 1,
      step: 0.05,
      visibleWhen: { key: "waterKind", equals: "river" },
    },
    close: {
      label: "是否闭合",
      group: "曲线面片",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "waterKind", equals: "river" },
    },
    "foam-width": {
      label: "白沫宽度",
      group: "水体参数",
      type: "number",
      defaultValue: 1,
      min: 0,
      max: 10,
      step: 0.05,
      visibleWhen: { key: "hasSurfaceWaterMaterial", notEquals: true },
    },
    "flow-dir": {
      label: "水流方向",
      group: "水体参数",
      type: "json",
      defaultValue: [1, 0],
      visibleWhen: { key: "hasSurfaceWaterMaterial", notEquals: true },
    },
    ...buildSurfacePanelEntries(),
    ...buildSurfacePhysicsEntries(),
    ...buildSurfaceSpatialEntries({ includeDistanceRange: true, includeHideInOut: true }),
    ...buildSurfaceTransformEntries({
      position: true,
      rotation: true,
      scaling: true,
      offset: true,
      positionVisibleWhen: { key: "waterKind", oneOf: ["ocean", "river"] },
      rotationVisibleWhen: { key: "waterKind", oneOf: ["ocean", "river"] },
      scalingVisibleWhen: { key: "waterKind", equals: "ocean" },
      offsetVisibleWhen: { key: "waterKind", oneOf: ["lake", "pool"] },
    }),
  },
  "shallow-water": {
    "simulation-range-width": {
      label: "模拟区域宽度",
      group: "模拟",
      type: "number",
      defaultValue: 64,
      min: 1,
      max: 1024,
      step: 1,
      unit: "米",
    },
    "simulation-range-height": {
      label: "模拟区域长度",
      group: "模拟",
      type: "number",
      defaultValue: 64,
      min: 1,
      max: 1024,
      step: 1,
      unit: "米",
    },
    "simulation-precision": { label: "模拟精度", group: "模拟", type: "number", defaultValue: 1, min: 0.01, max: 20, step: 0.01 },
    "update-times-per-frame": { label: "模拟更新速度", group: "模拟", type: "number", defaultValue: 5, min: 0, max: 20, step: 1 },
    "heightmap-update-frequency": { label: "地形图更新频率", group: "模拟", type: "number", defaultValue: 0.4, min: 0, max: 5, step: 0.01 },
    "shallow-water-alpha-index": { label: "alphaIndex", group: "模拟", type: "number", defaultValue: Number.MAX_VALUE, step: 1 },
    "gis-capture": { label: "GIS深度图路径", group: "模拟", type: "file", defaultValue: "" },
    "heatmap-enabled": { label: "启用热力图", group: "水流热力图", type: "boolean", defaultValue: false },
    "heatmap-max-speed": {
      label: "最大流速",
      group: "水流热力图",
      type: "number",
      defaultValue: 1,
      min: 0.01,
      max: 5,
      step: 0.01,
      unit: "m/s",
      visibleWhen: { key: "heatmap-enabled", equals: true },
    },
    "heatmap-start-color": {
      label: "热力图低速颜色",
      group: "水流热力图",
      type: "color",
      defaultValue: "#0000ff",
      visibleWhen: { key: "heatmap-enabled", equals: true },
    },
    "heatmap-end-color": {
      label: "热力图高速颜色",
      group: "水流热力图",
      type: "color",
      defaultValue: "#ff0000",
      visibleWhen: { key: "heatmap-enabled", equals: true },
    },
    ...buildSurfacePhysicsEntries(),
    ...buildSurfaceSpatialEntries(),
    ...buildSurfaceTransformEntries({ position: true, rotation: true }),
  },
  "water-producer": {
    "water-produce-range-size": { label: "出水区域大小", group: "出水点", type: "json", defaultValue: [10, 10] },
    "water-producer-ignore-y": { label: "忽略 Y 轴", group: "出水点", type: "boolean", defaultValue: false },
    "water-producer-rise-height": {
      label: "抬高水面高度",
      group: "出水点",
      type: "number",
      defaultValue: 0.01,
      min: 0,
      max: 100,
      step: 0.01,
      unit: "米",
      visibleWhen: { key: "water-producer-ignore-y", equals: true },
    },
    "flow-rate": { label: "出水流量", group: "出水点", type: "number", defaultValue: 5, min: 0.1, max: 500, step: 0.5 },
    ...buildSurfacePhysicsEntries(),
    ...buildSurfaceTransformEntries({ position: true }),
  },
  terrain: {
    ...buildSurfaceBasicEntries(),
    subdivisions: { label: "分段数", group: "地形", type: "number", defaultValue: 100, min: 1, max: 512, step: 1 },
    width: { label: "宽度", group: "地形", type: "number", defaultValue: 1000, min: 0.1, max: 20000, step: 1 },
    height: { label: "高度", group: "地形", type: "number", defaultValue: 1000, min: 0.1, max: 20000, step: 1 },
    heightmapUrl: { label: "地形高度图", group: "地形", type: "file", defaultValue: "" },
    heightmapMaxHeight: { label: "最大高度", group: "地形", type: "number", defaultValue: 100, min: 0.1, max: 2000, step: 1 },
    "terrain-json-path": { label: "高度Json路径", group: "地形", type: "file", defaultValue: "" },
    ...buildSurfacePanelEntries(),
    ...buildSurfacePhysicsEntries(),
    ...buildSurfaceSpatialEntries({ includeDistanceRange: true, includeHideInOut: true, includeCheckCamera: true }),
    ...buildSurfaceTransformEntries({ position: true }),
  },
  "material-brush": {
    ...buildSurfaceBasicEntries(),
    alphaIndex: { label: "alphaIndex", group: "基础设置", type: "number", defaultValue: Number.MAX_VALUE, step: 1 },
    "texture-size": {
      label: "贴图尺寸",
      group: "材质笔刷",
      type: "select",
      defaultValue: "1024",
      options: [
        { label: "1024 * 1024", value: "1024" },
        { label: "2048 * 2048", value: "2048" },
        { label: "4096 * 4096", value: "4096" },
      ],
    },
    "water-mask-texture": { label: "水体遮罩贴图", group: "材质笔刷", type: "file", defaultValue: "" },
    "water-capture-mesh": { label: "地形截取网格", group: "材质笔刷", type: "text", defaultValue: "" },
    "brush-radius": { label: "笔刷半径", group: "材质笔刷", type: "number", defaultValue: 4, min: 0.2, max: 200, step: 0.2 },
    "paint-density": { label: "绘制强度", group: "材质笔刷", type: "number", defaultValue: 1, min: 0.05, max: 5, step: 0.05 },
    blendStrength: { label: "边缘羽化混合", group: "材质笔刷", type: "number", defaultValue: 0.75, min: 0, max: 1, step: 0.05 },
    targetMaterialId: { label: "目标材质ID", group: "材质笔刷", type: "text", defaultValue: "" },
    ...buildSurfacePanelEntries(),
    ...buildSurfacePhysicsEntries(),
    ...buildSurfaceSpatialEntries({ includeDistanceRange: true, includeHideInOut: true }),
    ...buildSurfaceTransformEntries({ position: true, scaling: true }),
  },
  "terrain-material-layer": {
    "albedo-texture": { label: "基础贴图", group: "基本设置", type: "file", defaultValue: "" },
    "bump-texture": { label: "法线贴图", group: "基本设置", type: "file", defaultValue: "" },
    "mix-terrain-texture": { label: "混合权重图", group: "基本设置", type: "file", defaultValue: "" },
    "texture-uvScale": { label: "UV缩放", group: "基本设置", type: "json", defaultValue: [1, 1] },
  },

  // P39 v2: Plotting / Animations / Lights / AO
  pipeline: {
    enable: { label: "显示管道", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    "pipe-radius": { label: "管道半径", group: "管道参数", type: "number", defaultValue: 0.25, min: 0.01, max: 100, step: 0.05 },
    offset: { label: "整体偏移", group: "管道参数", type: "json", defaultValue: [0, 0, 0] },
    "lod-distance": { label: "LOD 距离", group: "管道参数", type: "number", defaultValue: 10000, min: 10, max: 100000 },
    "connect-segments": { label: "平滑连接拐角", group: "管道参数", type: "boolean", defaultValue: true },
    "albedo-texture": { label: "基础贴图", group: "材质贴图", type: "file", defaultValue: "" },
    "alpha-texture": { label: "透明贴图", group: "材质贴图", type: "file", defaultValue: "" },
    "emissive-texture": { label: "自发光贴图", group: "材质贴图", type: "file", defaultValue: "" },
    "rough-metal-texture": { label: "粗糙金属贴图", group: "材质贴图", type: "file", defaultValue: "" },
    "animation-speed": { label: "流动速度", group: "材质贴图", type: "number", defaultValue: 1, min: -20, max: 20, step: 0.1 },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },
  streamer: {
    enable: { label: "显示流光", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    "streamer-width": { label: "流光宽度", group: "流光参数", type: "number", defaultValue: 2, min: 0.05, max: 100, step: 0.1 },
    offset: { label: "高度偏移", group: "流光参数", type: "json", defaultValue: [0, 0, 0] },
    smoothness: { label: "曲线平滑度", group: "流光参数", type: "number", defaultValue: 1, min: 0, max: 5, step: 0.1 },
    "animation-speed": { label: "流动速度", group: "流光参数", type: "number", defaultValue: 100, min: 0, max: 1000, step: 5 },
    direction: {
      label: "流动方向",
      group: "流光参数",
      type: "select",
      defaultValue: "forward",
      options: [
        { label: "正向", value: "forward" },
        { label: "反向", value: "reverse" },
      ],
    },
    "albedo-texture": { label: "流光贴图", group: "流光样式", type: "file", defaultValue: "" },
    "emissive-intensity": { label: "发光强度", group: "流光样式", type: "number", defaultValue: 1.5, min: 0, max: 20, step: 0.1 },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },
  polygon: {
    enable: { label: "显示多边形", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    curved: { label: "曲面贴合", group: "多边形参数", type: "boolean", defaultValue: false },
    thickness: { label: "挤出厚度", group: "多边形参数", type: "number", defaultValue: 0.2, min: 0, max: 1000, step: 0.05 },
    color: { label: "填充颜色", group: "多边形参数", type: "color", defaultValue: "#38bdf8" },
    "albedo-texture": { label: "表面贴图", group: "多边形参数", type: "file", defaultValue: "" },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },
  "video-fusion": {
    enable: { label: "启用视频融合", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    "fusion-kind": {
      label: "融合模式",
      group: "视频投影",
      type: "select",
      defaultValue: "projection",
      options: [
        { label: "三维投影融合", value: "projection" },
        { label: "空间平面融合", value: "plane" },
      ],
    },
    "video-url": { label: "视频流/文件地址", group: "视频投影", type: "file", defaultValue: "" },
    fov: { label: "投影视场角", group: "视频投影", type: "number", defaultValue: 45, min: 5, max: 150, visibleWhen: { key: "fusion-kind", equals: "projection" } },
    "video-size": { label: "平面宽高", group: "视频投影", type: "json", defaultValue: [16, 9], visibleWhen: { key: "fusion-kind", equals: "plane" } },
    near: { label: "近裁剪面", group: "视频投影", type: "number", defaultValue: 0.5, min: 0.05, max: 1000 },
    far: { label: "远裁剪面", group: "视频投影", type: "number", defaultValue: 200, min: 1, max: 10000 },
    "depth-bias": { label: "深度偏移", group: "视频投影", type: "number", defaultValue: 0.001, min: 0, max: 1, step: 0.0005 },
    alpha: { label: "不透明度", group: "视频样式", type: "number", defaultValue: 1, min: 0, max: 1, step: 0.05 },
    "alpha-map": { label: "透明遮罩图", group: "视频样式", type: "file", defaultValue: "" },
    "affect-targets": { label: "投影接收目标", group: "relation", type: "text", defaultValue: "" },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },
  "military-plot": {
    enable: { label: "显示态势标绘", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅夜间显示", group: "基础设置", type: "boolean", defaultValue: false },
    "symbol-kind": {
      label: "态势符号类型",
      group: "态势参数",
      type: "select",
      defaultValue: "arrow",
      options: [
        { label: "进攻箭头", value: "arrow" },
        { label: "钳击箭头", value: "pincer" },
        { label: "直箭头", value: "straightArrow" },
        { label: "防御区域", value: "defenseZone" },
        { label: "集结/攻击线", value: "attackLine" },
      ],
    },
    color: { label: "边线颜色", group: "态势参数", type: "color", defaultValue: "#ef4444" },
    "fill-color": { label: "填充颜色", group: "态势参数", type: "color", defaultValue: "#ef444444" },
    "stroke-width": { label: "边线宽度", group: "态势参数", type: "number", defaultValue: 2, min: 0.5, max: 20, step: 0.5 },
    animated: { label: "动态脉冲", group: "态势参数", type: "boolean", defaultValue: false },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    scaling: { label: "缩放", group: "变换", type: "json", defaultValue: [1, 1, 1] },
  },
  "ao-region": {
    center: { label: "区域中心", group: "基础设置", type: "json", defaultValue: [0, 0, 0] },
    size: { label: "区域大小", group: "基础设置", type: "json", defaultValue: [100, 100, 100] },
    enable: { label: "开启AO区域", group: "基础设置", type: "boolean", defaultValue: true },
    intensity: { label: "AO强度", group: "基础设置", type: "number", defaultValue: 1, min: 0, max: 1, step: 0.05 },
    maxTextureLimit: {
      label: "最大贴图限制",
      group: "基础设置",
      type: "select",
      defaultValue: "4096",
      options: [
        { label: "2048", value: "2048" },
        { label: "4096", value: "4096" },
        { label: "8192", value: "8192" },
      ],
    },
    precision: { label: "精度", group: "基础设置", type: "number", defaultValue: 0.1, min: 0.01, max: 1, step: 0.01 },
    radius: { label: "采样半径", group: "基础设置", type: "number", defaultValue: 2, min: 0.1, max: 50, step: 0.1, hidden: true },
  },
  "path-animation": {
    enable: { label: "启用路径动画", group: "基础设置", type: "boolean", defaultValue: true },
    "target-id": { label: "绑定节点ID", group: "路径设置", type: "select", defaultValue: "" },
    waypoints: {
      label: "路径点",
      group: "路径设置",
      type: "json",
      defaultValue: [
        [-3, 0.5, -2],
        [0, 0.5, 2],
        [3, 0.5, -2],
      ],
    },
    "trail-kind": {
      label: "轨迹形态",
      group: "路径设置",
      type: "select",
      defaultValue: "pipe",
      options: [
        { label: "三维管道", value: "pipe" },
        { label: "平面轨迹", value: "plane" },
      ],
    },
    "trail-size": { label: "轨迹粗细", group: "路径设置", type: "number", defaultValue: 0.5, min: 0.02, max: 50, step: 0.05 },
    "passed-texture": { label: "已走过贴图", group: "路径设置", type: "file", defaultValue: "" },
    "unpassed-texture": { label: "未走过贴图", group: "路径设置", type: "file", defaultValue: "" },
    "play-animation": { label: "自动播放", group: "播放控制", type: "boolean", defaultValue: true },
    "animation-loop": { label: "循环播放", group: "播放控制", type: "boolean", defaultValue: true },
    "animation-speed": { label: "播放倍速", group: "播放控制", type: "number", defaultValue: 1, min: 0, max: 20, step: 0.1 },
    "start-frame": { label: "起始进度", group: "播放控制", type: "number", defaultValue: 0, min: 0, max: 100 },
    "end-frame": { label: "结束进度", group: "播放控制", type: "number", defaultValue: 100, min: 0, max: 100 },
  },
  "layer-animation": {
    enable: { label: "启用分层动画", group: "基础设置", type: "boolean", defaultValue: true },
    "target-building": { label: "目标建筑节点ID", group: "分层设置", type: "select", defaultValue: "" },
    "initial-expand": { label: "初始展开", group: "分层设置", type: "boolean", defaultValue: false },
    "expand-speed": { label: "展开速度", group: "分层设置", type: "number", defaultValue: 5, min: 0.1, max: 50, step: 0.5 },
    "collapse-speed": { label: "收起速度", group: "分层设置", type: "number", defaultValue: 5, min: 0.1, max: 50, step: 0.5 },
    "expand-distance": { label: "层间展开距离", group: "分层设置", type: "number", defaultValue: 2, min: 0.1, max: 100, step: 0.2 },
    "select-mode": {
      label: "单层选中方式",
      group: "选中动效",
      type: "select",
      defaultValue: "verticalLift",
      options: [
        { label: "垂直抬升", value: "verticalLift" },
        { label: "抽屉抽出", value: "drawerPull" },
      ],
    },
    "select-speed": { label: "抽出速度", group: "选中动效", type: "number", defaultValue: 5, min: 0.1, max: 50, step: 0.5 },
    "reset-speed": { label: "复位速度", group: "选中动效", type: "number", defaultValue: 5, min: 0.1, max: 50, step: 0.5 },
    "easing-kind": {
      label: "缓动曲线",
      group: "选中动效",
      type: "select",
      defaultValue: "expOut",
      options: [
        { label: "线性", value: "none" },
        { label: "指数缓入", value: "expIn" },
        { label: "指数缓出", value: "expOut" },
        { label: "指数缓入缓出", value: "expInOut" },
      ],
    },
    "select-distance": { label: "选中位移距离", group: "选中动效", type: "number", defaultValue: 5, min: 0.1, max: 200, step: 0.5 },
  },
  "explode-animation": {
    enable: { label: "启用爆炸动画", group: "基础设置", type: "boolean", defaultValue: true },
    "target-group": { label: "目标模型组ID", group: "爆炸拆解", type: "select", defaultValue: "" },
    "explode-speed": { label: "拆解速度", group: "爆炸拆解", type: "number", defaultValue: 5, min: 0.1, max: 50, step: 0.5 },
    "gather-speed": { label: "聚拢速度", group: "爆炸拆解", type: "number", defaultValue: 5, min: 0.1, max: 50, step: 0.5 },
    "distance-factor": { label: "拆解距离倍率", group: "爆炸拆解", type: "number", defaultValue: 1, min: 0.1, max: 20, step: 0.1 },
  },
  "carousel-animation": {
    enable: { label: "启用轮播动画", group: "基础设置", type: "boolean", defaultValue: true },
    "target-uids": { label: "轮播节点列表", group: "轮播设置", type: "text", defaultValue: "" },
    "interval-sec": { label: "切换间隔 (s)", group: "轮播设置", type: "number", defaultValue: 3, min: 0.2, max: 300, step: 0.5 },
    "duration-sec": { label: "过渡时长 (s)", group: "轮播设置", type: "number", defaultValue: 1, min: 0.1, max: 60, step: 0.1 },
    "animation-loop": { label: "循环轮播", group: "轮播设置", type: "boolean", defaultValue: true },
    "play-animation": { label: "自动开始", group: "轮播设置", type: "boolean", defaultValue: true },
  },
  "point-light": {
    "independent-origin-enable": { label: "使用独立原点", group: "基础设置", type: "boolean", defaultValue: false },
    "origin-current": {
      label: "选择原点",
      group: "基础设置",
      type: "select",
      defaultValue: "0",
      options: [{ label: "位置1", value: "0" }],
      visibleWhen: { key: "independent-origin-enable", notEquals: true },
    },
    "independent-origin-point": {
      label: "独立原点",
      group: "基础设置",
      type: "json",
      defaultValue: [120, 30.28, 0],
      visibleWhen: { key: "independent-origin-enable", equals: true },
    },
    enable: { label: "是否生效", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅在夜晚显示", group: "基础设置", type: "boolean", defaultValue: true },
    "sync-rotation": { label: "跟随路径旋转", group: "基础设置", type: "boolean", defaultValue: true },
    intensity: { label: "光线强度", group: "体积光源", type: "number", defaultValue: 1, min: 0, max: 5, step: 0.1 },
    tyndallIntensity: { label: "丁达尔效应", group: "体积光源", type: "number", defaultValue: 0, min: 0, max: 5, step: 0.1 },
    diffuseColor: { label: "发光光色", group: "体积光源", type: "color", defaultValue: "#ffffff" },
    range: { label: "光程", group: "体积光源", type: "number", defaultValue: 10, min: 0, max: 2000, step: 1 },
    "volumetric-god-ray": { label: "体积光散射", group: "体积光源", type: "boolean", defaultValue: false, hidden: true },
    "shadow-strength": { label: "阴影强度", group: "体积光源", type: "number", defaultValue: 1, min: 0, max: 1, step: 0.05, hidden: true },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    "enable-physics": { label: "启用物理仿真", group: "物理仿真", type: "boolean", defaultValue: false },
    dynamic: {
      label: "是否动态",
      group: "物理仿真",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "enable-physics", equals: true },
    },
    "disable-sync": {
      label: "禁用同步",
      group: "物理仿真",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "enable-physics", equals: true },
    },
    mass: {
      label: "质量",
      group: "物理仿真",
      type: "number",
      defaultValue: 0,
      min: 0,
      max: 10000,
      step: 0.5,
      visibleWhen: { key: "enable-physics", equals: true },
    },
    shape: {
      label: "形状",
      group: "物理仿真",
      type: "select",
      defaultValue: "box",
      options: [
        { label: "盒子", value: "box" },
        { label: "凸包", value: "convexHull" },
        { label: "网格", value: "mesh" },
      ],
      visibleWhen: { key: "enable-physics", equals: true },
    },
    "camera-distance-check": { label: "开启距离检测", group: "空间位置检测", type: "boolean", defaultValue: false },
    "check-camera": {
      label: "检测对象",
      group: "空间位置检测",
      type: "select",
      defaultValue: "__main__",
      options: [{ label: "主相机", value: "__main__" }],
      visibleWhen: { key: "camera-distance-check", equals: true },
    },
  },
}

/** Map a `TwinNodeKind` + optional `props` to its 3D piece schema key (`kitPieceOptionDefinitionsFor`). */
export function resolve3dNodeSchemaType(
  kind: TwinNodeKind,
  props?: Record<string, unknown>,
): string {
  switch (kind) {
    case "transformGroup":
      if (props?.folderRole === "lights") return "volumetric-layer"
      if (props?.folderRole === "gis") return "gis-layer"
      return typeof props?.kitPieceType === "string" && props.kitPieceType.trim()
        ? props.kitPieceType.trim()
        : "transform-node"
    case "gltfModel":
      return "gltf"
    case "primitive": {
      const shape = typeof props?.shape === "string" ? props.shape : "box"
      if (shape === "plane" || shape === "ground") return "ground"
      if (shape === "sphere") return "sphere"
      if (shape === "cylinder") return "cylinder"
      if (shape === "cone") return "cone"
      if (shape === "polygonPlane") return "polygon-plane"
      if (shape === "curvedPatch") return "curved-patch"
      return "box"
    }
    case "instancedMesh":
      return "thin-instance"
    case "parametricLine":
      return "parametric-line"
    case "gisImagery":
      return "gis-imagery"
    case "gisTerrain":
      return "gis-terrain"
    case "tiles3d":
      return "tiles3d"
    case "gisVector":
      return "gis-vector"
    case "water":
      return "water"
    case "shallowWater":
      return "shallow-water"
    case "terrain":
      return "terrain"
    case "vegetationBrush":
      return "tree-manager"
    case "materialBrush":
      return "material-brush"
    case "marker":
      return typeof props?.kitPieceType === "string" && props.kitPieceType === "marker"
        ? "marker"
        : "marker-manager-v2"
    case "flyline":
      return "flyline-manager"
    case "fence":
      return "fence"
    case "pipeline":
      return "pipeline"
    case "streamer":
      return "streamer"
    case "polygon":
      return "polygon"
    case "heatmap":
      return "heatmap"
    case "videoFusion":
      return "video-fusion"
    case "militaryPlot":
      return "military-plot"
    case "pathAnimation":
      return "path-animation"
    case "layerAnimation":
      return "layer-animation"
    case "explodeAnimation":
      return "explode-animation"
    case "carouselAnimation":
      return "carousel-animation"
    case "particleSystem":
      return "particle-system"
    case "spotLight":
      return "volumetric-spot-light"
    case "pointLight":
      return "point-light"
    case "volumetricCloud":
      return "volumetric-cloud"
    case "panorama":
      return "panorama"
  }
}

const MATERIAL_VIDEO_URL_PATTERN = "(\\.(mp4|webm|mov|dv)([?#].*)?$|map-tech-hud\\.webp)"

function buildSharedMaterialVisibilityExtensions(): Record<string, RawOptionEntry> {
  return {
    "independent-origin-enable": { hidden: true },
    "origin-current": { hidden: true },
    "independent-origin-point": { hidden: true },
    "child-selection-exclusive": { hidden: true },

    "albedo-texture": { defaultValue: "" },
    "albedo-video-style": {
      visibleWhen: { key: "albedo-texture", matchesPattern: MATERIAL_VIDEO_URL_PATTERN },
    },
    "loop-start-time": {
      visibleWhen: { key: "albedo-texture", matchesPattern: MATERIAL_VIDEO_URL_PATTERN },
    },
    "protocal-type": {
      visibleWhen: { key: "albedo-texture", equals: "stream-texture" },
    },
    "hls-address": {
      visibleWhen: {
        key: "albedo-texture",
        equals: "stream-texture",
        and: { key: "protocal-type", equals: "hls" },
      },
    },
    "rtsp-address": {
      visibleWhen: {
        key: "albedo-texture",
        equals: "stream-texture",
        and: { key: "protocal-type", equals: "rtsp" },
      },
    },
    "rtsp-transport-protocol": {
      visibleWhen: {
        key: "albedo-texture",
        equals: "stream-texture",
        and: { key: "protocal-type", equals: "rtsp" },
      },
    },
    "flv-address": {
      visibleWhen: {
        key: "albedo-texture",
        equals: "stream-texture",
        and: { key: "protocal-type", equals: "flv" },
      },
    },
    "albedo-texture-text": {
      visibleWhen: { key: "albedo-texture", equals: "text-texture" },
    },
    "albedo-texture-text-font": {
      visibleWhen: { key: "albedo-texture", equals: "text-texture" },
    },
    "albedo-texture-text-repeat": {
      visibleWhen: { key: "albedo-texture", equals: "text-texture" },
    },
    "albedo-texture-canvas-widget": {
      visibleWhen: { key: "albedo-texture", equals: "widget-texture" },
    },
    "albedo-texture-widget": {
      visibleWhen: { key: "albedo-texture", equals: "widget-texture" },
    },
    "albedo-texture-uvScale": {
      visibleWhen: { key: "albedo-texture", notEquals: "" },
    },
    "albedo-texture-uvOffset": {
      visibleWhen: { key: "albedo-texture", notEquals: "" },
    },
    "albedo-texture-uvSet": {
      visibleWhen: { key: "albedo-texture", notEquals: "" },
    },
    "albedo-texture-level": {
      visibleWhen: { key: "albedo-texture", notEquals: "" },
    },
    "albedo-texture-has-alpha": {
      visibleWhen: { key: "albedo-texture", notEquals: "" },
    },

    "metallic-texture": { defaultValue: "" },
    "metallic-texture-uvScale": {
      visibleWhen: { key: "metallic-texture", notEquals: "" },
    },
    "metallic-texture-uvOffset": {
      visibleWhen: { key: "metallic-texture", notEquals: "" },
    },
    "metallic-texture-uvSet": {
      visibleWhen: { key: "metallic-texture", notEquals: "" },
    },
    "metallic-texture-level": {
      visibleWhen: { key: "metallic-texture", notEquals: "" },
    },

    "bump-texture": { label: "贴图", group: "法线", defaultValue: "" },
    "bump-texture-uvScale": {
      label: "UV缩放",
      group: "法线",
      visibleWhen: { key: "bump-texture", notEquals: "" },
    },
    "bump-texture-uvOffset": {
      label: "UV偏移",
      group: "法线",
      visibleWhen: { key: "bump-texture", notEquals: "" },
    },
    "bump-texture-uvSet": {
      label: "UV集合",
      group: "法线",
      visibleWhen: { key: "bump-texture", notEquals: "" },
    },
    "bump-texture-level": {
      label: "强度",
      group: "法线",
      visibleWhen: { key: "bump-texture", notEquals: "" },
    },
    "bump-texture-space": {
      label: "空间",
      group: "法线",
      visibleWhen: { key: "bump-texture", notEquals: "" },
    },

    "emissive-texture": { defaultValue: "" },
    "emissive-video-style": {
      visibleWhen: { key: "emissive-texture", matchesPattern: MATERIAL_VIDEO_URL_PATTERN },
    },
    "emissive-loop-start-time": {
      visibleWhen: { key: "emissive-texture", matchesPattern: MATERIAL_VIDEO_URL_PATTERN },
    },
    "emissive-protocal-type": {
      visibleWhen: { key: "emissive-texture", equals: "stream-texture" },
    },
    "emissive-hls-address": {
      visibleWhen: {
        key: "emissive-texture",
        equals: "stream-texture",
        and: { key: "emissive-protocal-type", equals: "hls" },
      },
    },
    "emissive-rtsp-address": {
      visibleWhen: {
        key: "emissive-texture",
        equals: "stream-texture",
        and: { key: "emissive-protocal-type", equals: "rtsp" },
      },
    },
    "emissive-rtsp-transport-protocol": {
      visibleWhen: {
        key: "emissive-texture",
        equals: "stream-texture",
        and: { key: "emissive-protocal-type", equals: "rtsp" },
      },
    },
    "emissive-flv-address": {
      visibleWhen: {
        key: "emissive-texture",
        equals: "stream-texture",
        and: { key: "emissive-protocal-type", equals: "flv" },
      },
    },
    "emissive-texture-text": {
      visibleWhen: { key: "emissive-texture", equals: "text-texture" },
    },
    "emissive-texture-text-font": {
      visibleWhen: { key: "emissive-texture", equals: "text-texture" },
    },
    "emissive-texture-text-repeat": {
      visibleWhen: { key: "emissive-texture", equals: "text-texture" },
    },
    "emissive-texture-uvScale": {
      visibleWhen: { key: "emissive-texture", notEquals: "" },
    },
    "emissive-texture-uvOffset": {
      visibleWhen: { key: "emissive-texture", notEquals: "" },
    },
    "emissive-texture-uvSet": {
      visibleWhen: { key: "emissive-texture", notEquals: "" },
    },
    "emissive-texture-level": {
      visibleWhen: { key: "emissive-texture", notEquals: "" },
    },

    "lightmap-texture": { defaultValue: "" },
    "lightmap-at-night": {
      visibleWhen: { key: "lightmap-texture", notEquals: "" },
    },
    "lightmap-texture-uvScale": {
      visibleWhen: { key: "lightmap-texture", notEquals: "" },
    },
    "lightmap-texture-uvOffset": {
      visibleWhen: { key: "lightmap-texture", notEquals: "" },
    },
    "lightmap-texture-uvSet": {
      visibleWhen: { key: "lightmap-texture", notEquals: "" },
    },
    "lightmap-texture-level": {
      visibleWhen: { key: "lightmap-texture", notEquals: "" },
    },
    "use-lightmap-as-shadowmap": {
      label: "作为阴影贴图",
      visibleWhen: { key: "lightmap-texture", notEquals: "" },
    },

    "opacity-texture": { defaultValue: "" },
    "opacity-video-style": {
      visibleWhen: { key: "opacity-texture", matchesPattern: MATERIAL_VIDEO_URL_PATTERN },
    },
    "opacity-loop-start-time": {
      visibleWhen: { key: "opacity-texture", matchesPattern: MATERIAL_VIDEO_URL_PATTERN },
    },
    "opacity-texture-uvScale": {
      visibleWhen: { key: "opacity-texture", notEquals: "" },
    },
    "opacity-texture-uvOffset": {
      visibleWhen: { key: "opacity-texture", notEquals: "" },
    },
    "opacity-texture-uvSet": {
      visibleWhen: { key: "opacity-texture", notEquals: "" },
    },
    "opacity-texture-level": {
      visibleWhen: { key: "opacity-texture", notEquals: "" },
    },
    "opacity-getAlphaFromRGB": {
      visibleWhen: { key: "opacity-texture", notEquals: "" },
    },

    "ssr-distance": { hidden: true },
    "force-depth-write-when-reflect": {
      visibleWhen: { key: "ssr-enabled", equals: true },
    },
    "reflection-texture": { defaultValue: "" },
    "reflection-texture-rotationY": {
      visibleWhen: { key: "reflection-texture", notEquals: "" },
    },
    "reflection-intensity": {
      visibleWhen: { key: "reflection-texture", notEquals: "" },
    },
    "diffuse-intensity": {
      visibleWhen: { key: "reflection-texture", notEquals: "" },
    },
    "reflection-at-daytime": {
      visibleWhen: { key: "reflection-texture", notEquals: "" },
    },
    "compute-irradiance-fragment": {
      visibleWhen: { key: "reflection-texture", notEquals: "" },
    },
    "reflection-box": {
      visibleWhen: { key: "reflection-texture", notEquals: "" },
    },
    "reflection-box-size": {
      visibleWhen: {
        key: "reflection-texture",
        notEquals: "",
        and: { key: "reflection-box", equals: true },
      },
    },
    "reflectance-texture": { defaultValue: "" },
    "reflectance-texture-uvScale": {
      visibleWhen: { key: "reflectance-texture", notEquals: "" },
    },
    "reflectance-texture-uvOffset": {
      visibleWhen: { key: "reflectance-texture", notEquals: "" },
    },
    "reflectance-texture-uvSet": {
      visibleWhen: { key: "reflectance-texture", notEquals: "" },
    },

    "ao-texture": { defaultValue: "" },
    "ao-texture-uvScale": {
      visibleWhen: { key: "ao-texture", notEquals: "" },
    },
    "ao-texture-uvOffset": {
      visibleWhen: { key: "ao-texture", notEquals: "" },
    },
    "ao-texture-uvSet": {
      visibleWhen: { key: "ao-texture", notEquals: "" },
    },
    "ao-strength": {
      visibleWhen: { key: "ao-texture", notEquals: "" },
    },

    refraction: {
      label: "折射",
      group: "次表面",
      type: "boolean",
      defaultValue: false,
      hidden: false,
      visibleWhen: undefined,
    },
    "refraction-texture": {
      visibleWhen: { key: "refraction", equals: true },
    },
    "refraction-intensity": {
      visibleWhen: { key: "refraction", equals: true },
    },
    "refraction-box": {
      visibleWhen: { key: "refraction", equals: true },
    },
    "refraction-box-size": {
      visibleWhen: {
        key: "refraction",
        equals: true,
        and: { key: "refraction-box", equals: true },
      },
    },
    "refraction-link-alpha": {
      visibleWhen: { key: "refraction", equals: true },
    },
  }
}

function buildModelDistanceDetectionEntries(): Record<string, RawOptionEntry> {
  return {
    "camera-distance-check": {
      label: "开启距离检测",
      group: "空间位置检测",
      type: "boolean",
      defaultValue: false,
    },
    "check-camera": {
      label: "检测对象",
      group: "空间位置检测",
      type: "select",
      defaultValue: "__main__",
      visibleWhen: { key: "camera-distance-check", equals: true },
    },
    "always-select-as-active-mesh": {
      label: "画面外也渲染",
      group: "空间位置检测",
      type: "boolean",
      defaultValue: false,
    },
  }
}

function buildShapeSpatialDetectionEntries(): Record<string, RawOptionEntry> {
  return {
    ...buildModelDistanceDetectionEntries(),
    "camera-frustum-check": {
      label: "相机视锥关系",
      group: "空间位置检测",
      type: "boolean",
      defaultValue: false,
    },
    "check-frustum-camera": {
      label: "检测相机",
      group: "空间位置检测",
      type: "select",
      defaultValue: "__main__",
      options: [{ label: "主相机", value: "__main__" }],
      visibleWhen: { key: "camera-frustum-check", equals: true },
    },
    "camera-enter-check": {
      label: "相机进入检测",
      group: "空间位置检测",
      type: "boolean",
      defaultValue: false,
    },
    "hide-inside-when-outside": {
      label: "在外隐藏内部",
      group: "空间位置检测",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "camera-enter-check", equals: true },
    },
    "hide-outside-when-inside": {
      label: "在内隐藏外部",
      group: "空间位置检测",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "camera-enter-check", equals: true },
    },
  }
}

const PIECE_SCHEMA_EXTENSIONS: Record<string, Record<string, RawOptionEntry>> = {
  sky: {
    // Live ShanHaiBi v4.7.14: hide leaked child-only origin/selection keys on `天空`
    "independent-origin-enable": { hidden: true },
    "origin-current": { hidden: true },
    "independent-origin-point": { hidden: true },
    "child-selection-exclusive": { hidden: true },
    // Static sky texture controls (only visible under `静态天空`, single vs cubemap cluster)
    "sky-color": {
      defaultValue: "#000000",
      visibleWhen: { key: "sky-type", equals: "static" },
    },
    "sky-alpha": {
      defaultValue: 1,
      min: 0,
      max: 1,
      step: 0.01,
      visibleWhen: { key: "sky-type", equals: "static" },
    },
    "sky-texture-type": {
      defaultValue: "single",
      visibleWhen: { key: "sky-type", equals: "static" },
    },
    "sky-texture": {
      defaultValue: "",
      visibleWhen: { key: "sky-texture-type", equals: "single" },
    },
    "sky-textures-cluster": { hidden: true },
    "sky-texture-intensity": {
      defaultValue: 1,
      min: 0,
      max: 1,
      step: 0.1,
      visibleWhen: { key: "sky-type", equals: "static" },
    },
    "lensflare-intensity": {
      defaultValue: 1,
      min: 0,
      max: 1,
      step: 0.1,
    },
    // Sun & shadows (live v4.7.14 ranges, units, and cascading conditional visibility)
    "sun-intensity": {
      defaultValue: 5,
      min: 0,
      max: 100000,
      step: 0.1,
    },
    "sun-azimuth": {
      defaultValue: 0,
      min: -90,
      max: 90,
      step: 1,
      unit: "°",
    },
    "sun-shadow-bias": {
      defaultValue: 0.0005,
      min: 0.000005,
      max: 0.01,
      step: 0.000005,
    },
    "sun-shadow-bias2": {
      defaultValue: 0.00005,
      min: 0.000005,
      max: 0.001,
      step: 0.00001,
      visibleWhen: { key: "sun-shadowGenerator-type", equals: "ShadowGenerator" },
    },
    "sun-shadow-rangeMode": {
      defaultValue: "auto-update",
    },
    "sun-shadow-autoCalcShadowZBounds": {
      visibleWhen: { key: "sun-shadow-rangeMode", equals: "auto-update" },
    },
    "sun-shadow-areaCenter": {
      defaultValue: [0, 0, 0],
      visibleWhen: {
        key: "sun-cascadedShadow-rangeMode",
        equals: "area-box",
        or: { key: "sun-shadow-rangeMode", equals: "area-box" },
      },
    },
    "sun-shadow-areaSize": {
      defaultValue: [200, 200, 200],
      visibleWhen: {
        key: "sun-cascadedShadow-rangeMode",
        equals: "area-box",
        or: { key: "sun-shadow-rangeMode", equals: "area-box" },
      },
    },
    "sun-shadow-frustumSize": {
      defaultValue: 1024,
      unit: "米",
      visibleWhen: { key: "sun-shadow-rangeMode", equals: "manual-frustum" },
    },
    "sun-shadow-max-building-height": {
      defaultValue: 100,
      min: 0,
      max: 100,
      step: 1,
      unit: "米",
    },
    "sun-shadow-fill-light-color": {
      defaultValue: "#000000",
    },
    // God rays (光束): only show sub-params when `启用光束` is on
    "light-shaft-bloom-scale": {
      defaultValue: 0.5,
      min: 0,
      max: 5,
      step: 0.01,
      visibleWhen: { key: "light-shaft-bloom-enable", equals: true },
    },
    "light-shaft-max-brightness": {
      defaultValue: 2,
      min: 0,
      max: 20,
      step: 0.01,
      visibleWhen: { key: "light-shaft-bloom-enable", equals: true },
    },
    "light-shaft-bloom-tint": {
      defaultValue: "#FFFFFFFF",
      visibleWhen: { key: "light-shaft-bloom-enable", equals: true },
    },
    // Contact shadows (接触阴影): only show sub-params when `启用接触阴影` is on
    "contact-shadow-darkness": {
      defaultValue: 0.2,
      min: 0,
      max: 1,
      step: 0.01,
      visibleWhen: { key: "contact-shadow-enable", equals: true },
    },
    "contact-shadow-step-count": {
      defaultValue: 8,
      min: 1,
      max: 100,
      step: 1,
      visibleWhen: { key: "contact-shadow-enable", equals: true },
    },
    "contact-shadow-ray-length": {
      defaultValue: 500,
      min: 1,
      max: 1000,
      step: 1,
      visibleWhen: { key: "contact-shadow-enable", equals: true },
    },
    // IBL (环境贴图): `旋转` & `漫反射强度` only apply to file/URL modes, hidden in `天空` mode
    "enviroment-texture": {
      defaultValue: "sky",
    },
    "enviroment-texture-rotationY": {
      defaultValue: 0,
      min: 0,
      max: 360,
      step: 1,
      unit: "°",
      visibleWhen: { key: "enviroment-texture", notEquals: "sky" },
    },
    "enviroment-diffuse-intensity": {
      defaultValue: 0,
      min: 0,
      max: 3,
      step: 0.1,
      visibleWhen: { key: "enviroment-texture", notEquals: "sky" },
    },
    // Weather units
    "global-wind-speed": {
      defaultValue: 25,
      min: 0,
      max: 50,
      step: 0.1,
      unit: "千米 / 小时",
    },
    "global-wind-direction": {
      defaultValue: 0,
      min: 0,
      max: 360,
      step: 1,
      unit: "°",
    },
    // Volumetric clouds (云): simple vs advanced, density map replaces density multiplier, independent wind gates speed/dir
    cloud: {
      defaultValue: false,
      visibleWhen: { key: "sky-type", notEquals: "static" },
    },
    "lowest-cloud-altitude": {
      defaultValue: 1500,
      min: 0,
      unit: "米",
      visibleWhen: { key: "sky-type", notEquals: "static" },
    },
    "cloud-thickness": {
      defaultValue: 4000,
      min: 0,
      unit: "米",
      visibleWhen: { key: "sky-type", notEquals: "static" },
    },
    "sky-cloudy": {
      defaultValue: 0.5,
      min: 0.1,
      max: 0.9,
      step: 0.01,
      visibleWhen: { key: "cloud-control", equals: "simple" },
    },
    "use-density-map": {
      defaultValue: false,
      visibleWhen: { key: "cloud-control", equals: "advanced" },
    },
    "density-map": {
      defaultValue: "",
      visibleWhen: {
        key: "cloud-control",
        equals: "advanced",
        and: { key: "use-density-map", equals: true },
      },
    },
    "density-multiplier": {
      defaultValue: 0.35,
      min: 0,
      max: 1,
      step: 0.001,
      visibleWhen: {
        key: "cloud-control",
        equals: "advanced",
        and: { key: "use-density-map", notEquals: true },
      },
    },
    "shape-coverage": {
      defaultValue: 0.6,
      min: 0,
      max: 1,
      step: 0.001,
      visibleWhen: { key: "cloud-control", equals: "advanced" },
    },
    "shape-scale": {
      defaultValue: 3.5,
      min: 1,
      max: 10,
      step: 0.1,
      visibleWhen: { key: "cloud-control", equals: "advanced" },
    },
    "erosion-factor": {
      defaultValue: 1,
      min: 0,
      max: 1,
      step: 0.001,
      visibleWhen: { key: "cloud-control", equals: "advanced" },
    },
    "erosion-scale": {
      defaultValue: 80,
      min: 1,
      max: 100,
      step: 1,
      visibleWhen: { key: "cloud-control", equals: "advanced" },
    },
    "cloud-wind-speed": {
      defaultValue: 50,
      min: 0,
      max: 500,
      step: 1,
      unit: "km/h",
      visibleWhen: { key: "cloud-standalone-wind-control", equals: true },
    },
    "cloud-wind-direction": {
      defaultValue: 0,
      min: 0,
      max: 360,
      step: 1,
      unit: "°",
      visibleWhen: { key: "cloud-standalone-wind-control", equals: true },
    },
    // Exponential height fog & volumetric fog (live v4.7.14 defaults, ranges, units, visibility)
    "fog-density": {
      defaultValue: 0,
      min: 0,
      max: 0.05,
      step: 0.0001,
    },
    "fog-height-falloff": {
      defaultValue: 0.2,
      min: 0.001,
      max: 10,
      step: 0.001,
    },
    "fog-start-distance": {
      defaultValue: 0,
      min: 0,
    },
    "fog-cutoff-distance": {
      defaultValue: 0,
      min: 0,
    },
    "fog-max-observer-height": {
      defaultValue: 65536,
      min: 0,
      unit: "米",
    },
    "fog-directional-inscattering-start-distance": {
      defaultValue: 0,
      min: 0,
      unit: "米",
    },
    "volumetric-fog-extinction-scale": {
      defaultValue: 1,
      min: 0.1,
      max: 10,
      step: 0.1,
      visibleWhen: { key: "volumetric-fog-enable", equals: true },
    },
    "volumetric-fog-color": {
      defaultValue: "#ffffff",
      visibleWhen: { key: "volumetric-fog-enable", equals: true },
    },
    // Birds (鸟): keep sub-options visible (dimmed/disabled when header toggle is off) matching live v4.7.14
    "birds-position": {
      visibleWhen: undefined,
    },
    "birds-position-range": {
      visibleWhen: undefined,
    },
    "birds-number": {
      min: 1,
      max: 200,
      step: 1,
      visibleWhen: undefined,
    },
    // Other (其他)
    "pick-distance": {
      defaultValue: 200,
      min: 0,
      unit: "米",
      visibleWhen: { key: "allow-pick", equals: true },
    },
  },
  animation: {
    "target-id": { label: "绑定模型节点ID", group: "动画", type: "select", defaultValue: "" },
    "animation-count-frame": { label: "总帧数", group: "动画", type: "number", defaultValue: 30, min: 1, max: 100000, step: 1 },
    "animation-from": { label: "起始帧数", group: "动画", type: "number", defaultValue: 0, min: 0, step: 1 },
    "animation-to": { label: "结束帧数", group: "动画", type: "number", defaultValue: 0, min: 0, step: 1 },
  },
  "thin-instance": {
    "source-model-url": { label: "实例化模型路径", group: "基础设置", type: "file", defaultValue: "" },
    "thinInstance-matrices-json": { label: "ThinInstance矩阵信息", group: "基础设置", type: "file", defaultValue: "", hidden: false },
    "lod-distance": { label: "LOD 距离", group: "基础设置", type: "number", defaultValue: 500, min: 1, max: 100000, step: 10 },
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
    ...buildModelDistanceDetectionEntries(),
  },
  "tree-manager": {
    "thinInstance-matrices-json": { label: "ThinInstance矩阵信息", group: "基础设置", type: "file", defaultValue: "", hidden: false },
    "lod-radius": { label: "LOD距离", group: "基础设置", type: "number", defaultValue: 500, min: 1, max: 100000, step: 10 },
  },
  box: {
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
    ...buildShapeSpatialDetectionEntries(),
  },
  ground: {
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
    ...buildShapeSpatialDetectionEntries(),
  },
  mesh: {
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
    ...buildModelDistanceDetectionEntries(),
  },
  gltf: {
    "exclude-from-shallow-water": { label: "不参与浅水模拟", group: "basic", tab: "style", type: "boolean", defaultValue: false },
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
    ...buildModelDistanceDetectionEntries(),
  },
  sphere: {
    "exclude-from-shallow-water": { label: "不参与浅水模拟", group: "basic", tab: "style", type: "boolean", defaultValue: false },
    ...buildShapeSpatialDetectionEntries(),
  },
  cylinder: {
    "exclude-from-shallow-water": { label: "不参与浅水模拟", group: "basic", tab: "style", type: "boolean", defaultValue: false },
    ...buildShapeSpatialDetectionEntries(),
  },
  cone: {
    "exclude-from-shallow-water": { label: "不参与浅水模拟", group: "basic", tab: "style", type: "boolean", defaultValue: false },
    ...buildShapeSpatialDetectionEntries(),
  },
  "polygon-plane": {
    "exclude-from-shallow-water": { label: "不参与浅水模拟", group: "basic", tab: "style", type: "boolean", defaultValue: false },
    ...buildShapeSpatialDetectionEntries(),
  },
  "curved-patch": {
    "exclude-from-shallow-water": { label: "不参与浅水模拟", group: "basic", tab: "style", type: "boolean", defaultValue: false },
    ...buildShapeSpatialDetectionEntries(),
  },
  "model-piece-v2": {
    "receive-ao-area": { label: "接收 AO 区域", group: "渲染", type: "boolean", defaultValue: true },
    "receive-video-fusion": { label: "接收视频融合", group: "渲染", type: "boolean", defaultValue: true },
    ...buildModelDistanceDetectionEntries(),
  },
  "pbr-material": {
    ...buildSharedMaterialVisibilityExtensions(),
    "bump-texture-animation-speed": { hidden: true },
    "bump-texture-mix-level": { hidden: true },
    "material-alpha": {
      label: "alpha",
      group: "透明度",
      type: "number",
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 1,
    },
    alphaCutOff: {
      label: "裁切阈值",
      group: "透明度",
      type: "number",
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.5,
      visibleWhen: { key: "opacity-texture-transparency-mode", notEquals: "0" },
    },
  },
  fence: {
    points: { label: "路径点", group: "围栏参数", type: "text", defaultValue: "", hidden: false },
    "fence-height": { label: "围栏高度", group: "围栏参数", type: "number", defaultValue: 4, min: 0.1, max: 500, step: 0.1 },
    "straight-fence": { label: "直线围栏", group: "围栏参数", type: "boolean", defaultValue: false },
    "fence-y": { label: "Y轴偏移", group: "围栏参数", type: "number", defaultValue: 0, min: -1000, max: 1000, step: 0.1 },
    fenceTube: { label: "顶部管道", group: "围栏参数", type: "boolean", defaultValue: false },
    "tube-size": { label: "管道半径", group: "围栏参数", type: "number", defaultValue: 0.15, min: 0.01, max: 20, step: 0.05, visibleWhen: { key: "fenceTube", equals: true } },
  },
  "flyline-manager": {
    curvature: { label: "飞线曲率", group: "飞线", type: "number", defaultValue: 0.35, min: 0, max: 5, step: 0.05 },
  },
  "water-material": {
    ...buildSharedMaterialVisibilityExtensions(),
    "material-lib": {
      label: "切换成内置材质",
      group: "基础设置",
      type: "select",
      hidden: false,
      defaultValue: "lake",
      options: [
        { label: "PBR材质", value: "origin" },
        { label: "水体材质", value: "lake" },
      ],
    },
    "foam-width": {
      label: "白沫宽度",
      group: "基础设置",
      type: "number",
      min: 0,
      max: 20,
      step: 0.1,
      defaultValue: 1,
    },
    "albedo-color": { hidden: true },
    "albedo-color-for-water": {
      label: "颜色",
      group: "基础色",
      type: "color",
      hidden: false,
      defaultValue: "#1b6b84",
    },
    "bump-texture-animation-speed": {
      label: "动画速度",
      group: "法线",
      type: "number",
      min: 0,
      max: 20,
      step: 0.1,
      defaultValue: 1,
      hidden: false,
    },
    "bump-texture-rotation": {
      label: "水流方向",
      group: "法线",
      type: "number",
      min: -180,
      max: 180,
      step: 1,
      defaultValue: 0,
      hidden: false,
    },
    "use-flowmap": {
      label: "使用流向图",
      group: "法线",
      type: "boolean",
      defaultValue: false,
      hidden: false,
    },
    flowmap: {
      label: "流向图",
      group: "法线",
      type: "file",
      defaultValue: "",
      hidden: false,
      visibleWhen: { key: "use-flowmap", equals: true },
    },
    "flowmap-uvScale": {
      label: "UV缩放",
      group: "法线",
      type: "json",
      defaultValue: [1, 1],
      hidden: false,
      visibleWhen: { key: "use-flowmap", equals: true },
    },
    "flowmap-uvOffset": {
      label: "UV偏移",
      group: "法线",
      type: "json",
      defaultValue: [0, 0],
      hidden: false,
      visibleWhen: { key: "use-flowmap", equals: true },
    },
    "bump-texture-mix-level": {
      label: "主方向比例",
      group: "法线",
      type: "number",
      min: 0,
      max: 1,
      step: 0.05,
      defaultValue: 0.6,
      hidden: false,
      visibleWhen: { key: "use-flowmap", notEquals: true },
    },
    "canvas-widget": { hidden: true },
    "material-alpha": { hidden: true },
    "material-alpha-for-water": {
      label: "alpha",
      group: "透明度",
      type: "number",
      min: 0,
      max: 1,
      step: 0.01,
      defaultValue: 0.99,
      hidden: false,
    },
    "depth-effect-factor": {
      label: "水深对alpha影响参数",
      group: "透明度",
      type: "number",
      min: 0,
      max: 10,
      step: 0.05,
      defaultValue: 0.5,
      hidden: false,
    },
    "waveshape-type": {
      label: "波形种类",
      group: "基础设置",
      type: "select",
      defaultValue: "gerstner",
      options: [
        { label: "法线贴图", value: "normalMap" },
        { label: "Gerstner波", value: "gerstner" },
        { label: "FFT", value: "fft" },
      ],
    },
    "water-type": {
      label: "水体类型",
      group: "基础设置",
      type: "select",
      defaultValue: "ocean",
      options: [
        { label: "海洋", value: "ocean" },
        { label: "河流", value: "river" },
        { label: "溪流", value: "stream" },
        { label: "泳池", value: "pool" },
      ],
      visibleWhen: { key: "waveshape-type", notEquals: "normalMap" },
    },
    "use-vertex-displacement": {
      label: "使用顶点位移",
      group: "基础设置",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "waveshape-type", notEquals: "normalMap", and: { key: "water-type", oneOf: ["ocean", "river"] } },
    },
    "crest-foam-strength": {
      label: "浪尖白沫强度",
      group: "基础设置",
      type: "number",
      defaultValue: 1,
      min: 0,
      max: 2,
      step: 0.05,
      visibleWhen: { key: "waveshape-type", notEquals: "normalMap", and: { key: "water-type", oneOf: ["ocean", "river"] } },
    },
    "bankside-foam-strength": {
      label: "岸边白沫强度",
      group: "基础设置",
      type: "number",
      defaultValue: 1,
      min: 0,
      max: 2,
      step: 0.05,
      visibleWhen: { key: "waveshape-type", equals: "normalMap", or: { key: "water-type", oneOf: ["ocean", "river"] } },
    },
    "bankside-foam-thickness": {
      label: "岸边白沫宽度",
      group: "基础设置",
      type: "number",
      defaultValue: 1,
      min: 0.1,
      max: 10,
      step: 0.1,
      visibleWhen: { key: "waveshape-type", equals: "normalMap", or: { key: "water-type", oneOf: ["ocean", "river"] } },
    },
    "wave-strength": {
      label: "波浪强度",
      group: "基础设置",
      type: "json",
      defaultValue: [1, 1, 1],
      visibleWhen: { key: "waveshape-type", equals: "gerstner" },
    },
    "compute-irradiance-fragment": {
      label: "贴合法线贴图",
      group: "反射",
      type: "boolean",
      defaultValue: false,
      hidden: false,
      visibleWhen: undefined,
    },
    "enable-foam": { label: "开启白沫", group: "基础设置", type: "boolean", defaultValue: true },
    "refraction-color": { label: "折射颜色", group: "基础设置", type: "color", defaultValue: "#008099" },
    "scattering-color": { label: "散射颜色", group: "基础设置", type: "color", defaultValue: "#338c8c" },
    "absorption-distance": {
      label: "最大透明深度",
      group: "基础设置",
      type: "number",
      defaultValue: 15,
      min: 0.1,
      max: 200,
      step: 0.5,
      unit: "米",
    },
  },
  "volumetric-layer": {
    "independent-origin-enable": { hidden: true },
    "origin-current": { hidden: true },
    "independent-origin-point": { hidden: true },
    "child-selection-exclusive": { hidden: true },
    enable: { label: "是否生效", group: "基础设置", type: "boolean", defaultValue: true },
    "light-gizmo-scaling": {
      label: "缩放",
      group: "辅助",
      type: "number",
      defaultValue: 1,
      min: 0.05,
      max: 50,
      step: 0.1,
    },
    "affected-area": {
      label: "影响区域",
      group: "辅助",
      type: "boolean",
      defaultValue: false,
    },
  },
  "volumetric-spot-light": {
    "independent-origin-enable": { label: "使用独立原点", group: "基础设置", type: "boolean", defaultValue: false },
    "origin-current": {
      label: "选择原点",
      group: "基础设置",
      type: "select",
      defaultValue: "0",
      options: [{ label: "位置1", value: "0" }],
      visibleWhen: { key: "independent-origin-enable", notEquals: true },
    },
    "independent-origin-point": {
      label: "独立原点",
      group: "基础设置",
      type: "json",
      defaultValue: [120, 30.28, 0],
      visibleWhen: { key: "independent-origin-enable", equals: true },
    },
    "child-selection-exclusive": { hidden: true },
    enable: { label: "是否生效", group: "基础设置", type: "boolean", defaultValue: true },
    "show-at-night": { label: "仅在夜晚显示", group: "基础设置", type: "boolean", defaultValue: true },
    "sync-rotation": { label: "跟随路径旋转", group: "基础设置", type: "boolean", defaultValue: true },
    "allow-unhighlight-on-pick": { hidden: true },
    "highlight-color": { hidden: true },
    "face-camera-y": { hidden: true },
    panel: { hidden: true },
    "panel-uid": { hidden: true },
    "panel-detail-view": { hidden: true },
    "panel-way": { hidden: true },
    "panel-size": { hidden: true },
    "panel-size-2D": { hidden: true },
    "panel-size-3D": { hidden: true },
    "panel-offset-2D": { hidden: true },
    "panel-offset-3D": { hidden: true },
    "panel-face-mode": { hidden: true },
    "panel-show-mode": { hidden: true },
    "panel-rotation-3D": { hidden: true },
    "panel-use-ancestor-rotation": { hidden: true },
    "panel-select-state": { hidden: true },
    "panel-hover-state": { hidden: true },
    "panel-click-enabled": { hidden: true },
    intensity: { label: "光线强度", group: "体积光源", type: "number", defaultValue: 1, min: 0, max: 5, step: 0.1 },
    tyndallIntensity: { label: "丁达尔效应", group: "体积光源", type: "number", defaultValue: 0, min: 0, max: 5, step: 0.1 },
    diffuseColor: { label: "发光光色", group: "体积光源", type: "color", defaultValue: "#ffffff" },
    range: { label: "光程", group: "体积光源", type: "number", defaultValue: 10, min: 0, max: 2000, step: 1 },
    "origin-radius": { label: "光源半径", group: "体积光源", type: "number", defaultValue: 1, min: 0, max: 200, step: 0.1 },
    "target-radius": { label: "照射区半径", group: "体积光源", type: "number", defaultValue: 5, min: 0, max: 500, step: 0.1 },
    position: { label: "位置", group: "变换", type: "json", defaultValue: [0, 8, 0] },
    rotation: { label: "旋转", group: "变换", type: "json", defaultValue: [0, 0, 0] },
    "enable-physics": { label: "启用物理仿真", group: "物理仿真", type: "boolean", defaultValue: false },
    dynamic: {
      label: "是否动态",
      group: "物理仿真",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "enable-physics", equals: true },
    },
    "disable-sync": {
      label: "禁用同步",
      group: "物理仿真",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "enable-physics", equals: true },
    },
    mass: {
      label: "质量",
      group: "物理仿真",
      type: "number",
      defaultValue: 0,
      min: 0,
      max: 10000,
      step: 0.5,
      visibleWhen: { key: "enable-physics", equals: true },
    },
    shape: {
      label: "形状",
      group: "物理仿真",
      type: "select",
      defaultValue: "box",
      options: [
        { label: "盒子", value: "box" },
        { label: "凸包", value: "convexHull" },
        { label: "网格", value: "mesh" },
      ],
      visibleWhen: { key: "enable-physics", equals: true },
    },
    "camera-distance-check": { label: "开启距离检测", group: "空间位置检测", type: "boolean", defaultValue: false },
    "check-camera": {
      label: "检测对象",
      group: "空间位置检测",
      type: "select",
      defaultValue: "__main__",
      options: [{ label: "主相机", value: "__main__" }],
      visibleWhen: { key: "camera-distance-check", equals: true },
    },
  },
}

const CANONICAL_CAMERA_PIECE_SCHEMAS: Record<string, Record<string, RawOptionEntry>> = {
  "arc-rotate-camera": {
    "z-distance": { label: "Z轴距离", group: "基础设置", tab: "style", type: "json", defaultValue: [1, 5000] },
    "screen-offset": { label: "屏幕中点偏移", group: "基础设置", tab: "style", type: "json", defaultValue: [0, 0] },
    "preheat-on-init": { label: "初始化预热", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    "camera-mode": {
      label: "选择视图",
      group: "基础设置",
      tab: "style",
      type: "select",
      defaultValue: "perspective",
      options: [
        { label: "透视视图", value: "perspective" },
        { label: "正交视图", value: "ortho" },
      ],
    },
    "ortho-width": {
      label: "正交宽度",
      group: "基础设置",
      tab: "style",
      type: "number",
      defaultValue: 1920,
      min: 0.1,
      max: 100000,
      visibleWhen: { key: "camera-mode", equals: "ortho" },
    },
    "perspective-radius": { label: "缩放限制", group: "基础设置", tab: "style", type: "json", defaultValue: [1, 10000000] },
    "perspective-beta": { label: "垂直角度限制", group: "基础设置", tab: "style", type: "json", defaultValue: [1, 85] },
    fov: { label: "视角大小", group: "基础设置", tab: "style", type: "number", defaultValue: 1, min: 0.01, max: 2.8, step: 0.01 },
    "perspective-alpha-rotation": { label: "自动旋转", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    "perspective-alpha-rotation-speed": {
      label: "旋转速度",
      group: "基础设置",
      tab: "style",
      type: "number",
      defaultValue: 0.1,
      min: -10,
      max: 10,
      step: 0.05,
      visibleWhen: { key: "perspective-alpha-rotation", equals: true },
    },
    "camera-alpha": { label: "水平旋转 (alpha)", group: "视角设置", tab: "style", type: "number", defaultValue: 0 },
    "camera-beta": { label: "垂直旋转 (beta)", group: "视角设置", tab: "style", type: "number", defaultValue: 67 },
    "camera-radius": { label: "目标距离 (radius)", group: "视角设置", tab: "style", type: "number", defaultValue: 86, min: 0.1 },
    "camera-target": { label: "相机目标 (target)", group: "视角设置", tab: "style", type: "json", defaultValue: [0, 0, 0] },
    "perspective-init": {
      label: "初始视角",
      group: "视角设置",
      tab: "style",
      type: "select",
      defaultValue: "",
      options: [{ label: "当前视角", value: "" }],
    },
    "preset-perspectives": {
      label: "预设视角",
      group: "视角设置",
      tab: "style",
      type: "json",
      defaultValue: { indexes: [] },
      hidden: true,
    },
    "operation-setting": {
      label: "控制方式",
      group: "相机控制",
      tab: "style",
      type: "select",
      defaultValue: "default",
      options: [
        { label: "默认", value: "default" },
        { label: "自定义", value: "custom" },
      ],
    },
    "wheel-delta-percentage": {
      label: "滚轮缩放灵敏度",
      group: "相机控制",
      tab: "style",
      type: "number",
      defaultValue: 0.02,
      min: 0.01,
      max: 1,
      step: 0.01,
      visibleWhen: { key: "operation-setting", equals: "custom" },
    },
    inertia: {
      label: "缩放惯性",
      group: "相机控制",
      tab: "style",
      type: "number",
      defaultValue: 0.9,
      min: 0,
      max: 1,
      step: 0.01,
      visibleWhen: { key: "operation-setting", equals: "custom" },
    },
    "base-panning-sensibility": {
      label: "平移灵敏度",
      group: "相机控制",
      tab: "style",
      type: "number",
      defaultValue: 1,
      min: 0.1,
      max: 10,
      step: 0.1,
      visibleWhen: { key: "operation-setting", equals: "custom" },
    },
    "panning-inertia": {
      label: "平移惯性",
      group: "相机控制",
      tab: "style",
      type: "number",
      defaultValue: 0.9,
      min: 0,
      max: 1,
      step: 0.01,
      visibleWhen: { key: "operation-setting", equals: "custom" },
    },
    "angular-sensibility": {
      label: "旋转阻尼",
      group: "相机控制",
      tab: "style",
      type: "json",
      defaultValue: [1000, 1000],
      visibleWhen: { key: "operation-setting", equals: "custom" },
    },
    "fast3d-index": {
      label: "当前视角",
      group: "轻3D",
      tab: "style",
      type: "select",
      defaultValue: -1,
      options: [{ label: "请选择...", value: -1 }],
    },
    "fast3d-snapshots": {
      label: "预渲染视角",
      group: "轻3D",
      tab: "style",
      type: "json",
      defaultValue: { indexes: [] },
      children: ["snapshot-name", "snapshot-images", "snapshot-viewpoint"],
    },
    "snapshot-name": { label: "视角名称", group: "轻3D", tab: "style", type: "text", nested: true },
    "snapshot-images": { label: "预渲染", group: "轻3D", tab: "style", type: "file", defaultValue: [], nested: true },
    "snapshot-viewpoint": { label: "snapshot-viewpoint", group: "轻3D", tab: "style", type: "text", nested: true, hidden: true },
    "camera-distance-check": { label: "开启距离检测", group: "空间位置检测", tab: "style", type: "boolean", defaultValue: false },
    "check-camera": {
      label: "检测对象",
      group: "空间位置检测",
      tab: "style",
      type: "select",
      defaultValue: "__main__",
      options: [{ label: "主相机", value: "__main__" }],
      hidden: true,
      visibleWhen: { key: "camera-distance-check", equals: true },
    },
  },
  "follow-camera": {
    "z-distance": { label: "Z轴距离", group: "基础设置", tab: "style", type: "json", defaultValue: [1, 10000] },
    "screen-offset": { label: "屏幕中点偏移", group: "基础设置", tab: "style", type: "json", defaultValue: [0, 0] },
    "preheat-on-init": { label: "初始化预热", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    "camera-mode": {
      label: "选择视图",
      group: "基础设置",
      tab: "style",
      type: "select",
      defaultValue: "perspective",
      options: [
        { label: "透视视图", value: "perspective" },
        { label: "正交视图", value: "ortho" },
      ],
    },
    "ortho-width": {
      label: "正交宽度",
      group: "基础设置",
      tab: "style",
      type: "number",
      defaultValue: 1920,
      min: 0.1,
      max: 100000,
      visibleWhen: { key: "camera-mode", equals: "ortho" },
    },
    "view-size": { label: "视角大小", group: "视角设置", tab: "style", type: "number", defaultValue: 0.8, min: 0.01, max: 2.8, step: 0.01 },
    "follow-target-select": {
      label: "跟随目标",
      group: "视角设置",
      tab: "style",
      type: "select",
      defaultValue: "",
      options: [{ label: "请选择...", value: "" }],
    },
    "follow-distance": { label: "目标距离", group: "视角设置", tab: "style", type: "number", defaultValue: 10, min: 0, max: 10000 },
    "follow-distance-limit-enabled": { label: "是否限制目标距离", group: "视角设置", tab: "style", type: "boolean", defaultValue: false },
    "follow-distance-limits": {
      label: "目标距离限制",
      group: "视角设置",
      tab: "style",
      type: "json",
      defaultValue: [0, 10000],
      visibleWhen: { key: "follow-distance-limit-enabled", equals: true },
    },
    "sync-target-rotation": { label: "同步目标朝向", group: "视角设置", tab: "style", type: "boolean", defaultValue: false },
    "follow-height-offset": {
      label: "上下偏移",
      group: "视角设置",
      tab: "style",
      type: "number",
      defaultValue: 10,
      min: -10000,
      max: 10000,
      visibleWhen: { key: "sync-target-rotation", equals: false },
    },
    "follow-height-limit-enabled": {
      label: "是否限制上下偏移",
      group: "视角设置",
      tab: "style",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "sync-target-rotation", equals: false },
    },
    "follow-height-offset-limits": {
      label: "上下偏移限制",
      group: "视角设置",
      tab: "style",
      type: "json",
      defaultValue: [0, 10000],
      visibleWhen: {
        key: "sync-target-rotation",
        equals: false,
        and: { key: "follow-height-limit-enabled", equals: true },
      },
    },
    "follow-rotation": {
      label: "左右旋转",
      group: "视角设置",
      tab: "style",
      type: "number",
      defaultValue: 180,
      min: -360,
      max: 360,
      visibleWhen: { key: "sync-target-rotation", equals: false },
    },
    "follow-rotation-limit-enabled": {
      label: "是否限制左右旋转",
      group: "视角设置",
      tab: "style",
      type: "boolean",
      defaultValue: false,
      visibleWhen: { key: "sync-target-rotation", equals: false },
    },
    "follow-rotation-limits": {
      label: "左右旋转限制",
      group: "视角设置",
      tab: "style",
      type: "json",
      defaultValue: [-180, 180],
      visibleWhen: {
        key: "sync-target-rotation",
        equals: false,
        and: { key: "follow-rotation-limit-enabled", equals: true },
      },
    },
    wheelPrecision: { label: "鼠标滚动速度", group: "控制设置", tab: "style", type: "number", defaultValue: 5, min: 0.1, max: 100 },
    "panning-speed": { label: "鼠标平移灵敏度", group: "控制设置", tab: "style", type: "number", defaultValue: 1, min: 0.1, max: 100 },
    "camera-distance-check": { label: "开启距离检测", group: "空间位置检测", tab: "style", type: "boolean", defaultValue: false },
    "check-camera": {
      label: "检测对象",
      group: "空间位置检测",
      tab: "style",
      type: "select",
      defaultValue: "__main__",
      options: [{ label: "主相机", value: "__main__" }],
      hidden: true,
      visibleWhen: { key: "camera-distance-check", equals: true },
    },
  },
  "walk-camera": {
    "sync-rotation": { label: "跟随路径旋转", group: "基础设置", tab: "style", type: "boolean", defaultValue: true },
    "z-distance": { label: "Z轴距离", group: "基础设置", tab: "style", type: "json", defaultValue: [1, 5000] },
    "screen-offset": { label: "屏幕中点偏移", group: "基础设置", tab: "style", type: "json", defaultValue: [0, 0] },
    "preheat-on-init": { label: "初始化预热", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    "camera-mode": {
      label: "选择视图",
      group: "基础设置",
      tab: "style",
      type: "select",
      defaultValue: "perspective",
      options: [
        { label: "透视视图", value: "perspective" },
        { label: "正交视图", value: "ortho" },
      ],
    },
    "ortho-width": {
      label: "正交宽度",
      group: "基础设置",
      tab: "style",
      type: "number",
      defaultValue: 1920,
      min: 0.1,
      max: 100000,
      visibleWhen: { key: "camera-mode", equals: "ortho" },
    },
    speed: { label: "移动速度", group: "基础设置", tab: "style", type: "number", defaultValue: 1, min: 0.1, max: 2, step: 0.1 },
    "angular-speed": { label: "旋转速度", group: "基础设置", tab: "style", type: "number", defaultValue: 1, min: 0.1, max: 5, step: 0.1 },
    "panning-speed": { label: "平移速度", group: "基础设置", tab: "style", type: "number", defaultValue: 1, min: 0.1, max: 5, step: 0.1 },
    inertia: { label: "惯性", group: "基础设置", tab: "style", type: "number", defaultValue: 0.9, min: 0, max: 0.99, step: 0.01 },
    wheelPrecision: { label: "滚轮灵敏度", group: "基础设置", tab: "style", type: "number", defaultValue: 3, min: 0, max: 10, step: 0.1 },
    gravity: { label: "受到重力", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    "arrow-key-control": { label: "方向键控制", group: "基础设置", tab: "style", type: "boolean", defaultValue: true },
    "pointer-lock": { label: "移动锁定鼠标", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    collision: { label: "碰撞检测", group: "基础设置", tab: "style", type: "boolean", defaultValue: true },
    "collision-ellipsoid-size": {
      label: "碰撞检测大小",
      group: "基础设置",
      tab: "style",
      type: "json",
      defaultValue: [0.5, 1.8, 0.5],
      visibleWhen: { key: "collision", equals: true },
    },
    "limit-up-move": { label: "限制向上移动", group: "基础设置", tab: "style", type: "boolean", defaultValue: true },
    "wheel-fov": { label: "滚轮控制FOV", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    position: { label: "位置", group: "视角设置", tab: "style", type: "json", defaultValue: [0, 100, 0] },
    rotation: { label: "旋转", group: "视角设置", tab: "style", type: "json", defaultValue: [0, 0, 0] },
    fov: { label: "视角大小", group: "视角设置", tab: "style", type: "number", defaultValue: 0.8, min: 0.01, max: 2.8, step: 0.01 },
    "perspective-init": {
      label: "初始视角",
      group: "视角设置",
      tab: "style",
      type: "select",
      defaultValue: "",
      options: [{ label: "当前视角", value: "" }],
    },
    "preset-perspectives": {
      label: "预设视角",
      group: "视角设置",
      tab: "style",
      type: "json",
      defaultValue: { indexes: [] },
      hidden: true,
    },
    "fast3d-index": {
      label: "当前视角",
      group: "轻3D",
      tab: "style",
      type: "select",
      defaultValue: -1,
      options: [{ label: "请选择...", value: -1 }],
    },
    "fast3d-snapshots": {
      label: "预渲染视角",
      group: "轻3D",
      tab: "style",
      type: "json",
      defaultValue: { indexes: [] },
      children: ["snapshot-name", "snapshot-images", "snapshot-viewpoint"],
    },
    "snapshot-name": { label: "视角名称", group: "轻3D", tab: "style", type: "text", nested: true },
    "snapshot-images": { label: "预渲染", group: "轻3D", tab: "style", type: "file", defaultValue: [], nested: true },
    "snapshot-viewpoint": { label: "snapshot-viewpoint", group: "轻3D", tab: "style", type: "text", nested: true, hidden: true },
    "camera-distance-check": { label: "开启距离检测", group: "空间位置检测", tab: "style", type: "boolean", defaultValue: false },
    "check-camera": {
      label: "检测对象",
      group: "空间位置检测",
      tab: "style",
      type: "select",
      defaultValue: "__main__",
      options: [{ label: "主相机", value: "__main__" }],
      hidden: true,
      visibleWhen: { key: "camera-distance-check", equals: true },
    },
    "walk-path": { label: "巡视路径", group: "巡视路径", tab: "style", type: "json", defaultValue: [] },
    "patrol-playing": { label: "播放巡视动画", group: "巡视路径", tab: "style", type: "boolean", defaultValue: false },
    "patrol-speed": { label: "巡视速度", group: "巡视路径", tab: "style", type: "number", defaultValue: 5, min: 0.1, max: 100, step: 0.5 },
    "patrol-loop": { label: "循环巡视", group: "巡视路径", tab: "style", type: "boolean", defaultValue: false },
  },
  "fps-camera": {
    "sync-rotation": { label: "跟随路径旋转", group: "基础设置", tab: "style", type: "boolean", defaultValue: true },
    "z-distance": { label: "Z轴距离", group: "基础设置", tab: "style", type: "json", defaultValue: [1, 1000] },
    "screen-offset": { label: "屏幕中点偏移", group: "基础设置", tab: "style", type: "json", defaultValue: [0, 0] },
    "preheat-on-init": { label: "初始化预热", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    "camera-mode": {
      label: "选择视图",
      group: "基础设置",
      tab: "style",
      type: "select",
      defaultValue: "perspective",
      options: [
        { label: "透视视图", value: "perspective" },
        { label: "正交视图", value: "ortho" },
      ],
    },
    "ortho-width": {
      label: "正交宽度",
      group: "基础设置",
      tab: "style",
      type: "number",
      defaultValue: 1920,
      min: 0.1,
      max: 100000,
      visibleWhen: { key: "camera-mode", equals: "ortho" },
    },
    speed: { label: "移动速度", group: "基础设置", tab: "style", type: "number", defaultValue: 1, min: 0.1, max: 2, step: 0.1 },
    "angular-speed": { label: "旋转速度", group: "基础设置", tab: "style", type: "number", defaultValue: 1, min: 0.1, max: 5, step: 0.1 },
    "panning-speed": { label: "平移速度", group: "基础设置", tab: "style", type: "number", defaultValue: 1, min: 0.1, max: 5, step: 0.1 },
    inertia: { label: "惯性", group: "基础设置", tab: "style", type: "number", defaultValue: 0.9, min: 0, max: 0.99, step: 0.01 },
    wheelPrecision: { label: "滚轮灵敏度", group: "基础设置", tab: "style", type: "number", defaultValue: 3, min: 0, max: 10, step: 0.1 },
    "arrow-key-control": { label: "方向键控制", group: "基础设置", tab: "style", type: "boolean", defaultValue: true },
    "pointer-lock": { label: "移动锁定鼠标", group: "基础设置", tab: "style", type: "boolean", defaultValue: true },
    collision: { label: "碰撞检测", group: "基础设置", tab: "style", type: "boolean", defaultValue: true },
    "collision-ellipsoid-size": {
      label: "碰撞检测大小",
      group: "基础设置",
      tab: "style",
      type: "json",
      defaultValue: [0.5, 1.8, 0.5],
      visibleWhen: { key: "collision", equals: true },
    },
    "limit-up-move": { label: "限制向上移动", group: "基础设置", tab: "style", type: "boolean", defaultValue: true },
    "enable-jumping": { label: "空格跳跃", group: "基础设置", tab: "style", type: "boolean", defaultValue: true },
    position: { label: "位置", group: "视角设置", tab: "style", type: "json", defaultValue: [0, 100, 0] },
    rotation: { label: "旋转", group: "视角设置", tab: "style", type: "json", defaultValue: [0, 0, 0] },
    fov: { label: "视角大小", group: "视角设置", tab: "style", type: "number", defaultValue: 0.8, min: 0.01, max: 2.8, step: 0.01 },
    "perspective-init": {
      label: "初始视角",
      group: "视角设置",
      tab: "style",
      type: "select",
      defaultValue: "",
      options: [{ label: "当前视角", value: "" }],
    },
    "preset-perspectives": {
      label: "预设视角",
      group: "视角设置",
      tab: "style",
      type: "json",
      defaultValue: { indexes: [] },
      hidden: true,
    },
    "fast3d-index": {
      label: "当前视角",
      group: "轻3D",
      tab: "style",
      type: "select",
      defaultValue: -1,
      options: [{ label: "请选择...", value: -1 }],
    },
    "fast3d-snapshots": {
      label: "预渲染视角",
      group: "轻3D",
      tab: "style",
      type: "json",
      defaultValue: { indexes: [] },
      children: ["snapshot-name", "snapshot-images", "snapshot-viewpoint"],
    },
    "snapshot-name": { label: "视角名称", group: "轻3D", tab: "style", type: "text", nested: true },
    "snapshot-images": { label: "预渲染", group: "轻3D", tab: "style", type: "file", defaultValue: [], nested: true },
    "snapshot-viewpoint": { label: "snapshot-viewpoint", group: "轻3D", tab: "style", type: "text", nested: true, hidden: true },
    "camera-distance-check": { label: "开启距离检测", group: "空间位置检测", tab: "style", type: "boolean", defaultValue: false },
    "check-camera": {
      label: "检测对象",
      group: "空间位置检测",
      tab: "style",
      type: "select",
      defaultValue: "__main__",
      options: [{ label: "主相机", value: "__main__" }],
      hidden: true,
      visibleWhen: { key: "camera-distance-check", equals: true },
    },
  },
  "third-person-camera": {
    "screen-offset": { label: "屏幕中点偏移", group: "基础设置", tab: "style", type: "json", defaultValue: [0, 0] },
    "preheat-on-init": { label: "初始化预热", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    "perspective-radius": { label: "缩放限制", group: "基础设置", tab: "style", type: "json", defaultValue: [1, 100] },
    "view-size": { label: "视角大小", group: "基础设置", tab: "style", type: "number", defaultValue: 0.8, min: 0.01, max: 2.8, step: 0.01 },
    "angular-speed": { label: "水平旋转速度", group: "基础设置", tab: "style", type: "number", defaultValue: 1, min: 0.1, max: 10, step: 0.1 },
    "vertical-angular-speed": { label: "竖直旋转速度", group: "基础设置", tab: "style", type: "number", defaultValue: 1, min: 0.1, max: 10, step: 0.1 },
    speed: { label: "移动速度", group: "基础设置", tab: "style", type: "number", defaultValue: 2.3, min: 0, max: 10, step: 0.1 },
    inertia: { label: "惯性", group: "基础设置", tab: "style", type: "number", defaultValue: 0.8, min: 0, max: 1, step: 0.05 },
    "pointer-lock": { label: "移动锁定鼠标", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    "radial-lock": { label: "径向锁定", group: "基础设置", tab: "style", type: "boolean", defaultValue: false },
    "focus-offset": { label: "聚焦点偏移", group: "基础设置", tab: "style", type: "json", defaultValue: [0, 1.5, 0] },
    "preset-avatar": {
      label: "角色载具模型",
      group: "模型",
      tab: "style",
      type: "select",
      defaultValue: "robot",
      options: [
        { label: "机器人(第3人称)", value: "robot" },
        { label: "救护车(第3人称)", value: "ambulance" },
        { label: "黑色轿车(第3人称)", value: "sedan-black" },
        { label: "热气球(第3人称)", value: "balloon" },
        { label: "工作人员(第3人称)", value: "staff" },
      ],
    },
    position: { label: "模型位置", group: "模型", tab: "style", type: "json", defaultValue: [0, 0, 0] },
    gravity: { label: "受到重力", group: "模型", tab: "style", type: "boolean", defaultValue: true },
    collision: { label: "碰撞检测", group: "模型", tab: "style", type: "boolean", defaultValue: true },
    "collision-ellipsoid-size": {
      label: "碰撞检测大小",
      group: "模型",
      tab: "style",
      type: "json",
      defaultValue: [0.4, 2, 0.4],
      visibleWhen: { key: "collision", equals: true },
    },
    "collider-offset": {
      label: "碰撞检测偏移",
      group: "模型",
      tab: "style",
      type: "json",
      defaultValue: [0, 1, 0],
      visibleWhen: { key: "collision", equals: true },
    },
    "show-collider": { label: "显示碰撞体", group: "模型", tab: "style", type: "boolean", defaultValue: false },
    "fast3d-index": {
      label: "当前视角",
      group: "轻3D",
      tab: "style",
      type: "select",
      defaultValue: -1,
      options: [{ label: "请选择...", value: -1 }],
    },
    "fast3d-snapshots": {
      label: "预渲染视角",
      group: "轻3D",
      tab: "style",
      type: "json",
      defaultValue: { indexes: [] },
      children: ["snapshot-name", "snapshot-images", "snapshot-viewpoint"],
    },
    "snapshot-name": { label: "视角名称", group: "轻3D", tab: "style", type: "text", nested: true },
    "snapshot-images": { label: "预渲染", group: "轻3D", tab: "style", type: "file", defaultValue: [], nested: true },
    "snapshot-viewpoint": { label: "snapshot-viewpoint", group: "轻3D", tab: "style", type: "text", nested: true, hidden: true },
    "camera-distance-check": { label: "开启距离检测", group: "空间位置检测", tab: "style", type: "boolean", defaultValue: false },
    "check-camera": {
      label: "检测对象",
      group: "空间位置检测",
      tab: "style",
      type: "select",
      defaultValue: "__main__",
      options: [{ label: "主相机", value: "__main__" }],
      hidden: true,
      visibleWhen: { key: "camera-distance-check", equals: true },
    },
  },
}

const PIECE_SCHEMA_ALIASES: Record<string, string> = {
  "free-camera": "fps-camera",
  "universal-camera": "walk-camera",
  "fly-camera": "fps-camera",
  "light3d-camera": "arc-rotate-camera",
  "standard-material": "pbr-material",
}

/** Return all registered 3D piece schema keys (bundled JSON + synthetic + aliases). */
export function listAll3dPieceSchemaTypes(): string[] {
  return [
    ...new Set([
      ...Object.keys(pieceSchemaData),
      ...Object.keys(SYNTHETIC_3D_PIECE_SCHEMAS),
      ...Object.keys(CANONICAL_CAMERA_PIECE_SCHEMAS),
      ...Object.keys(PIECE_SCHEMA_ALIASES),
    ]),
  ]
}

const PIECE_LABEL_NORMALIZATION: Record<string, string> = {
  "follow-mesh": "跟随网格",
  position: "位置",
  rotation: "旋转",
  scaling: "缩放",
}

/** Return resolved option definitions for a 3D piece type (`scene`, `marker`, `mesh`, etc.). */
export function kitPieceOptionDefinitionsFor(
  pieceType: string,
  tab?: string,
): KitOptionDefinition[] {
  const canonicalType = PIECE_SCHEMA_ALIASES[pieceType] ?? pieceType
  let all = resolvedPieceCache.get(canonicalType)
  if (!all) {
    const canonicalCameraMap = CANONICAL_CAMERA_PIECE_SCHEMAS[canonicalType]
    const baseMap =
      canonicalCameraMap ??
      pieceSchemaData[canonicalType] ??
      SYNTHETIC_3D_PIECE_SCHEMAS[canonicalType] ??
      {}
    const extMap = canonicalCameraMap ? undefined : PIECE_SCHEMA_EXTENSIONS[canonicalType]
    const rawMap: Record<string, RawOptionEntry> = extMap ? { ...baseMap } : baseMap
    if (extMap) {
      for (const [k, extEntry] of Object.entries(extMap)) {
        rawMap[k] = rawMap[k] ? { ...rawMap[k], ...extEntry } : extEntry
      }
    }
    all = Object.entries(rawMap).map(([key, entry]) => {
      const normalized = normalizeOptionEntry(key, entry)
      const localizedLabel = PIECE_LABEL_NORMALIZATION[normalized.label] ?? normalized.label
      const resolvedTooltip = entry.tooltip ?? resolveShanhaibi3dPieceTooltip(canonicalType, key)
      const nextOptions =
        normalized.type === "select" &&
        (!normalized.options || normalized.options.length === 0) &&
        STATIC_PIECE_SELECT_OPTIONS[key]
          ? STATIC_PIECE_SELECT_OPTIONS[key]
          : normalized.options
      if (
        localizedLabel === normalized.label &&
        nextOptions === normalized.options &&
        resolvedTooltip === normalized.tooltip
      ) {
        return normalized
      }
      return {
        ...normalized,
        label: localizedLabel,
        options: nextOptions,
        ...(resolvedTooltip ? { tooltip: resolvedTooltip } : {}),
      }
    })
    resolvedPieceCache.set(canonicalType, all)
  }
  if (!tab) return all
  return all.filter((def) => def.tab === tab)
}

/** Return option definitions grouped by `{ group, tab }` while preserving declaration order. */
export function kitOptionGroupsFor(widgetType: string, tab?: string): KitOptionGroup[] {
  const defs = kitOptionDefinitionsFor(widgetType, tab)
  const groups = new Map<string, KitOptionGroup>()
  for (const def of defs) {
    if (def.hidden || def.nested) continue
    const bucketKey = `${def.tab}::${def.group}`
    let bucket = groups.get(bucketKey)
    if (!bucket) {
      bucket = { group: def.group, tab: def.tab, options: [] }
      groups.set(bucketKey, bucket)
    }
    bucket.options.push(def)
  }
  return [...groups.values()]
}

/** Return default option key-value map for a widget type. */
export function kitOptionDefaults(widgetType: string): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const def of kitOptionDefinitionsFor(widgetType)) {
    if (def.defaultValue !== undefined) out[def.key] = def.defaultValue
  }
  return out
}

export interface KitComponentMeta {
  name: string
  version: string
  /** Resolved documentation URL when `VITE_DOCS_BASE_URL` is configured; `""` otherwise. */
  manualUrl: string
  /** Resolved tutorial URL for this widgetType when `VITE_DOCS_BASE_URL` is configured; undefined otherwise. */
  docUrl?: string
}

const KIT_MANUAL_SLUGS: Record<string, string> = {
  "widget.group.panel": "widgets/panel",
  "widget.group.list-v2": "widgets/list",
  "widget.group.popup": "widgets/popup",
  "widget.group.buttons-v2": "widgets/buttons",
  "widget.basic.dropdown-v2": "widgets/dropdown",
  "widget.basic.button-v2": "widgets/button",
  "widget.basic.search": "widgets/search",
  "widget.basic.progress-bar": "widgets/progress-bar",
  "widget.basic.iframe": "widgets/iframe",
  "widget.basic.weather-v2": "widgets/weather",
  "widget.basic.timer-v2": "widgets/timer",
  "widget.basic.calendar": "widgets/calendar",
  "widget.basic.timing": "widgets/timing",
  "widget.basic.time-scale": "widgets/time-scale",
  "widget.basic.timeSelect": "widgets/time-select",
  "widget.basic.calendar-selector": "widgets/calendar-selector",
  "widget.basic.ai-chat": "widgets/ai-chat",
  "widget.basic.button": "widgets/button",
  "widget.basic.card": "widgets/card",
  "widget.basic.card-v2": "widgets/card",
  "widget.basic.carousel": "widgets/carousel",
  "widget.basic.graphical": "widgets/graphical",
  "widget.basic.main-video": "widgets/main-video",
  "widget.basic.main-video2": "widgets/main-video",
  "widget.basic.main-video3": "widgets/main-video",
  "widget.basic.monitor": "widgets/monitor",
  "widget.basic.paragraph": "widgets/text",
  "widget.basic.setting": "widgets/setting",
  "widget.basic.table-v2": "widgets/table",
  "widget.basic.table-v3": "widgets/table",
  "widget.basic.timer": "widgets/timer",
  "widget.basic.trend": "widgets/trend",
  "widget.basic.video": "widgets/video",
  "widget.group.buttons": "widgets/buttons",
  "widget.group.list": "widgets/list",
  "widget.group.panel-tab": "widgets/tab",
  "widget.group.tab": "widgets/tab",
  "widget.map.gis2d": "widgets/gis2d",
  "widget.basic.checkbox": "widgets/checkbox",
  "widget.basic.input": "widgets/input",
  "widget.basic.switch": "widgets/switch",
  "widget.basic.number-slider": "widgets/number-slider",
  "widget.basic.time-slider": "widgets/time-slider",
  "widget.basic.color": "widgets/color",
  "widget.basic.upload": "widgets/upload",
  "widget.basic.tree": "widgets/tree",
  "widget.basic.text": "widgets/text",
  "widget.basic.image": "widgets/image",
  "widget.basic.main-video1": "widgets/main-video",
  "arc-rotate-camera": "3d/cameras/arc-rotate",
  "follow-camera": "3d/cameras/follow",
  "walk-camera": "3d/cameras/walk",
  "fps-camera": "3d/cameras/fps",
  "third-person-camera": "3d/cameras/third-person",
  "distance-check": "3d/spatial/distance-check",
  "frustum-check": "3d/spatial/frustum-check",
  scene: "3d/scene",
  sky: "3d/sky",
}

/** Return the configured documentation URL for a camera kind, camera schema type, or spatial detection mode. */
export function getTwinCameraManualUrl(kindOrSchemaType: string): string {
  let slug = KIT_MANUAL_SLUGS["arc-rotate-camera"]!
  switch (kindOrSchemaType) {
    case "arcRotate":
    case "arc-rotate-camera":
      slug = KIT_MANUAL_SLUGS["arc-rotate-camera"]!
      break
    case "follow":
    case "follow-camera":
      slug = KIT_MANUAL_SLUGS["follow-camera"]!
      break
    case "walk":
    case "walk-camera":
      slug = KIT_MANUAL_SLUGS["walk-camera"]!
      break
    case "fps":
    case "fps-camera":
      slug = KIT_MANUAL_SLUGS["fps-camera"]!
      break
    case "thirdPerson":
    case "third-person-camera":
      slug = KIT_MANUAL_SLUGS["third-person-camera"]!
      break
    case "distance-check":
      slug = KIT_MANUAL_SLUGS["distance-check"]!
      break
    case "frustum-check":
      slug = KIT_MANUAL_SLUGS["frustum-check"]!
      break
  }
  return resolveDocUrl(slug)
}

/** Return the configured documentation URL for the 3D Scene panel. */
export function getTwinSceneManualUrl(): string {
  return resolveDocUrl(KIT_MANUAL_SLUGS.scene)
}

/** Return the configured documentation URL for the 3D Sky & Environment panel. */
export function getTwinSkyManualUrl(): string {
  return resolveDocUrl(KIT_MANUAL_SLUGS.sky)
}

/** Return component display metadata (`name`, `version`) for a widget type. */
export function kitComponentInfo(
  widgetType: string,
): { name?: string; version?: string } | undefined {
  return schemaData.components[widgetType]
}

/** Return component identity metadata (`name`, `version`, `manualUrl`, `docUrl`) for a widget type. */
export function kitComponentMeta(widgetType: string): KitComponentMeta {
  const info = schemaData.components[widgetType]
  const slug = KIT_MANUAL_SLUGS[widgetType]
  const docUrl = slug ? resolveDocUrl(slug) || undefined : undefined
  return {
    name: info?.name?.trim() || widgetType,
    version: info?.version?.trim() || "0.1.0",
    manualUrl: docUrl ?? resolveDocUrl(""),
    docUrl,
  }
}

/** Return default `privateData` sample for a widget type if defined in the schema. */
export function kitComponentData(widgetType: string): Record<string, unknown> | undefined {
  for (const typeName of [...collectInheritanceChain(widgetType)].reverse()) {
    const data = schemaData.privateData[typeName]
    if (data) return data
  }
  return undefined
}

/** Return all registered widget types in `kitOptionDefinitions.json`. */
export function listAllKitWidgetTypes(): string[] {
  return Object.keys(schemaData.components)
}
