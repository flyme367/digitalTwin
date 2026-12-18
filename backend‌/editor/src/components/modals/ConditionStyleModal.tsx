import { useState } from "react"
import { FunnelPlus, Plus, Trash2 } from "lucide-react"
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
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ColorPickerPopover } from "@/components/inspector/ColorPickerPopover"
import type { DataConditionDef } from "@/lib/api"

export type ColorConditionRuleDraft = {
  id?: string
  mode: "value" | "project"
  op: "=" | "!=" | ">" | ">=" | "<" | "<=" | "between"
  value: string | number
  maxValue?: string | number
  conditionId?: string
  series: number
  color: string
  borderColor?: string
}

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  enabled: boolean
  rules: ColorConditionRuleDraft[]
  dataConditions: DataConditionDef[]
  seriesCount: number
  initialField?: string
  onOpenDataConditionsModal?: () => void
  onSave: (enabled: boolean, rules: ColorConditionRuleDraft[]) => void
}

const OP_OPTIONS: readonly (readonly [ColorConditionRuleDraft["op"], string])[] = [
  ["=", "等于 (=)"],
  ["!=", "不等于 (!=)"],
  [">", "大于 (>)"],
  [">=", "大于等于 (>=)"],
  ["<", "小于 (<)"],
  ["<=", "小于等于 (<=)"],
  ["between", "介于区间"],
]

export function ConditionStyleModal(props: Props) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? (
        <ConditionStyleModalBody
          key={`${props.initialField ?? "default"}:${props.enabled ? "1" : "0"}:${props.rules.length}`}
          {...props}
        />
      ) : null}
    </Dialog>
  )
}

function ConditionStyleModalBody({
  onOpenChange,
  enabled,
  rules,
  dataConditions,
  seriesCount,
  initialField,
  onOpenDataConditionsModal,
  onSave,
}: Props) {
  const [draftEnabled, setDraftEnabled] = useState(enabled)
  const [draftRules, setDraftRules] = useState<ColorConditionRuleDraft[]>(() =>
    rules.length > 0 ? rules.map((r) => ({ ...r })) : [],
  )

  function addRule() {
    setDraftEnabled(true)
    setDraftRules((prev) => [
      ...prev,
      {
        id: `cc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        mode: "value",
        op: ">=",
        value: 800,
        maxValue: 1000,
        conditionId: dataConditions[0]?.id ?? "",
        series: -1,
        color: "#ea8146",
        borderColor: "#ffffff",
      },
    ])
  }

  function updateRule(idx: number, patch: Partial<ColorConditionRuleDraft>) {
    setDraftRules((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)))
  }

  return (
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>条件样式设置{initialField ? ` · ${initialField}` : ""}</DialogTitle>
          <DialogDescription>
            根据数值阈值或项目级「数据条件」动态覆盖系列图形颜色与边框颜色。
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between rounded-[2px] border border-border bg-card px-3 py-2 text-xs">
          <span>启用条件样式</span>
          <div className="flex items-center gap-2">
            {onOpenDataConditionsModal && (
              <Button type="button" variant="outline" size="xs" onClick={onOpenDataConditionsModal}>
                管理数据条件
              </Button>
            )}
            <Switch
              size="sm"
              checked={draftEnabled}
              aria-label="启用条件样式"
              onCheckedChange={setDraftEnabled}
            />
          </div>
        </div>

        <div className="flex max-h-[360px] flex-col gap-2 overflow-y-auto pr-1">
          {draftRules.length === 0 ? (
            <div className="rounded-[2px] border border-dashed border-border py-8 text-center text-xs text-muted-foreground">
              暂无条件样式规则，请点击下方「添加条件样式规则」
            </div>
          ) : (
            draftRules.map((rule, idx) => (
              <div
                key={rule.id ?? idx}
                className="flex flex-col gap-2 rounded-[2px] border border-border bg-card p-2.5 text-xs"
              >
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">规则 {idx + 1}</span>
                  <Select
                    value={rule.mode}
                    onValueChange={(mode) => updateRule(idx, { mode: mode as "value" | "project" })}
                  >
                    <SelectTrigger size="sm" className="h-7 w-32 rounded-[2px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" className="z-[56] border border-[#383b42] bg-[#24262b] text-[#e5e7eb] shadow-[0_8px_24px_rgba(0,0,0,0.65)]">
                      <SelectGroup>
                        <SelectItem value="value" className="text-xs">按当前值判断</SelectItem>
                        <SelectItem value="project" className="text-xs">引用数据条件</SelectItem>
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  <Select
                    value={String(rule.series)}
                    onValueChange={(val) => updateRule(idx, { series: Number(val) })}
                  >
                    <SelectTrigger size="sm" className="h-7 w-28 rounded-[2px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" className="z-[56] border border-[#383b42] bg-[#24262b] text-[#e5e7eb] shadow-[0_8px_24px_rgba(0,0,0,0.65)]">
                      <SelectGroup>
                        <SelectItem value="-1" className="text-xs">全部系列</SelectItem>
                        {Array.from({ length: Math.max(1, seriesCount) }, (_, i) => (
                          <SelectItem key={i} value={String(i)} className="text-xs">
                            系列 {i + 1}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    className="ml-auto text-muted-foreground hover:text-destructive"
                    aria-label={`删除规则 ${idx + 1}`}
                    onClick={() => setDraftRules((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 aria-hidden="true" />
                  </Button>
                </div>

                {rule.mode === "project" ? (() => {
                  const matchedCond = dataConditions.find((cond) => cond.id === rule.conditionId)
                  const isDangling = Boolean(rule.conditionId && !matchedCond)
                  return (
                    <div className="flex flex-col gap-1">
                      <div className="flex items-center gap-2">
                        <span className="w-16 shrink-0 text-muted-foreground">数据条件</span>
                        <Select
                          value={matchedCond ? rule.conditionId : ""}
                          onValueChange={(conditionId) => updateRule(idx, { conditionId })}
                        >
                          <SelectTrigger size="sm" className="h-7 flex-1 rounded-[2px] text-xs">
                            <SelectValue placeholder="请选择条件" />
                          </SelectTrigger>
                          <SelectContent position="popper" className="z-[56] border border-[#383b42] bg-[#24262b] text-[#e5e7eb] shadow-[0_8px_24px_rgba(0,0,0,0.65)]">
                            <SelectGroup>
                              {dataConditions.length === 0 ? (
                                <SelectItem value="__empty__" disabled className="text-xs">
                                  暂无全局数据条件
                                </SelectItem>
                              ) : (
                                dataConditions.map((cond) => (
                                  <SelectItem key={cond.id} value={cond.id} className="text-xs">
                                    {cond.name}
                                  </SelectItem>
                                ))
                              )}
                            </SelectGroup>
                          </SelectContent>
                        </Select>
                        {onOpenDataConditionsModal ? (
                          <button
                            type="button"
                            title="添加数据条件"
                            aria-label="条件样式打开数据条件管理"
                            onClick={onOpenDataConditionsModal}
                            className="inline-flex size-7 shrink-0 items-center justify-center rounded-[2px] text-[#b8bcc4] transition-colors hover:bg-[#2d3036] hover:text-[#389eff]"
                          >
                            <FunnelPlus className="size-3.5" aria-hidden="true" />
                          </button>
                        ) : null}
                      </div>
                      {isDangling ? (
                        <span className="pl-[72px] text-[11px] text-amber-400">
                          原引用的数据条件已失效或删除，请重新选择
                        </span>
                      ) : null}
                    </div>
                  )
                })() : (
                  <div className="flex items-center gap-2">
                    <span className="w-16 shrink-0 text-muted-foreground">条件比较</span>
                    <Select
                      value={rule.op}
                      onValueChange={(op) => updateRule(idx, { op: op as ColorConditionRuleDraft["op"] })}
                    >
                      <SelectTrigger size="sm" className="h-7 w-32 rounded-[2px] text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent position="popper" className="z-[56] border border-[#383b42] bg-[#24262b] text-[#e5e7eb] shadow-[0_8px_24px_rgba(0,0,0,0.65)]">
                        <SelectGroup>
                          {OP_OPTIONS.map(([val, label]) => (
                            <SelectItem key={val} value={val} className="text-xs">
                              {label}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      </SelectContent>
                    </Select>
                    <Input
                      value={String(rule.value ?? "")}
                      placeholder="阈值"
                      className="h-7 flex-1 rounded-[2px] px-2 text-xs"
                      onChange={(e) => updateRule(idx, { value: e.target.value })}
                    />
                    {rule.op === "between" && (
                      <Input
                        value={String(rule.maxValue ?? "")}
                        placeholder="上限"
                        className="h-7 flex-1 rounded-[2px] px-2 text-xs"
                        onChange={(e) => updateRule(idx, { maxValue: e.target.value })}
                      />
                    )}
                  </div>
                )}

                <div className="flex items-center gap-4">
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">填充颜色</span>
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          aria-label={`规则${idx + 1}填充颜色`}
                          className="h-6 w-8 rounded-[2px] border border-input"
                          style={{ backgroundColor: rule.color || "#ea8146" }}
                        />
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-auto p-2.5">
                        <ColorPickerPopover
                          value={rule.color || "#ea8146"}
                          onChange={(color) => updateRule(idx, { color })}
                        />
                      </PopoverContent>
                    </Popover>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-muted-foreground">边框颜色</span>
                    <Popover>
                      <PopoverTrigger asChild>
                        <button
                          type="button"
                          aria-label={`规则${idx + 1}边框颜色`}
                          className="h-6 w-8 rounded-[2px] border border-input"
                          style={{ backgroundColor: rule.borderColor || "transparent" }}
                        />
                      </PopoverTrigger>
                      <PopoverContent align="start" className="w-auto p-2.5">
                        <ColorPickerPopover
                          value={rule.borderColor || "#ffffff"}
                          onChange={(borderColor) => updateRule(idx, { borderColor })}
                        />
                      </PopoverContent>
                    </Popover>
                  </div>
                </div>
              </div>
            ))
          )}
        </div>

        <Button type="button" variant="outline" size="sm" className="border-dashed" onClick={addRule}>
          <Plus className="size-3.5" aria-hidden="true" />
          添加条件样式规则
        </Button>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            onClick={() => {
              onSave(draftEnabled, draftRules)
              onOpenChange(false)
            }}
          >
            确定
          </Button>
        </DialogFooter>
      </DialogContent>
  )
}
