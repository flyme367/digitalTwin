export type ChartCategoryName =
  | "柱状图"
  | "条形图"
  | "折线图"
  | "面积图"
  | "双轴图"
  | "百分比图"
  | "雷达图"
  | "饼图"
  | "散点图"
  | "仪表盘"
  | "水球图"
  | "漏斗图"
  | "热力图"
  | "色块图"
  | "3D图表"
  | "其他";

export type PlanTierBadge = "基" | "专";

export interface ChartCatalogEntry {
  name: string;
  category: ChartCategoryName;
  dark: boolean;
  light: boolean;
  minPlan?: PlanTierBadge;
  internalLabel?: string;
}

export interface ChartFieldSchema {
  slots: readonly string[];
  defaultColumns: readonly string[];
}

export const DARK_CHART_CATEGORIES: readonly ChartCategoryName[] = [
  "柱状图",
  "条形图",
  "折线图",
  "面积图",
  "双轴图",
  "百分比图",
  "雷达图",
  "饼图",
  "散点图",
  "仪表盘",
  "水球图",
  "漏斗图",
  "热力图",
  "色块图",
  "3D图表",
  "其他",
] as const;

/**
 * In Light mode, ShanhaiBI places `条形图` before `柱状图`.
 */
export const LIGHT_CHART_CATEGORIES: readonly ChartCategoryName[] = [
  "条形图",
  "柱状图",
  "折线图",
  "面积图",
  "双轴图",
  "百分比图",
  "雷达图",
  "饼图",
  "散点图",
  "仪表盘",
  "水球图",
  "漏斗图",
  "热力图",
  "色块图",
  "3D图表",
  "其他",
] as const;

export const CHART_CATALOG_ENTRIES: readonly ChartCatalogEntry[] = [
  // 1. 柱状图 (17 Dark / 10 Light)
  { name: "T型分组柱状图", category: "柱状图", dark: true, light: true },
  { name: "基础分组柱状图2", category: "柱状图", dark: true, light: true, internalLabel: "分组柱状图 | v0.1.1" },
  { name: "基础分组柱状图3", category: "柱状图", dark: true, light: true },
  { name: "基础堆叠柱状图2", category: "柱状图", dark: true, light: true, internalLabel: "堆叠柱状图 | v0.1.0" },
  { name: "基础堆叠柱状图3", category: "柱状图", dark: true, light: true },
  { name: "基础百分比堆叠柱状图", category: "柱状图", dark: true, light: true, internalLabel: "百分比堆叠柱状图 | v0.1.0" },
  { name: "基础区间柱状图", category: "柱状图", dark: true, light: true, internalLabel: "区间柱状图 | v0.1.0" },
  { name: "基础瀑布图", category: "柱状图", dark: true, light: true, internalLabel: "瀑布图 | v0.1.0" },
  { name: "基础渐变直方图", category: "柱状图", dark: true, light: true, internalLabel: "直方图 | v0.1.0" },
  { name: "基础极坐标柱状图", category: "柱状图", dark: true, light: true, internalLabel: "极坐标柱状图 | v0.1.1" },
  { name: "星耀蓝-柱状气泡图1", category: "柱状图", dark: true, light: false, internalLabel: "分组柱状图 | v0.1.1" },
  { name: "星耀蓝-柱状气泡图2", category: "柱状图", dark: true, light: false },
  { name: "琉璃金-柱状气泡图1", category: "柱状图", dark: true, light: false, minPlan: "基" },
  { name: "琉璃金-柱状气泡图2", category: "柱状图", dark: true, light: false, minPlan: "基" },
  { name: "幻紫-柱状气泡图1", category: "柱状图", dark: true, light: false },
  { name: "幻紫-柱状气泡图2", category: "柱状图", dark: true, light: false },
  { name: "春江蓝-柱状气泡图1", category: "柱状图", dark: true, light: false, minPlan: "基" },

  // 2. 条形图 (9 Dark / 5 Light)
  { name: "T型分组条形图", category: "条形图", dark: true, light: true, internalLabel: "分组条形图 | v0.1.0" },
  { name: "渐变分组条形图", category: "条形图", dark: true, light: true },
  { name: "基础堆叠条形图2", category: "条形图", dark: true, light: true },
  { name: "基础堆叠条形图3", category: "条形图", dark: true, light: true },
  { name: "基础区间条形图", category: "条形图", dark: true, light: false },
  { name: "基础百分比堆叠条形图", category: "条形图", dark: true, light: true },
  { name: "动态条形图", category: "条形图", dark: true, light: false, internalLabel: "动态条形图 | v0.1.0" },
  { name: "琉璃金-条形气泡图1", category: "条形图", dark: true, light: false, minPlan: "基" },
  { name: "春江蓝-条形图气泡1", category: "条形图", dark: true, light: false, minPlan: "专" },

  // 3. 折线图 (6 Dark / 6 Light)
  { name: "基础折线图", category: "折线图", dark: true, light: true, internalLabel: "折线图 | v0.0.2" },
  { name: "基础折线图2", category: "折线图", dark: true, light: true },
  { name: "基础折线图3", category: "折线图", dark: true, light: true },
  { name: "基础平滑折线图", category: "折线图", dark: true, light: true, internalLabel: "折线图 | v0.0.2" },
  { name: "基础平滑折线图2", category: "折线图", dark: true, light: true },
  { name: "基础平滑折线图3", category: "折线图", dark: true, light: true },

  // 4. 面积图 (9 Dark / 9 Light)
  { name: "基础折线面积图", category: "面积图", dark: true, light: true, internalLabel: "面积图 | v0.0.2" },
  { name: "基础折线面积图2", category: "面积图", dark: true, light: true },
  { name: "基础折线面积图3", category: "面积图", dark: true, light: true },
  { name: "基础平滑面积图", category: "面积图", dark: true, light: true },
  { name: "基础平滑面积图2", category: "面积图", dark: true, light: true },
  { name: "基础平滑面积图3", category: "面积图", dark: true, light: true },
  { name: "基础区间面积图", category: "面积图", dark: true, light: true, internalLabel: "区间面积图 | v0.1.0" },
  { name: "基础折线堆叠面积图", category: "面积图", dark: true, light: true, internalLabel: "堆叠面积图 | v0.0.2" },
  { name: "基础平滑线堆叠面积图", category: "面积图", dark: true, light: true },

  // 5. 双轴图 (3 Dark / 3 Light)
  { name: "基础堆叠双轴图", category: "双轴图", dark: true, light: true, internalLabel: "堆叠双轴图 | v0.1.0" },
  { name: "基础分组双轴图", category: "双轴图", dark: true, light: true, internalLabel: "分组双轴图 | v0.1.0" },
  { name: "反转分组双轴图", category: "双轴图", dark: true, light: true, internalLabel: "柱形雨量图 | v0.1.0" },

  // 6. 百分比图 (1 Dark / 1 Light)
  { name: "基础百分比图", category: "百分比图", dark: true, light: true, internalLabel: "百分比图 | v0.1.0" },

  // 7. 雷达图 (1 Dark / 1 Light)
  { name: "基础雷达图", category: "雷达图", dark: true, light: true, internalLabel: "雷达图 | v0.1.0" },

  // 8. 饼图 (4 Dark / 4 Light)
  { name: "基础饼状图", category: "饼图", dark: true, light: true, internalLabel: "饼状图 | v0.0.2" },
  { name: "基础环形图", category: "饼图", dark: true, light: true, internalLabel: "环形图 | v0.0.2" },
  { name: "基础玫瑰图", category: "饼图", dark: true, light: true, internalLabel: "玫瑰图 | v0.1.0" },
  { name: "基础玫瑰环图", category: "饼图", dark: true, light: true },

  // 9. 散点图 (4 Dark / 4 Light)
  { name: "基础散点图", category: "散点图", dark: true, light: true, internalLabel: "散点图 | v0.0.2" },
  { name: "基础气泡图", category: "散点图", dark: true, light: true, internalLabel: "气泡图 | v0.0.2" },
  { name: "基础时间序列气泡图", category: "散点图", dark: true, light: true, internalLabel: "时间序列气泡图 | v0.1.0" },
  { name: "带线气泡图", category: "散点图", dark: true, light: true, internalLabel: "气泡图2 | v0.1.0" },

  // 10. 仪表盘 (1 Dark / 1 Light)
  { name: "基础仪表盘", category: "仪表盘", dark: true, light: true, internalLabel: "仪表盘 | v0.1.0" },

  // 11. 水球图 (1 Dark / 1 Light)
  { name: "基础水球图", category: "水球图", dark: true, light: true, internalLabel: "水球图 | v0.1.0" },

  // 12. 漏斗图 (3 Dark / 2 Light)
  { name: "基础漏斗图", category: "漏斗图", dark: true, light: true, internalLabel: "漏斗图 | v0.1.0" },
  { name: "基础对比漏斗图", category: "漏斗图", dark: true, light: true, internalLabel: "对比漏斗图 | v0.1.0" },
  { name: "基础对称漏斗图", category: "漏斗图", dark: true, light: false, internalLabel: "对称漏斗图 | v0.1.0" },

  // 13. 热力图 (2 Dark / 1 Light)
  { name: "基础热力图", category: "热力图", dark: true, light: false, internalLabel: "热力图 | v0.1.0" },
  { name: "基础日历热力图", category: "热力图", dark: true, light: true, internalLabel: "日历热力图 | v0.1.0" },

  // 14. 色块图 (4 Dark / 3 Light)
  { name: "基础华夫图", category: "色块图", dark: true, light: true, internalLabel: "华夫图 | v0.1.0" },
  { name: "基础矩形图", category: "色块图", dark: true, light: false, internalLabel: "矩形图 | v0.1.1" },
  { name: "基础环状色块图", category: "色块图", dark: true, light: true, internalLabel: "色块图2 | v0.1.0" },
  { name: "基础矩形色块图", category: "色块图", dark: true, light: true, internalLabel: "色块图1 | v0.1.0" },

  // 15. 3D图表 (6 Dark / 6 Light; all 6 carry 基 plan badge in reference SaaS)
  { name: "基础3D分组柱状图", category: "3D图表", dark: true, light: true, minPlan: "基" },
  { name: "基础3D堆叠柱状图", category: "3D图表", dark: true, light: true, minPlan: "基" },
  { name: "基础3D饼状图", category: "3D图表", dark: true, light: true, minPlan: "基" },
  { name: "基础3D环形图", category: "3D图表", dark: true, light: true, minPlan: "基" },
  { name: "基础3D玫瑰图", category: "3D图表", dark: true, light: true, minPlan: "基" },
  { name: "基础3D玫瑰环图", category: "3D图表", dark: true, light: true, minPlan: "基" },

  // 16. 其他 (14 Dark / 7 Light)
  { name: "基础河流图", category: "其他", dark: true, light: true, internalLabel: "河流图 | v0.1.0" },
  { name: "基础桑基图", category: "其他", dark: true, light: true, internalLabel: "桑基图 | v0.1.0" },
  { name: "基础玉珏图", category: "其他", dark: true, light: false, internalLabel: "玉珏图 | v0.1.1" },
  { name: "基础甘特图", category: "其他", dark: true, light: true, internalLabel: "甘特图 | v0.1.0" },
  { name: "基础路径图", category: "其他", dark: true, light: true, internalLabel: "路径图 | v0.0.2" },
  { name: "基础披萨图", category: "其他", dark: true, light: false, internalLabel: "披萨图 | v0.1.0" },
  { name: "基础箱型图", category: "其他", dark: true, light: true, internalLabel: "箱型图 | v0.1.0" },
  { name: "基础子弹图", category: "其他", dark: true, light: true, internalLabel: "子弹图 | v0.1.0" },
  { name: "Echarts二开基础示例", category: "其他", dark: true, light: false, internalLabel: "ECharts二开 | v0.0.1" },
  { name: "路径动画", category: "其他", dark: true, light: true, internalLabel: "SVG路径动画 | v0.1.0" },
  { name: "雨量关系图", category: "其他", dark: true, light: false, internalLabel: "雨量关系图 | v0.0.2" },
  { name: "柱形雨量图", category: "其他", dark: true, light: false, internalLabel: "柱形雨量图 | v0.1.0" },
  { name: "图形柱状图", category: "其他", dark: true, light: false, internalLabel: "图形柱状图 | v0.1.1" },
  { name: "旭日图", category: "其他", dark: true, light: false, internalLabel: "旭日图 | v0.1.0" },
] as const;

export const DARK_CHART_NAMES: readonly string[] = CHART_CATALOG_ENTRIES
  .filter((entry) => entry.dark)
  .map((entry) => entry.name);

export const LIGHT_CHART_NAMES: readonly string[] = CHART_CATALOG_ENTRIES
  .filter((entry) => entry.light)
  .map((entry) => entry.name);

export const DARK_ONLY_CHART_NAMES: readonly string[] = CHART_CATALOG_ENTRIES
  .filter((entry) => entry.dark && !entry.light)
  .map((entry) => entry.name);

export const PLAN_GATED_CHART_ITEMS: readonly ChartCatalogEntry[] = CHART_CATALOG_ENTRIES
  .filter((entry) => entry.minPlan !== undefined);

export const DARK_CATEGORY_COUNTS: Readonly<Record<ChartCategoryName, number>> = {
  柱状图: 17,
  条形图: 9,
  折线图: 6,
  面积图: 9,
  双轴图: 3,
  百分比图: 1,
  雷达图: 1,
  饼图: 4,
  散点图: 4,
  仪表盘: 1,
  水球图: 1,
  漏斗图: 3,
  热力图: 2,
  色块图: 4,
  "3D图表": 6,
  其他: 14,
};

export const LIGHT_CATEGORY_COUNTS: Readonly<Record<ChartCategoryName, number>> = {
  条形图: 5,
  柱状图: 10,
  折线图: 6,
  面积图: 9,
  双轴图: 3,
  百分比图: 1,
  雷达图: 1,
  饼图: 4,
  散点图: 4,
  仪表盘: 1,
  水球图: 1,
  漏斗图: 2,
  热力图: 1,
  色块图: 3,
  "3D图表": 6,
  其他: 7,
};

export const DARK_CHARTS_BY_CATEGORY: Readonly<Record<ChartCategoryName, readonly string[]>> =
  DARK_CHART_CATEGORIES.reduce(
    (acc, category) => {
      acc[category] = CHART_CATALOG_ENTRIES
        .filter((entry) => entry.dark && entry.category === category)
        .map((entry) => entry.name);
      return acc;
    },
    {} as Record<ChartCategoryName, readonly string[]>,
  );

export const LIGHT_CHARTS_BY_CATEGORY: Readonly<Record<ChartCategoryName, readonly string[]>> =
  LIGHT_CHART_CATEGORIES.reduce(
    (acc, category) => {
      acc[category] = CHART_CATALOG_ENTRIES
        .filter((entry) => entry.light && entry.category === category)
        .map((entry) => entry.name);
      return acc;
    },
    {} as Record<ChartCategoryName, readonly string[]>,
  );

export const CHART_FIELD_SCHEMAS: Readonly<Record<string, ChartFieldSchema>> = {
  "基础分组柱状图2": {
    slots: ["X轴字段", "Y轴字段", "系列字段"],
    defaultColumns: ["分类", "值1", "值2"],
  },
  "基础区间柱状图": {
    slots: ["X轴字段", "开始字段", "结束字段"],
    defaultColumns: ["名称", "开始", "结束"],
  },
  "基础瀑布图": {
    slots: ["分类字段", "数值字段"],
    defaultColumns: ["分类", "消费"],
  },
  "基础渐变直方图": {
    slots: ["数据字段"],
    defaultColumns: ["title"],
  },
  "基础极坐标柱状图": {
    slots: ["分类字段", "取值字段"],
    defaultColumns: ["key", "value"],
  },
  "T型分组条形图": {
    slots: ["X轴字段", "Y轴字段", "系列字段"],
    defaultColumns: ["分类", "值1"],
  },
  "动态条形图": {
    slots: ["X轴字段", "Y轴字段", "动态值字段"],
    defaultColumns: ["种类", "销量", "月份"],
  },
  "基础折线图": {
    slots: ["X轴字段", "左侧Y轴字段", "右侧Y轴字段", "系列字段"],
    defaultColumns: ["分类", "值1"],
  },
  "基础折线面积图": {
    slots: ["X轴字段", "左侧Y轴字段", "右侧Y轴字段", "系列字段"],
    defaultColumns: ["分类", "值1"],
  },
  "基础区间面积图": {
    slots: ["X轴字段", "Y轴字段", "区间字段"],
    defaultColumns: ["名称", "实际值", "区间值"],
  },
  "基础堆叠双轴图": {
    slots: ["X轴字段", "左侧Y轴字段", "右侧Y轴字段"],
    defaultColumns: ["分类", "值1", "值2", "值3"],
  },
  "反转分组双轴图": {
    slots: ["X轴字段", "左侧Y轴字段", "右侧Y轴字段"],
    defaultColumns: ["分类", "值1", "值2", "值3"],
  },
  "基础百分比图": {
    slots: ["取值字段"],
    defaultColumns: ["数值"],
  },
  "基础雷达图": {
    slots: ["角度轴字段", "径向轴字段"],
    defaultColumns: ["名称", "数值1", "数值2"],
  },
  "基础饼状图": {
    slots: ["分类字段", "取值字段"],
    defaultColumns: ["类型", "数量"],
  },
  "基础散点图": {
    slots: ["X轴字段", "Y轴字段"],
    defaultColumns: ["名称", "数值"],
  },
  "基础气泡图": {
    slots: ["X轴字段", "Y轴字段", "气泡大小字段"],
    defaultColumns: ["大小", "名称", "数值"],
  },
  "基础时间序列气泡图": {
    slots: ["日期字段", "取值字段"],
    defaultColumns: ["日期", "数值"],
  },
  "带线气泡图": {
    slots: ["X轴字段", "Y轴字段", "气泡大小字段", "图片地址字段"],
    defaultColumns: ["size", "imgUrl", "name", "value"],
  },
  "基础仪表盘": {
    slots: ["取值字段"],
    defaultColumns: ["数值"],
  },
  "基础水球图": {
    slots: ["分类字段", "取值字段"],
    defaultColumns: ["水果", "数量"],
  },
  "基础漏斗图": {
    slots: ["分类字段", "取值字段"],
    defaultColumns: ["名称", "数值"],
  },
  "基础对比漏斗图": {
    slots: ["分类字段", "取值字段1", "取值字段2"],
    defaultColumns: ["分类", "预期", "实际"],
  },
  "基础热力图": {
    slots: ["X轴字段", "y轴字段", "取值字段"],
    defaultColumns: ["date", "category", "value"],
  },
  "基础日历热力图": {
    slots: ["取值字段", "日期字段"],
    defaultColumns: ["日期", "数量"],
  },
  "基础华夫图": {
    slots: ["分类字段", "取值字段"],
    defaultColumns: ["值", "分类"],
  },
  "基础矩形色块图": {
    slots: ["X轴字段", "y轴字段", "取值字段"],
    defaultColumns: ["年份", "组件名称", "使用次数"],
  },
  "基础3D分组柱状图": {
    slots: ["X轴字段", "Y轴字段1", "Y轴字段2"],
    defaultColumns: ["分类", "值1", "值2"],
  },
  "基础3D饼状图": {
    slots: ["分类字段", "取值字段"],
    defaultColumns: ["类型", "数量"],
  },
  "基础河流图": {
    slots: ["日期字段", "分类字段", "取值字段"],
    defaultColumns: ["value", "date", "category"],
  },
  "基础桑基图": {
    slots: ["节点字段", "取值字段", "提示信息字段"],
    defaultColumns: ["节点1", "节点2", "数值"],
  },
  "基础玉珏图": {
    slots: ["X轴字段", "Y轴字段"],
    defaultColumns: ["名称", "数值"],
  },
  "基础甘特图": {
    slots: ["任务字段", "开始字段", "结束字段", "进度字段"],
    defaultColumns: ["name", "startTime", "endTime", "value"],
  },
  "基础路径图": {
    slots: ["X轴字段", "Y轴字段", "分类字段"],
    defaultColumns: ["x轴", "y轴", "分类"],
  },
  "基础披萨图": {
    slots: ["数据字段"],
    defaultColumns: ["水果"],
  },
  "基础箱型图": {
    slots: ["取值字段"],
    defaultColumns: ["value1", "value2", "value3", "value4", "value5"],
  },
  "基础子弹图": {
    slots: ["标题字段", "分组范围字段", "实际值字段", "目标值字段"],
    defaultColumns: ["title", "ranges", "actual", "target"],
  },
  "Echarts二开基础示例": {
    slots: [],
    defaultColumns: ["数据"],
  },
  "雨量关系图": {
    slots: ["X轴字段", "左侧Y轴字段", "右侧Y轴字段", "系列字段"],
    defaultColumns: ["时间", "流量", "降水量"],
  },
  "图形柱状图": {
    slots: ["X轴字段", "Y轴字段"],
    defaultColumns: ["值1", "值2", "分类"],
  },
  "旭日图": {
    slots: ["ID 字段", "父级字段", "名称字段", "值字段", "信息字段"],
    defaultColumns: ["name", "id", "parent", "value", "owner", "description"],
  },
};

export const ALL_29_DATA_CONNECTORS = {
  apis: ["API", "WebSocket", "Webhook", "PostMessage"] as const,
  files: ["Excel", "CSV", "JSON"] as const,
  databases: [
    "Mysql数据库",
    "SqlSever数据库",
    "Pgsql数据库",
    "MongoDB数据库",
    "Oracle数据库",
    "DM8数据库",
    "Kingbase数据库",
    "HANA数据库",
    "Hive数据库",
    "MariaDB数据库",
    "OceanBase数据库",
    "InfluxDB数据库",
    "GaussDB数据库",
    "神通数据库",
    "StarRocks数据库",
    "Presto数据库",
    "ClickHouse数据库",
    "TiDB数据库",
    "TDengine数据库",
    "SQLite数据库",
  ] as const,
  platforms: ["山海鲸数据管家", "瓦石物联", "斑斑低代码"] as const,
} as const;
