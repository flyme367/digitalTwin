import type { EditableLayer } from "@/lib/editorTypes"

/**
 * Pure visual fields permitted when copying/pasting `widgetConfig` style between layers.
 * Content (`content`/`title`/`value`/`textRows`/`options`...), data bindings, filters,
 * map/selection metadata and `__dt_*` keys are strictly excluded (`DEF-BOARD-01`).
 */
const STYLE_WIDGET_CONFIG_KEYS = [
  "textAlign",
  "vAlign",
  "fontFamily",
  "fontSpacing",
  "fontIndent",
  "italic",
  "textOverflow",
  "lineHeight",
  "textColor",
  "titleColor",
  "titleFontSize",
  "unitColor",
  "unitFontSize",
  "unitPosition",
  "glowColor",
  "glowBlur",
  "glowOffsetX",
  "glowOffsetY",
  "shadowColor",
  "shadowBlur",
  "shadowOffsetX",
  "shadowOffsetY",
  "playAnimation",
  "animationType",
  "animationDurationSec",
  "animationDelaySec",
  "animationLoop",
  "trendUpColor",
  "trendFlatColor",
  "trendDownColor",
  "tableHeaderBg",
  "tableHeaderColor",
  "tableRowBg",
  "tableOddRowBg",
  "tableRowColor",
  "tableBorderColor",
  "tableShowGrid",
  "tableColAligns",
  "cloudColors",
  "panelBackgroundImage",
  "panelBackgroundFillMode",
  "panelBackgroundBlur",
  "panelBackgroundNinePatchEnabled",
  "panelBackgroundNinePatchTop",
  "panelBackgroundNinePatchRight",
  "panelBackgroundNinePatchBottom",
  "panelBackgroundNinePatchLeft",
  "selectionHighlightColor",
] as const

const STYLE_KIT_OPTION_EXACT_KEYS = new Set<string>([
  "background",
  "background-color",
  "background-image",
  "background-fill-type",
  "background-image-scale",
  "background-image-position",
  "background-blur",
  "use-nine-patch",
  "nine-patch",
  "border",
  "border-color",
  "border-width",
  "border-style",
  "border-radius",
  "box-shadow",
  "opacity",
  "font",
  "font-family",
  "font-size",
  "font-color",
  "font-weight",
  "font-style",
  "text-align",
  "line-height",
  "letter-spacing",
  "color",
  "graphicalColor",
  "graphicalBackground",
  "graphicalTexture",
  "showBackground",
  "strokeColor",
  "strokeWidth",
  "fill",
  "stroke",
  "show-hover",
  "show-select",
])

const STYLE_KIT_OPTION_PATTERN =
  /^(bg|border|font|text-color|color|stroke|fill|shadow|radius|padding|margin|opacity|graphical(Color|Background|Texture|Border)|.*-(color|bg|background|border|radius|shadow|font|style|width|opacity|size))$/i

const FORBIDDEN_KIT_OPTION_PATTERN =
  /^(data|table|field|source|__dt_|private|condition|selection|linkage|url|src|api|sql|query|content|title|subtitle|value|unit|label|items|options|columns|rows|text$|text-content|dropdown-item-fields|placeholder|tooltip|manual|doc|svgPath|geoJson)/i

/** Extracts a pure style subset of `widgetConfig` (never copying content or bindings). */
export function extractStyleWidgetConfig(
  widgetConfig: EditableLayer["widgetConfig"] | undefined,
): Partial<NonNullable<EditableLayer["widgetConfig"]>> | undefined {
  if (!widgetConfig) return undefined
  const src = widgetConfig as Record<string, unknown>
  const out: Record<string, unknown> = {}
  for (const key of STYLE_WIDGET_CONFIG_KEYS) {
    if (key in src && src[key] !== undefined) {
      out[key] = structuredClone(src[key])
    }
  }
  return Object.keys(out).length > 0
    ? (out as Partial<NonNullable<EditableLayer["widgetConfig"]>>)
    : undefined
}

/** Extracts a pure style subset of `kit.source.options`. */
export function extractStyleKitOptions(
  options: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!options) return undefined
  const out: Record<string, unknown> = {}
  for (const [key, val] of Object.entries(options)) {
    if (val === undefined) continue
    if (FORBIDDEN_KIT_OPTION_PATTERN.test(key)) continue
    if (STYLE_KIT_OPTION_EXACT_KEYS.has(key) || STYLE_KIT_OPTION_PATTERN.test(key)) {
      out[key] = structuredClone(val)
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

/** Extracts pure visual fields of `layer.control` (`boxStyle` / `selectStyle`). */
export function extractStyleControlStyles(
  control: EditableLayer["control"] | undefined,
): { boxStyle?: unknown; selectStyle?: unknown } | undefined {
  if (!control) return undefined
  const rec = control as unknown as Record<string, unknown>
  const out: { boxStyle?: unknown; selectStyle?: unknown } = {}
  if (rec.boxStyle !== undefined) out.boxStyle = structuredClone(rec.boxStyle)
  if (rec.selectStyle !== undefined) out.selectStyle = structuredClone(rec.selectStyle)
  return out.boxStyle !== undefined || out.selectStyle !== undefined ? out : undefined
}
