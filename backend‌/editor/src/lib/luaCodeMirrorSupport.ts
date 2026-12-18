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
]

/**
 * Creates a CodeMirror 6 `CompletionSource` for standard Lua 5.4 digital-twin scripts,
 * offering `twin.*`, `dt.*`, `snapshot.*`, `ctx.*`, lifecycle hooks, and optional live 3D node IDs.
 */
export function createLua54CompletionSource(
  getSceneNodeIds?: () => readonly string[],
): (context: CompletionContext) => CompletionResult | null {
  return (context: CompletionContext): CompletionResult | null => {
    // 1. Member completions after `twin.` / `dt.` / `snapshot.` / `ctx.`
    const memberMatch = context.matchBefore(/\b(twin|dt|snapshot|ctx)\.[A-Za-z0-9_]*$/)
    if (memberMatch) {
      const dotIdx = memberMatch.text.indexOf(".")
      const ns = memberMatch.text.slice(0, dotIdx)
      const from = memberMatch.from + dotIdx + 1
      const options =
        ns === "snapshot"
          ? LUA54_SNAPSHOT_COMPLETIONS
          : ns === "ctx"
            ? LUA54_CTX_COMPLETIONS
            : LUA54_TWIN_COMPLETIONS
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
