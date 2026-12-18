import { useEffect, useRef, useState } from "react"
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

export type PropertyAnimConfig = {
  enabled: boolean
  durationMs: number
  delayMs: number
  easing: "linear" | "easeIn" | "easeOut" | "easeInOut"
  loop: boolean
  from: string
  to: string
}

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  fieldKey: string
  fieldLabel: string
  value?: PropertyAnimConfig
  onSave: (config: PropertyAnimConfig) => void
  onReset?: () => void
}

const DEFAULT_ANIM: PropertyAnimConfig = {
  enabled: true,
  durationMs: 600,
  delayMs: 0,
  easing: "easeInOut",
  loop: false,
  from: "",
  to: "",
}

function resolveAnimDurationDraft(raw: string, curValue: number): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return null
  const clamped = Math.min(60000, Math.max(0, Math.trunc(parsed)))
  return clamped !== curValue ? clamped : null
}

function AnimDurationInput({
  value,
  ariaLabel,
  onCommit,
}: {
  value: number
  ariaLabel: string
  onCommit: (next: number) => void
}) {
  const safeValue = Number.isFinite(value) ? value : 0
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const latestRef = useRef({ value: safeValue, onCommit })
  const committedRef = useRef(false)

  useEffect(() => {
    latestRef.current = { value: safeValue, onCommit }
  })

  const commit = () => {
    if (committedRef.current) return
    const pending = draftRef.current
    if (pending === null) return
    committedRef.current = true
    draftRef.current = null
    setDraft(null)
    const next = resolveAnimDurationDraft(pending, latestRef.current.value)
    if (next !== null) latestRef.current.onCommit(next)
  }

  useEffect(() => {
    return () => {
      if (!committedRef.current && draftRef.current !== null) {
        const pending = draftRef.current
        draftRef.current = null
        const next = resolveAnimDurationDraft(pending, latestRef.current.value)
        if (next !== null) latestRef.current.onCommit(next)
      }
    }
  }, [])

  return (
    <Input
      type="number"
      step={1}
      min={0}
      max={60000}
      aria-label={ariaLabel}
      value={draft ?? String(safeValue)}
      className="h-7 rounded-[2px] px-2 text-xs"
      onChange={(e) => {
        const text = e.target.value
        committedRef.current = false
        draftRef.current = text
        setDraft(text)
        const trimmed = text.trim()
        if (!trimmed) return
        const parsed = Number(trimmed)
        if (Number.isFinite(parsed) && Number.isInteger(parsed) && parsed >= 0 && parsed <= 60000) {
          if (parsed !== safeValue) onCommit(parsed)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commit()
        } else if (e.key === "Escape") {
          committedRef.current = false
          draftRef.current = null
          setDraft(null)
        }
      }}
      onBlur={commit}
    />
  )
}

export function PropertyAnimModal(props: Props) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      {props.open ? (
        <PropertyAnimModalBody
          key={`${props.fieldKey}:${props.value?.enabled ? "1" : "0"}`}
          {...props}
        />
      ) : null}
    </Dialog>
  )
}

function PropertyAnimModalBody({
  onOpenChange,
  fieldKey,
  fieldLabel,
  value,
  onSave,
  onReset,
}: Props) {
  const [draft, setDraft] = useState<PropertyAnimConfig>(() => ({ ...DEFAULT_ANIM, ...value }))

  return (
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>属性动画 · {fieldLabel || fieldKey}</DialogTitle>
          <DialogDescription>
            配置属性「{fieldKey}」的过渡关键帧、缓动曲线与循环方式。
          </DialogDescription>
        </DialogHeader>

        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault()
            onSave({
              ...draft,
              durationMs: Math.min(
                60000,
                Math.max(0, Math.trunc(Number.isFinite(draft.durationMs) ? draft.durationMs : 0)),
              ),
              delayMs: Math.min(
                60000,
                Math.max(0, Math.trunc(Number.isFinite(draft.delayMs) ? draft.delayMs : 0)),
              ),
            })
            onOpenChange(false)
          }}
        >
        <div className="flex flex-col gap-3 text-xs">
          <div className="flex items-center justify-between rounded-[2px] border border-border bg-card px-3 py-2">
            <span>启用属性动画</span>
            <Switch
              size="sm"
              checked={draft.enabled}
              aria-label="启用属性动画"
              onCheckedChange={(enabled) => setDraft((d) => ({ ...d, enabled }))}
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground">起始值 (from)</span>
              <Input
                value={draft.from}
                placeholder="自动当前值"
                className="h-7 rounded-[2px] px-2 text-xs"
                onChange={(e) => setDraft((d) => ({ ...d, from: e.target.value }))}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground">目标值 (to)</span>
              <Input
                value={draft.to}
                placeholder="目标值"
                className="h-7 rounded-[2px] px-2 text-xs"
                onChange={(e) => setDraft((d) => ({ ...d, to: e.target.value }))}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground">持续时长 (ms)</span>
              <AnimDurationInput
                value={draft.durationMs}
                ariaLabel="持续时长 (ms)"
                onCommit={(durationMs) => setDraft((d) => ({ ...d, durationMs }))}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-muted-foreground">延迟时长 (ms)</span>
              <AnimDurationInput
                value={draft.delayMs}
                ariaLabel="延迟时长 (ms)"
                onCommit={(delayMs) => setDraft((d) => ({ ...d, delayMs }))}
              />
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-muted-foreground">缓动曲线</span>
            <Select
              value={draft.easing}
              onValueChange={(easing) => setDraft((d) => ({ ...d, easing: easing as PropertyAnimConfig["easing"] }))}
            >
              <SelectTrigger size="sm" className="h-7 w-44 rounded-[2px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper">
                <SelectGroup>
                  <SelectItem value="linear" className="text-xs">线性 (linear)</SelectItem>
                  <SelectItem value="easeIn" className="text-xs">缓入 (easeIn)</SelectItem>
                  <SelectItem value="easeOut" className="text-xs">缓出 (easeOut)</SelectItem>
                  <SelectItem value="easeInOut" className="text-xs">缓入缓出 (easeInOut)</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-muted-foreground">循环播放</span>
            <Switch
              size="sm"
              checked={draft.loop}
              aria-label="循环播放"
              onCheckedChange={(loop) => setDraft((d) => ({ ...d, loop }))}
            />
          </div>
        </div>

        <DialogFooter>
          {onReset && (
            <Button
              type="button"
              variant="ghost"
              className="mr-auto"
              onClick={() => {
                onReset()
                onOpenChange(false)
              }}
            >
              移除动画
            </Button>
          )}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="submit">
            确定
          </Button>
        </DialogFooter>
        </form>
      </DialogContent>
  )
}
