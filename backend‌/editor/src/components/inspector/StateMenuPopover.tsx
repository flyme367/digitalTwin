import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { AlertTriangle, Check, ChevronDown, Plus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import type { StateConfigEntry } from "@/lib/componentStates"
import type { EditorStateItem } from "@/lib/editorTypes"
import { cn } from "@/lib/utils"

/** 山海鲸 1:1 编辑状态图标（方框内斜向铅笔） */
export function ShanhaibiStateEditIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <path
        d="M8.5 2.5H3.5C2.95 2.5 2.5 2.95 2.5 3.5V12.5C2.5 13.05 2.95 13.5 3.5 13.5H12.5C13.05 13.5 13.5 13.05 13.5 12.5V7.5"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12.35 2.15C12.74 1.76 13.37 1.76 13.76 2.15C14.15 2.54 14.15 3.17 13.76 3.56L7.9 9.42L6 9.95L6.53 8.05L12.35 2.15Z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** 山海鲸 1:1 固定弹窗到边栏图标（双卡片带左上弹出箭头） */
export function ShanhaibiPinSidebarIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <rect
        x="2.25"
        y="2.25"
        width="8.5"
        height="8.5"
        rx="1.25"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M5.5 13.25H12.25C12.8 13.25 13.25 12.8 13.25 12.25V5.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8.25 8.25L4.75 4.75M4.75 4.75H7.5M4.75 4.75V7.5"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** 山海鲸 1:1 复制状态图标（双叠方框） */
export function ShanhaibiStateCopyIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <rect
        x="5.25"
        y="5.25"
        width="8"
        height="8"
        rx="1.1"
        stroke="currentColor"
        strokeWidth="1.2"
      />
      <path
        d="M10.75 5.25V3.75C10.75 3.2 10.3 2.75 9.75 2.75H3.75C3.2 2.75 2.75 3.2 2.75 3.75V9.75C2.75 10.3 3.2 10.75 3.75 10.75H5.25"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** 山海鲸 1:1 删除状态垃圾桶图标 */
export function ShanhaibiStateTrashIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <path
        d="M2.5 4.25H13.5M6 4.25V2.75C6 2.47 6.22 2.25 6.5 2.25H9.5C9.78 2.25 10 2.47 10 2.75V4.25M4 4.25L4.65 12.75C4.7 13.17 5.05 13.5 5.47 13.5H10.53C10.95 13.5 11.3 13.17 11.35 12.75L12 4.25"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M6.75 6.75V10.75M9.25 6.75V10.75"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

export type StateMenuPopoverProps = {
  scope: "component" | "board"
  targetLabel?: string
  states: readonly EditorStateItem[]
  activeStateId: string
  stateConfigs?: Readonly<Record<string, StateConfigEntry>>
  boardStates?: readonly EditorStateItem[]
  disabled?: boolean
  open: boolean
  onOpenChange: (open: boolean) => void
  pinned: boolean
  onPinnedChange: (pinned: boolean) => void
  onSelectState: (stateId: string) => void
  onRequestCreateState: () => void
  onRequestEditState: (stateId: string) => void
  onDuplicateState: (item: EditorStateItem) => void
  onDeleteState: (stateId: string) => void
}

function summarizeStateRuleTooltip(
  item: EditorStateItem,
  cfg: StateConfigEntry | undefined,
  boardStates: readonly EditorStateItem[],
): string {
  if (!cfg) return item.name
  const parts: string[] = [item.name]
  if (cfg.followBoardStateId) {
    const bs = boardStates.find((b) => b.id === cfg.followBoardStateId)
    if (bs) parts.push(`跟随看板状态: ${bs.name}`)
  }
  if (cfg.useCurrentConditionField && cfg.fieldName) {
    parts.push(`条件字段: ${cfg.fieldName} ${cfg.conditionOperator ?? "eq"} ${cfg.fieldValue ?? ""}`)
  } else if (cfg.conditionId) {
    parts.push("已绑定数据条件自动切换")
  }
  return parts.join(" · ")
}

type StateListPanelBodyProps = {
  states: readonly EditorStateItem[]
  activeStateId: string
  stateConfigs?: Readonly<Record<string, StateConfigEntry>>
  boardStates?: readonly EditorStateItem[]
  disabled?: boolean
  isPinnedPanel: boolean
  onSelectState: (stateId: string) => void
  onRequestCreateState: () => void
  onRequestEditState: (stateId: string) => void
  onDuplicateState: (item: EditorStateItem) => void
  onRequestDeleteConfirm: (item: EditorStateItem) => void
  onPinToSidebar?: () => void
  onClosePinned?: () => void
  onHeaderPointerDown?: (event: React.PointerEvent<HTMLDivElement>) => void
}

function StateListPanelBody({
  states,
  activeStateId,
  stateConfigs,
  boardStates = [],
  disabled = false,
  isPinnedPanel,
  onSelectState,
  onRequestCreateState,
  onRequestEditState,
  onDuplicateState,
  onRequestDeleteConfirm,
  onPinToSidebar,
  onClosePinned,
  onHeaderPointerDown,
}: StateListPanelBodyProps) {
  return (
    <div className="flex w-[240px] flex-col overflow-hidden rounded-[4px] border border-[#34363c] bg-[#1f2023] text-[#e5e7eb] shadow-[0_12px_32px_rgba(0,0,0,0.65)]">
      {/* 顶部功能栏：+ 新建状态 | 编辑状态 + 固定弹窗到边栏(或关闭) */}
      <div
        onPointerDown={onHeaderPointerDown}
        className={cn(
          "flex h-[48px] shrink-0 items-center justify-between border-b border-[#2c2e34] px-3",
          isPinnedPanel && "cursor-move select-none",
        )}
      >
        <button
          type="button"
          disabled={disabled}
          aria-label="新建状态"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={onRequestCreateState}
          className="inline-flex h-[28px] items-center gap-1 rounded-[2px] border border-[#72767e] bg-transparent px-2.5 text-xs text-[#e5e7eb] transition-colors hover:border-[#0089ff] hover:text-[#389eff] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#0089ff] disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Plus className="size-3.5 shrink-0" aria-hidden="true" />
          <span>新建状态</span>
        </button>

        <div
          className="flex items-center gap-1"
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            disabled={disabled}
            title="编辑状态"
            aria-label="编辑状态"
            onClick={() => onRequestEditState(activeStateId)}
            className="inline-flex size-6 items-center justify-center rounded-[2px] text-[#b8bcc4] transition-colors hover:bg-[#2d3036] hover:text-[#f3f4f6] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#0089ff] disabled:opacity-40"
          >
            <ShanhaibiStateEditIcon />
          </button>

          {isPinnedPanel ? (
            <button
              type="button"
              title="关闭状态窗口"
              aria-label="关闭状态窗口"
              onClick={onClosePinned}
              className="inline-flex size-6 items-center justify-center rounded-[2px] text-[#b8bcc4] transition-colors hover:bg-[#2d3036] hover:text-[#f3f4f6] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#0089ff]"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              title="固定弹窗到边栏"
              aria-label="固定弹窗到边栏"
              onClick={onPinToSidebar}
              className="inline-flex size-6 items-center justify-center rounded-[2px] text-[#b8bcc4] transition-colors hover:bg-[#2d3036] hover:text-[#f3f4f6] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[#0089ff]"
            >
              <ShanhaibiPinSidebarIcon />
            </button>
          )}
        </div>
      </div>

      {/* 状态列表（1:1 复刻图1：选中蓝勾/未选圆点 + 行悬停 编辑/复制/删除 三图标） */}
      <ul
        aria-label="状态列表"
        className="flex min-h-[252px] max-h-[280px] flex-col gap-0.5 overflow-y-auto px-2 py-2.5"
      >
        {states.map((item) => {
          const active = item.id === activeStateId
          const isDefault = Boolean(item.builtin || item.id === "default")
          const cfg = stateConfigs?.[item.id]
          const rowTitle = summarizeStateRuleTooltip(item, cfg, boardStates)

          return (
            <li
              key={item.id}
              title={rowTitle}
              className={cn(
                "group flex h-8 shrink-0 items-center justify-between gap-1 rounded-[2px] px-2 transition-colors hover:bg-[#2b2d32]",
              )}
            >
              <button
                type="button"
                disabled={disabled}
                aria-current={active ? "true" : undefined}
                onClick={() => onSelectState(item.id)}
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-2 text-left text-xs focus-visible:outline-none",
                  active ? "text-[#0e88ff]" : "text-[#d1d5db]",
                )}
              >
                <span className="inline-flex w-3.5 shrink-0 items-center justify-center">
                  {active ? (
                    <Check className="size-3.5 text-[#0e88ff]" strokeWidth={2.2} aria-hidden="true" />
                  ) : (
                    <span
                      className="size-1 rounded-full bg-[#9ca3af]"
                      aria-hidden="true"
                    />
                  )}
                </span>
                <span className="truncate">{item.name}</span>
              </button>

              <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                <button
                  type="button"
                  disabled={disabled}
                  title="编辑状态"
                  aria-label={`编辑${item.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onRequestEditState(item.id)
                  }}
                  className="inline-flex size-6 items-center justify-center rounded-[2px] text-[#c2c6ce] transition-colors hover:bg-[#383b42] hover:text-white disabled:opacity-40"
                >
                  <ShanhaibiStateEditIcon />
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  title="复制"
                  aria-label={`复制${item.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    onDuplicateState(item)
                  }}
                  className="inline-flex size-6 items-center justify-center rounded-[2px] text-[#c2c6ce] transition-colors hover:bg-[#383b42] hover:text-white disabled:opacity-40"
                >
                  <ShanhaibiStateCopyIcon />
                </button>
                <button
                  type="button"
                  disabled={disabled || isDefault}
                  title="删除状态"
                  aria-label={`删除${item.name}`}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (!isDefault) onRequestDeleteConfirm(item)
                  }}
                  className={cn(
                    "inline-flex size-6 items-center justify-center rounded-[2px] transition-colors",
                    isDefault
                      ? "cursor-not-allowed text-[#686c75] opacity-45"
                      : "text-[#c2c6ce] hover:bg-[#383b42] hover:text-[#f87171]",
                  )}
                >
                  <ShanhaibiStateTrashIcon />
                </button>
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

export function StateMenuPopover({
  scope,
  targetLabel,
  states,
  activeStateId,
  stateConfigs,
  boardStates,
  disabled = false,
  open,
  onOpenChange,
  pinned,
  onPinnedChange,
  onSelectState,
  onRequestCreateState,
  onRequestEditState,
  onDuplicateState,
  onDeleteState,
}: StateMenuPopoverProps) {
  const currentStateName =
    states.find((item) => item.id === activeStateId)?.name ?? "默认状态"
  const [deleteTarget, setDeleteTarget] = useState<EditorStateItem | null>(null)
  const [pinnedPos, setPinnedPos] = useState<{ top: number; right: number }>({
    top: 52,
    right: 276,
  })
  const dragOriginRef = useRef<{
    pointerX: number
    pointerY: number
    startTop: number
    startRight: number
  } | null>(null)

  useEffect(() => {
    if (!pinned) return
    const handleMove = (event: PointerEvent) => {
      const origin = dragOriginRef.current
      if (!origin) return
      const dx = event.clientX - origin.pointerX
      const dy = event.clientY - origin.pointerY
      const maxTop = Math.max(40, window.innerHeight - 360)
      const maxRight = Math.max(16, window.innerWidth - 256)
      setPinnedPos({
        top: Math.max(36, Math.min(maxTop, origin.startTop + dy)),
        right: Math.max(12, Math.min(maxRight, origin.startRight - dx)),
      })
    }
    const handleUp = () => {
      dragOriginRef.current = null
    }
    window.addEventListener("pointermove", handleMove)
    window.addEventListener("pointerup", handleUp)
    return () => {
      window.removeEventListener("pointermove", handleMove)
      window.removeEventListener("pointerup", handleUp)
    }
  }, [pinned])

  const pinnedPortal =
    pinned && typeof document !== "undefined"
      ? createPortal(
          <aside
            aria-label={
              targetLabel
                ? `${scope === "component" ? "组件状态" : "看板状态"}悬浮窗 - ${targetLabel}`
                : scope === "component"
                  ? "组件状态悬浮窗"
                  : "看板状态悬浮窗"
            }
            data-slot="pinned-state-panel"
            style={{ top: `${pinnedPos.top}px`, right: `${pinnedPos.right}px` }}
            className="fixed z-40"
          >
            <StateListPanelBody
              states={states}
              activeStateId={activeStateId}
              stateConfigs={stateConfigs}
              boardStates={boardStates}
              disabled={disabled}
              isPinnedPanel
              onSelectState={onSelectState}
              onRequestCreateState={onRequestCreateState}
              onRequestEditState={onRequestEditState}
              onDuplicateState={onDuplicateState}
              onRequestDeleteConfirm={(item) => setDeleteTarget(item)}
              onClosePinned={() => onPinnedChange(false)}
              onHeaderPointerDown={(event) => {
                if (event.button !== 0) return
                dragOriginRef.current = {
                  pointerX: event.clientX,
                  pointerY: event.clientY,
                  startTop: pinnedPos.top,
                  startRight: pinnedPos.right,
                }
              }}
            />
          </aside>,
          document.body,
        )
      : null

  return (
    <>
      <Popover open={open} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <button
            type="button"
            className={cn(
              "flex h-6 max-w-[92px] shrink-0 items-center gap-1 rounded-[2px] border border-[#3a3d45] bg-[#292b30] px-1.5 text-[11px] text-[#e5e7eb] transition-colors hover:border-[#4b4f58] hover:bg-[#32353b] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              open && "border-[#0089ff] text-white",
            )}
            aria-label="状态管理"
            title={`当前状态：${currentStateName}`}
          >
            <span className="truncate">{currentStateName}</span>
            <ChevronDown
              className="size-3 shrink-0 text-[#9ca3af]"
              aria-hidden="true"
            />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          side="bottom"
          sideOffset={6}
          className="w-auto border-0 bg-transparent p-0 shadow-none"
        >
          <StateListPanelBody
            states={states}
            activeStateId={activeStateId}
            stateConfigs={stateConfigs}
            boardStates={boardStates}
            disabled={disabled}
            isPinnedPanel={false}
            onSelectState={onSelectState}
            onRequestCreateState={() => {
              onOpenChange(false)
              onRequestCreateState()
            }}
            onRequestEditState={(stateId) => {
              onOpenChange(false)
              onRequestEditState(stateId)
            }}
            onDuplicateState={onDuplicateState}
            onRequestDeleteConfirm={(item) => setDeleteTarget(item)}
            onPinToSidebar={() => {
              onOpenChange(false)
              onPinnedChange(true)
            }}
          />
        </PopoverContent>
      </Popover>

      {pinnedPortal}

      {/* 山海鲸 1:1 删除状态确认子窗口 (`step_190_shot_4_board_after_delete_click.png`) */}
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDeleteTarget(null)
        }}
      >
        {deleteTarget ? (
          <DialogContent
            aria-label="删除状态确认"
            className="flex max-w-[440px] flex-col gap-0 rounded-[4px] border-border bg-popover p-0 text-foreground sm:max-w-[440px]"
          >
            <DialogHeader className="px-5 pt-4 pb-2 text-left">
              <DialogTitle className="text-base font-normal text-foreground">
                删除状态
              </DialogTitle>
              <DialogDescription className="sr-only">
                确认是否删除所选状态
              </DialogDescription>
            </DialogHeader>
            <div className="flex items-center gap-2.5 px-5 py-3 text-xs text-card-foreground">
              <AlertTriangle
                className="size-5 shrink-0 fill-[#e6a23c] text-black/85"
                aria-hidden="true"
              />
              <span>是否删除该状态?</span>
            </div>
            <div className="flex items-center justify-end gap-2 px-5 pt-2 pb-4">
              <Button
                type="button"
                size="sm"
                onClick={() => {
                  const idToDelete = deleteTarget.id
                  setDeleteTarget(null)
                  onDeleteState(idToDelete)
                }}
                className="h-8 rounded-[2px] bg-primary px-5 text-xs font-normal text-primary-foreground hover:bg-primary/90"
              >
                确定
              </Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </>
  )
}
