import { useId, useMemo, useState } from "react"
import { FunnelPlus, Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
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
import { HelpTip } from "@/components/inspector/primitives"
import { ShanhaibiStateCopyIcon } from "@/components/inspector/StateMenuPopover"
import type { DataConditionDef, DataSourceDef } from "@/lib/api"
import {
  SHANHAIBI_CONDITION_FIELD_OPERATORS,
  SHANHAIBI_CURRENT_CONDITION_FIELD_TOOLTIP,
  nextCopiedStateName,
  nextUniqueStateName,
  type StateConfigEntry,
} from "@/lib/componentStates"
import type { EditorStateItem } from "@/lib/editorTypes"
import { cn } from "@/lib/utils"

export type StateManagerCommitPayload = {
  states: EditorStateItem[]
  activeStateId: string
  stateConfigs: Record<string, StateConfigEntry>
  copiedFromByNewId: Map<string, string>
}

export type StateManagerModalProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  scope: "component" | "board"
  states: readonly EditorStateItem[]
  activeStateId: string
  initialSelectedStateId?: string
  startWithNewState?: boolean
  stateConfigs: Readonly<Record<string, StateConfigEntry>>
  boardStates?: readonly EditorStateItem[]
  projectDataConditions: readonly DataConditionDef[]
  dataSources?: readonly DataSourceDef[]
  conditionFieldOptions?: { configuredFields: string[]; tableFields: string[] }
  /** 运行态/编辑态实时命中的状态 ID（Opt Cat 3 可观测性徽标） */
  liveMatchedStateId?: string
  /** 各状态当前实时条件布尔命中表 */
  liveConditionHits?: Readonly<Record<string, boolean>>
  disabled?: boolean
  onOpenDataConditionsModal?: () => void
  onCommit: (payload: StateManagerCommitPayload) => void
}

let draftSeq = 0
function nextDraftStateId(): string {
  draftSeq += 1
  return `state-${Date.now().toString(36)}-${draftSeq}`
}

/** 山海鲸 1:1 药丸开关（关闭态圆环 ○ / 开启态蓝条竖线 |） */
function ShanhaibiPillSwitch({
  checked,
  disabled,
  ariaLabel,
  onCheckedChange,
}: {
  checked: boolean
  disabled?: boolean
  ariaLabel: string
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "relative inline-flex h-[16px] w-[30px] shrink-0 items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-40",
        checked
          ? "border-primary bg-[var(--accent-surface)]"
          : "border-input bg-background",
      )}
    >
      <span
        className={cn(
          "inline-flex size-[12px] items-center justify-center rounded-full transition-transform",
          checked
            ? "translate-x-[15px] bg-primary text-white"
            : "translate-x-[1px] border border-input bg-transparent",
        )}
      >
        {checked ? (
          <span className="h-[6px] w-[1.5px] rounded-full bg-white" aria-hidden="true" />
        ) : (
          <span className="size-[4px] rounded-full border border-input" aria-hidden="true" />
        )}
      </span>
    </button>
  )
}

export function StateManagerModal(props: StateManagerModalProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? (
        <StateManagerModalBody
          key={`${props.scope}:${props.initialSelectedStateId ?? props.activeStateId}:${props.startWithNewState ? "new" : "edit"}:${props.states.length}`}
          {...props}
        />
      ) : null}
    </Dialog>
  )
}

function StateManagerModalBody({
  onOpenChange,
  scope,
  states,
  activeStateId,
  initialSelectedStateId,
  startWithNewState = false,
  stateConfigs,
  boardStates = [],
  projectDataConditions,
  dataSources = [],
  conditionFieldOptions = { configuredFields: [], tableFields: [] },
  liveMatchedStateId,
  liveConditionHits,
  disabled = false,
  onOpenDataConditionsModal,
  onCommit,
}: StateManagerModalProps) {
  const nameInputId = useId()
  const fieldInputId = useId()
  const valueInputId = useId()

  const initialSession = useMemo(() => {
    const baseStates = states.map((s) => ({ ...s }))
    const baseConfigs: Record<string, StateConfigEntry> = {}
    for (const [k, v] of Object.entries(stateConfigs)) {
      baseConfigs[k] = { ...v }
    }
    const dirty = new Set<string>()
    let selectedId = initialSelectedStateId ?? activeStateId
    if (startWithNewState) {
      const createdId = nextDraftStateId()
      const createdName = nextUniqueStateName(baseStates, "新建状态")
      baseStates.push({ id: createdId, name: createdName, builtin: false })
      dirty.add(createdId)
      selectedId = createdId
    }
    if (!baseStates.some((s) => s.id === selectedId)) {
      selectedId = baseStates[0]?.id ?? "default"
    }
    return { baseStates, baseConfigs, dirty, selectedId }
  }, [states, stateConfigs, initialSelectedStateId, activeStateId, startWithNewState])

  const [draftStates, setDraftStates] = useState<EditorStateItem[]>(() => initialSession.baseStates)
  const [draftConfigs, setDraftConfigs] = useState<Record<string, StateConfigEntry>>(
    () => initialSession.baseConfigs,
  )
  const [selectedId, setSelectedId] = useState<string>(() => initialSession.selectedId)
  const [dirtyIds, setDirtyIds] = useState<Set<string>>(() => new Set(initialSession.dirty))
  const [copiedFromMap, setCopiedFromMap] = useState<Map<string, string>>(() => new Map())
  const [validationError, setValidationError] = useState<string>("")
  const [customFieldEntry, setCustomFieldEntry] = useState<boolean>(false)

  const activeDraftState =
    draftStates.find((s) => s.id === selectedId) ??
    draftStates[0] ?? { id: "default", name: "默认状态", builtin: true }
  const activeCfg = draftConfigs[activeDraftState.id] ?? {}
  const showAdvanced = Boolean(activeCfg.showAdvanced)
  const useCurrentField = Boolean(
    activeCfg.useCurrentConditionField || activeCfg.autoSwitchMode === "data-field",
  )
  const currentOperator = activeCfg.conditionOperator ?? "eq"
  const operatorNeedsValue = currentOperator !== "empty" && currentOperator !== "notEmpty"

  const allKnownFields = useMemo(() => {
    const set = new Set<string>([
      ...conditionFieldOptions.configuredFields,
      ...conditionFieldOptions.tableFields,
    ])
    return Array.from(set)
  }, [conditionFieldOptions])

  const markDirty = (id: string) => {
    setDirtyIds((prev) => {
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  const updateDraftConfig = (stateId: string, patch: Partial<StateConfigEntry>) => {
    setValidationError("")
    setDraftConfigs((prev) => ({
      ...prev,
      [stateId]: { ...prev[stateId], ...patch },
    }))
    markDirty(stateId)
  }

  const handleAddDraftState = () => {
    const createdId = nextDraftStateId()
    const createdName = nextUniqueStateName(draftStates, "新建状态")
    setDraftStates((prev) => [...prev, { id: createdId, name: createdName, builtin: false }])
    setSelectedId(createdId)
    markDirty(createdId)
    setValidationError("")
  }

  const handleCopyDraftState = (item: EditorStateItem) => {
    const copyId = nextDraftStateId()
    const copyName = nextCopiedStateName(draftStates, item.name)
    setDraftStates((prev) => [...prev, { id: copyId, name: copyName, builtin: false }])
    const srcCfg = draftConfigs[item.id]
    if (srcCfg) {
      setDraftConfigs((prev) => ({ ...prev, [copyId]: { ...srcCfg } }))
    }
    setCopiedFromMap((prev) => {
      const next = new Map(prev)
      next.set(copyId, prev.get(item.id) ?? item.id)
      return next
    })
    setSelectedId(copyId)
    markDirty(copyId)
    setValidationError("")
  }

  const handleRemoveDraftState = (item: EditorStateItem) => {
    if (item.builtin || item.id === "default") return
    const nextList = draftStates.filter((s) => s.id !== item.id)
    setDraftStates(nextList)
    setDraftConfigs((prev) => {
      const next = { ...prev }
      delete next[item.id]
      return next
    })
    if (selectedId === item.id) {
      setSelectedId(nextList[0]?.id ?? "default")
    }
    setValidationError("")
  }

  const handleConfirm = () => {
    const trimmedNames = new Map<string, string>()
    for (const st of draftStates) {
      const trimmed = st.name.trim()
      if (!trimmed) {
        setSelectedId(st.id)
        setValidationError("状态名称不能为空")
        return
      }
      if (trimmedNames.has(trimmed)) {
        setSelectedId(st.id)
        setValidationError(`状态名称「${trimmed}」重复，请修改`)
        return
      }
      trimmedNames.set(trimmed, st.id)
    }
    const normalizedStates = draftStates.map((s) => ({ ...s, name: s.name.trim() }))
    const nextActiveId =
      scope === "component" || startWithNewState || !normalizedStates.some((s) => s.id === activeStateId)
        ? activeDraftState.id
        : activeStateId

    onCommit({
      states: normalizedStates,
      activeStateId: nextActiveId,
      stateConfigs: draftConfigs,
      copiedFromByNewId: copiedFromMap,
    })
    onOpenChange(false)
  }

  const isFieldInKnown =
    !activeCfg.fieldName || allKnownFields.includes(activeCfg.fieldName)

  return (
    <DialogContent
      aria-label={scope === "component" ? "组件状态管理弹窗" : "看板状态管理弹窗"}
      className="flex max-w-[540px] flex-col gap-0 rounded-[4px] border-border bg-popover p-0 text-foreground shadow-[var(--dialog-shadow)] sm:max-w-[540px]"
    >
      {/* 居中标题栏（无重分割线，与图2/官方实拍1:1一致） */}
      <DialogHeader className="px-7 pt-5 pb-3">
        <DialogTitle className="text-center text-[15px] font-normal text-foreground">
          {scope === "component" ? "组件状态" : "看板状态"}
        </DialogTitle>
        <DialogDescription className="sr-only">
          管理状态名称、显示高级设置、跟随看板状态以及满足数据条件时自动切换状态
        </DialogDescription>
      </DialogHeader>

      <div className="flex min-h-[372px] px-7 pt-2 pb-4">
        {/* 左侧状态栏：+ 按钮 + 状态列表（选中态亮蓝 + 未保存橙点 + 悬停复制/删除） */}
        <div className="flex w-[152px] shrink-0 flex-col gap-3 pr-5">
          <button
            type="button"
            disabled={disabled}
            title="添加状态"
            aria-label="弹窗新建状态"
            onClick={handleAddDraftState}
            className="flex h-8 w-full items-center justify-center rounded-[2px] border border-input bg-transparent text-card-foreground transition-colors hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40"
          >
            <Plus className="size-4" aria-hidden="true" />
          </button>

          <div
            role="tablist"
            aria-orientation="vertical"
            aria-label="状态编辑列表"
            className="flex max-h-[320px] flex-col gap-1 overflow-y-auto"
          >
            {draftStates.map((st) => {
              const selected = st.id === activeDraftState.id
              const stBuiltin = Boolean(st.builtin || st.id === "default")
              const isDirty = dirtyIds.has(st.id)

              return (
                <div
                  key={st.id}
                  className={cn(
                    "group flex h-9 shrink-0 items-center justify-between gap-1 rounded-[2px] px-3 text-[13px] transition-colors",
                    selected
                      ? "bg-primary text-white"
                      : "text-card-foreground hover:bg-accent",
                  )}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onClick={() => {
                      setSelectedId(st.id)
                      setValidationError("")
                      setCustomFieldEntry(false)
                    }}
                    className="flex min-w-0 flex-1 items-center text-left focus-visible:outline-none"
                  >
                    <span className="truncate">{st.name || "未命名状态"}</span>
                    {isDirty ? (
                      <span
                        title="未保存的更改"
                        aria-label="未保存标记"
                        className="ml-0.5 -mt-2.5 size-1.5 shrink-0 rounded-full bg-[#f59e0b]"
                      />
                    ) : null}
                  </button>

                  <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                    <button
                      type="button"
                      disabled={disabled}
                      title="复制"
                      aria-label={`弹窗复制${st.name}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        handleCopyDraftState(st)
                      }}
                      className={cn(
                        "inline-flex size-5 items-center justify-center rounded-[2px] transition-colors",
                        selected ? "hover:bg-white/20" : "hover:bg-black/25",
                      )}
                    >
                      <ShanhaibiStateCopyIcon className="size-3" />
                    </button>
                    <button
                      type="button"
                      disabled={disabled || stBuiltin}
                      title="删除状态"
                      aria-label={`弹窗删除${st.name}`}
                      onClick={(e) => {
                        e.stopPropagation()
                        if (!stBuiltin) handleRemoveDraftState(st)
                      }}
                      className={cn(
                        "inline-flex size-5 items-center justify-center rounded-[2px] transition-colors",
                        stBuiltin
                          ? "cursor-not-allowed opacity-35"
                          : selected
                            ? "hover:bg-white/20"
                            : "hover:bg-black/25 hover:text-destructive",
                      )}
                    >
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* 中间细分割线 */}
        <div className="w-px shrink-0 bg-border" aria-hidden="true" />

        {/* 右侧状态配置表单（严格 1:1 对齐图2及官方实拍） */}
        <div className="flex min-w-0 flex-1 flex-col gap-4 pl-6 text-[13px]">
          {/* 状态名称 */}
          <div className="flex flex-col gap-2">
            <label htmlFor={nameInputId} className="text-[13px] text-card-foreground">
              状态名称：
            </label>
            <Input
              id={nameInputId}
              value={activeDraftState.name}
              disabled={disabled}
              maxLength={40}
              placeholder="请填写状态的名称"
              aria-label="弹窗状态名称"
              onChange={(e) => {
                const nextName = e.target.value
                setValidationError("")
                setDraftStates((prev) =>
                  prev.map((s) =>
                    s.id === activeDraftState.id ? { ...s, name: nextName } : s,
                  ),
                )
                markDirty(activeDraftState.id)
              }}
              className="h-9 rounded-[2px] border-input bg-transparent px-3 text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:border-primary"
            />
            {validationError ? (
              <p className="text-[11px] text-destructive">{validationError}</p>
            ) : null}
          </div>

          {/* 显示高级设置（默认状态与自定义状态均支持，与官方实拍一致） */}
          <div className="flex items-center gap-2.5 pt-0.5">
            <span className="text-[13px] text-card-foreground">显示高级设置：</span>
            <ShanhaibiPillSwitch
              checked={showAdvanced}
              disabled={disabled}
              ariaLabel="显示高级设置"
              onCheckedChange={(checked) =>
                updateDraftConfig(activeDraftState.id, { showAdvanced: checked })
              }
            />
          </div>

          {/* 高级设置展开区 */}
          {showAdvanced ? (
            <div className="flex flex-col gap-4 pt-1">
              {/* 跟随看板状态（仅组件状态弹窗显示，看板状态弹窗不显示） */}
              {scope === "component" ? (
                <div className="flex flex-col gap-2">
                  <span className="text-xs text-card-foreground">跟随看板状态：</span>
                  <Select
                    value={activeCfg.followBoardStateId || "__none__"}
                    disabled={disabled}
                    onValueChange={(val) => {
                      const nextBoardSt = val === "__none__" ? "" : val
                      updateDraftConfig(activeDraftState.id, {
                        followBoardStateId: nextBoardSt,
                        ...(nextBoardSt && !useCurrentField && !activeCfg.conditionId
                          ? { autoSwitchMode: "follow-board" }
                          : {}),
                      })
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="跟随看板状态"
                      className="h-8 w-full rounded-[2px] !border-transparent !bg-transparent px-2 text-xs text-card-foreground shadow-none hover:!bg-accent focus-visible:ring-1 focus-visible:ring-ring data-[placeholder]:text-muted-foreground"
                    >
                      <SelectValue placeholder="请选择看板状态" />
                    </SelectTrigger>
                    <SelectContent className="z-[56]">
                      <SelectGroup>
                        <SelectItem value="__none__" className="text-xs text-muted-foreground">
                          请选择看板状态
                        </SelectItem>
                        {boardStates.map((bs) => (
                          <SelectItem key={bs.id} value={bs.id} className="text-xs">
                            {bs.name}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </div>
              ) : null}

              {/* 满足数据条件时切换 */}
              <div className="flex flex-col gap-2.5 pt-1">
                <span className="text-xs text-card-foreground">满足数据条件时切换：</span>

                {/* 使用当前数据条件字段 + 开关 + 问号提示（精确复刻图2红框） */}
                <div className="flex items-center gap-2">
                  <span className="text-xs text-card-foreground">使用当前数据条件字段：</span>
                  <ShanhaibiPillSwitch
                    checked={useCurrentField}
                    disabled={disabled}
                    ariaLabel="使用当前数据条件字段"
                    onCheckedChange={(checked) =>
                      updateDraftConfig(activeDraftState.id, {
                        useCurrentConditionField: checked,
                        autoSwitchMode: checked
                          ? "data-field"
                          : activeCfg.conditionId
                            ? "data-condition"
                            : "follow-board",
                        ...(checked && !activeCfg.conditionOperator
                          ? { conditionOperator: "eq" }
                          : {}),
                      })
                    }
                  />
                  <HelpTip
                    content={SHANHAIBI_CURRENT_CONDITION_FIELD_TOOLTIP}
                    className="text-card-foreground hover:text-foreground"
                  />
                </div>

                {useCurrentField ? (
                  /* 开启「使用当前数据条件字段」：数据源/子表(多Sheet) + 条件字段 + 运算符 + 条件值 (`DEF-BOARD-30`) */
                  <div className="flex flex-col gap-3 pt-0.5">
                    {dataSources.length > 0 ? (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs text-card-foreground">数据表 / Sheet：</span>
                        <Select
                          value={activeCfg.dataSourceId || "$current"}
                          disabled={disabled}
                          onValueChange={(val) =>
                            updateDraftConfig(activeDraftState.id, {
                              dataSourceId: val === "$current" ? undefined : val,
                              autoSwitchMode: "data-field",
                              useCurrentConditionField: true,
                            })
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label="状态条件数据表"
                            className="h-8 rounded-[2px] border-input bg-transparent px-2 text-xs text-card-foreground"
                          >
                            <SelectValue placeholder="当前组件数据" />
                          </SelectTrigger>
                          <SelectContent className="z-[56]">
                            <SelectGroup>
                              <SelectItem value="$current" className="text-xs">
                                当前组件数据
                              </SelectItem>
                              {dataSources.flatMap((ds) => {
                                const tables = Array.isArray(ds.tables) ? ds.tables : []
                                if (tables.length > 1) {
                                  return tables.map((tbl) => (
                                    <SelectItem
                                      key={`${ds.id}:${tbl.id}`}
                                      value={`${ds.id}:${tbl.id}`}
                                      className="text-xs"
                                    >
                                      {ds.name} / {tbl.name || tbl.id}
                                    </SelectItem>
                                  ))
                                }
                                return [
                                  <SelectItem key={ds.id} value={ds.id} className="text-xs">
                                    {ds.name}
                                  </SelectItem>,
                                ]
                              })}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                    <div className="flex flex-col gap-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label htmlFor={fieldInputId} className="text-xs text-card-foreground">
                          条件字段：
                        </label>
                        {liveConditionHits && activeDraftState.id in liveConditionHits ? (
                          <span
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px]",
                              liveConditionHits[activeDraftState.id]
                                ? "bg-emerald-500/15 text-emerald-400"
                                : "bg-muted text-muted-foreground",
                            )}
                          >
                            <span
                              className={cn(
                                "size-1.5 rounded-full",
                                liveConditionHits[activeDraftState.id]
                                  ? "bg-emerald-400"
                                  : "bg-muted-foreground/60",
                              )}
                            />
                            {liveConditionHits[activeDraftState.id] ? "当前命中" : "未命中"}
                            {liveMatchedStateId === activeDraftState.id ? " · 生效中" : ""}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex items-center gap-2.5">
                        {allKnownFields.length > 0 && !customFieldEntry && isFieldInKnown ? (
                          <Select
                            value={activeCfg.fieldName || "__none__"}
                            disabled={disabled}
                            onValueChange={(val) => {
                              if (val === "__custom__") {
                                setCustomFieldEntry(true)
                                return
                              }
                              const nextField = val === "__none__" ? "" : val
                              updateDraftConfig(activeDraftState.id, {
                                fieldName: nextField,
                                autoSwitchMode: "data-field",
                                useCurrentConditionField: true,
                              })
                            }}
                          >
                            <SelectTrigger
                              id={fieldInputId}
                              size="sm"
                              aria-label="条件字段"
                              className="h-8 min-w-0 flex-1 rounded-[2px] !border-transparent !bg-transparent px-2 text-xs text-card-foreground shadow-none hover:!bg-accent"
                            >
                              <SelectValue placeholder="请选择..." />
                            </SelectTrigger>
                            <SelectContent className="z-[56]">
                              <SelectGroup>
                                <SelectItem value="__none__" className="text-xs text-muted-foreground">
                                  请选择...
                                </SelectItem>
                              </SelectGroup>
                              {conditionFieldOptions.configuredFields.length > 0 ? (
                                <SelectGroup>
                                  <SelectLabel className="text-[10px]">
                                    当前数据条件字段
                                  </SelectLabel>
                                  {conditionFieldOptions.configuredFields.map((f) => (
                                    <SelectItem key={`cfg-${f}`} value={f} className="text-xs">
                                      {f}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              ) : null}
                              {conditionFieldOptions.tableFields.length > 0 ? (
                                <SelectGroup>
                                  <SelectLabel className="text-[10px]">
                                    数据源字段
                                  </SelectLabel>
                                  {conditionFieldOptions.tableFields.map((f) => (
                                    <SelectItem key={`tbl-${f}`} value={f} className="text-xs">
                                      {f}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              ) : null}
                              <SelectGroup>
                                <SelectItem value="__custom__" className="text-xs text-primary">
                                  手动输入字段名...
                                </SelectItem>
                              </SelectGroup>
                            </SelectContent>
                          </Select>
                        ) : (
                          <div className="flex min-w-0 flex-1 items-center gap-1">
                            <Input
                              id={fieldInputId}
                              value={activeCfg.fieldName ?? ""}
                              disabled={disabled}
                              placeholder="请选择或输入条件字段"
                              aria-label="条件字段"
                              onChange={(e) =>
                                updateDraftConfig(activeDraftState.id, {
                                  fieldName: e.target.value,
                                  autoSwitchMode: "data-field",
                                  useCurrentConditionField: true,
                                })
                              }
                              className="h-8 min-w-0 flex-1 rounded-[2px] border-input bg-transparent px-2.5 text-xs text-foreground"
                            />
                            {allKnownFields.length > 0 ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => setCustomFieldEntry(false)}
                                className="h-8 shrink-0 px-1.5 text-[11px] text-muted-foreground hover:text-foreground"
                              >
                                列表
                              </Button>
                            ) : null}
                          </div>
                        )}

                        <Select
                          value={currentOperator}
                          disabled={disabled}
                          onValueChange={(op) =>
                            updateDraftConfig(activeDraftState.id, {
                              conditionOperator: op as StateConfigEntry["conditionOperator"],
                              autoSwitchMode: "data-field",
                              useCurrentConditionField: true,
                            })
                          }
                        >
                          <SelectTrigger
                            size="sm"
                            aria-label="条件运算符"
                            className="h-8 w-[108px] shrink-0 rounded-[2px] !border-transparent !bg-transparent px-2 text-xs text-card-foreground shadow-none hover:!bg-accent"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="z-[56]">
                            <SelectGroup>
                              {SHANHAIBI_CONDITION_FIELD_OPERATORS.map((op) => (
                                <SelectItem key={op.value} value={op.value} className="text-xs">
                                  {op.label}
                                </SelectItem>
                              ))}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <label htmlFor={valueInputId} className="text-xs text-card-foreground">
                        条件值：
                      </label>
                      <Input
                        id={valueInputId}
                        value={operatorNeedsValue ? (activeCfg.fieldValue ?? "") : ""}
                        disabled={disabled || !operatorNeedsValue}
                        placeholder={operatorNeedsValue ? "请输入条件值" : "当前运算符无需填写条件值"}
                        aria-label="条件值"
                        onChange={(e) =>
                          updateDraftConfig(activeDraftState.id, {
                            fieldValue: e.target.value,
                            autoSwitchMode: "data-field",
                            useCurrentConditionField: true,
                          })
                        }
                        className="h-9 rounded-[2px] border-input bg-transparent px-3 text-xs text-foreground placeholder:text-muted-foreground focus-visible:border-primary disabled:opacity-40"
                      />
                    </div>
                  </div>
                ) : (
                  /* 关闭「使用当前数据条件字段」：请选择条件 下拉 + 右侧漏斗加号「添加数据条件」（1:1 图1红框 & step_314_shot_1） */
                  <div className="flex items-center gap-2 pt-0.5">
                    <div className="group/cond-sel relative flex min-w-0 flex-1 items-center">
                      <Select
                        value={activeCfg.conditionId ?? ""}
                        disabled={disabled}
                        onValueChange={(val) => {
                          const cid = val === "__none__" ? "" : val
                          const prevIds = Array.isArray(activeCfg.conditionIds)
                            ? activeCfg.conditionIds
                            : activeCfg.conditionId
                              ? [activeCfg.conditionId]
                              : []
                          const nextIds = cid
                            ? prevIds.includes(cid)
                              ? prevIds
                              : [cid, ...prevIds]
                            : prevIds.slice(1)
                          updateDraftConfig(activeDraftState.id, {
                            conditionId: nextIds[0] ?? "",
                            conditionIds: nextIds,
                            autoSwitchMode: nextIds.length > 0 ? "data-condition" : "follow-board",
                          })
                        }}
                      >
                        <SelectTrigger
                          size="sm"
                          aria-label="弹窗选择数据条件"
                          className="h-8 min-w-0 flex-1 rounded-[2px] !border-transparent !bg-transparent px-2 text-xs text-card-foreground shadow-none hover:!bg-accent focus-visible:ring-1 focus-visible:ring-ring data-[placeholder]:text-muted-foreground"
                        >
                          <SelectValue placeholder="请选择条件" />
                        </SelectTrigger>
                        <SelectContent
                          position="popper"
                          className="z-[56] border border-border bg-secondary text-foreground shadow-md"
                        >
                          <SelectGroup>
                            {projectDataConditions.length === 0 ? (
                              <SelectItem value="__empty__" disabled className="text-xs text-muted-foreground">
                                无
                              </SelectItem>
                            ) : (
                              projectDataConditions.map((c) => (
                                <SelectItem key={c.id} value={c.id} className="text-xs">
                                  {c.name}
                                </SelectItem>
                              ))
                            )}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                      {activeCfg.conditionId && !disabled ? (
                        <button
                          type="button"
                          title="清空条件"
                          aria-label="清空所选数据条件"
                          onClick={(e) => {
                            e.stopPropagation()
                            updateDraftConfig(activeDraftState.id, {
                              conditionId: "",
                              conditionIds: [],
                              autoSwitchMode: activeCfg.followBoardStateId ? "follow-board" : undefined,
                            })
                          }}
                          className="absolute right-7 inline-flex size-4 items-center justify-center rounded-full bg-muted text-card-foreground opacity-0 transition-opacity group-hover/cond-sel:opacity-100 hover:bg-accent hover:text-foreground"
                        >
                          <X className="size-2.5" aria-hidden="true" />
                        </button>
                      ) : null}
                    </div>

                    <button
                      type="button"
                      disabled={disabled}
                      title="添加数据条件"
                      aria-label="弹窗打开数据条件管理"
                      onClick={() => onOpenDataConditionsModal?.()}
                      className="inline-flex size-8 shrink-0 items-center justify-center rounded-[2px] text-card-foreground transition-colors hover:bg-accent hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-40"
                    >
                      <FunnelPlus className="size-4" aria-hidden="true" />
                    </button>
                  </div>
                )}
                {!activeCfg.useCurrentConditionField && (() => {
                  const selectedIds =
                    Array.isArray(activeCfg.conditionIds) && activeCfg.conditionIds.length > 0
                      ? activeCfg.conditionIds
                      : activeCfg.conditionId
                        ? [activeCfg.conditionId]
                        : []
                  if (selectedIds.length === 0) return null
                  return (
                    <div className="flex flex-wrap gap-1 pt-1" aria-label="已选数据条件列表">
                      {selectedIds.map((cid) => {
                        const condName = projectDataConditions.find((c) => c.id === cid)?.name ?? cid
                        return (
                          <span
                            key={cid}
                            className="inline-flex items-center gap-1 rounded-[2px] border border-border bg-secondary px-1.5 py-0.5 text-[11px] text-foreground"
                          >
                            <span className="max-w-[140px] truncate">{condName}</span>
                            {!disabled ? (
                              <button
                                type="button"
                                aria-label={`移除数据条件 ${condName}`}
                                onClick={() => {
                                  const nextIds = selectedIds.filter((id) => id !== cid)
                                  updateDraftConfig(activeDraftState.id, {
                                    conditionId: nextIds[0] ?? "",
                                    conditionIds: nextIds,
                                    autoSwitchMode: nextIds.length > 0
                                      ? "data-condition"
                                      : activeCfg.followBoardStateId
                                        ? "follow-board"
                                        : undefined,
                                  })
                                }}
                                className="inline-flex size-3.5 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                              >
                                <X className="size-2.5" aria-hidden="true" />
                              </button>
                            ) : null}
                          </span>
                        )
                      })}
                    </div>
                  )
                })()}
              </div>
            </div>
          ) : null}
        </div>
      </div>

      {/* 底部右对齐蓝色「确定」按钮（与图2完全一致） */}
      <div className="flex items-center justify-end px-7 pt-2 pb-6">
        <Button
          type="button"
          size="sm"
          disabled={disabled}
          onClick={handleConfirm}
          className="h-8 rounded-[2px] bg-primary px-5 text-xs font-normal text-white hover:bg-primary/90"
        >
          确定
        </Button>
      </div>
    </DialogContent>
  )
}
