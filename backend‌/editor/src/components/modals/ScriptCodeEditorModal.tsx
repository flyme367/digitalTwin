import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlignLeft,
  BookOpen,
  Braces,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Database,
  FileCode2,
  Folder,
  FolderOpen,
  Maximize2,
  Minimize2,
  Moon,
  PanelLeft,
  PanelRight,
  Play,
  Search,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  Type,
  Variable,
} from "lucide-react"
import {
  LuaCodeMirrorEditor,
  type LuaCodeMirrorEditorHandle,
} from "@/components/inspector/LuaCodeMirrorEditor"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import {
  LUA54_QUICK_SNIPPETS,
  OFFICIAL_LUA54_SCRIPT_TEMPLATES,
  extractExtensionCustomPropertyDefs,
  hasTopLevelLuaReturn,
  insertLuaSnippetSmart,
  maskLuaCommentsAndStrings,
  validateExtensionScriptSyntax,
  type Lua54QuickSnippet,
  type OfficialDevScriptCategory,
} from "@/lib/cesiumCompatBridge"
import type { DebugLogEntry } from "@/lib/editorTypes"
import { formatLua54Code } from "@/lib/luaCodeMirrorSupport"
import { detectLuaExtensionScript, validateLua54SyntaxAsync } from "@/lib/luaScriptHost"
import { cn } from "@/lib/utils"

export interface ScriptEditorBoardElementRef {
  id: string
  name: string
  kindLabel?: string
}

export interface ScriptEditorDataFieldRef {
  token: string
  fieldName: string
  sourceName: string
}

export interface ScriptEditorParamRef {
  key: string
  value: string
}

export interface ScriptCodeEditorModalProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  scriptKey?: string
  title: string
  fileName?: string
  initialCode: string
  scriptEnabled?: boolean
  disabled?: boolean
  sceneNodeIds?: readonly string[]
  boardElements?: readonly ScriptEditorBoardElementRef[]
  dataSourceFields?: readonly ScriptEditorDataFieldRef[]
  projectParams?: readonly ScriptEditorParamRef[]
  onRename?: (nextName: string) => void
  onToggleEnabled?: (nextEnabled: boolean) => void
  onSave: (
    nextCode: string,
    options?: { enabled?: boolean; name?: string },
  ) => void | Promise<void>
}

interface TreeLeafItem {
  id: string
  label: string
  hint?: string
  code: string
  insertMode: "cursor" | "property" | "statement"
}

interface TreeGroup {
  id: string
  label: string
  icon: "system" | "ext" | "context" | "ops"
  children: Array<{
    id: string
    label: string
    items: TreeLeafItem[]
  }>
}

const TEMPLATE_CATEGORIES: readonly OfficialDevScriptCategory[] = [
  "入门基础",
  "图表与数据",
  "交互与网络",
  "3D 孪生",
]

export const TRIGGER_CHIPS: ReadonlyArray<{
  id: string
  label: string
  code: string
  mode: "statement" | "property"
}> = [
  {
    id: "trig-ready",
    label: "组件加载 (ready)",
    mode: "property",
    code: `ready = function(self)\n  console.log("组件已就绪", self.element.id)\nend,`,
  },
  {
    id: "trig-click",
    label: "点击事件 (click)",
    mode: "statement",
    code: `self.element:add_event_listener("click", function(ev)\n  console.log("组件被点击", ev)\nend)`,
  },
  {
    id: "trig-data",
    label: "数据变更 (data-changed)",
    mode: "statement",
    code: `self.element:add_event_listener("data-changed", function(_ev)\n  local rows = self.element:read_data_async({ dataFormat = "object" }):await()\n  console.log("数据已更新", #rows)\nend)`,
  },
  {
    id: "trig-prop",
    label: "属性变更",
    mode: "property",
    code: `on_property_changed = function(self, name)\n  console.log("属性已修改", name, self[name])\nend,`,
  },
  {
    id: "trig-update",
    label: "定时逐帧 (update)",
    mode: "property",
    code: `update = function(self, dt)\n  -- 每帧执行（仅在启用状态且 ready 后触发）\nend,`,
  },
  {
    id: "trig-msg",
    label: "外部消息 (message)",
    mode: "statement",
    code: `self.element:add_event_listener("message", function(ev)\n  console.log("收到外部消息", ev.data)\n  if ev.source then\n    ev.source:post_message({ ack = true }, "*")\n  end\nend)`,
  },
]

export function resolveQuickSnippetInsertMode(
  snippet: Pick<Lua54QuickSnippet, "category" | "code">,
): "cursor" | "property" | "statement" {
  if (snippet.category === "自定义属性") return "property"
  if (
    snippet.code.includes("\n") ||
    /\bself\b/.test(snippet.code) ||
    /\bfetch\s*\(/.test(snippet.code) ||
    /^\s*local\b/.test(snippet.code)
  ) {
    return "statement"
  }
  return "cursor"
}

export function buildScriptEditorTreeGroups(params: {
  extractedProps: ReturnType<typeof extractExtensionCustomPropertyDefs>
  boardElements: readonly ScriptEditorBoardElementRef[]
  sceneNodeIds: readonly string[]
  dataSourceFields: readonly ScriptEditorDataFieldRef[]
  projectParams: readonly ScriptEditorParamRef[]
}): TreeGroup[] {
  const { extractedProps, boardElements, sceneNodeIds, dataSourceFields, projectParams } = params
  const byCategory = (cat: Lua54QuickSnippet["category"]) =>
    LUA54_QUICK_SNIPPETS.filter((s) => s.category === cat).map<TreeLeafItem>((s) => ({
      id: s.id,
      label: s.label,
      hint: s.description,
      code: s.code,
      insertMode: resolveQuickSnippetInsertMode(s),
    }))

  const contextChildren: TreeGroup["children"] = []
  if (extractedProps.length > 0) {
    contextChildren.push({
      id: "ctx-self-props",
      label: `脚本属性 (${extractedProps.length})`,
      items: extractedProps.map((p) => ({
        id: `prop-${p.name}`,
        label: `self.${p.name}`,
        hint: `${p.label} (${p.kind})`,
        code: `self.${p.name}`,
        insertMode: "cursor",
      })),
    })
  }
  if (boardElements.length > 0) {
    contextChildren.push({
      id: "ctx-elements",
      label: `看板组件 (${boardElements.length})`,
      items: boardElements.map((el) => ({
        id: `el-${el.id}`,
        label: el.name || el.id,
        hint: el.kindLabel ? `${el.kindLabel} · ${el.id}` : el.id,
        code: `self.project:get_element_by_id(${JSON.stringify(el.id)})`,
        insertMode: "cursor",
      })),
    })
  }
  if (sceneNodeIds.length > 0) {
    contextChildren.push({
      id: "ctx-nodes3d",
      label: `3D 节点 (${sceneNodeIds.length})`,
      items: sceneNodeIds.map((id) => ({
        id: `n3d-${id}`,
        label: id,
        hint: "插入 twin.get_node 引用",
        code: `twin.get_node(${JSON.stringify(id)})`,
        insertMode: "cursor",
      })),
    })
  }
  if (dataSourceFields.length > 0) {
    contextChildren.push({
      id: "ctx-fields",
      label: `数据源字段 (${dataSourceFields.length})`,
      items: dataSourceFields.map((f, idx) => ({
        id: `df-${idx}-${f.token}`,
        label: f.token,
        hint: `数据源: ${f.sourceName}`,
        code: JSON.stringify(f.fieldName),
        insertMode: "cursor",
      })),
    })
  }
  if (projectParams.length > 0) {
    contextChildren.push({
      id: "ctx-vars",
      label: `项目变量 (${projectParams.length})`,
      items: projectParams.map((p) => ({
        id: `var-${p.key}`,
        label: p.key,
        hint: `当前值: ${p.value || '""'}`,
        code: `self.project:get_variable(${JSON.stringify(p.key)})`,
        insertMode: "cursor",
      })),
    })
  }

  return [
    {
      id: "system",
      label: "系统函数",
      icon: "system",
      children: [
        {
          id: "sys-core",
          label: "基础工具",
          items: [
            {
              id: "sys-log",
              label: "调试日志 (console.log)",
              hint: "输出至调试窗 -> 二次开发输出",
              code: `console.log("调试信息", self.element.id)`,
              insertMode: "statement",
            },
            {
              id: "sys-json-enc",
              label: "JSON 序列化 (json.encode)",
              hint: "将 Lua 表转为 JSON 字符串",
              code: `json.encode(data)`,
              insertMode: "cursor",
            },
            {
              id: "sys-json-dec",
              label: "JSON 解析 (json.decode)",
              hint: "将 JSON 字符串解析为 Lua 表",
              code: `local parsed = json.decode(text)`,
              insertMode: "statement",
            },
            {
              id: "sys-paths",
              label: "路径比较 (Paths.equals)",
              hint: "用于 option-changed 判断变更路径",
              code: `Paths.equals(ev.path, "text")`,
              insertMode: "cursor",
            },
            {
              id: "sys-selection-transfer",
              label: "二开触发选中传递 (applySelection / withdrawSelection)",
              hint: "官方 7fqlfz27ffu0 等价 Lua 5.4：请在按钮交互中将「触发二开事件」目标指向挂载本脚本的组件",
              code: `-- 提示：若使用按钮触发本脚本事件，请在按钮「交互 -> 触发二开事件」中将目标指向本组件（或目标菜单组件）\n-- 选中传递组件（例如横向菜单）\nlocal menu = self.element\nmenu:add_event_listener("触发选中", function()\n  menu:apply_selection({ ["姓名"] = "小张" })\nend)\nmenu:add_event_listener("取消选中", function()\n  menu:withdraw_selection()\nend)`,
              insertMode: "statement",
            },
            {
              id: "sys-async",
              label: "异步协程 (async / :await)",
              hint: "挂起等待 Future 完成",
              code: `async(function()\n  local res = fetch("https://example.com"):await()\n  console.log(res.status)\nend)()`,
              insertMode: "statement",
            },
          ],
        },
      ],
    },
    {
      id: "ext",
      label: "扩展能力",
      icon: "ext",
      children: [
        {
          id: "ext-net",
          label: "网络与通信",
          items: byCategory("网络与通信"),
        },
        {
          id: "ext-data",
          label: "数据与 ECharts",
          items: byCategory("数据与图表"),
        },
        {
          id: "ext-3d",
          label: "3D 数字孪生",
          items: byCategory("3D 孪生"),
        },
      ],
    },
    {
      id: "context",
      label: "项目与变量引用",
      icon: "context",
      children:
        contextChildren.length > 0
          ? contextChildren
          : [
              {
                id: "ctx-empty",
                label: "提示",
                items: [
                  {
                    id: "ctx-self-el",
                    label: "当前组件 (self.element)",
                    hint: "引用当前脚本挂载组件",
                    code: `self.element`,
                    insertMode: "cursor",
                  },
                  {
                    id: "ctx-self-proj",
                    label: "当前项目 (self.project)",
                    hint: "引用大屏项目全局对象",
                    code: `self.project`,
                    insertMode: "cursor",
                  },
                ],
              },
            ],
    },
    {
      id: "ops",
      label: "常用读写操作",
      icon: "ops",
      children: [
        {
          id: "ops-rw",
          label: "配置读写",
          items: [
            {
              id: "ops-get-opt",
              label: "读取设置项 (get_option)",
              hint: "读取组件样式或文本配置",
              code: `local val = self.element:get_option("text")`,
              insertMode: "statement",
            },
            {
              id: "ops-set-opt",
              label: "写入设置项 (set_option)",
              hint: "动态更新组件样式或文本",
              code: `self.element:set_option("text", "新内容")`,
              insertMode: "statement",
            },
            ...byCategory("事件与交互"),
          ],
        },
        {
          id: "ops-props",
          label: "声明自定义属性",
          items: byCategory("自定义属性"),
        },
      ],
    },
  ]
}

import {
  DEFAULT_JS_EXTENSION_TEMPLATE,
  detectScriptLanguage,
  validateJsExtensionSyntax,
  type ScriptLanguage,
} from "@/lib/jsExtensionRuntime"

export function detectScriptModeSummary(code: string): {
  modeLabel: string
  warning: string | null
} {
  if (detectScriptLanguage(code) === "js") {
    const hasClass = /\bclass\s+[A-Za-z_$][\w$]*\s+extends\s+Extension\b/.test(code)
    return {
      modeLabel: hasClass ? "ES6 JavaScript Extension" : "JavaScript (ES6) 自定义脚本",
      warning: hasClass ? null : "建议继承 Extension 基类并 export default 导出以接入完整生命周期",
    }
  }
  const masked = maskLuaCommentsAndStrings(code)
  const hasExt = detectLuaExtensionScript(code)
  const hasTick = /\bfunction\s+on_tick\b/.test(masked)
  const hasTelemetry = /\bfunction\s+on_telemetry\b/.test(masked)
  const modeLabel = hasExt
    ? "Extension 组件扩展"
    : hasTelemetry
      ? "IoT 遥测响应脚本"
      : hasTick
        ? "3D 场景 Tick 脚本"
        : "Lua 5.4 自定义脚本"

  if (hasExt && !hasTopLevelLuaReturn(code)) {
    return {
      modeLabel,
      warning: "Extension 脚本末尾需返回模块（如 return Demo 或 return Extension.extend({ ... })）",
    }
  }
  const defs = extractExtensionCustomPropertyDefs(code)
  const hasField = defs.some((d) => d.kind === "field")
  if (hasField && !/\b(?:read_data(?:_async)?|readData(?:Async)?)\b/.test(masked)) {
    return {
      modeLabel,
      warning: "已声明 Field 数据字段，建议配合 :read_data(...) 读取绑定数据",
    }
  }
  return { modeLabel, warning: null }
}

/** 弹窗式二开脚本编辑器：融合树状上下文插入栏、编辑器工具栏、语法校验与实时输出预览。 */
export function ScriptCodeEditorModal(props: ScriptCodeEditorModalProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? (
        <ScriptCodeEditorModalBody
          key={props.scriptKey ?? props.fileName ?? "script-editor"}
          {...props}
        />
      ) : null}
    </Dialog>
  )
}

function ScriptCodeEditorModalBody({
  onOpenChange,
  title,
  fileName,
  initialCode,
  scriptEnabled = true,
  disabled = false,
  sceneNodeIds = [],
  boardElements = [],
  dataSourceFields = [],
  projectParams = [],
  onRename,
  onToggleEnabled,
  onSave,
}: ScriptCodeEditorModalProps) {
  const [draft, setDraft] = useState(initialCode)
  const [nameDraft, setNameDraft] = useState(title)
  const [prevPropTitle, setPrevPropTitle] = useState(title)
  if (prevPropTitle !== title) {
    setPrevPropTitle(title)
    setNameDraft(title)
  }
  const [enabledDraft, setEnabledDraft] = useState(scriptEnabled)
  const [prevPropEnabled, setPrevPropEnabled] = useState(scriptEnabled)
  if (prevPropEnabled !== scriptEnabled) {
    setPrevPropEnabled(scriptEnabled)
    setEnabledDraft(scriptEnabled)
  }
  const [luaValidation, setLuaValidation] = useState<{
    code: string
    error: string | null
  } | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState("")
  const [saveNotice, setSaveNotice] = useState<{
    text: string
    tone: "success" | "warn"
  } | null>(null)
  const saveNoticeTimerRef = useRef<number | null>(null)
  const editorApiRef = useRef<LuaCodeMirrorEditorHandle | null>(null)

  const [configOpen, setConfigOpen] = useState(true)
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const [sidebarSide, setSidebarSide] = useState<"left" | "right">("right")
  const [themeMode, setThemeMode] = useState<"dark" | "light">("dark")
  const [fontSize, setFontSize] = useState<number>(12)
  const [fullscreen, setFullscreen] = useState(false)
  const [treeQuery, setTreeQuery] = useState("")
  const [logsExpanded, setLogsExpanded] = useState(false)
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({
    system: true,
    ext: true,
    context: true,
    ops: true,
  })
  const [recentLogs, setRecentLogs] = useState<DebugLogEntry[]>([])

  useEffect(() => {
    return () => {
      if (saveNoticeTimerRef.current !== null) {
        window.clearTimeout(saveNoticeTimerRef.current)
        saveNoticeTimerRef.current = null
      }
    }
  }, [])

  useEffect(() => {
    const trimmed = draft.trim()
    if (!trimmed) return
    let cancelled = false
    const snapshotCode = draft
    const timer = window.setTimeout(() => {
      if (detectScriptLanguage(snapshotCode) === "js") {
        setLuaValidation({
          code: snapshotCode,
          error: validateJsExtensionSyntax(snapshotCode),
        })
        return
      }
      void validateLua54SyntaxAsync(snapshotCode)
        .then((err) => {
          if (cancelled) return
          setLuaValidation({
            code: snapshotCode,
            error: err ?? validateExtensionScriptSyntax(snapshotCode),
          })
        })
        .catch(() => {
          if (cancelled) return
          setLuaValidation({
            code: snapshotCode,
            error: validateExtensionScriptSyntax(snapshotCode),
          })
        })
    }, 250)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [draft])

  useEffect(() => {
    const onDevLog = (ev: Event) => {
      const detail = (ev as CustomEvent<DebugLogEntry>).detail
      if (!detail || typeof detail.message !== "string") return
      setRecentLogs((prev) => [...prev.slice(-19), detail])
    }
    window.addEventListener("dt:lua-dev-log", onDevLog)
    return () => {
      window.removeEventListener("dt:lua-dev-log", onDevLog)
    }
  }, [])

  const trimmedDraft = draft.trim()
  const checking = Boolean(trimmedDraft) && luaValidation?.code !== draft
  const syntaxError = !trimmedDraft
    ? null
    : luaValidation?.code === draft
      ? luaValidation.error
      : null

  const extractedProps = useMemo(
    () => extractExtensionCustomPropertyDefs(draft),
    [draft],
  )
  const modeSummary = useMemo(() => detectScriptModeSummary(draft), [draft])

  const handleToggleEnabled = useCallback(
    (next: boolean) => {
      if (disabled || saving) return
      setEnabledDraft(next)
      onToggleEnabled?.(next)
    },
    [disabled, onToggleEnabled, saving],
  )

  const saveDraft = useCallback(
    async (closeAfter: boolean, forceEnable = false) => {
      if (disabled || saving) return
      setSaving(true)
      setSaveError("")
      setSaveNotice(null)
      try {
        const trimmedName = nameDraft.trim()
        const effectiveEnabled = forceEnable ? true : enabledDraft
        await onSave(draft, {
          enabled: effectiveEnabled,
          ...(trimmedName ? { name: trimmedName } : {}),
        })
        if (forceEnable && !enabledDraft) {
          setEnabledDraft(true)
        }
        if (closeAfter) {
          onOpenChange(false)
        } else {
          setSaveNotice(
            effectiveEnabled
              ? {
                  text: forceEnable ? "已启用并重新运行" : "已保存并重新运行",
                  tone: "success",
                }
              : {
                  text: "已保存代码（当前脚本已禁用，未执行；请开启「是否启用」后运行）",
                  tone: "warn",
                },
          )
          if (saveNoticeTimerRef.current !== null) {
            window.clearTimeout(saveNoticeTimerRef.current)
          }
          saveNoticeTimerRef.current = window.setTimeout(() => {
            setSaveNotice(null)
            saveNoticeTimerRef.current = null
          }, 3200)
        }
      } catch (reason: unknown) {
        setSaveError(reason instanceof Error ? reason.message : "保存脚本失败")
      } finally {
        setSaving(false)
      }
    },
    [
      disabled,
      draft,
      enabledDraft,
      nameDraft,
      onOpenChange,
      onSave,
      saving,
    ],
  )

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault()
        void saveDraft(false)
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
    }
  }, [saveDraft])

  const insertCodeItem = useCallback(
    (code: string, mode: "cursor" | "property" | "statement") => {
      if (disabled || saving) return
      if (mode === "cursor" && editorApiRef.current) {
        editorApiRef.current.insertText(code)
        return
      }
      setDraft((prev) => insertLuaSnippetSmart(prev, code, mode === "property" ? "property" : "statement"))
    },
    [disabled, saving],
  )

  const treeGroups = useMemo<TreeGroup[]>(
    () =>
      buildScriptEditorTreeGroups({
        extractedProps,
        boardElements,
        sceneNodeIds,
        dataSourceFields,
        projectParams,
      }),
    [boardElements, dataSourceFields, extractedProps, projectParams, sceneNodeIds],
  )

  const normalizedTreeQuery = treeQuery.trim().toLocaleLowerCase()
  const filteredTreeGroups = useMemo(() => {
    if (!normalizedTreeQuery) return treeGroups
    return treeGroups
      .map((group) => {
        const nextChildren = group.children
          .map((sub) => ({
            ...sub,
            items: sub.items.filter(
              (item) =>
                item.label.toLocaleLowerCase().includes(normalizedTreeQuery) ||
                (item.hint?.toLocaleLowerCase().includes(normalizedTreeQuery) ?? false),
            ),
          }))
          .filter((sub) => sub.items.length > 0)
        return { ...group, children: nextChildren }
      })
      .filter((group) => group.children.length > 0)
  }, [normalizedTreeQuery, treeGroups])

  const renderGroupIcon = (kind: TreeGroup["icon"], open: boolean) => {
    if (kind === "context") return <Variable className="size-3.5 text-sky-400" aria-hidden="true" />
    if (kind === "ops") return <Braces className="size-3.5 text-amber-400" aria-hidden="true" />
    if (kind === "ext") return <Database className="size-3.5 text-emerald-400" aria-hidden="true" />
    return open ? (
      <FolderOpen className="size-3.5 text-primary" aria-hidden="true" />
    ) : (
      <Folder className="size-3.5 text-primary" aria-hidden="true" />
    )
  }

  const sidebarPanel = sidebarOpen ? (
    <aside
      aria-label="Lua 5.4 函数与变量树"
      className="flex h-full min-h-0 w-64 shrink-0 flex-col overflow-hidden rounded-[2px] border border-border bg-card text-[11px]"
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5">
        <Search className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        <Input
          value={treeQuery}
          onChange={(e) => setTreeQuery(e.target.value)}
          placeholder="搜索函数 / 组件 / 字段..."
          aria-label="搜索树状函数与引用"
          className="h-6 min-w-0 flex-1 border-0 bg-transparent px-1 text-[11px] shadow-none focus-visible:ring-0"
        />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {filteredTreeGroups.length === 0 ? (
          <div className="py-6 text-center text-[11px] text-muted-foreground">
            未找到匹配的函数或引用
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {filteredTreeGroups.map((group) => {
              const isOpen = Boolean(normalizedTreeQuery) || expandedGroups[group.id] !== false
              return (
                <div key={group.id} className="flex flex-col">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() =>
                      setExpandedGroups((prev) => ({ ...prev, [group.id]: !isOpen }))
                    }
                    className="flex items-center gap-1 rounded-[2px] px-1.5 py-1 text-left font-medium text-foreground hover:bg-secondary/60"
                  >
                    {isOpen ? (
                      <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
                    )}
                    {renderGroupIcon(group.icon, isOpen)}
                    <span className="truncate">{group.label}</span>
                  </button>
                  {isOpen ? (
                    <div className="ml-3 flex flex-col gap-1 border-l border-border/60 pl-2 pt-0.5">
                      {group.children.map((sub) => (
                        <div key={sub.id} className="flex flex-col gap-0.5">
                          <span className="px-1 text-[10px] font-medium text-muted-foreground">
                            {sub.label}
                          </span>
                          {sub.items.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              disabled={disabled || saving}
                              title={item.hint || item.code}
                              onClick={() => insertCodeItem(item.code, item.insertMode)}
                              className="flex items-start gap-1.5 rounded-[2px] px-1.5 py-1 text-left transition-colors hover:bg-primary/15 hover:text-foreground disabled:opacity-50"
                            >
                              <FileCode2
                                className="mt-0.5 size-3 shrink-0 text-muted-foreground"
                                aria-hidden="true"
                              />
                              <span className="flex min-w-0 flex-1 flex-col">
                                <span className="truncate text-[11px] text-foreground">
                                  {item.label}
                                </span>
                                {item.hint ? (
                                  <span className="truncate text-[10px] text-muted-foreground">
                                    {item.hint}
                                  </span>
                                ) : null}
                              </span>
                            </button>
                          ))}
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </aside>
  ) : null

  const activeScriptLang: ScriptLanguage = detectScriptLanguage(draft)
  const handleSwitchScriptLang = (targetLang: ScriptLanguage) => {
    if (disabled || saving || targetLang === activeScriptLang) return
    if (targetLang === "js") {
      setDraft(DEFAULT_JS_EXTENSION_TEMPLATE)
    } else {
      setDraft(
        OFFICIAL_LUA54_SCRIPT_TEMPLATES[0]?.code ??
          "-- @lang: lua54\nlocal M = {}\nfunction M:mounted() end\nreturn M\n",
      )
    }
  }
  const latestLog = recentLogs.length > 0 ? recentLogs[recentLogs.length - 1] : null

  return (
    <DialogContent
      className={cn(
        "flex flex-col gap-2 overflow-hidden p-4",
        fullscreen
          ? "h-[94vh] w-[96vw] max-w-none sm:max-w-[96vw]"
          : "h-[min(86vh,760px)] w-[min(94vw,1120px)] max-w-none sm:max-w-[min(94vw,1120px)]",
      )}
    >
      <DialogHeader className="shrink-0 gap-1">
        <div className="flex min-w-0 flex-nowrap items-center justify-between gap-2 pr-7">
          <div className="flex min-w-0 flex-nowrap items-center gap-2 overflow-hidden">
            <div className="flex shrink-0 items-center rounded-[2px] border border-border bg-muted/40 p-0.5 text-[10px]">
              <button
                type="button"
                disabled={disabled || saving}
                onClick={() => handleSwitchScriptLang("lua")}
                className={cn(
                  "rounded-[1px] px-1.5 py-0.5 transition-colors",
                  activeScriptLang === "lua"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                Lua 5.4
              </button>
              <button
                type="button"
                disabled={disabled || saving}
                onClick={() => handleSwitchScriptLang("js")}
                className={cn(
                  "rounded-[1px] px-1.5 py-0.5 transition-colors",
                  activeScriptLang === "js"
                    ? "bg-primary text-primary-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                JS Extension
              </button>
            </div>
            {onRename ? (
              <Input
                value={nameDraft}
                disabled={disabled || saving}
                aria-label="脚本名称"
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={() => {
                  const trimmed = nameDraft.trim()
                  if (trimmed && trimmed !== title) onRename(trimmed)
                }}
                className="h-6 w-44 rounded-[2px] px-1.5 text-xs font-medium"
              />
            ) : (
              <DialogTitle className="text-sm">{title}</DialogTitle>
            )}
            <Badge variant="outline" className="rounded-[2px] px-1.5 py-0 text-[10px]">
              {activeScriptLang === "js" ? "ES6 JS" : "Lua 5.4"}
            </Badge>
            {onToggleEnabled ? (
              <div className="flex items-center gap-1.5 rounded-[2px] border border-border/80 bg-secondary/20 px-1.5 py-0.5">
                <span className="text-[10px] text-muted-foreground">是否启用</span>
                <Switch
                  size="sm"
                  checked={enabledDraft}
                  disabled={disabled || saving}
                  aria-label="脚本是否启用"
                  onCheckedChange={handleToggleEnabled}
                />
              </div>
            ) : null}
            {!enabledDraft ? (
              <Badge
                variant="outline"
                className="rounded-[2px] border-amber-500/50 bg-amber-500/15 px-1.5 py-0 text-[10px] text-amber-300"
              >
                已禁用
              </Badge>
            ) : null}
            {syntaxError ? (
              <Badge
                variant="destructive"
                title={syntaxError}
                className="min-w-[78px] shrink-0 justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-0 text-[10px]"
              >
                <CircleAlert className="size-3 shrink-0" aria-hidden="true" />
                <span>语法异常</span>
              </Badge>
            ) : (
              <Badge
                variant="secondary"
                className="min-w-[78px] shrink-0 justify-center gap-1 whitespace-nowrap rounded-[2px] px-1.5 py-0 text-[10px] text-emerald-300"
              >
                <CheckCircle2 className="size-3 shrink-0" aria-hidden="true" />
                <span>{checking ? "校验中..." : "语法正常"}</span>
              </Badge>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 gap-1 rounded-[2px] px-2 text-[11px] text-sky-400 hover:text-sky-300"
                >
                  <BookOpen className="size-3" aria-hidden="true" />
                  了解 Lua 语法
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80 p-3 text-xs">
                <div className="flex flex-col gap-1.5">
                  <span className="font-medium text-foreground">Lua 5.4 速览</span>
                  <ul className="flex list-disc flex-col gap-1 pl-4 text-[11px] text-muted-foreground">
                    <li>局部变量使用 <code>local x = 1</code>，注释用 <code>--</code></li>
                    <li>数组下标从 <code>1</code> 开始，长度用 <code>#arr</code></li>
                    <li>对象方法用冒号：<code>self.element:set_option(...)</code></li>
                    <li>组件二开固定返回 <code>Extension.extend(&#123; ... &#125;)</code></li>
                    <li>异步请求与数据支持 <code>:await()</code> 或 <code>:and_then(...)</code></li>
                  </ul>
                </div>
              </PopoverContent>
            </Popover>

            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-6 gap-1 rounded-[2px] px-2 text-[11px]"
              onClick={() => {
                window.dispatchEvent(
                  new CustomEvent("dt:open-debug-panel", { detail: { channel: "dev" } }),
                )
              }}
            >
              <Terminal className="size-3" aria-hidden="true" />
              打开调试窗
            </Button>
          </div>
        </div>
        <DialogDescription className="truncate text-xs text-muted-foreground">
          {fileName
            ? `代码文件：${fileName}（Cmd/Ctrl+S 保存并运行，右侧树点击即可在光标处插入）`
            : "内联二开脚本（Cmd/Ctrl+S 即时保存并运行，输入 self. / twin. 触发代码补全）"}
        </DialogDescription>
      </DialogHeader>

      {/* 可折叠配置与触发概览条（单行横向滚动，避免增删属性引起弹窗高度抖动） */}
      <div className="shrink-0 rounded-[2px] border border-border/80 bg-secondary/15">
        <button
          type="button"
          aria-expanded={configOpen}
          onClick={() => setConfigOpen((v) => !v)}
          className="flex h-7 w-full items-center justify-between gap-2 px-2.5 text-left text-[11px] hover:bg-secondary/30"
        >
          <div className="flex min-w-0 flex-nowrap items-center gap-1.5 overflow-hidden">
            {configOpen ? (
              <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            )}
            <span className="shrink-0 whitespace-nowrap font-medium text-foreground">脚本模式与触发配置</span>
            <Badge variant="outline" className="shrink-0 whitespace-nowrap rounded-[2px] px-1.5 py-0 text-[10px]">
              {modeSummary.modeLabel}
            </Badge>
            <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">
              {`已声明 ${extractedProps.length} 个属性`}
            </span>
          </div>
          {modeSummary.warning ? (
            <span title={modeSummary.warning} className="max-w-[42%] shrink truncate text-[10px] text-amber-400">
              {modeSummary.warning}
            </span>
          ) : null}
        </button>

        {configOpen ? (
          <div className="flex flex-col gap-1.5 border-t border-border/60 px-2.5 py-1.5">
            <div className="flex h-6 flex-nowrap items-center gap-1.5 overflow-x-auto">
              <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">快速添加触发：</span>
              {TRIGGER_CHIPS.map((chip) => (
                <Button
                  key={chip.id}
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={disabled || saving}
                  className="h-5 shrink-0 whitespace-nowrap rounded-[2px] px-1.5 text-[10px]"
                  onClick={() => insertCodeItem(chip.code, chip.mode)}
                >
                  {chip.label}
                </Button>
              ))}
            </div>
            <div className="flex h-5 flex-nowrap items-center gap-1 overflow-x-auto">
              <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground">当前属性面板：</span>
              {extractedProps.length > 0 ? (
                extractedProps.map((prop) => (
                  <Badge
                    key={prop.name}
                    variant="secondary"
                    className="shrink-0 whitespace-nowrap rounded-[2px] px-1.5 py-0 text-[10px]"
                  >
                    {`${prop.label} (${prop.kind})`}
                  </Badge>
                ))
              ) : (
                <span className="shrink-0 whitespace-nowrap text-[10px] text-muted-foreground/70">
                  暂无（可在右侧「声明自定义属性」中添加）
                </span>
              )}
            </div>
          </div>
        ) : null}
      </div>

      {/* 编辑器工具栏：单行固定高度，避免换行和按钮切换导致跳动 */}
      <div className="flex h-8 shrink-0 flex-nowrap items-center justify-between gap-2 overflow-x-auto rounded-[2px] border border-border/80 bg-secondary/25 px-2">
        <div className="flex min-w-0 shrink-0 items-center gap-1.5">
          <Sparkles className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
          <Select
            value="__pick__"
            disabled={disabled || saving}
            onValueChange={(tplId) => {
              if (!tplId || tplId === "__pick__") return
              const tpl = OFFICIAL_LUA54_SCRIPT_TEMPLATES.find((t) => t.id === tplId)
              if (tpl) setDraft(tpl.code)
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label="套用官方示例模板"
              className="h-6 min-w-44 max-w-64 rounded-[2px] text-[11px] data-[size=sm]:h-6"
            >
              <SelectValue placeholder="套用山海鲸官方 Lua 示例模板..." />
            </SelectTrigger>
            <SelectContent position="popper">
              <SelectGroup>
                <SelectItem value="__pick__" className="text-xs">
                  套用山海鲸官方 Lua 示例模板...
                </SelectItem>
              </SelectGroup>
              {TEMPLATE_CATEGORIES.map((category) => {
                const items = OFFICIAL_LUA54_SCRIPT_TEMPLATES.filter(
                  (tpl) => (tpl.category ?? "入门基础") === category,
                )
                if (items.length === 0) return null
                return (
                  <SelectGroup key={category}>
                    <SelectLabel className="px-2 py-1 text-[10px] text-muted-foreground">
                      {category}
                    </SelectLabel>
                    {items.map((tpl) => (
                      <SelectItem key={tpl.id} value={tpl.id} className="text-xs">
                        {tpl.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                )
              })}
            </SelectContent>
          </Select>
        </div>

        <div className="flex shrink-0 flex-nowrap items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled || saving}
            aria-label="格式化代码"
            className="h-6 shrink-0 gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px]"
            onClick={() => setDraft((prev) => formatLua54Code(prev))}
          >
            <AlignLeft className="size-3" aria-hidden="true" />
            格式化
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-pressed={themeMode === "light"}
            aria-label={themeMode === "light" ? "切换暗黑主题" : "切换明亮主题"}
            className="h-6 min-w-[54px] shrink-0 gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px]"
            onClick={() => setThemeMode((prev) => (prev === "dark" ? "light" : "dark"))}
          >
            {themeMode === "light" ? (
              <Moon className="size-3" aria-hidden="true" />
            ) : (
              <Sun className="size-3" aria-hidden="true" />
            )}
            {themeMode === "light" ? "暗黑" : "明亮"}
          </Button>
          <Select
            value={String(fontSize)}
            onValueChange={(v) => setFontSize(Number(v) || 12)}
          >
            <SelectTrigger
              size="sm"
              aria-label="编辑器字号"
              className="h-6 w-[74px] shrink-0 rounded-[2px] px-1.5 text-[11px] data-[size=sm]:h-6"
            >
              <Type className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectGroup>
                <SelectItem value="11" className="text-xs">11px</SelectItem>
                <SelectItem value="12" className="text-xs">12px</SelectItem>
                <SelectItem value="13" className="text-xs">13px</SelectItem>
                <SelectItem value="14" className="text-xs">14px</SelectItem>
              </SelectGroup>
            </SelectContent>
          </Select>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-label="切换侧栏位置"
            title={sidebarSide === "right" ? "切换至左侧显示" : "切换至右侧显示"}
            className="h-6 min-w-[74px] shrink-0 gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px]"
            onClick={() => {
              if (!sidebarOpen) {
                setSidebarOpen(true)
              } else {
                setSidebarSide((prev) => (prev === "right" ? "left" : "right"))
              }
            }}
          >
            {sidebarSide === "right" ? (
              <PanelLeft className="size-3" aria-hidden="true" />
            ) : (
              <PanelRight className="size-3" aria-hidden="true" />
            )}
            {sidebarSide === "right" ? "左侧显示" : "右侧显示"}
          </Button>
          <Button
            type="button"
            variant={sidebarOpen ? "secondary" : "ghost"}
            size="xs"
            aria-pressed={sidebarOpen}
            aria-label="显示或隐藏函数树"
            className="h-6 shrink-0 whitespace-nowrap rounded-[2px] px-1.5 text-[11px]"
            onClick={() => setSidebarOpen((v) => !v)}
          >
            函数树
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            aria-pressed={fullscreen}
            aria-label={fullscreen ? "退出全屏" : "全屏编辑"}
            className="h-6 min-w-[54px] shrink-0 gap-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px]"
            onClick={() => setFullscreen((v) => !v)}
          >
            {fullscreen ? (
              <Minimize2 className="size-3" aria-hidden="true" />
            ) : (
              <Maximize2 className="size-3" aria-hidden="true" />
            )}
            {fullscreen ? "还原" : "全屏"}
          </Button>
        </div>
      </div>

      {/* 主编辑区 + 可切换左右的函数/引用树（占满弹窗剩余固定空间，内部滚动不撑开窗口） */}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1 gap-2.5 overflow-hidden",
          sidebarSide === "left" ? "flex-row-reverse" : "flex-row",
        )}
      >
        <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          <LuaCodeMirrorEditor
            value={draft}
            disabled={disabled || saving}
            sceneNodeIds={sceneNodeIds}
            themeMode={themeMode}
            fontSize={fontSize}
            fillHeight
            onChange={setDraft}
            onEditorReady={(api) => {
              editorApiRef.current = api
            }}
          />
        </div>
        {sidebarPanel}
      </div>

      {/* 固定高度状态与运行输出条（常驻占位，避免报错、保存提示或日志出现时弹窗跳动） */}
      <div className="shrink-0 overflow-hidden rounded-[2px] border border-border bg-background/80 font-mono text-[11px]">
        <div className="flex h-7 items-center justify-between gap-2 px-2">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            {saveError ? (
              <p role="alert" className="truncate text-destructive" title={saveError}>
                {saveError}
              </p>
            ) : syntaxError ? (
              <output className="block truncate text-destructive" title={syntaxError}>
                {syntaxError}
              </output>
            ) : saveNotice ? (
              <output
                className={cn(
                  "block truncate font-sans",
                  saveNotice.tone === "warn" ? "text-amber-400" : "text-emerald-400",
                )}
              >
                {saveNotice.text}
              </output>
            ) : latestLog ? (
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="shrink-0 text-[10px] text-muted-foreground tabular-nums">
                  {latestLog.time}
                </span>
                <span
                  className={cn(
                    "truncate",
                    latestLog.level === "error"
                      ? "text-destructive"
                      : latestLog.level === "warn"
                        ? "text-amber-400"
                        : "text-emerald-300",
                  )}
                  title={latestLog.message}
                >
                  {latestLog.message}
                </span>
              </div>
            ) : (
              <span className="truncate font-sans text-[10px] text-muted-foreground">
                暂无运行输出（保存并运行后将在此实时显示二次开发日志）
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5 font-sans text-[10px] text-muted-foreground">
            {recentLogs.length > 0 ? (
              <>
                <button
                  type="button"
                  aria-label="清空预览输出"
                  className="inline-flex items-center gap-0.5 hover:text-foreground"
                  onClick={() => setRecentLogs([])}
                >
                  <Trash2 className="size-2.5" aria-hidden="true" />
                  清空
                </button>
                <button
                  type="button"
                  aria-expanded={logsExpanded}
                  onClick={() => setLogsExpanded((v) => !v)}
                  className="inline-flex items-center gap-0.5 rounded-[2px] border border-border px-1 py-0.5 hover:text-foreground"
                >
                  {logsExpanded ? "收起输出" : `展开输出 (${recentLogs.length})`}
                </button>
              </>
            ) : null}
          </div>
        </div>
        {logsExpanded && recentLogs.length > 0 ? (
          <div
            aria-label="最近运行输出"
            className="flex h-24 flex-col gap-0.5 overflow-y-auto border-t border-border/60 px-2 py-1"
          >
            {recentLogs.slice(-20).map((entry) => (
              <div key={entry.id} className="flex items-start gap-1.5">
                <span className="shrink-0 text-muted-foreground tabular-nums">{entry.time}</span>
                <span
                  className={cn(
                    "min-w-0 break-all",
                    entry.level === "error"
                      ? "text-destructive"
                      : entry.level === "warn"
                        ? "text-amber-400"
                        : "text-emerald-300",
                  )}
                >
                  {entry.message}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </div>

      <DialogFooter className="shrink-0 flex-nowrap items-center justify-between gap-2 px-4 py-2.5 sm:justify-between">
        <div className="min-w-0 truncate text-[11px] text-amber-400">
          {!enabledDraft ? "当前脚本已禁用，保存后不会执行；开启「是否启用」即可运行" : null}
        </div>
        <div className="flex shrink-0 flex-nowrap items-center justify-end gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={saving}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          {!enabledDraft && onToggleEnabled ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={disabled || saving}
              onClick={() => {
                void saveDraft(false, true)
              }}
            >
              <Play className="size-3" aria-hidden="true" />
              启用并运行
            </Button>
          ) : null}
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={disabled || saving}
            title={
              enabledDraft
                ? "保存代码并立即重新运行"
                : "仅保存代码（当前脚本已禁用，不会执行）"
            }
            onClick={() => {
              void saveDraft(false)
            }}
          >
            <Play className="size-3" aria-hidden="true" />
            {enabledDraft ? "保存并运行" : "保存（已禁用）"}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={disabled || saving}
            onClick={() => {
              void saveDraft(true)
            }}
          >
            {saving ? "保存中..." : "保存"}
          </Button>
        </div>
      </DialogFooter>
    </DialogContent>
  )
}
