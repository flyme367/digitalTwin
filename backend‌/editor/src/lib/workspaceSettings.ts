import type { DeploymentSettingsConfig } from "@/lib/publishedProject"

export type WorkbenchTheme = "dark" | "light"

export type AutoSaveSetting = {
  autoSaveProject: boolean
  autoSaveInterval: number
}

export type WorkspacePublishDefaults = {
  syncMode: "realtime" | "manual"
  showToolbar: boolean
  accessMode: "directAndIframe" | "directOnly" | "iframeWhitelist"
  mobileScale: boolean
  cloudRenderEnabled: boolean
  cloudMaxConcurrency: number
}

export type WorkspaceExtensionSettings = {
  luaEnabled: boolean
  gpuPreference: "webgpu" | "webgl2"
}

export type WorkspaceSettingsState = {
  theme: WorkbenchTheme
  showAccountInfo: boolean
  deleteConfirm: boolean
  autoSave: AutoSaveSetting
  saveHistorySnapshot: boolean
  publishDefaults: WorkspacePublishDefaults
  extensions: WorkspaceExtensionSettings
  assetScope: string
}

export type LocalHistorySnapshotMeta = {
  id: string
  projectId: string
  label: string
  savedAt: string
  boardCount?: number
  revision?: string | null
}

export const WORKBENCH_THEME_KEY = "WORKBENCH_THEME"
export const DELETE_CONFIRM_KEY = "DELETE_CONFIRM"
export const DELETE_REMIND_KEY = "DELETE_REMIND"
export const SKIP_DELETE_CONFIRM_KEY = "dt:skip-delete-confirm"
export const AUTO_SAVE_KEY = "AUTO_SAVE"
export const SAVE_HISTORY_SNAPSHOT_KEY = "SAVE_HISTORY_SNAPSHOT"
export const SHOW_ACCOUNT_INFO_KEY = "SHOW_ACCOUNT_INFO"
export const WORKSPACE_PUBLISH_DEFAULTS_KEY = "WORKSPACE_PUBLISH_DEFAULTS"
export const WORKSPACE_EXTENSIONS_KEY = "WORKSPACE_EXTENSIONS"
export const WORKSPACE_ASSET_SCOPE_KEY = "WORKSPACE_ASSET_SCOPE"
export const QUICK_START_COLLAPSED_KEY = "QUICK_START_COLLAPSED"
export const HISTORY_SNAPSHOTS_KEY = "DT_HISTORY_SNAPSHOTS"

export const WORKBENCH_VERSION = "4.7.14"

const DARK_CSS_VARS: Record<string, string> = {
  "--background": "#0f1115",
  "--foreground": "#f3f4f6",
  "--card": "#171a21",
  "--card-foreground": "#e5e7eb",
  "--popover": "#1a1d24",
  "--popover-foreground": "#f3f4f6",
  "--primary": "#0b84ff",
  "--primary-foreground": "#ffffff",
  "--secondary": "#232732",
  "--secondary-foreground": "#d1d5db",
  "--muted": "#20242e",
  "--muted-foreground": "#8b92a2",
  "--accent": "#232732",
  "--accent-foreground": "#f9fafb",
  "--destructive": "#ef4444",
  "--border": "rgba(255, 255, 255, 0.08)",
  "--input": "rgba(255, 255, 255, 0.12)",
  "--ring": "#0b84ff",
  "--accent-text": "#60a5fa",
  "--accent-surface": "rgba(11, 132, 255, 0.14)",
  "--accent-border": "rgba(11, 132, 255, 0.34)",
  "--switch-off-bg": "#363b47",
  "--dialog-shadow": "0 20px 56px rgba(0, 0, 0, 0.72)",
  "--tooltip-bg": "#1a1d24",
  "--tooltip-fg": "#f3f4f6",
  "--tooltip-border": "rgba(255, 255, 255, 0.08)",
  "--sidebar-bg": "#14171d",
  "--sidebar-border": "rgba(255, 255, 255, 0.06)",
  "--sidebar-divider": "rgba(255, 255, 255, 0.07)",
  "--sidebar-link-fg": "#cbd5e1",
  "--sidebar-link-hover": "rgba(255, 255, 255, 0.055)",
  "--tutorial-tray-bg": "#12151b",
  "--tutorial-tray-border": "rgba(255, 255, 255, 0.06)",
  "--tutorial-card-bg": "#171a21",
  "--card-border": "rgba(255, 255, 255, 0.07)",
  "--card-title": "#e2e8f0",
  "--card-shadow": "0 1px 2px rgba(0, 0, 0, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.03)",
  "--card-shadow-hover": "0 14px 32px -14px rgba(0, 0, 0, 0.75)",
  "--hairline": "rgba(255, 255, 255, 0.08)",
  "--search-ring": "rgba(255, 255, 255, 0.09)",
  "--topbar-btn-border": "rgba(255, 255, 255, 0.14)",
  "--preview-empty-bg": "#12151c",
  "--preview-empty-glyph-bg": "rgba(255, 255, 255, 0.035)",
  "--preview-empty-glyph-stroke": "rgba(148, 163, 184, 0.36)",
  "--badge-live-bg": "rgba(12, 16, 23, 0.78)",
  "--badge-live-border": "rgba(56, 189, 248, 0.38)",
  "--badge-live-fg": "#7dd3fc",
  "--badge-live-dot": "#38bdf8",
  "--badge-accent-warm": "#ff6b35",
}

const LIGHT_CSS_VARS: Record<string, string> = {
  "--background": "#f4f6f9",
  "--foreground": "#111827",
  "--card": "#ffffff",
  "--card-foreground": "#1f2937",
  "--popover": "#ffffff",
  "--popover-foreground": "#111827",
  "--primary": "#0077e6",
  "--primary-foreground": "#ffffff",
  "--secondary": "#eef1f5",
  "--secondary-foreground": "#1f2937",
  "--muted": "#eef1f5",
  "--muted-foreground": "#5c6473",
  "--accent": "#e8f2fc",
  "--accent-foreground": "#0f172a",
  "--destructive": "#dc2626",
  "--border": "#dce1e8",
  "--input": "#cbd5e1",
  "--ring": "#0077e6",
  "--accent-text": "#0066cc",
  "--accent-surface": "#e8f3ff",
  "--accent-border": "#93c5fd",
  "--switch-off-bg": "#cbd5e1",
  "--dialog-shadow": "0 18px 48px rgba(15, 23, 42, 0.16)",
  "--tooltip-bg": "#ffffff",
  "--tooltip-fg": "#111827",
  "--tooltip-border": "#dce1e8",
  "--sidebar-bg": "#ffffff",
  "--sidebar-border": "#e3e8ef",
  "--sidebar-divider": "#e5e9f0",
  "--sidebar-link-fg": "#374151",
  "--sidebar-link-hover": "#f1f5f9",
  "--tutorial-tray-bg": "#eaeff5",
  "--tutorial-tray-border": "#dfe6ef",
  "--tutorial-card-bg": "#ffffff",
  "--card-border": "#e2e6ed",
  "--card-title": "#1f2937",
  "--card-shadow": "0 1px 3px rgba(15, 23, 42, 0.06)",
  "--card-shadow-hover": "0 10px 24px -10px rgba(15, 23, 42, 0.16)",
  "--hairline": "#dce1e8",
  "--search-ring": "rgba(15, 23, 42, 0.14)",
  "--topbar-btn-border": "#cbd5e1",
  "--preview-empty-bg": "#e4e8ef",
  "--preview-empty-glyph-bg": "rgba(255, 255, 255, 0.65)",
  "--preview-empty-glyph-stroke": "rgba(51, 65, 85, 0.28)",
  "--badge-live-bg": "rgba(255, 255, 255, 0.9)",
  "--badge-live-border": "rgba(2, 132, 199, 0.3)",
  "--badge-live-fg": "#0369a1",
  "--badge-live-dot": "#0284c7",
  "--badge-accent-warm": "#ea580c",
}

export const DEFAULT_PUBLISH_DEFAULTS: WorkspacePublishDefaults = {
  syncMode: "realtime",
  showToolbar: true,
  accessMode: "directAndIframe",
  mobileScale: true,
  cloudRenderEnabled: false,
  cloudMaxConcurrency: 4,
}

export const DEFAULT_EXTENSION_SETTINGS: WorkspaceExtensionSettings = {
  luaEnabled: true,
  gpuPreference: "webgpu",
}

export const DEFAULT_ASSET_SCOPE = "default"

export const DEFAULT_WORKSPACE_SETTINGS: WorkspaceSettingsState = {
  theme: "dark",
  showAccountInfo: true,
  deleteConfirm: true,
  autoSave: {
    autoSaveProject: false,
    autoSaveInterval: 5,
  },
  saveHistorySnapshot: true,
  publishDefaults: DEFAULT_PUBLISH_DEFAULTS,
  extensions: DEFAULT_EXTENSION_SETTINGS,
  assetScope: DEFAULT_ASSET_SCOPE,
}

export function normalizeAssetScope(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_ASSET_SCOPE
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 64) return DEFAULT_ASSET_SCOPE
  return /^[A-Za-z0-9_-]{1,64}$/.test(trimmed) ? trimmed : DEFAULT_ASSET_SCOPE
}

export function isValidAssetScope(raw: string): boolean {
  const trimmed = raw.trim()
  return trimmed.length === 0 || /^[A-Za-z0-9_-]{1,64}$/.test(trimmed)
}

export function loadAssetScope(): string {
  const storage = safeStorage()
  if (!storage) return DEFAULT_ASSET_SCOPE
  return normalizeAssetScope(storage.getItem(WORKSPACE_ASSET_SCOPE_KEY))
}

export function saveAssetScope(scope: string): string {
  const normalized = normalizeAssetScope(scope)
  const storage = safeStorage()
  if (storage) {
    storage.setItem(WORKSPACE_ASSET_SCOPE_KEY, normalized)
  }
  return normalized
}

function safeStorage(): Storage | null {
  if (typeof window === "undefined") return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

function readBool(storage: Storage | null, key: string, fallback: boolean): boolean {
  if (!storage) return fallback
  const raw = storage.getItem(key)
  if (raw === null) return fallback
  if (raw === "true" || raw === "1") return true
  if (raw === "false" || raw === "0") return false
  try {
    const parsed = JSON.parse(raw) as unknown
    if (typeof parsed === "boolean") return parsed
  } catch {
    // ignore malformed values
  }
  return fallback
}

export function normalizeAutoSaveInterval(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 5
  return Math.min(60, Math.max(1, Math.round(value)))
}

export function loadAutoSaveSetting(): AutoSaveSetting {
  const storage = safeStorage()
  if (!storage) return { ...DEFAULT_WORKSPACE_SETTINGS.autoSave }
  const raw = storage.getItem(AUTO_SAVE_KEY)
  if (!raw) return { ...DEFAULT_WORKSPACE_SETTINGS.autoSave }
  try {
    const parsed = JSON.parse(raw) as { autoSaveProject?: unknown; autoSaveInterval?: unknown }
    return {
      autoSaveProject: parsed?.autoSaveProject === true,
      autoSaveInterval: normalizeAutoSaveInterval(parsed?.autoSaveInterval),
    }
  } catch {
    return { ...DEFAULT_WORKSPACE_SETTINGS.autoSave }
  }
}

export function saveAutoSaveSetting(setting: AutoSaveSetting): AutoSaveSetting {
  const normalized: AutoSaveSetting = {
    autoSaveProject: Boolean(setting.autoSaveProject),
    autoSaveInterval: normalizeAutoSaveInterval(setting.autoSaveInterval),
  }
  const storage = safeStorage()
  if (storage) {
    storage.setItem(AUTO_SAVE_KEY, JSON.stringify(normalized))
  }
  return normalized
}

export function loadWorkbenchTheme(): WorkbenchTheme {
  const storage = safeStorage()
  const raw = storage?.getItem(WORKBENCH_THEME_KEY)
  return raw === "light" ? "light" : "dark"
}

export function applyWorkbenchTheme(theme: WorkbenchTheme): void {
  if (typeof document === "undefined") return
  const root = document.documentElement
  const vars = theme === "light" ? LIGHT_CSS_VARS : DARK_CSS_VARS
  root.style.colorScheme = theme
  root.dataset.workbenchTheme = theme
  root.classList.toggle("dark", theme === "dark")
  root.classList.toggle("light", theme === "light")
  for (const [prop, val] of Object.entries(vars)) {
    root.style.setProperty(prop, val)
  }
}

export function initWorkbenchTheme(): WorkbenchTheme {
  const theme = loadWorkbenchTheme()
  applyWorkbenchTheme(theme)
  return theme
}

export function saveWorkbenchTheme(theme: WorkbenchTheme): WorkbenchTheme {
  const storage = safeStorage()
  if (storage) {
    storage.setItem(WORKBENCH_THEME_KEY, theme)
  }
  applyWorkbenchTheme(theme)
  return theme
}

export function loadWorkspacePublishDefaults(): WorkspacePublishDefaults {
  const storage = safeStorage()
  if (!storage) return { ...DEFAULT_PUBLISH_DEFAULTS }
  const raw = storage.getItem(WORKSPACE_PUBLISH_DEFAULTS_KEY)
  if (!raw) return { ...DEFAULT_PUBLISH_DEFAULTS }
  try {
    const parsed = JSON.parse(raw) as Partial<WorkspacePublishDefaults>
    const maxConc =
      typeof parsed.cloudMaxConcurrency === "number" && Number.isFinite(parsed.cloudMaxConcurrency)
        ? Math.min(64, Math.max(1, Math.trunc(parsed.cloudMaxConcurrency)))
        : DEFAULT_PUBLISH_DEFAULTS.cloudMaxConcurrency
    return {
      syncMode: parsed.syncMode === "manual" ? "manual" : "realtime",
      showToolbar: parsed.showToolbar !== false,
      accessMode:
        parsed.accessMode === "directOnly" || parsed.accessMode === "iframeWhitelist"
          ? parsed.accessMode
          : "directAndIframe",
      mobileScale: parsed.mobileScale !== false,
      cloudRenderEnabled: Boolean(parsed.cloudRenderEnabled),
      cloudMaxConcurrency: maxConc,
    }
  } catch {
    return { ...DEFAULT_PUBLISH_DEFAULTS }
  }
}

export function hasSavedWorkspacePublishDefaults(): boolean {
  const storage = safeStorage()
  return Boolean(storage?.getItem(WORKSPACE_PUBLISH_DEFAULTS_KEY))
}

export function toDeploymentDefaultsPatch(): Partial<DeploymentSettingsConfig> {
  if (!hasSavedWorkspacePublishDefaults()) return {}
  const defs = loadWorkspacePublishDefaults()
  return {
    syncMode: defs.syncMode,
    showToolbar: defs.showToolbar,
    accessMode: defs.accessMode,
    mobileScale: defs.mobileScale,
    cloudRenderEnabled: defs.cloudRenderEnabled,
    cloudMaxConcurrency: defs.cloudMaxConcurrency,
  }
}

export function saveWorkspacePublishDefaults(
  next: WorkspacePublishDefaults,
): WorkspacePublishDefaults {
  const normalized: WorkspacePublishDefaults = {
    syncMode: next.syncMode === "manual" ? "manual" : "realtime",
    showToolbar: next.showToolbar !== false,
    accessMode:
      next.accessMode === "directOnly" || next.accessMode === "iframeWhitelist"
        ? next.accessMode
        : "directAndIframe",
    mobileScale: next.mobileScale !== false,
    cloudRenderEnabled: Boolean(next.cloudRenderEnabled),
    cloudMaxConcurrency: Math.min(64, Math.max(1, Math.trunc(next.cloudMaxConcurrency || 4))),
  }
  const storage = safeStorage()
  if (storage) {
    storage.setItem(WORKSPACE_PUBLISH_DEFAULTS_KEY, JSON.stringify(normalized))
  }
  return normalized
}

export function loadWorkspaceExtensions(): WorkspaceExtensionSettings {
  const storage = safeStorage()
  if (!storage) return { ...DEFAULT_EXTENSION_SETTINGS }
  const raw = storage.getItem(WORKSPACE_EXTENSIONS_KEY)
  if (!raw) return { ...DEFAULT_EXTENSION_SETTINGS }
  try {
    const parsed = JSON.parse(raw) as Partial<WorkspaceExtensionSettings>
    return {
      luaEnabled: parsed.luaEnabled !== false,
      gpuPreference: parsed.gpuPreference === "webgl2" ? "webgl2" : "webgpu",
    }
  } catch {
    return { ...DEFAULT_EXTENSION_SETTINGS }
  }
}

export function saveWorkspaceExtensions(
  next: WorkspaceExtensionSettings,
): WorkspaceExtensionSettings {
  const normalized: WorkspaceExtensionSettings = {
    luaEnabled: next.luaEnabled !== false,
    gpuPreference: next.gpuPreference === "webgl2" ? "webgl2" : "webgpu",
  }
  const storage = safeStorage()
  if (storage) {
    storage.setItem(WORKSPACE_EXTENSIONS_KEY, JSON.stringify(normalized))
  }
  return normalized
}

function loadDeleteConfirm(storage: Storage | null): boolean {
  if (!storage) return true
  if (storage.getItem(DELETE_CONFIRM_KEY) !== null) {
    return readBool(storage, DELETE_CONFIRM_KEY, true)
  }
  const remind = readBool(storage, DELETE_REMIND_KEY, true)
  const skip = storage.getItem(SKIP_DELETE_CONFIRM_KEY) === "1"
  return remind && !skip
}

function writeDeleteConfirm(storage: Storage | null, enabled: boolean): void {
  if (!storage) return
  storage.setItem(DELETE_CONFIRM_KEY, String(enabled))
  storage.setItem(DELETE_REMIND_KEY, enabled ? "true" : "false")
  if (enabled) {
    storage.removeItem(SKIP_DELETE_CONFIRM_KEY)
  } else {
    storage.setItem(SKIP_DELETE_CONFIRM_KEY, "1")
  }
}

export function loadWorkspaceSettings(): WorkspaceSettingsState {
  const storage = safeStorage()
  return {
    theme: loadWorkbenchTheme(),
    showAccountInfo: readBool(storage, SHOW_ACCOUNT_INFO_KEY, true),
    deleteConfirm: loadDeleteConfirm(storage),
    autoSave: loadAutoSaveSetting(),
    saveHistorySnapshot: readBool(storage, SAVE_HISTORY_SNAPSHOT_KEY, true),
    publishDefaults: loadWorkspacePublishDefaults(),
    extensions: loadWorkspaceExtensions(),
    assetScope: loadAssetScope(),
  }
}

export function saveWorkspaceSettings(next: WorkspaceSettingsState): WorkspaceSettingsState {
  const storage = safeStorage()
  saveWorkbenchTheme(next.theme)
  const autoSave = saveAutoSaveSetting(next.autoSave)
  const publishDefaults = saveWorkspacePublishDefaults(next.publishDefaults)
  const extensions = saveWorkspaceExtensions(next.extensions)
  const assetScope = saveAssetScope(next.assetScope)
  const deleteConfirm = Boolean(next.deleteConfirm)
  if (storage) {
    storage.setItem(SHOW_ACCOUNT_INFO_KEY, String(Boolean(next.showAccountInfo)))
    writeDeleteConfirm(storage, deleteConfirm)
    storage.setItem(SAVE_HISTORY_SNAPSHOT_KEY, String(Boolean(next.saveHistorySnapshot)))
  }
  return {
    theme: next.theme,
    showAccountInfo: Boolean(next.showAccountInfo),
    deleteConfirm,
    autoSave,
    saveHistorySnapshot: Boolean(next.saveHistorySnapshot),
    publishDefaults,
    extensions,
    assetScope,
  }
}

export function resetWorkspaceSettings(): WorkspaceSettingsState {
  const storage = safeStorage()
  if (storage) {
    for (const key of [
      WORKBENCH_THEME_KEY,
      SHOW_ACCOUNT_INFO_KEY,
      DELETE_CONFIRM_KEY,
      AUTO_SAVE_KEY,
      SAVE_HISTORY_SNAPSHOT_KEY,
      WORKSPACE_PUBLISH_DEFAULTS_KEY,
      WORKSPACE_EXTENSIONS_KEY,
      WORKSPACE_ASSET_SCOPE_KEY,
    ]) {
      storage.removeItem(key)
    }
    storage.setItem(DELETE_REMIND_KEY, "true")
    storage.removeItem(SKIP_DELETE_CONFIRM_KEY)
  }
  applyWorkbenchTheme("dark")
  return loadWorkspaceSettings()
}

export function loadQuickStartCollapsed(): boolean {
  return readBool(safeStorage(), QUICK_START_COLLAPSED_KEY, false)
}

export function saveQuickStartCollapsed(collapsed: boolean): boolean {
  const storage = safeStorage()
  if (storage) {
    storage.setItem(QUICK_START_COLLAPSED_KEY, String(collapsed))
  }
  return collapsed
}

export function listLocalHistorySnapshots(projectId?: string): LocalHistorySnapshotMeta[] {
  const storage = safeStorage()
  if (!storage) return []
  const raw = storage.getItem(HISTORY_SNAPSHOTS_KEY)
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw) as LocalHistorySnapshotMeta[]
    if (!Array.isArray(parsed)) return []
    return projectId ? parsed.filter((item) => item.projectId === projectId) : parsed
  } catch {
    return []
  }
}

export function recordLocalHistorySnapshot(
  entry: Omit<LocalHistorySnapshotMeta, "id" | "savedAt">,
): LocalHistorySnapshotMeta | null {
  const storage = safeStorage()
  if (!storage) return null
  if (!readBool(storage, SAVE_HISTORY_SNAPSHOT_KEY, true)) return null
  const next: LocalHistorySnapshotMeta = {
    ...entry,
    id: `snap-${Date.now().toString(36)}`,
    savedAt: new Date().toISOString(),
  }
  const existing = listLocalHistorySnapshots()
  const updated = [next, ...existing].slice(0, 40)
  storage.setItem(HISTORY_SNAPSHOTS_KEY, JSON.stringify(updated))
  return next
}
