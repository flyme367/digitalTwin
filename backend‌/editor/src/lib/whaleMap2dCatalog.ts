/**
 * Local asset catalog for 鲸地图 (WhaleMap2D) edit-mode resource rail.
 *
 * Strictly aligned 1:1 with ShanHaiBi v4.7.14 `二维孪生` Resource Library:
 * - 元素: all 35 ShanHaiBi industry categories backed by verified local WebP assets
 * - GIS: exact 10 presets across 影像 (2), 矢量 (+ import), 行政区划 (3), 气象 (4: 气象热力图/风场/波浪/等值线), 图片 (1: 默认底图)
 * - 标绘: exact 77 presets across 标记 (52 = 基础标记 + 图形标记 + 23 主题标记 + 27 通用标记),
 *   飞线 (2: 基础飞线组/飞线轨迹), 线段 (8: 基础线段组 + 线段样式一~七), 图形 (2: 圆/多边形),
 *   军事标记 (9), 热力图 (1), 测绘 (3: 距离/面积/坐标)
 * - 动效: exact 1 preset (路径动画)
 * ZERO external CDN URLs.
 */

import type { WhaleMapMilitaryPlotKind } from "@/lib/whaleMap2dRuntime"
import type { WhaleMap2dPlotTool } from "@/components/WhaleMap2dEditHud"
export {
  MAP2D_ELEMENT_CATEGORIES,
  MAP2D_ELEMENT_ICONS,
  type Map2dElementCategory,
  type Map2dElementIconEntry,
} from "@/lib/whaleMap2dElementData"

export type Map2dPoiEntry = {
  readonly id: string
  readonly name: string
  readonly file: string
  readonly url: string
  readonly group: "主题标记" | "通用标记"
}

/** Exact 50 ShanHaiBi POI labels (23 主题标记 + 27 通用标记). */
const POI_LABELS: ReadonlyArray<readonly [string, string, "主题标记" | "通用标记"]> = [
  // 23 主题标记 (exact ShanHaiBi k-1 order)
  ["theme-hospital", "医院", "主题标记"],
  ["theme-pharmacy", "药店", "主题标记"],
  ["theme-bank", "银行", "主题标记"],
  ["theme-library", "图书馆", "主题标记"],
  ["theme-dining", "餐饮", "主题标记"],
  ["theme-restaurant", "饭馆", "主题标记"],
  ["theme-noodle", "面馆", "主题标记"],
  ["theme-drinks", "饮品店", "主题标记"],
  ["theme-bus", "公交车", "主题标记"],
  ["theme-metro", "地铁站", "主题标记"],
  ["theme-airport", "飞机场", "主题标记"],
  ["theme-railway", "火车站", "主题标记"],
  ["theme-parking", "停车场", "主题标记"],
  ["theme-charging", "充电站", "主题标记"],
  ["theme-gas", "加油站", "主题标记"],
  ["theme-pier", "码头", "主题标记"],
  ["theme-scenery", "自然风光", "主题标记"],
  ["theme-temple", "寺庙", "主题标记"],
  ["theme-museum", "博物馆", "主题标记"],
  ["theme-hotel", "酒店", "主题标记"],
  ["theme-mall", "商超", "主题标记"],
  ["theme-toilet", "公共卫生间", "主题标记"],
  ["theme-gym", "体育馆", "主题标记"],
  // 27 通用标记 (exact ShanHaiBi k-1 order)
  ["common-mark1", "标记1", "通用标记"],
  ["common-mark2", "标记2", "通用标记"],
  ["common-mark3", "标记3", "通用标记"],
  ["common-mark4", "标记4", "通用标记"],
  ["common-mark5", "标记5", "通用标记"],
  ["common-cinema", "电影院", "通用标记"],
  ["common-stadium", "体育场", "通用标记"],
  ["common-zoo", "动物园", "通用标记"],
  ["common-library", "图书馆", "通用标记"],
  ["common-park", "游乐园", "通用标记"],
  ["common-parking", "停车场", "通用标记"],
  ["common-bus", "公交站", "通用标记"],
  ["common-metro", "地铁站", "通用标记"],
  ["common-service", "服务大厅", "通用标记"],
  ["common-rescue", "救助站", "通用标记"],
  ["common-repair", "修理厂", "通用标记"],
  ["common-market", "超市", "通用标记"],
  ["common-atm", "ATM", "通用标记"],
  ["common-toilet", "公共厕所", "通用标记"],
  ["common-store", "便利店", "通用标记"],
  ["common-photo", "照相馆", "通用标记"],
  ["common-hospital", "医院", "通用标记"],
  ["common-phone", "公用电话", "通用标记"],
  ["common-school", "学校", "通用标记"],
  ["common-office", "办公楼", "通用标记"],
  ["common-cctv", "监控", "通用标记"],
  ["common-shopping", "商场", "通用标记"],
]

export const MAP2D_POI_ICONS: readonly Map2dPoiEntry[] = POI_LABELS.map(
  ([key, name, group]) => ({
    id: `poi-${key}`,
    name,
    file: `${key}.webp`,
    url: `/kits/map2d/icons/poi/${key}.webp`,
    group,
  }),
)

/** Exact 2 base marker cards shown ahead of POI icons in ShanHaiBi `标绘 -> 标记`. */
export const MAP2D_BASE_MARKERS: ReadonlyArray<{
  readonly id: string
  readonly name: string
  readonly shape: "pin" | "hex"
  readonly color: string
  readonly thumb: string
  readonly group: "全部"
}> = [
  {
    id: "mk-base-pin",
    name: "基础标记",
    shape: "pin",
    color: "#4f8ef7",
    thumb: "/kits/map2d/icons/marker-default.webp",
    group: "全部",
  },
  {
    id: "mk-base-hex",
    name: "图形标记",
    shape: "hex",
    color: "#60a5fa",
    thumb: "/kits/map2d/icons/marker-hex.webp",
    group: "全部",
  },
]

export type Map2dWeatherSubGroup = "热力图" | "粒子" | "等值线"

/** Exact 10 ShanHaiBi `GIS` presets across 5 sub-categories (`影像/矢量/行政区划/气象/图片`). */
export const MAP2D_GIS_SERVICES: ReadonlyArray<{
  readonly id: string
  readonly name: string
  readonly subType: "影像" | "矢量" | "行政区划" | "气象" | "图片"
  readonly weatherGroup?: Map2dWeatherSubGroup
  readonly thumb?: string
  readonly desc: string
}> = [
  // 影像 (2 presets; `+` import card rendered separately)
  {
    id: "gis-arcgis-sat",
    name: "ArcGIS卫星",
    subType: "影像",
    thumb: "/kits/map2d/thumbs/gis-arcgis-sat.webp",
    desc: "ArcGIS 高清卫星遥感影像底图",
  },
  {
    id: "gis-mapbox-vec",
    name: "Mapbox矢量",
    subType: "影像",
    thumb: "/kits/map2d/thumbs/gis-mapbox-vec.webp",
    desc: "Mapbox 矢量切片影像底图",
  },
  // 行政区划 (3 presets; `+` custom GeoJSON import rendered separately)
  {
    id: "gis-admin-world",
    name: "世界各国轮廓",
    subType: "行政区划",
    thumb: "/kits/map2d/thumbs/map-world.webp",
    desc: "全球国家边界 GeoJSON 轮廓",
  },
  {
    id: "gis-admin-china",
    name: "中国各省市轮廓",
    subType: "行政区划",
    thumb: "/kits/map2d/thumbs/map-china.webp",
    desc: "34省498市区三级下钻轮廓",
  },
  {
    id: "gis-admin-usa",
    name: "美国各州轮廓",
    subType: "行政区划",
    thumb: "/kits/map2d/thumbs/map-usa.webp",
    desc: "北美州级行政区划轮廓",
  },
  // 气象 (4 presets across 热力图 / 粒子 / 等值线)
  {
    id: "gis-weather-heatmap",
    name: "气象热力图",
    subType: "气象",
    weatherGroup: "热力图",
    desc: "网格气象气温/气压标量热力场",
  },
  {
    id: "gis-weather-wind",
    name: "风场",
    subType: "气象",
    weatherGroup: "粒子",
    desc: "双线性 U/V 风场动态粒子流线",
  },
  {
    id: "gis-weather-wave",
    name: "波浪",
    subType: "气象",
    weatherGroup: "粒子",
    desc: "海面涌浪与洋流动态波纹场",
  },
  {
    id: "gis-weather-isoline",
    name: "等值线",
    subType: "气象",
    weatherGroup: "等值线",
    desc: "等压线 / 等温线气象等值轮廓",
  },
  // 图片 (1 preset; `+` image upload rendered separately)
  {
    id: "gis-image-overlay",
    name: "默认底图",
    subType: "图片",
    thumb: "/kits/map2d/thumbs/map-gis.webp",
    desc: "本地/网络单张图片底图叠加",
  },
]

/** Exact 2 ShanHaiBi `标绘 -> 飞线` presets. */
export const MAP2D_FLYLINE_PRESETS: ReadonlyArray<{
  readonly id: string
  readonly name: string
  readonly style: "curve" | "straight"
  readonly color: string
  readonly width: number
  readonly speed: number
  readonly curvature: number
  readonly trailGlow: boolean
}> = [
  {
    id: "fl-basic",
    name: "基础飞线组",
    style: "curve",
    color: "#38bdf8",
    width: 2.2,
    speed: 1,
    curvature: 0.24,
    trailGlow: false,
  },
  {
    id: "fl-trajectory",
    name: "飞线轨迹",
    style: "curve",
    color: "#f59e0b",
    width: 3,
    speed: 1.4,
    curvature: 0.32,
    trailGlow: true,
  },
]

/** Exact 8 ShanHaiBi `标绘 -> 线段` presets (`基础线段组` + `线段样式一`~`线段样式七`). */
export const MAP2D_POLYLINE_PRESETS: ReadonlyArray<{
  readonly id: string
  readonly name: string
  readonly color: string
  readonly width: number
  readonly pattern: "solid" | "dashed" | "stripe" | "arrow"
  readonly lineType: "solid" | "dashed"
  readonly patternStyle: "none" | "glow" | "arrow1" | "arrow2" | "arrow3"
  readonly speed: number
}> = [
  {
    id: "pl-basic",
    name: "基础线段组",
    color: "#38bdf8",
    width: 3,
    pattern: "solid",
    lineType: "solid",
    patternStyle: "none",
    speed: 1,
  },
  {
    id: "pl-style-1",
    name: "线段样式一",
    color: "#22d3ee",
    width: 4,
    pattern: "stripe",
    lineType: "solid",
    patternStyle: "glow",
    speed: 1.2,
  },
  {
    id: "pl-style-2",
    name: "线段样式二",
    color: "#f59e0b",
    width: 3.5,
    pattern: "dashed",
    lineType: "dashed",
    patternStyle: "none",
    speed: 1,
  },
  {
    id: "pl-style-3",
    name: "线段样式三",
    color: "#34d399",
    width: 4,
    pattern: "arrow",
    lineType: "solid",
    patternStyle: "arrow1",
    speed: 1.1,
  },
  {
    id: "pl-style-4",
    name: "线段样式四",
    color: "#60a5fa",
    width: 4.5,
    pattern: "arrow",
    lineType: "solid",
    patternStyle: "arrow2",
    speed: 1.4,
  },
  {
    id: "pl-style-5",
    name: "线段样式五",
    color: "#f43f5e",
    width: 4,
    pattern: "arrow",
    lineType: "dashed",
    patternStyle: "arrow3",
    speed: 1.3,
  },
  {
    id: "pl-style-6",
    name: "线段样式六",
    color: "#a78bfa",
    width: 5,
    pattern: "stripe",
    lineType: "solid",
    patternStyle: "glow",
    speed: 1.8,
  },
  {
    id: "pl-style-7",
    name: "线段样式七",
    color: "#facc15",
    width: 3,
    pattern: "dashed",
    lineType: "dashed",
    patternStyle: "arrow1",
    speed: 1.5,
  },
]

/** Exact 2 ShanHaiBi `标绘 -> 图形` presets. */
export const MAP2D_SHAPE_PRESETS: ReadonlyArray<{
  readonly id: "circle" | "polygon"
  readonly name: string
  readonly tool: WhaleMap2dPlotTool
}> = [
  { id: "circle", name: "圆", tool: "circle" },
  { id: "polygon", name: "多边形", tool: "polygon" },
]

/** Exact 9 ShanHaiBi `标绘 -> 军事标记` presets in live k-1 order. */
export const MAP2D_MILITARY_PRESETS: ReadonlyArray<{
  readonly kind: WhaleMapMilitaryPlotKind
  readonly name: string
}> = [
  { kind: "attack-arrow", name: "攻击箭头" },
  { kind: "attack-arrow-swallow", name: "燕尾攻击箭头" },
  { kind: "squad-combat", name: "平尾攻击箭头" },
  { kind: "straight-arrow", name: "粗直箭头" },
  { kind: "diagonal-arrow", name: "燕尾直箭头" },
  { kind: "assault-direction", name: "粗单尖直箭头" },
  { kind: "double-arrow", name: "钳击箭头" },
  { kind: "sector", name: "闭合曲面" },
  { kind: "gathering-place", name: "集结地" },
]

/** Exact 3 ShanHaiBi `标绘 -> 测绘` presets. */
export const MAP2D_MEASURE_PRESETS: ReadonlyArray<{
  readonly tool: WhaleMap2dPlotTool
  readonly name: string
}> = [
  { tool: "measure-distance", name: "距离" },
  { tool: "measure-area", name: "面积" },
  { tool: "measure-coordinate", name: "坐标" },
]
