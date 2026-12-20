import { useEffect, useMemo, useState } from "react"
import { Loader2, X } from "lucide-react"
import { OpHistoryEmptySnapshotIcon } from "@/components/OperationMenuIcons"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  editorUrl,
  projectsApi,
  type ProjectHistoryVersionItem,
  type ProjectWithExtras,
} from "@/lib/api"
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
  projectId?: string
  hasPendingChanges?: boolean
  initialVersions?: ProjectHistoryVersionItem[]
  onRestoredProject?: (project: ProjectWithExtras) => void
  entries?: HistoryModalEntry[]
  canUndo?: boolean
  canRedo?: boolean
  busy?: boolean
  onUndo?: () => void
  onRedo?: () => void
  onJumpHistory?: (index: number) => void
}

export function formatHistoryTimestamp(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "--"
  const date = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}.${pad(date.getMonth() + 1)}.${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function formatHistoryDescription(
  item: ProjectHistoryVersionItem,
  isEarliest: boolean,
): string {
  if (item.isCurrent) {
    if (item.action === "restore" && item.restoreTargetTimestampMs) {
      return `当前正在使用的版本（还原自 ${formatHistoryTimestamp(item.restoreTargetTimestampMs)}）`
    }
    return "当前正在使用的版本"
  }
  if (item.action === "restore" && item.restoreTargetTimestampMs) {
    return `还原自 ${formatHistoryTimestamp(item.restoreTargetTimestampMs)}`
  }
  if (isEarliest) {
    return "当前仍保留的最早备份"
  }
  return "已保存的历史备份"
}

export function HistoryModal(props: HistoryModalProps) {
  const { open, onOpenChange } = props
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[88dvh] max-h-[88dvh] w-[95vw] max-w-[95vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[95vw]"
      >
        <DialogHeader className="relative flex shrink-0 flex-row items-center justify-between border-b border-border px-6 py-3.5 pr-12">
          <DialogTitle className="text-sm font-medium">历史记录</DialogTitle>
          <DialogDescription className="sr-only">
            查看项目保存的历史版本效果图、交互预览并还原历史版本。
          </DialogDescription>
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="关闭"
              className="absolute top-2.5 right-3 text-muted-foreground hover:text-foreground"
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </DialogHeader>
        {open ? (
          <HistoryModalBody
            key={`${props.projectId ?? ""}:${props.initialVersions ? "init" : "live"}`}
            {...props}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function HistoryModalBody({
  onOpenChange,
  projectId,
  hasPendingChanges = false,
  initialVersions,
  onRestoredProject,
  busy = false,
}: HistoryModalProps) {
  const shouldFetch = !initialVersions && Boolean(projectId)
  const [loading, setLoading] = useState(shouldFetch)
  const [error, setError] = useState("")
  const [versions, setVersions] = useState<ProjectHistoryVersionItem[]>(initialVersions ?? [])
  const [selectedId, setSelectedId] = useState<string>(initialVersions?.[0]?.id ?? "")
  const [imgError, setImgError] = useState(false)
  const [previewVisible, setPreviewVisible] = useState(false)
  const [restoreTarget, setRestoreTarget] = useState<ProjectHistoryVersionItem | null>(null)

  useEffect(() => {
    if (!shouldFetch || !projectId) return
    const controller = new AbortController()
    void projectsApi
      .listHistory(projectId, controller.signal)
      .then((list) => {
        if (controller.signal.aborted) return
        setVersions(list)
        setSelectedId(list[0]?.id ?? "")
      })
      .catch((cause) => {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : "无法加载历史记录。")
        setVersions([])
        setSelectedId("")
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })

    return () => controller.abort()
  }, [shouldFetch, projectId])

  const selectedVersion = useMemo(
    () => versions.find((item) => item.id === selectedId) ?? null,
    [versions, selectedId],
  )
  const earliestId = versions.length > 0 ? versions[versions.length - 1]!.id : ""
  const snapshotUrl = selectedVersion?.snapshotUrl ?? ""
  const showSnapshotImg = Boolean(snapshotUrl) && !imgError

  const handleSelectVersion = (item: ProjectHistoryVersionItem) => {
    if (selectedId === item.id) return
    setSelectedId(item.id)
    setImgError(false)
    setPreviewVisible(false)
    setError("")
  }

  const handleOpenVersionPreview = () => {
    if (!projectId || !selectedId || loading || busy) return
    setError("")
    setPreviewVisible(true)
  }

  const handleConfirmRestore = async () => {
    if (!projectId || !restoreTarget) return
    const target = restoreTarget
    setRestoreTarget(null)
    setLoading(true)
    setError("")
    try {
      const restored = await projectsApi.restoreHistoryVersion(projectId, target.id)
      onOpenChange(false)
      onRestoredProject?.(restored)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "还原历史版本失败。")
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <div className="project-history-dialog__body relative flex min-h-0 flex-1 overflow-hidden">
            <div className="project-history-dialog__preview relative min-w-0 flex-1 overflow-hidden bg-muted/30">
              {previewVisible && projectId && selectedId ? (
                <div className="relative h-full w-full">
                  <iframe
                    title="历史版本预览"
                    src={`${editorUrl(projectId)}?preview=history&historyVersion=${encodeURIComponent(selectedId)}`}
                    className="h-full w-full border-0 bg-background"
                  />
                  <div className="absolute top-3 right-3 z-20 flex items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => setPreviewVisible(false)}
                    >
                      返回效果图
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="project-history-dialog__snapshot relative flex h-full w-full items-center justify-center bg-background/80">
                  {showSnapshotImg ? (
                    <img
                      src={snapshotUrl}
                      alt="版本效果图"
                      className="h-full w-full object-contain"
                      onError={() => setImgError(true)}
                    />
                  ) : (
                    <div className="project-history-dialog__snapshot-empty flex flex-col items-center justify-center gap-4 text-muted-foreground">
                      <OpHistoryEmptySnapshotIcon className="opacity-65" />
                      <div className="project-history-dialog__empty-text text-base text-muted-foreground/75">
                        暂无当前版本效果图
                      </div>
                    </div>
                  )}
                  {selectedId && (
                    <div className="project-history-dialog__snapshot-actions pointer-events-none absolute right-0 bottom-7 left-0 flex justify-center">
                      <Button
                        type="button"
                        size="default"
                        className="pointer-events-auto min-w-[128px] shadow-md"
                        disabled={loading || busy || !projectId}
                        onClick={() => handleOpenVersionPreview()}
                      >
                        查看当前版本
                      </Button>
                    </div>
                  )}
                </div>
              )}
              {error && (
                <div className="absolute top-3 left-3 z-20 rounded-md border border-destructive/40 bg-card/95 px-3 py-1.5 text-xs text-destructive shadow">
                  {error}
                </div>
              )}
            </div>

            <aside className="project-history-dialog__timeline flex w-[360px] shrink-0 flex-col overflow-y-auto border-l border-border bg-card">
              {versions.map((item) => {
                const isActive = item.id === selectedId
                const isEarliest = item.id === earliestId
                return (
                  <div
                    key={item.id}
                    className={cn(
                      "history-item relative flex flex-col gap-1.5 border-b border-border/60 px-4 py-3 text-left text-xs transition-colors",
                      isActive ? "active bg-secondary/70" : "hover:bg-secondary/40",
                    )}
                  >
                    <button
                      type="button"
                      onClick={() => handleSelectVersion(item)}
                      className="flex w-full cursor-pointer flex-col gap-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    >
                      <span className="history-item__header flex w-full items-center justify-between gap-2">
                        <span className="history-item__time flex items-center gap-2 font-medium text-foreground tabular-nums">
                          <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                          <span>{formatHistoryTimestamp(item.createdAtMs)}</span>
                        </span>
                        <span
                          className={cn(
                            "history-item__actions flex shrink-0 items-center gap-2",
                            !item.isCurrent && "pr-9",
                          )}
                        >
                          {item.isCurrent ? (
                            <Badge variant="secondary" className="h-5 rounded-[2px] px-1.5 text-[11px] font-normal">
                              当前版本
                            </Badge>
                          ) : item.action === "restore" ? (
                            <Badge variant="secondary" className="h-5 rounded-[2px] px-1.5 text-[11px] font-normal">
                              还原版本
                            </Badge>
                          ) : isEarliest ? (
                            <Badge variant="secondary" className="h-5 rounded-[2px] px-1.5 text-[11px] font-normal">
                              最早保留版本
                            </Badge>
                          ) : null}
                        </span>
                      </span>
                      <span className="history-item__desc pl-3.5 text-[11px] text-muted-foreground">
                        {formatHistoryDescription(item, isEarliest)}
                      </span>
                    </button>
                    {!item.isCurrent && (
                      <button
                        type="button"
                        disabled={loading || busy || !projectId}
                        className="absolute top-3.5 right-4 cursor-pointer text-xs text-primary hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                        onClick={() => setRestoreTarget(item)}
                      >
                        还原
                      </button>
                    )}
                  </div>
                )
              })}

              {!loading && versions.length === 0 && (
                <div className="project-history-dialog__empty flex flex-1 items-center justify-center py-20 text-xs text-muted-foreground">
                  暂无历史记录
                </div>
              )}

              {versions.length > 0 && (
                <div className="project-history-dialog__timeline-end py-9 text-center text-xs text-muted-foreground/60">
                  到底了
                </div>
              )}
            </aside>

            {loading && (
              <div
                aria-label="加载中"
                className="absolute inset-0 z-30 flex items-center justify-center bg-background/55"
              >
                <Loader2 className="size-6 animate-spin text-primary" aria-hidden="true" />
              </div>
            )}
      </div>

      <AlertDialog
        open={restoreTarget !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRestoreTarget(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>提示</AlertDialogTitle>
            <AlertDialogDescription>
              {restoreTarget
                ? hasPendingChanges
                  ? `当前项目有未保存的更改，还原至 ${formatHistoryTimestamp(restoreTarget.createdAtMs)} 的历史版本将覆盖当前未保存内容，确定要继续吗？`
                  : `确定要将项目还原至 ${formatHistoryTimestamp(restoreTarget.createdAtMs)} 的历史版本吗？`
                : ""}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleConfirmRestore()}>
              确定
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
