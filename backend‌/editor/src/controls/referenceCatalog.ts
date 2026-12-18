/** Shanhaibi 1:1 control catalog (29 dark + 10 light) and template loader. */

import rawControls from "./data/referenceControls.json"
import type { ControlKind } from "./catalog"
import type { KitCatalogEntry, ReferenceKitWidget } from "@/kits/types"

/** Pure URL normalizer — intentionally decoupled from `@/kits/catalog` so publish bundles stay free of `referenceKits.json`. */
function normalizeControlAssetUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  if (/^(https?:|data:|blob:|\/)/i.test(trimmed)) return trimmed
  if (trimmed.startsWith("./kits/")) return `/${trimmed.slice(2)}`
  if (trimmed.startsWith("kits/")) return `/${trimmed}`
  return `/kits/${trimmed.replace(/^\.?\//, "")}`
}

export interface ControlReferenceEntry {
  id: string
  referenceId: string
  theme: "dark" | "light"
  order: number
  label: string
  category: string
  controlKind: ControlKind
  widgetType: string
  widgetTypes: string[]
  size: [number, number]
  thumbnail: string
  template: string
  docLink: string
  version: number
}

interface RawReferenceControlsFile {
  dark: ControlReferenceEntry[]
  light: ControlReferenceEntry[]
}

const rawData = rawControls as RawReferenceControlsFile

function normalizeEntry(entry: ControlReferenceEntry): ControlReferenceEntry {
  return {
    ...entry,
    thumbnail: normalizeControlAssetUrl(entry.thumbnail),
    template: normalizeControlAssetUrl(entry.template),
  }
}

export const darkControlEntries: ControlReferenceEntry[] = rawData.dark.map(normalizeEntry)
export const lightControlEntries: ControlReferenceEntry[] = rawData.light.map(normalizeEntry)
export const allControlEntries: ControlReferenceEntry[] = [
  ...darkControlEntries,
  ...lightControlEntries,
]

const entryIndex = new Map<string, ControlReferenceEntry>(
  allControlEntries.map((entry) => [entry.id, entry]),
)

const darkByKind = new Map<ControlKind, ControlReferenceEntry>(
  darkControlEntries.map((entry) => [entry.controlKind, entry]),
)

export function controlReferenceById(id: string): ControlReferenceEntry | undefined {
  return entryIndex.get(id)
}

export function darkControlReferenceByKind(kind: ControlKind): ControlReferenceEntry | undefined {
  return darkByKind.get(kind)
}

export function controlDocLinkForWidgetType(widgetType?: string): string {
  if (!widgetType) return ""
  return allControlEntries.find((entry) => entry.widgetType === widgetType && entry.docLink)?.docLink ?? ""
}

export function controlEntryToKitCatalogEntry(entry: ControlReferenceEntry): KitCatalogEntry {
  return {
    id: entry.id,
    referenceId: entry.referenceId,
    label: entry.label,
    thumbnail: entry.thumbnail,
    category: entry.category,
    categories: [entry.category],
    template: entry.template,
    widgetTypes: entry.widgetTypes,
    familyId: entry.theme === "light" ? "control-light" : "control-dark",
    familyLabel: entry.theme === "light" ? "浅色控件" : "默认控件",
  }
}

const templatePromiseCache = new Map<string, Promise<ReferenceKitWidget>>()

function cloneWidget<T>(value: T): T {
  return typeof structuredClone === "function"
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T)
}

/** Load and cache a Shanhaibi control template JSON. */
export async function loadControlTemplate(
  entryOrId: ControlReferenceEntry | string,
): Promise<ReferenceKitWidget> {
  const entry = typeof entryOrId === "string" ? controlReferenceById(entryOrId) : entryOrId
  if (!entry) {
    throw new Error(`Unknown control template id: ${String(entryOrId)}`)
  }
  const cacheKey = entry.id || entry.template
  let pending = templatePromiseCache.get(cacheKey)
  if (!pending) {
    const url = normalizeControlAssetUrl(entry.template)
    pending = fetch(url)
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Failed to load control template (${res.status}): ${url}`)
        }
        return (await res.json()) as ReferenceKitWidget
      })
      .catch((err) => {
        templatePromiseCache.delete(cacheKey)
        throw err
      })
    templatePromiseCache.set(cacheKey, pending)
  }
  const loaded = await pending
  return cloneWidget(loaded)
}
