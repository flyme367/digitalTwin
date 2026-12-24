import { useEffect, useRef, useState } from "react"
import { Pipette } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  angleDegToDirectionKey,
  parseCssPaint,
  parseCssSolidRgba,
  rgbaToHexa,
} from "@/lib/cssPaint"
import { cn } from "@/lib/utils"

/* ------------------------------------------------------------------ */
/* 颜色与渐变数学（1:1 对齐山海鲸 v4.7.14 修改颜色弹窗）                     */
/* ------------------------------------------------------------------ */

type Rgba = { r: number; g: number; b: number; a: number }
type Hsv = { h: number; s: number; v: number; a: number }

export type GradientDirectionKey =
  | "to top left"
  | "to top"
  | "to top right"
  | "to left"
  | "radial"
  | "to right"
  | "to bottom left"
  | "to bottom"
  | "to bottom right"

export type GradientStop = {
  id: string
  pos: number // 0..100
  hexa: string
}

export const GRADIENT_DIRECTIONS_3X3: readonly {
  key: GradientDirectionKey
  label: string
  cssAngle: string
}[] = [
  { key: "to top left", label: "左上渐变", cssAngle: "315deg" },
  { key: "to top", label: "向上渐变", cssAngle: "0deg" },
  { key: "to top right", label: "右上渐变", cssAngle: "45deg" },
  { key: "to left", label: "向左渐变", cssAngle: "270deg" },
  { key: "radial", label: "径向渐变", cssAngle: "circle" },
  { key: "to right", label: "向右渐变", cssAngle: "90deg" },
  { key: "to bottom left", label: "左下渐变", cssAngle: "225deg" },
  { key: "to bottom", label: "向下渐变", cssAngle: "180deg" },
  { key: "to bottom right", label: "右下渐变", cssAngle: "135deg" },
] as const

export function isCssGradientColor(value: string | null | undefined): boolean {
  if (typeof value !== "string") return false
  const trimmed = value.trim().toLowerCase()
  return trimmed.startsWith("linear-gradient(") || trimmed.startsWith("radial-gradient(")
}

function parseHex(input: string): Rgba {
  const text = (input ?? "").trim().replace(/^#/, "")
  const expand = (part: string) => parseInt(part, 16)
  if (/^[\da-fA-F]{4}$/.test(text)) {
    const [r, g, b, a] = [...text].map((ch) => expand(ch + ch))
    return { r: r ?? 0, g: g ?? 0, b: b ?? 0, a: Math.round(((a ?? 255) / 255) * 100) / 100 }
  }
  if (/^[\da-fA-F]{8}$/.test(text)) {
    return {
      r: expand(text.slice(0, 2)),
      g: expand(text.slice(2, 4)),
      b: expand(text.slice(4, 6)),
      a: Math.round((expand(text.slice(6, 8)) / 255) * 100) / 100,
    }
  }
  if (/^[\da-fA-F]{3}$/.test(text)) {
    const [r, g, b] = [...text].map((ch) => expand(ch + ch))
    return { r: r ?? 0, g: g ?? 0, b: b ?? 0, a: 1 }
  }
  if (/^[\da-fA-F]{6}$/.test(text)) {
    return {
      r: expand(text.slice(0, 2)),
      g: expand(text.slice(2, 4)),
      b: expand(text.slice(4, 6)),
      a: 1,
    }
  }
  return { r: 0, g: 0, b: 0, a: 1 }
}

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const rr = r / 255
  const gg = g / 255
  const bb = b / 255
  const max = Math.max(rr, gg, bb)
  const min = Math.min(rr, gg, bb)
  const delta = max - min
  let h = 0
  if (delta > 0) {
    if (max === rr) h = 60 * (((gg - bb) / delta) % 6)
    else if (max === gg) h = 60 * ((bb - rr) / delta + 2)
    else h = 60 * ((rr - gg) / delta + 4)
  }
  if (h < 0) h += 360
  return { h, s: max === 0 ? 0 : delta / max, v: max }
}

function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const c = v * s
  const hp = h / 60
  const x = c * (1 - Math.abs((hp % 2) - 1))
  const [r1, g1, b1] =
    hp < 1 ? [c, x, 0]
    : hp < 2 ? [x, c, 0]
    : hp < 3 ? [0, c, x]
    : hp < 4 ? [0, x, c]
    : hp < 5 ? [x, 0, c]
    : [c, 0, x]
  const m = v - c
  return {
    r: Math.round((r1 + m) * 255),
    g: Math.round((g1 + m) * 255),
    b: Math.round((b1 + m) * 255),
  }
}

function toHexa({ r, g, b, a }: Rgba): string {
  const ch = (value: number) =>
    Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0").toUpperCase()
  return `#${ch(r)}${ch(g)}${ch(b)}${ch(Math.round(a * 255))}`
}

export function buildGradientCss(
  stops: readonly GradientStop[],
  direction: GradientDirectionKey,
): string {
  const sorted = [...stops].sort((a, b) => a.pos - b.pos)
  if (sorted.length <= 1) return sorted[0]?.hexa ?? "#000000FF"
  const distinctColors = new Set(sorted.map((s) => s.hexa.toUpperCase()))
  if (distinctColors.size === 1) return sorted[0]!.hexa
  const stopParts = sorted.map((s) => `${s.hexa} ${Math.round(s.pos)}%`).join(", ")
  if (direction === "radial") {
    return `radial-gradient(circle, ${stopParts})`
  }
  const dirMeta =
    GRADIENT_DIRECTIONS_3X3.find((d) => d.key === direction) ?? GRADIENT_DIRECTIONS_3X3[7]!
  return `linear-gradient(${dirMeta.cssAngle}, ${stopParts})`
}

export function parseColorPickerValue(raw: string): {
  stops: GradientStop[]
  direction: GradientDirectionKey
} {
  const trimmed = (raw ?? "").trim()
  const parsed = parseCssPaint(trimmed)
  if (parsed && (parsed.kind === "linear" || parsed.kind === "radial")) {
    const direction: GradientDirectionKey =
      parsed.kind === "radial" ? "radial" : angleDegToDirectionKey(parsed.angleDeg)
    const stops: GradientStop[] = parsed.stops.map((s, idx) => ({
      id: `stop-${idx}`,
      hexa: s.hexa,
      pos: Math.round(s.position * 100),
    }))
    return { stops, direction }
  }
  const solid = parseCssSolidRgba(trimmed)
  const hexa = solid ? rgbaToHexa(solid) : toHexa(parseHex(trimmed || "#000000FF"))
  return {
    stops: [{ id: "stop-0", pos: 0, hexa }],
    direction: "to bottom",
  }
}

const RECENT_COLORS_STORAGE_KEY = "dt:color-picker:recent:v1"
const MAX_RECENT_COLORS = 10

function readRecentColors(): string[] {
  try {
    if (typeof window === "undefined" || !window.localStorage) return []
    const raw = window.localStorage.getItem(RECENT_COLORS_STORAGE_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is string => typeof item === "string" && /^#[\da-fA-F]{6,8}$/.test(item))
      .slice(0, MAX_RECENT_COLORS)
  } catch {
    return []
  }
}

function recordRecentColor(hexa: string): string[] {
  const normalized = hexa.trim().toUpperCase()
  if (!/^#[\da-fA-F]{6,8}$/.test(normalized)) return readRecentColors()
  const prev = readRecentColors().filter((c) => c.toUpperCase() !== normalized)
  const next = [normalized, ...prev].slice(0, MAX_RECENT_COLORS)
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      window.localStorage.setItem(RECENT_COLORS_STORAGE_KEY, JSON.stringify(next))
    }
  } catch {
    // Ignore quota/private mode errors
  }
  return next
}

const CHECKER_STYLE: React.CSSProperties = {
  backgroundImage:
    "repeating-conic-gradient(#555555 0% 25%, #888888 0% 50%)",
  backgroundSize: "8px 8px",
}

/* 山海鲸官方 12 预设主色 + 虚线下方 2×10 主题/扩展色板（上排主题扩展色，下排默认补充+最近使用色） */
export const SHANHAIBI_PRESET_ROW_1 = [
  "#409EFF", "#59C7F9", "#C12E34", "#FF0000", "#E6A23C", "#FFFF00",
  "#91CC75", "#009844", "#00B294", "#0089FF", "#0E2C66", "#7339AB",
] as const

export const SHANHAIBI_THEME_SWATCHES_2X10 = [
  "#FFFFFF", "#E2E8F0", "#94A3B8", "#475569", "#1E293B", "#0F172A", "#000000", "#38BDF8", "#22D3EE", "#34D399",
  "#F87171", "#FB923C", "#FBBF24", "#A3E635", "#4ADE80", "#2DD4BF", "#60A5FA", "#818CF8", "#A78BFA", "#F472B6",
] as const

/* ------------------------------------------------------------------ */
/* 山海鲸「修改颜色」弹窗主体（1:1）                                        */
/* ------------------------------------------------------------------ */

export function ColorPickerPopover({
  value,
  onChange,
  onConfirm,
  allowGradient = true,
}: {
  value: string
  onChange: (colorOrGradient: string) => void
  onConfirm?: () => void
  allowGradient?: boolean
}) {
  const [parsedInit] = useState(() => parseColorPickerValue(value))
  const [stops, setStops] = useState<GradientStop[]>(
    allowGradient ? parsedInit.stops : [parsedInit.stops[0]!],
  )
  const [activeStopId, setActiveStopId] = useState<string>(parsedInit.stops[0]!.id)
  const [direction, setDirection] = useState<GradientDirectionKey>(parsedInit.direction)
  const [recentColors, setRecentColors] = useState<string[]>(() => readRecentColors())

  const activeStop = stops.find((s) => s.id === activeStopId) ?? stops[0]!
  const [hsv, setHsv] = useState<Hsv>(() => {
    const c = parseHex(activeStop.hexa)
    const conv = rgbToHsv(c.r, c.g, c.b)
    return { h: conv.h, s: conv.s, v: conv.v, a: c.a }
  })
  const [hexDraft, setHexDraft] = useState<string | null>(null)
  const lastEmittedRef = useRef<string | null>(null)

  useEffect(() => {
    if (lastEmittedRef.current !== null && value === lastEmittedRef.current) {
      return
    }
    const nextParsed = parseColorPickerValue(value)
    const nextStops = allowGradient ? nextParsed.stops : [nextParsed.stops[0]!]
    setStops(nextStops)
    setDirection(nextParsed.direction)
    const first = nextStops[0]!
    setActiveStopId(first.id)
    const c = parseHex(first.hexa)
    const conv = rgbToHsv(c.r, c.g, c.b)
    setHsv({ h: conv.h, s: conv.s, v: conv.v, a: c.a })
    setHexDraft(null)
  }, [value, allowGradient])

  const svRef = useRef<HTMLDivElement>(null)
  const hueRef = useRef<HTMLDivElement>(null)
  const alphaRef = useRef<HTMLDivElement>(null)
  const gradBarRef = useRef<HTMLDivElement>(null)

  const rgb = hsvToRgb(hsv.h, hsv.s, hsv.v)
  const rgba: Rgba = { ...rgb, a: hsv.a }
  const hexa = toHexa(rgba)
  const hueColor = `hsl(${hsv.h} 100% 50%)`
  const solidRgbCss = `rgb(${rgba.r}, ${rgba.g}, ${rgba.b})`

  const emitWithStops = (nextStops: GradientStop[], nextDir: GradientDirectionKey) => {
    const effectiveStops = allowGradient ? nextStops : [nextStops[0]!]
    setStops(effectiveStops)
    const out = buildGradientCss(effectiveStops, nextDir)
    lastEmittedRef.current = out
    onChange(out)
  }

  const emitHsv = (next: Hsv) => {
    setHsv(next)
    const nextHexa = toHexa({ ...hsvToRgb(next.h, next.s, next.v), a: next.a })
    const nextStops = stops.map((s) => (s.id === activeStop.id ? { ...s, hexa: nextHexa } : s))
    emitWithStops(nextStops, direction)
  }

  function selectStop(stop: GradientStop) {
    setActiveStopId(stop.id)
    const c = parseHex(stop.hexa)
    const conv = rgbToHsv(c.r, c.g, c.b)
    setHsv({ h: conv.h, s: conv.s, v: conv.v, a: c.a })
    setHexDraft(null)
  }

  function applyHex(text: string) {
    const normalized = text.trim()
    const withHash = normalized.startsWith("#") ? normalized : `#${normalized}`
    const parsed = parseCssSolidRgba(withHash) ?? parseHex(withHash)
    const converted = rgbToHsv(parsed.r, parsed.g, parsed.b)
    emitHsv({ h: converted.h, s: converted.s, v: converted.v, a: parsed.a })
  }

  function commitHexDraft(text: string) {
    const trimmed = text.trim()
    const candidate = trimmed.startsWith("#") ? trimmed : `#${trimmed}`
    if (/^#[\da-fA-F]{3,4}$/.test(candidate) || /^#[\da-fA-F]{6}([\da-fA-F]{2})?$/.test(candidate)) {
      applyHex(candidate)
    }
    setHexDraft(null)
  }

  async function pickWithEyedropper() {
    const EyeDropperCtor = (
      window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }
    ).EyeDropper
    if (!EyeDropperCtor) return
    try {
      const result = await new EyeDropperCtor().open()
      applyHex(result.sRGBHex)
    } catch {
      // 用户取消屏幕取色
    }
  }

  const hueThumbTop = `${Math.max(0, Math.min(100, (hsv.h / 360) * 100))}%`
  const alphaThumbTop = `${Math.max(0, Math.min(100, (1 - hsv.a) * 100))}%`
  const previewCss = buildGradientCss(stops, direction)
  const barPreviewCss =
    stops.length > 1
      ? `linear-gradient(90deg, ${[...stops]
          .sort((a, b) => a.pos - b.pos)
          .map((s) => `${s.hexa} ${Math.round(s.pos)}%`)
          .join(", ")})`
      : hexa

  return (
    <div className="flex w-[336px] flex-col gap-3">
      {/* 1. 二维饱和度/明度色盘 + 右侧并排双全高滑条（色相 + 透明度） */}
      <div className="flex h-[176px] items-stretch gap-2.5">
        <div
          ref={svRef}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            const rect = event.currentTarget.getBoundingClientRect()
            const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
            const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
            emitHsv({ ...hsv, s: x, v: 1 - y })
          }}
          onPointerMove={(event) => {
            if (!(event.buttons & 1)) return
            const rect = event.currentTarget.getBoundingClientRect()
            const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width))
            const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
            emitHsv({ ...hsv, s: x, v: 1 - y })
          }}
          className="relative h-full min-w-0 flex-1 cursor-crosshair rounded-[2px]"
          style={{
            background: `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, ${hueColor})`,
          }}
        >
          <span
            className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_3px_rgba(0,0,0,0.75)]"
            style={{ left: `${hsv.s * 100}%`, top: `${(1 - hsv.v) * 100}%` }}
          />
        </div>

        {/* 垂直色相滑条（全高） */}
        <div
          ref={hueRef}
          aria-label="色相滑条"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            const rect = event.currentTarget.getBoundingClientRect()
            emitHsv({
              ...hsv,
              h: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) * 360,
            })
          }}
          onPointerMove={(event) => {
            if (!(event.buttons & 1)) return
            const rect = event.currentTarget.getBoundingClientRect()
            emitHsv({
              ...hsv,
              h: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)) * 360,
            })
          }}
          className="relative h-full w-3 shrink-0 cursor-pointer rounded-full"
          style={{
            background:
              "linear-gradient(to bottom, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)",
          }}
        >
          <span
            className="pointer-events-none absolute left-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_3px_rgba(0,0,0,0.75)]"
            style={{ top: hueThumbTop }}
          />
        </div>

        {/* 垂直透明度滑条（全高，与色相并排） */}
        <div
          ref={alphaRef}
          aria-label="透明度滑条"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            const rect = event.currentTarget.getBoundingClientRect()
            emitHsv({
              ...hsv,
              a:
                Math.round(
                  (1 - Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))) * 100,
                ) / 100,
            })
          }}
          onPointerMove={(event) => {
            if (!(event.buttons & 1)) return
            const rect = event.currentTarget.getBoundingClientRect()
            emitHsv({
              ...hsv,
              a:
                Math.round(
                  (1 - Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))) * 100,
                ) / 100,
            })
          }}
          className="relative h-full w-3 shrink-0 cursor-pointer rounded-full"
          style={CHECKER_STYLE}
        >
          <span
            className="pointer-events-none absolute inset-0 rounded-full"
            style={{ background: `linear-gradient(to bottom, ${solidRgbCss}, transparent)` }}
          />
          <span
            className="pointer-events-none absolute left-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-[0_0_3px_rgba(0,0,0,0.75)]"
            style={{ top: alphaThumbTop }}
          />
        </div>
      </div>

      {/* 2. HEXA / R / G / B / A 数值输入行 */}
      <div className="grid grid-cols-[1.45fr_0.75fr_0.75fr_0.75fr_0.75fr] gap-1.5">
        <div className="flex flex-col items-center gap-1">
          <Input
            value={hexDraft ?? hexa}
            maxLength={9}
            aria-label="HEXA"
            className="h-7 rounded-[2px] border-[#454647] bg-[#1a1b1d] px-1 text-center font-mono text-[11px]"
            onChange={(event) => {
              const next = event.target.value
              setHexDraft(next)
              const trimmed = next.trim()
              const candidate = trimmed.startsWith("#") ? trimmed : `#${trimmed}`
              if (/^#[\da-fA-F]{6}([\da-fA-F]{2})?$/.test(candidate)) applyHex(candidate)
              else if (/^#[\da-fA-F]{3,4}$/.test(candidate)) applyHex(candidate)
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && hexDraft !== null) {
                commitHexDraft(hexDraft)
              }
            }}
            onBlur={() => {
              if (hexDraft !== null) commitHexDraft(hexDraft)
            }}
          />
          <span className="text-[11px] text-muted-foreground">HEXA</span>
        </div>
        {([
          ["R", rgba.r, 255],
          ["G", rgba.g, 255],
          ["B", rgba.b, 255],
          ["A", Math.round(hsv.a * 100) / 100, 1],
        ] as const).map(([label, val, max]) => (
          <div key={label} className="flex flex-col items-center gap-1">
            <Input
              type="number"
              value={val}
              min={0}
              max={max}
              step={label === "A" ? 0.01 : 1}
              aria-label={label}
              className="h-7 rounded-[2px] border-[#454647] bg-[#1a1b1d] px-0.5 text-center text-[11px] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none"
              onChange={(event) => {
                const next = Number(event.target.value)
                if (!Number.isFinite(next) || next < 0 || next > max) return
                if (label === "R") emitHsv({ ...hsv, ...rgbToHsv(next, rgba.g, rgba.b) })
                else if (label === "G") emitHsv({ ...hsv, ...rgbToHsv(rgba.r, next, rgba.b) })
                else if (label === "B") emitHsv({ ...hsv, ...rgbToHsv(rgba.r, rgba.g, next) })
                else emitHsv({ ...hsv, a: next })
              }}
            />
            <span className="text-[11px] text-muted-foreground">{label}</span>
          </div>
        ))}
      </div>

      {/* 3. 渐变色标条 + 3×3 九宫格渐变方向选择器 + 实时颜色/渐变预览块 */}
      {allowGradient ? (
        <div className="flex items-center gap-2.5">
          <div
            ref={gradBarRef}
            className="relative h-6 min-w-0 flex-1 rounded-[2px] border border-[#454647]"
            style={CHECKER_STYLE}
          >
            <button
              type="button"
              aria-label="渐变色标条"
              title="点击添加渐变节点，拖拽可调整位置，双击节点可移除"
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect()
                const pos =
                  rect.width > 0
                    ? Math.round(
                        Math.min(100, Math.max(0, ((event.clientX - rect.left) / rect.width) * 100)),
                      )
                    : 50
                const baseStops =
                  stops.length === 1 ? [{ ...stops[0]!, pos: 0 }] : [...stops]
                const newStop: GradientStop = {
                  id: `stop-${Date.now().toString(36)}`,
                  pos,
                  hexa,
                }
                const nextStops = [...baseStops, newStop]
                setActiveStopId(newStop.id)
                emitWithStops(nextStops, direction)
              }}
              className="absolute inset-0 cursor-copy rounded-[1px] border-0 p-0"
              style={{ background: barPreviewCss }}
            />
            {stops.length > 1 &&
              stops.map((stop) => {
                const isSelected = stop.id === activeStop.id
                const updateStopPos = (clientX: number) => {
                  const bar = gradBarRef.current
                  if (!bar) return
                  const rect = bar.getBoundingClientRect()
                  if (rect.width <= 0) return
                  const pos = Math.round(
                    Math.min(100, Math.max(0, ((clientX - rect.left) / rect.width) * 100)),
                  )
                  const nextStops = stops.map((s) => (s.id === stop.id ? { ...s, pos } : s))
                  emitWithStops(nextStops, direction)
                }
                return (
                  <button
                    key={stop.id}
                    type="button"
                    aria-label={`渐变节点 ${Math.round(stop.pos)}%`}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      selectStop(stop)
                      e.currentTarget.setPointerCapture(e.pointerId)
                    }}
                    onPointerMove={(e) => {
                      if (!(e.buttons & 1)) return
                      e.stopPropagation()
                      updateStopPos(e.clientX)
                    }}
                    onClick={(e) => {
                      e.stopPropagation()
                      selectStop(stop)
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation()
                      if (stops.length <= 1) return
                      const remaining = stops.filter((s) => s.id !== stop.id)
                      selectStop(remaining[0]!)
                      emitWithStops(remaining, direction)
                    }}
                    style={{ left: `${stop.pos}%`, backgroundColor: stop.hexa }}
                    className={cn(
                      "absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-[2px] border shadow",
                      isSelected ? "z-10 scale-110 border-2 border-white" : "border-black/70",
                    )}
                  />
                )
              })}
          </div>

          {/* 3×3 九宫格渐变方向选择器（默认底部居中「向下渐变」白框高亮） */}
          <fieldset
            aria-label="渐变方向"
            className="m-0 grid shrink-0 grid-cols-3 gap-1 border-0 p-0"
          >
            {GRADIENT_DIRECTIONS_3X3.map((dir) => {
              const active = direction === dir.key
              return (
                <button
                  key={dir.key}
                  type="button"
                  aria-pressed={active}
                  aria-label={dir.label}
                  title={dir.label}
                  onClick={() => {
                    setDirection(dir.key)
                    emitWithStops(stops, dir.key)
                  }}
                  className={cn(
                    "size-3 rounded-[1px] border transition-colors",
                    active
                      ? "border-white bg-[#4b4d52]"
                      : "border-[#555658] bg-[#36373a] hover:border-muted-foreground",
                  )}
                />
              )
            })}
          </fieldset>

          {/* 右侧实时颜色/渐变预览方块 */}
          <div
            aria-label="当前颜色预览"
            className="relative size-10 shrink-0 overflow-hidden rounded-[2px] border border-[#454647]"
            style={CHECKER_STYLE}
          >
            <span className="absolute inset-0" style={{ background: previewCss }} />
          </div>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2.5">
          <span className="text-[11px] text-muted-foreground">当前仅支持纯色与透明度</span>
          <div
            aria-label="当前颜色预览"
            className="relative size-8 shrink-0 overflow-hidden rounded-[2px] border border-[#454647]"
            style={CHECKER_STYLE}
          >
            <span className="absolute inset-0" style={{ background: hexa }} />
          </div>
        </div>
      )}

      {/* 4. 第一排 12 个官方预设色块 */}
      <div className="grid grid-cols-12 gap-1.5">
        {SHANHAIBI_PRESET_ROW_1.map((color) => (
          <button
            key={color}
            type="button"
            aria-label={`预设颜色 ${color}`}
            className="aspect-square w-full rounded-[1px] border border-white/15 transition-transform hover:scale-110"
            style={{ backgroundColor: color }}
            onClick={() => applyHex(color)}
          />
        ))}
      </div>

      {/* 虚线分割线 */}
      <div className="border-t border-dashed border-[#454647]" />

      {/* 5. 左侧屏幕取色吸管 + 右侧 2×10 色块矩阵 */}
      <div className="flex items-center gap-3">
        <button
          type="button"
          aria-label="屏幕取色器"
          title="屏幕取色器"
          className="flex size-8 shrink-0 items-center justify-center rounded-[2px] text-foreground/85 transition-colors hover:bg-secondary hover:text-foreground"
          onClick={() => void pickWithEyedropper()}
        >
          <Pipette className="size-5" aria-hidden="true" />
        </button>
        <div className="grid min-w-0 flex-1 grid-cols-10 gap-1.5">
          {[
            ...SHANHAIBI_THEME_SWATCHES_2X10.slice(0, 10),
            ...recentColors,
            ...SHANHAIBI_THEME_SWATCHES_2X10.slice(10 + recentColors.length),
          ]
            .slice(0, 20)
            .map((color, idx) => (
              <button
                key={`theme-${idx}-${color}`}
                type="button"
                aria-label={idx >= 10 && idx < 10 + recentColors.length ? `最近使用颜色 ${idx - 9} ${color}` : `主题颜色 ${idx + 1} ${color}`}
                title={idx >= 10 && idx < 10 + recentColors.length ? `最近使用 ${color}` : color}
                className="aspect-square w-full rounded-[1px] border border-white/15 transition-transform hover:scale-110"
                style={{ backgroundColor: color }}
                onClick={() => applyHex(color)}
              />
            ))}
        </div>
      </div>

      {/* 6. 底部右侧「确定」按钮 */}
      <div className="flex justify-end pt-0.5">
        <Button
          type="button"
          size="xs"
          className="h-7 rounded-[2px] px-4 text-xs"
          onClick={() => {
            setRecentColors(recordRecentColor(hexa))
            onConfirm?.()
          }}
        >
          确定
        </Button>
      </div>
    </div>
  )
}
