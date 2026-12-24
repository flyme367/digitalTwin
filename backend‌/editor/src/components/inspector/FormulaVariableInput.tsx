import { useEffect, useMemo, useRef, useState } from "react"
import { Input } from "@/components/ui/input"
import type { DataSourceDef, ProjectParamItem } from "@/lib/api"
import type { EditableLayer } from "@/lib/editorTypes"
import {
  applyFormulaAutocompleteSelection,
  collectFormulaVariableGroups,
  detectActiveFormulaToken,
  filterFormulaVariableGroups,
  type FormulaVariableItem,
} from "@/lib/formulaAutocomplete"
import { cn } from "@/lib/utils"

export type FormulaVariableInputProps = {
  id?: string
  value: string
  onChange: (nextValue: string) => void
  placeholder?: string
  disabled?: boolean
  ariaLabel?: string
  className?: string
  layer?: EditableLayer | null
  projectParams?: readonly ProjectParamItem[]
  dataSources?: readonly DataSourceDef[]
}

/**
 * Interaction formula / dynamic-value input with an interactive `{:` variable autocomplete
 * dropdown categorized into current component Payload fields and project parameters.
 */
export function FormulaVariableInput({
  id,
  value,
  onChange,
  placeholder,
  disabled = false,
  ariaLabel,
  className,
  layer,
  projectParams,
  dataSources,
}: FormulaVariableInputProps) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [caretPos, setCaretPos] = useState(value.length)
  const [isFocused, setIsFocused] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [dismissedAtStart, setDismissedAtStart] = useState<number | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)

  const groups = useMemo(
    () => collectFormulaVariableGroups({ layer, projectParams, dataSources }),
    [layer, projectParams, dataSources],
  )

  const effectiveCaretPos = isFocused ? Math.min(caretPos, value.length) : value.length
  const activeToken = useMemo(
    () => detectActiveFormulaToken(value, effectiveCaretPos),
    [value, effectiveCaretPos],
  )
  const tokenOpen =
    !disabled && isFocused && activeToken !== null && dismissedAtStart !== activeToken.start
  const isOpen = !disabled && (manualOpen || tokenOpen)

  const filteredGroups = useMemo(
    () => filterFormulaVariableGroups(groups, activeToken?.query ?? ""),
    [groups, activeToken?.query],
  )

  const flatItems = useMemo<FormulaVariableItem[]>(
    () => filteredGroups.flatMap((g) => g.items),
    [filteredGroups],
  )

  const clampedActiveIndex =
    flatItems.length === 0 ? -1 : Math.max(0, Math.min(activeIndex, flatItems.length - 1))

  useEffect(() => {
    if (!isOpen) return
    const handlePointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setManualOpen(false)
        if (activeToken) setDismissedAtStart(activeToken.start)
      }
    }
    document.addEventListener("mousedown", handlePointerDown)
    return () => document.removeEventListener("mousedown", handlePointerDown)
  }, [isOpen, activeToken])

  const selectItem = (item: FormulaVariableItem) => {
    const pos = inputRef.current?.selectionStart ?? caretPos
    const { nextValue, nextCaret } = applyFormulaAutocompleteSelection(value, pos, item.token)
    onChange(nextValue)
    setCaretPos(nextCaret)
    setManualOpen(false)
    setDismissedAtStart(null)
    setActiveIndex(0)
    requestAnimationFrame(() => {
      const el = inputRef.current
      if (!el) return
      el.focus()
      el.setSelectionRange(nextCaret, nextCaret)
    })
  }

  return (
    <div ref={containerRef} className="relative min-w-0 flex-1">
      <Input
        ref={inputRef}
        id={id}
        value={value}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-autocomplete="list"
        aria-expanded={isOpen}
        aria-controls={isOpen && id ? `${id}-autocomplete` : undefined}
        placeholder={placeholder}
        className={cn("pr-7", className)}
        onFocus={(event) => {
          setIsFocused(true)
          setCaretPos(event.currentTarget.selectionStart ?? value.length)
        }}
        onBlur={(event) => {
          if (
            event.relatedTarget instanceof Node &&
            containerRef.current?.contains(event.relatedTarget)
          ) {
            return
          }
          setIsFocused(false)
          setManualOpen(false)
        }}
        onChange={(event) => {
          const nextVal = event.target.value
          const nextCaret = event.target.selectionStart ?? nextVal.length
          setCaretPos(nextCaret)
          setActiveIndex(0)
          const tok = detectActiveFormulaToken(nextVal, nextCaret)
          if (!tok || tok.start !== dismissedAtStart) {
            setDismissedAtStart(null)
          }
          onChange(nextVal)
        }}
        onClick={(event) => {
          setCaretPos(event.currentTarget.selectionStart ?? value.length)
        }}
        onKeyUp={(event) => {
          if (
            event.key === "ArrowLeft" ||
            event.key === "ArrowRight" ||
            event.key === "Home" ||
            event.key === "End"
          ) {
            setCaretPos(event.currentTarget.selectionStart ?? value.length)
          }
        }}
        onKeyDown={(event) => {
          if (!isOpen || flatItems.length === 0) return
          if (event.key === "ArrowDown") {
            event.preventDefault()
            setActiveIndex((cur) => (cur + 1) % flatItems.length)
          } else if (event.key === "ArrowUp") {
            event.preventDefault()
            setActiveIndex((cur) => (cur - 1 + flatItems.length) % flatItems.length)
          } else if (event.key === "Enter" || event.key === "Tab") {
            const chosen = flatItems[clampedActiveIndex]
            if (chosen) {
              event.preventDefault()
              selectItem(chosen)
            }
          } else if (event.key === "Escape") {
            event.preventDefault()
            setManualOpen(false)
            if (activeToken) setDismissedAtStart(activeToken.start)
          }
        }}
      />
      <button
        type="button"
        tabIndex={-1}
        disabled={disabled}
        aria-label="插入变量（Payload 字段与项目参数）"
        title="插入 {:} 变量（Payload 字段 / 项目参数）"
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          setDismissedAtStart(null)
          setActiveIndex(0)
          setManualOpen((prev) => !prev)
          inputRef.current?.focus()
        }}
        className={cn(
          "absolute top-1/2 right-1 -translate-y-1/2 rounded-[2px] px-1 py-0.5 font-mono text-[10px] leading-none transition-colors",
          isOpen
            ? "bg-primary text-primary-foreground"
            : "text-muted-foreground hover:bg-secondary hover:text-foreground",
        )}
      >
        {"{:"}
      </button>

      {isOpen && (
        <div
          id={id ? `${id}-autocomplete` : undefined}
          role="menu"
          aria-label="公式变量补全列表"
          data-formula-autocomplete="true"
          className="absolute top-full right-0 left-0 z-[90] mt-1 max-h-56 overflow-y-auto rounded-[2px] border border-border bg-popover p-1 text-xs shadow-lg"
        >
          {filteredGroups.length === 0 ? (
            <div className="px-2 py-2 text-[11px] text-muted-foreground">
              无匹配的 Payload 字段或项目参数
            </div>
          ) : (
            (() => {
              let runningIdx = 0
              return filteredGroups.map((group) => (
                <div
                  key={group.id}
                  data-formula-category={group.id}
                  className="mb-1 last:mb-0"
                >
                  <div className="px-2 py-1 text-[10px] font-medium text-muted-foreground">
                    {group.title}
                  </div>
                  <div className="flex flex-col gap-0.5">
                    {group.items.map((item) => {
                      const itemIdx = runningIdx
                      runningIdx += 1
                      const isHighlighted = itemIdx === clampedActiveIndex
                      return (
                        <button
                          key={item.id}
                          type="button"
                          role="menuitem"
                          aria-current={isHighlighted ? "true" : undefined}
                          data-formula-token={item.token}
                          onMouseDown={(event) => {
                            event.preventDefault()
                            selectItem(item)
                          }}
                          onMouseEnter={() => setActiveIndex(itemIdx)}
                          className={cn(
                            "flex w-full items-center justify-between gap-2 rounded-[2px] px-2 py-1 text-left transition-colors",
                            isHighlighted
                              ? "bg-primary text-primary-foreground"
                              : "text-popover-foreground hover:bg-secondary",
                          )}
                        >
                          <span className="truncate font-mono text-[11px]">{item.token}</span>
                          <span
                            className={cn(
                              "shrink-0 truncate text-[10px]",
                              isHighlighted
                                ? "text-primary-foreground/85"
                                : "text-muted-foreground",
                            )}
                          >
                            {item.label}
                            {item.category === "param" && item.description
                              ? ` ${item.description}`
                              : ""}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                </div>
              ))
            })()
          )}
        </div>
      )}
    </div>
  )
}
