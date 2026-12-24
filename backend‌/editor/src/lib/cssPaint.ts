/**
 * Unified CSS color & gradient parser/serializer used across ColorPickerPopover,
 * ColorPickerRow, KitConfigPanel, ChartConfigPanel, SceneEditor, publishedProject,
 * and FlatBuffers wire serializers (widgets/charts/kits/controls).
 */

export interface ParsedRgba {
  r: number
  g: number
  b: number
  /** Alpha in `[0, 1]`. */
  a: number
}

export interface ParsedGradientStop {
  rgba: ParsedRgba
  /** Normalized `#RRGGBBAA` uppercase hex. */
  hexa: string
  /** Normalized stop position in `[0, 1]`. */
  position: number
}

export type ParsedCssPaint =
  | { kind: "solid"; rgba: ParsedRgba; hexa: string }
  | { kind: "linear"; angleDeg: number; stops: ParsedGradientStop[] }
  | { kind: "radial"; stops: ParsedGradientStop[] }

export type CssGradientDirectionKey =
  | "to top left"
  | "to top"
  | "to top right"
  | "to left"
  | "radial"
  | "to right"
  | "to bottom left"
  | "to bottom"
  | "to bottom right"

const SIDE_ANGLE_MAP: Record<string, number> = {
  "to top": 0,
  "to top right": 45,
  "to right top": 45,
  "to right": 90,
  "to bottom right": 135,
  "to right bottom": 135,
  "to bottom": 180,
  "to bottom left": 225,
  "to left bottom": 225,
  "to left": 270,
  "to top left": 315,
  "to left top": 315,
}

function clampByte(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(255, Math.round(n)))
}

function clampUnit(n: number): number {
  if (!Number.isFinite(n)) return 0
  return Math.max(0, Math.min(1, n))
}

export function normalizeAngleDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 180
  return ((deg % 360) + 360) % 360
}

export function rgbaToHexa(rgba: ParsedRgba): string {
  const ch = (value: number) => clampByte(value).toString(16).padStart(2, "0").toUpperCase()
  return `#${ch(rgba.r)}${ch(rgba.g)}${ch(rgba.b)}${ch(Math.round(clampUnit(rgba.a) * 255))}`
}

export function rgbaToHex6(rgba: ParsedRgba): string {
  const ch = (value: number) => clampByte(value).toString(16).padStart(2, "0").toUpperCase()
  return `#${ch(rgba.r)}${ch(rgba.g)}${ch(rgba.b)}`
}

export function rgbaToBytes(rgba: ParsedRgba): [number, number, number, number] {
  return [
    clampByte(rgba.r),
    clampByte(rgba.g),
    clampByte(rgba.b),
    clampByte(Math.round(clampUnit(rgba.a) * 255)),
  ]
}

export function parseCssSolidRgba(input: unknown): ParsedRgba | null {
  if (typeof input !== "string") return null
  const trimmed = input.trim()
  if (!trimmed) return null
  const lower = trimmed.toLowerCase()
  if (lower === "transparent" || lower === "none") {
    return { r: 0, g: 0, b: 0, a: 0 }
  }
  const hexMatch = trimmed.match(/^#?([\da-fA-F]{3,8})$/)
  if (hexMatch) {
    const hex = hexMatch[1]!
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0]! + hex[0]!, 16),
        g: parseInt(hex[1]! + hex[1]!, 16),
        b: parseInt(hex[2]! + hex[2]!, 16),
        a: 1,
      }
    }
    if (hex.length === 4) {
      return {
        r: parseInt(hex[0]! + hex[0]!, 16),
        g: parseInt(hex[1]! + hex[1]!, 16),
        b: parseInt(hex[2]! + hex[2]!, 16),
        a: parseInt(hex[3]! + hex[3]!, 16) / 255,
      }
    }
    if (hex.length === 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: 1,
      }
    }
    if (hex.length === 8) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: parseInt(hex.slice(6, 8), 16) / 255,
      }
    }
    return null
  }

  const rgbaMatch = trimmed.match(
    /^rgba?\(\s*([+-]?\d*\.?\d+)(?:\s*,\s*|\s+)([+-]?\d*\.?\d+)(?:\s*,\s*|\s+)([+-]?\d*\.?\d+)(?:\s*(?:,|\/)\s*([+-]?\d*\.?\d+%?))?\s*\)$/i,
  )
  if (rgbaMatch) {
    const rawAlpha = rgbaMatch[4]
    let a = 1
    if (rawAlpha !== undefined) {
      a = rawAlpha.endsWith("%")
        ? clampUnit(Number(rawAlpha.slice(0, -1)) / 100)
        : clampUnit(Number(rawAlpha))
    }
    return {
      r: clampByte(Number(rgbaMatch[1])),
      g: clampByte(Number(rgbaMatch[2])),
      b: clampByte(Number(rgbaMatch[3])),
      a,
    }
  }
  return null
}

/** Split comma-separated tokens outside nested parentheses. */
function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]
    if (ch === "(") depth += 1
    else if (ch === ")") depth = Math.max(0, depth - 1)
    else if (ch === "," && depth === 0) {
      parts.push(body.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = body.slice(start).trim()
  if (tail) parts.push(tail)
  return parts
}

function parseGradientStopToken(token: string): { rgba: ParsedRgba; position?: number } | null {
  const trimmed = token.trim()
  if (!trimmed) return null
  // Extract color token (#hex, rgb/rgba(...), or transparent) plus optional trailing % position.
  const colorPattern =
    /^(#[\da-fA-F]{3,8}|rgba?\([^)]*\)|transparent)\s*(?:(-?\d+(?:\.\d+)?)%)?$/i
  const match = trimmed.match(colorPattern)
  if (!match) return null
  const rgba = parseCssSolidRgba(match[1])
  if (!rgba) return null
  const position = match[2] !== undefined ? clampUnit(Number(match[2]) / 100) : undefined
  return { rgba, position }
}

export function isCssGradientString(value: unknown): value is string {
  if (typeof value !== "string") return false
  const lower = value.trim().toLowerCase()
  return lower.startsWith("linear-gradient(") || lower.startsWith("radial-gradient(")
}

export function angleDegToDirectionKey(angleDeg: number): CssGradientDirectionKey {
  const norm = normalizeAngleDeg(angleDeg)
  const candidates: readonly { key: CssGradientDirectionKey; deg: number }[] = [
    { key: "to top", deg: 0 },
    { key: "to top right", deg: 45 },
    { key: "to right", deg: 90 },
    { key: "to bottom right", deg: 135 },
    { key: "to bottom", deg: 180 },
    { key: "to bottom left", deg: 225 },
    { key: "to left", deg: 270 },
    { key: "to top left", deg: 315 },
  ]
  let best: CssGradientDirectionKey = "to bottom"
  let bestDiff = 360
  for (const item of candidates) {
    const rawDiff = Math.abs(norm - item.deg)
    const diff = Math.min(rawDiff, 360 - rawDiff)
    if (diff < bestDiff) {
      bestDiff = diff
      best = item.key
    }
  }
  return best
}

export function directionKeyToAngleDeg(key: CssGradientDirectionKey): number {
  switch (key) {
    case "to top":
      return 0
    case "to top right":
      return 45
    case "to right":
      return 90
    case "to bottom right":
      return 135
    case "to bottom":
      return 180
    case "to bottom left":
      return 225
    case "to left":
      return 270
    case "to top left":
      return 315
    case "radial":
      return 180
  }
}

/**
 * Parse a CSS color string (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb()`, `rgba()`,
 * `linear-gradient(...)`, `radial-gradient(...)`) or Kit gradient object `{ angle, colors }`
 * into a structured paint AST.
 */
export function parseCssPaint(input: unknown): ParsedCssPaint | null {
  if (input && typeof input === "object" && !Array.isArray(input)) {
    const rec = input as Record<string, unknown>
    if (Array.isArray(rec.colors) && rec.colors.length > 0) {
      const parsedStops: ParsedGradientStop[] = []
      for (let i = 0; i < rec.colors.length; i += 1) {
        const entry = rec.colors[i]
        if (!entry || typeof entry !== "object") continue
        const stopRec = entry as Record<string, unknown>
        const rgba = parseCssSolidRgba(stopRec.color)
        if (!rgba) continue
        const rawPos = Number(stopRec.position)
        const pos = Number.isFinite(rawPos)
          ? rawPos > 1
            ? clampUnit(rawPos / 100)
            : clampUnit(rawPos)
          : rec.colors.length > 1
            ? i / (rec.colors.length - 1)
            : 0
        parsedStops.push({ rgba, hexa: rgbaToHexa(rgba), position: pos })
      }
      if (parsedStops.length === 1) {
        return { kind: "solid", rgba: parsedStops[0]!.rgba, hexa: parsedStops[0]!.hexa }
      }
      if (parsedStops.length >= 2) {
        parsedStops.sort((a, b) => a.position - b.position)
        if (rec.radial === true || rec.type === "radial") {
          return { kind: "radial", stops: parsedStops }
        }
        const angle = Number(rec.angle)
        return {
          kind: "linear",
          angleDeg: normalizeAngleDeg(Number.isFinite(angle) ? angle : 180),
          stops: parsedStops,
        }
      }
    }
    return null
  }

  if (typeof input !== "string") return null
  const trimmed = input.trim()
  if (!trimmed) return null

  const lower = trimmed.toLowerCase()
  if (lower.startsWith("linear-gradient(") || lower.startsWith("radial-gradient(")) {
    const isRadial = lower.startsWith("radial-gradient(")
    const openIdx = trimmed.indexOf("(")
    const closeIdx = trimmed.lastIndexOf(")")
    if (openIdx < 0 || closeIdx <= openIdx) return null
    const body = trimmed.slice(openIdx + 1, closeIdx).trim()
    const tokens = splitTopLevelCommas(body)
    if (tokens.length < 2) return null

    let angleDeg = 180
    let stopStartIdx = 0

    if (isRadial) {
      // Optional shape/size/position prefix (e.g. `circle`, `ellipse at center`)
      if (!parseGradientStopToken(tokens[0]!)) {
        stopStartIdx = 1
      }
    } else {
      const first = tokens[0]!.trim().toLowerCase()
      const degMatch = first.match(/^(-?\d+(?:\.\d+)?)deg$/)
      if (degMatch) {
        angleDeg = normalizeAngleDeg(Number(degMatch[1]))
        stopStartIdx = 1
      } else if (first.endsWith("turn")) {
        const turns = Number(first.slice(0, -4))
        if (Number.isFinite(turns)) {
          angleDeg = normalizeAngleDeg(turns * 360)
          stopStartIdx = 1
        }
      } else if (first.endsWith("rad")) {
        const rads = Number(first.slice(0, -3))
        if (Number.isFinite(rads)) {
          angleDeg = normalizeAngleDeg((rads * 180) / Math.PI)
          stopStartIdx = 1
        }
      } else {
        const collapsed = first.replace(/\s+/g, " ")
        if (collapsed in SIDE_ANGLE_MAP) {
          angleDeg = SIDE_ANGLE_MAP[collapsed]!
          stopStartIdx = 1
        }
      }
    }

    const rawStops = tokens.slice(stopStartIdx).map(parseGradientStopToken)
    if (rawStops.some((s) => s === null) || rawStops.length < 2) return null
    const validStops = rawStops as { rgba: ParsedRgba; position?: number }[]
    const stops: ParsedGradientStop[] = validStops.map((s, idx) => ({
      rgba: s.rgba,
      hexa: rgbaToHexa(s.rgba),
      position: s.position !== undefined ? s.position : idx / (validStops.length - 1),
    }))
    stops.sort((a, b) => a.position - b.position)
    return isRadial ? { kind: "radial", stops } : { kind: "linear", angleDeg, stops }
  }

  const solid = parseCssSolidRgba(trimmed)
  if (solid) {
    return { kind: "solid", rgba: solid, hexa: rgbaToHexa(solid) }
  }
  return null
}

/**
 * Normalize a color or CSS gradient value for persistence / serialization while
 * preserving `#RRGGBBAA` alpha and valid CSS gradients (fixes `DEF-BOARD-23` / `DEF-LAYOUT-04`).
 */
export function sanitizeCssColorOrGradient(
  input: unknown,
  options?: { allowGradient?: boolean; preserveAlpha?: boolean },
): string | undefined {
  if (typeof input !== "string") return undefined
  const trimmed = input.trim()
  if (!trimmed) return undefined
  const allowGradient = options?.allowGradient !== false
  const preserveAlpha = options?.preserveAlpha !== false
  const parsed = parseCssPaint(trimmed)
  if (!parsed) return undefined
  if (parsed.kind === "solid") {
    const alphaByte = clampByte(Math.round(clampUnit(parsed.rgba.a) * 255))
    const hadExplicitAlpha =
      /^#[\da-fA-F]{4}$/.test(trimmed) ||
      /^#[\da-fA-F]{8}$/.test(trimmed) ||
      /^rgba\(/i.test(trimmed) ||
      trimmed.toLowerCase() === "transparent"
    if (preserveAlpha && (alphaByte < 255 || hadExplicitAlpha)) {
      return rgbaToHexa(parsed.rgba).toLowerCase()
    }
    return rgbaToHex6(parsed.rgba).toLowerCase()
  }
  if (!allowGradient) {
    const first = parsed.stops[0]?.rgba
    if (!first) return undefined
    return preserveAlpha ? rgbaToHexa(first).toLowerCase() : rgbaToHex6(first).toLowerCase()
  }
  const stopParts = parsed.stops
    .map((s) => `${s.hexa} ${Math.round(s.position * 100)}%`)
    .join(", ")
  if (parsed.kind === "radial") {
    return `radial-gradient(circle, ${stopParts})`
  }
  return `linear-gradient(${Math.round(parsed.angleDeg * 100) / 100}deg, ${stopParts})`
}

/**
 * Convert a parsed or raw CSS color/gradient into a Kit-compatible value:
 * - Solid color: `#rrggbb` or `#rrggbbaa`
 * - Gradient: CSS gradient string or `{ angle, colors, radial }` depending on caller needs.
 */
export function kitValueToCssColorOrGradient(value: unknown, fallback = "#38bdf8"): string {
  const parsed = parseCssPaint(value)
  if (!parsed) return fallback
  if (parsed.kind === "solid") {
    const alphaByte = clampByte(Math.round(clampUnit(parsed.rgba.a) * 255))
    return alphaByte < 255 ? parsed.hexa : rgbaToHex6(parsed.rgba)
  }
  const stopParts = parsed.stops
    .map((s) => `${s.hexa} ${Math.round(s.position * 100)}%`)
    .join(", ")
  return parsed.kind === "radial"
    ? `radial-gradient(circle, ${stopParts})`
    : `linear-gradient(${Math.round(parsed.angleDeg)}deg, ${stopParts})`
}

/** Convert a solid/gradient paint's first (or averaged) color to RGBA bytes for fallback-only surfaces. */
export function cssPaintPrimaryRgbaBytes(input: unknown): [number, number, number, number] | null {
  const parsed = parseCssPaint(input)
  if (!parsed) return null
  if (parsed.kind === "solid") return rgbaToBytes(parsed.rgba)
  const visible = parsed.stops.find((s) => s.rgba.a > 0) ?? parsed.stops[0]
  return visible ? rgbaToBytes(visible.rgba) : null
}
