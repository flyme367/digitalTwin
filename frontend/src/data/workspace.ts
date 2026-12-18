/** 山海鲸工作台导航与内容数据（文案来自原站 zh-CN 语言包） */

export type NavItem = {
  key: string;
  label: string;
  icon: string;
  badge?: string;
};

export const primaryNav: NavItem[] = [
  { key: "home", label: "项目", icon: "LayoutGrid" },
  { key: "market", label: "资源中心", icon: "Store" },
  { key: "data", label: "数据", icon: "Database" },
  { key: "setting", label: "设置中心", icon: "Settings" },
];

export const quickActions = [
  { key: "new-project", label: "新建项目", desc: "创建空白可视化项目", icon: "FilePlus2" },
  { key: "new-folder", label: "新建文件夹", desc: "整理项目文件", icon: "FolderPlus" },
  { key: "import", label: "导入项目", desc: "导入本地项目文件", icon: "Import" },
];

export const widgetCategories = [
  { key: "chart", label: "图表", count: 128 },
  { key: "text", label: "文本", count: 36 },
  { key: "media", label: "媒体", count: 42 },
  { key: "control", label: "控件", count: 54 },
  { key: "map", label: "地图", count: 28 },
  { key: "3D", label: "3D", count: 65 },
  { key: "shape", label: "拓扑", count: 31 },
  { key: "KIT", label: "套件", count: 18 },
  { key: "expanded", label: "本地", count: 12 },
  { key: "form", label: "表单", count: 9 },
  { key: "table", label: "数据管理表", count: 7 },
];

export type Project = {
  id: string;
  name: string;
  folder: string;
  updated: string;
  accent: string;
  preview: string;
  published?: boolean;
};

export const projects: Project[] = [
  {
    id: "p1",
    name: "智慧城市指挥中心",
    folder: "数字孪生",
    updated: "2026-11-24 14:32",
    accent: "#0089ff",
    preview: "city",
    published: true,
  },
  {
    id: "p2",
    name: "工业园区实时监控",
    folder: "数字孪生",
    updated: "2026-11-22 09:18",
    accent: "#00c2a8",
    preview: "factory",
  },
  {
    id: "p3",
    name: "销售数据大屏",
    folder: "数据看板",
    updated: "2026-11-20 16:45",
    accent: "#7c5cff",
    preview: "chart",
    published: true,
  },
  {
    id: "p4",
    name: "智慧楼宇 3D 可视化",
    folder: "数字孪生",
    updated: "2026-11-18 11:07",
    accent: "#ff9f43",
    preview: "building",
  },
  {
    id: "p5",
    name: "运营分析报表",
    folder: "数据看板",
    updated: "2026-11-15 08:52",
    accent: "#ff5c7c",
    preview: "report",
  },
];

export const folders = [
  { name: "数字孪生", count: 3 },
  { name: "数据看板", count: 2 },
  { name: "资源中心", count: 0 },
  { name: "回收站", count: 0 },
];
