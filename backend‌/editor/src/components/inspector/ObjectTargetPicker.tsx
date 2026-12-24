import { useId, useState } from "react"
import { ChevronDown, Check } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { isObjectEffect, resolveInteractionTarget, type TargetCatalog, type SceneTarget } from "@/lib/twinTargets"

type Props = {
  catalog: TargetCatalog
  id?: string
  ariaLabel: string
  action: string
  target: string
  disabled?: boolean
  self?: boolean
  onChange: (value: string) => void
}

/** Only build the option list when opened. A batch editor may have hundreds of rows. */
export function ObjectTargetPicker({ catalog, id, ariaLabel, action, target, disabled, self, onChange }: Props) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const fx = isObjectEffect(action)
  const selected = resolveInteractionTarget(catalog, { action, target })
  const label = target === "__self__" ? "当前对象" : fx && target === "__all__"
    ? "全部匹配节点" : !target || target === "__board__" ? "选择目标对象" : catalog.display(target)
  const groups = new Map<string, SceneTarget[]>()
  if (open) {
    const needle = query.trim().toLowerCase()
    const add = (item: SceneTarget) => {
      if (!`${item.label} ${item.group} ${item.value}`.toLowerCase().includes(needle)) return
      const group = groups.get(item.group)
      if (group) group.push(item)
      else groups.set(item.group, [item])
    }
    if (self && !fx) add({ value: "__self__", label: "当前对象", group: "快捷选择" })
    if (fx) add({ value: "__all__", label: "全部匹配节点", group: "快捷选择" })
    for (const item of catalog.items) {
      if (action === "control-popup" && item.node) continue
      if (!fx || (item.node && item.node.kind !== "panorama")) add(item)
    }
  }
  return (
    <Popover open={open} onOpenChange={next => { setOpen(next); setQuery("") }}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" id={id} aria-controls={listId}
          aria-expanded={open} aria-label={ariaLabel} aria-invalid={!selected && Boolean(target)}
          disabled={disabled} title={label} className="w-full min-w-0 flex-1 justify-between">
          <span className="truncate">{label}</span>
          <ChevronDown aria-hidden="true" data-icon="inline-end" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" collisionPadding={8} className="flex w-80 max-w-[90vw] flex-col gap-1 p-2">
        <Input aria-label="搜索交互目标" placeholder="搜索组件、场景或物体" value={query}
          onChange={e => setQuery(e.target.value)} onKeyDown={e => {
            if (e.key === "ArrowDown") {
              e.preventDefault()
              document.getElementById(listId)?.querySelector("button")?.focus()
            }
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault()
              document.getElementById(listId)?.querySelector("button")?.click()
            }
            if (e.key !== "Escape") e.stopPropagation()
          }} />
        <div id={listId}
          className="min-h-0 max-h-72 overflow-y-auto overscroll-contain">
          {!groups.size && <div className="p-3 text-xs text-muted-foreground">未找到匹配对象</div>}
          {Array.from(groups, ([name, items]) => (
            <fieldset key={name} className="min-w-0">
              <legend className="truncate px-2 py-1 text-xs text-muted-foreground">{name}</legend>
              {items.map(item => (
                <Button key={item.value} type="button" variant="ghost" size="sm"
                  aria-pressed={selected === item.value}
                  onKeyDown={event => {
                    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return
                    event.preventDefault()
                    const choices = Array.from(document.getElementById(listId)?.querySelectorAll("button") ?? [])
                    const index = choices.indexOf(event.currentTarget)
                    choices[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus()
                  }}
                  className="w-full justify-start" title={item.label}
                  onClick={() => { onChange(item.value); setOpen(false); setQuery("") }}>
                  {selected === item.value && <Check aria-hidden="true" data-icon="inline-start" />}
                  <span className="truncate">{item.label}</span>
                </Button>
              ))}
            </fieldset>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}
