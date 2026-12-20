import type { DataSourceDef } from "@/lib/api"

const CONFIG_URL_KEYS = ["url", "endpoint", "baseUrl", "bridgeUrl", "wsUrl"] as const

export type ApiDomainPreviewItem = {
  sourceId: string
  sourceName: string
  field: string
  before: string
  after: string
}

export type ApiDomainPreviewResult = {
  matchedCount: number
  totalReplacements: number
  items: ApiDomainPreviewItem[]
}

function scanRecord(
  sourceId: string,
  sourceName: string,
  record: Record<string, unknown>,
  prefix: string,
  oldDomain: string,
  newDomain: string,
  out: ApiDomainPreviewItem[],
): void {
  const endpoint = record.endpoint
  if (typeof endpoint === "string" && endpoint.includes(oldDomain)) {
    out.push({
      sourceId,
      sourceName,
      field: `${prefix}endpoint`,
      before: endpoint,
      after: endpoint.split(oldDomain).join(newDomain),
    })
  }
  const cfg = record.config
  if (cfg && typeof cfg === "object" && !Array.isArray(cfg)) {
    const cfgRecord = cfg as Record<string, unknown>
    for (const key of CONFIG_URL_KEYS) {
      const val = cfgRecord[key]
      if (typeof val === "string" && val.includes(oldDomain)) {
        out.push({
          sourceId,
          sourceName,
          field: `${prefix}config.${key}`,
          before: val,
          after: val.split(oldDomain).join(newDomain),
        })
      }
    }
  }
}

export function previewApiDomainReplacement(
  sources: readonly DataSourceDef[],
  oldDomain: string,
  newDomain: string,
): ApiDomainPreviewResult {
  const oldTrimmed = oldDomain.trim()
  const newTrimmed = newDomain.trim()
  if (!oldTrimmed || oldTrimmed === newTrimmed) {
    return { matchedCount: 0, totalReplacements: 0, items: [] }
  }
  const replacement = newTrimmed || oldTrimmed
  const items: ApiDomainPreviewItem[] = []
  const matchedSourceIds = new Set<string>()

  for (const src of sources) {
    const record = src as unknown as Record<string, unknown>
    const beforeLen = items.length
    scanRecord(src.id, src.name, record, "", oldTrimmed, replacement, items)
    const backup = record._dynamicSourceBackup
    if (backup && typeof backup === "object" && !Array.isArray(backup)) {
      scanRecord(
        src.id,
        src.name,
        backup as Record<string, unknown>,
        "_dynamicSourceBackup.",
        oldTrimmed,
        replacement,
        items,
      )
    }
    if (items.length > beforeLen) {
      matchedSourceIds.add(src.id)
    }
  }

  return {
    matchedCount: matchedSourceIds.size,
    totalReplacements: items.length,
    items,
  }
}
