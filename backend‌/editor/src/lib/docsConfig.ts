/**
 * Configurable documentation base URL helper (`VITE_DOCS_BASE_URL`).
 *
 * When unset (default), all documentation URL resolvers return `""` so UI entry
 * points gracefully hide external tutorial/help links. When configured to an
 * `http://`, `https://`, or root-relative `/...` base path, all component,
 * chart, sky, and camera documentation links resolve against that base.
 */

let docsBaseUrlOverride: string | null = null

function readRawDocsBaseUrl(): string {
  if (docsBaseUrlOverride !== null) {
    return docsBaseUrlOverride
  }
  const viteEnv = (import.meta as { env?: Record<string, unknown> }).env
  const fromVite = viteEnv?.VITE_DOCS_BASE_URL
  if (typeof fromVite === "string" && fromVite.trim()) {
    return fromVite
  }
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process
  const fromProcess = proc?.env?.VITE_DOCS_BASE_URL
  if (typeof fromProcess === "string" && fromProcess.trim()) {
    return fromProcess
  }
  return ""
}

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7f) return true
  }
  return /\s/.test(value)
}

function normalizeDocsBaseUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ""
  if (hasControlOrWhitespace(trimmed)) return ""
  if (trimmed.startsWith("//")) return ""
  if (trimmed.startsWith("/")) {
    return trimmed.replace(/\/+$/, "") || "/"
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return ""
    }
    return parsed.toString().replace(/\/+$/, "")
  } catch {
    return ""
  }
}

/** Override `VITE_DOCS_BASE_URL` at runtime (primarily for unit tests). Pass `null` to clear. */
export function setDocsBaseUrlOverride(rawUrl: string | null): void {
  docsBaseUrlOverride = rawUrl
}

/** Return the sanitized docs base URL without trailing slash, or `""` when unconfigured. */
export function getDocsBaseUrl(): string {
  return normalizeDocsBaseUrl(readRawDocsBaseUrl())
}

/** Resolve a semantic doc slug against `VITE_DOCS_BASE_URL`; returns `""` when unconfigured. */
export function resolveDocUrl(slug?: string | null): string {
  const base = getDocsBaseUrl()
  if (!base) return ""
  const cleanSlug = (slug ?? "").trim().replace(/^\/+|\/+$/g, "")
  if (!cleanSlug) {
    return base === "/" ? "/" : `${base}/`
  }
  return base === "/" ? `/${cleanSlug}/` : `${base}/${cleanSlug}/`
}
