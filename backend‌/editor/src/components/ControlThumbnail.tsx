import { useState } from "react"
import {
  Bot, ChevronDown, LayoutPanelTop, List, MousePointerClick, PanelTop, PanelLeft, Menu, Search,
  ListFilter, Globe, CloudSun, Clock, CalendarDays, Timer, ClockArrowUp, Shapes, CalendarClock,
  CalendarRange, Grid2x2, SquareCheck, TextCursorInput, ToggleRight, SlidersHorizontal,
  TimerReset, Palette, Upload, ListTree, type LucideIcon,
} from "lucide-react"
import type { ControlKind } from "@/controls/catalog"

const icons: Record<ControlKind, LucideIcon> = {
  dropdown: ChevronDown, groupPanel: LayoutPanelTop, list: List, button: MousePointerClick,
  dialog: PanelTop, tabs: LayoutPanelTop, menuVertical: PanelLeft, menuHorizontal: Menu,
  search: Search, progress: ListFilter, iframe: Globe, weather: CloudSun, clock: Clock,
  calendar: CalendarDays, timer: Timer, timeline: ClockArrowUp, shape: Shapes,
  timePicker: CalendarClock, timeRange: CalendarRange, aiChat: Bot, twin2d: Grid2x2,
  checkbox: SquareCheck, input: TextCursorInput, switch: ToggleRight, slider: SlidersHorizontal,
  timeProgress: TimerReset, colorPicker: Palette, upload: Upload, tree: ListTree,
}

export function ControlThumbnail({
  kind,
  accent,
  light,
  thumbnail,
}: {
  kind: ControlKind
  accent: string
  light: boolean
  thumbnail?: string
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  if (thumbnail && failedSrc !== thumbnail) {
    return (
      <img
        src={thumbnail}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setFailedSrc(thumbnail)}
        className="size-full object-cover"
      />
    )
  }

  const Icon = icons[kind]
  return (
    <div className="flex size-full items-center justify-center gap-2" style={{ color: accent }} aria-hidden="true">
      <div
        className="flex h-10 w-10 items-center justify-center rounded border"
        style={{ borderColor: accent, background: light ? "#ffffff" : "#17232f" }}
      >
        <Icon size={24} strokeWidth={1.5} />
      </div>
      <span className="flex w-6 flex-col gap-1.5">
        <span className="h-1 w-6 rounded" style={{ background: accent, opacity: 0.75 }} />
        <span className="h-1 w-4 rounded" style={{ background: accent, opacity: 0.35 }} />
      </span>
    </div>
  )
}
