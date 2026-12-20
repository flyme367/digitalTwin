export const AUTH_TOKEN_STORAGE_KEY = "dt:auth:token"
export const AUTH_CHANGED_EVENT = "dt:auth-changed"

export type AuthSession = {
  authenticated: boolean
  authRequired: boolean
  userId?: string
  username?: string
  displayName?: string
  tenantId?: string
  role?: string
  effectiveOwnerScope: string
  boundByAuth: boolean
  expiresAt?: string
  accessToken?: string
}

function safeLocalStorage(): Storage | null {
  if (typeof window === "undefined") return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function loadAuthToken(): string | null {
  const storage = safeLocalStorage()
  if (!storage) return null
  const raw = storage.getItem(AUTH_TOKEN_STORAGE_KEY)?.trim()
  return raw ? raw : null
}

export function saveAuthToken(token: string): void {
  const storage = safeLocalStorage()
  if (!storage) return
  const trimmed = token.trim()
  if (trimmed) {
    storage.setItem(AUTH_TOKEN_STORAGE_KEY, trimmed)
  } else {
    storage.removeItem(AUTH_TOKEN_STORAGE_KEY)
  }
}

export function clearAuthToken(): void {
  const storage = safeLocalStorage()
  if (!storage) return
  storage.removeItem(AUTH_TOKEN_STORAGE_KEY)
}

export function authHeaders(): Record<string, string> {
  const token = loadAuthToken()
  return token ? { Authorization: `Bearer ${token}` } : {}
}

export function emitAuthChanged(): void {
  if (typeof window === "undefined" || typeof window.dispatchEvent !== "function") return
  window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT))
}

export function subscribeAuthChanged(callback: () => void): () => void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function") {
    return () => {}
  }
  const listener = () => callback()
  window.addEventListener(AUTH_CHANGED_EVENT, listener)
  return () => {
    window.removeEventListener(AUTH_CHANGED_EVENT, listener)
  }
}
