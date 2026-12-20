/**
 * CodeMirror 6 Lua 5.4 editing support: `twin.*` API autocompletion & Wasmoon syntax diagnostic
 * line-range resolution.
 *
 * ZERO React imports (100% Node unit-test safe).
 */

import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete"

export interface Lua54DiagnosticRange {
  from: number
  to: number
  line: number
  message: string
}

/**
 * Maps a Lua 5.4 compiler diagnostic (e.g. `[string "@validate"]:3: syntax error near 'number'`)
 * to a precise `[from, to]` character range inside `code` for CodeMirror 6 `@codemirror/lint`.
 */
export function parseLua54Diagnostic(code: string, errorMessage: string): Lua54DiagnosticRange {
  const cleaned = errorMessage.trim() || "Lua 5.4 语法错误"
  const lines = code.split("\n")
  const lineCount = Math.max(1, lines.length)

  // Lua 5.4 diagnostics typically look like:
  //   validate:3: syntax error near 'x'        (chunkname "@validate" with '@' stripped by luaO_chunkid)
  //   [string "@validate"]:3: syntax error near 'x'
  //   @validate:12: 'end' expected (to close 'function' at line 2) near <eof>
  const match = /(?:\[string [^\]]+\]|[^\s:]+):(\d+):/.exec(cleaned)
  const parsedLine = match ? Number.parseInt(match[1]!, 10) : 1
  const line = Number.isFinite(parsedLine) ? Math.max(1, Math.min(lineCount, parsedLine)) : 1

  let offset = 0
  for (let i = 0; i < line - 1; i += 1) {
    offset += (lines[i]?.length ?? 0) + 1
  }
  const lineText = lines[line - 1] ?? ""
  const firstNonSpace = lineText.search(/\S/)
  const from = firstNonSpace >= 0 ? offset + firstNonSpace : offset
  const to = Math.max(from, offset + lineText.length)

  return {
    from: Math.min(from, code.length),
    to: Math.min(Math.max(to, from), code.length),
    line,
    message: cleaned,
  }
}

export const LUA54_TWIN_COMPLETIONS: readonly Completion[] = [
  {
    label: "set_position",
    type: "method",
    detail: "(node_id, x, y, z, slot_id?)",
    info: "设置 3D 节点局部坐标（O(K) 零重建热路径）",
  },
  {
    label: "set_rotation",
    type: "method",
    detail: "(node_id, rx, ry, rz, slot_id?)",
    info: "设置 3D 节点欧拉角旋转（单位：度）",
  },
  {
    label: "set_scale",
    type: "method",
    detail: "(node_id, sx, sy, sz, slot_id?)",
    info: "设置 3D 节点缩放比例",
  },
  {
    label: "set_visible",
    type: "method",
    detail: "(node_id, visible, slot_id?)",
    info: "切换 3D 节点显隐状态",
  },
  {
    label: "set_opacity",
    type: "method",
    detail: "(node_id, opacity, slot_id?)",
    info: "设置 3D 节点不透明度（0.0 ~ 1.0）",
  },
  {
    label: "patch_node",
    type: "method",
    detail: "(node_id, { position?, rotation?, scale?, visible?, opacity? }, slot_id?)",
    info: "一次合并修改节点的变换、显隐与透明度",
  },
  {
    label: "switch_state",
    type: "method",
    detail: "(node_id, state_name, slot_id?)",
    info: "切换 3D 节点或标牌的命名状态（如 'alarm' / 'default'）",
  },
  {
    label: "select_nodes",
    type: "method",
    detail: "(node_ids, slot_id?)",
    info: "高亮选中一个或多个 3D 节点",
  },
  {
    label: "set_highlight",
    type: "method",
    detail: "(node_id, color, intensity?, pulse_hz?, slot_id?)",
    info: "设置节点告警高亮与自发光颜色（color 为 nil 时清除高亮）",
  },
  {
    label: "set_emissive",
    type: "method",
    detail: "(node_id, color, intensity?, slot_id?)",
    info: "设置节点自发光颜色与强度（0.0 ~ 16.0）",
  },
  {
    label: "clear_highlight",
    type: "method",
    detail: "(node_id, slot_id?)",
    info: "清除节点告警高亮与自发光颜色，恢复原始材质",
  },
  {
    label: "play_animation",
    type: "method",
    detail: "(node_id, clip_name?, { speed?, loop?, frame? }?, slot_id?)",
    info: "播放或切换 3D 模型动画片段",
  },
  {
    label: "pause_animation",
    type: "method",
    detail: "(node_id, slot_id?)",
    info: "暂停 3D 模型动画播放",
  },
  {
    label: "stop_animation",
    type: "method",
    detail: "(node_id, slot_id?)",
    info: "停止 3D 模型动画并重置到第 0 帧",
  },
  {
    label: "seek_animation",
    type: "method",
    detail: "(node_id, frame, clip_name?, slot_id?)",
    info: "将 3D 模型动画跳转到指定帧",
  },
  {
    label: "control_animation",
    type: "method",
    detail: "(node_id, { action, clip?, speed?, loop?, frame? }, slot_id?)",
    info: "完整控制模型动画（action: 'play' | 'pause' | 'stop' | 'seek'）",
  },
  {
    label: "set_badge_text",
    type: "method",
    detail: "(node_id, text, { item_key?, color?, font_size? }?, slot_id?)",
    info: "更新 3D 标牌/浮动标签文本、颜色与字号",
  },
  {
    label: "set_label_text",
    type: "method",
    detail: "(node_id, text, opts?, slot_id?)",
    info: "set_badge_text 别名：更新 3D 标牌文本",
  },
  {
    label: "set_camera_pose",
    type: "method",
    detail: "({ x, y, z }, { x, y, z })",
    info: "直接设置当前 3D 相机位置与观察目标",
  },
  {
    label: "fly_to_preset",
    type: "method",
    detail: "(camera_id, preset_id, duration_sec?)",
    info: "平滑飞行相机至指定预设视角",
  },
  {
    label: "raise_alarm",
    type: "method",
    detail: "(code, message, severity?, node_id?)",
    info: "上报数字孪生 IoT 告警（severity: 'info' | 'warning' | 'critical'）",
  },
  {
    label: "emit_event",
    type: "method",
    detail: "(event_name, payload?, target_node_id?)",
    info: "触发自定义联动事件（表参数会自动编码为 JSON）",
  },
  {
    label: "log",
    type: "method",
    detail: "(message, level?)",
    info: "输出结构化日志（level: 'debug' | 'info' | 'warn' | 'error'）",
  },
  {
    label: "get_node",
    type: "method",
    detail: "(node_id) -> NodeSnapshot?",
    info: "读取当前 Tick 批次中节点的只读快照",
  },
  {
    label: "get_telemetry",
    type: "method",
    detail: "(node_id, metric) -> TelemetrySample?",
    info: "读取当前 Tick 批次中指定设备指标的最新遥测样本",
  },
  {
    label: "state",
    type: "property",
    detail: "table",
    info: "跨 Tick 持久化的脚本私有状态表",
  },
  {
    label: "script_id",
    type: "property",
    detail: "string",
    info: "当前脚本唯一 ID",
  },
  {
    label: "target_node_id",
    type: "property",
    detail: "string | nil",
    info: "当前脚本绑定的 3D 节点 ID（场景级脚本为 nil）",
  },
]

export const LUA54_SNAPSHOT_COMPLETIONS: readonly Completion[] = [
  { label: "tick_seq", type: "property", detail: "integer", info: "单调递增的 Tick 批次序号" },
  { label: "dt", type: "property", detail: "number", info: "距离上次 Tick 的时间间隔（秒）" },
  { label: "elapsed", type: "property", detail: "number", info: "脚本运行时累计耗时（秒）" },
  { label: "nodes", type: "property", detail: "table<node_id, Node>", info: "按节点 ID 惰性读取的 3D 节点只读快照" },
  { label: "telemetry", type: "property", detail: "table<node_id, table<metric, val>>", info: "按节点与指标名聚合的最新 IoT 遥测值" },
  { label: "telemetry_list", type: "property", detail: "TelemetrySample[]", info: "本批次全部遥测样本数组（只读）" },
  { label: "events", type: "property", detail: "Event[]", info: "本批次离散事件列表（只读）" },
]

export const LUA54_CTX_COMPLETIONS: readonly Completion[] = [
  { label: "script_id", type: "property", detail: "string", info: "当前脚本 ID" },
  { label: "target_node_id", type: "property", detail: "string | nil", info: "绑定目标 3D 节点 ID" },
  { label: "twin", type: "property", detail: "TwinAPI", info: "数字孪生指令 API" },
  { label: "dt", type: "property", detail: "TwinAPI", info: "twin API 简写别名" },
  { label: "state", type: "property", detail: "table", info: "脚本持久化状态表" },
]

export const LUA54_TOPLEVEL_COMPLETIONS: readonly Completion[] = [
  {
    label: "on_init",
    type: "function",
    detail: "function on_init(ctx)",
    apply: "function on_init(ctx)\n  \nend",
    info: "脚本加载时执行一次的初始化回调",
  },
  {
    label: "on_tick",
    type: "function",
    detail: "function on_tick(snapshot, ctx)",
    apply: "function on_tick(snapshot, ctx)\n  \nend",
    info: "固定降采样频率（1–10Hz）触发的业务逻辑主回调",
  },
  {
    label: "on_telemetry",
    type: "function",
    detail: "function on_telemetry(samples, ctx)",
    apply: "function on_telemetry(samples, ctx)\n  \nend",
    info: "收到批量 IoT 遥测样本时触发的回调",
  },
  {
    label: "on_event",
    type: "function",
    detail: "function on_event(ev, ctx)",
    apply: "function on_event(ev, ctx)\n  \nend",
    info: "收到 3D 点击或自定义事件时立即触发的回调",
  },
  {
    label: "on_destroy",
    type: "function",
    detail: "function on_destroy(ctx)",
    apply: "function on_destroy(ctx)\n  \nend",
    info: "脚本卸载或页面销毁时触发的清理回调",
  },
  { label: "twin", type: "namespace", detail: "TwinAPI", info: "数字孪生只写命令与只读查询 API" },
  { label: "dt", type: "namespace", detail: "TwinAPI", info: "twin API 简写别名" },
  { label: "snapshot", type: "variable", detail: "TickSnapshot", info: "on_tick 传入的只读批次快照" },
  { label: "ctx", type: "variable", detail: "ScriptContext", info: "脚本上下文（含 target_node_id / state）" },
  { label: "math", type: "namespace", detail: "Lua 5.4 stdlib", info: "只读数学标准库" },
  { label: "string", type: "namespace", detail: "Lua 5.4 stdlib", info: "只读字符串标准库（已加固正则防回溯）" },
  { label: "table", type: "namespace", detail: "Lua 5.4 stdlib", info: "只读表操作标准库" },
  { label: "utf8", type: "namespace", detail: "Lua 5.4 stdlib", info: "只读 UTF-8 标准库" },
  { label: "coroutine", type: "namespace", detail: "Lua 5.4 stdlib", info: "受沙箱指令钩子保护的协程库" },
  { label: "self", type: "variable", detail: "ExtensionInstance", info: "当前 Extension 实例（含 element / project / iframe / enabled）" },
  { label: "Extension", type: "namespace", detail: "Extension.extend / define", info: "定义山海鲸组件二开 Extension 类" },
  { label: "Paths", type: "namespace", detail: "Paths.equals / join", info: "组件 option 路径比较与拼接工具" },
  { label: "json", type: "namespace", detail: "json.encode / decode", info: "只读 JSON 编解码库" },
  { label: "console", type: "namespace", detail: "console.log / warn / error", info: "输出日志到二次开发调试窗" },
  {
    label: "fetch",
    type: "function",
    detail: "(url, options?, callback?) -> Future",
    info: "发起 HTTP/HTTPS 网络请求（支持 :await() / :and_then() / proxy = true）",
  },
  {
    label: "async",
    type: "function",
    detail: "(fn) -> wrapped_fn",
    info: "将 Lua 函数包装为支持 future:await() 协程挂起与恢复的异步函数",
  },
  { label: "Decimal", type: "namespace", detail: "Decimal.default(val, opts?)", info: "自定义属性面板：小数/整数输入描述符" },
  { label: "Vector", type: "namespace", detail: "Vector.default(arr, opts?)", info: "自定义属性面板：二维/三维/四维向量描述符" },
  { label: "Select", type: "namespace", detail: "Select.default(val, opts?)", info: "自定义属性面板：下拉选择描述符" },
  { label: "Font", type: "namespace", detail: "Font.default(val, opts?)", info: "自定义属性面板：字体描述符" },
  { label: "Paragraph", type: "namespace", detail: "Paragraph.default(val, opts?)", info: "自定义属性面板：多行文本描述符" },
  { label: "Color", type: "namespace", detail: "Color.default(val, opts?)", info: "自定义属性面板：颜色选择器描述符" },
  { label: "File", type: "namespace", detail: "File.default(val, opts?)", info: "自定义属性面板：文件与文本/JSON读取描述符" },
  { label: "Field", type: "namespace", detail: "Field.default(val, opts?)", info: "自定义属性面板：绑定数据字段与数据读取描述符" },
  { label: "Element", type: "namespace", detail: "Element.empty()", info: "自定义属性面板：单组件引用描述符" },
  { label: "ElementArray", type: "namespace", detail: "ElementArray.empty()", info: "自定义属性面板：多组件数组引用描述符" },
  { label: "created", type: "method", detail: "created = function(self) ... end", apply: "created = function(self)\n  \nend,", info: "Extension 生命周期：实例创建完成（属性未挂载前）" },
  { label: "mounted", type: "method", detail: "mounted = function(self) ... end", apply: "mounted = function(self)\n  \nend,", info: "Extension 生命周期：组件 DOM/场景实例已挂载" },
  { label: "ready", type: "method", detail: "ready = function(self) ... end", apply: "ready = function(self)\n  \nend,", info: "Extension 生命周期：项目全部组件挂载完成" },
  { label: "update", type: "method", detail: "update = function(self) ... end", apply: "update = function(self)\n  \nend,", info: "Extension 生命周期：每帧更新（仅在 ready 后且 enabled 时执行）" },
  { label: "destroy", type: "method", detail: "destroy = function(self) ... end", apply: "destroy = function(self)\n  \nend,", info: "Extension 生命周期：组件销毁清理回调" },
  { label: "on_enable", type: "method", detail: "on_enable = function(self) ... end", apply: "on_enable = function(self)\n  \nend,", info: "Extension 生命周期：脚本从禁用切换为启用" },
  { label: "on_disable", type: "method", detail: "on_disable = function(self) ... end", apply: "on_disable = function(self)\n  \nend,", info: "Extension 生命周期：脚本从启用切换为禁用" },
  { label: "on_property_changed", type: "method", detail: "on_property_changed = function(self, name) ... end", apply: "on_property_changed = function(self, name)\n  \nend,", info: "Extension 生命周期：自定义属性面板字段值变更（通过 self[name] 读取最新值）" },
]

export const LUA54_EXTENSION_SELF_COMPLETIONS: readonly Completion[] = [
  { label: "element", type: "property", detail: "ElementHandle", info: "当前绑定的组件/节点句柄" },
  { label: "project", type: "property", detail: "ProjectHandle", info: "当前大屏/项目全局句柄" },
  { label: "iframe", type: "property", detail: "IframeHandle", info: "当前 iFrame 通信句柄（仅 Web 组件有效）" },
  { label: "enabled", type: "property", detail: "boolean", info: "当前 Extension 是否启用" },
]

export const LUA54_ELEMENT_COMPLETIONS: readonly Completion[] = [
  { label: "get_option", type: "method", detail: "(path_or_paths) -> any", info: "读取组件配置项的值（首次调用会自动启用对应路径的 option-changed 监听）" },
  { label: "set_option", type: "method", detail: "(path_or_paths, value)", info: "动态修改组件样式或文本配置项" },
  { label: "add_event_listener", type: "method", detail: "(event_name, handler, use_capture?)", info: "监听组件事件（click / mouseenter / mouseleave / option-changed / data-changed / message）" },
  { label: "remove_event_listener", type: "method", detail: "(event_name, handler?)", info: "移除事件监听函数" },
  { label: "emit", type: "method", detail: "(event_name, payload?)", info: "在当前组件派发自定义事件" },
  { label: "read_data", type: "method", detail: "(path_or_cb?, cb_or_opts?, opts?) -> Future", info: "读取组件数据（支持 callbackOnDataChanged 回调）" },
  { label: "read_data_async", type: "method", detail: "(path_or_opts?, opts?) -> Future", info: "异步读取组件数据（可在 async/lifecycle 中 :await()）" },
  { label: "apply_linkage", type: "method", detail: "(filter)", info: "从当前组件发起条件数据联动" },
  { label: "withdraw_linkage", type: "method", detail: "(names?)", info: "撤销当前或指定字段的数据联动" },
  { label: "apply_selection", type: "method", detail: "(selection)", info: "选中指定联动数据项" },
  { label: "withdraw_selection", type: "method", detail: "()", info: "取消选中状态" },
  { label: "get_mounted_instance", type: "method", detail: "() -> MountedInstance", info: "获取 ECharts / 3D Cesium / Canvas 挂载实例（支持 set_option）" },
  { label: "get_children", type: "method", detail: "() -> ElementHandle[]", info: "获取直接子组件列表" },
  { label: "get_parent", type: "method", detail: "() -> ElementHandle | nil", info: "获取父级容器或组" },
  { label: "get_extension_instance", type: "method", detail: "(name_or_index?) -> Proxy?", info: "获取目标组件上挂载的只读公共 Extension 代理" },
  { label: "get_extension_instances", type: "method", detail: "() -> Proxy[]", info: "获取目标组件上全部 Extension 实例公共代理列表" },
  { label: "clone", type: "method", detail: "() -> ElementHandle?", info: "克隆当前组件并生成新元素" },
  { label: "remove", type: "method", detail: "()", info: "移除当前动态克隆或挂载的组件" },
  { label: "id", type: "property", detail: "string", info: "组件 UID" },
  { label: "name", type: "property", detail: "string", info: "组件图层名称" },
  { label: "visible", type: "property", detail: "boolean", info: "组件可见性" },
]

export const LUA54_PROJECT_COMPLETIONS: readonly Completion[] = [
  { label: "get_element_by_id", type: "method", detail: "(id) -> ElementHandle?", info: "按 elementUID 查找项目内的组件" },
  { label: "get_elements_by_name", type: "method", detail: "(name) -> ElementHandle[]", info: "按名称查找匹配的所有组件" },
  { label: "get_elements", type: "method", detail: "() -> ElementHandle[]", info: "获取当前看板的组件列表" },
  { label: "get_all_elements", type: "method", detail: "() -> ElementHandle[]", info: "获取项目所有看板与 3D 组件" },
  { label: "apply_linkage", type: "method", detail: "(filter)", info: "触发全局条件数据联动" },
  { label: "withdraw_linkage", type: "method", detail: "(names?)", info: "撤销当前（或全部）数据联动筛选" },
  { label: "apply_selection", type: "method", detail: "(target, conditions?)", info: "按条件选中联动组件" },
  { label: "withdraw_selection", type: "method", detail: "(target?)", info: "取消联动选中状态" },
  { label: "add_event_listener", type: "method", detail: "(event_name, handler)", info: "监听项目级事件" },
  { label: "remove_event_listener", type: "method", detail: "(event_name, handler?)", info: "取消项目级事件监听" },
  { label: "emit", type: "method", detail: "(event_name, payload?)", info: "派发项目级自定义事件" },
  { label: "name", type: "property", detail: "string", info: "项目名称" },
  { label: "params", type: "property", detail: "table", info: "项目全局静态参数表" },
]

export const LUA54_IFRAME_COMPLETIONS: readonly Completion[] = [
  { label: "on_message", type: "method", detail: "(handler) -> fn", info: "监听来自嵌入网页 window.parent.postMessage 的消息" },
  { label: "off_message", type: "method", detail: "(handler)", info: "移除 iFrame 消息监听函数" },
  { label: "post_message", type: "method", detail: "(data, target_origin?)", info: "向嵌入网页发送 postMessage 消息" },
]

const LUA54_SHB_NAMESPACE_COMPLETIONS: Record<string, readonly Completion[]> = {
  Extension: [
    { label: "extend", type: "method", detail: "(props_and_methods) -> ExtensionClass", apply: "extend({\n  mounted = function(self)\n    \n  end,\n})", info: "定义山海鲸二开 Extension 类" },
    { label: "define", type: "method", detail: "(props_and_methods) -> ExtensionClass", info: "Extension.extend 的别名" },
  ],
  Paths: [
    { label: "equals", type: "method", detail: "(pathA, pathB) -> boolean", info: "比较两个 option 路径（数组或字符串）是否等价" },
    { label: "join", type: "method", detail: "(...) -> string[]", info: "合并多个属性路径片段" },
  ],
  json: [
    { label: "encode", type: "method", detail: "(value) -> string", info: "将 Lua 值序列化为 JSON 字符串" },
    { label: "decode", type: "method", detail: "(json_str) -> any", info: "将 JSON 字符串解析为 Lua 值（有深度上限保护）" },
  ],
  console: [
    { label: "log", type: "method", detail: "(...)", info: "输出普通日志到二次开发调试窗" },
    { label: "info", type: "method", detail: "(...)", info: "输出信息日志" },
    { label: "warn", type: "method", detail: "(...)", info: "输出警告日志" },
    { label: "error", type: "method", detail: "(...)", info: "输出错误日志" },
    { label: "debug", type: "method", detail: "(...)", info: "输出调试日志" },
  ],
  Decimal: [{ label: "default", type: "method", detail: "(val, opts?) -> Descriptor", info: "数值输入描述符（支持 min/max/step/unit/valueType/showInput）" }],
  Vector: [{ label: "default", type: "method", detail: "(arr, opts?) -> Descriptor", info: "向量描述符（2/3/4 维数字输入，支持 generics/hideGeneric）" }],
  Select: [{ label: "default", type: "method", detail: "(val, opts?) -> Descriptor", info: "下拉选择描述符（options / isMultiple）" }],
  Font: [{ label: "default", type: "method", detail: "(val, opts?) -> Descriptor", info: "字体设置描述符" }],
  Paragraph: [{ label: "default", type: "method", detail: "(val, opts?) -> Descriptor", info: "多行文本输入描述符（支持 rows）" }],
  Color: [{ label: "default", type: "method", detail: "(val, opts?) -> Descriptor", info: "颜色选择描述符（支持 format）" }],
  File: [
    { label: "default", type: "method", detail: "(val, opts?) -> Descriptor", info: "文件上传/选择描述符（支持 accept / format / isMultiple）" },
    { label: "read_text", type: "method", detail: "(file_or_url) -> Future", info: "异步读取文件内容为纯文本（支持 :await()）" },
    { label: "read_as_text", type: "method", detail: "(file_or_url) -> Future", info: "read_text 别名：异步读取文件内容为纯文本" },
    { label: "read_json", type: "method", detail: "(file_or_url) -> Future", info: "异步读取并解析 JSON 文件内容（支持 :await()）" },
    { label: "read_as_json", type: "method", detail: "(file_or_url) -> Future", info: "read_json 别名：异步读取并解析 JSON 文件内容" },
  ],
  Field: [
    { label: "default", type: "method", detail: "(opts?) -> Descriptor", info: "数据字段槽位描述符（label / column / minFields / maxFields）" },
    { label: "read_data", type: "method", detail: "(fields, cb?, opts?) -> Future", info: "读取单字段或合并多字段绑定的数据（支持 callbackOnDataChanged）" },
  ],
  Element: [{ label: "empty", type: "method", detail: "(opts?) -> Descriptor", info: "空组件引用描述符" }],
  ElementArray: [{ label: "empty", type: "method", detail: "(opts?) -> Descriptor", info: "空组件数组引用描述符" }],
}

/**
 * Creates a CodeMirror 6 `CompletionSource` for standard Lua 5.4 digital-twin scripts,
 * offering `twin.*`, `dt.*`, `snapshot.*`, `ctx.*`, lifecycle hooks, and optional live 3D node IDs.
 */
export function createLua54CompletionSource(
  getSceneNodeIds?: () => readonly string[],
): (context: CompletionContext) => CompletionResult | null {
  return (context: CompletionContext): CompletionResult | null => {
    // 1. Sub-handle completions after `self.element:` / `self.project.` / `self.iframe:`
    const selfHandleMatch = context.matchBefore(/\bself\.(element|project|iframe)[:.][A-Za-z0-9_]*$/)
    if (selfHandleMatch) {
      const sepIdx = Math.max(selfHandleMatch.text.lastIndexOf("."), selfHandleMatch.text.lastIndexOf(":"))
      const handleName = selfHandleMatch.text.slice(5, sepIdx)
      const options =
        handleName === "element"
          ? LUA54_ELEMENT_COMPLETIONS
          : handleName === "project"
            ? LUA54_PROJECT_COMPLETIONS
            : LUA54_IFRAME_COMPLETIONS
      return {
        from: selfHandleMatch.from + sepIdx + 1,
        options: [...options],
        validFor: /^[A-Za-z0-9_]*$/,
      }
    }

    // 2. Top-level `self.` completions
    const selfRootMatch = context.matchBefore(/\bself\.[A-Za-z0-9_]*$/)
    if (selfRootMatch) {
      const dotIdx = selfRootMatch.text.lastIndexOf(".")
      return {
        from: selfRootMatch.from + dotIdx + 1,
        options: [...LUA54_EXTENSION_SELF_COMPLETIONS],
        validFor: /^[A-Za-z0-9_]*$/,
      }
    }

    // 3. Member completions after `twin.` / `dt.` / `snapshot.` / `ctx.` / Extension globals
    const memberMatch = context.matchBefore(
      /\b(twin|dt|snapshot|ctx|Extension|Paths|json|console|Decimal|Vector|Select|Font|Paragraph|Color|File|Field|Element|ElementArray)[:.][A-Za-z0-9_]*$/,
    )
    if (memberMatch) {
      const sepIdx = Math.max(memberMatch.text.lastIndexOf("."), memberMatch.text.lastIndexOf(":"))
      const ns = memberMatch.text.slice(0, sepIdx)
      const from = memberMatch.from + sepIdx + 1
      const options =
        ns === "snapshot"
          ? LUA54_SNAPSHOT_COMPLETIONS
          : ns === "ctx"
            ? LUA54_CTX_COMPLETIONS
            : ns === "twin" || ns === "dt"
              ? LUA54_TWIN_COMPLETIONS
              : (LUA54_SHB_NAMESPACE_COMPLETIONS[ns] ?? [])
      return {
        from,
        options: [...options],
        validFor: /^[A-Za-z0-9_]*$/,
      }
    }

    // 2. Scene node ID completions inside string literal argument to twin.* or snapshot.nodes[...]
    if (getSceneNodeIds) {
      const nodeArgMatch = context.matchBefore(
        /(?:\b(?:twin|dt)\.[a-z_]+\(\s*|\bsnapshot\.(?:nodes|telemetry)\[\s*)["'][A-Za-z0-9_:-]*$/,
      )
      if (nodeArgMatch) {
        const quoteIdx = Math.max(
          nodeArgMatch.text.lastIndexOf('"'),
          nodeArgMatch.text.lastIndexOf("'"),
        )
        const ids = getSceneNodeIds()
        if (quoteIdx >= 0 && ids.length > 0) {
          return {
            from: nodeArgMatch.from + quoteIdx + 1,
            options: ids.map((id) => ({
              label: id,
              type: "constant",
              detail: "3D 节点 ID",
            })),
            validFor: /^[A-Za-z0-9_:-]*$/,
          }
        }
      }
    }

    // 3. Top-level identifier completions
    const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*$/)
    if (!word) {
      if (!context.explicit) return null
      return {
        from: context.pos,
        options: [...LUA54_TOPLEVEL_COMPLETIONS],
      }
    }
    if (!context.explicit && word.text.length < 2) {
      return null
    }
    return {
      from: word.from,
      options: [...LUA54_TOPLEVEL_COMPLETIONS],
      validFor: /^[A-Za-z0-9_]*$/,
    }
  }
}

/**
 * Strips Lua string literals and comments from a single line so block-depth tokens
 * (`function`, `then`, `do`, `repeat`, `end`, `elseif`, `else`, `until`, `{`, `}`)
 * are counted without being fooled by strings or comments.
 */
function stripLuaLineStringsAndComments(line: string): string {
  let out = ""
  let i = 0
  let inQuote: string | null = null
  while (i < line.length) {
    const ch = line[i]!
    if (inQuote) {
      if (ch === "\\") {
        i += 2
        continue
      }
      if (ch === inQuote) {
        inQuote = null
      }
      i += 1
      continue
    }
    if (ch === "-" && line[i + 1] === "-") {
      break
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch
      out += " "
      i += 1
      continue
    }
    if (ch === "[" && line[i + 1] === "[") {
      const closeIdx = line.indexOf("]]", i + 2)
      if (closeIdx >= 0) {
        out += " "
        i = closeIdx + 2
        continue
      }
      break
    }
    out += ch
    i += 1
  }
  return out
}

/**
 * Lightweight, idempotent Lua 5.4 source formatter (2-space indentation, preserves comments
 * and string literals untouched, collapses >2 consecutive blank lines).
 */
export function formatLua54Code(code: string): string {
  const lines = code.replace(/\r\n/g, "\n").split("\n")
  const formatted: string[] = []
  let indent = 0
  let blankStreak = 0
  let inBlockComment = false

  for (const rawLine of lines) {
    const trimmedRight = rawLine.replace(/[ \t]+$/g, "")
    const trimmed = trimmedRight.trim()

    if (inBlockComment) {
      formatted.push(trimmedRight)
      if (trimmedRight.includes("]]")) {
        inBlockComment = false
      }
      blankStreak = 0
      continue
    }

    if (!trimmed) {
      blankStreak += 1
      if (blankStreak <= 1 && formatted.length > 0) {
        formatted.push("")
      }
      continue
    }
    blankStreak = 0

    if (trimmed.startsWith("--[[") && !trimmed.includes("]]")) {
      formatted.push(`${"  ".repeat(indent)}${trimmed}`)
      inBlockComment = true
      continue
    }

    const codeOnly = stripLuaLineStringsAndComments(trimmed)
    const startsWithCloser = /^(?:end\b|else\b|elseif\b|until\b|\}|\))/.test(codeOnly.trim())
    const lineIndent = startsWithCloser ? Math.max(0, indent - 1) : indent
    formatted.push(`${"  ".repeat(lineIndent)}${trimmed}`)

    // Count net openers vs closers on this line to compute next line's indent.
    const openerMatches = codeOnly.match(/\b(?:function|then|do|repeat)\b|\{/g) ?? []
    const closerMatches = codeOnly.match(/\b(?:end|until)\b|\}/g) ?? []
    // `elseif ... then` closes the previous branch and opens a new one -> net 0 if `elseif` + `then` both present
    const hasElseIf = /\belseif\b/.test(codeOnly)
    const hasElseOnly = /^\s*else\b/.test(codeOnly)
    let delta = openerMatches.length - closerMatches.length
    if (hasElseIf) delta -= 1
    if (startsWithCloser && !hasElseIf && !hasElseOnly) {
      // Closer already reduced lineIndent by 1; delta accounts for all closers on the line
    }
    indent = Math.max(0, indent + delta)
  }

  while (formatted.length > 0 && formatted[formatted.length - 1] === "") {
    formatted.pop()
  }
  return formatted.join("\n")
}
