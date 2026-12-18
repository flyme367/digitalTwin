import type { SceneNode } from "../types";

export type WidgetKind = "text" | "metric" | "bar" | "line" | "pie" | "image" | "button" | "clock" | "table"
  | "dropdown" | "groupPanel" | "list" | "dialog" | "tabs" | "menuVertical" | "menuHorizontal" | "search" | "progress" | "iframe" | "weather"
  | "barGradient" | "barGrouped" | "barStacked" | "barPercent" | "barHorizontal" | "barHorizontalStacked"
  | "lineSmooth" | "lineMulti" | "area" | "areaGradient" | "areaStacked" | "dualAxis"
  | "radar" | "radarFilled" | "pieBasic" | "pieRose" | "scatter" | "bubble" | "gauge" | "waterball" | "funnel" | "heatmap"
  | "bar3dGrouped" | "bar3dStacked" | "pie3d" | "donut3d" | "rose3d" | "roseRing3d"
  | "calendar" | "timer" | "timeline" | "timePicker" | "timeRange" | "shape" | "flipCounter" | "dataChange"
  | "tableBasic" | "tableIndex" | "report" | "textMultiline" | "wordCloud" | "carousel" | "video" | "audio"
  | "monitor" | "carouselVideo" | "pdf"
  | "mapRegion" | "mapPoint" | "mapFlyline" | "mapHeat" | "mapTrack" | "mapBar"
  | "mapOutline" | "mapTile"
  | "twin2d" | "checkbox" | "input" | "switch" | "slider" | "timeProgress" | "colorPicker" | "upload" | "tree" | "topology";
export interface WidgetConfig {
  kind: WidgetKind; text: string; value: string; unit: string; fontSize: number;
  background: string; borderColor: string; opacity: number; radius: number;
  image: string; align: "left" | "center" | "right";
  /** 山海鲸「文本设置」：字体存 CSS font-family 栈，"" 为默认；行高/字间距 0 为默认 */
  fontFamily: string; fontWeight: number; italic: boolean; underline: boolean;
  lineHeight: number; letterSpacing: number;
  /** 山海鲸「边框设置」 */
  borderStyle: "none" | "solid" | "dashed" | "dotted"; borderWidth: number;
  /** 山海鲸「阴影设置」：shadowColor 为 "transparent" 时无阴影 */
  shadowColor: string; shadowBlur: number; shadowOffsetX: number; shadowOffsetY: number;
  /** 山海鲸「默认状态」状态机：附加状态 = 样式/内容覆盖补丁；渲染端拿到的永远是解析后的有效样式 */
  states?: unknown[];
}

/** 山海鲸「组件状态」：状态补丁只含样式/内容字段，位置、显示、锁定、数据保持节点级。 */
export const defaultWidgetStyle = {
  fontFamily: "", fontWeight: 400, italic: false, underline: false,
  lineHeight: 0, letterSpacing: 0,
  borderStyle: "solid" as WidgetConfig["borderStyle"], borderWidth: 1,
  shadowColor: "transparent", shadowBlur: 0, shadowOffsetX: 0, shadowOffsetY: 0,
};

const widgetLabels: Record<WidgetKind, string> = {
  text: "文本", metric: "指标卡", bar: "基础柱状图", line: "基础折线图", pie: "环形图", image: "图片", button: "按钮", clock: "基础时间", table: "数据表",
  dropdown: "基础下拉菜单", groupPanel: "分组面板", list: "列表", dialog: "弹窗", tabs: "可切换分组面板（选项卡）", menuVertical: "纵向菜单", menuHorizontal: "横向菜单", search: "搜索框", progress: "进度条", iframe: "iframe", weather: "天气",
  barGradient: "渐变柱状图", barGrouped: "基础分组柱状图", barStacked: "基础堆叠柱状图", barPercent: "百分比堆叠柱状图",
  barHorizontal: "基础条形图", barHorizontalStacked: "堆叠条形图", lineSmooth: "平滑折线图", lineMulti: "多系列折线图",
  area: "基础面积图", areaGradient: "渐变面积图", areaStacked: "堆叠面积图", dualAxis: "柱线双轴图",
  radar: "基础雷达图", radarFilled: "填充雷达图", pieBasic: "基础饼图", pieRose: "玫瑰图",
  scatter: "基础散点图", bubble: "气泡图", gauge: "基础仪表盘", waterball: "基础水球图", funnel: "基础漏斗图", heatmap: "基础热力图",
  bar3dGrouped: "基础3D分组柱状图", bar3dStacked: "基础3D堆叠柱状图", pie3d: "基础3D饼状图", donut3d: "基础3D环形图", rose3d: "基础3D玫瑰图", roseRing3d: "基础3D玫瑰环图",
  calendar: "基础日历", timer: "基础计时器", timeline: "基础时间轴", timePicker: "时间选择器",
  timeRange: "时间范围选择器", shape: "基础图形/形状", flipCounter: "翻牌器", dataChange: "数据变化",
  tableBasic: "基础数据表格", tableIndex: "基础表格（含序号列）", report: "中国式报表", textMultiline: "基础多行文本", wordCloud: "基础词云",
  carousel: "轮播图", video: "视频", audio: "音频", monitor: "监控", carouselVideo: "轮播视频", pdf: "基础PDF",
  mapRegion: "区域地图", mapPoint: "点地图", mapFlyline: "飞线地图", mapHeat: "热力地图", mapTrack: "轨迹地图", mapBar: "柱状地图",
  mapOutline: "轮廓地图", mapTile: "瓦片地图",
  twin2d: "二维孪生", checkbox: "复选框", input: "输入框", switch: "开关", slider: "数值滑动条",
  timeProgress: "时间进度条", colorPicker: "颜色", upload: "上传", tree: "树形控件", topology: "拓扑图",
};
/** 图表类组件目录；chartSvg 用于素材库缩略图，画布内容由 Rust 渲染。 */
export const chartWidgetKinds: WidgetKind[] = [
  "bar", "barGradient", "barGrouped", "barStacked", "barPercent", "barHorizontal", "barHorizontalStacked",
  "line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked", "dualAxis",
  "radar", "radarFilled", "pie", "pieBasic", "pieRose", "scatter", "bubble", "gauge", "waterball", "funnel", "heatmap", "table",
  "bar3dGrouped", "bar3dStacked", "pie3d", "donut3d", "rose3d", "roseRing3d",
];
export const isChartWidget = (kind: WidgetKind): boolean => chartWidgetKinds.includes(kind);
export const isNativeChart = (node: Pick<SceneNode, "widget" | "data">): boolean =>
  Boolean(node.widget && node.widget.kind !== "table" && isChartWidget(node.widget.kind) && !node.data?.__kit);
/** 媒体类组件：浏览器解码像素 → Rust 纹理绘制（boardCanvas.loadResources 白名单与面板分区共用）。 */
export const mediaWidgetKinds: WidgetKind[] = ["image", "video", "monitor", "carousel", "carouselVideo", "pdf", "audio"];
export const isMediaWidget = (kind: WidgetKind): boolean => mediaWidgetKinds.includes(kind);

/** 图表组件的示例数据：rows 支持 value2 / value3 作为第二、三系列，与“基础分组柱状图”等多系列 preset 配套。 */
const chartSamples: Partial<Record<WidgetKind, Record<string, unknown>[]>> = {
  bar: [{ name: "示例1", value: 1048 }, { name: "示例2", value: 735 }, { name: "示例3", value: 580 }, { name: "示例4", value: 1005 }, { name: "示例5", value: 700 }],
  barGradient: [{ name: "示例1", value: 1048 }, { name: "示例2", value: 735 }, { name: "示例3", value: 580 }, { name: "示例4", value: 1005 }, { name: "示例5", value: 700 }],
  barGrouped: [{ name: "示例1", value: 840, value2: 520 }, { name: "示例2", value: 560, value2: 760 }, { name: "示例3", value: 720, value2: 480 }, { name: "示例4", value: 980, value2: 640 }, { name: "示例5", value: 660, value2: 880 }],
  barStacked: [{ name: "示例1", value: 620, value2: 380 }, { name: "示例2", value: 450, value2: 520 }, { name: "示例3", value: 780, value2: 300 }, { name: "示例4", value: 540, value2: 640 }, { name: "示例5", value: 700, value2: 420 }],
  barPercent: [{ name: "示例1", value: 620, value2: 380 }, { name: "示例2", value: 450, value2: 520 }, { name: "示例3", value: 780, value2: 300 }, { name: "示例4", value: 540, value2: 640 }, { name: "示例5", value: 700, value2: 420 }],
  barHorizontal: [{ name: "示例1", value: 940 }, { name: "示例2", value: 620 }, { name: "示例3", value: 1180 }, { name: "示例4", value: 760 }, { name: "示例5", value: 1040 }],
  barHorizontalStacked: [{ name: "示例1", value: 620, value2: 380 }, { name: "示例2", value: 450, value2: 520 }, { name: "示例3", value: 780, value2: 300 }, { name: "示例4", value: 540, value2: 640 }],
  line: [{ name: "示例1", value: 420 }, { name: "示例2", value: 680 }, { name: "示例3", value: 540 }, { name: "示例4", value: 860 }, { name: "示例5", value: 620 }, { name: "示例6", value: 940 }],
  lineSmooth: [{ name: "示例1", value: 420 }, { name: "示例2", value: 680 }, { name: "示例3", value: 540 }, { name: "示例4", value: 860 }, { name: "示例5", value: 620 }, { name: "示例6", value: 940 }],
  lineMulti: [{ name: "示例1", value: 420, value2: 620, value3: 260 }, { name: "示例2", value: 680, value2: 380, value3: 540 }, { name: "示例3", value: 540, value2: 760, value3: 360 }, { name: "示例4", value: 860, value2: 480, value3: 640 }, { name: "示例5", value: 620, value2: 700, value3: 480 }],
  area: [{ name: "示例1", value: 320 }, { name: "示例2", value: 540 }, { name: "示例3", value: 460 }, { name: "示例4", value: 720 }, { name: "示例5", value: 580 }],
  areaGradient: [{ name: "示例1", value: 320 }, { name: "示例2", value: 540 }, { name: "示例3", value: 460 }, { name: "示例4", value: 720 }, { name: "示例5", value: 580 }],
  areaStacked: [{ name: "示例1", value: 320, value2: 220 }, { name: "示例2", value: 540, value2: 340 }, { name: "示例3", value: 460, value2: 300 }, { name: "示例4", value: 720, value2: 420 }, { name: "示例5", value: 580, value2: 360 }],
  dualAxis: [{ name: "示例1", value: 840, value2: 62 }, { name: "示例2", value: 560, value2: 48 }, { name: "示例3", value: 980, value2: 75 }, { name: "示例4", value: 660, value2: 55 }, { name: "示例5", value: 760, value2: 68 }],
  radar: [{ name: "开发", value: 86 }, { name: "测试", value: 72 }, { name: "运维", value: 64 }, { name: "设计", value: 90 }, { name: "产品", value: 78 }, { name: "运营", value: 68 }],
  radarFilled: [{ name: "开发", value: 86 }, { name: "测试", value: 72 }, { name: "运维", value: 64 }, { name: "设计", value: 90 }, { name: "产品", value: 78 }, { name: "运营", value: 68 }],
  pieBasic: [{ name: "示例1", value: 420 }, { name: "示例2", value: 320 }, { name: "示例3", value: 260 }, { name: "示例4", value: 180 }, { name: "示例5", value: 120 }],
  pieRose: [{ name: "示例1", value: 100 }, { name: "示例2", value: 180 }, { name: "示例3", value: 140 }, { name: "示例4", value: 80 }, { name: "示例5", value: 220 }],
  scatter: [{ name: "示例1", value: 32 }, { name: "示例2", value: 58 }, { name: "示例3", value: 46 }, { name: "示例4", value: 78 }, { name: "示例5", value: 64 }, { name: "示例6", value: 38 }, { name: "示例7", value: 82 }, { name: "示例8", value: 54 }],
  bubble: [{ name: "示例1", value: 40, value2: 30 }, { name: "示例2", value: 62, value2: 55 }, { name: "示例3", value: 28, value2: 74 }, { name: "示例4", value: 74, value2: 42 }, { name: "示例5", value: 52, value2: 86 }, { name: "示例6", value: 84, value2: 24 }, { name: "示例7", value: 36, value2: 58 }],
  gauge: [{ name: "完成率", value: 68 }],
  waterball: [{ name: "储水率", value: 46 }],
  funnel: [{ name: "访问", value: 1000 }, { name: "注册", value: 760 }, { name: "试用", value: 520 }, { name: "付费", value: 340 }, { name: "续费", value: 180 }],
  heatmap: Array.from({ length: 28 }, (_, index) => ({ name: `示例${(index % 7) + 1}`, value: [32, 58, 46, 78, 64, 38, 82, 54, 70, 44, 90, 60, 36, 76, 52, 66, 40, 84, 58, 72, 48, 62, 34, 88, 56, 74, 42, 68][index] })),
  bar3dGrouped: [{ name: "示例1", value: 840, value2: 520 }, { name: "示例2", value: 560, value2: 760 }, { name: "示例3", value: 720, value2: 480 }, { name: "示例4", value: 980, value2: 640 }],
  bar3dStacked: [{ name: "示例1", value: 620, value2: 380 }, { name: "示例2", value: 450, value2: 520 }, { name: "示例3", value: 780, value2: 300 }, { name: "示例4", value: 540, value2: 640 }],
  pie3d: [{ name: "铝", value: 130 }, { name: "铜", value: 60 }, { name: "锌", value: 95 }, { name: "铅", value: 50 }, { name: "锌合金", value: 58 }],
  donut3d: [{ name: "铝", value: 130 }, { name: "铜", value: 60 }, { name: "锌", value: 95 }, { name: "铅", value: 50 }, { name: "锌合金", value: 58 }],
  rose3d: [{ name: "铜", value: 60 }, { name: "铝", value: 130 }, { name: "锌", value: 95 }, { name: "铅", value: 70 }, { name: "金", value: 45 }],
  roseRing3d: [{ name: "铜", value: 60 }, { name: "铝", value: 130 }, { name: "锌", value: 95 }, { name: "铅", value: 70 }, { name: "金", value: 45 }],
};
export function widgetNode(kind: WidgetKind): Partial<SceneNode> & { type: "widget" } {
  return { type: "widget", name: widgetLabels[kind], color: "#6cbcff", boxSize: { x: 420, y: 260, z: 1 },
    widget: { kind, text: "", value: "", unit: "", fontSize: 24, background: "transparent",
      borderColor: "transparent", opacity: 1, radius: 0, image: "", align: "left", ...defaultWidgetStyle },
    data: { rows: structuredClone(chartSamples[kind] ?? [{ name: "一月", value: 32 }, { name: "二月", value: 58 }, { name: "三月", value: 46 }, { name: "四月", value: 78 }, { name: "五月", value: 64 }]) } };
}
export function dataAt(data: Record<string, unknown> | undefined, path: string): unknown {
  return path.split(".").filter(Boolean).reduce<unknown>((value, key) => {
    if (["__proto__", "constructor", "prototype"].includes(key)) return undefined;
    return value && typeof value === "object" ? (value as Record<string, unknown>)[key] : undefined;
  }, data);
}
