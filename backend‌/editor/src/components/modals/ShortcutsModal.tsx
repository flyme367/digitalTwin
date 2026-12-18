import { Fragment } from "react"
import { Keyboard } from "lucide-react"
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
import { Kbd, KbdGroup } from "@/components/ui/kbd"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  EDITOR_SHORTCUT_GROUPS,
  EDITOR_SHORTCUTS,
  type ShortcutGroup,
  type ShortcutItem,
} from "@/lib/editorShortcuts"

export { EDITOR_SHORTCUT_GROUPS, EDITOR_SHORTCUTS, type ShortcutGroup, type ShortcutItem }

export type ShortcutsModalProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
}

export function ShortcutsModal({ open, onOpenChange }: ShortcutsModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[82dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[460px]">
        <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
          <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
            <Keyboard className="size-4 text-primary" aria-hidden="true" />
            快捷键列表
          </DialogTitle>
          <DialogDescription className="text-xs">
            macOS 系统下可将 Ctrl 替换为 ⌘ Command 键触发对应快捷操作。
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="min-h-0 max-h-[480px] flex-1 overflow-hidden [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
          <div className="flex flex-col p-4">
            <section className="flex flex-col">
              <div className="flex flex-col divide-y divide-border/50 rounded border border-border">
                {EDITOR_SHORTCUTS.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 px-3 py-1.5 text-xs hover:bg-secondary/40"
                  >
                    <span className="truncate text-card-foreground">{item.label}</span>
                    <div className="flex shrink-0 items-center gap-1">
                      {item.combos.map((combo, comboIdx) => (
                        <Fragment key={combo.join("+")}>
                          {comboIdx > 0 && <span className="text-muted-foreground">/</span>}
                          <KbdGroup>
                            {combo.map((key, keyIdx) => (
                              <Fragment key={key}>
                                {keyIdx > 0 && <span className="text-muted-foreground">+</span>}
                                <Kbd>{key}</Kbd>
                              </Fragment>
                            ))}
                          </KbdGroup>
                        </Fragment>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </div>
        </ScrollArea>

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
