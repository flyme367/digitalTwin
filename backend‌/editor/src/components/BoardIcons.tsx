import { cn } from "@/lib/utils"

type IconProps = {
  className?: string
}

/** 山海鲸子看板画架图标 (`ep-data-board`, `viewBox="0 0 1024 1024"`) */
export function ShanhaibiSubBoardIcon({ className }: IconProps) {
  return (
    <svg
      preserveAspectRatio="xMidYMid meet"
      viewBox="0 0 1024 1024"
      className={cn("size-[14px] shrink-0", className)}
      aria-hidden="true"
    >
      <path fill="currentColor" d="M32 128h960v64H32z" />
      <path
        fill="currentColor"
        d="M192 192v512h640V192H192zm-64-64h768v608a32 32 0 0 1-32 32H160a32 32 0 0 1-32-32V128z"
      />
      <path
        fill="currentColor"
        d="M322.176 960H248.32l144.64-250.56l55.424 32L322.176 960zm453.888 0h-73.856L576 741.44l55.424-32L776.064 960z"
      />
    </svg>
  )
}

/** 山海鲸前景看板 / 背景看板斜纹方框图标 (`.fs-sheet-back-dashboard`, `#917157`) */
export function ShanhaibiForeBackBoardIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-[13px] shrink-0 text-[#917157]", className)}
      aria-hidden="true"
    >
      <rect
        x="1.75"
        y="1.75"
        width="12.5"
        height="12.5"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.35"
      />
      <path
        d="M2.15 8.85L8.85 2.15M2.25 13.75L13.75 2.25M7.15 13.85L13.85 7.15"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="butt"
      />
    </svg>
  )
}

/** 山海鲸未创建前景/背景右上角圆圈加号图标 (`ep-circle-plus`, `viewBox="0 0 1024 1024"`) */
export function ShanhaibiCirclePlusIcon({ className }: IconProps) {
  return (
    <svg
      preserveAspectRatio="xMidYMid meet"
      viewBox="0 0 1024 1024"
      className={cn("size-[15px] shrink-0", className)}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M352 480h320a32 32 0 1 1 0 64H352a32 32 0 0 1 0-64z"
      />
      <path
        fill="currentColor"
        d="M480 672V352a32 32 0 1 1 64 0v320a32 32 0 0 1-64 0z"
      />
      <path
        fill="currentColor"
        d="M512 896a384 384 0 1 0 0-768a384 384 0 0 0 0 768zm0 64a448 448 0 1 1 0-896a448 448 0 0 1 0 896z"
      />
    </svg>
  )
}

/** 山海鲸右键菜单「重命名」图标 (`ep-edit`, `viewBox="0 0 1024 1024"`) */
export function ShanhaibiEditIcon({ className }: IconProps) {
  return (
    <svg
      preserveAspectRatio="xMidYMid meet"
      viewBox="0 0 1024 1024"
      className={cn("size-[14px] shrink-0", className)}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M832 512a32 32 0 1 1 64 0v352a32 32 0 0 1-32 32H160a32 32 0 0 1-32-32V160a32 32 0 0 1 32-32h352a32 32 0 0 1 0 64H192v640h640V512z"
      />
      <path
        fill="currentColor"
        d="m469.952 554.24l52.8-7.552L847.104 222.4a32 32 0 1 0-45.248-45.248L477.44 501.44l-7.552 52.8zm422.4-422.4a96 96 0 0 1 0 135.808l-331.84 331.84a32 32 0 0 1-18.112 9.088L436.8 623.68a32 32 0 0 1-36.224-36.224l15.104-105.6a32 32 0 0 1 9.024-18.112l331.904-331.84a96 96 0 0 1 135.744 0z"
      />
    </svg>
  )
}

/** 山海鲸右键菜单「删除」图标 (`ep-delete`, `viewBox="0 0 1024 1024"`) */
export function ShanhaibiDeleteIcon({ className }: IconProps) {
  return (
    <svg
      preserveAspectRatio="xMidYMid meet"
      viewBox="0 0 1024 1024"
      className={cn("size-[14px] shrink-0", className)}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M160 256H96a32 32 0 0 1 0-64h256V95.936a32 32 0 0 1 32-32h256a32 32 0 0 1 32 32V192h256a32 32 0 1 1 0 64h-64v672a32 32 0 0 1-32 32H192a32 32 0 0 1-32-32V256zm448-64v-64H416v64h192zM224 896h576V256H224v640zm192-128a32 32 0 0 1-32-32V416a32 32 0 0 1 64 0v320a32 32 0 0 1-32 32zm192 0a32 32 0 0 1-32-32V416a32 32 0 0 1 64 0v320a32 32 0 0 1-32 32z"
      />
    </svg>
  )
}

/** 山海鲸底部栏「最佳显示比例」图标 (`.fs-zoom`) */
export function ShanhaibiFitZoomIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-[15px] shrink-0", className)}
      aria-hidden="true"
    >
      <rect
        x="1.75"
        y="1.75"
        width="12.5"
        height="12.5"
        rx="1.6"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M4 6V4h2M10 4h2v2M12 10v2h-2M6 12H4v-2M8 6.1v3.8M6.1 8h3.8"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** 山海鲸底部栏「快捷键列表」键盘图标 (`uil-keyboard`, `viewBox="0 0 24 24"`) */
export function ShanhaibiKeyboardIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("size-[16px] shrink-0", className)}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M6.21 13.29a.93.93 0 0 0-.33-.21a1 1 0 0 0-.76 0a.9.9 0 0 0-.54.54a1 1 0 1 0 1.84 0a1 1 0 0 0-.21-.33ZM13.5 11h1a1 1 0 0 0 0-2h-1a1 1 0 0 0 0 2Zm-4 0h1a1 1 0 0 0 0-2h-1a1 1 0 0 0 0 2Zm-3-2h-1a1 1 0 0 0 0 2h1a1 1 0 0 0 0-2ZM20 5H4a3 3 0 0 0-3 3v8a3 3 0 0 0 3 3h16a3 3 0 0 0 3-3V8a3 3 0 0 0-3-3Zm1 11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1Zm-6-3H9a1 1 0 0 0 0 2h6a1 1 0 0 0 0-2Zm3.5-4h-1a1 1 0 0 0 0 2h1a1 1 0 0 0 0-2Zm.71 4.29a1 1 0 0 0-.33-.21a1 1 0 0 0-.76 0a.93.93 0 0 0-.33.21a1 1 0 0 0-.21.33a1 1 0 1 0 1.92.38a.84.84 0 0 0-.08-.38a1 1 0 0 0-.21-.33Z"
      />
    </svg>
  )
}

/** 山海鲸底部栏「调试面板」图标 (`ant-design-code-twotone`) */
export function ShanhaibiDebugConsoleIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-[15px] shrink-0", className)}
      aria-hidden="true"
    >
      <rect
        x="1.75"
        y="2.25"
        width="12.5"
        height="11.5"
        rx="1.5"
        fill="currentColor"
        fillOpacity="0.15"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M4.6 6.1L6.9 8L4.6 9.9M7.9 10.2H11.2"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** 山海鲸删除确认弹窗警告三角图标 (`#e6a23c`) */
export function ShanhaibiWarningTriangleIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("size-6 shrink-0 text-[#e6a23c]", className)}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
      />
      <path
        d="M12 9v4.5"
        stroke="#1e1e1e"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <circle cx="12" cy="17" r="1.15" fill="#1e1e1e" />
    </svg>
  )
}

/** 山海鲸顶部消息提示警告圆标 (`ElMessage.warning`) */
export function ShanhaibiWarningCircleIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 1024 1024"
      className={cn("size-4 shrink-0 text-[#e6a23c]", className)}
      aria-hidden="true"
    >
      <path
        fill="currentColor"
        d="M512 64a448 448 0 1 1 0 896 448 448 0 0 1 0-896zm0 192a58.432 58.432 0 0 0-58.24 63.744l23.36 256.384a35.072 35.072 0 0 0 69.76 0l23.296-256.384A58.432 58.432 0 0 0 512 256zm0 512a51.2 51.2 0 1 0 0-102.4 51.2 51.2 0 0 0 0 102.4z"
      />
    </svg>
  )
}

/** 山海鲸右侧属性面板顶部看板图标 */
export function ShanhaibiBoardHeaderIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={cn("size-3.5 shrink-0", className)}
      aria-hidden="true"
    >
      <rect
        x="2"
        y="2"
        width="12"
        height="12"
        rx="1.6"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path
        d="M5 5.25h6M5 8h6M5 10.75h3.8"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** 山海鲸右键菜单「移动组件」四向箭头图标 (`ven-icon-widget-move`, `viewBox="0 0 512 512"`) */
export function ShanhaibiMoveWidgetIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 512 512" className={cn("size-3 shrink-0", className)} aria-hidden="true">
      <path
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="32"
        d="m176 112l80-80l80 80m-80.02-80l.02 448m-80-80l80 80l80-80m64-224l80 80l-80 80M112 176l-80 80l80 80m-80-80h448"
      />
    </svg>
  )
}

/** 山海鲸右键菜单「复制样式」文档图标 (`ep-copy-document`, `viewBox="0 0 1024 1024"`) */
export function ShanhaibiCopyDocumentIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 1024 1024" className={cn("size-3 shrink-0", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M768 832a128 128 0 0 1-128 128H192A128 128 0 0 1 64 832V384a128 128 0 0 1 128-128v64a64 64 0 0 0-64 64v448a64 64 0 0 0 64 64h448a64 64 0 0 0 64-64h64z"
      />
      <path
        fill="currentColor"
        d="M384 128a64 64 0 0 0-64 64v448a64 64 0 0 0 64 64h448a64 64 0 0 0 64-64V192a64 64 0 0 0-64-64H384zm0-64h448a128 128 0 0 1 128 128v448a128 128 0 0 1-128 128H384a128 128 0 0 1-128-128V192A128 128 0 0 1 384 64z"
      />
    </svg>
  )
}

/** 山海鲸右键菜单「选择图层」实心右三角图标 (`material-symbols-play-arrow`, `viewBox="0 0 24 24"`) */
export function ShanhaibiPlayArrowIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-3 shrink-0", className)} aria-hidden="true">
      <path fill="currentColor" d="M8 19V5l11 7l-11 7Z" />
    </svg>
  )
}

/** 山海鲸右键菜单「选择图层」当前选中勾选图标 (`ep-select`, `viewBox="0 0 1024 1024"`) */
export function ShanhaibiSelectCheckIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 1024 1024" className={cn("size-3 shrink-0", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M77.248 415.04a64 64 0 0 1 90.496 0l226.304 226.304L846.528 188.8a64 64 0 1 1 90.56 90.496l-543.04 543.04l-316.8-316.8a64 64 0 0 1 0-90.496z"
      />
    </svg>
  )
}

/** 山海鲸「看板图层」7 种媒体组件专属矢量图标（1:1 匹配实机 basic_image/video/monitor/carousel/videos/pdf/audio）。 */
export function ShanhaibiMediaImageIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn("size-3.5 shrink-0", className)} aria-hidden="true">
      <rect x="3" y="4" width="18" height="16" rx="2" stroke="currentColor" strokeWidth="1.8" />
      <circle cx="8.5" cy="9.5" r="1.5" fill="currentColor" />
      <path d="M4.5 17.5l4.8-4.8a1 1 0 0 1 1.4 0l2.8 2.8 2-2a1 1 0 0 1 1.4 0l2.6 2.6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function ShanhaibiMediaVideoIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn("size-3.5 shrink-0", className)} aria-hidden="true">
      <rect x="3" y="5" width="18" height="14" rx="2" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10 9.5l5 2.5-5 2.5v-5z" fill="currentColor" />
      <path d="M7 5v2.5M12 5v2.5M17 5v2.5M7 16.5V19M12 16.5V19M17 16.5V19" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  )
}

export function ShanhaibiMediaMonitorIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn("size-3.5 shrink-0", className)} aria-hidden="true">
      <path d="M4 9l10-3 4 4.5-10 3L4 9z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M16 11l4 2v-3.5l-2.5.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M7 14v5h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

export function ShanhaibiMediaCarouselIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn("size-3.5 shrink-0", className)} aria-hidden="true">
      <rect x="7" y="5" width="10" height="14" rx="1.6" stroke="currentColor" strokeWidth="1.8" />
      <path d="M4.5 7.5v9M19.5 7.5v9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

export function ShanhaibiMediaCarouselVideoIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn("size-3.5 shrink-0", className)} aria-hidden="true">
      <rect x="6.5" y="5.5" width="11" height="13" rx="1.6" stroke="currentColor" strokeWidth="1.8" />
      <path d="M10.5 9.8l4 2.2-4 2.2V9.8z" fill="currentColor" />
      <path d="M3.5 8v8M20.5 8v8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

export function ShanhaibiMediaPdfIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn("size-3.5 shrink-0", className)} aria-hidden="true">
      <path d="M6 3h8l4 4v14H6V3z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M14 3v4h4" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <text x="12" y="16.5" textAnchor="middle" fill="currentColor" fontSize="6.4" fontWeight="700" fontFamily="ui-sans-serif, system-ui, sans-serif">
        PDF
      </text>
    </svg>
  )
}

export function ShanhaibiMediaAudioIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn("size-3.5 shrink-0", className)} aria-hidden="true">
      <path d="M11 5v11.2a2.8 2.8 0 1 1-1.6-2.5V6.6l7.6-1.8v8.6a2.8 2.8 0 1 1-1.6-2.5V6.9L11 8V5z" fill="currentColor" />
    </svg>
  )
}
