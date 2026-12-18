import { History, Redo2, Undo2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty"
import { ScrollArea } from "@/components/ui/scroll-area"
import { cn } from "@/lib/utils"

export type HistoryModalEntry = {
  id: string
  label: string
  time: string
  current?: boolean
}

export type HistoryModalProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  entries?: HistoryModalEntry[]
  canUndo?: boolean
  canRedo?: boolean
  busy?: boolean
  onUndo?: () => void
  onRedo?: () => void
  onJumpHistory?: (index: number) => void
}

export function HistoryModal({
  open,
  onOpenChange,
  entries,
  canUndo = false,
  canRedo = false,
  busy = false,
  onUndo,
  onRedo,
  onJumpHistory,
}: HistoryModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[82dvh] w-[480px] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[480px]">
        <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <History className="size-4 text-primary" aria-hidden="true" />
            历史记录
          </DialogTitle>
          <DialogDescription className="text-xs">
            查看最近操作快照并快速回溯到指定状态。
          </DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-4 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canUndo || busy}
                onClick={() => onUndo?.()}
              >
                <Undo2 data-icon="inline-start" aria-hidden="true" />
                撤销
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!canRedo || busy}
                onClick={() => onRedo?.()}
              >
                <Redo2 data-icon="inline-start" aria-hidden="true" />
                恢复
              </Button>
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">
              共 {entries?.length ?? 0} 条记录
            </span>
          </div>
          <ScrollArea className="max-h-64 rounded-[4px] border border-border bg-background/50">
            {entries && entries.length > 0 ? (
              <div className="flex flex-col gap-0.5 p-1">
                {entries.map((entry, index) => (
                  <button
                    key={entry.id}
                    type="button"
                    disabled={busy || !onJumpHistory || entry.current}
                    onClick={() => onJumpHistory?.(index)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-sm px-2.5 py-1.5 text-left text-xs transition-colors",
                      entry.current
                        ? "bg-primary/15 text-foreground"
                        : "text-card-foreground hover:bg-secondary hover:text-foreground disabled:opacity-60",
                    )}
                  >
                    <span className="truncate font-medium">{entry.label}</span>
                    <span className="flex shrink-0 items-center gap-2">
                      {entry.current && <Badge variant="secondary">当前</Badge>}
                      <span className="text-[11px] text-muted-foreground tabular-nums">
                        {entry.time}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <Empty className="border-0 py-8">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <History aria-hidden="true" />
                  </EmptyMedia>
                  <EmptyTitle>暂无历史记录</EmptyTitle>
                  <EmptyDescription>
                    对画布或组件进行编辑后，操作快照将显示在此处。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </ScrollArea>
        </div>
        <DialogFooter className="m-0 mx-0 mb-0 shrink-0 rounded-none border-t border-border bg-muted/50 px-5 py-3">
          <DialogClose asChild>
            <Button type="button" variant="outline" size="sm">
              关闭
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
