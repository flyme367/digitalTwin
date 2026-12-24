import { useCallback, useEffect, useRef, useState } from "react"
import { Ban, Copy, Plus, X } from "lucide-react"
import {
  ShanhaibiCirclePlusIcon,
  ShanhaibiDebugConsoleIcon,
  ShanhaibiDeleteIcon,
  ShanhaibiEditIcon,
  ShanhaibiFitZoomIcon,
  ShanhaibiForeBackBoardIcon,
  ShanhaibiKeyboardIcon,
  ShanhaibiSubBoardIcon,
  ShanhaibiWarningCircleIcon,
  ShanhaibiWarningTriangleIcon,
} from "@/components/BoardIcons"
import { ShortcutsModal } from "@/components/modals/ShortcutsModal"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from "@/components/ui/input-group"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import type { DebugLogEntry, EditorZoom } from "@/lib/editorTypes"
import type { ProjectBoard } from "@/lib/projects"
import { cn } from "@/lib/utils"

const ZOOM_PRESETS = [25, 50, 75, 100, 125, 150, 200] as const

export const DELETE_REMIND_STORAGE_KEY = "DELETE_REMIND"
export const SKIP_DELETE_CONFIRM_STORAGE_KEY = "dt:skip-delete-confirm"
export const SOLE_SUB_BOARD_DELETE_WARNING = "最少保留一个子看板"

export function shouldRemindBoardDelete(): boolean {
  try {
    if ( typeof window === "undefined" || !window.localStorage ) return true
    const shanhaibiRemind = window.localStorage.getItem(DELETE_REMIND_STORAGE_KEY)
    if (shanhaibiRemind !== null) {
      const parsed: unknown = JSON.parse(shanhaibiRemind)
      if (parsed === false) return false
    }
    if (window.localStorage.getItem(SKIP_DELETE_CONFIRM_STORAGE_KEY) === "1") {
      return false
    }
  } catch {
    // Ignore storage read errors in restricted contexts.
  }
  return true
}

export function disableBoardDeleteRemind(): void {
  try {
    if (typeof window === "undefined" || !window.localStorage) return
    window.localStorage.setItem(DELETE_REMIND_STORAGE_KEY, JSON.stringify(false))
    window.localStorage.setItem(SKIP_DELETE_CONFIRM_STORAGE_KEY, "1")
  } catch {
    // Ignore storage write errors in restricted contexts.
  }
}

export function computeBoardDragReorderTarget(
  sourceIndex: number,
  dropInsertIndex: number,
  boardCount: number,
): number {
  const clampedInsert = Math.max(0, Math.min(boardCount, dropInsertIndex))
  if (sourceIndex < clampedInsert) {
    return Math.max(0, clampedInsert - 1)
  }
  return Math.min(Math.max(0, boardCount - 1), clampedInsert)
}

type DeleteTarget =
  | { kind: "board"; board: ProjectBoard }
  | { kind: "fore" }
  | { kind: "back" }

type DebugLevelFilter = "all" | "info" | "warn" | "error"

export type BoardTabsProps = {
  boards: ProjectBoard[]
  activeId: string
  disabled: boolean
  zoom: EditorZoom
  fitPercent: number
  debugLogs?: DebugLogEntry[]
  foreboard?: ProjectBoard | null
  backboard?: ProjectBoard | null
  activeRole?: "board" | "fore" | "back"
  onSelect?: (id: string) => void
  onAdd: () => void
  onRename: (id: string, name: string) => void
  onDuplicate?: (id: string) => void
  onDelete: (id: string) => void
  onMove: (id: string, index: number) => void
  onZoom: (zoom: EditorZoom) => void
  onFocusForeground?: () => void
  onFocusBackground?: () => void
  onClearDebugLogs?: () => void
  onCreateForeboard?: () => void
  onSelectForeboard?: () => void
  onDeleteForeboard?: () => void
  onCreateBackboard?: () => void
  onSelectBackboard?: () => void
  onDeleteBackboard?: () => void
  onRunDebugCommand?: (command: string) => void
  onWarnMessage?: (message: string) => void
}

export function BoardTabs({
  boards,
  activeId,
  disabled,
  zoom,
  fitPercent,
  debugLogs = [],
  foreboard = null,
  backboard = null,
  activeRole = "board",
  onSelect,
  onAdd,
  onRename,
  onDuplicate,
  onDelete,
  onMove,
  onZoom,
  onFocusForeground,
  onFocusBackground,
  onClearDebugLogs,
  onCreateForeboard,
  onSelectForeboard,
  onDeleteForeboard,
  onCreateBackboard,
  onSelectBackboard,
  onDeleteBackboard,
  onRunDebugCommand,
  onWarnMessage,
}: BoardTabsProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState("")
  const [deleting, setDeleting] = useState<DeleteTarget | null>(null)
  const [dontRemindChecked, setDontRemindChecked] = useState(false)
  const [warningToast, setWarningToast] = useState<string | null>(null)
  const [isDraggingTab, setIsDraggingTab] = useState(false)
  const [dragCursorLeftPx, setDragCursorLeftPx] = useState<number | null>(null)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [debugOpen, setDebugOpen] = useState(false)
  const [debugChannel, setDebugChannel] = useState<"dev" | "system">("dev")
  const [levelFilter, setLevelFilter] = useState<DebugLevelFilter>("all")
  const [debugCommand, setDebugCommand] = useState("")
  const [zoomPopoverOpen, setZoomPopoverOpen] = useState(false)
  const [zoomDraft, setZoomDraft] = useState<string | null>(null)

  const dragSourceIndexRef = useRef<number | null>(null)
  const dragSourceIdRef = useRef<string | null>(null)
  const dropInsertIndexRef = useRef<number | null>(null)
  const dropCommittedRef = useRef(false)
  const warningTimerRef = useRef<number | null>(null)
  const tabsStripRef = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const debugSectionRef = useRef<HTMLElement>(null)

  const activeIndex = boards.findIndex((board) => board.id === activeId)
  const effectivePercent = zoom === "fit" ? fitPercent : zoom
  const displayZoom = `${effectivePercent.toFixed(2)}%`
  const systemLogsCount = debugLogs.filter((entry) => entry.channel === "system").length
  const devLogsCount = debugLogs.filter((entry) => entry.channel === "dev").length
  const devErrorCount = debugLogs.filter(
    (entry) => entry.channel === "dev" && entry.level === "error",
  ).length

  useEffect(() => {
    const onOpenDebug = (ev: Event) => {
      const detail = (ev as CustomEvent<{ channel?: "dev" | "system" }>).detail
      setDebugChannel(detail?.channel === "system" ? "system" : "dev")
      setDebugOpen(true)
    }
    window.addEventListener("dt:open-debug-panel", onOpenDebug)
    return () => {
      window.removeEventListener("dt:open-debug-panel", onOpenDebug)
    }
  }, [])

  useEffect(() => {
    if (!debugOpen) return
    const viewport = debugSectionRef.current?.querySelector<HTMLElement>(
      '[data-slot="scroll-area-viewport"]',
    )
    if (viewport) {
      viewport.scrollTop = viewport.scrollHeight
    }
  }, [debugChannel, debugLogs.length, debugOpen])

  const triggerWarningToast = useCallback(
    (msg: string) => {
      onWarnMessage?.(msg)
      setWarningToast(msg)
      if (warningTimerRef.current !== null) {
        window.clearTimeout(warningTimerRef.current)
      }
      warningTimerRef.current = window.setTimeout(() => {
        setWarningToast(null)
        warningTimerRef.current = null
      }, 2600)
    },
    [onWarnMessage],
  )

  useEffect(() => {
    return () => {
      if (warningTimerRef.current !== null) {
        window.clearTimeout(warningTimerRef.current)
      }
    }
  }, [])

  useEffect(() => {
    if (!renamingId) return
    const input = renameInputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [renamingId])

  useEffect(() => {
    if (activeRole !== "board") return
    const activeTab = list.current?.querySelector('[data-state="active"]')
    activeTab?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [activeId, activeIndex, activeRole])

  function startInlineRename(board: ProjectBoard) {
    if (disabled) return
    setRenamingId(board.id)
    setRenameDraft(board.name)
  }

  function commitInlineRename(board: ProjectBoard) {
    const nextName = renameDraft
    setRenamingId(null)
    // Shanhaibi Element.name getter: empty string "" falls back to existing/default board name;
    // any non-empty name (including duplicates) is accepted verbatim without error.
    if (nextName.length > 0 && nextName !== board.name) {
      onRename(board.id, nextName)
    }
  }

  function executeDeleteTarget(target: DeleteTarget) {
    if (target.kind === "fore") {
      onDeleteForeboard?.()
      return
    }
    if (target.kind === "back") {
      onDeleteBackboard?.()
      return
    }
    onDelete(target.board.id)
  }

  function requestDeleteBoard(board: ProjectBoard) {
    if (disabled) return
    // Shanhaibi `mv(uid)`: check boards.length === 1 BEFORE `ifDeleteRemind` / opening `删除提醒` modal.
    if (boards.length <= 1) {
      triggerWarningToast(SOLE_SUB_BOARD_DELETE_WARNING)
      return
    }
    const target: DeleteTarget = { kind: "board", board }
    if (!shouldRemindBoardDelete()) {
      executeDeleteTarget(target)
      return
    }
    setDontRemindChecked(false)
    setDeleting(target)
  }

  function requestDeleteRoleBoard(kind: "fore" | "back") {
    if (disabled) return
    const target: DeleteTarget = { kind }
    if (!shouldRemindBoardDelete()) {
      executeDeleteTarget(target)
      return
    }
    setDontRemindChecked(false)
    setDeleting(target)
  }

  const handleConfirmDelete = useCallback(() => {
    if (!deleting) return
    if (dontRemindChecked) {
      disableBoardDeleteRemind()
    }
    const target = deleting
    setDeleting(null)
    setDontRemindChecked(false)
    if (target.kind === "fore") {
      onDeleteForeboard?.()
    } else if (target.kind === "back") {
      onDeleteBackboard?.()
    } else {
      onDelete(target.board.id)
    }
  }, [deleting, dontRemindChecked, onDelete, onDeleteBackboard, onDeleteForeboard])

  const handleCancelDelete = useCallback(() => {
    // Never persist "不再提示" when cancelling deletion (`DEF-BOARD-03`).
    setDeleting(null)
    setDontRemindChecked(false)
  }, [])

  useEffect(() => {
    if (!deleting) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault()
        handleConfirmDelete()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [deleting, handleConfirmDelete])

  function resetDragState() {
    dragSourceIndexRef.current = null
    dragSourceIdRef.current = null
    dropInsertIndexRef.current = null
    dropCommittedRef.current = false
    setIsDraggingTab(false)
    setDragCursorLeftPx(null)
  }

  function commitDragReorderIfNeeded() {
    if (dropCommittedRef.current) return
    const srcIdx = dragSourceIndexRef.current
    const srcId = dragSourceIdRef.current
    const insertIdx = dropInsertIndexRef.current
    if (srcIdx !== null && srcId && insertIdx !== null) {
      dropCommittedRef.current = true
      const targetIdx = computeBoardDragReorderTarget(srcIdx, insertIdx, boards.length)
      if (targetIdx !== srcIdx) {
        onMove(srcId, targetIdx)
      }
    }
  }

  function commitZoomDraft() {
    if (zoomDraft === null) return
    const trimmed = zoomDraft.trim()
    setZoomDraft(null)
    if (!/^[+-]?\d+(?:\.\d+)?%?$/.test(trimmed)) return
    const raw = trimmed.endsWith("%") ? trimmed.slice(0, -1) : trimmed
    if (raw === effectivePercent.toFixed(2)) return
    const parsed = Number(raw)
    if (!Number.isFinite(parsed)) return
    const clamped = Number(Math.max(10, Math.min(400, parsed)).toFixed(2))
    onZoom(clamped)
  }

  function submitDebugCommand() {
    const trimmed = debugCommand.trim()
    if (!trimmed) return
    setDebugCommand("")
    if (trimmed === "clear" && !onRunDebugCommand) {
      onClearDebugLogs?.()
      return
    }
    if (onRunDebugCommand) {
      onRunDebugCommand(trimmed)
    } else if (trimmed === "clear") {
      onClearDebugLogs?.()
    }
  }

  function renderDebugList(channel: "dev" | "system") {
    const entries = debugLogs.filter(
      (entry) => entry.channel === channel && (levelFilter === "all" || entry.level === levelFilter),
    )
    return (
      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
        {entries.length === 0 ? (
          <div className="p-3 text-xs text-muted-foreground">
            {channel === "dev" ? "暂无二次开发输出日志" : "暂无系统信息输出日志"}
          </div>
        ) : (
          <div className="flex flex-col gap-1 p-2 font-mono text-xs select-text">
            {entries.map((entry) => (
              <div key={entry.id} className="flex items-start gap-2 rounded-[2px] px-1.5 py-0.5 hover:bg-secondary/60">
                <span className="shrink-0 text-muted-foreground tabular-nums">{entry.time}</span>
                <span
                  className={cn(
                    "shrink-0 uppercase",
                    entry.level === "error"
                      ? "text-destructive"
                      : entry.level === "warn"
                        ? "text-primary"
                        : "text-muted-foreground",
                  )}
                >
                  [{entry.level}]
                </span>
                <span className="min-w-0 break-all text-card-foreground">{entry.message}</span>
              </div>
            ))}
          </div>
        )}
      </ScrollArea>
    )
  }

  const deleteTargetName = deleting
    ? deleting.kind === "fore"
      ? "前景看板"
      : deleting.kind === "back"
        ? "背景看板"
        : deleting.board.name
    : ""

  return (
    <TooltipProvider delayDuration={300}>
      {warningToast && (
        <output
          aria-live="polite"
          data-slot="board-warning-toast"
          className="fixed top-4 left-1/2 z-[9999] flex -translate-x-1/2 items-center gap-2 rounded-[4px] border border-[#59411c] bg-[#292218] px-4 py-2 text-xs text-[#e6a23c] shadow-lg"
        >
          <ShanhaibiWarningCircleIcon />
          <span>{warningToast}</span>
        </output>
      )}

      {debugOpen && (
        <section
          ref={debugSectionRef}
          aria-label="调试面板"
          className="flex h-[230px] shrink-0 flex-col border-t border-border bg-card"
        >
          <Tabs
            value={debugChannel}
            onValueChange={(value) => setDebugChannel(value === "system" ? "system" : "dev")}
            className="flex min-h-0 flex-1 flex-col gap-0"
          >
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-border px-2">
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="清空日志"
                  title="清空"
                  disabled={!onClearDebugLogs || debugLogs.length === 0}
                  onClick={() => onClearDebugLogs?.()}
                >
                  <Ban aria-hidden="true" />
                </Button>
                <Separator orientation="vertical" className="h-4" />
                <TabsList variant="line" className="h-9 gap-2 bg-transparent p-0">
                  <TabsTrigger
                    value="dev"
                    className="h-9 gap-1.5 rounded-none border-b-2 border-transparent px-2 text-xs text-muted-foreground after:bg-primary data-[state=active]:!border-primary data-[state=active]:bg-transparent data-[state=active]:!text-foreground"
                  >
                    <span>二次开发输出</span>
                    {devLogsCount > 0 ? (
                      <Badge
                        variant={devErrorCount > 0 ? "destructive" : "secondary"}
                        className="h-4 px-1 text-[10px] tabular-nums"
                      >
                        {devLogsCount}
                      </Badge>
                    ) : null}
                  </TabsTrigger>
                  <TabsTrigger
                    value="system"
                    className="h-9 gap-1.5 rounded-none border-b-2 border-transparent px-2 text-xs text-muted-foreground after:bg-primary data-[state=active]:!border-primary data-[state=active]:bg-transparent data-[state=active]:!text-foreground"
                  >
                    <span>系统信息输出</span>
                    <Badge variant="secondary" className="h-4 px-1 text-[10px] tabular-nums">
                      {systemLogsCount}
                    </Badge>
                  </TabsTrigger>
                </TabsList>
              </div>
              <div className="flex items-center gap-1.5">
                <ToggleGroup
                  type="single"
                  size="sm"
                  spacing={0}
                  value={levelFilter}
                  aria-label="日志级别过滤"
                  onValueChange={(value) => {
                    if (value === "all" || value === "info" || value === "warn" || value === "error") {
                      setLevelFilter(value)
                    }
                  }}
                >
                  <ToggleGroupItem
                    value="all"
                    className="h-6 border border-border px-1.5 text-[11px] data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                  >
                    全部
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="info"
                    className="h-6 border border-border px-1.5 text-[11px] data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                  >
                    信息
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="warn"
                    className="h-6 border border-border px-1.5 text-[11px] data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                  >
                    警告
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="error"
                    className="h-6 border border-border px-1.5 text-[11px] data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                  >
                    错误
                  </ToggleGroupItem>
                </ToggleGroup>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="关闭调试面板"
                  onClick={() => setDebugOpen(false)}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            </div>

            <TabsContent value="dev" className="flex min-h-0 flex-1 flex-col">
              {renderDebugList("dev")}
              <div className="shrink-0 border-t border-border p-1.5">
                <InputGroup className="h-7 rounded-[2px]">
                  <InputGroupAddon align="inline-start" className="py-0 pl-2">
                    <InputGroupText className="font-mono text-xs">&gt;</InputGroupText>
                  </InputGroupAddon>
                  <InputGroupInput
                    value={debugCommand}
                    onChange={(event) => setDebugCommand(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault()
                        submitDebugCommand()
                      }
                    }}
                    placeholder="输入命令 (help / scripts / reload / clear) 或直接运行 Lua (如 = element.name)"
                    aria-label="调试控制台命令"
                    className="h-7 font-mono text-xs"
                  />
                </InputGroup>
              </div>
            </TabsContent>

            <TabsContent value="system" className="flex min-h-0 flex-1 flex-col">
              {renderDebugList("system")}
            </TabsContent>
          </Tabs>
        </section>
      )}

      <div className="bottom-container flex h-10 shrink-0 items-center justify-between border-t border-border bg-card text-xs text-foreground select-none">
        <div
          ref={tabsStripRef}
          className="tabs relative flex h-full min-w-0 flex-1 flex-nowrap items-center border-l border-border"
        >
          {isDraggingTab && dragCursorLeftPx !== null && (
            <span
              aria-hidden="true"
              data-slot="board-drag-cursor"
              style={{ left: `${dragCursorLeftPx - 5}px` }}
              className="drag-cursor pointer-events-none absolute top-0 z-20 block size-0 border-x-[5px] border-t-[5px] border-b-0 border-x-transparent border-t-primary"
            />
          )}

          {/* 1. 前景看板 / 前景 (+) */}
          {foreboard ? (
            <div
              className={cn(
                "vn-stack-tab tab fore-board have-back group/tab relative flex h-full w-[128px] shrink-0 items-center border-t border-r border-r-border bg-transparent text-xs",
                activeRole === "fore"
                  ? "active border-t-primary bg-popover text-primary"
                  : "border-t-transparent text-foreground hover:bg-secondary/60",
              )}
            >
              <button
                type="button"
                disabled={disabled}
                onClick={() => onSelectForeboard?.()}
                className="flex h-full min-w-0 flex-1 items-center gap-[5px] pr-4 pl-[10px] text-left"
              >
                <ShanhaibiForeBackBoardIcon />
                <span className="truncate">前景看板</span>
              </button>
              <button
                type="button"
                aria-label="删除前景看板"
                disabled={disabled}
                className="btn-remove absolute top-0.5 right-0.5 hidden size-3.5 items-center justify-center text-foreground hover:text-primary group-hover/tab:flex"
                onClick={(event) => {
                  event.stopPropagation()
                  requestDeleteRoleBoard("fore")
                }}
              >
                <X className="size-2.5" strokeWidth={2.2} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={disabled}
              onClick={() => (onCreateForeboard ? onCreateForeboard() : onFocusForeground?.())}
              className="tab fore-board group/add relative flex h-full w-16 shrink-0 cursor-pointer items-center justify-start border-t border-t-transparent border-r border-r-border pl-[10px] text-xs text-foreground hover:bg-secondary/60 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="text">前景</span>
              <span className="add-board pointer-events-none absolute top-0 right-0 flex size-10 items-center justify-center">
                <ShanhaibiCirclePlusIcon className="circle-add absolute right-[6px] bottom-[20px] text-foreground transition-transform duration-150 group-hover/add:scale-110" />
              </span>
            </button>
          )}

          {/* 2. 子看板横向滚动列表 (.boards_tabs > .scroll_tabs) */}
          <Tabs
            value={activeRole === "board" ? activeId : ""}
            onValueChange={(value) => {
              if (value) onSelect?.(value)
            }}
            className="boards_tabs h-full min-w-0 gap-0"
          >
            <div
              className="scroll_tabs h-full min-w-0 overflow-x-auto overflow-y-hidden [scrollbar-width:thin]"
              onWheel={(event) => {
                const el = event.currentTarget
                if (Math.abs(event.deltaY) > 0 && el.scrollWidth > el.clientWidth) {
                  el.scrollLeft += event.deltaY
                }
              }}
            >
              <TabsList
                ref={list}
                variant="line"
                aria-label="子看板"
                className="flex h-full flex-nowrap gap-0 rounded-none bg-transparent p-0"
              >
                {boards.map((board, index) => {
                  const isRenaming = renamingId === board.id
                  const isBoardActive = activeRole === "board" && board.id === activeId
                  return (
                    <ContextMenu key={board.id}>
                      <ContextMenuTrigger disabled={disabled} className="flex h-full shrink-0">
                        <div
                          className="vn-stack-tab group/tab relative flex h-full w-[128px] shrink-0 items-center"
                          draggable={!disabled && !isRenaming}
                          onDragStart={(event) => {
                            if (isRenaming || disabled) {
                              event.preventDefault()
                              return
                            }
                            dragSourceIndexRef.current = index
                            dragSourceIdRef.current = board.id
                            dropInsertIndexRef.current = index
                            dropCommittedRef.current = false
                            setIsDraggingTab(true)
                            const stripRect = tabsStripRef.current?.getBoundingClientRect()
                            const tabRect = event.currentTarget.getBoundingClientRect()
                            if (stripRect) {
                              setDragCursorLeftPx(tabRect.left - stripRect.left)
                            }
                            event.dataTransfer.effectAllowed = "move"
                            event.dataTransfer.setData("text/plain", board.id)
                          }}
                          onDragOver={(event) => {
                            if (dragSourceIdRef.current === null) return
                            event.preventDefault()
                            event.dataTransfer.dropEffect = "move"
                            const tabRect = event.currentTarget.getBoundingClientRect()
                            const offsetX = event.clientX - tabRect.left
                            const isLeftHalf = offsetX < 65
                            const nextInsertIndex = isLeftHalf ? index : index + 1
                            dropInsertIndexRef.current = nextInsertIndex
                            const stripRect = tabsStripRef.current?.getBoundingClientRect()
                            if (stripRect) {
                              const boundaryX = isLeftHalf ? tabRect.left : tabRect.right
                              setDragCursorLeftPx(boundaryX - stripRect.left)
                            }
                          }}
                          onDrop={(event) => {
                            event.preventDefault()
                            commitDragReorderIfNeeded()
                            resetDragState()
                          }}
                          onDragEnd={() => {
                            commitDragReorderIfNeeded()
                            resetDragState()
                          }}
                        >
                          <TabsTrigger
                            value={board.id}
                            disabled={disabled}
                            title={board.name}
                            onDoubleClick={() => startInlineRename(board)}
                            className={cn(
                              "tab h-full w-[128px] flex-none justify-start gap-[5px] rounded-none border-0 border-t border-r border-r-border bg-transparent pr-4 pl-[10px] text-xs font-normal shadow-none after:hidden",
                              isBoardActive
                                ? "active !border-t-primary !bg-popover !text-primary data-active:!bg-popover data-active:!text-primary data-[state=active]:!border-t-primary data-[state=active]:!bg-popover data-[state=active]:!text-primary data-[state=active]:shadow-none"
                                : "border-t-transparent text-foreground hover:bg-secondary/60 hover:text-foreground",
                            )}
                          >
                            <ShanhaibiSubBoardIcon />
                            <span className={cn("truncate", isRenaming && "invisible")}>
                              {board.name}
                            </span>
                          </TabsTrigger>

                          {isRenaming && (
                            <input
                              ref={renameInputRef}
                              type="text"
                              aria-label={`重命名 ${board.name}`}
                              value={renameDraft}
                              onFocus={(event) => event.currentTarget.select()}
                              onMouseUp={(event) => event.stopPropagation()}
                              onChange={(event) => setRenameDraft(event.target.value)}
                              onBlur={() => commitInlineRename(board)}
                              onKeyDown={(event) => {
                                event.stopPropagation()
                                if (event.key === "Enter") {
                                  event.currentTarget.blur()
                                }
                              }}
                              className="name-input absolute right-1.5 left-[29px] h-[25px] rounded-[4px] border border-primary bg-background px-1.5 text-xs leading-[25px] text-foreground outline-none"
                            />
                          )}

                          {!isRenaming && (
                            <button
                              type="button"
                              aria-label={`删除 ${board.name}`}
                              disabled={disabled}
                              className="btn-remove absolute top-0.5 right-0.5 hidden size-3.5 items-center justify-center text-foreground hover:text-primary group-hover/tab:flex"
                              onClick={(event) => {
                                event.stopPropagation()
                                requestDeleteBoard(board)
                              }}
                            >
                              <X className="size-2.5" strokeWidth={2.2} aria-hidden="true" />
                            </button>
                          )}
                        </div>
                      </ContextMenuTrigger>

                      {/* 山海鲸 1:1 子看板右键配置菜单（130×52px，仅「重命名」与「删除」两项） */}
                      <ContextMenuContent className="contextMenu w-[130px] min-w-[130px] rounded-none border border-[#3e3f40] bg-popover p-0 shadow-lg">
                        <ContextMenuItem
                          className="h-[25px] gap-2 rounded-none px-[10px] py-0 text-xs text-popover-foreground focus:bg-secondary focus:text-popover-foreground"
                          onSelect={() => {
                            requestAnimationFrame(() => startInlineRename(board))
                          }}
                        >
                          <ShanhaibiEditIcon />
                          <span>重命名</span>
                        </ContextMenuItem>
                        {onDuplicate ? (
                          <ContextMenuItem
                            className="h-[25px] gap-2 rounded-none px-[10px] py-0 text-xs text-popover-foreground focus:bg-secondary focus:text-popover-foreground"
                            onSelect={() => onDuplicate(board.id)}
                          >
                            <Copy className="size-3.5 shrink-0" aria-hidden="true" />
                            <span>复制</span>
                          </ContextMenuItem>
                        ) : null}
                        <ContextMenuItem
                          className="h-[25px] gap-2 rounded-none px-[10px] py-0 text-xs text-popover-foreground focus:bg-secondary focus:text-popover-foreground"
                          onSelect={() => requestDeleteBoard(board)}
                        >
                          <ShanhaibiDeleteIcon />
                          <span>删除</span>
                        </ContextMenuItem>
                      </ContextMenuContent>
                    </ContextMenu>
                  )
                })}
              </TabsList>
            </div>
          </Tabs>

          {/* 3. 新建子看板 (+) 按钮 (.new-tab) */}
          <button
            type="button"
            aria-label="新建子看板"
            disabled={disabled}
            onClick={onAdd}
            className="new-tab my-[5px] flex h-[30px] w-8 shrink-0 items-center justify-center rounded-[20px] text-foreground hover:bg-secondary disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="size-4" strokeWidth={2} aria-hidden="true" />
          </button>

          {/* 4. 背景看板 / 背景 (+) */}
          {backboard ? (
            <div
              className={cn(
                "vn-stack-tab tab back-board have-back group/tab relative flex h-full w-[128px] shrink-0 items-center border-x border-t border-x-border bg-transparent text-xs",
                activeRole === "back"
                  ? "active border-t-primary bg-popover text-primary"
                  : "border-t-transparent text-foreground hover:bg-secondary/60",
              )}
            >
              <button
                type="button"
                disabled={disabled}
                onClick={() => onSelectBackboard?.()}
                className="flex h-full min-w-0 flex-1 items-center gap-[5px] pr-4 pl-[10px] text-left"
              >
                <ShanhaibiForeBackBoardIcon />
                <span className="truncate">背景看板</span>
              </button>
              <button
                type="button"
                aria-label="删除背景看板"
                disabled={disabled}
                className="btn-remove absolute top-0.5 right-0.5 hidden size-3.5 items-center justify-center text-foreground hover:text-primary group-hover/tab:flex"
                onClick={(event) => {
                  event.stopPropagation()
                  requestDeleteRoleBoard("back")
                }}
              >
                <X className="size-2.5" strokeWidth={2.2} aria-hidden="true" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              disabled={disabled}
              onClick={() => (onCreateBackboard ? onCreateBackboard() : onFocusBackground?.())}
              className="tab back-board group/add relative flex h-full w-16 shrink-0 cursor-pointer items-center justify-start border-x border-t border-x-border border-t-transparent pl-[10px] text-xs text-foreground hover:bg-secondary/60 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="text">背景</span>
              <span className="add-board pointer-events-none absolute top-0 right-0 flex size-10 items-center justify-center">
                <ShanhaibiCirclePlusIcon className="circle-add absolute right-[6px] bottom-[20px] text-foreground transition-transform duration-150 group-hover/add:scale-110" />
              </span>
            </button>
          )}
        </div>

        {/* 5. 右侧缩放与工具栏 (.zoom, 150px) */}
        <div className="zoom flex h-full w-[150px] shrink-0 items-center justify-end">
          <Popover open={zoomPopoverOpen} onOpenChange={setZoomPopoverOpen}>
            <PopoverTrigger asChild>
              <input
                type="text"
                aria-label="画布缩放比例"
                value={zoomDraft ?? displayZoom}
                className="h-[23px] w-[58px] rounded-[2px] border-0 bg-transparent px-1 text-center text-xs text-card-foreground tabular-nums outline-none hover:bg-secondary focus:bg-secondary focus:text-foreground"
                onFocus={(event) => {
                  setZoomDraft(effectivePercent.toFixed(2))
                  event.currentTarget.select()
                }}
                onChange={(event) => setZoomDraft(event.target.value)}
                onBlur={commitZoomDraft}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    commitZoomDraft()
                    setZoomPopoverOpen(false)
                    event.currentTarget.blur()
                  } else if (event.key === "Escape") {
                    setZoomDraft(null)
                    setZoomPopoverOpen(false)
                    event.currentTarget.blur()
                  }
                }}
              />
            </PopoverTrigger>
            <PopoverContent
              side="top"
              align="end"
              onOpenAutoFocus={(event) => event.preventDefault()}
              onCloseAutoFocus={(event) => event.preventDefault()}
              className="w-36 gap-1 p-1"
            >
              <button
                type="button"
                className={cn(
                  "flex w-full items-center justify-between rounded-[2px] px-2 py-1 text-left text-xs hover:bg-secondary",
                  zoom === "fit" && "text-primary",
                )}
                onClick={() => {
                  onZoom("fit")
                  setZoomPopoverOpen(false)
                }}
              >
                <span>最佳比例</span>
                <span className="text-muted-foreground tabular-nums">{fitPercent.toFixed(2)}%</span>
              </button>
              <Separator />
              {ZOOM_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  className={cn(
                    "flex w-full items-center justify-between rounded-[2px] px-2 py-1 text-left text-xs tabular-nums hover:bg-secondary",
                    zoom === preset && "text-primary",
                  )}
                  onClick={() => {
                    onZoom(preset)
                    setZoomPopoverOpen(false)
                  }}
                >
                  <span>{preset}%</span>
                </button>
              ))}
            </PopoverContent>
          </Popover>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="最佳显示比例"
                title="最佳显示比例"
                className="zoom-icon flex size-[30px] items-center justify-center text-card-foreground hover:bg-secondary hover:text-foreground"
                onClick={() => onZoom("fit")}
              >
                <ShanhaibiFitZoomIcon />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">最佳显示比例</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="快捷键列表"
                title="快捷键列表"
                aria-expanded={shortcutsOpen}
                className={cn(
                  "zoom-icon key-list flex size-[30px] items-center justify-center border-l border-border hover:bg-secondary",
                  shortcutsOpen ? "text-primary" : "text-card-foreground hover:text-foreground",
                )}
                onClick={() => setShortcutsOpen(true)}
              >
                <ShanhaibiKeyboardIcon />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">快捷键列表</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="调试面板"
                title="调试面板"
                aria-pressed={debugOpen}
                className={cn(
                  "zoom-icon flex size-[30px] items-center justify-center hover:bg-secondary",
                  debugOpen ? "text-primary" : "text-card-foreground hover:text-foreground",
                )}
                onClick={() => setDebugOpen((open) => !open)}
              >
                <ShanhaibiDebugConsoleIcon />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">调试面板</TooltipContent>
          </Tooltip>
        </div>
      </div>

      <ShortcutsModal open={shortcutsOpen} onOpenChange={setShortcutsOpen} />

      {/* 山海鲸 1:1「删除提醒」确认对话框 (426px, 警告三角 + 是否删除{name}？ + 不再提示 + 确定) */}
      {deleting && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) handleCancelDelete()
          }}
        >
          <AlertDialogContent className="w-[426px] max-w-[calc(100vw-2rem)] gap-0 rounded-[2px] border border-border bg-card p-0 shadow-2xl sm:max-w-[426px]">
            <div className="flex items-center justify-between px-5 pt-4 pb-2">
              <AlertDialogTitle className="text-base font-normal text-foreground">
                删除提醒
              </AlertDialogTitle>
              <AlertDialogCancel
                aria-label="取消"
                onClick={handleCancelDelete}
                className="mt-0 size-6 border-0 bg-transparent p-0 text-muted-foreground shadow-none hover:bg-transparent hover:text-foreground"
              >
                <X className="size-4" aria-hidden="true" />
              </AlertDialogCancel>
            </div>

            <div className="flex items-center gap-3 px-8 py-6">
              <ShanhaibiWarningTriangleIcon />
              <AlertDialogDescription className="text-[13px] text-card-foreground">
                {`是否删除${deleteTargetName}？`}
              </AlertDialogDescription>
            </div>

            <div className="flex items-center justify-between px-5 pt-2 pb-4">
              <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none hover:text-card-foreground">
                <input
                  type="checkbox"
                  checked={dontRemindChecked}
                  onChange={(event) => setDontRemindChecked(event.target.checked)}
                  className="size-3.5 rounded-[2px] border border-input bg-transparent accent-primary"
                />
                <span>不再提示</span>
              </label>
              <AlertDialogAction
                onClick={handleConfirmDelete}
                className="h-8 min-w-[68px] rounded-[2px] bg-primary px-4 text-xs font-normal text-primary-foreground hover:bg-primary/90"
              >
                确定
              </AlertDialogAction>
            </div>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </TooltipProvider>
  )
}
