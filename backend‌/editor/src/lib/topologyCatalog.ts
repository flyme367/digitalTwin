import type { ReferenceKitWidget } from "@/kits/types"
import type { Vector } from "@/lib/projects"
import type {
  ComponentPreset,
  EditableLayer,
} from "@/lib/editorTypes"

export type TopologyRole = "示例" | "节点图形" | "大标题" | "连接线" | "背景"

export type TopologyFamily =
  | "产品研发"
  | "入职培训"
  | "网络安全"
  | "钢铁制造"
  | "散热器"
  | "生产流程图"

export type TopologyShapeKind =
  | "example"
  | "pill"
  | "rect"
  | "diamond"
  | "circle"
  | "popup"
  | "server"
  | "firewall"
  | "router"
  | "switch"
  | "cloud"
  | "laptop"
  | "host"
  | "device"
  | "bolt"
  | "tag"
  | "furnace"
  | "caster"
  | "roller"
  | "radiator"
  | "title"
  | "line-solid"
  | "line-dashed"
  | "line-arrow"
  | "bg-frame"
  | "bg-zone"
  | "bg-dark"

export type TopologyExampleChildSpec = {
  label: string
  role: Exclude<TopologyRole, "示例">
  shape: TopologyShapeKind
  offsetPx: [number, number]
  sizePx: [number, number]
  fillColor: string
  strokeColor: string
  textColor: string
}

export type TopologyPresetMeta = {
  family: TopologyFamily
  role: TopologyRole
  shape: TopologyShapeKind
  fillColor: string
  strokeColor: string
  textColor: string
  accentColor?: string
  borderRadius?: number
  strokeWidth?: number
  dashed?: boolean
  defaultText?: string
  exampleNodes?: TopologyExampleChildSpec[]
}

export const TOPOLOGY_FAMILIES: readonly TopologyFamily[] = [
  "产品研发",
  "入职培训",
  "网络安全",
  "钢铁制造",
  "散热器",
  "生产流程图",
]

export const TOPOLOGY_ROLE_TAGS: readonly ("全部" | TopologyRole)[] = [
  "全部",
  "示例",
  "节点图形",
  "大标题",
  "连接线",
  "背景",
]

type TopologySeedItem = {
  slug: string
  name: string
  role: TopologyRole
  shape: TopologyShapeKind
  sizePx?: [number, number]
  fillColor?: string
  strokeColor?: string
  textColor?: string
  accentColor?: string
  borderRadius?: number
  strokeWidth?: number
  dashed?: boolean
  defaultText?: string
  exampleNodes?: TopologyExampleChildSpec[]
}

function hexToRgbUnit(hex: string): Vector {
  const clean = hex.replace(/^#/, "").trim()
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16)
    const g = Number.parseInt(clean.slice(2, 4), 16)
    const b = Number.parseInt(clean.slice(4, 6), 16)
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [
        Number((r / 255).toFixed(3)),
        Number((g / 255).toFixed(3)),
        Number((b / 255).toFixed(3)),
      ]
    }
  }
  return [0.09, 0.45, 0.85]
}

function buildPreset(
  family: TopologyFamily,
  familySlug: string,
  item: TopologySeedItem,
  defaults: {
    fillColor: string
    strokeColor: string
    textColor: string
    accentColor: string
  },
): ComponentPreset {
  const fillColor = item.fillColor ?? defaults.fillColor
  const strokeColor = item.strokeColor ?? defaults.strokeColor
  const textColor = item.textColor ?? defaults.textColor
  const accentColor = item.accentColor ?? defaults.accentColor
  const defaultSizePx: [number, number] =
    item.sizePx ??
    (item.role === "示例"
      ? [840, 460]
      : item.role === "大标题"
        ? [520, 64]
        : item.role === "连接线"
          ? [160, 32]
          : item.role === "背景"
            ? [640, 360]
            : item.shape === "diamond"
              ? [150, 96]
              : item.shape === "circle"
                ? [84, 84]
                : item.shape === "popup"
                  ? [260, 140]
                  : [168, 56])

  const meta: TopologyPresetMeta = {
    family,
    role: item.role,
    shape: item.shape,
    fillColor,
    strokeColor,
    textColor,
    accentColor,
    borderRadius:
      item.borderRadius ??
      (item.shape === "pill"
        ? 28
        : item.shape === "circle"
          ? 999
          : item.role === "大标题"
            ? 8
            : item.role === "背景"
              ? 10
              : 6),
    strokeWidth: item.strokeWidth ?? (item.role === "连接线" ? 3 : 2),
    dashed: item.dashed ?? item.shape === "line-dashed",
    defaultText: item.defaultText ?? item.name,
    ...(item.exampleNodes ? { exampleNodes: item.exampleNodes } : {}),
  }

  return {
    id: `topo-${familySlug}-${item.slug}`,
    name: item.name,
    category: "topology",
    subCategory: family,
    themes: ["dark"],
    description: `${family} · ${item.role}：${item.name}`,
    defaultSize2D: [defaultSizePx[0], defaultSizePx[1], 1],
    defaultSize3D: [1.6, 0.8, 0.4],
    defaultColor: hexToRgbUnit(strokeColor),
    topologyEntry: meta,
  }
}

function buildFamilyPresets(
  family: TopologyFamily,
  familySlug: string,
  defaults: {
    fillColor: string
    strokeColor: string
    textColor: string
    accentColor: string
  },
  items: readonly TopologySeedItem[],
): ComponentPreset[] {
  return items.map((item) => buildPreset(family, familySlug, item, defaults))
}

// 1. 产品研发 (30)
const RD_PRESETS = buildFamilyPresets(
  "产品研发",
  "rd",
  {
    fillColor: "#0e2948",
    strokeColor: "#2e8fff",
    textColor: "#e6f4ff",
    accentColor: "#38bdf8",
  },
  [
    {
      slug: "example",
      name: "产品研发流程",
      role: "示例",
      shape: "example",
      fillColor: "#09182c",
      strokeColor: "#1d6fe8",
      exampleNodes: [
        { label: "产品研发流程", role: "大标题", shape: "title", offsetPx: [0, -156], sizePx: [460, 48], fillColor: "#0f2e54", strokeColor: "#38bdf8", textColor: "#f0f9ff" },
        { label: "开始", role: "节点图形", shape: "pill", offsetPx: [-300, -24], sizePx: [132, 54], fillColor: "#0d3d68", strokeColor: "#38bdf8", textColor: "#ffffff" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [-200, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "需求汇总", role: "节点图形", shape: "rect", offsetPx: [-100, -24], sizePx: [132, 54], fillColor: "#0e2948", strokeColor: "#2e8fff", textColor: "#e6f4ff" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [0, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "◇ 是否可以实现", role: "节点图形", shape: "diamond", offsetPx: [100, -24], sizePx: [138, 54], fillColor: "#103252", strokeColor: "#f59e0b", textColor: "#fef3c7" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [202, -24], sizePx: [36, 26], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "技术开发", role: "节点图形", shape: "rect", offsetPx: [300, -24], sizePx: [132, 54], fillColor: "#0e2948", strokeColor: "#2e8fff", textColor: "#e6f4ff" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [100, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#22c55e", textColor: "#4ade80" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [300, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "通过测试", role: "节点图形", shape: "pill", offsetPx: [100, 120], sizePx: [140, 54], fillColor: "#0b3d2e", strokeColor: "#22c55e", textColor: "#ecfdf5" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [202, 120], sizePx: [36, 26], fillColor: "transparent", strokeColor: "#22c55e", textColor: "#4ade80" },
        { label: "结束", role: "节点图形", shape: "pill", offsetPx: [300, 120], sizePx: [132, 54], fillColor: "#113d34", strokeColor: "#10b981", textColor: "#ecfdf5" },
      ],
    },
    { slug: "start", name: "开始", role: "节点图形", shape: "pill", fillColor: "#0d3d68", strokeColor: "#38bdf8" },
    { slug: "market-req", name: "市场部需求", role: "节点图形", shape: "rect" },
    { slug: "biz-feedback", name: "业务部反馈", role: "节点图形", shape: "rect" },
    { slug: "user-feedback", name: "用户反馈", role: "节点图形", shape: "rect" },
    { slug: "company-plan", name: "公司规划", role: "节点图形", shape: "rect" },
    { slug: "rd-dept", name: "研发部", role: "节点图形", shape: "rect", fillColor: "#12345c" },
    { slug: "req-summary", name: "需求汇总", role: "节点图形", shape: "rect" },
    { slug: "feasible-check", name: "是否可以实现", role: "节点图形", shape: "diamond", fillColor: "#113356", strokeColor: "#38bdf8" },
    { slug: "product-dept", name: "产品部", role: "节点图形", shape: "rect", fillColor: "#12345c" },
    { slug: "tri-discuss", name: "技术，产品，业务讨论", role: "节点图形", shape: "rect", sizePx: [204, 58] },
    { slug: "req-approve", name: "需求立项", role: "节点图形", shape: "rect", fillColor: "#0f3a5c", strokeColor: "#22c55e" },
    { slug: "analyze-terms", name: "分析条款", role: "节点图形", shape: "rect" },
    { slug: "tri-review", name: "技术产品业务审核需求", role: "节点图形", shape: "rect", sizePx: [212, 58] },
    { slug: "req-feasible", name: "需求是否可以实现", role: "节点图形", shape: "diamond", strokeColor: "#f59e0b" },
    { slug: "refine-doc", name: "完善需求文档", role: "节点图形", shape: "rect" },
    { slug: "content-eval", name: "内容审核，评测", role: "节点图形", shape: "rect" },
    { slug: "tech-eval", name: "技术部评测", role: "节点图形", shape: "rect" },
    { slug: "prep-coord", name: "协调准备内容", role: "节点图形", shape: "rect" },
    { slug: "tech-dev", name: "技术开发", role: "节点图形", shape: "rect", fillColor: "#0f3b6e", strokeColor: "#3b82f6" },
    { slug: "bug-check", name: "测试是否存在bug", role: "节点图形", shape: "diamond", strokeColor: "#ef4444" },
    { slug: "data-test", name: "接入数据测试", role: "节点图形", shape: "rect" },
    { slug: "end", name: "结束", role: "节点图形", shape: "pill", fillColor: "#113d34", strokeColor: "#10b981" },
    { slug: "title", name: "大标题", role: "大标题", shape: "title", fillColor: "#0d2a4d", strokeColor: "#38bdf8", textColor: "#f8fafc" },
    { slug: "line-blue", name: "蓝色连接线", role: "连接线", shape: "line-arrow", fillColor: "#3b82f6", strokeColor: "#3b82f6", textColor: "#93c5fd" },
    { slug: "line-green", name: "绿色连接线", role: "连接线", shape: "line-arrow", fillColor: "#22c55e", strokeColor: "#22c55e", textColor: "#86efac" },
    { slug: "line-red", name: "红色连接线", role: "连接线", shape: "line-arrow", fillColor: "#ef4444", strokeColor: "#ef4444", textColor: "#fca5a5" },
    { slug: "branch-yes", name: "是", role: "连接线", shape: "pill", sizePx: [68, 32], fillColor: "#0c3b2e", strokeColor: "#22c55e", textColor: "#86efac" },
    { slug: "branch-no", name: "否", role: "连接线", shape: "pill", sizePx: [68, 32], fillColor: "#451218", strokeColor: "#ef4444", textColor: "#fca5a5" },
    { slug: "bg", name: "背景", role: "背景", shape: "bg-frame", fillColor: "#071526", strokeColor: "#1d4ed8" },
  ],
)

// 2. 入职培训 (31)
const ONBOARDING_PRESETS = buildFamilyPresets(
  "入职培训",
  "onboarding",
  {
    fillColor: "#122a44",
    strokeColor: "#38bdf8",
    textColor: "#f0f9ff",
    accentColor: "#22d3ee",
  },
  [
    {
      slug: "example",
      name: "入职培训流程",
      role: "示例",
      shape: "example",
      fillColor: "#0b192b",
      strokeColor: "#0ea5e9",
      exampleNodes: [
        { label: "入职培训流程", role: "大标题", shape: "title", offsetPx: [0, -156], sizePx: [460, 48], fillColor: "#103156", strokeColor: "#22d3ee", textColor: "#f0f9ff" },
        { label: "入职邀请函发出", role: "节点图形", shape: "rect", offsetPx: [-300, -24], sizePx: [136, 54], fillColor: "#123456", strokeColor: "#38bdf8", textColor: "#f0f9ff" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [-200, -24], sizePx: [36, 26], fillColor: "transparent", strokeColor: "#22d3ee", textColor: "#22d3ee" },
        { label: "入职报道", role: "节点图形", shape: "rect", offsetPx: [-100, -24], sizePx: [132, 54], fillColor: "#123456", strokeColor: "#38bdf8", textColor: "#f0f9ff" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [0, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#22d3ee", textColor: "#22d3ee" },
        { label: "◇ 培训考核", role: "节点图形", shape: "diamond", offsetPx: [100, -24], sizePx: [132, 54], fillColor: "#163554", strokeColor: "#f59e0b", textColor: "#fef3c7" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [200, -24], sizePx: [36, 26], fillColor: "transparent", strokeColor: "#10b981", textColor: "#34d399" },
        { label: "成为正式员工", role: "节点图形", shape: "pill", offsetPx: [300, -24], sizePx: [136, 54], fillColor: "#0d3e34", strokeColor: "#10b981", textColor: "#ecfdf5" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [-100, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#22d3ee", textColor: "#22d3ee" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [100, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#f59e0b", textColor: "#fbbf24" },
        { label: "入职引导弹窗", role: "节点图形", shape: "popup", offsetPx: [-100, 120], sizePx: [164, 58], fillColor: "#0e2239", strokeColor: "#22d3ee", textColor: "#e0f2fe" },
        { label: "部门岗前培训", role: "节点图形", shape: "rect", offsetPx: [100, 120], sizePx: [152, 54], fillColor: "#123456", strokeColor: "#38bdf8", textColor: "#f0f9ff" },
      ],
    },
    { slug: "offer-sent", name: "入职邀请函发出", role: "节点图形", shape: "rect" },
    { slug: "offer-confirm", name: "入职邀请函确认", role: "节点图形", shape: "rect" },
    { slug: "decline", name: "放弃", role: "节点图形", shape: "pill", fillColor: "#42161c", strokeColor: "#f87171", textColor: "#fee2e2" },
    { slug: "accept", name: "接受", role: "节点图形", shape: "pill", fillColor: "#0d3e34", strokeColor: "#34d399", textColor: "#d1fae5" },
    { slug: "guide-sent", name: "入职攻略发出", role: "节点图形", shape: "rect" },
    { slug: "trainer-prep", name: "培训组准备", role: "节点图形", shape: "rect" },
    { slug: "dept-prep", name: "部门准备", role: "节点图形", shape: "rect" },
    { slug: "checkin", name: "入职报道", role: "节点图形", shape: "rect", fillColor: "#133b60", strokeColor: "#22d3ee" },
    { slug: "onboard-proc", name: "入职办理", role: "节点图形", shape: "rect" },
    { slug: "general-train", name: "通用版岗能培训", role: "节点图形", shape: "rect" },
    { slug: "failed", name: "未通过", role: "节点图形", shape: "pill", fillColor: "#451a1d", strokeColor: "#ef4444", textColor: "#fecaca" },
    { slug: "exam-pass", name: "考试通过", role: "节点图形", shape: "pill", fillColor: "#0e3c2f", strokeColor: "#22c55e", textColor: "#bbf7d0" },
    { slug: "policy-review", name: "制度复习", role: "节点图形", shape: "rect" },
    { slug: "mentor-guide", name: "入职引导", role: "节点图形", shape: "rect" },
    { slug: "dept-intro", name: "部门介绍", role: "节点图形", shape: "rect" },
    { slug: "dept-pre-train", name: "部门岗前培训", role: "节点图形", shape: "rect" },
    { slug: "probation-start", name: "进入试用期", role: "节点图形", shape: "rect", strokeColor: "#a78bfa" },
    { slug: "group-train", name: "集中入职培训", role: "节点图形", shape: "rect" },
    { slug: "train-exam", name: "培训考核", role: "节点图形", shape: "diamond", strokeColor: "#f59e0b" },
    { slug: "probation-kpi", name: "试用期kpi评估", role: "节点图形", shape: "diamond", strokeColor: "#a855f7" },
    { slug: "pass", name: "通过", role: "节点图形", shape: "pill", fillColor: "#0e3c2f", strokeColor: "#22c55e" },
    { slug: "dismiss", name: "辞退", role: "节点图形", shape: "pill", fillColor: "#451a1d", strokeColor: "#ef4444" },
    { slug: "regularize", name: "转正手续办理", role: "节点图形", shape: "rect" },
    { slug: "formal-emp", name: "成为正式员工", role: "节点图形", shape: "pill", fillColor: "#0d4436", strokeColor: "#10b981" },
    { slug: "trainer-popup", name: "培训组准备弹窗", role: "节点图形", shape: "popup", fillColor: "#0f243d", strokeColor: "#22d3ee" },
    { slug: "title", name: "大标题", role: "大标题", shape: "title", fillColor: "#102f52", strokeColor: "#38bdf8" },
    { slug: "connector", name: "连接线", role: "连接线", shape: "line-arrow", fillColor: "#38bdf8", strokeColor: "#38bdf8" },
    { slug: "bg-pre", name: "入职前背景", role: "背景", shape: "bg-zone", fillColor: "#0a1c30", strokeColor: "#1d4ed8" },
    { slug: "bg-day", name: "入职当日背景", role: "背景", shape: "bg-zone", fillColor: "#0b2234", strokeColor: "#0284c7" },
    { slug: "bg-probation", name: "试用期背景", role: "背景", shape: "bg-zone", fillColor: "#131c36", strokeColor: "#6366f1" },
  ],
)

// 3. 网络安全 (20)
const CYBER_PRESETS = buildFamilyPresets(
  "网络安全",
  "cyber",
  {
    fillColor: "#0b1f33",
    strokeColor: "#00d4ff",
    textColor: "#e0f7ff",
    accentColor: "#22d3ee",
  },
  [
    {
      slug: "example",
      name: "网络安全拓扑展示",
      role: "示例",
      shape: "example",
      fillColor: "#071320",
      strokeColor: "#06b6d4",
      exampleNodes: [
        { label: "网络安全拓扑展示", role: "大标题", shape: "title", offsetPx: [0, -156], sizePx: [460, 48], fillColor: "#0b243d", strokeColor: "#00d4ff", textColor: "#ecfeff" },
        { label: "云端", role: "节点图形", shape: "cloud", offsetPx: [-300, -24], sizePx: [132, 56], fillColor: "#0c2b45", strokeColor: "#38bdf8", textColor: "#e0f7ff" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [-200, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#00d4ff", textColor: "#00d4ff" },
        { label: "防火墙", role: "节点图形", shape: "firewall", offsetPx: [-100, -24], sizePx: [132, 56], fillColor: "#2a121b", strokeColor: "#f43f5e", textColor: "#ffe4e6" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [0, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#00d4ff", textColor: "#00d4ff" },
        { label: "路由器", role: "节点图形", shape: "router", offsetPx: [100, -24], sizePx: [132, 56], fillColor: "#0b2a3e", strokeColor: "#22d3ee", textColor: "#ecfeff" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [200, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#10b981", textColor: "#34d399" },
        { label: "服务器一", role: "节点图形", shape: "server", offsetPx: [300, -24], sizePx: [132, 56], fillColor: "#0d2942", strokeColor: "#10b981", textColor: "#ecfdf5" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [100, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#22d3ee", textColor: "#22d3ee" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [300, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#10b981", textColor: "#34d399" },
        { label: "切换开关", role: "节点图形", shape: "switch", offsetPx: [100, 120], sizePx: [136, 54], fillColor: "#0d2b3b", strokeColor: "#14b8a6", textColor: "#ccfbf1" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [200, 120], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "主机", role: "节点图形", shape: "host", offsetPx: [300, 120], sizePx: [132, 54], fillColor: "#0d2942", strokeColor: "#38bdf8", textColor: "#e0f7ff" },
      ],
    },
    { slug: "server-1", name: "服务器一", role: "节点图形", shape: "server", sizePx: [140, 82] },
    { slug: "server-2", name: "服务器二", role: "节点图形", shape: "server", sizePx: [140, 82], strokeColor: "#10b981" },
    { slug: "server-3", name: "服务器三", role: "节点图形", shape: "server", sizePx: [140, 82], strokeColor: "#6366f1" },
    { slug: "laptop", name: "笔记本电脑", role: "节点图形", shape: "laptop", sizePx: [140, 82] },
    { slug: "pedestal", name: "底座", role: "节点图形", shape: "circle", sizePx: [120, 64], fillColor: "#0d263d", strokeColor: "#0891b2" },
    { slug: "firewall", name: "防火墙", role: "节点图形", shape: "firewall", sizePx: [136, 82], fillColor: "#2a121b", strokeColor: "#f43f5e", textColor: "#ffe4e6" },
    { slug: "public-device", name: "公共设备", role: "节点图形", shape: "device", sizePx: [136, 82] },
    { slug: "internet-router", name: "互联网路由器", role: "节点图形", shape: "router", sizePx: [148, 82], strokeColor: "#38bdf8" },
    { slug: "router", name: "路由器", role: "节点图形", shape: "router", sizePx: [136, 82] },
    { slug: "switch", name: "切换开关", role: "节点图形", shape: "switch", sizePx: [136, 82], strokeColor: "#14b8a6" },
    { slug: "host", name: "主机", role: "节点图形", shape: "host", sizePx: [136, 82] },
    { slug: "cloud", name: "云端", role: "节点图形", shape: "cloud", sizePx: [152, 86] },
    { slug: "current", name: "电流", role: "节点图形", shape: "bolt", sizePx: [110, 64], fillColor: "#1c2411", strokeColor: "#facc15", textColor: "#fef9c3" },
    { slug: "tag-1", name: "标签一", role: "节点图形", shape: "tag", sizePx: [144, 44], fillColor: "#0d2d44", strokeColor: "#00d4ff" },
    { slug: "tag-2", name: "标签二", role: "节点图形", shape: "tag", sizePx: [144, 44], fillColor: "#0c3532", strokeColor: "#10b981" },
    { slug: "line-thick", name: "连接线粗", role: "连接线", shape: "line-solid", strokeWidth: 5, fillColor: "#00d4ff", strokeColor: "#00d4ff" },
    { slug: "line-thin", name: "连接线细", role: "连接线", shape: "line-dashed", strokeWidth: 2, dashed: true, fillColor: "#38bdf8", strokeColor: "#38bdf8" },
    { slug: "title", name: "大标题", role: "大标题", shape: "title", fillColor: "#092136", strokeColor: "#00d4ff" },
    { slug: "bg", name: "背景", role: "背景", shape: "bg-dark", fillColor: "#06101b", strokeColor: "#0e7490" },
  ],
)

// 4. 钢铁制造 (18)
const STEEL_PRESETS = buildFamilyPresets(
  "钢铁制造",
  "steel",
  {
    fillColor: "#1d2432",
    strokeColor: "#f97316",
    textColor: "#fff7ed",
    accentColor: "#fb923c",
  },
  [
    {
      slug: "example",
      name: "钢铁制造流程",
      role: "示例",
      shape: "example",
      fillColor: "#141820",
      strokeColor: "#ea580c",
      exampleNodes: [
        { label: "钢铁制造流程", role: "大标题", shape: "title", offsetPx: [0, -156], sizePx: [460, 48], fillColor: "#241b16", strokeColor: "#f97316", textColor: "#fff7ed" },
        { label: "高炉", role: "节点图形", shape: "furnace", offsetPx: [-300, -24], sizePx: [132, 56], fillColor: "#2a1b14", strokeColor: "#ef4444", textColor: "#ffedd5" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [-200, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#f97316", textColor: "#fb923c" },
        { label: "炼铁", role: "节点图形", shape: "rect", offsetPx: [-100, -24], sizePx: [132, 56], fillColor: "#242228", strokeColor: "#f97316", textColor: "#fff7ed" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [0, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#f59e0b", textColor: "#fbbf24" },
        { label: "炼钢", role: "节点图形", shape: "furnace", offsetPx: [100, -24], sizePx: [132, 56], fillColor: "#2a1b14", strokeColor: "#f59e0b", textColor: "#fef3c7" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [200, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "铸型", role: "节点图形", shape: "caster", offsetPx: [300, -24], sizePx: [132, 56], fillColor: "#1e2736", strokeColor: "#38bdf8", textColor: "#e0f2fe" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [100, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [300, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#fb923c", textColor: "#fb923c" },
        { label: "精炼", role: "节点图形", shape: "furnace", offsetPx: [100, 120], sizePx: [132, 54], fillColor: "#1c2432", strokeColor: "#38bdf8", textColor: "#e0f2fe" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [200, 120], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#fb923c", textColor: "#fb923c" },
        { label: "轧钢", role: "节点图形", shape: "roller", offsetPx: [300, 120], sizePx: [136, 54], fillColor: "#1e293b", strokeColor: "#fb923c", textColor: "#fff7ed" },
      ],
    },
    { slug: "reheat", name: "再加热", role: "节点图形", shape: "furnace", strokeColor: "#ef4444" },
    { slug: "casting", name: "铸型", role: "节点图形", shape: "caster", strokeColor: "#f59e0b" },
    { slug: "cool-right", name: "冷却-右", role: "节点图形", shape: "rect", fillColor: "#12293d", strokeColor: "#38bdf8", textColor: "#e0f2fe" },
    { slug: "steelmaking", name: "炼钢", role: "节点图形", shape: "furnace", strokeColor: "#f97316" },
    { slug: "heating", name: "加热", role: "节点图形", shape: "furnace", strokeColor: "#ef4444" },
    { slug: "grinding", name: "研磨", role: "节点图形", shape: "roller", strokeColor: "#94a3b8" },
    { slug: "rolling", name: "轧钢", role: "节点图形", shape: "roller", strokeColor: "#fb923c" },
    { slug: "cool-left", name: "冷却-左", role: "节点图形", shape: "rect", fillColor: "#12293d", strokeColor: "#38bdf8", textColor: "#e0f2fe" },
    { slug: "vd", name: "VD", role: "节点图形", shape: "circle", sizePx: [96, 96], fillColor: "#241f29", strokeColor: "#a855f7" },
    { slug: "forming", name: "成型", role: "节点图形", shape: "caster", strokeColor: "#eab308" },
    { slug: "eaf", name: "电弧炉", role: "节点图形", shape: "furnace", strokeColor: "#facc15" },
    { slug: "bf", name: "高炉", role: "节点图形", shape: "furnace", strokeColor: "#ef4444" },
    { slug: "refining", name: "精炼", role: "节点图形", shape: "furnace", strokeColor: "#38bdf8" },
    { slug: "ironmaking", name: "炼铁", role: "节点图形", shape: "rect", strokeColor: "#fb923c" },
    { slug: "title", name: "大标题", role: "大标题", shape: "title", fillColor: "#231a16", strokeColor: "#f97316" },
    { slug: "connector", name: "连接线", role: "连接线", shape: "line-arrow", fillColor: "#f97316", strokeColor: "#f97316" },
    { slug: "bg", name: "背景", role: "背景", shape: "bg-dark", fillColor: "#11151d", strokeColor: "#9a3412" },
  ],
)

// 5. 散热器 (17)
const RADIATOR_PRESETS = buildFamilyPresets(
  "散热器",
  "radiator",
  {
    fillColor: "#14273a",
    strokeColor: "#14b8a6",
    textColor: "#f0fdfa",
    accentColor: "#2dd4bf",
  },
  [
    {
      slug: "example",
      name: "散热器制造流程",
      role: "示例",
      shape: "example",
      fillColor: "#0c1926",
      strokeColor: "#14b8a6",
      exampleNodes: [
        { label: "散热器制造流程", role: "大标题", shape: "title", offsetPx: [0, -156], sizePx: [460, 48], fillColor: "#102e3a", strokeColor: "#2dd4bf", textColor: "#f0fdfa" },
        { label: "下料", role: "节点图形", shape: "rect", offsetPx: [-300, -24], sizePx: [132, 54], fillColor: "#142e40", strokeColor: "#14b8a6", textColor: "#f0fdfa" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [-200, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#2dd4bf", textColor: "#2dd4bf" },
        { label: "散热片冲孔", role: "节点图形", shape: "radiator", offsetPx: [-100, -24], sizePx: [136, 54], fillColor: "#142e40", strokeColor: "#2dd4bf", textColor: "#f0fdfa" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [0, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#2dd4bf", textColor: "#2dd4bf" },
        { label: "焊接", role: "节点图形", shape: "bolt", offsetPx: [100, -24], sizePx: [132, 54], fillColor: "#232518", strokeColor: "#f59e0b", textColor: "#fef3c7" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [200, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "试压", role: "节点图形", shape: "circle", offsetPx: [300, -24], sizePx: [132, 54], fillColor: "#113545", strokeColor: "#38bdf8", textColor: "#e0f2fe" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [100, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [300, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#10b981", textColor: "#34d399" },
        { label: "组装", role: "节点图形", shape: "radiator", offsetPx: [100, 120], sizePx: [132, 54], fillColor: "#142e40", strokeColor: "#38bdf8", textColor: "#e0f2fe" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [200, 120], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#10b981", textColor: "#34d399" },
        { label: "入库", role: "节点图形", shape: "pill", offsetPx: [300, 120], sizePx: [132, 54], fillColor: "#0d3d34", strokeColor: "#10b981", textColor: "#d1fae5" },
      ],
    },
    { slug: "blanking", name: "下料", role: "节点图形", shape: "rect" },
    { slug: "painting", name: "喷漆", role: "节点图形", shape: "rect", strokeColor: "#38bdf8" },
    { slug: "anticorrosion", name: "防腐", role: "节点图形", shape: "rect", strokeColor: "#10b981" },
    { slug: "pressure-test", name: "试压", role: "节点图形", shape: "circle", sizePx: [92, 92], strokeColor: "#f59e0b" },
    { slug: "warehousing", name: "入库", role: "节点图形", shape: "pill", fillColor: "#0d3d34", strokeColor: "#22c55e" },
    { slug: "threading", name: "车丝", role: "节点图形", shape: "roller" },
    { slug: "fin-punching", name: "散热片冲孔", role: "节点图形", shape: "radiator", sizePx: [168, 68] },
    { slug: "cap-forming", name: "封盖成型", role: "节点图形", shape: "caster" },
    { slug: "welding", name: "焊接", role: "节点图形", shape: "bolt", strokeColor: "#f59e0b" },
    { slug: "bending", name: "折边成型", role: "节点图形", shape: "caster" },
    { slug: "grouping", name: "组片", role: "节点图形", shape: "radiator", sizePx: [160, 66] },
    { slug: "assembly", name: "组装", role: "节点图形", shape: "radiator", sizePx: [160, 66], strokeColor: "#38bdf8" },
    { slug: "title", name: "大标题", role: "大标题", shape: "title", fillColor: "#102e3a", strokeColor: "#2dd4bf" },
    { slug: "connector", name: "连接线", role: "连接线", shape: "line-arrow", fillColor: "#2dd4bf", strokeColor: "#2dd4bf" },
    { slug: "bg", name: "背景", role: "背景", shape: "bg-dark", fillColor: "#091822", strokeColor: "#0f766e" },
    { slug: "base-frame", name: "底框", role: "背景", shape: "bg-frame", fillColor: "#0e2230", strokeColor: "#14b8a6" },
  ],
)

// 6. 生产流程图 (14)
const PRODUCTION_PRESETS = buildFamilyPresets(
  "生产流程图",
  "production",
  {
    fillColor: "#132942",
    strokeColor: "#60a5fa",
    textColor: "#eff6ff",
    accentColor: "#38bdf8",
  },
  [
    {
      slug: "example",
      name: "生产检验流程图",
      role: "示例",
      shape: "example",
      fillColor: "#0a1728",
      strokeColor: "#3b82f6",
      exampleNodes: [
        { label: "生产检验流程图", role: "大标题", shape: "title", offsetPx: [0, -156], sizePx: [460, 48], fillColor: "#112b4f", strokeColor: "#60a5fa", textColor: "#eff6ff" },
        { label: "材料运输", role: "节点图形", shape: "rect", offsetPx: [-300, -24], sizePx: [132, 54], fillColor: "#132942", strokeColor: "#60a5fa", textColor: "#eff6ff" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [-200, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#60a5fa", textColor: "#60a5fa" },
        { label: "◇ IQC检验", role: "节点图形", shape: "diamond", offsetPx: [-100, -24], sizePx: [132, 54], fillColor: "#163150", strokeColor: "#f59e0b", textColor: "#fef3c7" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [0, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "功能测试", role: "节点图形", shape: "rect", offsetPx: [100, -24], sizePx: [132, 54], fillColor: "#132942", strokeColor: "#38bdf8", textColor: "#e0f2fe" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [200, -24], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#10b981", textColor: "#34d399" },
        { label: "成品入库", role: "节点图形", shape: "rect", offsetPx: [300, -24], sizePx: [132, 54], fillColor: "#0e3830", strokeColor: "#10b981", textColor: "#d1fae5" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [100, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#38bdf8", textColor: "#38bdf8" },
        { label: "↓", role: "连接线", shape: "line-arrow", offsetPx: [300, 48], sizePx: [28, 36], fillColor: "transparent", strokeColor: "#22c55e", textColor: "#4ade80" },
        { label: "◇ 制程检验", role: "节点图形", shape: "diamond", offsetPx: [100, 120], sizePx: [136, 54], fillColor: "#163150", strokeColor: "#38bdf8", textColor: "#e0f2fe" },
        { label: "→", role: "连接线", shape: "line-arrow", offsetPx: [200, 120], sizePx: [40, 26], fillColor: "transparent", strokeColor: "#22c55e", textColor: "#4ade80" },
        { label: "出货", role: "节点图形", shape: "pill", offsetPx: [300, 120], sizePx: [132, 54], fillColor: "#0f3f36", strokeColor: "#22c55e", textColor: "#ecfdf5" },
      ],
    },
    { slug: "transport", name: "材料运输", role: "节点图形", shape: "rect" },
    { slug: "iqc", name: "IQC检验", role: "节点图形", shape: "diamond", strokeColor: "#f59e0b" },
    { slug: "insert", name: "插件", role: "节点图形", shape: "rect" },
    { slug: "touchup", name: "补焊", role: "节点图形", shape: "bolt", strokeColor: "#f97316" },
    { slug: "func-test", name: "功能测试", role: "节点图形", shape: "rect", strokeColor: "#22d3ee" },
    { slug: "ipqc", name: "制程检验", role: "节点图形", shape: "diamond", strokeColor: "#38bdf8" },
    { slug: "fqc", name: "外观全检", role: "节点图形", shape: "rect" },
    { slug: "warehouse", name: "成品入库", role: "节点图形", shape: "rect", fillColor: "#0d3930", strokeColor: "#10b981" },
    { slug: "oqc", name: "成品检验", role: "节点图形", shape: "diamond", strokeColor: "#22c55e" },
    { slug: "shipment", name: "出货", role: "节点图形", shape: "pill", fillColor: "#0e3f35", strokeColor: "#34d399" },
    { slug: "connector", name: "连接线", role: "连接线", shape: "line-arrow", fillColor: "#60a5fa", strokeColor: "#60a5fa" },
    { slug: "bg-box", name: "背景框", role: "背景", shape: "bg-frame", fillColor: "#0c1d33", strokeColor: "#3b82f6" },
    { slug: "bg", name: "背景", role: "背景", shape: "bg-dark", fillColor: "#071220", strokeColor: "#1e40af" },
  ],
)

export const TOPOLOGY_PRESETS: ComponentPreset[] = [
  ...RD_PRESETS,
  ...ONBOARDING_PRESETS,
  ...CYBER_PRESETS,
  ...STEEL_PRESETS,
  ...RADIATOR_PRESETS,
  ...PRODUCTION_PRESETS,
]

function buildSingleTopologyKitLayer(params: {
  id: string
  name: string
  presetId: string
  center: Vector
  size: Vector
  role: TopologyRole
  shape: TopologyShapeKind
  fillColor: string
  strokeColor: string
  textColor: string
  borderRadius: number
  strokeWidth: number
  defaultText: string
  parentId?: string
  groupId?: string
  groupName?: string
  parentUid?: string
  deriveLayer: (layer: EditableLayer, source: ReferenceKitWidget) => EditableLayer
}): EditableLayer {
  const {
    id,
    name,
    presetId,
    center,
    size,
    role,
    shape,
    fillColor,
    strokeColor,
    textColor,
    borderRadius,
    strokeWidth,
    defaultText,
    parentId,
    groupId,
    groupName,
    parentUid,
    deriveLayer,
  } = params

  const TOPOLOGY_SVG_PATHS: Partial<Record<TopologyShapeKind, string>> = {
    server: "M12 10 H88 V34 H12 Z M12 38 H88 V62 H12 Z M12 66 H88 V90 H12 Z M22 22 H26 M22 50 H26 M22 78 H26",
    firewall: "M10 14 H90 V86 H10 Z M10 38 H90 M10 62 H90 M36 14 V38 M64 14 V38 M24 38 V62 M50 38 V62 M76 38 V62 M36 62 V86 M64 62 V86",
    router: "M16 42 H84 V74 H16 Z M30 42 L24 22 M70 42 L76 22 M28 58 H40 M50 58 H56 M66 58 H72",
    switch: "M10 30 H90 V70 H10 Z M20 46 H30 V58 H20 Z M36 46 H46 V58 H36 Z M52 46 H62 V58 H52 Z M68 46 H78 V58 H68 Z",
    cloud: "M24 72 H76 C88 72 92 54 78 48 C78 28 54 20 40 34 C24 30 10 44 16 60 C12 66 16 72 24 72 Z",
    laptop: "M18 20 H82 V68 H18 Z M8 68 H92 L86 82 H14 Z",
    host: "M26 10 H74 V90 H26 Z M36 22 H64 V34 H36 Z M36 44 H64 V56 H36 Z M50 74 H52",
    device: "M20 18 H80 V82 H20 Z M32 32 H68 V58 H32 Z M44 70 H56",
    bolt: "M58 8 L22 54 H48 L42 92 L78 46 H52 Z",
    tag: "M14 26 H64 L88 50 L64 74 H14 Z M30 46 H36 V54 H30 Z",
    furnace: "M20 14 H80 V78 L66 90 H34 L20 78 Z M34 52 C34 36 50 30 50 20 C58 34 66 42 66 56 C66 68 58 76 50 76 C40 76 34 64 34 52 Z",
    caster: "M14 24 H54 V56 H72 L86 78 H14 Z M26 36 H42 V46 H26 Z",
    roller: "M14 34 H86 V66 H14 Z M26 34 V66 M50 34 V66 M74 34 V66",
    radiator: "M18 22 H82 V78 H18 Z M30 22 V78 M42 22 V78 M54 22 V78 M66 22 V78",
    popup: "M12 14 H88 V70 H46 L30 86 V70 H12 Z",
    pill: "M28 16 H72 C88 16 96 32 96 50 C96 68 88 84 72 84 H28 C12 84 4 68 4 50 C4 32 12 16 28 16 Z",
  }

  const isGroupedArrow = Boolean(parentId) && role === "连接线"
  const isIndustrySvg = Boolean(TOPOLOGY_SVG_PATHS[shape]) && role === "节点图形"
  const isGroupedDiamond = Boolean(parentId) && shape === "diamond"

  const isGraphicalOnly =
    !isGroupedArrow &&
    (role === "连接线" ||
      role === "背景" ||
      shape === "diamond" ||
      isGroupedDiamond ||
      isIndustrySvg ||
      shape === "line-arrow" ||
      shape === "line-solid" ||
      shape === "line-dashed")

  const graphicalType =
    shape === "diamond"
      ? "lozenge"
      : shape === "circle"
        ? "circle"
        : isIndustrySvg
          ? "svg"
          : shape === "line-arrow" || shape === "line-solid" || shape === "line-dashed"
            ? "line"
            : "rectangle"

  const widgetType =
    role === "示例"
      ? "widget.group.panel"
      : isGraphicalOnly
        ? "widget.basic.graphical"
        : "widget.basic.text"

  const fontSize =
    role === "大标题" ? 22 : isGroupedArrow ? 20 : role === "节点图形" ? 14 : 13

  const effectiveBorderWidth = isGroupedArrow ? 0 : strokeWidth
  const useFillBg = !isGroupedArrow && fillColor !== "transparent"

  const options: Record<string, unknown> =
    widgetType === "widget.basic.text"
      ? {
          text: defaultText,
          "text-font2": {
            fontFamily: "Microsoft YaHei",
            fontSize,
            color: textColor,
            fontWeight: role === "大标题" || isGroupedArrow ? "bold" : "normal",
            fontStyle: "normal",
          },
          "text-position": "center",
          "text-vertical": "middle",
          background: useFillBg,
          ...(useFillBg ? { "background-color": fillColor } : {}),
          ...(effectiveBorderWidth > 0
            ? {
                "border-style": "solid",
                "border-color": strokeColor,
                "border-width": effectiveBorderWidth,
                "border-radius": borderRadius,
              }
            : { border: false, "border-style": "none", "border-width": 0 }),
        }
      : widgetType === "widget.basic.graphical"
        ? {
            graphicalType,
            ...(isIndustrySvg ? { svgPath: TOPOLOGY_SVG_PATHS[shape] } : {}),
            ...(shape === "line-arrow" ? { arrowEnd: true } : {}),
            ...(shape === "line-dashed" ? { "border-style": "dashed", dashed: true } : {}),
            graphicalColor: fillColor,
            strokeColor,
            strokeWidth: role === "连接线" ? Math.max(3, strokeWidth) : strokeWidth,
            showBackground: role === "背景",
            graphicalBackground: fillColor,
            "border-radius": borderRadius,
          }
        : {
            background: true,
            "background-color": fillColor,
            "border-style": "solid",
            "border-color": strokeColor,
            "border-width": strokeWidth,
            "border-radius": borderRadius,
          }

  const sourceUid = `topo-uid-${id}`
  const source: ReferenceKitWidget = {
    uid: sourceUid,
    ...(parentUid ? { parentUid } : {}),
    name,
    type: widgetType,
    size: [Math.round(size[0] * 120), Math.round(size[2] * 120)],
    options,
  }

  const baseLayer: EditableLayer = {
    id,
    name,
    category: "topology",
    presetId,
    ...(parentId ? { parentId } : {}),
    ...(groupId ? { groupId } : {}),
    ...(groupName ? { groupName } : {}),
    center,
    size,
    color: hexToRgbUnit(useFillBg ? fillColor : strokeColor),
    ...(useFillBg ? { panelBackground: fillColor } : {}),
    ...(effectiveBorderWidth > 0 ? { borderColor: strokeColor } : {}),
    borderWidth: effectiveBorderWidth,
    borderRadius,
    fontSize,
    widgetConfig: {
      content: defaultText,
      title: defaultText,
      fontSize,
      textAlign: "center",
      vAlign: "middle",
      topologyRole: role,
      topologyShape: shape,
    },
    kit: {
      templateId: presetId,
      familyId: "topology",
      familyLabel: "拓扑",
      label: name,
      widgetType,
      sourceUid,
      ...(parentUid ? { parentUid } : {}),
      borderStyle: effectiveBorderWidth > 0 ? "solid" : "none",
      transparentBg: !useFillBg,
      source,
    },
  }

  const derived = deriveLayer(baseLayer, source)
  return {
    ...derived,
    category: "topology",
    presetId,
    widgetConfig: {
      ...derived.widgetConfig,
      content: defaultText,
      title: defaultText,
      topologyRole: role,
      topologyShape: shape,
    },
  }
}

/**
 * Build one (or grouped multi-node for `示例`) `EditableLayer[]` for a `TOPOLOGY_PRESETS` drop or double-click.
 */
export function buildTopologyLayersForPreset(params: {
  preset: ComponentPreset
  center: Vector
  size: Vector
  generateId: () => string
  uniqueName: (candidate: string) => string
  deriveLayer: (layer: EditableLayer, source: ReferenceKitWidget) => EditableLayer
  toWorldSize: (widthPx: number, heightPx: number) => Vector
}): EditableLayer[] {
  const meta = params.preset.topologyEntry
  if (!meta) return []
  const rootId = params.generateId()
  const rootName = params.uniqueName(params.preset.name)

  if (meta.role === "示例" && meta.exampleNodes && meta.exampleNodes.length > 0) {
    const groupId = `group-${rootId}`
    const rootLayer = buildSingleTopologyKitLayer({
      id: rootId,
      name: rootName,
      presetId: params.preset.id,
      center: params.center,
      size: params.size,
      role: meta.role,
      shape: meta.shape,
      fillColor: meta.fillColor,
      strokeColor: meta.strokeColor,
      textColor: meta.textColor,
      borderRadius: meta.borderRadius ?? 10,
      strokeWidth: meta.strokeWidth ?? 2,
      defaultText: meta.defaultText ?? params.preset.name,
      groupId,
      groupName: rootName,
      deriveLayer: params.deriveLayer,
    })
    const parentUid = rootLayer.kit?.sourceUid
    const children = meta.exampleNodes.map((child) => {
      const childWorld = params.toWorldSize(child.sizePx[0], child.sizePx[1])
      const offsetWorld = params.toWorldSize(child.offsetPx[0], child.offsetPx[1])
      const childCenter: Vector = [
        Number((params.center[0] + offsetWorld[0]).toFixed(3)),
        params.center[1],
        Number((params.center[2] + offsetWorld[2]).toFixed(3)),
      ]
      return buildSingleTopologyKitLayer({
        id: params.generateId(),
        name: params.uniqueName(child.label),
        presetId: `${params.preset.id}__${child.label}`,
        center: childCenter,
        size: [childWorld[0], 1, childWorld[2]],
        role: child.role,
        shape: child.shape,
        fillColor: child.fillColor,
        strokeColor: child.strokeColor,
        textColor: child.textColor,
        borderRadius:
          child.shape === "pill" || child.shape === "circle"
            ? 27
            : child.shape === "diamond"
              ? 12
              : 6,
        strokeWidth: child.role === "连接线" ? 0 : 2,
        defaultText: child.label,
        parentId: rootId,
        groupId,
        groupName: rootName,
        parentUid,
        deriveLayer: params.deriveLayer,
      })
    })
    return [rootLayer, ...children]
  }

  return [
    buildSingleTopologyKitLayer({
      id: rootId,
      name: rootName,
      presetId: params.preset.id,
      center: params.center,
      size: params.size,
      role: meta.role,
      shape: meta.shape,
      fillColor: meta.fillColor,
      strokeColor: meta.strokeColor,
      textColor: meta.textColor,
      borderRadius: meta.borderRadius ?? 6,
      strokeWidth: meta.strokeWidth ?? 2,
      defaultText: meta.defaultText ?? params.preset.name,
      deriveLayer: params.deriveLayer,
    }),
  ]
}
