import type { Cuboid, ProjectBoard, Scene, Vector } from "@/lib/projects"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type DevScriptHook,
  type TwinMaterialDef,
  type TwinNodeKind,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import {
  TOPOLOGY_PRESETS,
  type TopologyPresetMeta,
} from "@/lib/topologyCatalog"
export { TOPOLOGY_PRESETS, type TopologyPresetMeta } from "@/lib/topologyCatalog"
export * from "@/lib/twinSceneTypes"
export type {
  Twin3DAddAction,
  Twin3DCategoryTree,
  Twin3DSecondaryCategory,
} from "@/lib/twin3dCatalog"
import {
  chartCatalog,
  chartCategories,
  chartPaletteNode,
  lightChartCategories,
  type ChartCatalogEntry,
} from "@/vendor/data-wind/data/chartCatalog"
import { controlPresetId, type ControlKind } from "@/controls/catalog"
import {
  darkControlEntries,
  lightControlEntries,
  type ControlReferenceEntry,
} from "@/controls/referenceCatalog"
import { buildOfficialWhaleTwinScene } from "@/lib/whaleTwinPresets"
import { textCatalog, type TextPreset } from "@/text/catalog"

export type ComponentCategoryId =
  | "all"
  | "chart"
  | "text"
  | "media"
  | "control"
  | "map"
  | "3d"
  | "topology"
  | "suite"

export type WidgetTextAlign = "left" | "center" | "right"

export type LayerFieldMapping = {
  id: string
  sourceId?: string
  tableId?: string
  sourceField: string
  targetProp: string
  defaultValue?: string
}

export type LayerTableDataBinding = {
  sourceId?: string
  tableId?: string
  columns?: string[]
  wordField?: string
  weightField?: string
}

export type ReportCellBinding = {
  sourceId: string
  tableId?: string
  field: string
  rowIndex?: number
}

export type WidgetTextNumberFormat = {
  useGrouping?: boolean
  decimals?: number
  prefix?: string
  suffix?: string
}

export type WidgetTableConfig = {
  showIndex?: boolean
  indexHeader?: string
  indexStart?: number
  indexWidth?: number
  headerBg?: string
  headerColor?: string
  rowBg?: string
  oddRowBg?: string
  rowColor?: string
  borderColor?: string
  showGrid?: boolean
  showSummary?: boolean
  summaryLabel?: string
  showCheckbox?: boolean
  actionColumnLabel?: string
  pageSize?: number
  currentPage?: number
  colAligns?: WidgetTextAlign[]
}

export type WidgetReportMergedCell = {
  row: number
  col: number
  rowSpan: number
  colSpan: number
}

export type WidgetReportCellStyle = {
  bg?: string
  color?: string
  bold?: boolean
  align?: WidgetTextAlign
}

export type WidgetReportConfig = {
  mergedCells?: WidgetReportMergedCell[]
  cellStyles?: Record<string, WidgetReportCellStyle>
}

export type WidgetWordCloudConfig = {
  colors?: string[]
  shape?: "ellipse" | "circle" | "diamond" | "rect" | "triangle" | "star"
  padding?: number
  showTooltip?: boolean
  angleMode?: "horizontal" | "mixed" | "diagonal"
}

export type WidgetFlipConfig = {
  cardBg?: string
  cardBorderColor?: string
  cardRadius?: number
  cardGap?: number
  animDurationMs?: number
  showCard?: boolean
}

/** Default selection-transfer highlight color applied when a receiving component has no custom color. */
export const DEFAULT_SELECTION_HIGHLIGHT_COLOR = "#38bdf8"

export type WidgetConfig = {
  sceneViews?: import("@/lib/twinSceneViews").SceneView[]
  topologyConnector?: import("@/lib/topologyRuntime").TopologyConnectorBinding
  title?: string
  subtitle?: string
  value?: string
  unit?: string
  trend?: string
  content?: string
  textAlign?: WidgetTextAlign
  options?: string[]
  activeOption?: number
  checked?: boolean
  buttonText?: string
  timeFormat?: string
  animate?: boolean
  textColumns?: string[]
  textRows?: string[][]
  textWords?: { label: string; weight: number }[]
  textShowValue?: boolean
  /** 山海鲸文本组件同步的存储字段（渲染端按需消费） */
  fontFamily?: string
  fontSize?: number
  fontSpacing?: number
  fontIndent?: number
  italic?: boolean
  textOverflow?: string
  vAlign?: string
  glowColor?: string
  glowBlur?: number
  glowOffsetX?: number
  glowOffsetY?: number
  shadowColor?: string
  shadowBlur?: number
  shadowOffsetX?: number
  shadowOffsetY?: number
  mouseThrough?: boolean
  shouldLoad?: boolean
  coverDataUrl?: string
  lockAspectRatio?: boolean
  showBorder?: boolean
  showBackground?: boolean
  fluidWidthType?: "left" | "right" | "center" | "both" | "scale" | "ratio"
  fluidHeightType?: "top" | "bottom" | "middle" | "both" | "scale" | "ratio"
  /** Size of a component inside a physical flow-layout group, in board pixels. */
  groupFlowWidthMode?: "auto" | "fixed"
  groupFlowHeightMode?: "auto" | "fixed"
  groupFlowWidth?: number
  groupFlowHeight?: number
  groupFlowMinWidth?: number
  groupFlowMaxWidth?: number
  groupFlowMinHeight?: number
  groupFlowMaxHeight?: number
  backgroundFillMode?: "stretch" | "tile" | "none" | "contain" | "cover"
  backdropBlurPx?: number
  dataConditionField?: string
  linkageIn?: boolean
  linkageOut?: boolean
  linkageAdvanced?: boolean
  linkageMode?: "whitelist" | "blacklist"
  linkageElements?: string[]
  linkageField?: string
  selectionOut?: boolean
  selectionIn?: boolean
  selectionAdvanced?: boolean
  selectionMode?: "whitelist" | "blacklist"
  selectionElements?: string[]
  selectionFields?: string[]
  /** Customizable highlight color when receiving selection transfer (defaults to `#38bdf8`). */
  selectionHighlightColor?: string
  dataFilterEnabled?: boolean
  dataFilterMode?: "no-condition" | "data-row" | "data-rows" | "data-condition" | "direct-judge"
  dataFilterValue?: string
  dataFilterConditionId?: string
  dataFilterRowNum?: number
  dataFilterStartRowNum?: number
  dataFilterRowsCount?: number
  dataFilterTableId?: string
  dataFilterField?: string
  dataFilterOperator?: string
  dataFilterDirectValue?: string
  mapDrillEnabled?: boolean
  mapMaxDrillLevel?: number
  mapShowBackButton?: boolean
  mapArea?: string
  activeSelectionTransfer?: Record<string, unknown>
  playAnimation?: boolean
  animationType?: string
  animationEasing?: string
  animationDelaySec?: number
  animationDurationSec?: number
  animationLoop?: boolean
  topologyRole?: string
  topologyShape?: string
  optionRoleMeta?: OptionRoleMetaMap
  /** 持久化字段绑定（文本 / 媒体 / 旧轨控件统一消费） */
  fieldMappings?: LayerFieldMapping[]
  /** 表格 / 报表 / 词云外部数据表绑定 */
  dataBinding?: LayerTableDataBinding
  /** 中国式报表单元格级独立数据绑定（key = "row,col"） */
  reportCellBindings?: Record<string, ReportCellBinding>
  /** 文本高级样式与格式化配置 */
  textColor?: string
  fontWeight?: string
  lineHeight?: number
  borderStyle?: "solid" | "dashed" | "dotted" | "none"
  panelBackgroundImage?: string
  useNinePatch?: boolean
  titleColor?: string
  titleFontSize?: number
  unitColor?: string
  unitFontSize?: number
  unitPosition?: "right" | "left" | "top" | "bottom"
  numberFormat?: WidgetTextNumberFormat
  trendUpColor?: string
  trendFlatColor?: string
  trendDownColor?: string
  trendUpIcon?: string
  trendFlatIcon?: string
  trendDownIcon?: string
  tableConfig?: WidgetTableConfig
  reportConfig?: WidgetReportConfig
  wordCloudConfig?: WidgetWordCloudConfig
  flipConfig?: WidgetFlipConfig
  dataFilterSourceId?: string
  tableActiveRow?: number
}

export type OptionValueKind =
  | "number"
  | "vector2"
  | "vector3"
  | "vector4"
  | "string"
  | "color"
  | "select"
  | "boolean"
  | "file"
  | "json"

export type OptionConditionBranch = {
  id: string
  conditionId: string
  value: unknown
  directField?: string
  directOperator?: string
  directValue?: string
}

export type OptionConditionStyleEntry = {
  branches: OptionConditionBranch[]
  fallbackValue?: unknown
}

export type OptionAnimationItem = {
  id: string
  name: string
  startValue: unknown
  endValue: unknown
  durationSec: number
  isLoop: boolean
  isAutoplay: boolean
}

export type OptionDiyDataSourceEntry = {
  dataSourceId: string
  name: string
  label: string
}

export type OptionRelatedFieldEntry = {
  key: string
  label: string
  boundSourceId?: string
  boundTableId?: string
  boundTableName?: string
  boundField?: string
  /** 绑定前的静态值备份，移除动态数据项时用于恢复（DEF-BOARD-40） */
  originalStaticValue?: unknown
}

export type OptionRoleMetaMap = {
  conditionStyles?: Record<string, OptionConditionStyleEntry>
  propertyAnimations?: Record<string, OptionAnimationItem[]>
  diyConnections?: Record<string, OptionDiyDataSourceEntry>
  relatedFields?: Record<string, OptionRelatedFieldEntry>
}

export type EditableLayer = Cuboid & {
  id: string
  category?: ComponentCategoryId
  presetId?: string
  twinScene?: EditableScene | null
}

export type Twin3DCategoryId =
  | "all"
  | "model"
  | "gis"
  | "terrain"
  | "marker"
  | "material"
  | "effect"
  | "scene"

export type TwinSelectedTarget =
  | { kind: "scene" }
  | { kind: "sky" }
  | { kind: "camera"; id: string }
  | { kind: "material"; id: string }
  | { kind: "node"; id: string }
  | { kind: "cuboid"; id: string }
  | null

export type Twin3DPreset = ComponentPreset & {
  twinCategory: Exclude<Twin3DCategoryId, "all">
  subGroup?: string
  tertiaryTag?: string
  tertiaryTags?: readonly string[]
  itemKind?: "node" | "material" | "camera" | "sky"
  nodeKind?: TwinNodeKind
  assetUrl?: string
  thumbnailUrl?: string
  accentColor?: string
  nodeProps?: Record<string, unknown>
  materialPreset?: {
    kind: "pbr" | "water" | "aoRegion"
    pbr?: Record<string, unknown>
    water?: Record<string, unknown>
    aoRegion?: Record<string, unknown>
  }
  cameraPreset?: {
    kind: string
    presetAvatar?: string
  }
  tags?: string[]
}

export function isWhaleTwinPreset(presetId?: string): boolean {
  return Boolean(presetId && (presetId === "3d-whaletwin" || presetId.startsWith("3d-whaletwin-")))
}

export function isWhaleTwinLayer(
  layer?: (Pick<Cuboid, "presetId" | "twinScene"> & { kit?: { widgetType?: string } }) | null,
): boolean {
  if (!layer) return false
  return (
    Boolean(layer.twinScene) ||
    isWhaleTwinPreset(layer.presetId) ||
    layer.kit?.widgetType === "widget.3d.city-builder"
  )
}

export type BoardDisplayMode = "contain" | "cover" | "responsive" | "original" | "stretch"

export type BoardLayoutMode = "static" | "fluid"

export type BoardCarouselAnimation = "none" | "fade" | "slide-x" | "slide-y"

export type BoardBackgroundFillMode = "stretch" | "tile" | "none"

export type BoardFluidDirection = "horizontal" | "vertical"
export type BoardFluidGapMode = "fixed" | "auto"
export type BoardFluidAlignX = "left" | "center" | "right"
export type BoardFluidAlignY = "top" | "middle" | "bottom"

export type BoardSettings = {
  widthPx: number
  heightPx: number
  displayMode: BoardDisplayMode
  layoutMode: BoardLayoutMode
  fluidDirection?: BoardFluidDirection
  fluidGapMode?: BoardFluidGapMode
  fluidGapPx?: number
  fluidAlignX?: BoardFluidAlignX
  fluidAlignY?: BoardFluidAlignY
  fluidPadding?: [number, number, number, number]
  fillColor?: string
  carouselEnabled: boolean
  carouselAnimation?: BoardCarouselAnimation
  carouselDurationSec?: number
  carouselIntervalSec: number
  backgroundEnabled: boolean
  backgroundMediaName?: string
  backgroundMediaUrl?: string
  backgroundFillMode?: BoardBackgroundFillMode
  backgroundNinePatchEnabled?: boolean
  backgroundNinePatch?: [number, number, number, number]
  backgroundBlurPx?: number
  backgroundAudioName?: string
  backgroundAudioVolume?: number
  coverEnabled: boolean
  coverDataUrl?: string
  customGuides?: { vertical: number[]; horizontal: number[] }
  guidesVisible?: boolean
  guidesLocked?: boolean
  optionRoleMeta?: OptionRoleMetaMap
  boardStates?: Array<{ id: string; name: string; builtin?: boolean }>
  activeBoardStateId?: string
  boardStateOverrides?: Record<string, Partial<BoardSettings>>
}

export const DEFAULT_BOARD_SETTINGS: BoardSettings = {
  widthPx: 1920,
  heightPx: 1080,
  displayMode: "stretch",
  layoutMode: "static",
  fluidDirection: "vertical",
  fluidGapMode: "fixed",
  fluidGapPx: 10,
  fluidAlignX: "left",
  fluidAlignY: "top",
  fluidPadding: [2, 2, 2, 2],
  fillColor: "#000000",
  carouselEnabled: false,
  carouselAnimation: "none",
  carouselDurationSec: 1,
  carouselIntervalSec: 3,
  backgroundEnabled: true,
  backgroundMediaName: "",
  backgroundMediaUrl: "",
  backgroundFillMode: "tile",
  backgroundBlurPx: 0,
  backgroundAudioName: "",
  backgroundAudioVolume: 80,
  coverEnabled: false,
  coverDataUrl: "",
  guidesVisible: true,
  guidesLocked: false,
}

export type EditableScene = Omit<Scene, "cuboids"> & {
  cuboids: EditableLayer[]
}

export type EditableBoard = Omit<ProjectBoard, "scene"> & {
  scene: EditableScene
  settings?: BoardSettings
}

export type EditorZoom = number | "fit"

export type InspectorTab = "style" | "interaction" | "data" | "code"

export type EditorStateMode = string

export type EditorStateItem = {
  id: string
  name: string
  builtin?: boolean
}

export const DEFAULT_EDITOR_STATES: EditorStateItem[] = [
  { id: "default", name: "默认状态", builtin: true },
]

export type InteractionExecutionOrder = "parallel" | "sequential"
export type InteractionTextField = "content" | "title" | "subtitle" | "value" | "unit" | "trend"
export type InteractionSettingField =
  | InteractionTextField
  | "opacity"
  | "hidden"
  | "backgroundColor"
  | "dataFilterValue"
  | "scriptParam"

export type InteractionDataCondition = {
  id: string
  name: string
  field: string
  operator: "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "contains"
  value: string
}

export type InteractionRule = {
  id: string
  name?: string
  enabled: boolean
  trigger: string
  dataConditionId?: string
  eventName?: string
  action: string
  target: string
  targetStateId?: string
  settingField?: InteractionSettingField
  order?: InteractionExecutionOrder
  delayMs: number
  actionPayload?: string
  openMode?: "blank" | "self"
  chartClickObject?: "element" | "component"
  allItems?: string
  cancelTrigger?: boolean
  triggerThreshold?: number
  /** 图片「点击」触发器：排除空白（透明）区域。 */
  excludeTransparent?: boolean
  /** 音频「到达节点时」触发器：绑定的节点名称。 */
  audioNodeName?: string
}

export type BoardDataSource = {
  id: string
  name: string
  type: "json" | "api" | "csv"
  endpoint: string
  refreshSec: number
  sampleJson: string
  updatedAt: string
}

export type DevScriptEntry = {
  id: string
  name: string
  hook: DevScriptHook
  enabled: boolean
  code: string
  fileName?: string
  settingsJson?: string
}

export type ComponentPresetTheme = "dark" | "light" | "asset"

export type ComponentPreset = {
  id: string
  name: string
  category: Exclude<ComponentCategoryId, "all">
  subCategory?: string
  themes?: ComponentPresetTheme[]
  description: string
  defaultSize2D: Vector
  defaultSize3D: Vector
  defaultColor: Vector
  chartEntry?: ChartCatalogEntry
  controlKind?: ControlKind
  controlTemplate?: ControlReferenceEntry
  textEntry?: TextPreset
  topologyEntry?: TopologyPresetMeta
}

export const COMPONENT_CATEGORIES: { id: ComponentCategoryId; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "chart", label: "图表" },
  { id: "text", label: "文本" },
  { id: "media", label: "媒体" },
  { id: "control", label: "控件" },
  { id: "map", label: "地图" },
  { id: "3d", label: "3D" },
  { id: "topology", label: "拓扑" },
  { id: "suite", label: "套件" },
]

export const LIGHT_CHART_SUBCATEGORIES: string[] = lightChartCategories.filter(
  (category) => category !== "全部",
)

export const LIGHT_TEXT_SUBCATEGORIES: string[] = ["指标卡", "数据表格", "数据变化", "单行文本", "词云"]

export const COMPONENT_SUBCATEGORIES: Record<Exclude<ComponentCategoryId, "all">, string[]> = {
  chart: chartCategories.filter((category) => category !== "全部"),
  text: ["指标卡", "数据表格", "数据变化", "单行文本", "多行文本", "词云", "翻牌器"],
  media: ["默认媒体"],
  control: ["默认控件"],
  map: ["轮廓地图", "瓦片地图", "三维地图"],
  "3d": ["鲸孪生", "3D图表"],
  topology: ["产品研发", "入职培训", "网络安全", "污水厂", "钢铁制造", "散热器", "生产流程图"],
  suite: ["数据总览", "告警监控", "设备卡片"],
}

export const BUILTIN_PRESETS: ComponentPreset[] = [
  {
    id: "chart-bar",
    name: "基础柱状图",
    category: "chart",
    subCategory: "柱状图",
    themes: ["dark", "light", "asset"],
    description: "多系列对比柱状图，支持动态数据绑定",
    defaultSize2D: [360, 220, 1],
    defaultSize3D: [2.4, 1.5, 0.4],
    defaultColor: [0, 0.54, 1],
  },
  {
    id: "chart-bar-stacked",
    name: "分组柱状图",
    category: "chart",
    subCategory: "柱状图",
    themes: ["dark", "light"],
    description: "多维度分组并列柱状统计图",
    defaultSize2D: [380, 220, 1],
    defaultSize3D: [2.5, 1.5, 0.4],
    defaultColor: [0.22, 0.62, 0.98],
  },
  {
    id: "chart-bar-cylinder",
    name: "立体柱状图",
    category: "chart",
    subCategory: "柱状图",
    themes: ["dark", "asset"],
    description: "带顶部高光与渐变的质感立体柱图",
    defaultSize2D: [360, 230, 1],
    defaultSize3D: [2.4, 1.6, 0.4],
    defaultColor: [0.12, 0.72, 0.94],
  },
  {
    id: "chart-horizontal-bar",
    name: "水平条形图",
    category: "chart",
    subCategory: "条形图",
    themes: ["dark", "light"],
    description: "适合排行榜与占比排名的横向条形图",
    defaultSize2D: [360, 220, 1],
    defaultSize3D: [2.4, 1.5, 0.4],
    defaultColor: [0.16, 0.66, 0.92],
  },
  {
    id: "chart-bar-capsule",
    name: "胶囊条形图",
    category: "chart",
    subCategory: "条形图",
    themes: ["dark", "light", "asset"],
    description: "带圆角底槽的进度对比条形图",
    defaultSize2D: [340, 200, 1],
    defaultSize3D: [2.2, 1.4, 0.4],
    defaultColor: [0.24, 0.78, 0.74],
  },
  {
    id: "chart-line",
    name: "折线趋势图",
    category: "chart",
    subCategory: "折线图",
    themes: ["dark", "light", "asset"],
    description: "实时时序指标折线图与面积填充",
    defaultSize2D: [400, 220, 1],
    defaultSize3D: [2.6, 1.5, 0.4],
    defaultColor: [0.18, 0.72, 0.96],
  },
  {
    id: "chart-line-smooth",
    name: "双轴折线图",
    category: "chart",
    subCategory: "折线图",
    themes: ["dark", "light"],
    description: "双 Y 轴平滑曲线对比趋势图",
    defaultSize2D: [420, 220, 1],
    defaultSize3D: [2.7, 1.5, 0.4],
    defaultColor: [0.34, 0.68, 0.98],
  },
  {
    id: "chart-area",
    name: "渐变面积图",
    category: "chart",
    subCategory: "面积图",
    themes: ["dark", "light"],
    description: "堆叠面积趋势图与阈值预警带",
    defaultSize2D: [400, 220, 1],
    defaultSize3D: [2.6, 1.5, 0.4],
    defaultColor: [0.14, 0.76, 0.86],
  },
  {
    id: "chart-pie",
    name: "环形占比图",
    category: "chart",
    subCategory: "饼图",
    themes: ["dark", "light", "asset"],
    description: "分组占比环形统计图表",
    defaultSize2D: [260, 240, 1],
    defaultSize3D: [1.8, 1.8, 0.4],
    defaultColor: [0.22, 0.78, 0.62],
  },
  {
    id: "chart-pie-rose",
    name: "南丁格尔玫瑰图",
    category: "chart",
    subCategory: "饼图",
    themes: ["dark", "asset"],
    description: "按半径映射数值的扇形分类对比图",
    defaultSize2D: [280, 240, 1],
    defaultSize3D: [1.9, 1.8, 0.4],
    defaultColor: [0.32, 0.66, 0.96],
  },
  {
    id: "chart-gauge",
    name: "刻度仪表盘",
    category: "chart",
    subCategory: "仪表盘",
    themes: ["dark", "light", "asset"],
    description: "负荷率与健康度实时指针仪表盘",
    defaultSize2D: [260, 220, 1],
    defaultSize3D: [1.8, 1.6, 0.4],
    defaultColor: [0, 0.62, 1],
  },
  {
    id: "chart-radar",
    name: "多维雷达图",
    category: "chart",
    subCategory: "雷达图",
    themes: ["dark", "light"],
    description: "多指标综合能力评估雷达图",
    defaultSize2D: [280, 240, 1],
    defaultSize3D: [1.9, 1.8, 0.4],
    defaultColor: [0.38, 0.56, 0.96],
  },
  {
    id: "chart-scatter",
    name: "散点气泡图",
    category: "chart",
    subCategory: "其他",
    themes: ["dark", "light"],
    description: "多维相关性分布与异常点聚类气泡图",
    defaultSize2D: [360, 220, 1],
    defaultSize3D: [2.4, 1.5, 0.4],
    defaultColor: [0.28, 0.74, 0.88],
  },
  {
    id: "media-image",
    name: "图片",
    category: "media",
    subCategory: "默认媒体",
    themes: ["dark", "asset"],
    description: "山海鲸图片组件：默认/选中双态、后期滤镜与展示动画",
    defaultSize2D: [200, 200, 1],
    defaultSize3D: [2.8, 1.6, 0.3],
    defaultColor: [0.38, 0.52, 0.74],
  },
  {
    id: "media-video",
    name: "视频",
    category: "media",
    subCategory: "默认媒体",
    themes: ["dark", "asset"],
    description: "山海鲸视频组件：本地/网络视频播放与画布内控制条",
    defaultSize2D: [200, 200, 1],
    defaultSize3D: [2.8, 1.6, 0.3],
    defaultColor: [0.25, 0.44, 0.68],
  },
  {
    id: "media-monitor",
    name: "监控",
    category: "media",
    subCategory: "默认媒体",
    themes: ["dark", "asset"],
    description: "山海鲸监控组件：HLS/FLV 直播流与 LIVE 控制条",
    defaultSize2D: [200, 200, 1],
    defaultSize3D: [2.8, 1.6, 0.3],
    defaultColor: [0.3, 0.62, 0.9],
  },
  {
    id: "media-carousel",
    name: "轮播图",
    category: "media",
    subCategory: "默认媒体",
    themes: ["dark", "asset"],
    description: "山海鲸轮播图组件：平移/翻转过渡、卡片模式与切换按钮",
    defaultSize2D: [200, 200, 1],
    defaultSize3D: [2.8, 1.6, 0.3],
    defaultColor: [0.12, 0.48, 0.82],
  },
  {
    id: "media-carousel-video",
    name: "轮播视频",
    category: "media",
    subCategory: "默认媒体",
    themes: ["dark", "asset"],
    description: "山海鲸轮播视频组件：多段视频顺序循环播放",
    defaultSize2D: [200, 200, 1],
    defaultSize3D: [2.8, 1.6, 0.3],
    defaultColor: [0.06, 0.56, 0.94],
  },
  {
    id: "media-pdf",
    name: "基础PDF",
    category: "media",
    subCategory: "默认媒体",
    themes: ["dark", "asset"],
    description: "山海鲸基础PDF组件：翻页按钮与页码指示",
    defaultSize2D: [1047, 586, 1],
    defaultSize3D: [2.8, 2.0, 0.3],
    defaultColor: [0.72, 0.48, 0.2],
  },
  {
    id: "media-audio",
    name: "音频",
    category: "media",
    subCategory: "默认媒体",
    themes: ["dark", "asset"],
    description: "山海鲸音频组件：胶囊控制条与音量调节",
    defaultSize2D: [457, 54, 1],
    defaultSize3D: [2.4, 0.6, 0.2],
    defaultColor: [0.38, 0.75, 0.55],
  },
  {
    id: "control-tabs",
    name: "选项卡切换",
    category: "control",
    subCategory: "选项卡",
    themes: ["dark", "light", "asset"],
    description: "联动看板状态与数据筛选的多标签控件",
    defaultSize2D: [300, 44, 1],
    defaultSize3D: [2.2, 0.45, 0.2],
    defaultColor: [0, 0.54, 1],
  },
  {
    id: "control-select",
    name: "下拉筛选器",
    category: "control",
    subCategory: "选择器",
    themes: ["dark", "light"],
    description: "区域、设备或时间范围下拉选择器",
    defaultSize2D: [200, 40, 1],
    defaultSize3D: [1.6, 0.45, 0.2],
    defaultColor: [0.3, 0.58, 0.88],
  },
  {
    id: "control-button",
    name: "交互触发按钮",
    category: "control",
    subCategory: "按钮",
    themes: ["dark", "light", "asset"],
    description: "支持下发控制指令或弹窗联动的按钮",
    defaultSize2D: [140, 42, 1],
    defaultSize3D: [1.2, 0.45, 0.25],
    defaultColor: [0.08, 0.58, 0.96],
  },
  {
    id: "control-switch",
    name: "状态切换开关",
    category: "control",
    subCategory: "开关",
    themes: ["dark", "light"],
    description: "远程设备启停与模式切换开关控件",
    defaultSize2D: [120, 40, 1],
    defaultSize3D: [1.0, 0.4, 0.25],
    defaultColor: [0.16, 0.72, 0.62],
  },
  {
    id: "map-china",
    name: "中国地图",
    category: "map",
    subCategory: "轮廓地图",
    themes: ["dark", "light", "asset"],
    description: "支持全国省市区行政边界下钻与色阶映射的轮廓地图",
    defaultSize2D: [640, 420, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.12, 0.48, 0.78],
  },
  {
    id: "map-world",
    name: "世界地图",
    category: "map",
    subCategory: "轮廓地图",
    themes: ["dark", "light", "asset"],
    description: "全球国家与地区行政轮廓平面地图",
    defaultSize2D: [640, 400, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.16, 0.54, 0.82],
  },
  {
    id: "map-usa",
    name: "美国地图",
    category: "map",
    subCategory: "轮廓地图",
    themes: ["dark", "asset"],
    description: "北美州级行政区划轮廓地图",
    defaultSize2D: [600, 380, 1],
    defaultSize3D: [4.2, 2.8, 0.3],
    defaultColor: [0.2, 0.58, 0.86],
  },
  {
    id: "map-custom",
    name: "自定义地图",
    category: "map",
    subCategory: "轮廓地图",
    themes: ["dark", "asset"],
    description: "支持导入 GeoJSON / TopoJSON 自定义区域轮廓地图",
    defaultSize2D: [600, 400, 1],
    defaultSize3D: [4.2, 2.8, 0.3],
    defaultColor: [0.22, 0.62, 0.88],
  },
  {
    id: "map-world-1",
    name: "世界地图一",
    category: "map",
    subCategory: "轮廓地图",
    themes: ["dark", "asset"],
    description: "深色地貌晕渲世界轮廓地图（支持热力/飞线/标记叠加）",
    defaultSize2D: [640, 400, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.14, 0.52, 0.76],
  },
  {
    id: "map-world-2",
    name: "世界地图二",
    category: "map",
    subCategory: "轮廓地图",
    themes: ["dark", "asset"],
    description: "浅色地貌晕渲世界轮廓地图（支持经贸散点与区域着色）",
    defaultSize2D: [640, 400, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.18, 0.6, 0.84],
  },
  {
    id: "map-gis-satellite",
    name: "GIS卫星地图（卫星）",
    category: "map",
    subCategory: "瓦片地图",
    themes: ["dark", "asset"],
    description: "高清卫星遥感影像瓦片地图底图",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.18, 0.52, 0.42],
  },
  {
    id: "map-gis",
    name: "GIS电子地图（基础）",
    category: "map",
    subCategory: "瓦片地图",
    themes: ["dark", "light", "asset"],
    description: "支持矢量瓦片与点位聚合的平面电子地图",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.12, 0.42, 0.62],
  },
  {
    id: "map-gis-blackgold",
    name: "GIS地图（黑金）",
    category: "map",
    subCategory: "瓦片地图",
    themes: ["dark", "asset"],
    description: "黑金配色暗色大屏专属 GIS 瓦片底图",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.78, 0.62, 0.24],
  },
  {
    id: "map-gis-blueblack",
    name: "GIS地图（蓝黑）",
    category: "map",
    subCategory: "瓦片地图",
    themes: ["dark", "asset"],
    description: "蓝黑配色数字孪生指挥大屏 GIS 瓦片底图",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.14, 0.48, 0.85],
  },
  {
    id: "map-gis-grassgreen",
    name: "GIS地图（草绿）",
    category: "map",
    subCategory: "瓦片地图",
    themes: ["dark", "asset"],
    description: "草绿生态主题空间可视化 GIS 瓦片底图",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.24, 0.68, 0.42],
  },
  {
    id: "map-gis-lightblue",
    name: "GIS地图（浅蓝）",
    category: "map",
    subCategory: "瓦片地图",
    themes: ["dark", "asset"],
    description: "清爽浅蓝底图配合空间分布与点位叠加的 GIS 瓦片地图",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.36, 0.72, 0.94],
  },
  {
    id: "map-gis-darkblue",
    name: "GIS地图（深蓝）",
    category: "map",
    subCategory: "瓦片地图",
    themes: ["dark", "asset"],
    description: "深蓝夜光路网 GIS 瓦片地图底图",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4.5, 3, 0.3],
    defaultColor: [0.1, 0.36, 0.68],
  },
  {
    id: "3d-whaletwin",
    name: "3D空场景",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "鲸孪生 3D 空场景组件，添加到看板后双击进入 3D 模型图层编辑",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.0, 0.54, 1.0],
  },
  {
    id: "3d-whaletwin-gis",
    name: "3D GIS底座",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "带地形基准平面与传感基站的鲸孪生 GIS 底座场景",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.14, 0.72, 0.78],
  },
  {
    id: "3d-whaletwin-realistic-map",
    name: "写实风3D地图",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "晴朗日光与真实材质地表路网的鲸孪生写实风 3D 地图",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.24, 0.56, 0.44],
  },
  {
    id: "3d-whaletwin-tech-map",
    name: "科技风3D地图",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "暗色科幻底图配合霓虹矢量路网与泛光特效的 3D 地图",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.12, 0.75, 0.98],
  },
  {
    id: "3d-whaletwin-building-a",
    name: "建筑底座场景A（性能优先）",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "现代园区建筑群、鸟瞰植被与电子围栏底座鲸孪生 3D 场景（性能优先）",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.24, 0.64, 0.9],
  },
  {
    id: "3d-whaletwin-building-b",
    name: "建筑底座场景B(视觉优先)",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "合院式综合体与高品质光影氛围鲸孪生 3D 场景（视觉优先）",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.62, 0.56, 0.5],
  },
  {
    id: "3d-whaletwin-product",
    name: "产品展示3D场景",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "展台聚光与自动旋转镜头的工业产品细节展示 3D 场景",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.86, 0.68, 0.28],
  },
  {
    id: "3d-whaletwin-pipeline",
    name: "管道3D场景",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "工业管廊与流动管网节点预设 3D 场景",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.24, 0.68, 0.88],
  },
  {
    id: "3d-whaletwin-city",
    name: "科技风3D城市",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "科技蓝高层建筑群鲸孪生 3D 城市数字孪生组件",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.22, 0.56, 0.98],
  },
  {
    id: "3d-whaletwin-product-demo",
    name: "产品展示示例",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "环幕展厅与交互式多配色产品展示示例 3D 场景",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.78, 0.82, 0.88],
  },
  {
    id: "3d-whaletwin-cesium",
    name: "Cesium集成开发",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "开启 Cesium 相机同步与自适应站心原点的 3D 场景",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.32, 0.72, 0.92],
  },
  {
    id: "3d-whaletwin-oblique",
    name: "倾斜摄影3D场景",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "预置 3D Tiles 倾斜摄影容器与单体化区块的实景三维场景",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.64, 0.62, 0.58],
  },
  {
    id: "3d-whaletwin-reservoir",
    name: "水库河道倾斜摄影",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "结合河谷坝体、动态水体与倾斜摄影的水利孪生场景",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.12, 0.62, 0.82],
  },
  {
    id: "3d-whaletwin-undersea",
    name: "海底3D场景",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "深海雾效与海床地形光影配置的水下数字孪生场景",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.05, 0.45, 0.72],
  },
  {
    id: "3d-whaletwin-pointcloud",
    name: "点云3D场景",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["dark", "asset"],
    description: "暗色测量背景与高对比度点云标定框的激光点云 3D 场景",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.22, 0.9, 0.82],
  },
  {
    id: "3d-whaletwin-park",
    name: "未来园区沙盘",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["asset"],
    description: "预置楼宇塔楼、研发中心与园区道路的鲸孪生 3D 场景组件",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.16, 0.68, 0.96],
  },
  {
    id: "3d-whaletwin-warehouse",
    name: "仓储调度场景",
    category: "3d",
    subCategory: "鲸孪生",
    themes: ["asset"],
    description: "预置货架、装载平台与调度车的鲸孪生 3D 仓储孪生组件",
    defaultSize2D: [1920, 1080, 1],
    defaultSize3D: [4, 2, 4],
    defaultColor: [0.92, 0.62, 0.24],
  },
]

export const CHART_PRESETS: ComponentPreset[] = chartCatalog.map((entry) => {
  const node = chartPaletteNode(entry)
  const hex = (node.color ?? "#6cbcff").replace(/^#/, "")
  const color: Vector = /^[\da-f]{6}$/i.test(hex)
    ? [0, 2, 4].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255) as Vector
    : [0.42, 0.74, 1]
  return {
    id: `data-wind-${entry.thumbnail ?? entry.kind}`, name: entry.label, category: "chart",
    subCategory: entry.category,
    themes: entry.darkOnly ? ["dark", "asset"] : ["dark", "light", "asset"],
    description: `${entry.category} · ${entry.label}`,
    defaultSize2D: [node.boxSize?.x ?? 420, node.boxSize?.y ?? 260, 1],
    defaultSize3D: [2.4, 1.5, 0.4], defaultColor: color, chartEntry: entry,
  }
})

export const CONTROL_PRESETS: ComponentPreset[] = [
  ...darkControlEntries.map((entry): ComponentPreset => ({
    id: controlPresetId(entry.controlKind),
    name: entry.label,
    category: "control",
    subCategory: "默认控件",
    themes: ["dark", "asset"],
    description: entry.label,
    controlKind: entry.controlKind,
    controlTemplate: entry,
    defaultSize2D: [entry.size[0], entry.size[1], 1],
    defaultSize3D: [2, 0.5, 0.2],
    defaultColor: [0.29, 0.62, 1],
  })),
  ...lightControlEntries.map((entry): ComponentPreset => ({
    id: `control-light-${String(entry.order).padStart(2, "0")}-${entry.controlKind}`,
    name: entry.label,
    category: "control",
    subCategory: "默认控件",
    themes: ["light"],
    description: `${entry.label}（浅色）`,
    controlKind: entry.controlKind,
    controlTemplate: entry,
    defaultSize2D: [entry.size[0], entry.size[1], 1],
    defaultSize3D: [2, 0.5, 0.2],
    defaultColor: [0.29, 0.62, 1],
  })),
]

const DARK_ONLY_TEXT_IDS = new Set(["text-report", "text-multiline", "text-flip-counter"])

export const TEXT_PRESETS: ComponentPreset[] = textCatalog.map((entry) => ({
  id: entry.id, name: entry.name, category: "text", subCategory: entry.category,
  themes: DARK_ONLY_TEXT_IDS.has(entry.id) ? ["dark", "asset"] : ["dark", "light", "asset"],
  description: entry.name, textEntry: entry,
  defaultSize2D: [entry.size[0], entry.size[1], 1], defaultSize3D: [2, 0.5, 0.2],
  defaultColor: [0.42, 0.74, 1],
}))

export const COMPONENT_PRESETS: ComponentPreset[] = [
  ...CHART_PRESETS,
  ...CONTROL_PRESETS,
  ...TEXT_PRESETS,
  ...TOPOLOGY_PRESETS,
  ...BUILTIN_PRESETS.filter(
    (preset) =>
      preset.category !== "chart" &&
      preset.category !== "control" &&
      preset.category !== "text" &&
      preset.category !== "suite",
  ),
]

export function createDefaultTwinScene(presetId?: string): Scene {
  const officialScene = buildOfficialWhaleTwinScene(presetId)
  if (officialScene) {
    return officialScene
  }
  const slug = (presetId ?? "default").replace(/^3d-whaletwin-?/, "") || "blank"
  const withV2Defaults = (
    base: Scene,
    extra?: {
      extraNodes?: TwinSceneNode[]
      extraMaterials?: TwinMaterialDef[]
      includeGisFolder?: boolean
    },
  ): Scene => {
    const bg = base.background ?? "#131820"
    const pose = base.camera ?? { position: [11, 8.5, 13], target: [0, 0.7, 0] }
    const ss = createDefaultTwinSceneSettings(bg)
    ss.worldOrigin = {
      adaptive: false,
      lon: 120.0,
      lat: 30.28,
      alt: 5.1,
      presets: [{ name: "位置1", lon: 120.0, lat: 30.28, alt: 5.1 }],
    }
    ss.quality = {
      aa: "msaa",
      msaaSamples: 4,
      resolutionMode: "component",
      resolutionScale: 1.0,
    }
    ss.postProcess = {
      toneMapping: "aces",
      contrast: 1.0,
      saturation: 0.0,
      hue: 0.0,
      brightness: 0.0,
      exposure: { mode: "manual", value: 1.0 },
    }
    const cam = createDefaultTwinCamera(pose)
    cam.name = "鸟瞰相机"
    cam.near = 1.0
    cam.far = 5000.0
    cam.zDistance = [1, 5000]
    cam.limits = {
      minRadius: 1,
      maxRadius: 10_000_000,
      minBetaDeg: 1,
      maxBetaDeg: 85,
    }

    const materials: TwinMaterialDef[] = [...(extra?.extraMaterials ?? [])]
    const modelChildIds: string[] = []
    const shapeChildIds: string[] = []
    const gisChildIds: string[] = []
    const plotChildIds: string[] = []
    const pairedNodes: TwinSceneNode[] = []

    const hydratedCuboids = (base.cuboids ?? []).map((c, idx) => {
      const cid = c.id ?? `layer-${slug}-${idx + 1}`
      const mid = c.materialId ?? `mat-${slug}-${idx + 1}`
      const isGround = c.presetId === "3d-ground"
      const isWater = c.presetId === "3d-water"
      const isPrimarySlab = idx === 0 && isGround
      const objName = c.name || `对象 ${idx + 1}`
      if (isWater) {
        materials.push({
          id: mid,
          name: `${objName}材质`,
          kind: "water",
          water: {
            waveshapeType: "gerstner",
            waterType: "pool",
            foamWidth: 0.8,
            animSpeed: 1.0,
            flowDir: [1, 0],
          },
        })
      } else {
        materials.push({
          id: mid,
          name: `${objName}材质`,
          kind: "pbr",
          pbr: {
            ior: 1.51,
            albedoColor: isPrimarySlab ? "#ffffff" : colorHex(c.color),
            ...(isPrimarySlab
              ? {
                  albedoTextureUrl: "resources/Group 2.p_13.di",
                  albedoUvScale: [24, 24] as [number, number],
                }
              : {}),
            roughness: isGround ? 0.85 : c.presetId === "3d-equipment" ? 0.38 : 0.52,
            metallic: c.presetId === "3d-equipment" || c.presetId === "3d-sensor-tower" ? 0.35 : 0.08,
            alpha: 1.0,
            receiveAoRegion: true,
            receiveVideoFusion: true,
            receiveSnow: true,
            receiveWater: true,
          },
        })
      }
      const nid = `node-${cid}`
      const parentFolder = isGround || isWater ? "group-shapes" : "group-models"
      if (parentFolder === "group-shapes") shapeChildIds.push(nid)
      else modelChildIds.push(nid)

      pairedNodes.push({
        id: nid,
        name: objName,
        parentId: parentFolder,
        kind: isWater ? "water" : "primitive",
        visible: !c.hidden,
        selectable: !isPrimarySlab,
        highlightOnPick: !isPrimarySlab,
        castShadows: !isGround && !isWater,
        receiveShadows: true,
        collision: isGround,
        opacity: c.opacity ?? 1.0,
        materialId: mid,
        position: [...c.center] as Vector,
        rotationDeg: [c.rotateX ?? 0, c.rotation ?? 0, c.rotateY ?? 0],
        scale: [1, 1, 1],
        props: isWater
          ? {
              waterKind: "lake",
              sizeX: c.size[0],
              sizeZ: c.size[2],
              sourceLayerId: cid,
            }
          : {
              shape: isGround ? "ground" : "box",
              width: c.size[0],
              height: c.size[1],
              depth: c.size[2],
              ...(isGround
                ? { "ground-size": [c.size[0], c.size[2]], receiveDecals: true }
                : { "box-size": [...c.size] }),
              sourceLayerId: cid,
            },
      })
      return { ...c, id: cid, materialId: mid }
    })

    const normalizedExtraNodes: TwinSceneNode[] = (extra?.extraNodes ?? []).map((en) => {
      const defaultParent =
        en.parentId ??
        (en.kind === "gisImagery" || en.kind === "gisTerrain" || en.kind === "tiles3d" || en.kind === "gisVector"
          ? "group-gis"
          : en.kind === "primitive" || en.kind === "water" || en.kind === "terrain"
            ? "group-shapes"
            : en.kind === "gltfModel" || en.kind === "instancedMesh"
              ? "group-models"
              : "group-plotting")
      if (defaultParent === "group-gis") gisChildIds.push(en.id)
      else if (defaultParent === "group-shapes") shapeChildIds.push(en.id)
      else if (defaultParent === "group-models") modelChildIds.push(en.id)
      else plotChildIds.push(en.id)
      return {
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        ...en,
        parentId: defaultParent,
      }
    })

    const folders: TwinSceneNode[] = [
      {
        id: "group-models",
        name: "模型层",
        kind: "transformGroup",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        children: modelChildIds,
        props: { folderRole: "models", isBuiltinGroup: true },
      },
      ...(extra?.includeGisFolder || gisChildIds.length > 0
        ? [
            {
              id: "group-gis",
              name: "GIS层",
              kind: "transformGroup" as const,
              visible: true,
              selectable: true,
              position: [0, 0, 0] as Vector,
              rotationDeg: [0, 0, 0] as Vector,
              scale: [1, 1, 1] as Vector,
              children: gisChildIds,
              props: { folderRole: "gis", isBuiltinGroup: true },
            },
          ]
        : []),
      {
        id: "group-shapes",
        name: "形状",
        kind: "transformGroup",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        children: shapeChildIds,
        props: { folderRole: "shapes", isBuiltinGroup: true },
      },
      {
        id: "group-plotting",
        name: "标绘层",
        kind: "transformGroup",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        children: plotChildIds,
        props: { folderRole: "plotting", isBuiltinGroup: true },
      },
    ]

    return {
      ...base,
      cuboids: hydratedCuboids,
      schemaVersion: 2,
      sceneSettings: ss,
      sky: createDefaultTwinSkySettings(bg),
      cameras: [cam],
      materials,
      nodes: [...folders, ...pairedNodes, ...normalizedExtraNodes],
      interactions: [],
      dataBindings: [],
      extensions: [],
    }
  }
  if (presetId === "3d-whaletwin-park") {
    return withV2Defaults({
      view: "scene",
      background: "#131820",
      camera: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      cuboids: [
        { name: "场地", category: "3d", presetId: "3d-ground", center: [0, -0.21, 0], size: [9.5, 0.42, 7.5], color: [0.12, 0.25, 0.37] },
        { name: "办公塔楼 A", category: "3d", presetId: "3d-building", center: [-2.8, 1.6, -1.1], size: [1.25, 3.2, 1.4], color: [0.2, 0.66, 0.91] },
        { name: "办公塔楼 B", category: "3d", presetId: "3d-building", center: [-0.6, 2.05, -1.6], size: [1.32, 4.1, 1.35], color: [0.3, 0.53, 0.97] },
        { name: "办公塔楼 C", category: "3d", presetId: "3d-building", center: [1.6, 1.25, -1.9], size: [1.38, 2.5, 1.48], color: [0.26, 0.81, 0.82] },
        { name: "研发中心", category: "3d", presetId: "3d-building", center: [2.65, 0.77, 0.15], size: [2.2, 1.54, 1.85], color: [0.37, 0.57, 0.92] },
        { name: "服务中心", category: "3d", presetId: "3d-building", center: [-2.15, 0.55, 1.8], size: [2.3, 1.1, 1.45], color: [0.22, 0.42, 0.73] },
        { name: "中心水景", category: "3d", presetId: "3d-ground", center: [0.65, 0.035, 1.65], size: [2.1, 0.07, 2.0], color: [0.13, 0.67, 0.79] },
        { name: "绿化带", category: "3d", presetId: "3d-ground", center: [3.3, 0.1, 2.15], size: [1.25, 0.2, 1.25], color: [0.22, 0.7, 0.66] },
        { name: "塔楼信号站", category: "3d", presetId: "3d-sensor-tower", center: [-0.6, 4.35, -1.6], size: [0.55, 0.5, 0.55], color: [0.62, 0.77, 1] },
        { name: "园区主干道", category: "3d", presetId: "3d-ground", center: [0, 0.016, 3.02], size: [8.5, 0.032, 0.52], color: [0.3, 0.37, 0.5] },
      ],
    })
  }
  if (presetId === "3d-whaletwin-warehouse") {
    return withV2Defaults({
      view: "scene",
      background: "#131820",
      camera: { position: [11, 8.5, 12], target: [0, 0.35, 0] },
      cuboids: [
        { name: "仓储地坪", category: "3d", presetId: "3d-ground", center: [0, -0.22, 0], size: [9.2, 0.44, 7.1], color: [0.22, 0.24, 0.31] },
        { name: "货架 A1", category: "3d", presetId: "3d-equipment", center: [-2.9, 0.65, -1.2], size: [0.67, 1.3, 2.95], color: [0.54, 0.42, 0.58] },
        { name: "货架 A2", category: "3d", presetId: "3d-equipment", center: [-1.65, 0.65, -1.2], size: [0.67, 1.3, 2.95], color: [0.54, 0.42, 0.58] },
        { name: "货架 B1", category: "3d", presetId: "3d-equipment", center: [1.1, 0.65, -1.2], size: [0.67, 1.3, 2.95], color: [0.54, 0.42, 0.58] },
        { name: "装载平台", category: "3d", presetId: "3d-ground", center: [1.7, 0.19, 1.52], size: [3.28, 0.38, 1.28], color: [0.52, 0.34, 0.29] },
        { name: "调度车", category: "3d", presetId: "3d-equipment", center: [-2.15, 0.25, 2.04], size: [1.22, 0.5, 0.67], color: [0.99, 0.66, 0.26] },
      ],
    })
  }
  if (presetId === "3d-whaletwin-gis") {
    return withV2Defaults(
      {
        view: "scene",
        background: "#0f1722",
        camera: { position: [10, 7.5, 11], target: [0, 0.2, 0] },
        cuboids: [
          { name: "GIS地形平面", category: "3d", presetId: "3d-ground", center: [0, -0.12, 0], size: [10, 0.24, 8], color: [0.12, 0.28, 0.38] },
          { name: "中心监测基站", category: "3d", presetId: "3d-sensor-tower", center: [0, 1.1, 0], size: [0.8, 2.2, 0.8], color: [0.16, 0.78, 0.96] },
        ],
      },
      {
        includeGisFolder: true,
        extraNodes: [
          { id: "gis-imagery-main", name: "卫星影像底图", kind: "gisImagery", props: { provider: "wmts", projection: "webMercator", opacity: 1 } },
          { id: "gis-terrain-main", name: "DEM高程地形", kind: "gisTerrain", props: { provider: "terrainRgb", exaggeration: 1.2 } },
        ],
      },
    )
  }
  if (presetId === "3d-whaletwin-city") {
    return withV2Defaults(
      {
        view: "scene",
        background: "#0e1522",
        camera: { position: [12, 9.2, 13.5], target: [0, 1.1, 0] },
        cuboids: [
          { name: "城市底座", category: "3d", presetId: "3d-ground", center: [0, -0.18, 0], size: [10.5, 0.36, 8.5], color: [0.11, 0.18, 0.28] },
        ],
      },
      {
        extraNodes: [
          { id: "city-landmark-glow", name: "地标主塔", kind: "gltfModel", position: [0, 0, -0.8], scale: [1.0, 1.0, 1.0], props: { modelUrl: "/kits/modellib/glb/buildings/glow-city-blue.glb", gltfUrl: "/kits/modellib/glb/buildings/glow-city-blue.glb" } },
          { id: "city-cbd-spire", name: "金融大厦 A", kind: "gltfModel", position: [-2.6, 0, -0.4], scale: [0.85, 0.85, 0.85], props: { modelUrl: "/kits/modellib/glb/buildings/com-cbd-spire.glb", gltfUrl: "/kits/modellib/glb/buildings/com-cbd-spire.glb" } },
          { id: "city-finance-center", name: "金融大厦 B", kind: "gltfModel", position: [2.5, 0, -0.6], scale: [0.85, 0.85, 0.85], props: { modelUrl: "/kits/modellib/glb/buildings/com-finance-center.glb", gltfUrl: "/kits/modellib/glb/buildings/com-finance-center.glb" } },
          { id: "city-expo-hall", name: "会展中心", kind: "gltfModel", position: [0.2, 0, 2.1], scale: [0.9, 0.9, 0.9], props: { modelUrl: "/kits/modellib/glb/buildings/com-expo-hall.glb", gltfUrl: "/kits/modellib/glb/buildings/com-expo-hall.glb" } },
          { id: "city-streamer", name: "城市动脉流光", kind: "streamer", props: { "streamer-width": 1.2, "animation-speed": 120 } },
          { id: "city-flyline", name: "数据汇聚飞线", kind: "flyline", props: { curvature: 0.4 } },
        ],
      },
    )
  }
  if (presetId === "3d-whaletwin-realistic-map") {
    const sc = withV2Defaults(
      {
        view: "scene",
        background: "#131820",
        camera: { position: [13, 9, 13.5], target: [0, 0.5, 0] },
        cuboids: [
          { name: "写实地形底板", category: "3d", presetId: "3d-ground", center: [0, -0.15, 0], size: [10, 0.3, 8], color: [0.24, 0.34, 0.28] },
          { name: "写实区块建筑", category: "3d", presetId: "3d-building", center: [-1.6, 1.3, -0.8], size: [1.6, 2.6, 1.6], color: [0.72, 0.74, 0.76] },
          { name: "写实路网", category: "3d", presetId: "3d-ground", center: [0, 0.02, 1.8], size: [9, 0.04, 0.6], color: [0.28, 0.3, 0.33] },
        ],
      },
      {
        includeGisFolder: true,
        extraNodes: [
          { id: "realistic-vector", name: "写实行政边界", kind: "gisVector", props: { format: "geojson" } },
          { id: "realistic-markers", name: "区域标注点", kind: "marker", position: [0, 1.5, 0] },
        ],
      },
    )
    if (sc.sceneSettings?.dayNight) sc.sceneSettings.dayNight.hour = 10.5
    return sc
  }
  if (presetId === "3d-whaletwin-tech-map") {
    const sc = withV2Defaults(
      {
        view: "scene",
        background: "#08111e",
        camera: { position: [12.5, 10, 12.5], target: [0, 0.4, 0] },
        cuboids: [
          { name: "科技底图", category: "3d", presetId: "3d-ground", center: [0, -0.15, 0], size: [10, 0.3, 8], color: [0.06, 0.1, 0.18] },
          { name: "核心节点楼宇", category: "3d", presetId: "3d-building", center: [0, 1.6, 0], size: [1.3, 3.2, 1.3], color: [0.12, 0.75, 0.98] },
        ],
      },
      {
        extraNodes: [
          { id: "tech-map-polygon", name: "发光行政区块", kind: "polygon", props: { color: "#0ea5e9", thickness: 0.3 } },
          { id: "tech-map-flyline", name: "区域联动飞线", kind: "flyline", props: { curvature: 0.45 } },
        ],
      },
    )
    if (sc.sceneSettings) {
      sc.sceneSettings.postProcess = {
        ...sc.sceneSettings.postProcess,
        bloom: { enabled: true, weight: 0.45 },
      }
    }
    return sc
  }
  if (presetId === "3d-whaletwin-building-a") {
    const sc = withV2Defaults(
      {
        view: "scene",
        background: "#131820",
        camera: { position: [11.5, 8, 12.5], target: [0, 1.2, 0] },
        cuboids: [
          { name: "广场基座", category: "3d", presetId: "3d-ground", center: [0, -0.15, 0], size: [9, 0.3, 7], color: [0.18, 0.22, 0.28] },
          { name: "裙房底座", category: "3d", presetId: "3d-building", center: [0, 0.5, 0], size: [4.5, 1, 2.8], color: [0.35, 0.46, 0.58] },
          { name: "主塔楼 A1", category: "3d", presetId: "3d-building", center: [-1.2, 2.2, 0], size: [1.4, 3.4, 1.4], color: [0.24, 0.64, 0.9] },
          { name: "主塔楼 A2", category: "3d", presetId: "3d-building", center: [1.2, 1.9, 0], size: [1.4, 2.8, 1.4], color: [0.28, 0.7, 0.94] },
        ],
      },
      {
        extraNodes: [{ id: "bldg-a-marker", name: "楼栋信息标牌", kind: "marker", position: [-1.2, 4.1, 0] }],
      },
    )
    if (sc.sceneSettings) {
      sc.sceneSettings.light3d = { mode: "autoByPerformance", minGpuScore: 60 }
    }
    return sc
  }
  if (presetId === "3d-whaletwin-building-b") {
    const sc = withV2Defaults(
      {
        view: "scene",
        background: "#16141c",
        camera: { position: [12, 7.5, 11.5], target: [0, 0.9, 0] },
        cuboids: [
          { name: "综合体台地", category: "3d", presetId: "3d-ground", center: [0, -0.15, 0], size: [9.2, 0.3, 7.4], color: [0.22, 0.2, 0.24] },
          { name: "L型主楼", category: "3d", presetId: "3d-building", center: [-1.4, 1.3, -1], size: [3.6, 2.6, 1.5], color: [0.62, 0.56, 0.5] },
          { name: "中庭连廊", category: "3d", presetId: "3d-building", center: [1.2, 0.9, 0.8], size: [2.4, 1.8, 1.6], color: [0.42, 0.68, 0.86] },
        ],
      },
      {
        extraNodes: [{ id: "bldg-b-spotlight", name: "建筑立面聚光灯", kind: "spotLight", position: [0, 6, 3] }],
      },
    )
    if (sc.sceneSettings?.dayNight) sc.sceneSettings.dayNight.hour = 17.5
    return sc
  }
  if (presetId === "3d-whaletwin-product") {
    const sc = withV2Defaults(
      {
        view: "scene",
        background: "#11161f",
        camera: { position: [6.5, 4.2, 7.5], target: [0, 0.8, 0] },
        cuboids: [
          { name: "展示圆台", category: "3d", presetId: "3d-ground", center: [0, -0.12, 0], size: [4.2, 0.24, 4.2], color: [0.16, 0.19, 0.24] },
        ],
      },
      {
        extraNodes: [
          { id: "product-hero-model", name: "核心展品", kind: "gltfModel", position: [0, 0, 0], scale: [1, 1, 1], props: { modelUrl: "/kits/modellib/glb/datacenter-kit/abb-vfd.glb", gltfUrl: "/kits/modellib/glb/datacenter-kit/abb-vfd.glb" } },
          { id: "product-accent-model", name: "配套展品", kind: "gltfModel", position: [1.35, 0, 0.9], scale: [1, 1, 1], props: { modelUrl: "/kits/modellib/glb/samples/smart-speaker.glb", gltfUrl: "/kits/modellib/glb/samples/smart-speaker.glb" } },
          { id: "product-key-light", name: "主舞台聚光灯", kind: "spotLight", position: [2, 5, 3] },
          { id: "product-carousel", name: "展品轮播动画", kind: "carouselAnimation", props: { "interval-sec": 4, "duration-sec": 1 } },
        ],
      },
    )
    if (sc.cameras?.[0]) sc.cameras[0].autoRotate = { enabled: true, speed: 0.4 }
    return sc
  }
  if (presetId === "3d-whaletwin-pipeline") {
    return withV2Defaults(
      {
        view: "scene",
        background: "#101722",
        camera: { position: [11, 7.2, 11.5], target: [0, 0.6, 0] },
        cuboids: [
          { name: "管廊地坪", category: "3d", presetId: "3d-ground", center: [0, -0.15, 0], size: [9.6, 0.3, 6.8], color: [0.18, 0.22, 0.27] },
        ],
      },
      {
        extraNodes: [
          { id: "pipeline-compressor", name: "主泵站压缩机", kind: "gltfModel", position: [-2.6, 0, 0], scale: [1, 1, 1], props: { modelUrl: "/kits/modellib/glb/industrial-kit/air-compressor.glb", gltfUrl: "/kits/modellib/glb/industrial-kit/air-compressor.glb" } },
          { id: "pipeline-tank", name: "储罐单元", kind: "gltfModel", position: [2.6, 0, -0.6], scale: [0.65, 0.65, 0.65], props: { modelUrl: "/kits/modellib/glb/equipment/sedimentation-tank.glb", gltfUrl: "/kits/modellib/glb/equipment/sedimentation-tank.glb" } },
          { id: "pipeline-seg-straight", name: "直管段", kind: "gltfModel", position: [-0.8, 0.6, 0], scale: [1, 1, 1], props: { modelUrl: "/kits/station-authoring/straight.glb", gltfUrl: "/kits/station-authoring/straight.glb" } },
          { id: "pipeline-seg-elbow", name: "弯头连接", kind: "gltfModel", position: [0.8, 0.6, 0], scale: [1, 1, 1], props: { modelUrl: "/kits/station-authoring/elbow.glb", gltfUrl: "/kits/station-authoring/elbow.glb" } },
          { id: "pipeline-seg-tee", name: "三通节点", kind: "gltfModel", position: [0, 0.6, 0], scale: [1, 1, 1], props: { modelUrl: "/kits/station-authoring/tee.glb", gltfUrl: "/kits/station-authoring/tee.glb" } },
          { id: "pipeline-seg-flange", name: "法兰接口", kind: "gltfModel", position: [-1.6, 0.6, 0], scale: [1, 1, 1], props: { modelUrl: "/kits/station-authoring/flange.glb", gltfUrl: "/kits/station-authoring/flange.glb" } },
          {
            id: "main-pipeline",
            name: "主管网",
            kind: "pipeline",
            props: { points: [[-2.4, 0.6, 0], [0, 0.6, 0], [2.4, 0.6, -0.6]], radius: 0.25, uvSpeed: 1.5 },
          },
        ],
      },
    )
  }
  if (presetId === "3d-whaletwin-cesium") {
    const sc = withV2Defaults(
      {
        view: "scene",
        background: "#0b1524",
        camera: { position: [13, 10, 14], target: [0, 0.4, 0] },
        cuboids: [
          { name: "地球局部曲面", category: "3d", presetId: "3d-ground", center: [0, -0.15, 0], size: [10.2, 0.3, 8.2], color: [0.11, 0.24, 0.39] },
        ],
      },
      {
        includeGisFolder: true,
        extraNodes: [
          { id: "cesium-tiles3d", name: "Cesium 3D Tiles 图层", kind: "tiles3d", props: { url: "/kits/assets/tileset.json", tilesetUrl: "/kits/assets/tileset.json", maxScreenSpaceError: 16 } },
          { id: "cesium-ref-city", name: "参考建筑群", kind: "gltfModel", position: [0, 0, 0], scale: [0.85, 0.85, 0.85], props: { modelUrl: "/kits/modellib/glb/buildings/guiyang-ref.glb", gltfUrl: "/kits/modellib/glb/buildings/guiyang-ref.glb" } },
        ],
      },
    )
    if (sc.sceneSettings) {
      sc.sceneSettings.useCesiumCamera = true
      if (sc.sceneSettings.worldOrigin) sc.sceneSettings.worldOrigin.adaptive = true
    }
    return sc
  }
  if (presetId === "3d-whaletwin-oblique") {
    return withV2Defaults(
      {
        view: "scene",
        background: "#141a22",
        camera: { position: [11.8, 8.6, 12.2], target: [0, 0.8, 0] },
        cuboids: [
          { name: "测绘地面", category: "3d", presetId: "3d-ground", center: [0, -0.15, 0], size: [9.5, 0.3, 7.6], color: [0.24, 0.27, 0.25] },
        ],
      },
      {
        includeGisFolder: true,
        extraNodes: [
          { id: "oblique-tiles3d", name: "倾斜摄影实景模型", kind: "tiles3d", props: { url: "/kits/assets/tileset.json", tilesetUrl: "/kits/assets/tileset.json", maxScreenSpaceError: 16 } },
          { id: "oblique-companion-glb", name: "倾斜摄影建筑样板", kind: "gltfModel", position: [-1.1, 0, 0.2], scale: [0.9, 0.9, 0.9], props: { modelUrl: "/kits/modellib/glb/buildings/oblique-sample.glb", gltfUrl: "/kits/modellib/glb/buildings/oblique-sample.glb" } },
        ],
      },
    )
  }
  if (presetId === "3d-whaletwin-reservoir") {
    return withV2Defaults(
      {
        view: "scene",
        background: "#101c28",
        camera: { position: [12.4, 8.8, 12.8], target: [0, 0.4, 0] },
        cuboids: [
          { name: "河道岸坡", category: "3d", presetId: "3d-ground", center: [0, -0.15, 0], size: [10, 0.3, 8], color: [0.24, 0.3, 0.25] },
          { name: "库区水体", category: "3d", presetId: "3d-water", center: [0, 0.25, 1.4], size: [7.2, 0.16, 4], color: [0.12, 0.62, 0.82] },
        ],
      },
      {
        includeGisFolder: true,
        extraNodes: [
          { id: "reservoir-tiles3d", name: "河道倾斜摄影模型", kind: "tiles3d", props: { url: "/kits/assets/tileset-reservoir.json", tilesetUrl: "/kits/assets/tileset-reservoir.json", maxScreenSpaceError: 16 } },
          { id: "reservoir-dam-glb", name: "拦河闸坝", kind: "gltfModel", position: [0, 0, -1.2], scale: [0.85, 0.85, 0.85], props: { modelUrl: "/kits/modellib/glb/buildings/sluice-dam.glb", gltfUrl: "/kits/modellib/glb/buildings/sluice-dam.glb" } },
          { id: "reservoir-mountain-a", name: "左岸山体", kind: "gltfModel", position: [-4.2, 0, -2.5], scale: [0.7, 0.7, 0.7], props: { modelUrl: "/kits/modellib/glb/environment/mountain-a.glb", gltfUrl: "/kits/modellib/glb/environment/mountain-a.glb" } },
          { id: "reservoir-mountain-b", name: "右岸山体", kind: "gltfModel", position: [4.2, 0, -2.5], scale: [0.7, 0.7, 0.7], props: { modelUrl: "/kits/modellib/glb/environment/mountain-b.glb", gltfUrl: "/kits/modellib/glb/environment/mountain-b.glb" } },
          { id: "reservoir-water", name: "库区水面", kind: "water", props: { waterKind: "lake", sizeX: 120, sizeZ: 80 } },
        ],
      },
    )
  }
  if (presetId === "3d-whaletwin-undersea") {
    const sc = withV2Defaults(
      {
        view: "scene",
        background: "#062840",
        camera: { position: [11, 6.2, 12], target: [0, 0.3, 0] },
        cuboids: [
          { name: "海床地形", category: "3d", presetId: "3d-ground", center: [0, -0.2, 0], size: [10, 0.4, 8], color: [0.05, 0.22, 0.34] },
        ],
      },
      {
        extraNodes: [
          { id: "undersea-station", name: "海底观测舱", kind: "gltfModel", position: [0, 0, 0], scale: [0.55, 0.55, 0.55], props: { modelUrl: "/kits/modellib/glb/equipment/sedimentation-tank.glb", gltfUrl: "/kits/modellib/glb/equipment/sedimentation-tank.glb" } },
          { id: "undersea-dolphin", name: "海豚", kind: "gltfModel", position: [2.2, 1.8, 1.2], scale: [0.85, 0.85, 0.85], props: { modelUrl: "/kits/modellib/glb/people-animals/dolphin.glb", gltfUrl: "/kits/modellib/glb/people-animals/dolphin.glb" } },
          { id: "undersea-rock-1", name: "海床礁石 1", kind: "gltfModel", position: [-2.8, 0, 1.6], scale: [0.9, 0.9, 0.9], props: { modelUrl: "/kits/modellib/glb/environment/rock-1.glb", gltfUrl: "/kits/modellib/glb/environment/rock-1.glb" } },
          { id: "undersea-rock-2", name: "海床礁石 2", kind: "gltfModel", position: [2.9, 0, -1.5], scale: [0.75, 0.75, 0.75], props: { modelUrl: "/kits/modellib/glb/environment/rock-2.glb", gltfUrl: "/kits/modellib/glb/environment/rock-2.glb" } },
          { id: "undersea-rock-3", name: "海床礁石 3", kind: "gltfModel", position: [-1.8, 0, -2.1], scale: [0.65, 0.65, 0.65], props: { modelUrl: "/kits/modellib/glb/environment/rock-3.glb", gltfUrl: "/kits/modellib/glb/environment/rock-3.glb" } },
          { id: "undersea-ocean", name: "海面折射层", kind: "water", position: [0, 4.5, 0], props: { waterKind: "ocean" } },
          { id: "undersea-light", name: "深海探测光源", kind: "pointLight", position: [0, 2.5, 1.5] },
        ],
      },
    )
    if (sc.sky) sc.sky.fog = { enabled: true, color: "#083a5c", density: 0.06 }
    return sc
  }
  if (presetId === "3d-whaletwin-product-demo") {
    const sc = withV2Defaults(
      {
        view: "scene",
        background: "#cdd3dc",
        camera: { position: [5.8, 2.8, 6.8], target: [0, 0.75, 0] },
        cuboids: [
          { name: "环幕展厅地坪", category: "3d", presetId: "3d-ground", center: [0, -0.06, 0], size: [12, 0.12, 12], color: [0.8, 0.83, 0.87] },
        ],
      },
      {
        extraNodes: [
          {
            id: "demo-vehicle-hero",
            name: "演示车型主体",
            kind: "gltfModel",
            position: [0, 0, 0],
            scale: [1, 1, 1],
            props: {
              modelUrl: "/kits/modellib/glb/vehicles/car-white.glb",
              gltfUrl: "/kits/modellib/glb/vehicles/car-white.glb",
              colorVariants: [
                { label: "珍珠白", modelUrl: "/kits/modellib/glb/vehicles/car-white.glb", color: "#f2f4f8" },
                { label: "熔岩橙", modelUrl: "/kits/modellib/glb/vehicles/coupe-orange.glb", color: "#ea580c" },
              ],
            },
          },
          { id: "demo-spotlight", name: "环幕柔光灯", kind: "spotLight", position: [0, 5.5, 2] },
          { id: "demo-hotspots", name: "车型热点标注", kind: "marker", position: [0, 1.6, 0] },
        ],
      },
    )
    if (sc.cameras?.[0]) sc.cameras[0].autoRotate = { enabled: true, speed: 0.35 }
    return sc
  }
  if (presetId === "3d-whaletwin-pointcloud") {
    const sampleInstances = Array.from({ length: 128 }, (_, idx) => {
      const ring = Math.floor(idx / 16)
      const seg = idx % 16
      const angle = (seg / 16) * Math.PI * 2
      const radius = 1.2 + (ring % 4) * 0.65
      const y = 0.2 + Math.floor(ring / 4) * 1.15 + ((seg % 3) * 0.18)
      return {
        position: [
          Number((Math.cos(angle) * radius).toFixed(3)),
          Number(y.toFixed(3)),
          Number((Math.sin(angle) * radius).toFixed(3)),
        ] as [number, number, number],
        scale: [0.12, 0.12, 0.12] as [number, number, number],
        color: ring < 4 ? "#38bdf8" : "#2dd4bf",
      }
    })
    return withV2Defaults(
      {
        view: "scene",
        background: "#0a0f18",
        camera: { position: [11, 8, 11.5], target: [0, 0.8, 0] },
        cuboids: [
          { name: "点云基准网格", category: "3d", presetId: "3d-ground", center: [0, -0.1, 0], size: [9.6, 0.2, 7.6], color: [0.07, 0.1, 0.16] },
        ],
      },
      {
        extraNodes: [
          {
            id: "pointcloud-ply-scan",
            name: "激光点云扫描模型",
            kind: "gltfModel",
            position: [0, 0, 0],
            scale: [1, 1, 1],
            props: {
              modelUrl: "/kits/whaletwin/assets/sample-lidar.ply",
              splatUrl: "/kits/whaletwin/assets/sample-lidar.ply",
              isPointCloud: true,
            },
          },
          {
            id: "pointcloud-instances",
            name: "激光点云采样层",
            kind: "instancedMesh",
            position: [0, 0, 0],
            props: {
              pointSize: 4,
              instances: sampleInstances,
              splatUrl: "/kits/whaletwin/assets/sample-lidar.ply",
            },
          },
        ],
      },
    )
  }
  const emptyBg = "#0d192b"
  const emptyPose = { position: [0, 12, 30] as Vector, target: [0, 0, -16.5] as Vector }
  const sceneSettings = createDefaultTwinSceneSettings(emptyBg)
  sceneSettings.axisHelper = false
  sceneSettings.grid = { enabled: false, size: 100, step: 5 }
  sceneSettings.dayNight = { mode: "manual", hour: 8.0, cycleMinutes: 60.0, timezone: 8 }
  sceneSettings.worldOrigin = {
    adaptive: false,
    lon: 120.0,
    lat: 30.28,
    alt: 5.1,
    activePresetIndex: 0,
    presets: [{ name: "位置1", lon: 120.0, lat: 30.28, alt: 5.1 }],
  }
  sceneSettings.quality = {
    ...sceneSettings.quality,
    aa: "msaa",
    msaaSamples: 8,
    resolutionMode: "component",
    resolutionScale: 1.0,
    preloadVolumetricLight: true,
    warmupFile: "resources/warmup-bj4vctz3bxbo.bin",
  }
  sceneSettings.postProcess = {
    ...sceneSettings.postProcess,
    toneMapping: "none",
    contrast: 1.0,
    saturation: 0.0,
    hue: 0.0,
    brightness: 0.0,
    exposure: { ...sceneSettings.postProcess?.exposure, mode: "manual", value: 1.0 },
  }

  const sky = createDefaultTwinSkySettings(emptyBg)
  sky.lensFlareIntensity = 0
  sky.sun = {
    intensity: 1.8,
    color: "#ffffff",
    affectSky: true,
    atmosphereTint: true,
    azimuthDeg: 0.0,
    shadowsEnabled: true,
    shadowType: "cascaded",
    cascades: 3,
    shadowResolution: 4096,
    shadowStrength: 1.0,
    shadowBias: 0.000005,
    shadowNormalBias: 0.0001,
    spatialSizeM: 100,
    refreshInterval: 1,
    maxBuildingHeight: 100,
  }
  sky.ambient = {
    intensity: 0.1,
    topColor: "#ffffff",
    bottomColor: "#222222",
  }
  sky.ibl = {
    source: "sky",
    reflectionIntensity: 1.0,
    diffuseIntensity: 1.0,
    rotationDeg: 0,
  }
  sky.clouds = {
    enabled: false,
    quality: "low",
    altitudeM: 1500,
    thicknessM: 4000,
    density: 0.335,
    coverage: 0.538,
    repeat: 3,
    erosionStrength: 1,
    erosionRepeat: 75,
  }
  sky.fog = {
    enabled: false,
    color: "#6a87a8",
    density: 0,
    heightFalloff: 10,
    heightOffset: 0,
    maxOpacity: 1,
    startDistance: 0,
    endDistance: 0,
    maxViewAltitudeM: 65536,
  }
  sky.atmosphere = {
    groundColor: "#0f1d33",
    aerialPerspective: true,
    multiScattering: 1,
    rayleighScale: 1,
    rayleighExponent: 8,
    mieScale: 1,
    mieExponent: 1.2,
    anisotropy: 0.8,
  }
  sky.weather = {
    weatherType: "none",
    windSpeed: 0,
    windDirDeg: 0,
  }

  const mainCam = createDefaultTwinCamera(emptyPose)
  mainCam.name = "鸟瞰相机"
  mainCam.near = 1.0
  mainCam.far = 5000.0
  mainCam.zDistance = [1, 5000]
  mainCam.viewSize = 1.0
  mainCam.limits = {
    minRadius: 1,
    maxRadius: 10_000_000,
    minBetaDeg: 1,
    maxBetaDeg: 85,
  }

  return {
    view: "scene",
    background: emptyBg,
    camera: emptyPose,
    schemaVersion: 2,
    sceneSettings,
    sky,
    cameras: [mainCam],
    materials: [
      {
        id: "mat-ground-default",
        name: "平面材质",
        kind: "pbr",
        pbr: {
          ior: 1.51,
          unlit: false,
          disableLighting: false,
          backfaceCulling: true,
          twoSidedLighting: false,
          receiveVideoFusion: true,
          receiveSnow: true,
          receiveWater: true,
          receiveAoRegion: true,
          albedoColor: "#ffffff",
          albedoTextureUrl: "resources/Group 2.p_13.di",
          albedoUvScale: [100, 100],
          albedoUvOffset: [0, 0],
          albedoUvSet: 0,
          albedoStrength: 1.0,
          roughness: 0.88,
          metallic: 0.0,
          alpha: 1.0,
        },
      },
    ],
    nodes: [
      {
        id: "group-models",
        name: "模型层",
        kind: "transformGroup",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        props: { folderRole: "models", isBuiltinGroup: true },
      },
      {
        id: "group-shapes",
        name: "形状",
        kind: "transformGroup",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        children: ["node-ground-default"],
        props: { folderRole: "shapes", isBuiltinGroup: true },
      },
      {
        id: "node-ground-default",
        name: "平面",
        parentId: "group-shapes",
        kind: "primitive",
        visible: true,
        selectable: false,
        castShadows: false,
        receiveShadows: true,
        collision: true,
        opacity: 1.0,
        materialId: "mat-ground-default",
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        props: {
          shape: "ground",
          "ground-size": [1000, 1000],
          width: 1000,
          height: 0.02,
          depth: 1000,
          receiveDecals: true,
          sourceLayerId: "layer-ground-default",
        },
      },
      {
        id: "group-plotting",
        name: "标绘层",
        kind: "transformGroup",
        visible: true,
        selectable: true,
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        props: { folderRole: "plotting", isBuiltinGroup: true },
      },
    ],
    cuboids: [
      {
        id: "layer-ground-default",
        name: "平面",
        category: "3d",
        presetId: "3d-ground",
        center: [0, 0, 0],
        size: [1000, 0.02, 1000],
        color: [0.78, 0.76, 0.74],
      },
    ],
    interactions: [],
    dataBindings: [],
    extensions: [],
  }
}


export type AlignmentAction =
  | "center-h"
  | "center-v"
  | "top"
  | "middle-v"
  | "bottom"
  | "left"
  | "center-x"
  | "right"

export type DistributeAction =
  | "top"
  | "middle-v"
  | "bottom"
  | "left"
  | "center-x"
  | "right"

export type LayerOrderAction = "top" | "bottom" | "up" | "down"

export type DebugLogEntry = {
  id: string
  time: string
  channel: "dev" | "system"
  level: "info" | "warn" | "error"
  message: string
}

export function colorHex(color: Vector): string {
  const channels = color.map((value) => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0))
    return Math.round(clamped * 255)
      .toString(16)
      .padStart(2, "0")
  })
  return `#${channels.join("")}`
}

export function hexToRgb(hex: string): Vector {
  const normalized = hex.trim().replace(/^#/, "")
  if (normalized.length === 3) {
    const r = parseInt(normalized[0] + normalized[0], 16) / 255
    const g = parseInt(normalized[1] + normalized[1], 16) / 255
    const b = parseInt(normalized[2] + normalized[2], 16) / 255
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b]
    }
  }
  if (/^[0-9a-fA-F]{6}$/.test(normalized)) {
    const r = parseInt(normalized.slice(0, 2), 16) / 255
    const g = parseInt(normalized.slice(2, 4), 16) / 255
    const b = parseInt(normalized.slice(4, 6), 16) / 255
    return [r, g, b]
  }
  return [0, 0, 0]
}

export function findLastIndexSafe<T>(
  arr: readonly T[],
  predicate: (item: T, index: number) => boolean
): number {
  for (let i = arr.length - 1; i >= 0; i -= 1) {
    if (predicate(arr[i], i)) {
      return i
    }
  }
  return -1
}

export function findLastSafe<T>(
  arr: readonly T[],
  predicate: (item: T, index: number) => boolean
): T | undefined {
  const index = findLastIndexSafe(arr, predicate)
  return index === -1 ? undefined : arr[index]
}

function rotatedLayerHalfExtents(size: Vector, rotationDeg?: number): [number, number] {
  const w = Math.abs(size[0])
  const h = Math.abs(size[2])
  const deg = typeof rotationDeg === "number" && Number.isFinite(rotationDeg) ? rotationDeg : 0
  if (deg % 360 === 0) return [w / 2, h / 2]
  const rad = (deg * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  return [(w * cos + h * sin) / 2, (w * sin + h * cos) / 2]
}

export function computeAlignedCenters(
  layers: readonly Pick<EditableLayer, "id" | "center" | "size" | "locked" | "rotation">[],
  action: AlignmentAction,
  board: boolean,
  boundsWidth: number,
  boundsHeight: number,
): Map<string, Vector> {
  const targets = layers.filter((layer) => !layer.locked)
  const result = new Map<string, Vector>()
  if (targets.length === 0) return result

  const halfX = board ? boundsWidth / 2 : 4
  const halfY = board ? boundsHeight / 2 : 4

  if (targets.length >= 2 && action !== "center-h" && action !== "center-v") {
    const extents = new Map(
      targets.map((l) => [l.id, rotatedLayerHalfExtents(l.size, board ? l.rotation : 0)] as const),
    )
    const minLeft = Math.min(...targets.map((l) => l.center[0] - (extents.get(l.id)?.[0] ?? l.size[0] / 2)))
    const maxRight = Math.max(...targets.map((l) => l.center[0] + (extents.get(l.id)?.[0] ?? l.size[0] / 2)))
    const minTop = Math.min(...targets.map((l) => l.center[2] - (extents.get(l.id)?.[1] ?? l.size[2] / 2)))
    const maxBottom = Math.max(...targets.map((l) => l.center[2] + (extents.get(l.id)?.[1] ?? l.size[2] / 2)))
    const midX = (minLeft + maxRight) / 2
    const midZ = (minTop + maxBottom) / 2

    for (const layer of targets) {
      const [cx, cy, cz] = layer.center
      const [hx, hz] = extents.get(layer.id) ?? [layer.size[0] / 2, layer.size[2] / 2]
      let nextX = cx
      let nextZ = cz
      switch (action) {
        case "top":
          nextZ = minTop + hz
          break
        case "middle-v":
          nextZ = midZ
          break
        case "bottom":
          nextZ = maxBottom - hz
          break
        case "left":
          nextX = minLeft + hx
          break
        case "center-x":
          nextX = midX
          break
        case "right":
          nextX = maxRight - hx
          break
      }
      result.set(layer.id, [Number(nextX.toFixed(3)), cy, Number(nextZ.toFixed(3))])
    }
    return result
  }

  for (const layer of targets) {
    const [cx, cy, cz] = layer.center
    const [hx, hz] = rotatedLayerHalfExtents(layer.size, board ? layer.rotation : 0)
    let nextX = cx
    let nextZ = cz
    switch (action) {
      case "center-h":
      case "center-x":
        nextX = 0
        break
      case "center-v":
      case "middle-v":
        nextZ = 0
        break
      case "top":
        nextZ = board ? -(halfY - hz) : -halfY
        break
      case "bottom":
        nextZ = board ? halfY - hz : halfY
        break
      case "left":
        nextX = board ? -(halfX - hx) : -halfX
        break
      case "right":
        nextX = board ? halfX - hx : halfX
        break
    }
    result.set(layer.id, [Number(nextX.toFixed(3)), cy, Number(nextZ.toFixed(3))])
  }
  return result
}

export function computeDistributedCenters(
  layers: readonly Pick<EditableLayer, "id" | "center" | "size" | "locked" | "hidden" | "rotation">[],
  action: DistributeAction,
): Map<string, Vector> {
  const targets = layers.filter((layer) => !layer.locked && !layer.hidden)
  const result = new Map<string, Vector>()
  if (targets.length < 3) return result

  const isHorizontal = action === "left" || action === "center-x" || action === "right"
  const axis: 0 | 2 = isHorizontal ? 0 : 2
  const edgeSign = action === "left" || action === "top" ? -1 : action === "right" || action === "bottom" ? 1 : 0

  const halfOf = (layer: Pick<EditableLayer, "size" | "rotation">) => {
    const [hx, hz] = rotatedLayerHalfExtents(layer.size, layer.rotation)
    return axis === 0 ? hx : hz
  }
  const coordOf = (layer: Pick<EditableLayer, "center" | "size" | "rotation">) =>
    layer.center[axis] + edgeSign * halfOf(layer)

  const sorted = targets.slice().sort((a, b) => coordOf(a) - coordOf(b))
  const minCoord = coordOf(sorted[0])
  const maxCoord = coordOf(sorted[sorted.length - 1])
  const step = (maxCoord - minCoord) / (sorted.length - 1)

  for (let i = 0; i < sorted.length; i += 1) {
    const layer = sorted[i]
    const targetEdgeOrCenter = minCoord + i * step
    const nextAxisVal = Number((targetEdgeOrCenter - edgeSign * halfOf(layer)).toFixed(3))
    const nextCenter: Vector = [...layer.center]
    nextCenter[axis] = nextAxisVal
    result.set(layer.id, nextCenter)
  }
  return result
}
