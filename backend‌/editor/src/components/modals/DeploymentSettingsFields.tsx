import { useEffect, useRef, useState } from "react"
import { Copy, Download, ExternalLink, FileCode2, Info, Server, Smartphone } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import type { ProjectSettings } from "@/lib/api"
import type { DeploymentSettingsConfig } from "@/lib/publishedProject"
import {
  buildCoturnServerConfText,
  buildOfficialCoturnTurnUri,
  buildShanhaibiIframeHostDemoHtml,
} from "@/lib/shanhaibiIframeBridge"

export function defaultDeploymentSettings(settings?: ProjectSettings | null): DeploymentSettingsConfig {
  const existing = settings?.deployment
  const visitor = settings?.visitorConfig
  const fallbackWatermark = typeof visitor?.watermark === "string" ? visitor.watermark.trim() : ""
  const fallbackPwdRequired = visitor?.requirePassword === true
  const fallbackPassword = typeof visitor?.password === "string" ? visitor.password : ""
  const rawExpiresAtMs =
    typeof existing?.expiresAtMs === "number" && existing.expiresAtMs > 0 ? existing.expiresAtMs : 0
  const validityMode =
    existing?.validityMode === "customExpiry" ||
    (existing?.validityMode === undefined && rawExpiresAtMs > 0)
      ? "customExpiry"
      : "permanent"
  const expiresAtMs = validityMode === "customExpiry" ? rawExpiresAtMs : 0

  return {
    watermarkEnabled: existing?.watermarkEnabled ?? Boolean(fallbackWatermark),
    watermarkText: existing?.watermarkText ?? fallbackWatermark,
    validityMode,
    expiresAtMs,
    oemTitle: existing?.oemTitle ?? (typeof settings?.otherSettings?.title === "string" ? settings.otherSettings.title : ""),
    oemNavIcon: existing?.oemNavIcon ?? (typeof settings?.otherSettings?.favicon === "string" ? settings.otherSettings.favicon : ""),
    oemLoadingLogo: existing?.oemLoadingLogo ?? "",
    oemLoginBg: existing?.oemLoginBg ?? "",
    showToolbar: existing?.showToolbar !== false,
    syncMode: existing?.syncMode === "manual" ? "manual" : "realtime",
    accessMode: existing?.accessMode ?? "directAndIframe",
    iframeWhitelist: existing?.iframeWhitelist ?? [],
    guestMode: existing?.guestMode ?? false,
    guestPasswordRequired: existing?.guestPasswordRequired ?? fallbackPwdRequired,
    guestPassword: existing?.guestPassword ?? fallbackPassword,
    mobileScale: existing?.mobileScale !== false,
    customSlug: existing?.customSlug ?? "",
    cloudRenderEnabled: existing?.cloudRenderEnabled ?? false,
    cloudMaxConcurrency:
      typeof existing?.cloudMaxConcurrency === "number" && existing.cloudMaxConcurrency >= 1
        ? Math.min(64, Math.trunc(existing.cloudMaxConcurrency))
        : 4,
    cloudOverflowUrl: existing?.cloudOverflowUrl ?? "",
    stunTurnUrls: existing?.stunTurnUrls ?? [],
    editLocked: existing?.editLocked ?? false,
    projectCode: existing?.projectCode ?? "",
    cloudQuality: existing?.cloudQuality ?? "auto",
    cloudResolution: existing?.cloudResolution ?? "1920x1080",
    cloudAspect: existing?.cloudAspect ?? "16:9",
    ...(existing?.appControlEnabled !== undefined
      ? { appControlEnabled: Boolean(existing.appControlEnabled) }
      : {}),
  }
}

export function normalizeDeploymentSettings(dep: DeploymentSettingsConfig): DeploymentSettingsConfig {
  const validityMode = dep.validityMode === "customExpiry" ? "customExpiry" : "permanent"
  const expiresAtMs =
    validityMode === "customExpiry" && typeof dep.expiresAtMs === "number" && dep.expiresAtMs > 0
      ? Math.trunc(dep.expiresAtMs)
      : 0
  const whitelist = (dep.iframeWhitelist ?? []).map((item) => item.trim()).filter(Boolean)
  const iceUrls = (dep.stunTurnUrls ?? []).map((item) => item.trim()).filter(Boolean)
  const maxConc =
    typeof dep.cloudMaxConcurrency === "number" && Number.isFinite(dep.cloudMaxConcurrency)
      ? Math.min(64, Math.max(1, Math.trunc(dep.cloudMaxConcurrency)))
      : 4
  const slug = dep.customSlug?.trim() ?? ""
  const overflow = dep.cloudOverflowUrl?.trim() ?? ""
  const projectCode = dep.projectCode?.trim() ?? ""

  return {
    watermarkEnabled: Boolean(dep.watermarkEnabled),
    ...(dep.watermarkText?.trim() ? { watermarkText: dep.watermarkText.trim() } : {}),
    validityMode,
    expiresAtMs,
    ...(dep.oemTitle?.trim() ? { oemTitle: dep.oemTitle.trim() } : {}),
    ...(dep.oemNavIcon?.trim() ? { oemNavIcon: dep.oemNavIcon.trim() } : {}),
    ...(dep.oemLoadingLogo?.trim() ? { oemLoadingLogo: dep.oemLoadingLogo.trim() } : {}),
    ...(dep.oemLoginBg?.trim() ? { oemLoginBg: dep.oemLoginBg.trim() } : {}),
    showToolbar: dep.showToolbar !== false,
    syncMode: dep.syncMode === "manual" ? "manual" : "realtime",
    accessMode: dep.accessMode ?? "directAndIframe",
    ...(whitelist.length > 0 ? { iframeWhitelist: whitelist } : {}),
    guestMode: Boolean(dep.guestMode),
    guestPasswordRequired: Boolean(dep.guestPasswordRequired),
    ...(dep.guestPassword ? { guestPassword: dep.guestPassword } : {}),
    mobileScale: dep.mobileScale !== false,
    ...(slug ? { customSlug: slug } : {}),
    cloudRenderEnabled: Boolean(dep.cloudRenderEnabled),
    cloudMaxConcurrency: maxConc,
    ...(overflow ? { cloudOverflowUrl: overflow } : {}),
    ...(iceUrls.length > 0 ? { stunTurnUrls: iceUrls } : {}),
    editLocked: Boolean(dep.editLocked),
    ...(projectCode ? { projectCode } : {}),
    cloudQuality: dep.cloudQuality ?? "auto",
    ...(dep.cloudResolution?.trim() ? { cloudResolution: dep.cloudResolution.trim() } : {}),
    ...(dep.cloudAspect?.trim() ? { cloudAspect: dep.cloudAspect.trim() } : {}),
    ...(dep.appControlEnabled !== undefined
      ? { appControlEnabled: Boolean(dep.appControlEnabled) }
      : {}),
  }
}

function toDatetimeLocalValue(ms: number | undefined): string {
  if (!ms || ms <= 0 || !Number.isFinite(ms)) return ""
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ""
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function parseLines(raw: string): string[] {
  return raw
    .split(/[\n,，]+/u)
    .map((item) => item.trim())
    .filter(Boolean)
}

function downloadTextFile(filename: string, content: string, mime = "text/plain;charset=utf-8") {
  if (typeof document === "undefined") return
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

const DEPLOYMENT_TAB_TRIGGER_CLASS =
  "flex-none rounded-none border-b-2 border-transparent px-3 py-2 text-xs font-normal text-muted-foreground hover:text-foreground data-[state=active]:!border-primary data-[state=active]:font-medium data-[state=active]:!text-primary after:hidden"

const SHANHAIBI_DEPLOY_TUTORIAL_URL = "https://www.shanhaibi.com/docs/v1/2y1n56x32b6j025p/"
const SHANHAIBI_CLOUD_PORT_TUTORIAL_URL = "https://www.shanhaibi.com/docs/v1/lp5k0h/"

function resolveDeployDraftInt(
  raw: string,
  cur: { value: number; fallback: number; min: number; max: number },
): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return cur.value !== cur.fallback ? cur.fallback : null
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return null
  const clamped = Math.min(cur.max, Math.max(cur.min, Math.trunc(parsed)))
  return clamped !== cur.value ? clamped : null
}

function DeployDraftIntInput({
  id,
  value,
  fallback,
  min,
  max,
  disabled,
  className,
  onCommit,
}: {
  id: string
  value: number
  fallback: number
  min: number
  max: number
  disabled?: boolean
  className?: string
  onCommit: (next: number) => void
}) {
  const safeValue = Number.isFinite(value) ? value : fallback
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const latestRef = useRef({ value: safeValue, fallback, min, max, onCommit })
  const committedRef = useRef(false)

  useEffect(() => {
    latestRef.current = { value: safeValue, fallback, min, max, onCommit }
  })

  const commit = () => {
    if (committedRef.current) return
    const pending = draftRef.current
    if (pending === null) return
    committedRef.current = true
    draftRef.current = null
    setDraft(null)
    const next = resolveDeployDraftInt(pending, latestRef.current)
    if (next !== null) latestRef.current.onCommit(next)
  }

  useEffect(() => {
    return () => {
      if (!committedRef.current && draftRef.current !== null) {
        const pending = draftRef.current
        draftRef.current = null
        const next = resolveDeployDraftInt(pending, latestRef.current)
        if (next !== null) latestRef.current.onCommit(next)
      }
    }
  }, [])

  return (
    <Input
      id={id}
      type="number"
      step={1}
      min={min}
      max={max}
      value={draft ?? String(safeValue)}
      disabled={disabled}
      className={className}
      onChange={(e) => {
        const text = e.target.value
        committedRef.current = false
        draftRef.current = text
        setDraft(text)
        const trimmed = text.trim()
        if (!trimmed) return
        const parsed = Number(trimmed)
        if (Number.isFinite(parsed) && Number.isInteger(parsed) && parsed >= min && parsed <= max) {
          if (parsed !== safeValue) onCommit(parsed)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commit()
        } else if (e.key === "Escape") {
          committedRef.current = false
          draftRef.current = null
          setDraft(null)
        }
      }}
      onBlur={commit}
    />
  )
}

export function DeploymentSettingsFields({
  value,
  onChange,
  disabled = false,
  onExportDeployment,
  defaultTab = "basic",
}: {
  value: DeploymentSettingsConfig
  onChange: (next: DeploymentSettingsConfig) => void
  disabled?: boolean
  onExportDeployment?: () => void
  defaultTab?: "basic" | "advanced" | "offline" | "cloud"
}) {
  const [coturnUserPass, setCoturnUserPass] = useState("ycykj:ycykj")
  const [coturnPublicIp, setCoturnPublicIp] = useState("")
  const [coturnLocalIp, setCoturnLocalIp] = useState("192.168.31.132")
  const [coturnPort, setCoturnPort] = useState(3478)
  const [helperNotice, setHelperNotice] = useState<string | null>(null)

  function flashNotice(msg: string) {
    setHelperNotice(msg)
    if (typeof window !== "undefined") {
      window.setTimeout(() => setHelperNotice(null), 2200)
    }
  }

  function copyText(text: string, label: string) {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text)
    }
    flashNotice(`已复制${label}`)
  }

  function patch(partial: Partial<DeploymentSettingsConfig>) {
    onChange({ ...value, ...partial })
  }

  const baseOrigin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "http://127.0.0.1:8080"
  const slugSegment = value.customSlug?.trim() || "demo-project"
  const publishEmbedUrl = `${baseOrigin}/publish/?project=${encodeURIComponent(slugSegment)}`
  const clientRenderUrl = `${publishEmbedUrl}&renderMode=client`
  const cloudRenderUrl = `${publishEmbedUrl}&renderMode=cloud`
  const iframeSnippet = `<iframe src="${publishEmbedUrl}" style="width:100%;height:100%;border:0" allow="fullscreen; autoplay"></iframe>`
  const generatedTurnUri = buildOfficialCoturnTurnUri({
    userPass: coturnUserPass,
    host: coturnPublicIp.trim() || coturnLocalIp.trim() || "192.168.31.132",
    port: coturnPort,
  })

  const validityMode =
    value.validityMode === "customExpiry" ||
    (value.validityMode === undefined && (value.expiresAtMs ?? 0) > 0)
      ? "customExpiry"
      : "permanent"

  return (
    <Tabs defaultValue={defaultTab} className="w-full gap-3">
      <TabsList
        variant="line"
        className="h-9 w-full justify-start gap-1 rounded-none border-b border-border bg-transparent p-0"
      >
        <TabsTrigger value="basic" className={DEPLOYMENT_TAB_TRIGGER_CLASS}>
          基础设置
        </TabsTrigger>
        <TabsTrigger value="advanced" className={DEPLOYMENT_TAB_TRIGGER_CLASS}>
          高级设置
        </TabsTrigger>
        <TabsTrigger value="offline" className={DEPLOYMENT_TAB_TRIGGER_CLASS}>
          离线部署
        </TabsTrigger>
        <TabsTrigger value="cloud" className={DEPLOYMENT_TAB_TRIGGER_CLASS}>
          云渲染 / 查看器
        </TabsTrigger>
      </TabsList>

      <TabsContent value="basic" className="pt-1">
        <FieldGroup className="gap-3.5">
          {/* 1. 是否显示工具栏 */}
          <div className="flex flex-col gap-2 rounded-[4px] border border-border bg-background/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">是否显示工具栏</span>
              <a
                href={SHANHAIBI_DEPLOY_TUTORIAL_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
              >
                查看教程
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            </div>
            <div className="flex items-center justify-between gap-2">
              <div>
                <div className="text-xs font-medium text-foreground">默认显示工具栏 (Ctrl+Alt+H)</div>
                <div className="text-[11px] text-muted-foreground">
                  关闭后发布页初始隐藏底部工具栏，可用 Ctrl+Alt+H 呼出
                </div>
              </div>
              <Switch
                checked={value.showToolbar !== false}
                disabled={disabled}
                aria-label="默认显示工具栏"
                onCheckedChange={(checked) => patch({ showToolbar: checked })}
              />
            </div>
          </div>

          {/* 2. 更新同步 */}
          <div className="flex flex-col gap-3 rounded-[4px] border border-border bg-background/50 p-3">
            <div className="text-xs font-semibold text-foreground">更新同步</div>
            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel htmlFor="dep-sync-mode" className="text-xs">
                  更新同步方式
                </FieldLabel>
                <Select
                  value={value.syncMode === "manual" ? "manual" : "realtime"}
                  disabled={disabled}
                  onValueChange={(mode) =>
                    patch({ syncMode: mode === "manual" ? "manual" : "realtime" })
                  }
                >
                  <SelectTrigger id="dep-sync-mode" className="h-8 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="realtime">实时更新</SelectItem>
                    <SelectItem value="manual">手动同步</SelectItem>
                  </SelectContent>
                </Select>
              </Field>

              <Field>
                <FieldLabel htmlFor="dep-validity-mode" className="text-xs">
                  链接有效期
                </FieldLabel>
                <Select
                  value={validityMode}
                  disabled={disabled}
                  onValueChange={(mode) =>
                    patch({
                      validityMode: mode === "customExpiry" ? "customExpiry" : "permanent",
                      expiresAtMs:
                        mode === "customExpiry"
                          ? value.expiresAtMs && value.expiresAtMs > 0
                            ? value.expiresAtMs
                            : Date.now() + 7 * 86_400_000
                          : 0,
                    })
                  }
                >
                  <SelectTrigger id="dep-validity-mode" className="h-8 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="permanent">永久有效</SelectItem>
                    <SelectItem value="customExpiry">指定过期时间</SelectItem>
                  </SelectContent>
                </Select>
              </Field>

              {validityMode === "customExpiry" && (
                <Field className="col-span-2">
                  <FieldLabel htmlFor="dep-expires-at" className="text-xs">
                    过期时间
                  </FieldLabel>
                  <Input
                    id="dep-expires-at"
                    type="datetime-local"
                    value={toDatetimeLocalValue(value.expiresAtMs)}
                    disabled={disabled}
                    className="h-8 text-xs"
                    onChange={(e) => {
                      const parsed = Date.parse(e.target.value)
                      patch({ expiresAtMs: Number.isFinite(parsed) && parsed > 0 ? parsed : 0 })
                    }}
                  />
                </Field>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
              <div>
                <div className="text-xs font-medium text-foreground">开启发布水印</div>
                <div className="text-[11px] text-muted-foreground">
                  在发布页面叠加防泄密平铺水印文字
                </div>
              </div>
              <Switch
                checked={Boolean(value.watermarkEnabled)}
                disabled={disabled}
                aria-label="开启发布水印"
                onCheckedChange={(checked) => patch({ watermarkEnabled: checked })}
              />
            </div>

            {value.watermarkEnabled && (
              <Field>
                <FieldLabel htmlFor="dep-watermark-text" className="text-xs">
                  自定义水印文字
                </FieldLabel>
                <Input
                  id="dep-watermark-text"
                  value={value.watermarkText ?? ""}
                  placeholder="例如：内部数字孪生演示"
                  maxLength={240}
                  disabled={disabled}
                  className="h-8 text-xs"
                  onChange={(e) => patch({ watermarkText: e.target.value })}
                />
              </Field>
            )}
          </div>

          {/* 3. 访问安全 */}
          <div className="flex flex-col gap-3 rounded-[4px] border border-border bg-background/50 p-3">
            <div className="text-xs font-semibold text-foreground">访问安全</div>
            <Field>
              <FieldLabel htmlFor="dep-access-mode" className="text-xs">
                访问安全策略
              </FieldLabel>
              <Select
                value={value.accessMode ?? "directAndIframe"}
                disabled={disabled}
                onValueChange={(mode) =>
                  patch({
                    accessMode:
                      mode === "directOnly" || mode === "iframeWhitelist" ? mode : "directAndIframe",
                  })
                }
              >
                <SelectTrigger id="dep-access-mode" className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="directAndIframe">允许直接访问与嵌入</SelectItem>
                  <SelectItem value="directOnly">仅允许直接访问 (禁止 iframe)</SelectItem>
                  <SelectItem value="iframeWhitelist">iframe 域名白名单</SelectItem>
                </SelectContent>
              </Select>
            </Field>

            {value.accessMode === "iframeWhitelist" && (
              <Field>
                <FieldLabel htmlFor="dep-iframe-whitelist" className="text-xs">
                  iframe 白名单域名
                </FieldLabel>
                <Textarea
                  id="dep-iframe-whitelist"
                  rows={2}
                  value={(value.iframeWhitelist ?? []).join("\n")}
                  placeholder={"https://trusted.local\nhttps://portal.example.com"}
                  disabled={disabled}
                  className="min-h-14 text-xs"
                  onChange={(e) => patch({ iframeWhitelist: parseLines(e.target.value) })}
                />
                <FieldDescription className="text-[11px]">
                  每行或逗号分隔一个 http/https 来源，将自动写入 Content-Security-Policy frame-ancestors。
                </FieldDescription>
              </Field>
            )}
          </div>

          {/* 4. 项目OEM */}
          <div className="flex flex-col gap-3 rounded-[4px] border border-border bg-background/50 p-3">
            <div className="text-xs font-semibold text-foreground">项目OEM</div>
            <div className="grid grid-cols-2 gap-3">
              <Field>
                <FieldLabel htmlFor="dep-oem-title" className="text-xs">
                  OEM 页面标题
                </FieldLabel>
                <Input
                  id="dep-oem-title"
                  value={value.oemTitle ?? ""}
                  placeholder="留空则使用项目名称"
                  maxLength={120}
                  disabled={disabled}
                  className="h-8 text-xs"
                  onChange={(e) => patch({ oemTitle: e.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="dep-oem-nav-icon" className="text-xs">
                  OEM 导航图标 (Favicon)
                </FieldLabel>
                <Input
                  id="dep-oem-nav-icon"
                  value={value.oemNavIcon ?? ""}
                  placeholder="https://... 或 /api/project-assets/..."
                  disabled={disabled}
                  className="h-8 text-xs"
                  onChange={(e) => patch({ oemNavIcon: e.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="dep-oem-loading-logo" className="text-xs">
                  OEM 加载页 Logo
                </FieldLabel>
                <Input
                  id="dep-oem-loading-logo"
                  value={value.oemLoadingLogo ?? ""}
                  placeholder="https://... 或 /api/project-assets/..."
                  disabled={disabled}
                  className="h-8 text-xs"
                  onChange={(e) => patch({ oemLoadingLogo: e.target.value })}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="dep-oem-login-bg" className="text-xs">
                  OEM 登录页背景图
                </FieldLabel>
                <Input
                  id="dep-oem-login-bg"
                  value={value.oemLoginBg ?? ""}
                  placeholder="https://... 或 /api/project-assets/..."
                  disabled={disabled}
                  className="h-8 text-xs"
                  onChange={(e) => patch({ oemLoginBg: e.target.value })}
                />
              </Field>
            </div>
          </div>
        </FieldGroup>
      </TabsContent>

      <TabsContent value="advanced" className="pt-1">
        <FieldGroup className="gap-3.5">
          {/* 1. 访客模式 */}
          <div className="flex flex-col gap-3 rounded-[4px] border border-border bg-background/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-foreground">访客模式</span>
              <a
                href={SHANHAIBI_DEPLOY_TUTORIAL_URL}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
              >
                查看教程
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="flex items-center justify-between rounded-[4px] border border-border/70 bg-background/40 px-3 py-2">
                <span className="text-xs font-medium text-foreground">访客模式</span>
                <Switch
                  checked={Boolean(value.guestMode)}
                  disabled={disabled}
                  aria-label="访客模式"
                  onCheckedChange={(checked) => patch({ guestMode: checked })}
                />
              </div>

              <div className="flex items-center justify-between rounded-[4px] border border-border/70 bg-background/40 px-3 py-2">
                <span className="text-xs font-medium text-foreground">移动端自适应缩放</span>
                <Switch
                  checked={value.mobileScale !== false}
                  disabled={disabled}
                  aria-label="移动端自适应缩放"
                  onCheckedChange={(checked) => patch({ mobileScale: checked })}
                />
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5">
              <div>
                <div className="text-xs font-medium text-foreground">启用访客访问密码</div>
                <div className="text-[11px] text-muted-foreground">
                  开启后访问发布页面需输入密码解锁
                </div>
              </div>
              <Switch
                checked={Boolean(value.guestPasswordRequired)}
                disabled={disabled}
                aria-label="启用访客访问密码"
                onCheckedChange={(checked) => patch({ guestPasswordRequired: checked })}
              />
            </div>

            {value.guestPasswordRequired && (
              <Field>
                <FieldLabel htmlFor="dep-guest-password" className="text-xs">
                  访客访问密码
                </FieldLabel>
                <Input
                  id="dep-guest-password"
                  type="text"
                  value={value.guestPassword ?? ""}
                  placeholder="输入访客访问密码"
                  maxLength={128}
                  disabled={disabled}
                  className="h-8 text-xs"
                  onChange={(e) => patch({ guestPassword: e.target.value })}
                />
              </Field>
            )}

            <Field>
              <FieldLabel htmlFor="dep-custom-slug" className="text-xs">
                自定义访问后缀 (Custom Slug)
              </FieldLabel>
              <Input
                id="dep-custom-slug"
                value={value.customSlug ?? ""}
                placeholder="例如：smart-park-2026（仅限字母、数字、-、_）"
                maxLength={80}
                disabled={disabled}
                className="h-8 text-xs"
                onChange={(e) => patch({ customSlug: e.target.value })}
              />
              <FieldDescription className="text-[11px]">
                发布后可通过 /publish/{value.customSlug?.trim() || "<slug>"} 直接访问。
              </FieldDescription>
            </Field>
          </div>

          {/* 2. APP控制 */}
          <div
            data-testid="dep-app-control-card"
            className="flex flex-col gap-2 rounded-[4px] border border-border bg-background/50 p-3"
          >
            <div className="text-xs font-semibold text-foreground">APP控制</div>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                <Smartphone className="mt-0.5 size-3.5 shrink-0 text-primary" aria-hidden="true" />
                <div>
                  <div className="text-xs font-medium text-foreground">
                    开启 APP 控制（大小屏互动演示 & 激光笔翻页）
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    支持手机/平板扫码进入遥控端（虚拟激光指针、大屏缩放、看板与 3D 机位/楼宇电梯遥控）及演示激光笔 PageUp/PageDown 翻页
                  </div>
                </div>
              </div>
              <Switch
                checked={value.appControlEnabled !== false}
                disabled={disabled}
                aria-label="开启 APP 控制"
                onCheckedChange={(checked) => patch({ appControlEnabled: checked })}
              />
            </div>
          </div>

          <div
            data-testid="dep-iframe-integration-card"
            className="flex flex-col gap-2 rounded-[4px] border border-border bg-background/50 p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <FileCode2 className="size-3.5 text-primary" aria-hidden="true" />
                外部系统 iframe + postMessage 集成联调
              </div>
              {helperNotice && (
                <span className="text-[11px] font-medium text-emerald-400">{helperNotice}</span>
              )}
            </div>
            <div className="rounded border border-border/70 bg-background/70 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground break-all">
              {iframeSnippet}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={disabled}
                onClick={() => copyText(iframeSnippet, " iframe 嵌入代码")}
              >
                <Copy data-icon="inline-start" />
                复制 iframe 嵌入代码
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={disabled}
                onClick={() => {
                  const html = buildShanhaibiIframeHostDemoHtml({
                    projectTitle: value.oemTitle?.trim() || slugSegment,
                    embedUrl: publishEmbedUrl,
                  })
                  downloadTextFile(
                    `${slugSegment}-iframe-demo.html`,
                    html,
                    "text/html;charset=utf-8",
                  )
                  flashNotice("已导出 iframe 宿主联调页")
                }}
              >
                <Download data-icon="inline-start" />
                导出 iframe 宿主联调页 (*-iframe-demo.html)
              </Button>
            </div>
          </div>
        </FieldGroup>
      </TabsContent>

      <TabsContent value="offline" className="pt-1">
        <FieldGroup className="gap-3.5">
          <div className="flex items-center justify-between rounded-[4px] border border-border bg-background/50 px-3 py-2.5">
            <div>
              <div className="text-xs font-medium text-foreground">锁定离线包编辑权限</div>
              <div className="text-[11px] text-muted-foreground">
                标记导出的 DTPJ 部署包为只读展示模式
              </div>
            </div>
            <Switch
              checked={Boolean(value.editLocked)}
              disabled={disabled}
              aria-label="锁定离线包编辑权限"
              onCheckedChange={(checked) => patch({ editLocked: checked })}
            />
          </div>

          <Field>
            <FieldLabel htmlFor="dep-project-code" className="text-xs">
              离线项目编码
            </FieldLabel>
            <Input
              id="dep-project-code"
              value={value.projectCode ?? ""}
              placeholder="可选：用于本地离线包标识，最多 80 字符"
              maxLength={80}
              disabled={disabled}
              className="h-8 text-xs"
              onChange={(e) => patch({ projectCode: e.target.value })}
            />
          </Field>

          {onExportDeployment && (
            <div className="flex items-center justify-between rounded-[4px] border border-dashed border-border bg-background/40 px-3 py-2.5">
              <div className="text-[11px] text-muted-foreground">
                导出纯 FlatBuffers 二进制离线部署包（*-deploy.dtpj）
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={disabled}
                onClick={onExportDeployment}
              >
                <Download data-icon="inline-start" />
                导出部署文件 (*-deploy.dtpj)
              </Button>
            </div>
          )}
        </FieldGroup>
      </TabsContent>

      <TabsContent value="cloud" className="pt-1">
        <FieldGroup className="gap-3.5">
          <Alert className="bg-background/50">
            <Info />
            <AlertTitle className="text-xs">本地云渲染模拟与硬件边界说明</AlertTitle>
            <AlertDescription className="text-[11px]">
              官方云渲染需导出部署包并导入山海鲸查看器（每并发 3D 实例建议 &ge; 8 GB 显存）。本地工作台提供等效并发计数、溢出重定向与客户端 WebGPU/WebGL2 回退模拟，以及发布页浮动「输入中文」IME 辅助面板。
            </AlertDescription>
          </Alert>

          <div className="flex items-center justify-between rounded-[4px] border border-border bg-background/50 px-3 py-2.5">
            <div>
              <div className="text-xs font-medium text-foreground">开启云渲染模拟</div>
              <div className="text-[11px] text-muted-foreground">
                在发布页启用并发槽位跟踪、流控跳转与画质/中文输入工具栏
              </div>
            </div>
            <Switch
              checked={Boolean(value.cloudRenderEnabled)}
              disabled={disabled}
              aria-label="开启云渲染模拟"
              onCheckedChange={(checked) => patch({ cloudRenderEnabled: checked })}
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <Field>
              <FieldLabel htmlFor="dep-cloud-concurrency" className="text-xs">
                最大并发实例数 (1–64)
              </FieldLabel>
              <DeployDraftIntInput
                id="dep-cloud-concurrency"
                min={1}
                max={64}
                value={value.cloudMaxConcurrency ?? 4}
                fallback={4}
                disabled={disabled}
                className="h-8 text-xs tabular-nums"
                onCommit={(cloudMaxConcurrency) => patch({ cloudMaxConcurrency })}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="dep-cloud-overflow" className="text-xs">
                并发溢出跳转地址
              </FieldLabel>
              <Input
                id="dep-cloud-overflow"
                value={value.cloudOverflowUrl ?? ""}
                placeholder="/fallback 或 https://..."
                disabled={disabled}
                className="h-8 text-xs"
                onChange={(e) => patch({ cloudOverflowUrl: e.target.value })}
              />
            </Field>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <Field>
              <FieldLabel htmlFor="dep-cloud-quality" className="text-xs">
                默认画质策略
              </FieldLabel>
              <Select
                value={value.cloudQuality ?? "auto"}
                disabled={disabled}
                onValueChange={(val) =>
                  patch({
                    cloudQuality:
                      val === "high" || val === "balanced" || val === "fluency" ? val : "auto",
                  })
                }
              >
                <SelectTrigger id="dep-cloud-quality" className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="auto">自适应</SelectItem>
                  <SelectItem value="high">高画质</SelectItem>
                  <SelectItem value="balanced">均衡</SelectItem>
                  <SelectItem value="fluency">流畅优先</SelectItem>
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="dep-cloud-resolution" className="text-xs">
                默认分辨率
              </FieldLabel>
              <Select
                value={value.cloudResolution ?? "1920x1080"}
                disabled={disabled}
                onValueChange={(val) => patch({ cloudResolution: val })}
              >
                <SelectTrigger id="dep-cloud-resolution" className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="1280x720">1280×720</SelectItem>
                  <SelectItem value="1920x1080">1920×1080</SelectItem>
                  <SelectItem value="2560x1440">2560×1440</SelectItem>
                  <SelectItem value="3840x2160">3840×2160</SelectItem>
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="dep-cloud-aspect" className="text-xs">
                画面比例
              </FieldLabel>
              <Select
                value={value.cloudAspect ?? "16:9"}
                disabled={disabled}
                onValueChange={(val) => patch({ cloudAspect: val })}
              >
                <SelectTrigger id="dep-cloud-aspect" className="h-8 w-full text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="16:9">16:9</SelectItem>
                  <SelectItem value="16:10">16:10</SelectItem>
                  <SelectItem value="21:9">21:9</SelectItem>
                  <SelectItem value="4:3">4:3</SelectItem>
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Field>
            <FieldLabel htmlFor="dep-stun-turn" className="text-xs">
              STUN / TURN 服务器地址
            </FieldLabel>
            <Textarea
              id="dep-stun-turn"
              rows={2}
              value={(value.stunTurnUrls ?? []).join("\n")}
              placeholder={"stun:stun.l.google.com:19302\nycykj:ycykj@turn:192.168.31.132:3478"}
              disabled={disabled}
              className="min-h-14 text-xs"
              onChange={(e) => patch({ stunTurnUrls: parseLines(e.target.value) })}
            />
          </Field>

          <div
            data-testid="dep-render-share-links"
            className="flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-border bg-background/50 px-3 py-2.5 text-xs"
          >
            <div className="text-[11px] text-muted-foreground">
              分享链接切换：同时生成端渲染 (WebGPU/WebGL2) 与云渲染流式访问入口
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={disabled}
                onClick={() => copyText(clientRenderUrl, "端渲染链接")}
              >
                <Copy data-icon="inline-start" />
                复制端渲染链接
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={disabled}
                onClick={() => copyText(cloudRenderUrl, "云渲染链接")}
              >
                <Copy data-icon="inline-start" />
                复制云渲染链接
              </Button>
            </div>
          </div>

          <div
            data-testid="dep-coturn-port-card"
            className="flex flex-col gap-2.5 rounded-[4px] border border-border bg-background/50 p-3"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <Server className="size-3.5 text-primary" aria-hidden="true" />
                云渲染端口与 CoTURN 中继配置 (默认 UDP 3478)
              </div>
              <div className="flex items-center gap-2">
                {helperNotice && (
                  <span className="text-[11px] font-medium text-emerald-400">{helperNotice}</span>
                )}
                <a
                  href={SHANHAIBI_CLOUD_PORT_TUTORIAL_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline"
                >
                  查看教程
                  <ExternalLink className="size-3" aria-hidden="true" />
                </a>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              对齐官方《云渲染如何设置端口？》规范：支持自动生成{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
                用户名:密码@turn:IP:端口
              </code>{" "}
              地址并一键导出 CoTURN{" "}
              <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10px]">
                turnserver.conf
              </code>{" "}
              配置文件。
            </p>
            <div className="grid grid-cols-4 gap-2">
              <Field>
                <FieldLabel htmlFor="dep-coturn-auth" className="text-[11px]">
                  账号:密码
                </FieldLabel>
                <Input
                  id="dep-coturn-auth"
                  value={coturnUserPass}
                  disabled={disabled}
                  placeholder="ycykj:ycykj"
                  className="h-7 text-xs font-mono"
                  onChange={(e) => setCoturnUserPass(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="dep-coturn-local-ip" className="text-[11px]">
                  内网 IP (listening-ip)
                </FieldLabel>
                <Input
                  id="dep-coturn-local-ip"
                  value={coturnLocalIp}
                  disabled={disabled}
                  placeholder="192.168.31.132"
                  className="h-7 text-xs font-mono"
                  onChange={(e) => setCoturnLocalIp(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="dep-coturn-public-ip" className="text-[11px]">
                  公网 IP (realm 可选)
                </FieldLabel>
                <Input
                  id="dep-coturn-public-ip"
                  value={coturnPublicIp}
                  disabled={disabled}
                  placeholder="留空同内网 IP"
                  className="h-7 text-xs font-mono"
                  onChange={(e) => setCoturnPublicIp(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="dep-coturn-port" className="text-[11px]">
                  监听端口 (UDP)
                </FieldLabel>
                <DeployDraftIntInput
                  id="dep-coturn-port"
                  min={1}
                  max={65535}
                  value={coturnPort}
                  fallback={3478}
                  disabled={disabled}
                  className="h-7 text-xs font-mono tabular-nums"
                  onCommit={setCoturnPort}
                />
              </Field>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <code className="rounded border border-border/70 bg-background/70 px-2 py-1 font-mono text-[11px] text-primary">
                {generatedTurnUri}
              </code>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={disabled}
                  onClick={() => {
                    const existing = value.stunTurnUrls ?? []
                    const next = existing.includes(generatedTurnUri)
                      ? existing
                      : [...existing, generatedTurnUri]
                    patch({ stunTurnUrls: next })
                    flashNotice("已写入 TURN 地址")
                  }}
                >
                  写入 STUN/TURN 列表
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={disabled}
                  onClick={() => {
                    const conf = buildCoturnServerConfText({
                      userPass: coturnUserPass,
                      localIp: coturnLocalIp,
                      publicIp: coturnPublicIp,
                      port: coturnPort,
                    })
                    downloadTextFile("turnserver.conf", conf)
                    flashNotice("已导出 turnserver.conf")
                  }}
                >
                  <Download data-icon="inline-start" />
                  导出 turnserver.conf
                </Button>
              </div>
            </div>
          </div>
        </FieldGroup>
      </TabsContent>
    </Tabs>
  )
}
