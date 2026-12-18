import { cn } from "@/lib/utils"

type IconProps = { className?: string; ariaLabel?: string }

/** 山海鲸配置栏 / 一级菜单三点图标 (`ep-more-filled`, rotated 90° to render vertical `⋮`) */
export function ShanhaibiMoreVerticalDotsIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 1024 1024"
      className={cn("size-[13px] shrink-0 rotate-90", className)}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M176 416a112 112 0 1 1 0 224a112 112 0 0 1 0-224zm336 0a112 112 0 1 1 0 224a112 112 0 0 1 0-224zm336 0a112 112 0 1 1 0 224a112 112 0 0 1 0-224z"
      />
    </svg>
  )
}

/** 山海鲸配置菜单重置回退箭头图标 (`ant-design-rollback-outlined`, `viewBox="0 0 1024 1024"`) */
export function ShanhaibiResetRollbackIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 1024 1024" className={cn("size-4 shrink-0", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M793 242H366v-74c0-6.7-7.7-10.4-12.9-6.3l-142 112a8 8 0 0 0 0 12.6l142 112c5.2 4.1 12.9.4 12.9-6.3v-74h415v470H175c-4.4 0-8 3.6-8 8v60c0 4.4 3.6 8 8 8h618c35.3 0 64-28.7 64-64V306c0-35.3-28.7-64-64-64z"
      />
    </svg>
  )
}

/** 山海鲸配置菜单锁定图标 (`ant-design:lock-outlined`, `viewBox="0 0 1024 1024"`) */
export function ShanhaibiLockOutlinedIcon({ className, ariaLabel }: IconProps) {
  return (
    <svg
      viewBox="0 0 1024 1024"
      className={cn("size-4 shrink-0", className)}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
    >
      <path
        fill="currentColor"
        d="M832 464h-68V240c0-70.7-57.3-128-128-128H388c-70.7 0-128 57.3-128 128v224h-68c-17.7 0-32 14.3-32 32v384c0 17.7 14.3 32 32 32h640c17.7 0 32-14.3 32-32V496c0-17.7-14.3-32-32-32M332 240c0-30.9 25.1-56 56-56h248c30.9 0 56 25.1 56 56v224H332zm460 600H232V536h560zM484 701v53c0 4.4 3.6 8 8 8h40c4.4 0 8-3.6 8-8v-53a48.01 48.01 0 1 0-56 0"
      />
    </svg>
  )
}

/** 山海鲸配置菜单解锁图标 (`ant-design:unlock-outlined`, `viewBox="0 0 1024 1024"`) */
export function ShanhaibiUnlockOutlinedIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 1024 1024" className={cn("size-4 shrink-0", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M832 464H332V240c0-30.9 25.1-56 56-56h248c30.9 0 56 25.1 56 56v40c0 4.4 3.6 8 8 8h56c4.4 0 8-3.6 8-8v-40c0-70.7-57.3-128-128-128H388c-70.7 0-128 57.3-128 128v224h-68c-17.7 0-32 14.3-32 32v384c0 17.7 14.3 32 32 32h640c17.7 0 32-14.3 32-32V496c0-17.7-14.3-32-32-32zm-40 376H232V536h560v304zM484 701v53c0 4.4 3.6 8 8 8h40c4.4 0 8-3.6 8-8v-53a48.01 48.01 0 1 0-56 0"
      />
    </svg>
  )
}

const SHANHAIBI_BTN_MENU_SHARED_CLASS =
  "btn-menu z-10 h-5 w-4 shrink-0 items-center justify-center rounded-[3px] text-muted-foreground hover:bg-accent hover:text-primary focus-visible:text-primary focus-visible:outline-none data-[state=open]:bg-accent data-[state=open]:text-primary disabled:pointer-events-none"

/** 配置行三点触发按钮（`.btn-menu`：默认隐藏，hover/focus/打开态显示） */
export const SHANHAIBI_ROW_BTN_MENU_CLASS = cn(
  SHANHAIBI_BTN_MENU_SHARED_CLASS,
  "hidden transition-colors focus-visible:flex group-hover/field:flex data-[state=open]:flex disabled:opacity-40",
)

/**
 * 一级配置菜单右侧三点触发按钮（`.btn-menu`：隐性三点，1:1 复刻山海鲸）。
 * 无边框轻量常态低对比度呈现，标题栏悬停/键盘聚焦/菜单展开时高亮。
 */
export const SHANHAIBI_SECTION_BTN_MENU_CLASS =
  "btn-menu z-10 flex h-5 w-4 shrink-0 items-center justify-center rounded-[3px] text-muted-foreground opacity-55 transition-[opacity,color,background-color] hover:bg-accent/60 hover:text-foreground hover:opacity-100 group-hover/section:opacity-90 group-hover/section:text-foreground/85 group-focus-within/section:opacity-100 focus-visible:opacity-100 focus-visible:text-primary focus-visible:outline-none data-[state=open]:opacity-100 data-[state=open]:bg-accent/60 data-[state=open]:text-foreground disabled:pointer-events-none disabled:opacity-25 group-hover/section:disabled:opacity-40"

/** 山海鲸 `.option-menu` 弹出菜单容器 1:1 样式 */
export const SHANHAIBI_OPTION_MENU_CONTENT_CLASS =
  "option-menu min-w-[128px] rounded-[3px] border border-[#3e3f40] bg-popover px-0 py-[5px] text-xs text-popover-foreground shadow-xl"

/** 山海鲸 `.option-menu` 菜单项 1:1 样式 */
export const SHANHAIBI_OPTION_MENU_ITEM_CLASS =
  "h-[26px] gap-2.5 rounded-none px-3 py-0 text-xs text-popover-foreground focus:bg-[#2b2d31] focus:text-popover-foreground"
