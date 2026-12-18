/** Kit catalog (14 families, 913 templates), canonical /kits asset URL helper, and template loader. */

import rawCatalog from "./data/referenceKits.json"
import { starBluePulseKitId, starBluePulseKitOptions } from "@/vendor/data-wind/data/bubbleBars"
import { tGroupedBarData } from "@/vendor/data-wind/data/tGroupedBar"
import type { KitCatalogEntry, KitFamily, ReferenceKitWidget } from "./types"

interface RawKitEntry {
  id: string
  referenceId?: string
  label: string
  thumbnail: string
  category: string
  categories?: string[]
  sourceUrl?: string
  template: string
  widgetTypes: string[]
}

interface RawKitFamily {
  id: string
  label: string
  thumbnail: string
  categories: string[]
  entries: RawKitEntry[]
}

interface RawKitCatalog {
  families: RawKitFamily[]
}

export interface KitFilterOptions {
  familyId?: string
  category?: string
  query?: string
  widgetType?: string
  widgetTypePrefix?: string
}

/**
 * Normalize a kit asset/template URL for digitalTwin.
 * Preserves http(s)://, data:, /api/..., and normalizes ./kits/... or kits/... to root-relative /kits/...
 */
export function kitAssetUrl(rawPath?: string | null): string {
  const trimmed = (rawPath ?? "").trim()
  if (!trimmed) return ""
  if (/^(https?:|data:|blob:)/i.test(trimmed)) return trimmed
  if (trimmed.startsWith("/api/")) return trimmed
  if (trimmed.startsWith("./kits/")) return trimmed.slice(1)
  if (trimmed.startsWith("kits/")) return `/${trimmed}`
  if (trimmed.startsWith("/kits/")) return trimmed
  if (trimmed.startsWith("./")) return trimmed.slice(1)
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`
}

const rawData = rawCatalog as RawKitCatalog

export const kitFamilies: KitFamily[] = rawData.families.map((family) => ({
  id: family.id,
  label: family.label,
  thumbnail: kitAssetUrl(family.thumbnail),
  categories: family.categories,
  entries: family.entries.map((entry) => ({
    ...entry,
    thumbnail: kitAssetUrl(entry.thumbnail),
    template: kitAssetUrl(entry.template),
    familyId: family.id,
    familyLabel: family.label,
  })),
}))

export const kitCatalog: KitCatalogEntry[] = kitFamilies.flatMap((family) => family.entries)

const catalogIndex = new Map<string, KitCatalogEntry>(kitCatalog.map((entry) => [entry.id, entry]))

export const lightKitFamily: KitFamily | undefined = kitFamilies.find(
  (family) => family.id === "light",
)

/** Look up a kit catalog entry by its id. */
export function kitById(id: string): KitCatalogEntry | undefined {
  return catalogIndex.get(id)
}

function buildStarBluePulseTemplate(): ReferenceKitWidget {
  const privateData: Record<string, unknown> = Array.isArray(tGroupedBarData)
    ? { rows: tGroupedBarData }
    : { ...(tGroupedBarData as Record<string, unknown>) }
  return {
    uid: starBluePulseKitId,
    name: "星蓝脉冲柱状图",
    type: "widget.echarts.column",
    widgetType: "widget.echarts.column",
    position: [0, 0],
    size: [520, 300],
    options: { ...(starBluePulseKitOptions as Record<string, unknown>) },
    privateData,
    widgets: [],
  }
}

const templatePromiseCache = new Map<string, Promise<ReferenceKitWidget>>()

function cloneKitWidget<T>(value: T): T {
  return typeof structuredClone === "function"
    ? structuredClone(value)
    : (JSON.parse(JSON.stringify(value)) as T)
}

/** Load and cache a kit template JSON by catalog entry or kit id. */
export async function loadKitTemplate(
  entryOrId: KitCatalogEntry | string,
): Promise<ReferenceKitWidget> {
  const id = typeof entryOrId === "string" ? entryOrId : entryOrId.id
  if (id === starBluePulseKitId) {
    return buildStarBluePulseTemplate()
  }

  const entry = typeof entryOrId === "string" ? kitById(entryOrId) : entryOrId
  if (!entry) {
    throw new Error(`Unknown kit template id: ${id}`)
  }

  const cacheKey = entry.id || entry.template
  let pending = templatePromiseCache.get(cacheKey)
  if (!pending) {
    const url = kitAssetUrl(entry.template)
    pending = fetch(url)
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(`Failed to load kit template (${res.status}): ${url}`)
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
  return cloneKitWidget(loaded)
}

/** Filter catalog entries by family, category, search query, and widget type. */
export function filterKitEntries(
  filters: KitFilterOptions = {},
  entries: readonly KitCatalogEntry[] = kitCatalog,
): KitCatalogEntry[] {
  const familyId = filters.familyId && filters.familyId !== "all" ? filters.familyId : undefined
  const category = filters.category && filters.category !== "全部" ? filters.category : undefined
  const query = filters.query?.trim().toLowerCase() ?? ""
  const widgetType = filters.widgetType?.trim()
  const widgetTypePrefix = filters.widgetTypePrefix?.trim()

  return entries.filter((entry) => {
    if (familyId && entry.familyId !== familyId) return false
    if (category) {
      const hasCat =
        entry.category === category || Boolean(entry.categories?.includes(category))
      if (!hasCat) return false
    }
    if (widgetType && !entry.widgetTypes.includes(widgetType)) return false
    if (
      widgetTypePrefix &&
      !entry.widgetTypes.some((type) => type.startsWith(widgetTypePrefix))
    ) {
      return false
    }
    if (query) {
      const haystack =
        `${entry.label} ${entry.category} ${entry.familyLabel} ${entry.id} ${entry.widgetTypes.join(" ")}`.toLowerCase()
      if (!haystack.includes(query)) return false
    }
    return true
  })
}

/** Count kit entries matching the given filter criteria. */
export function countMatchingKits(
  filters: KitFilterOptions = {},
  entries: readonly KitCatalogEntry[] = kitCatalog,
): number {
  return filterKitEntries(filters, entries).length
}
