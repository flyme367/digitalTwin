import { createContext, useContext, useState, type ReactNode } from "react"
import { SHANHAIBI_TOOLTIPS } from "@/lib/shanhaibiTooltips"
import {
  ChevronDown,
  X,
} from "lucide-react"
import {
  SHANHAIBI_OPTION_MENU_CONTENT_CLASS,
  SHANHAIBI_OPTION_MENU_ITEM_CLASS,
  SHANHAIBI_SECTION_BTN_MENU_CLASS,
  ShanhaibiLockOutlinedIcon,
  ShanhaibiMoreVerticalDotsIcon,
  ShanhaibiResetRollbackIcon,
  ShanhaibiUnlockOutlinedIcon,
} from "@/components/inspector/optionMenuPrimitives"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
} from "@/components/ui/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Switch } from "@/components/ui/switch"
import {
  ColorPickerPopover,
  isCssGradientColor,
} from "@/components/inspector/ColorPickerPopover"
import {
  OptionRoleMenuTrigger,
  slugifyOptionKey,
  useOptionRoleContext,
  useOptionRowRoleState,
  type OptionRoleDescriptor,
} from "@/components/inspector/OptionRoleMenu"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"

export const MAX_COORDINATE = 10_000
export const MIN_POSITIVE_F32 = 2 ** -149
export const DEFAULT_BOARD_BACKGROUND = "#1c222a"

export const QUICK_COLOR_SWATCHES = [
  "#1c222a",
  "#131415",
  "#0b1220",
  "#102a43",
  "#0089ff",
  "#00c48c",
  "#7c5cff",
  "#f59e0b",
] as const

export function normalizeSixHex(color: string | null | undefined): string | null {
  if (typeof color !== "string") return null
  const text = color.trim()
  if (!text) return null
  const hex = text.replace(/^#/, "")
  if (/^[\da-fA-F]{6}$/.test(hex)) return `#${hex.toUpperCase()}`
  if (/^[\da-fA-F]{3}$/.test(hex)) {
    return `#${[...hex].map((part) => part.repeat(2)).join("").toUpperCase()}`
  }
  if (/^[\da-fA-F]{8}$/.test(hex)) return `#${hex.slice(0, 6).toUpperCase()}`
  return null
}

export function normalizeHexPreservingAlpha(color: string | null | undefined): string | null {
  if (typeof color !== "string") return null
  const text = color.trim()
  if (!text) return null
  if (isCssGradientColor(text)) return text
  const hex = text.replace(/^#/, "")
  if (/^[\da-fA-F]{8}$/.test(hex)) return `#${hex.toUpperCase()}`
  if (/^[\da-fA-F]{4}$/.test(hex)) {
    return `#${[...hex].map((part) => part.repeat(2)).join("").toUpperCase()}`
  }
  if (/^[\da-fA-F]{6}$/.test(hex)) return `#${hex.toUpperCase()}`
  if (/^[\da-fA-F]{3}$/.test(hex)) {
    return `#${[...hex].map((part) => part.repeat(2)).join("").toUpperCase()}`
  }
  if (/^rgba?\(/i.test(text) || text.toLowerCase() === "transparent") return text
  return null
}

export function hexToRgbChannels(hex6: string): { r: number; g: number; b: number } {
  const normalized = normalizeSixHex(hex6) ?? "#000000"
  return {
    r: parseInt(normalized.slice(1, 3), 16),
    g: parseInt(normalized.slice(3, 5), 16),
    b: parseInt(normalized.slice(5, 7), 16),
  }
}

export function rgbChannelsToHex(r: number, g: number, b: number): string {
  const channel = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, "0")
      .toUpperCase()
  return `#${channel(r)}${channel(g)}${channel(b)}`
}

/** 山海鲸官方 `ant-design-question-circle-outlined` 问号图标与顶部气泡提示（`.tip-icon` + `.el-popper.is-light` 1:1 复刻）。 */
export function ShanhaibiQuestionCircleIcon({ className }: { className?: string }) {
  return (
    <svg
      preserveAspectRatio="xMidYMid meet"
      viewBox="0 0 1024 1024"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M512 64C264.6 64 64 264.6 64 512s200.6 448 448 448s448-200.6 448-448S759.4 64 512 64zm0 820c-205.4 0-372-166.6-372-372s166.6-372 372-372s372 166.6 372 372s-166.6 372-372 372z"
      />
      <path
        fill="currentColor"
        d="M623.6 316.7C593.6 290.4 554 276 512 276s-81.6 14.5-111.6 40.7C369.2 344 352 380.7 352 420v7.6c0 4.4 3.6 8 8 8h48c4.4 0 8-3.6 8-8V420c0-44.1 43.1-80 96-80s96 35.9 96 80c0 31.1-22 59.6-56.1 72.7c-21.2 8.1-39.2 22.3-52.1 40.9c-13.1 19-19.9 41.8-19.9 64.9V620c0 4.4 3.6 8 8 8h48c4.4 0 8-3.6 8-8v-22.7a48.3 48.3 0 0 1 30.9-44.8c59-22.7 97.1-74.7 97.1-132.5c.1-39.3-17.1-76-48.3-103.3zM472 732a40 40 0 1 0 80 0a40 40 0 1 0-80 0z"
      />
    </svg>
  )
}

export function HelpTip({
  content,
  className,
}: {
  content: string
  className?: string
}) {
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <button
          type="button"
          className={cn(
            "tip-icon pointer-events-auto inline-flex shrink-0 cursor-default items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            className,
          )}
          aria-label={content}
        >
          <ShanhaibiQuestionCircleIcon />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={8}>
        <div className="max-w-[200px]">{content}</div>
      </TooltipContent>
    </Tooltip>
  )
}

export type InspectorSectionMenuAction = {
  label: string
  disabled?: boolean
  onSelect: () => void
}

export type InspectorStateSectionContextValue = {
  activeStateId: string
  isNonDefaultState: boolean
  geometryStateSynced: boolean
  onToggleGeometryStateSync?: () => void
  onResetSectionInState?: (sectionTitle: string) => void
}

const InspectorStateSectionContext = createContext<InspectorStateSectionContextValue | null>(null)

export function InspectorStateSectionProvider({
  value,
  children,
}: {
  value: InspectorStateSectionContextValue
  children: ReactNode
}) {
  return (
    <InspectorStateSectionContext.Provider value={value}>
      {children}
    </InspectorStateSectionContext.Provider>
  )
}

export function SectionCaret({ open, dimmed = false }: { open: boolean; dimmed?: boolean }) {
  return (
    <svg
      viewBox="0 0 8 8"
      className={cn(
        "size-2 shrink-0 fill-current text-muted-foreground transition-transform duration-150",
        dimmed && "text-[var(--editor-text-disabled)]",
        open && "rotate-90"
      )}
      aria-hidden="true"
    >
      <polygon points="2,1 7,4 2,7" />
    </svg>
  )
}

export function InspectorSection({
  title,
  open,
  onOpenChange,
  dimmed = false,
  tooltip,
  locked = false,
  onToggleLock,
  lockable = true,
  onReset,
  menuDisabled = false,
  switchControl,
  headerAction,
  extraMenuActions,
  children,
}: {
  title: string
  open: boolean
  onOpenChange: (open: boolean) => void
  dimmed?: boolean
  tooltip?: string
  locked?: boolean
  onToggleLock?: () => void
  lockable?: boolean
  onReset?: () => void
  menuDisabled?: boolean
  switchControl?: {
    checked: boolean
    disabled?: boolean
    ariaLabel: string
    onCheckedChange: (checked: boolean) => void
  }
  headerAction?: ReactNode
  extraMenuActions?: InspectorSectionMenuAction[]
  children?: ReactNode
}) {
  const [internalLocked, setInternalLocked] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const stateSectionCtx = useContext(InspectorStateSectionContext)
  const isSizePosSection = title === "大小&位置"
  const stateMenuActions: InspectorSectionMenuAction[] = []
  if (stateSectionCtx?.isNonDefaultState) {
    if (isSizePosSection && stateSectionCtx.onToggleGeometryStateSync) {
      stateMenuActions.push({
        label: stateSectionCtx.geometryStateSynced ? "改为按状态独立" : "跨状态同步尺寸位置",
        onSelect: stateSectionCtx.onToggleGeometryStateSync,
      })
    }
    if (stateSectionCtx.onResetSectionInState) {
      stateMenuActions.push({
        label: "恢复默认状态继承",
        onSelect: () => stateSectionCtx.onResetSectionInState?.(title),
      })
    }
  }
  const mergedExtraMenuActions =
    stateMenuActions.length > 0 || (extraMenuActions && extraMenuActions.length > 0)
      ? [...stateMenuActions, ...(extraMenuActions ?? [])]
      : undefined

  const effectiveLocked = onToggleLock ? locked : locked || internalLocked
  const isExternallyForcedLocked = !onToggleLock && locked
  const canToggleLock = lockable
  const handleToggleLock =
    onToggleLock ??
    (() => {
      if (isExternallyForcedLocked) return
      setInternalLocked((prev) => !prev)
    })

  const hasMenu = Boolean(
    canToggleLock || onReset || (mergedExtraMenuActions && mergedExtraMenuActions.length > 0)
  )

  return (
    <Collapsible open={open} onOpenChange={onOpenChange}>
      <div
        className="group/section flex h-9 items-center gap-1.5 bg-card px-2.5 text-xs font-bold text-card-foreground"
        onContextMenu={(event) => {
          if (menuDisabled || !hasMenu) return
          event.preventDefault()
          setMenuOpen(true)
        }}
      >
        <div className="flex h-full min-w-0 flex-1 items-center gap-1">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <SectionCaret open={open} dimmed={dimmed} />
              <span
                className={cn(
                  "truncate",
                  dimmed && "text-[var(--editor-text-disabled)]"
                )}
              >
                {title}
              </span>
              {effectiveLocked && (
                <ShanhaibiLockOutlinedIcon
                  className="size-3 text-muted-foreground"
                  ariaLabel="已锁定"
                />
              )}
            </button>
          </CollapsibleTrigger>
          {tooltip && (
            <HelpTip
              content={tooltip}
              className={
                dimmed
                  ? "text-[var(--editor-text-disabled)] hover:text-muted-foreground"
                  : undefined
              }
            />
          )}
          <CollapsibleTrigger asChild>
            <button
              type="button"
              tabIndex={-1}
              aria-hidden="true"
              className="h-full min-w-1 flex-1"
            />
          </CollapsibleTrigger>
        </div>
        {switchControl && (
          <Switch
            size="sm"
            checked={switchControl.checked}
            disabled={switchControl.disabled || effectiveLocked}
            aria-label={switchControl.ariaLabel}
            onCheckedChange={switchControl.onCheckedChange}
          />
        )}
        {headerAction}
        {hasMenu && (
          <DropdownMenu
            open={menuOpen}
            onOpenChange={(next) => setMenuOpen(!menuDisabled && next)}
          >
            <DropdownMenuTrigger asChild disabled={menuDisabled}>
              <button
                type="button"
                disabled={menuDisabled}
                title="扩展设置"
                aria-label={`${title}菜单`}
                className={cn(
                  SHANHAIBI_SECTION_BTN_MENU_CLASS,
                  dimmed && "opacity-35"
                )}
              >
                <ShanhaibiMoreVerticalDotsIcon />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              side="bottom"
              sideOffset={4}
              className={SHANHAIBI_OPTION_MENU_CONTENT_CLASS}
            >
              <DropdownMenuGroup>
                {canToggleLock && (
                  <DropdownMenuItem
                    disabled={isExternallyForcedLocked}
                    className={SHANHAIBI_OPTION_MENU_ITEM_CLASS}
                    onSelect={handleToggleLock}
                  >
                    {effectiveLocked ? (
                      <ShanhaibiUnlockOutlinedIcon className="text-muted-foreground" />
                    ) : (
                      <ShanhaibiLockOutlinedIcon className="text-muted-foreground" />
                    )}
                    <span>{effectiveLocked ? "解锁" : "锁定"}</span>
                  </DropdownMenuItem>
                )}
                {onReset && (
                  <DropdownMenuItem
                    disabled={effectiveLocked}
                    className={SHANHAIBI_OPTION_MENU_ITEM_CLASS}
                    onSelect={onReset}
                  >
                    <ShanhaibiResetRollbackIcon className="text-muted-foreground" />
                    <span>重置</span>
                  </DropdownMenuItem>
                )}
                {mergedExtraMenuActions?.map((action) => (
                  <DropdownMenuItem
                    key={action.label}
                    disabled={action.disabled || effectiveLocked}
                    className={SHANHAIBI_OPTION_MENU_ITEM_CLASS}
                    onSelect={action.onSelect}
                  >
                    {action.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      <CollapsibleContent
        className={cn(
          "border-t border-border bg-background",
          effectiveLocked && "pointer-events-none opacity-60 select-none"
        )}
        aria-disabled={effectiveLocked || undefined}
        inert={effectiveLocked || undefined}
      >
        {effectiveLocked ? (
          <fieldset disabled className="m-0 block min-w-0 border-0 p-0">
            {children}
          </fieldset>
        ) : (
          children
        )}
      </CollapsibleContent>
    </Collapsible>
  )
}

export type PropertyQuickAction =
  | "conditional"
  | "snippet"
  | "animate"
  | "propDataSource"
  | "dataField"

export function PropertyRowMenu({
  label,
  optionKey,
  disabled = false,
  onReset,
  onQuickAction,
  roleDescriptor,
  className,
}: {
  label: string
  optionKey?: string
  disabled?: boolean
  onReset?: () => void
  onQuickAction?: (action: PropertyQuickAction) => void
  roleDescriptor?: Partial<OptionRoleDescriptor>
  className?: string
}) {
  const descriptor: OptionRoleDescriptor = {
    optionKey: roleDescriptor?.optionKey ?? optionKey ?? slugifyOptionKey(label),
    label,
    onReset,
    ...roleDescriptor,
  }
  return (
    <OptionRoleMenuTrigger
      descriptor={descriptor}
      disabled={disabled}
      onLegacyQuickAction={onQuickAction}
      className={className}
    />
  )
}

/** Rounds IEEE-754 f32-widened floats (e.g. `Math.fround(1.2)`) back to clean decimals for display. */
export function formatF32DisplayValue(value: number): number {
  if (!Number.isFinite(value) || value === 0) return 0
  if (Number.isInteger(value)) return value
  if (Math.fround(value) === value) {
    for (const digits of [6, 7] as const) {
      const candidate = Number(value.toPrecision(digits))
      if (Math.fround(candidate) === value) {
        return candidate
      }
    }
  }
  return value
}

export function ValidatedNumberInput({
  id,
  value,
  min,
  max,
  step = "any",
  integer = false,
  disabled = false,
  prefix,
  suffix,
  ariaLabel,
  className,
  onCommit,
}: {
  id: string
  value: number
  min: number
  max: number
  step?: string | number
  integer?: boolean
  disabled?: boolean
  prefix?: string
  suffix?: string
  ariaLabel?: string
  className?: string
  onCommit: (next: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)

  function isValid(text: string): boolean {
    if (text.trim() === "") return false
    const numeric = Number(text)
    if (!Number.isFinite(numeric)) return false
    if (integer && !Number.isInteger(numeric)) return false
    return numeric >= min && numeric <= max
  }

  function commitDraft() {
    if (draft === null) return
    const trimmed = draft.trim()
    setDraft(null)
    if (!trimmed) return
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) return
    const normalized = integer ? Math.round(parsed) : parsed
    const rawClamped = Math.min(max, Math.max(min, normalized))
    const clamped = rawClamped === 0 ? 0 : rawClamped
    if (!Object.is(clamped, value)) {
      onCommit(clamped)
    }
  }

  const invalid = draft !== null && !isValid(draft)

  return (
    <InputGroup
      className={cn(
        "h-6 rounded-[2px] has-[>[data-align=inline-end]]:[&>input]:pr-0.5 has-[>[data-align=inline-start]]:[&>input]:pl-0.5",
        className,
        disabled && "opacity-50"
      )}
      data-disabled={disabled || undefined}
    >
      {prefix && (
        <InputGroupAddon align="inline-start" className="pl-1 pr-0.5 text-[11px]">
          {prefix}
        </InputGroupAddon>
      )}
      <InputGroupInput
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={draft ?? formatF32DisplayValue(value)}
        disabled={disabled}
        aria-label={ariaLabel}
        aria-invalid={invalid}
        className="h-6 w-full min-w-0 px-1 text-xs tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
        onChange={(event) => {
          const text = event.target.value
          setDraft(text)
          if (isValid(text)) {
            const numeric = Number(text)
            onCommit(numeric === 0 ? 0 : numeric)
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault()
            commitDraft()
          } else if (event.key === "Escape") {
            setDraft(null)
          }
        }}
        onBlur={commitDraft}
      />
      {suffix && (
        <InputGroupAddon align="inline-end" className="pl-0.5 pr-1 text-[11px]">
          {suffix}
        </InputGroupAddon>
      )}
    </InputGroup>
  )
}

export function ColorPickerRow({
  id,
  label,
  tooltip,
  value,
  fallbackHex,
  disabled = false,
  compact = false,
  allowGradient = true,
  onChange,
  onReset,
  rowMenu,
  roleDescriptor,
  onQuickAction,
  hideRoleMenu = false,
}: {
  id: string
  label: string
  tooltip?: string
  value: string | null | undefined
  fallbackHex: string
  disabled?: boolean
  canReset?: boolean
  compact?: boolean
  allowGradient?: boolean
  onChange: (hex: string) => void
  onReset?: () => void
  rowMenu?: ReactNode
  roleDescriptor?: Partial<OptionRoleDescriptor>
  onQuickAction?: (action: PropertyQuickAction) => void
  hideRoleMenu?: boolean
}) {
  const [open, setOpen] = useState(false)
  const gradientActive = isCssGradientColor(value)
  const resolvedColor = gradientActive
    ? (value as string).trim()
    : (normalizeHexPreservingAlpha(value) ?? fallbackHex)
  const ctx = useOptionRoleContext()
  const showRoleTrigger = !compact && !hideRoleMenu && (ctx ? ctx.inStyleTab : true)
  const descriptor: OptionRoleDescriptor = {
    optionKey: roleDescriptor?.optionKey ?? id ?? slugifyOptionKey(label),
    label,
    valueKind: "color",
    currentValue: resolvedColor,
    defaultValue: fallbackHex,
    onApplyValue: (next) => {
      if (typeof next === "string" && (next.startsWith("#") || isCssGradientColor(next))) {
        onChange(next)
      }
    },
    onReset: onReset ?? (() => onChange(fallbackHex)),
    ...roleDescriptor,
  }
  const roleState = useOptionRowRoleState(descriptor)

  return (
    <Field
      orientation="horizontal"
      className={cn("group/field gap-1", roleState.hasDiyConnection && "has-diy-connection")}
      data-disabled={disabled || undefined}
    >
      {!compact && (
        <div
          onContextMenu={roleState.openMenuOnContextMenu}
          className={cn(
            "option-group-label relative flex h-6 w-[var(--panel-label-w,100px)] flex-none items-center gap-1 pr-1 select-none",
            showRoleTrigger && "group-hover/field:pr-5",
            roleState.menuOpen && "pr-5",
            roleState.isHighlightedBlue && "[&_*]:!text-primary",
            !roleState.isHighlightedBlue && roleState.hasDiyConnection && "[&_*]:!text-[#34d399]",
          )}
        >
          <FieldLabel
            htmlFor={id}
            title={label}
            className="min-w-0 max-w-full overflow-hidden text-xs font-normal text-[var(--editor-text-regular)]"
          >
            <span className="block min-w-0 truncate">{label}</span>
          </FieldLabel>
          {tooltip && <HelpTip content={tooltip} />}
          {showRoleTrigger && (
            <OptionRoleMenuTrigger
              descriptor={descriptor}
              disabled={disabled}
              open={roleState.menuOpen}
              onOpenChange={roleState.setMenuOpen}
              onLegacyQuickAction={onQuickAction}
              className="absolute top-1/2 right-0.5 -translate-y-1/2"
            />
          )}
        </div>
      )}
      <div className="option-content relative flex min-w-0 flex-1 items-center gap-1">
        <div
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1",
            roleState.isMasked && "pointer-events-none opacity-60 blur-[2px] select-none",
          )}
        >
          <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
              <button
                id={id}
                type="button"
                disabled={disabled}
                aria-label={`选择${label}`}
                className="flex h-6 w-11 items-center justify-between rounded-[2px] border border-input bg-background px-1.5 transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span
                  className="h-3.5 w-4 rounded-[1px] border border-border"
                  style={{ background: resolvedColor }}
                  aria-hidden="true"
                />
                <ChevronDown
                  className="size-3 shrink-0 text-muted-foreground"
                  aria-hidden="true"
                />
              </button>
            </PopoverTrigger>
            <PopoverContent
              side="left"
              align="center"
              sideOffset={8}
              collisionPadding={12}
              className="max-h-[calc(100vh-24px)] w-auto gap-3 overflow-y-auto rounded-[4px] border-[#3e3f40] bg-[#1e1e1e] p-4 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-normal text-foreground">
                  修改颜色
                </span>
                <button
                  type="button"
                  aria-label="关闭取色器"
                  className="flex size-6 items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:text-foreground"
                  onClick={() => setOpen(false)}
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>

              <ColorPickerPopover
                value={resolvedColor}
                allowGradient={allowGradient}
                onChange={(hexa) => onChange(hexa)}
                onConfirm={() => setOpen(false)}
              />
            </PopoverContent>
          </Popover>
          {!showRoleTrigger && rowMenu && <div className="ml-auto flex items-center">{rowMenu}</div>}
        </div>
        {roleState.maskOverlay}
      </div>
    </Field>
  )
}

/** 单行属性行：左标签（带悬停三点扩展菜单）+ 右控件，与山海鲸 XOption 对齐。 */
export function PropertyRow({
  label,
  tooltip,
  htmlFor,
  disabled,
  children,
  stacked = false,
  switchRow = false,
  roleDescriptor,
  onReset,
  onQuickAction,
  hideRoleMenu = false,
}: {
  label: string
  tooltip?: string
  htmlFor?: string
  disabled?: boolean
  children: ReactNode
  stacked?: boolean
  switchRow?: boolean
  roleDescriptor?: Partial<OptionRoleDescriptor>
  onReset?: () => void
  onQuickAction?: (action: PropertyQuickAction) => void
  hideRoleMenu?: boolean
}) {
  const ctx = useOptionRoleContext()
  const showRoleTrigger = !hideRoleMenu && (ctx ? ctx.inStyleTab : true)
  const descriptor: OptionRoleDescriptor = {
    optionKey: roleDescriptor?.optionKey ?? htmlFor ?? slugifyOptionKey(label),
    label,
    onReset,
    ...roleDescriptor,
  }
  const roleState = useOptionRowRoleState(descriptor)

  return (
    <Field
      orientation={stacked ? "vertical" : "horizontal"}
      className={cn(
        "group/field gap-1",
        stacked ? undefined : "*:data-[slot=field-label]:flex-none",
        roleState.hasDiyConnection && "has-diy-connection",
      )}
      data-disabled={disabled || undefined}
    >
      <div
        onContextMenu={roleState.openMenuOnContextMenu}
        className={cn(
          "panel-label option-group-label relative flex items-center gap-1 select-none",
          stacked
            ? "min-h-5 w-full pr-5"
            : switchRow
              ? "min-h-6 min-w-0 flex-1 pr-2"
              : "min-h-6 w-[var(--panel-label-w,100px)] flex-none pr-1",
          !stacked && showRoleTrigger && "group-hover/field:pr-5",
          !stacked && roleState.menuOpen && "pr-5",
          roleState.isHighlightedBlue && "[&_*]:!text-primary",
          !roleState.isHighlightedBlue && roleState.hasDiyConnection && "[&_*]:!text-[#34d399]",
        )}
      >
        <FieldLabel
          htmlFor={htmlFor}
          title={label}
          className="min-w-0 max-w-full overflow-hidden text-xs font-normal text-[var(--editor-text-regular)]"
        >
          <span className="block min-w-0 truncate">{label}</span>
        </FieldLabel>
        {tooltip && <HelpTip content={tooltip} />}
        {showRoleTrigger && (
          <OptionRoleMenuTrigger
            descriptor={descriptor}
            disabled={disabled}
            open={roleState.menuOpen}
            onOpenChange={roleState.setMenuOpen}
            onLegacyQuickAction={onQuickAction}
            className="absolute top-1/2 right-0.5 -translate-y-1/2"
          />
        )}
      </div>
      {stacked ? (
        <div className="option-content relative w-full">
          <div className={cn(roleState.isMasked && "pointer-events-none opacity-60 blur-[2px] select-none")}>
            {children}
          </div>
          {roleState.maskOverlay}
        </div>
      ) : (
        <div
          className={cn(
            "option-content relative flex items-center gap-1",
            switchRow ? "w-auto shrink-0 justify-end" : "min-w-0 flex-1",
          )}
        >
          <div
            className={cn(
              "flex items-center gap-1",
              switchRow ? "w-auto shrink-0 justify-end" : "min-w-0 flex-1",
              roleState.isMasked && "pointer-events-none opacity-60 blur-[2px] select-none",
            )}
          >
            {children}
          </div>
          {roleState.maskOverlay}
        </div>
      )}
    </Field>
  )
}

/** `.panel-row` 结构的属性行：保留 `.panel-row > .panel-label + .panel-control` DOM 契约并接入山海鲸三点扩展菜单。 */
export function PanelOptionRow({
  htmlFor,
  label,
  tooltip,
  labelTitle,
  optionKey,
  disabled = false,
  switchRow = false,
  wideLabel = false,
  controlClassName,
  roleDescriptor,
  onReset,
  onQuickAction,
  hideRoleMenu = false,
  children,
}: {
  htmlFor?: string
  label: string
  tooltip?: string
  labelTitle?: string
  optionKey?: string
  disabled?: boolean
  switchRow?: boolean
  wideLabel?: boolean
  controlClassName?: string
  roleDescriptor?: Partial<OptionRoleDescriptor>
  onReset?: () => void
  onQuickAction?: (action: PropertyQuickAction) => void
  hideRoleMenu?: boolean
  children: ReactNode
}) {
  const ctx = useOptionRoleContext()
  const showRoleTrigger = !hideRoleMenu && (ctx ? ctx.inStyleTab : true)
  const resolvedKey = roleDescriptor?.optionKey ?? optionKey ?? htmlFor ?? slugifyOptionKey(label)
  const descriptor: OptionRoleDescriptor = {
    optionKey: resolvedKey,
    label,
    onReset,
    ...roleDescriptor,
  }
  const roleState = useOptionRowRoleState(descriptor)

  return (
    <div
      className={cn("panel-row group/field", roleState.hasDiyConnection && "has-diy-connection")}
      data-disabled={disabled || undefined}
    >
      <div
        onContextMenu={roleState.openMenuOnContextMenu}
        className={cn(
          switchRow
            ? "option-group-label relative flex min-h-6 min-w-0 flex-1 items-center gap-1 pr-2 text-xs font-normal text-[var(--editor-text-regular)] select-none data-[disabled=true]:opacity-50"
            : "panel-label option-group-label relative flex min-h-6 w-[var(--panel-label-w,100px)] flex-none items-center gap-1 pr-1 select-none data-[disabled=true]:opacity-50",
          !switchRow && wideLabel && "!w-[108px]",
          showRoleTrigger && "group-hover/field:pr-5",
          roleState.menuOpen && "pr-5",
          roleState.isHighlightedBlue && "!text-primary [&_*]:!text-primary",
          !roleState.isHighlightedBlue &&
            roleState.hasDiyConnection &&
            "!text-[#34d399] [&_*]:!text-[#34d399]",
        )}
        data-disabled={disabled || undefined}
        title={labelTitle ?? label}
      >
        {htmlFor ? (
          <FieldLabel
            htmlFor={htmlFor}
            className="min-w-0 max-w-full overflow-hidden text-xs font-normal text-[var(--editor-text-regular)]"
          >
            <span className="block min-w-0 truncate">{label}</span>
          </FieldLabel>
        ) : (
          <span className="block min-w-0 truncate">{label}</span>
        )}
        {tooltip && <HelpTip content={tooltip} />}
        {showRoleTrigger && (
          <OptionRoleMenuTrigger
            descriptor={descriptor}
            disabled={disabled}
            open={roleState.menuOpen}
            onOpenChange={roleState.setMenuOpen}
            onLegacyQuickAction={onQuickAction}
            className="absolute top-1/2 right-0.5 -translate-y-1/2"
          />
        )}
      </div>
      <div
        className={cn(
          "option-content relative",
          switchRow
            ? "flex w-auto shrink-0 items-center justify-end"
            : "panel-control",
          controlClassName,
          roleState.isMasked &&
            "[&>*:not(.menu-callback-tips)]:pointer-events-none [&>*:not(.menu-callback-tips)]:opacity-60 [&>*:not(.menu-callback-tips)]:blur-[2px] [&>*:not(.menu-callback-tips)]:select-none",
        )}
      >
        {children}
        {roleState.maskOverlay}
      </div>
    </div>
  )
}

export {
  Field,
  FieldContent,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldTitle,
  SHANHAIBI_TOOLTIPS,
}
