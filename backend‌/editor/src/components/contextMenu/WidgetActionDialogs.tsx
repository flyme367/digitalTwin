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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export type BoardTransferDialogState = {
  mode: "move" | "copy"
  ids: string[]
  sourceName: string
  name: string
  targetId: string
}

export type GroupMergeDialogState = {
  action: "move" | "merge"
  ids: string[]
  sourceName: string
  groups: Array<{ id: string; name: string }>
  targetId: string
}

export type WidgetActionDialogsProps = {
  projectName?: string
  boardName?: string
  moveTargetBoards: ReadonlyArray<{ id: string; name: string }>
  copyTargetBoards: ReadonlyArray<{ id: string; name: string }>
  transferDialog: BoardTransferDialogState | null
  onTransferDialogChange: (next: BoardTransferDialogState | null) => void
  onConfirmMoveToBoard?: (ids: string[], targetBoardId: string, name?: string) => void
  onConfirmCopyToBoard?: (ids: string[], targetBoardId: string, name?: string) => void
  groupDialog: GroupMergeDialogState | null
  onGroupDialogChange: (next: GroupMergeDialogState | null) => void
  onConfirmMoveToGroup?: (
    action: "move" | "merge",
    ids: string[],
    groupId: string,
    groupName: string,
  ) => void
}

/** Shared ShanHaiBi-style `移动组件`, `复制组件`, `移入到分组面板`, and `合并到分组面板` dialogs. */
export function WidgetActionDialogs({
  projectName = "当前项目",
  boardName = "",
  moveTargetBoards,
  copyTargetBoards,
  transferDialog,
  onTransferDialogChange,
  onConfirmMoveToBoard,
  onConfirmCopyToBoard,
  groupDialog,
  onGroupDialogChange,
  onConfirmMoveToGroup,
}: WidgetActionDialogsProps) {
  const isCopy = transferDialog?.mode === "copy"
  const transferBoards = isCopy ? copyTargetBoards : moveTargetBoards
  const canConfirmTransfer = Boolean(
    transferDialog &&
      transferDialog.targetId &&
      (transferDialog.ids.length !== 1 || transferDialog.name.trim()),
  )
  const submitTransfer = () => {
    if (!transferDialog || !canConfirmTransfer) return
    const singleName =
      transferDialog.ids.length === 1 ? transferDialog.name.trim() : undefined
    if (isCopy) {
      onConfirmCopyToBoard?.(transferDialog.ids, transferDialog.targetId, singleName)
    } else {
      onConfirmMoveToBoard?.(transferDialog.ids, transferDialog.targetId, singleName)
    }
    onTransferDialogChange(null)
  }

  return (
    <>
      {transferDialog && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) onTransferDialogChange(null)
          }}
        >
          <DialogContent className="w-[400px] max-w-[calc(100%-2rem)] gap-0 overflow-hidden p-0 sm:max-w-[400px]">
            <DialogHeader className="border-b border-border px-5 py-3.5 pr-11 text-center">
              <DialogTitle className="text-center text-sm font-medium">
                {isCopy ? "复制组件" : "移动组件"}
              </DialogTitle>
              <DialogDescription className="sr-only">
                {isCopy ? "选择目标看板并设置复制后的组件名称。" : "选择目标看板并设置组件名称。"}
              </DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-[85px_1fr] items-center gap-y-3 px-5 py-4 text-xs">
              <label htmlFor="widget-transfer-source">{isCopy ? "复制：" : "移动："}</label>
              <Input
                id="widget-transfer-source"
                className="h-8 text-xs"
                value={transferDialog.sourceName}
                disabled
              />
              <label htmlFor="widget-transfer-name">为：</label>
              <Input
                id="widget-transfer-name"
                className="h-8 text-xs"
                value={transferDialog.name}
                disabled={transferDialog.ids.length > 1}
                onChange={(event) =>
                  onTransferDialogChange({ ...transferDialog, name: event.target.value })
                }
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    submitTransfer()
                  }
                }}
              />
              {isCopy ? (
                <>
                  <span>项目：</span>
                  <Select value="__current__">
                    <SelectTrigger aria-label="项目" className="h-8 w-full text-xs">
                      <SelectValue placeholder="复制到项目" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__current__">{projectName || "当前项目"}</SelectItem>
                    </SelectContent>
                  </Select>
                </>
              ) : (
                <>
                  <label htmlFor="widget-transfer-current">当前看板：</label>
                  <Input
                    id="widget-transfer-current"
                    className="h-8 text-xs"
                    value={boardName}
                    disabled
                  />
                </>
              )}
              <span>{isCopy ? "看板：" : "目标看板："}</span>
              <Select
                value={transferDialog.targetId}
                onValueChange={(targetId) =>
                  onTransferDialogChange({ ...transferDialog, targetId })
                }
              >
                <SelectTrigger
                  aria-label={isCopy ? "看板" : "目标看板"}
                  className="h-8 w-full text-xs"
                >
                  <SelectValue placeholder={isCopy ? "复制到看板" : "请选择目标看板"} />
                </SelectTrigger>
                <SelectContent>
                  {transferBoards.map((target) => (
                    <SelectItem key={target.id} value={target.id}>
                      {target.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter className="m-0 flex-row items-center justify-between gap-2 rounded-none border-t border-border px-5 py-3 sm:justify-between">
              <span className={isCopy ? "text-[12px] text-[#7a7a7a]" : "invisible text-[12px]"}>
                *跨项目复制请使用快捷键Ctrl+C/V
              </span>
              <Button
                size="sm"
                className="w-[80px]"
                disabled={!canConfirmTransfer}
                onClick={submitTransfer}
              >
                确定
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {groupDialog && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) onGroupDialogChange(null)
          }}
        >
          <DialogContent className="w-[400px] max-w-[calc(100%-2rem)] gap-0 overflow-hidden p-0 sm:max-w-[400px]">
            <DialogHeader className="border-b border-border px-5 py-3.5 pr-11 text-center">
              <DialogTitle className="text-center text-sm font-medium">
                {groupDialog.action === "merge" ? "合并到分组面板" : "移入到分组面板"}
              </DialogTitle>
              <DialogDescription className="sr-only">选择目标分组面板。</DialogDescription>
            </DialogHeader>
            <div className="grid grid-cols-[80px_1fr] items-center gap-y-3 px-5 py-4 text-xs">
              <label htmlFor="widget-group-source">
                {groupDialog.action === "merge" ? "合并：" : "移入："}
              </label>
              <Input
                id="widget-group-source"
                className="h-8 text-xs"
                value={groupDialog.sourceName}
                disabled
              />
              <span>到</span>
              <Select
                value={groupDialog.targetId}
                onValueChange={(targetId) => onGroupDialogChange({ ...groupDialog, targetId })}
              >
                <SelectTrigger aria-label="到" className="h-8 w-full text-xs">
                  <SelectValue placeholder="选择分组面板" />
                </SelectTrigger>
                <SelectContent>
                  {groupDialog.groups.map((group) => (
                    <SelectItem key={group.id} value={group.id}>
                      {group.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter className="m-0 rounded-none border-t border-border px-5 py-3">
              <Button
                size="sm"
                className="w-[80px]"
                disabled={!groupDialog.targetId || groupDialog.groups.length === 0}
                onClick={() => {
                  const group = groupDialog.groups.find((item) => item.id === groupDialog.targetId)
                  if (group) {
                    onConfirmMoveToGroup?.(groupDialog.action, groupDialog.ids, group.id, group.name)
                  }
                  onGroupDialogChange(null)
                }}
              >
                确定
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  )
}
