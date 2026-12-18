import { useId, useState, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"

export function RenameDialog({ subject, currentName, onClose, onRename }: {
  subject: string
  currentName: string
  onClose: () => void
  onRename: (name: string) => void
}) {
  const id = useId()
  const [name, setName] = useState(currentName)
  const [invalid, setInvalid] = useState(false)

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const value = name.trim()
    if (!value || Array.from(value).length > 120 || /\p{Cc}/u.test(value)) {
      setInvalid(true)
      return
    }
    onRename(value)
    onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex max-h-[86dvh] w-[440px] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[440px]">
        <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
          <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
            <DialogTitle className="text-sm font-semibold">重命名{subject}</DialogTitle>
            <DialogDescription className="sr-only">输入{subject}的新名称。</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3.5 px-5 py-4 text-xs">
            <FieldGroup className="gap-3.5">
              <Field data-invalid={invalid || undefined}>
                <FieldLabel htmlFor={id} className="text-xs">{subject}名称</FieldLabel>
                <Input id={id} value={name} required maxLength={240} aria-invalid={invalid}
                  aria-describedby={invalid ? `${id}-error` : undefined}
                  className="h-8 text-xs"
                  onChange={(event) => { setName(event.target.value); setInvalid(false) }} />
                {invalid && <FieldError id={`${id}-error`} className="text-xs">请输入 1 到 120 个字符。</FieldError>}
              </Field>
            </FieldGroup>
          </div>
          <DialogFooter className="m-0 mx-0 mb-0 shrink-0 rounded-none border-t border-border bg-muted/50 px-5 py-3">
            <DialogClose asChild><Button variant="outline" size="sm" type="button">取消</Button></DialogClose>
            <Button type="submit" size="sm">确认</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
