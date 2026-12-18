import { useId, type SVGProps } from "react"

type IconProps = SVGProps<SVGSVGElement>

/** Exact 4-way move arrow matching Shanhaibi `city-builder/static/images/position.png`. */
export function ShbPositionIcon({ className = "size-[18px]", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path d="M12 2.2 8.7 6h2.25v4.95H6V8.7L2.2 12 6 15.3v-2.25h4.95V18H8.7L12 21.8 15.3 18h-2.25v-4.95H18v2.25L21.8 12 18 8.7v2.25h-4.95V6h2.25L12 2.2Z" />
    </svg>
  )
}

/** Exact circular rotation arrow matching Shanhaibi `city-builder/static/images/rotation.png`. */
export function ShbRotationIcon({ className = "size-[18px]", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path
        d="M19.2 12.2A7.2 7.2 0 1 1 16.95 6.95"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
      />
      <path d="M19.8 3.6v5.2h-5.2l5.2-5.2Z" fill="currentColor" />
    </svg>
  )
}

/** Exact scale icon matching Shanhaibi `city-builder/static/images/scaling.png`. */
export function ShbScalingIcon({ className = "size-[18px]", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <rect
        x="3.5"
        y="3.5"
        width="17"
        height="17"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <rect x="6" y="13.5" width="4.5" height="4.5" rx="0.5" fill="currentColor" />
      <path
        d="M12.2 11.8 17 7M13.2 7H17v3.8"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Verbatim path from Shanhaibi `city-builder/static/images/svg/capture-terrain.svg`. */
export function ShbCaptureTerrainIcon({ className = "size-[18px]", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path d="M11.5 6.5L6.5 11.5" stroke="currentColor" strokeWidth="1.2" />
      <path d="M5 3.5V13H14.5M3.5 5H13V14.5" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}

/** Verbatim path from Shanhaibi `city-builder/static/images/svg/edit.svg` & `edit@2x.png`. */
export function ShbEditIcon({ className = "size-3", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path
        d="M6.6579 10.8599L12.9595 4.55834L10.4011 2L4.09956 8.30156M6.6579 10.8599L5.38566 12.1321L2.24135 12.7181L2.82732 9.5738L4.09956 8.30156M6.6579 10.8599L4.09956 8.30156M1.80075 14.202L13.4033 14.1954"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Verbatim path from Shanhaibi `city-builder/static/images/svg/erase.svg`. */
export function ShbEraseIcon({ className = "size-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path
        d="M15.37 8.07689L9.94726 13.4997H6.20733L2.63037 9.92269L9.9231 2.62996L15.37 8.07689Z"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinejoin="round"
      />
      <path d="M6.3 6.3L11.7 11.7" stroke="currentColor" strokeWidth="1.15" />
    </svg>
  )
}

/** Circled-X icon matching Shanhaibi `city-builder/static/images/cancel.png`. */
export function ShbCancelIcon({ className = "size-3", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M5.6 5.6 10.4 10.4M10.4 5.6 5.6 10.4"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Circled-check icon matching Shanhaibi `city-builder/static/images/finish.png`. */
export function ShbFinishIcon({ className = "size-3", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <circle cx="8" cy="8" r="6.5" stroke="currentColor" strokeWidth="1.3" />
      <path
        d="M5 8.1 7.1 10.2 11.2 5.9"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Radial brush icon matching Shanhaibi `city-builder/static/images/place-mode/place-by-brush.png`. */
export function ShbBrushCarveIcon({ className = "size-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <circle cx="9" cy="9" r="6.5" stroke="currentColor" strokeWidth="1.25" strokeOpacity="0.85" />
      <circle cx="9" cy="9" r="2.2" fill="currentColor" />
      <circle cx="9" cy="4.8" r="0.8" fill="currentColor" />
      <circle cx="9" cy="13.2" r="0.8" fill="currentColor" />
      <circle cx="4.8" cy="9" r="0.8" fill="currentColor" />
      <circle cx="13.2" cy="9" r="0.8" fill="currentColor" />
      <circle cx="6.1" cy="6.1" r="0.7" fill="currentColor" />
      <circle cx="11.9" cy="6.1" r="0.7" fill="currentColor" />
      <circle cx="6.1" cy="11.9" r="0.7" fill="currentColor" />
      <circle cx="11.9" cy="11.9" r="0.7" fill="currentColor" />
    </svg>
  )
}

/** Downward sculpt brush variant for `下凹雕刻`. */
export function ShbBrushLowerIcon({ className = "size-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <circle cx="9" cy="9" r="6.5" stroke="currentColor" strokeWidth="1.25" strokeOpacity="0.8" />
      <path
        d="M9 5.5v6.2M6.6 9.5 9 12l2.4-2.5"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Smooth terrain relaxation brush icon for `平滑`. */
export function ShbBrushSmoothIcon({ className = "size-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path
        d="M2.5 11.8c2.2 0 3.2-5.4 6.5-5.4s4.3 5.4 6.5 5.4"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
      />
      <path
        d="M3.5 13.8c2.1 0 3.2-2.2 5.5-2.2s3.4 2.2 5.5 2.2"
        stroke="currentColor"
        strokeWidth="1.15"
        strokeOpacity="0.65"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** Plateau leveling brush icon for `压平`. */
export function ShbBrushFlattenIcon({ className = "size-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path
        d="M2.5 12.8 5.2 9.2h7.6l2.7 3.6"
        stroke="currentColor"
        strokeWidth="1.45"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4.2 6.4h9.6M9 3.2v3"
        stroke="currentColor"
        strokeWidth="1.25"
        strokeLinecap="round"
      />
    </svg>
  )
}

/** True mesh cutout icon for `挖洞透空`. */
export function ShbBrushHoleIcon({ className = "size-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <circle
        cx="9"
        cy="9"
        r="6.2"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeDasharray="3 2.2"
      />
      <circle cx="9" cy="9" r="2.6" stroke="currentColor" strokeWidth="1.2" strokeOpacity="0.85" />
      <path d="M6.8 6.8 11.2 11.2M11.2 6.8 6.8 11.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </svg>
  )
}

/** Alpine mountain silhouette icon for `一键生成山脉`. */
export function ShbTerrainMountainIcon({ className = "size-3.5", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path
        d="M1.8 14.2 6.6 5.6l3.1 5 2.1-3.1 4.4 6.7H1.8Z"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      <path
        d="M4.9 8.7 6.6 9.8l1.6-1.1"
        stroke="currentColor"
        strokeWidth="1.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Flat horizon reset icon for `重置平地`. */
export function ShbTerrainResetIcon({ className = "size-3.5", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 18 18"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <path d="M2.2 12.6h13.6" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <path
        d="M9 3.6v6.2M6.4 7.4 9 10l2.6-2.6"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Soft black radial circular brush stamp matching Shanhaibi `terrain/brush-circle.png`. */
export function ShbBrushCircleIcon({ className = "size-4", ...props }: IconProps) {
  const gradId = useId()
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <defs>
        <radialGradient id={gradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#000000" stopOpacity="0.96" />
          <stop offset="42%" stopColor="#000000" stopOpacity="0.62" />
          <stop offset="76%" stopColor="#000000" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#000000" stopOpacity="0" />
        </radialGradient>
      </defs>
      <circle cx="8" cy="8" r="6.8" fill={`url(#${gradId})`} />
    </svg>
  )
}

/** Striped square brush stamp matching Shanhaibi `terrain/brush-square.png` (`#6fa2ee` bands). */
export function ShbBrushSquareIcon({ className = "size-4", ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      className={className}
      aria-hidden="true"
      {...props}
    >
      <rect x="1.5" y="3.5" width="13" height="1.5" fill="#6fa2ee" fillOpacity="0.95" />
      <rect x="1.5" y="6.2" width="13" height="1.5" fill="#6fa2ee" fillOpacity="0.95" />
      <rect x="1.5" y="10.8" width="13" height="1.5" fill="#6fa2ee" fillOpacity="0.95" />
      <rect x="1.5" y="13.2" width="13" height="1.5" fill="#6fa2ee" fillOpacity="0.95" />
    </svg>
  )
}

/** Verbatim Element Plus minus SVG path from Shanhaibi `.terrain-brush-input`. */
export function ShbMinusIcon({ className = "size-[11px]", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 1024 1024" fill="currentColor" className={className} aria-hidden="true" {...props}>
      <path d="M128 544h768a32 32 0 1 0 0-64H128a32 32 0 0 0 0 64" />
    </svg>
  )
}

/** Verbatim Element Plus plus SVG path from Shanhaibi `.terrain-brush-input`. */
export function ShbPlusIcon({ className = "size-[11px]", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 1024 1024" fill="currentColor" className={className} aria-hidden="true" {...props}>
      <path d="M480 480V128a32 32 0 0 1 64 0v352h352a32 32 0 1 1 0 64H544v352a32 32 0 1 1-64 0V544H128a32 32 0 0 1 0-64z" />
    </svg>
  )
}

/** Point-placement pin icon matching Shanhaibi `place-mode/place-by-point.png` (`16x16` inside `40x32` radio button). */
export function ShbPlaceByPointIcon({ className = "size-4", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 18 18" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M9 2.25A4.75 4.75 0 0 0 4.25 7c0 3.35 4.05 7.42 4.38 7.74a.52.52 0 0 0 .74 0C9.7 14.42 13.75 10.35 13.75 7A4.75 4.75 0 0 0 9 2.25Z"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
      <circle cx="9" cy="7" r="1.75" fill="currentColor" />
      <ellipse cx="9" cy="15.4" rx="4.2" ry="1.05" stroke="currentColor" strokeWidth="1.1" strokeOpacity="0.8" />
    </svg>
  )
}

/** Speedometer icon matching Shanhaibi `Frame@2x.png` (`12x12` next to `播放速度`). */
export function ShbPlaySpeedIcon({ className = "size-3", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M2.5 11.2A6.2 6.2 0 1 1 13.5 11.2"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
      />
      <path d="M8 9.2 11.1 5.6" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
      <circle cx="8" cy="9.4" r="1.35" fill="currentColor" />
      <path d="M4.2 12.2h7.6" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeOpacity="0.7" />
    </svg>
  )
}

/** Loop icon matching Shanhaibi `loop@2x.png` (`12x12` next to `循环播放`). */
export function ShbLoopIcon({ className = "size-3", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true" {...props}>
      <path
        d="M3.2 6.2h8.8M9.9 4.1 12.2 6.2 9.9 8.3"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12.8 10.2H4M6.1 8.1 3.8 10.2l2.3 2.1"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/** Play-in-circle icon matching Shanhaibi `play@2x.png` (`12x12` next to `播放动画`). */
export function ShbPlayAnimIcon({ className = "size-3", ...props }: IconProps) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true" {...props}>
      <circle cx="8" cy="8" r="6.2" stroke="currentColor" strokeWidth="1.3" />
      <path d="M6.6 5.4 11 8l-4.4 2.6V5.4Z" fill="currentColor" />
    </svg>
  )
}

/**
 * Exact ShanHaiBi v4.7.14 `.switch-button` pill toggle used in `.piece-control`
 * (`#0089ff` blue track with `|` when checked, slate track with `O` when unchecked).
 */
export function ShbSwitchControl({
  id,
  checked,
  disabled,
  ariaLabel,
  testId,
  onCheckedChange,
}: {
  id?: string
  checked: boolean
  disabled?: boolean
  ariaLabel?: string
  testId?: string
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      data-testid={testId}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={
        checked
          ? "switch-button relative inline-flex h-[18px] w-[34px] shrink-0 cursor-pointer items-center rounded-full bg-[#0089ff] p-[2px] transition-colors disabled:pointer-events-none disabled:opacity-45"
          : "switch-button relative inline-flex h-[18px] w-[34px] shrink-0 cursor-pointer items-center rounded-full bg-[#525f76] p-[2px] transition-colors disabled:pointer-events-none disabled:opacity-45"
      }
    >
      <span
        aria-hidden="true"
        className={
          checked
            ? "pointer-events-none ml-[6px] h-[7px] w-[1.5px] rounded-full bg-white/90"
            : "pointer-events-none ml-auto mr-[5px] size-[6px] rounded-full border border-white/75"
        }
      />
      <span
        aria-hidden="true"
        className={
          checked
            ? "pointer-events-none absolute right-[2px] size-[14px] rounded-full bg-white shadow-xs transition-all"
            : "pointer-events-none absolute left-[2px] size-[14px] rounded-full bg-white shadow-xs transition-all"
        }
      />
    </button>
  )
}
