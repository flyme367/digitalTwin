import { useCallback, useMemo, useState } from "react"
import {
  ArrowUpDown,
  Check,
  ChevronDown,
  Code2,
  Copy,
  Crosshair,
  Eye,
  EyeOff,
  GitBranch,
  Maximize2,
  Minimize2,
  MousePointerClick,
  Play,
  Plus,
  Search,
  Trash2,
  Zap,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { FormulaVariableInput } from "@/components/inspector/FormulaVariableInput"
import { ObjectTargetPicker } from "@/components/inspector/ObjectTargetPicker"
import { isObjectEffect, isVisibilityAction, resolveInteractionTarget, type TargetCatalog } from "@/lib/twinTargets"
import { getLayerComponentStates } from "@/lib/componentStates"
import type { DataConditionDef, DataSourceDef, ProjectParamItem } from "@/lib/api"
import type {
  EditableLayer,
  EditorStateItem,
  InteractionExecutionOrder,
  InteractionRule,
} from "@/lib/editorTypes"
import { cn } from "@/lib/utils"

export type InteractionBatchTriggerOption = {
  value: string
  label: string
}

export type InteractionBatchActionGroup = {
  group: string
  items: readonly { value: string; label: string }[]
}

export type InteractionBatchModalProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  rules: readonly InteractionRule[]
  triggerOptions: readonly InteractionBatchTriggerOption[]
  actionGroups: readonly InteractionBatchActionGroup[]
  targetLayers: readonly EditableLayer[]
  objectTargets?: TargetCatalog
  currentLayer: EditableLayer | null
  boardName: string
  boardStates: readonly EditorStateItem[]
  boards?: readonly { id: string; name: string }[]
  dataConditions?: readonly DataConditionDef[]
  projectParams?: readonly ProjectParamItem[]
  dataSources?: readonly DataSourceDef[]
  disabled?: boolean
  onPlayRule?: (rule: InteractionRule) => void
  onCommit: (nextRules: InteractionRule[]) => void
}

let batchRuleSeq = 0
function nextBatchRuleId(): string {
  batchRuleSeq += 1
  return `rule-${Date.now().toString(36)}-${batchRuleSeq}`
}

export function InteractionBatchModal(props: InteractionBatchModalProps) {
  const [fullscreen, setFullscreen] = useState(false)
  return (
    <Dialog
      open={props.open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setFullscreen(false)
        props.onOpenChange(nextOpen)
      }}
    >
      {props.open ? (
        <DialogContent
          aria-label="交互设置批量管理弹窗"
          overlayClassName="z-[54]"
          className={cn(
            "z-[55] flex flex-col gap-0 overflow-hidden rounded-[4px] border-border bg-popover p-0 text-foreground shadow-[var(--dialog-shadow)]",
            fullscreen
              ? "h-[94vh] max-h-[94vh] w-[96vw] max-w-[96vw] sm:max-w-[96vw]"
              : "h-[78vh] max-h-[78vh] max-w-4xl sm:max-w-4xl",
          )}
        >
          <DialogHeader className="relative border-b border-border px-5 py-3">
            <DialogTitle className="text-center text-sm font-medium text-foreground">
              交互设置
            </DialogTitle>
            <DialogDescription className="sr-only">
              按触发事件分组批量管理交互动作、切换状态、排序、禁用、播放测试与调用代码示例
            </DialogDescription>
            <button
              type="button"
              title={fullscreen ? "还原窗口" : "全屏编辑"}
              aria-label="切换交互设置全屏"
              onClick={() => setFullscreen((v) => !v)}
              className="absolute top-2 right-10 inline-flex size-7 items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              {fullscreen ? (
                <Minimize2 className="size-3.5" aria-hidden="true" />
              ) : (
                <Maximize2 className="size-3.5" aria-hidden="true" />
              )}
            </button>
          </DialogHeader>
          <InteractionBatchModalBody
            key={`ib-${props.rules.length}-${props.currentLayer?.id ?? "board"}`}
            {...props}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}

function InteractionBatchModalBody({
  onOpenChange,
  rules,
  triggerOptions,
  actionGroups,
  targetLayers,
  objectTargets,
  currentLayer,
  boardName,
  boardStates,
  boards = [],
  dataConditions = [],
  projectParams = [],
  dataSources,
  disabled = false,
  onPlayRule,
  onCommit,
}: InteractionBatchModalProps) {
  const [draftRules, setDraftRules] = useState<InteractionRule[]>(() =>
    rules.map((r) => ({ ...r })),
  )
  const [extraGroups, setExtraGroups] = useState<string[]>(() => {
    const existing = Array.from(new Set(rules.map((r) => r.trigger).filter(Boolean)))
    return existing.length > 0 ? existing : [triggerOptions[0]?.value ?? "click"]
  })
  const [activeTrigger, setActiveTrigger] = useState<string>(
    () => rules[0]?.trigger ?? triggerOptions[0]?.value ?? "click",
  )
  const [searchKeyword, setSearchKeyword] = useState("")
  const [showCodeSnippet, setShowCodeSnippet] = useState(false)
  const [copiedSnippet, setCopiedSnippet] = useState(false)

  const triggerLabelMap = useMemo(() => {
    const map = new Map<string, string>()
    for (const opt of triggerOptions) map.set(opt.value, opt.label)
    return map
  }, [triggerOptions])

  const groupKeys = useMemo(() => {
    const set = new Set<string>(extraGroups)
    for (const r of draftRules) {
      if (r.trigger) set.add(r.trigger)
    }
    return Array.from(set)
  }, [extraGroups, draftRules])

  const currentTrigger = groupKeys.includes(activeTrigger)
    ? activeTrigger
    : (groupKeys[0] ?? triggerOptions[0]?.value ?? "click")

  const groupRules = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase()
    return draftRules.filter((r) => {
      if (r.trigger !== currentTrigger) return false
      if (!kw) return true
      return (
        (r.name ?? "").toLowerCase().includes(kw) ||
        r.action.toLowerCase().includes(kw) ||
        r.target.toLowerCase().includes(kw) ||
        objectTargets?.resolve(r.target)?.label.toLowerCase().includes(kw)
      )
    })
  }, [draftRules, currentTrigger, searchKeyword, objectTargets])

  const invalidCount = objectTargets
    ? draftRules.filter(rule => rule.enabled && resolveInteractionTarget(objectTargets, rule) === undefined).length
    : 0

  const resolveStatesForTarget = useCallback((target: string): EditorStateItem[] => {
    if (target === "__board__") {
      return boardStates.length > 0
        ? [...boardStates]
        : [{ id: "default", name: "默认状态", builtin: true }]
    }
    const targetLayer =
      target === "__self__" || !target
        ? currentLayer
        : targetLayers.find((l) => l.id === target) ?? null
    if (!targetLayer) {
      return boardStates.length > 0
        ? [...boardStates]
        : [{ id: "default", name: "默认状态", builtin: true }]
    }
    const compStates = getLayerComponentStates(targetLayer)
    return compStates.length > 0
      ? compStates
      : [{ id: "default", name: "默认状态", builtin: true }]
  }, [boardStates, currentLayer, targetLayers])

  const createRuleForTrigger = (trigger: string): InteractionRule => {
    const defaultTarget = currentLayer ? "__self__" : "__board__"
    const targetStates = resolveStatesForTarget(defaultTarget)
    const preferredState =
      targetStates.find((s) => s.id !== "default")?.id ?? targetStates[0]?.id ?? "default"
    return {
      id: nextBatchRuleId(),
      name: "",
      enabled: true,
      trigger,
      action: "switch-state",
      target: defaultTarget,
      targetStateId: preferredState,
      order: "parallel",
      delayMs: 0,
    }
  }

  const handleAddGroup = (triggerValue: string) => {
    if (!extraGroups.includes(triggerValue)) {
      setExtraGroups((prev) => [...prev, triggerValue])
    }
    setActiveTrigger(triggerValue)
    if (!draftRules.some((r) => r.trigger === triggerValue)) {
      setDraftRules((prev) => [...prev, createRuleForTrigger(triggerValue)])
    }
  }

  const handleAddRule = () => {
    setDraftRules((prev) => [...prev, createRuleForTrigger(currentTrigger)])
  }

  const updateRule = (id: string, patch: Partial<InteractionRule>) => {
    setDraftRules((prev) =>
      prev.map((r) => (r.id === id ? { ...r, ...patch } : r)),
    )
  }

  const moveRuleInGroup = (ruleId: string) => {
    setDraftRules((prev) => {
      const sameGroupIndices = prev
        .map((r, idx) => (r.trigger === currentTrigger ? idx : -1))
        .filter((idx) => idx >= 0)
      if (sameGroupIndices.length < 2) return prev
      const posInGroup = sameGroupIndices.findIndex((idx) => prev[idx]?.id === ruleId)
      if (posInGroup < 0) return prev
      const swapWithGroupPos = posInGroup > 0 ? posInGroup - 1 : sameGroupIndices.length - 1
      const a = sameGroupIndices[posInGroup]!
      const b = sameGroupIndices[swapWithGroupPos]!
      const next = [...prev]
      ;[next[a], next[b]] = [next[b]!, next[a]!]
      return next
    })
  }

  const codeExampleText = useMemo(() => {
    const targetId = currentLayer?.id ?? "board"
    const triggerName = triggerLabelMap.get(currentTrigger) ?? currentTrigger
    const first = groupRules[0]
    if (first?.action === "switch-state") {
      const targetStates = resolveStatesForTarget(first.target)
      const stName =
        targetStates.find((s) => s.id === first.targetStateId)?.name ??
        first.targetStateId ??
        "默认状态"
      return `-- 触发「${triggerName}」交互组 Lua 5.4 示例代码\nExtension.switch_state(${JSON.stringify(stName)}, ${JSON.stringify(targetId)})`
    }
    return `-- 触发「${triggerName}」交互组 Lua 5.4 示例代码\nlocal widget = self.project:get_element_by_id(${JSON.stringify(targetId)})\nif widget then widget:emit(${JSON.stringify(currentTrigger)}, { source = "dev" }) end`
  }, [currentLayer, currentTrigger, groupRules, resolveStatesForTarget, triggerLabelMap])

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 左侧：+ 添加交互组 + 触发事件分组列表 */}
        <div className="flex w-[196px] shrink-0 flex-col border-r border-border bg-background">
          <div className="p-3">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={disabled}
                  className="flex h-8 w-full items-center justify-between rounded-[2px] border border-primary bg-transparent px-3 text-xs text-foreground transition-colors hover:bg-primary/15 disabled:opacity-40"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Plus className="size-3.5" aria-hidden="true" />
                    <span>添加交互组</span>
                  </span>
                  <span className="inline-flex items-center border-l border-[var(--accent-border)] pl-2">
                    <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  </span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="z-[70] w-[172px]">
                {triggerOptions.map((opt) => (
                  <DropdownMenuItem
                    key={opt.value}
                    className="text-xs"
                    onSelect={() => handleAddGroup(opt.value)}
                  >
                    {opt.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          <div className="flex flex-1 flex-col gap-0.5 overflow-y-auto px-1.5 pb-3">
            {groupKeys.map((trg) => {
              const count = draftRules.filter((r) => r.trigger === trg).length
              const active = trg === currentTrigger
              return (
                <button
                  key={trg}
                  type="button"
                  onClick={() => setActiveTrigger(trg)}
                  className={cn(
                    "flex h-9 items-center justify-between rounded-[2px] px-3 text-xs transition-colors",
                    active
                      ? "bg-[var(--accent-surface)] text-primary"
                      : "text-card-foreground hover:bg-accent",
                  )}
                >
                  <span className="inline-flex min-w-0 items-center gap-2">
                    {trg === "click" || trg === "dblclick" ? (
                      <MousePointerClick className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <Zap className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className="truncate">{triggerLabelMap.get(trg) ?? trg}</span>
                  </span>
                  <span className="tabular-nums text-[11px]">{count}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* 右侧：工具栏 + 交互卡片列表 */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-popover">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-3">
            <div className="relative w-[156px]">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={searchKeyword}
                onChange={(e) => setSearchKeyword(e.target.value)}
                placeholder="输入交互名"
                aria-label="搜索交互名称"
                className="h-8 rounded-[2px] border-border bg-secondary pl-8 text-xs text-foreground"
              />
            </div>

            <Button
              type="button"
              size="sm"
              disabled={disabled}
              onClick={handleAddRule}
              className="h-8 rounded-[2px] bg-primary px-3.5 text-xs font-normal text-white hover:bg-primary/90"
            >
              <Plus className="mr-1 size-3.5" aria-hidden="true" />
              添加交互
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowCodeSnippet((v) => !v)}
              className={cn(
                "h-8 rounded-[2px] border-border bg-secondary px-3 text-xs font-normal text-card-foreground hover:bg-accent",
                showCodeSnippet && "border-primary text-primary",
              )}
            >
              <Code2 className="mr-1.5 size-3.5" aria-hidden="true" />
              调用代码示例
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={groupRules.filter((r) => r.enabled).length === 0}
              onClick={() => {
                for (const rule of groupRules) {
                  if (rule.enabled) onPlayRule?.(rule)
                }
              }}
              className="h-8 rounded-[2px] border-border bg-secondary px-3 text-xs font-normal text-card-foreground hover:bg-accent"
            >
              <Play className="mr-1.5 size-3.5" aria-hidden="true" />
              播放交互
            </Button>

            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => {
                setDraftRules((prev) => prev.filter((r) => r.trigger !== currentTrigger))
                setExtraGroups((prev) => prev.filter((g) => g !== currentTrigger))
              }}
              className="h-8 rounded-[2px] border-border bg-secondary px-3 text-xs font-normal text-card-foreground hover:bg-accent hover:text-destructive"
            >
              <Trash2 className="mr-1.5 size-3.5" aria-hidden="true" />
              删除交互组
            </Button>
          </div>

          {showCodeSnippet ? (
            <div className="border-b border-border bg-background px-4 py-2.5">
              <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-foreground">
                <span>二次开发调用代码示例</span>
                <button
                  type="button"
                  onClick={() => {
                    if (typeof navigator !== "undefined" && navigator.clipboard) {
                      void navigator.clipboard.writeText(codeExampleText)
                    }
                    setCopiedSnippet(true)
                    setTimeout(() => setCopiedSnippet(false), 1500)
                  }}
                  className="inline-flex items-center gap-1 text-primary hover:underline"
                >
                  {copiedSnippet ? <Check className="size-3" /> : <Copy className="size-3" />}
                  <span>{copiedSnippet ? "已复制" : "复制代码"}</span>
                </button>
              </div>
              <pre className="overflow-x-auto rounded-[2px] border border-border bg-background p-2 font-mono text-[11px] leading-relaxed text-primary">
                {codeExampleText}
              </pre>
            </div>
          ) : null}

          <div className="flex flex-1 flex-col gap-3 overflow-y-auto p-4">
            {groupRules.length === 0 ? (
              <div className="flex flex-1 items-center justify-center rounded-[4px] border border-dashed border-border py-12 text-xs text-muted-foreground">
                当前交互组暂无动作，请点击上方「+ 添加交互」
              </div>
            ) : (
              groupRules.map((rule) => {
                const targetStates = resolveStatesForTarget(rule.target)
                return (
                  <div
                    key={rule.id}
                    className={cn(
                      "flex flex-col rounded-[4px] border border-border bg-secondary transition-opacity",
                      !rule.enabled && "opacity-55",
                    )}
                  >
                    {/* 卡片头部：图标 | 交互名称 | 排序 / 播放 / 复制 / 禁用 / 删除 */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-2">
                      <div className="flex min-w-[180px] flex-1 items-center gap-2">
                        <GitBranch
                          className="size-3.5 shrink-0 text-muted-foreground"
                          aria-hidden="true"
                        />
                        <span className="h-3.5 w-px bg-muted" aria-hidden="true" />
                        <Input
                          value={rule.name ?? ""}
                          disabled={disabled}
                          placeholder="交互名称"
                          aria-label="交互名称"
                          onChange={(e) => updateRule(rule.id, { name: e.target.value })}
                          className="h-7 max-w-[240px] rounded-[2px] border-0 bg-background px-2 text-xs text-foreground"
                        />
                      </div>

                      <div className="flex items-center gap-2.5 text-[11px] text-card-foreground">
                        <button
                          type="button"
                          disabled={disabled || groupRules.length < 2}
                          onClick={() => moveRuleInGroup(rule.id)}
                          className="inline-flex items-center gap-1 hover:text-foreground disabled:opacity-40"
                        >
                          <ArrowUpDown className="size-3" aria-hidden="true" />
                          <span>排序</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onPlayRule?.(rule)}
                          className="inline-flex items-center gap-1 hover:text-foreground"
                        >
                          <Play className="size-3" aria-hidden="true" />
                          <span>播放</span>
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            const cloned: InteractionRule = {
                              ...rule,
                              id: nextBatchRuleId(),
                              name: rule.name ? `${rule.name} 副本` : "",
                            }
                            setDraftRules((prev) => [...prev, cloned])
                          }}
                          className="inline-flex items-center gap-1 hover:text-foreground disabled:opacity-40"
                        >
                          <Copy className="size-3" aria-hidden="true" />
                          <span>复制</span>
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => updateRule(rule.id, { enabled: !rule.enabled })}
                          className="inline-flex items-center gap-1 hover:text-foreground disabled:opacity-40"
                        >
                          {rule.enabled ? (
                            <EyeOff className="size-3" aria-hidden="true" />
                          ) : (
                            <Eye className="size-3" aria-hidden="true" />
                          )}
                          <span>{rule.enabled ? "禁用" : "启用"}</span>
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() =>
                            setDraftRules((prev) => prev.filter((item) => item.id !== rule.id))
                          }
                          className="inline-flex items-center gap-1 hover:text-destructive disabled:opacity-40"
                        >
                          <Trash2 className="size-3" aria-hidden="true" />
                          <span>删除</span>
                        </button>
                      </div>
                    </div>

                    {/* 卡片主体 5 列行内表单：触发事件 | 选择动作 | 目标组件 | 状态/参数 | 顺序 */}
                    <div className="grid grid-cols-5 gap-2.5 px-3 py-3 text-xs">
                      <div className="flex flex-col gap-1.5">
                        <span className="text-[11px] text-muted-foreground">触发事件</span>
                        <Select
                          value={rule.trigger}
                          disabled={disabled}
                          onValueChange={(nextTrigger) =>
                            updateRule(rule.id, { trigger: nextTrigger })
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label="批量触发事件"
                            className="h-7 rounded-[2px] border-input bg-background text-xs"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="z-[70]">
                            <SelectGroup>
                              {triggerOptions.map((opt) => (
                                <SelectItem key={opt.value} value={opt.value} className="text-xs">
                                  {opt.label}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="text-[11px] text-muted-foreground">选择动作</span>
                        <Select
                          value={rule.action}
                          disabled={disabled}
                          onValueChange={(nextAction) => {
                            const patch: Partial<InteractionRule> = { action: nextAction }
                            if (nextAction === "switch-state") {
                              const sts = resolveStatesForTarget(rule.target)
                              patch.targetStateId =
                                sts.find((s) => s.id !== "default")?.id ?? sts[0]?.id ?? "default"
                            }
                            updateRule(rule.id, patch)
                          }}
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label="批量选择动作"
                            className="h-7 rounded-[2px] border-input bg-background text-xs"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="z-[70]">
                            {actionGroups.map((grp) => (
                              <SelectGroup key={grp.group}>
                                <SelectLabel className="text-[10px]">{grp.group}</SelectLabel>
                                {grp.items.map((item) => (
                                  <SelectItem key={item.value} value={item.value} className="text-xs">
                                    {item.label}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                          <span>目标组件</span>
                          <Crosshair className="size-3" aria-hidden="true" />
                        </span>
                        {objectTargets && (isVisibilityAction(rule.action) || isObjectEffect(rule.action) ||
                          (rule.action === "control-popup" && !objectTargets.local)) ? (
                          <ObjectTargetPicker ariaLabel="批量目标对象" catalog={objectTargets}
                            action={rule.action} target={rule.target} disabled={disabled}
                            self={Boolean(currentLayer || rule.target === "__self__")}
                            onChange={target => updateRule(rule.id, { target })} />
                        ) : rule.action === "navigate-board" ? (
                          <Select
                            value={rule.target || boards[0]?.id || ""}
                            disabled={disabled}
                            onValueChange={(val) => updateRule(rule.id, { target: val })}
                          >
                            <SelectTrigger
                              size="sm"
                              aria-label="批量目标看板"
                              className="h-7 rounded-[2px] border-input bg-background text-xs"
                            >
                              <SelectValue placeholder="请选择看板" />
                            </SelectTrigger>
                            <SelectContent className="z-[70]">
                              <SelectGroup>
                                {boards.map((b) => (
                                  <SelectItem key={b.id} value={b.id} className="text-xs">
                                    {b.name}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        ) : (
                          <Select
                            value={rule.target || (currentLayer ? "__self__" : "__board__")}
                            disabled={disabled}
                            onValueChange={(nextTarget) => {
                              const nextStates = resolveStatesForTarget(nextTarget)
                              updateRule(rule.id, {
                                target: nextTarget,
                                ...(rule.action === "switch-state"
                                  ? {
                                      targetStateId:
                                        nextStates.some((s) => s.id === rule.targetStateId)
                                          ? rule.targetStateId
                                          : (nextStates[0]?.id ?? "default"),
                                    }
                                  : {}),
                              })
                            }}
                          >
                            <SelectTrigger
                              size="sm"
                              aria-label="批量目标组件"
                              className="h-7 rounded-[2px] border-input bg-background text-xs"
                            >
                              <SelectValue placeholder="请选择..." />
                            </SelectTrigger>
                            <SelectContent className="z-[70]">
                              <SelectGroup>
                                {currentLayer ? (
                                  <SelectItem value="__self__" className="text-xs">
                                    当前组件
                                  </SelectItem>
                                ) : null}
                                <SelectItem value="__board__" className="text-xs">
                                  {boardName}
                                </SelectItem>
                                {targetLayers.map((layer) => (
                                  <SelectItem key={layer.id} value={layer.id} className="text-xs">
                                    {layer.name ?? layer.id}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        )}
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="text-[11px] text-muted-foreground">
                          {rule.action === "switch-state"
                            ? "状态"
                            : rule.action === "open-url"
                              ? "链接地址"
                              : "参数"}
                        </span>
                        {rule.action === "switch-state" ? (
                          <Select
                            value={rule.targetStateId || targetStates[0]?.id || "default"}
                            disabled={disabled}
                            onValueChange={(val) => updateRule(rule.id, { targetStateId: val })}
                          >
                            <SelectTrigger
                              size="sm"
                              aria-label="批量目标状态"
                              className="h-7 rounded-[2px] border-input bg-background text-xs"
                            >
                              <SelectValue placeholder="请选择状态" />
                            </SelectTrigger>
                            <SelectContent className="z-[70]">
                              <SelectGroup>
                                {targetStates.map((st) => (
                                  <SelectItem key={st.id} value={st.id} className="text-xs">
                                    {st.name}
                                  </SelectItem>
                                ))}
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        ) : rule.action === "emit-event" || rule.action === "trigger-dev-event" ? (
                          <Input
                            value={rule.eventName ?? ""}
                            disabled={disabled}
                            placeholder="事件名称"
                            aria-label="批量动作参数"
                            onChange={(e) => updateRule(rule.id, { eventName: e.target.value })}
                            className="h-7 rounded-[2px] border-input bg-background px-2 text-xs"
                          />
                        ) : (
                          <FormulaVariableInput
                            value={rule.actionPayload ?? ""}
                            disabled={disabled}
                            placeholder={rule.action === "open-url" ? "https://... 或 {:param}" : "静态值或 {:payload.*} / {:param}"}
                            ariaLabel="批量动作参数"
                            layer={currentLayer}
                            projectParams={projectParams}
                            dataSources={dataSources}
                            onChange={(nextValue) => updateRule(rule.id, { actionPayload: nextValue })}
                            className="h-7 rounded-[2px] border-input bg-background px-2 text-xs"
                          />
                        )}
                      </div>

                      <div className="flex flex-col gap-1.5">
                        <span className="text-[11px] text-muted-foreground">顺序</span>
                        <Select
                          value={rule.order ?? "parallel"}
                          disabled={disabled}
                          onValueChange={(val) =>
                            updateRule(rule.id, { order: val as InteractionExecutionOrder })
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label="批量执行顺序"
                            className="h-7 rounded-[2px] border-input bg-background text-xs"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="z-[70]">
                            <SelectGroup>
                              <SelectItem value="parallel" className="text-xs">
                                与上一动作同时
                              </SelectItem>
                              <SelectItem value="sequential" className="text-xs">
                                在上一动作之后
                              </SelectItem>
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    {/* 扩展行：延迟执行 (delayMs) 与数据条件绑定 (dataConditionId) (`DEF-BOARD-33`) */}
                    <div className="flex flex-wrap items-center gap-3 border-t border-border/50 px-3 py-2 text-xs">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-muted-foreground">延迟 (ms)</span>
                        <Input
                          type="number"
                          min={0}
                          max={60000}
                          step={50}
                          value={Number.isFinite(rule.delayMs) ? rule.delayMs : 0}
                          disabled={disabled}
                          aria-label="批量延迟毫秒"
                          onChange={(e) => {
                            const next = Number(e.target.value)
                            updateRule(rule.id, {
                              delayMs: Number.isFinite(next) ? Math.max(0, Math.min(60000, Math.round(next))) : 0,
                            })
                          }}
                          className="h-6 w-24 rounded-[2px] border-input bg-background px-2 text-xs"
                        />
                      </div>
                      {rule.trigger === "data-condition" ? (
                        <div className="flex min-w-[200px] flex-1 items-center gap-1.5">
                          <span className="shrink-0 text-[11px] text-muted-foreground">数据条件</span>
                          {dataConditions.length > 0 ? (
                            <Select
                              value={rule.dataConditionId || "__none__"}
                              disabled={disabled}
                              onValueChange={(val) =>
                                updateRule(rule.id, {
                                  dataConditionId: val === "__none__" ? undefined : val,
                                })
                              }
                            >
                              <SelectTrigger
                                size="sm"
                                aria-label="批量数据条件"
                                className="h-6 min-w-0 flex-1 rounded-[2px] border-input bg-background text-xs"
                              >
                                <SelectValue placeholder="请选择数据条件..." />
                              </SelectTrigger>
                              <SelectContent className="z-[70]">
                                <SelectGroup>
                                  <SelectItem value="__none__" className="text-xs text-muted-foreground">
                                    未绑定条件
                                  </SelectItem>
                                  {dataConditions.map((cond) => (
                                    <SelectItem key={cond.id} value={cond.id} className="text-xs">
                                      {cond.name || cond.id}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              </SelectContent>
                            </Select>
                          ) : (
                            <Input
                              value={rule.dataConditionId ?? ""}
                              disabled={disabled}
                              placeholder="输入数据条件 ID"
                              aria-label="批量数据条件 ID"
                              onChange={(e) =>
                                updateRule(rule.id, { dataConditionId: e.target.value.trim() || undefined })
                              }
                              className="h-6 min-w-0 flex-1 rounded-[2px] border-input bg-background px-2 text-xs"
                            />
                          )}
                        </div>
                      ) : null}
                    </div>
                  </div>
                )
              })
            )}
          </div>
        </div>
      </div>

      {invalidCount > 0 && <div role="alert" className="px-5 text-xs text-destructive">
        {invalidCount} 条动作的目标无效，请重新选择或停用。
      </div>}
      {/* 底部：取消 / 确认 */}
      <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-background px-5 py-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => onOpenChange(false)}
          className="h-8 rounded-[2px] border-input bg-secondary px-5 text-xs font-normal text-foreground hover:bg-accent"
        >
          取消
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={disabled || invalidCount > 0}
          onClick={() => {
            onCommit(draftRules.map(rule => {
              const target = objectTargets && resolveInteractionTarget(objectTargets, rule)
              return target && target !== rule.target ? { ...rule, target } : rule
            }))
            onOpenChange(false)
          }}
          className="h-8 rounded-[2px] bg-primary px-5 text-xs font-normal text-white hover:bg-primary/90"
        >
          确认
        </Button>
      </footer>
    </div>
  )
}
