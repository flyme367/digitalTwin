/**
 * Configurable GIS test-imagery domain blocklist (`VITE_TEST_IMAGERY_BLOCKED_DOMAINS`).
 *
 * Shared by both B7 production publish validation (`AssetCheckModal.tsx`) and
 * GIS tile template preloading (`twinRenderer.ts`). Pure TypeScript with zero
 * React/DOM dependencies so it is safe to bundle in `publish/dist/charts.js`.
 *
 * Defaults to an empty list (flag-only B7 via `isTestImagery` / `is-test-imagery`).
 */

let blockedDomainsOverride: string[] | null = null

function normalizeDomainEntry(rawEntry: string): string {
  let item = rawEntry.trim().toLowerCase()
  if (!item) return ""
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(item)) {
    try {
      item = new URL(item).hostname.toLowerCase()
    } catch {
      const m = item.match(/^[a-z][a-z0-9+.-]*:\/\/([^/?#:]+)/i)
      item = m?.[1]?.toLowerCase() ?? ""
    }
  } else {
    item = item.replace(/^\*+\./, "").replace(/^\.+/, "")
    const slashIdx = item.search(/[/?#]/)
    if (slashIdx >= 0) item = item.slice(0, slashIdx)
    const colonIdx = item.indexOf(":")
    if (colonIdx >= 0) item = item.slice(0, colonIdx)
  }
  item = item.replace(/^\.+|\.+$/g, "")
  if (!item || /[\s/\\]/.test(item)) return ""
  return item
}

/** Parse a comma/semicolon/whitespace-separated domain list into normalized lowercase hostnames. */
export function parseBlockedTestImageryDomains(raw: string): string[] {
  if (!raw || !raw.trim()) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const token of raw.split(/[\s,;]+/)) {
    const normalized = normalizeDomainEntry(token)
    if (normalized && !seen.has(normalized)) {
      seen.add(normalized)
      out.push(normalized)
    }
  }
  return out
}

function readRawBlockedDomains(): string {
  const viteEnv = (import.meta as { env?: Record<string, unknown> }).env
  const fromVite = viteEnv?.VITE_TEST_IMAGERY_BLOCKED_DOMAINS
  if (typeof fromVite === "string" && fromVite.trim()) {
    return fromVite
  }
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  const fromProcess = proc?.env?.VITE_TEST_IMAGERY_BLOCKED_DOMAINS
  if (typeof fromProcess === "string" && fromProcess.trim()) {
    return fromProcess
  }
  return ""
}

/** Override configured blocked test-imagery domains at runtime (for tests). Pass `null` to restore env reading. */
export function setBlockedTestImageryDomainsOverride(domains: readonly string[] | null): void {
  if (domains === null) {
    blockedDomainsOverride = null
    return
  }
  blockedDomainsOverride = parseBlockedTestImageryDomains(domains.join(","))
}

/** Return the active list of blocked GIS test-imagery domains (default: `[]`). */
export function getBlockedTestImageryDomains(): string[] {
  if (blockedDomainsOverride !== null) {
    return blockedDomainsOverride
  }
  return parseBlockedTestImageryDomains(readRawBlockedDomains())
}

function extractUrlHostname(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null
  if (!/^https?:\/\//i.test(trimmed)) return null
  try {
    return new URL(trimmed).hostname.toLowerCase()
  } catch {
    const match = trimmed.match(/^https?:\/\/([^/?#:]+)/i)
    return match?.[1]?.toLowerCase() ?? null
  }
}

/** Return true if `url` points to a hostname (or subdomain) in the configured test-imagery blocklist. */
export function isBlockedTestImageryUrl(
  url: unknown,
  domains?: readonly string[],
): boolean {
  if (typeof url !== "string") return false
  const activeDomains = domains ?? getBlockedTestImageryDomains()
  if (activeDomains.length === 0) return false
  const hostname = extractUrlHostname(url)
  if (!hostname) return false
  return activeDomains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`))
}
