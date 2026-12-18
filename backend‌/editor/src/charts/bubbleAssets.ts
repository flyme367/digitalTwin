import { isStarBluePulseTexture, type BubbleBarPreset } from "@/vendor/data-wind/data/bubbleBars"

const assets = import.meta.glob<string>("../vendor/data-wind/assets/*.webp", {
  eager: true, query: "?url", import: "default",
})
const assetUrl = (file: string) => assets[`../vendor/data-wind/assets/${file}`]
const pulseFile = "0b72afc0b909d9901695e045b02de48b079f713fd6a6e0b14e36b7ece121b303.webp"
const mappedTextureKeys = new Map<string, string>()
let nextTextureId = 0

const violetPanel = {
  "chart-case:violet-background": "f8bf3782edb21d98cf96c6a9498f1e1d4c304827a79b7b6b14314ada4b56870e.webp",
  "chart-case:violet-frame": "e6cab302ad06e63831ba7394cc5885d88a58fd68f65f038475f29d2f94a8e90a.webp",
  "chart-case:violet-icon": "0a3b7b6945d9be62cd8b7788447976ac934593099b7bb6d8f8bb548b6fef9cd7.webp",
  "chart-case:violet-divider": "2f81ef6ce726605d530d0a51a120ba4183c3e273d74529cecc161ec20e0ef9f4.webp",
} as const

export function resolvePublishedChartTexture(key: string, url: string) {
  const mapped = /^chart-texture:(\d+)$/.exec(key)
  if (mapped) {
    mappedTextureKeys.set(url, key)
    nextTextureId = Math.max(nextTextureId, Number(mapped[1]) + 1)
  }
  const file = Object.hasOwn(violetPanel, key)
    ? violetPanel[key as keyof typeof violetPanel]
    : /^chart-case:([\da-f]{64}\.webp)$/.exec(key)?.[1]
  return (file && assetUrl(file)) || url
}

/** Register bundled assets separately from the chart snapshot's texture references. */
export function bubbleTextureKey(
  source: unknown, preset: BubbleBarPreset | undefined, images: Map<string, string> | undefined,
): string | undefined {
  if (preset === "violet1" || preset === "violet2") {
    for (const [key, file] of Object.entries(violetPanel)) {
      const url = assetUrl(file)
      if (url) images?.set(key, url)
    }
  }
  if (typeof source !== "string") return undefined
  // Preserve the distinction between a cleared texture and an older DTCH snapshot.
  if (!source) return "chart-texture:clear"
  if (source.startsWith("data:image/") || source.length > 512) {
    const key = mappedTextureKeys.get(source) ?? `chart-texture:${nextTextureId++}`
    mappedTextureKeys.set(source, key)
    images?.set(key, source)
    return key
  }
  const file = isStarBluePulseTexture(source)
    ? pulseFile
    : /^(?:\.\/|\/)kits\/assets\/([\da-f]{64}\.webp)$/i.exec(source)?.[1]
  if (!file) return undefined
  const url = assetUrl(file)
  if (!url) return undefined
  const key = `chart-case:${file}`
  images?.set(key, url)
  return key
}
