/** Authoring data for the dashboard controls. Runtime state is kept per instance. */
export type ControlKind = "dropdown" | "groupPanel" | "list" | "button" | "dialog" | "tabs"
  | "menuVertical" | "menuHorizontal" | "search" | "progress" | "iframe" | "weather" | "clock"
  | "calendar" | "timer" | "timeline" | "shape" | "timePicker" | "timeRange" | "aiChat" | "twin2d"
  | "checkbox" | "input" | "switch" | "slider" | "timeProgress" | "colorPicker" | "upload" | "tree"

export type ControlItem = { label: string; depth?: number; x?: number; y?: number; width?: number; height?: number; color?: string }
/** 控件样式存储（山海鲸选项设置/字体设置/样式设置的承载字段，渲染端按需消费） */
export type ControlStyle = Partial<{
  fontFamily: string
  fontSize: number
  bold: boolean
  italic: boolean
  align: "left" | "center" | "right"
  textColor: string
  lineColor: string
  lineWidth: number
  lineStyle: "solid" | "dashed" | "dotted" | "none" | string
  radius: number
  bgColor: string
  bgImage: string
  fillMode: string
  blur: number
  padding: number
  count: number
  height: number
  icon: string
  iconGap: number
  iconSize: number
  margin: number
  glowColor: string
  glowBlur: number
  glowOffsetX: number
  glowOffsetY: number
}>

export type ControlState = {
  kind: ControlKind
  label: string
  value: string
  unit: string
  items: ControlItem[]
  active: number
  checked: boolean
  min: number
  max: number
  step: number
  number: number
  background: string
  url: string
  accept: string
  multiple: boolean
  startAt: number
  visible: boolean
  /** 山海鲸同步的扩展字段（存储用，渲染端按需消费） */
  mouseThrough?: boolean
  align?: "left" | "center" | "right"
  padding?: number
  searchable?: boolean
  placeholder?: string
  emptyTip?: string
  collapseOnSelect?: boolean
  fixedValue?: string
  relinkFirst?: boolean
  borderStyle?: "solid" | "dashed" | "dotted" | "none"
  timeFormat?: string
  timezone?: string
  countdown?: boolean
  durationSec?: number
  timerUnit?: "hms" | "minutes" | "seconds"
  calendarYear?: number
  calendarMonth?: number
  selectedDate?: string
  timePickerMode?: "time" | "date" | "datetime" | "month"
  uploadFieldName?: string
  uploadCredentials?: RequestCredentials
  maxSizeMb?: number
  selectStyle?: ControlStyle
  dropdownStyle?: ControlStyle
  activeStyle?: ControlStyle
  boxStyle?: ControlStyle
  clickStyle?: ControlStyle
}

type Entry = { kind: ControlKind; name: string; size: [number, number]; defaults?: Partial<ControlState> }
const items = (...labels: string[]): ControlItem[] => labels.map((label) => ({ label }))
export const controlCatalog: Entry[] = [
  { kind: "dropdown", name: "基础下拉菜单", size: [220, 46], defaults: { items: items("华东区域", "华北区域", "华南区域", "西南区域") } },
  { kind: "groupPanel", name: "分组面板", size: [340, 240], defaults: { items: items("设备状态", "能耗统计", "告警记录") } },
  { kind: "list", name: "列表", size: [300, 230], defaults: { label: "监控列表", items: items("园区网关在线率 98%", "3 号机房温度 24.6℃", "东侧摄像头离线", "消防通道占用告警") } },
  { kind: "button", name: "按钮", size: [180, 46], defaults: { label: "确认" } },
  { kind: "dialog", name: "弹窗", size: [380, 220], defaults: { label: "系统消息", value: "确认发布当前看板？" } },
  { kind: "tabs", name: "可切换分组面板（选项卡）", size: [420, 260], defaults: { items: items("实时监控", "统计分析", "告警列表") } },
  { kind: "menuVertical", name: "纵向菜单", size: [200, 240], defaults: { items: items("数据总览", "设备管理", "能耗分析", "告警中心", "系统设置") } },
  { kind: "menuHorizontal", name: "横向菜单", size: [480, 48], defaults: { items: items("首页", "实时监控", "统计分析", "告警中心") } },
  { kind: "search", name: "搜索框", size: [280, 44], defaults: { label: "搜索数据…" } },
  { kind: "progress", name: "进度条", size: [320, 72], defaults: { label: "设备在线率", number: 68 } },
  { kind: "iframe", name: "iframe", size: [480, 320], defaults: { url: "https://example.com" } },
  { kind: "weather", name: "天气", size: [240, 120], defaults: { label: "北京 · 多云", value: "26", unit: "℃" } },
  { kind: "clock", name: "基础时间", size: [260, 72], defaults: { label: "当前时间" } },
  { kind: "calendar", name: "基础日历", size: [300, 300] },
  { kind: "timer", name: "基础计时器", size: [260, 110], defaults: { label: "运行时长" } },
  { kind: "timeline", name: "基础时间轴", size: [460, 110], defaults: { label: "项目里程碑", items: items("10-08 需求评审", "10-20 开发联调", "11-05 内测", "11-18 上线"), active: 2 } },
  { kind: "shape", name: "基础图形/形状", size: [160, 160], defaults: { value: "circle", background: "#00000000" } },
  { kind: "timePicker", name: "时间选择器", size: [249, 40], defaults: { items: items("08:00", "09:00", "10:00", "11:00", "14:00", "16:00") } },
  { kind: "timeRange", name: "时间范围选择器", size: [362, 40], defaults: { items: items("08:00", "20:00") } },
  { kind: "aiChat", name: "鲸AI", size: [64, 64], defaults: { label: "AI助手", value: "你好，我是鲸AI助手，有什么可以帮您？" } },
  { kind: "twin2d", name: "二维孪生", size: [1920, 1080], defaults: { background: "#101f30ff", items: [
    { label: "生产区", x: 30, y: 30, width: 230, height: 120, color: "#4b9eff" },
    { label: "仓储区", x: 285, y: 30, width: 280, height: 120, color: "#4bdeb5" },
    { label: "办公区", x: 30, y: 175, width: 190, height: 150, color: "#e8a550" },
    { label: "设备区", x: 245, y: 175, width: 320, height: 150, color: "#9a8bea" },
  ] } },
  { kind: "checkbox", name: "复选框", size: [180, 44], defaults: { background: "#00000000" } },
  { kind: "input", name: "输入框", size: [240, 44], defaults: { label: "请输入内容" } },
  { kind: "switch", name: "开关", size: [180, 44], defaults: { background: "#00000000" } },
  { kind: "slider", name: "数值滑动条", size: [300, 56], defaults: { number: 50, background: "#00000000" } },
  { kind: "timeProgress", name: "时间进度条", size: [340, 56], defaults: { number: 43200, max: 86400, step: 60, background: "#00000000" } },
  { kind: "colorPicker", name: "颜色", size: [180, 50], defaults: { value: "#4b9eff" } },
  { kind: "upload", name: "上传", size: [260, 52], defaults: { label: "选择文件" } },
  { kind: "tree", name: "树形控件", size: [260, 220], defaults: { items: [
    { label: "园区" }, { label: "生产区", depth: 1 }, { label: "仓储区", depth: 1 }, { label: "办公区", depth: 1 },
    { label: "设备" }, { label: "网关", depth: 1 }, { label: "传感器", depth: 1 },
  ] } },
]

export const controlPresetId = (kind: ControlKind) => kind === "dropdown" ? "control-select" : `control-${kind}`
const kindByPreset = new Map(controlCatalog.map((entry) => [controlPresetId(entry.kind), entry.kind]))

export function newControl(kind: ControlKind): ControlState {
  const entry = controlCatalog.find((candidate) => candidate.kind === kind)
  if (!entry) throw new Error("未知控件")
  return { kind, label: entry.name, value: "", unit: "", items: [], active: 0, checked: false,
    min: 0, max: 100, step: 1, number: 0, background: "#14283de6", url: "", accept: "", multiple: false,
    startAt: Date.now(), visible: true, ...structuredClone(entry.defaults ?? {}) }
}

type LegacyControlConfig = { title?: string; buttonText?: string; options?: string[]; activeOption?: number; checked?: boolean }

/** Keep existing control presets and their widget configuration usable. */
export function controlForLayer(layer: { presetId?: string; control?: ControlState; widgetConfig?: LegacyControlConfig }): ControlState | undefined {
  const kind = layer.control?.kind ?? (layer.presetId ? kindByPreset.get(layer.presetId) : undefined)
  if (!kind || !controlCatalog.some((entry) => entry.kind === kind)) return undefined
  if (layer.control && typeof layer.control === "object") {
    const cached = normalizedControls.get(layer.control)
    if (cached) return cached
    const fallback = newControl(kind)
    const source = layer.control
    const entries = Array.isArray(source.items) ? source.items : fallback.items
    const finite = (value: unknown, or: number) => typeof value === "number" && Number.isFinite(value) ? value : or
    const normalized: ControlState = { ...fallback, ...source, kind,
      items: entries.slice(0, 128).flatMap((item) => item && typeof item === "object" && typeof item.label === "string" ? [{
        ...item, depth: Math.max(0, Math.min(8, Math.trunc(finite(item.depth, 0)))),
        x: finite(item.x, 0), y: finite(item.y, 0), width: finite(item.width, 0), height: finite(item.height, 0),
      }] : []),
      active: Math.max(0, Math.trunc(finite(source.active, fallback.active))),
      checked: source.checked === true,
      min: finite(source.min, fallback.min), max: finite(source.max, fallback.max),
      step: finite(source.step, fallback.step), number: finite(source.number, fallback.number),
      startAt: finite(source.startAt, fallback.startAt), multiple: source.multiple === true,
      visible: source.visible !== false,
      label: typeof source.label === "string" ? source.label : fallback.label,
      value: typeof source.value === "string" ? source.value : fallback.value,
      unit: typeof source.unit === "string" ? source.unit : fallback.unit,
      background: typeof source.background === "string" ? source.background : fallback.background,
      url: typeof source.url === "string" ? source.url : fallback.url,
      accept: typeof source.accept === "string" ? source.accept : fallback.accept,
    }
    normalizedControls.set(source, normalized)
    return normalized
  }
  const config = layer.widgetConfig
  if (config) {
    let byKind = legacyConfigured.get(config)
    if (!byKind) { byKind = new Map(); legacyConfigured.set(config, byKind) }
    let state = byKind.get(kind)
    if (!state) {
      state = newControl(kind)
      if (typeof config.title === "string" && config.title) state.label = config.title
      if (kind === "button" && typeof config.buttonText === "string" && config.buttonText) state.label = config.buttonText
      if (Array.isArray(config.options)) {
        const options = config.options.filter((value): value is string => typeof value === "string" && value.length > 0).slice(0, 128)
        if (options.length) state.items = options.map((label) => ({ label }))
      }
      if (typeof config.activeOption === "number" && Number.isFinite(config.activeOption)) {
        state.active = Math.max(0, Math.min(state.items.length - 1, Math.trunc(config.activeOption)))
      }
      if (typeof config.checked === "boolean") state.checked = config.checked
      byKind.set(kind, state)
    }
    return state
  }
  let state = legacyDefaults.get(kind)
  if (!state) { state = newControl(kind); legacyDefaults.set(kind, state) }
  return state
}

const legacyDefaults = new Map<ControlKind, ControlState>()
const legacyConfigured = new WeakMap<LegacyControlConfig, Map<ControlKind, ControlState>>()
const normalizedControls = new WeakMap<ControlState, ControlState>()
