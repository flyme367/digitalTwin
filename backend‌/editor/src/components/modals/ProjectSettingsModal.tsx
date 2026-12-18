import { useId, useState, type FormEvent } from "react"
import { ArrowDown, ArrowUp, Plus, SlidersHorizontal, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import {
  DeploymentSettingsFields,
  defaultDeploymentSettings,
  normalizeDeploymentSettings,
} from "@/components/modals/DeploymentSettingsFields"
import type {
  DeploymentSettingsConfig,
  ProjectDemoOrderConfig,
  ProjectOtherSettings,
  ProjectParamItem,
  ProjectPlanTier,
  ProjectSettings,
  ProjectVisitorConfig,
} from "@/lib/api"
import { normalizeRequestConcurrency } from "@/lib/dataEngine"
import { HelpTip, SHANHAIBI_TOOLTIPS } from "@/components/inspector/primitives"
import { cn } from "@/lib/utils"

export type SettingsMainTab = "visitor" | "params" | "demo" | "deployment" | "other"
type VisitorSubTab = "users" | "roles" | "permissions" | "sso"

type VisitorUserItem = {
  id: string
  username: string
  role: string
  note: string
  enabled: boolean
}

type VisitorRoleItem = {
  id: string
  name: string
  department: string
  builtin?: boolean
}

type SsoConfig = {
  enabled: boolean
  provider: string
  clientId: string
  issuerUrl: string
  callbackUrl: string
}

type ParamRow = {
  uid: string
  data: ProjectParamItem
}

let paramRowSeq = 0
function nextParamRowUid(): string {
  paramRowSeq += 1
  return `param-row-${paramRowSeq}`
}

const DEFAULT_ROLES: VisitorRoleItem[] = [
  { id: "admin", name: "管理员", department: "运维管理部", builtin: true },
  { id: "editor", name: "编辑者", department: "数据研发部", builtin: true },
  { id: "visitor", name: "访客", department: "外部预览", builtin: true },
]

const PERMISSION_KEYS: { key: string; label: string }[] = [
  { key: "viewBoard", label: "查看看板" },
  { key: "exportData", label: "导出数据" },
  { key: "triggerAction", label: "触发交互" },
  { key: "comment", label: "批注反馈" },
]

function defaultPermissions(): Record<string, Record<string, boolean>> {
  return {
    admin: { viewBoard: true, exportData: true, triggerAction: true, comment: true },
    editor: { viewBoard: true, exportData: true, triggerAction: true, comment: true },
    visitor: { viewBoard: true, exportData: false, triggerAction: true, comment: false },
  }
}

function isValidProjectName(value: string): boolean {
  const trimmed = value.trim()
  return Boolean(trimmed) && Array.from(trimmed).length <= 120 && !/\p{Cc}/u.test(trimmed)
}

function asVisitorUsers(raw: unknown): VisitorUserItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, index) => ({
      id: typeof item.id === "string" && item.id ? item.id : `user-${index + 1}`,
      username: typeof item.username === "string" ? item.username : "",
      role: typeof item.role === "string" && item.role ? item.role : "visitor",
      note: typeof item.note === "string" ? item.note : "",
      enabled: item.enabled !== false,
    }))
}

function asVisitorRoles(raw: unknown): VisitorRoleItem[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_ROLES
  const parsed = raw
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .map((item, index) => ({
      id: typeof item.id === "string" && item.id ? item.id : `role-${index + 1}`,
      name: typeof item.name === "string" && item.name ? item.name : `角色 ${index + 1}`,
      department: typeof item.department === "string" ? item.department : "",
      builtin: item.builtin === true,
    }))
  return parsed.length > 0 ? parsed : DEFAULT_ROLES
}

function asPermissions(raw: unknown): Record<string, Record<string, boolean>> {
  const base = defaultPermissions()
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base
  const out: Record<string, Record<string, boolean>> = { ...base }
  for (const [roleId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const record = val as Record<string, unknown>
      out[roleId] = {
        viewBoard: record.viewBoard !== false,
        exportData: record.exportData === true,
        triggerAction: record.triggerAction !== false,
        comment: record.comment === true,
      }
    }
  }
  return out
}

function asSsoConfig(raw: unknown): SsoConfig {
  const obj = raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
  return {
    enabled: obj.enabled === true,
    provider: typeof obj.provider === "string" && obj.provider ? obj.provider : "OIDC",
    clientId: typeof obj.clientId === "string" ? obj.clientId : "",
    issuerUrl: typeof obj.issuerUrl === "string" ? obj.issuerUrl : "",
    callbackUrl: typeof obj.callbackUrl === "string" ? obj.callbackUrl : "",
  }
}

export type ProjectSettingsModalProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectName: string
  boardCount: number
  boards: { id: string; name: string }[]
  settings: ProjectSettings
  busy?: boolean
  onSaveSettings: (nextSettings: ProjectSettings, nextProjectName?: string) => void | Promise<void>
  onCanvasSettings?: () => void
}

export type ProjectSettingsBodyProps = Omit<ProjectSettingsModalProps, "open"> & {
  defaultTab?: SettingsMainTab
}

export function ProjectSettingsModal({
  open,
  onOpenChange,
  projectName,
  boardCount,
  boards,
  settings,
  busy = false,
  onSaveSettings,
  onCanvasSettings,
}: ProjectSettingsModalProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[560px] max-h-[85dvh] w-[760px] max-w-[95vw] flex-col gap-0 overflow-hidden p-0 sm:max-w-[760px]">
        {open && (
          <>
            <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
              <DialogTitle className="text-sm font-semibold">项目设置</DialogTitle>
              <DialogDescription className="text-xs">
                配置访客管理、项目参数、演示顺序与分辨率选项。
              </DialogDescription>
            </DialogHeader>
            <ProjectSettingsBody
              onOpenChange={onOpenChange}
              projectName={projectName}
              boardCount={boardCount}
              boards={boards}
              settings={settings}
              busy={busy}
              onSaveSettings={onSaveSettings}
              onCanvasSettings={onCanvasSettings}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

export function ProjectSettingsBody({
  onOpenChange,
  projectName,
  boardCount,
  boards,
  settings,
  busy = false,
  onSaveSettings,
  onCanvasSettings,
  defaultTab = "visitor",
}: ProjectSettingsBodyProps) {
  const nameId = useId()
  const concurrencyId = useId()
  const planTierId = useId()
  const [mainTab, setMainTab] = useState<SettingsMainTab>(defaultTab)
  const [visitorTab, setVisitorTab] = useState<VisitorSubTab>("users")
  const [saving, setSaving] = useState(false)

  const [nameDraft, setNameDraft] = useState(projectName)
  const [nameInvalid, setNameInvalid] = useState(false)

  const vc = settings.visitorConfig ?? {}
  const [requirePassword, setRequirePassword] = useState(vc.requirePassword === true)
  const [password, setPassword] = useState(typeof vc.password === "string" ? vc.password : "")
  const [allowedIpsText, setAllowedIpsText] = useState(
    Array.isArray(vc.allowedIps) ? vc.allowedIps.join(", ") : "",
  )
  const [watermark, setWatermark] = useState(typeof vc.watermark === "string" ? vc.watermark : "")
  const [users, setUsers] = useState<VisitorUserItem[]>(() => asVisitorUsers(vc.userList))
  const [roles, setRoles] = useState<VisitorRoleItem[]>(() => asVisitorRoles(vc.roles))
  const [permissions, setPermissions] = useState<Record<string, Record<string, boolean>>>(() =>
    asPermissions(vc.permissions),
  )
  const [sso, setSso] = useState<SsoConfig>(() => asSsoConfig(vc.sso))
  const [deploymentDraft, setDeploymentDraft] = useState<DeploymentSettingsConfig>(() =>
    defaultDeploymentSettings(settings),
  )

  function handleDeploymentChange(next: DeploymentSettingsConfig) {
    setDeploymentDraft(next)
    setRequirePassword(Boolean(next.guestPasswordRequired))
    setPassword(next.guestPassword ?? "")
    setWatermark(next.watermarkEnabled ? (next.watermarkText ?? "") : "")
  }

  const [params, setParams] = useState<ParamRow[]>(() =>
    Array.isArray(settings.params)
      ? settings.params.map((item) => ({
          uid: nextParamRowUid(),
          data: {
            key: item.key ?? "",
            value: item.value ?? "",
            type: item.type ?? "string",
            description: item.description ?? "",
          },
        }))
      : [],
  )

  const demo = settings.demoOrder ?? {}
  const [demoMode, setDemoMode] = useState<string>(
    typeof demo.mode === "string" && demo.mode ? demo.mode : "manual",
  )
  const [demoBoardIds, setDemoBoardIds] = useState<string[]>(() => {
    const validIds = new Set(boards.map((b) => b.id))
    const configuredIds = Array.isArray(demo.boardIds)
      ? demo.boardIds.filter((id) => validIds.has(id))
      : []
    const missingIds = boards.map((b) => b.id).filter((id) => !configuredIds.includes(id))
    return [...configuredIds, ...missingIds]
  })
  const [demoIntervalSec, setDemoIntervalSec] = useState(
    typeof demo.intervalSec === "number" && Number.isFinite(demo.intervalSec) && demo.intervalSec > 0
      ? demo.intervalSec
      : 5,
  )
  const [demoLoop, setDemoLoop] = useState(demo.loop !== false)

  const other = settings.otherSettings ?? {}
  const [displayTitle, setDisplayTitle] = useState(typeof other.title === "string" ? other.title : "")
  const [favicon, setFavicon] = useState(typeof other.favicon === "string" ? other.favicon : "")
  const [resWidth, setResWidth] = useState(
    typeof other.resolution?.width === "number" && other.resolution.width > 0
      ? other.resolution.width
      : 1920,
  )
  const [resHeight, setResHeight] = useState(
    typeof other.resolution?.height === "number" && other.resolution.height > 0
      ? other.resolution.height
      : 1080,
  )
  const [autoSaveProject, setAutoSaveProject] = useState<boolean>(() => {
    if (typeof other.autoSaveProject === "boolean") return other.autoSaveProject
    try {
      const raw = window.localStorage.getItem("AUTO_SAVE")
      if (raw) {
        const parsed = JSON.parse(raw) as { autoSaveProject?: unknown }
        return parsed?.autoSaveProject === true
      }
    } catch {
      // Ignore storage access errors.
    }
    return false
  })
  const [autoSaveInterval, setAutoSaveInterval] = useState<number>(() => {
    if (typeof other.autoSaveInterval === "number" && Number.isFinite(other.autoSaveInterval)) {
      return Math.min(60, Math.max(1, Math.round(other.autoSaveInterval)))
    }
    try {
      const raw = window.localStorage.getItem("AUTO_SAVE")
      if (raw) {
        const parsed = JSON.parse(raw) as { autoSaveInterval?: unknown }
        if (typeof parsed?.autoSaveInterval === "number" && Number.isFinite(parsed.autoSaveInterval)) {
          return Math.min(60, Math.max(1, Math.round(parsed.autoSaveInterval)))
        }
      }
    } catch {
      // Ignore storage access errors.
    }
    return 1
  })
  const [requestConcurrency, setRequestConcurrency] = useState<number>(() =>
    normalizeRequestConcurrency(other.requestConcurrency ?? settings.requestConcurrency ?? 0),
  )
  const [planTier, setPlanTier] = useState<ProjectPlanTier>(settings.planTier ?? "basic")

  function addVisitorUser() {
    setUsers((prev) => [
      ...prev,
      {
        id: `user-${Date.now().toString(36)}`,
        username: `访客${prev.length + 1}`,
        role: roles[roles.length - 1]?.id ?? "visitor",
        note: "",
        enabled: true,
      },
    ])
  }

  function addRole() {
    const id = `role-${Date.now().toString(36)}`
    setRoles((prev) => [...prev, { id, name: `自定义角色${prev.length + 1}`, department: "业务部门" }])
    setPermissions((prev) => ({
      ...prev,
      [id]: { viewBoard: true, exportData: false, triggerAction: true, comment: false },
    }))
  }

  function addParam() {
    setParams((prev) => [
      ...prev,
      {
        uid: nextParamRowUid(),
        data: { key: `param_${prev.length + 1}`, value: "", type: "string", description: "" },
      },
    ])
  }

  function moveDemoBoard(id: string, delta: -1 | 1) {
    setDemoBoardIds((prev) => {
      const idx = prev.indexOf(id)
      const target = idx + delta
      if (idx < 0 || target < 0 || target >= prev.length) return prev
      const next = prev.slice()
      ;[next[idx], next[target]] = [next[target], next[idx]]
      return next
    })
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving || busy) return
    const trimmedName = nameDraft.trim()
    if (!isValidProjectName(trimmedName)) {
      setMainTab("other")
      setNameInvalid(true)
      return
    }

    const parsedIps = allowedIpsText
      .split(/[,，\n]+/)
      .map((s) => s.trim())
      .filter(Boolean)

    const visitorConfig: ProjectVisitorConfig = {
      requirePassword,
      password,
      allowedIps: parsedIps,
      watermark: watermark.trim(),
      userList: users.filter((u) => u.username.trim().length > 0),
      roles,
      permissions,
      sso,
    }

    const cleanParams: ProjectParamItem[] = params
      .filter(({ data: p }) => p.key.trim().length > 0)
      .map(({ data: p }) => ({
        key: p.key.trim(),
        value: p.value,
        type: p.type ?? "string",
        description: p.description?.trim() ?? "",
      }))

    const projectParamsRecord: Record<string, string> = {}
    for (const item of cleanParams) {
      projectParamsRecord[item.key] = item.value
    }

    const demoOrder: ProjectDemoOrderConfig = {
      mode: demoMode,
      boardIds: demoBoardIds,
      intervalSec: Math.max(1, Math.round(demoIntervalSec || 5)),
      loop: demoLoop,
    }

    const normalizedAutoSaveInterval = Math.min(60, Math.max(1, Math.round(autoSaveInterval || 1)))
    try {
      window.localStorage.setItem(
        "AUTO_SAVE",
        JSON.stringify({
          autoSaveProject,
          autoSaveInterval: normalizedAutoSaveInterval,
        }),
      )
    } catch {
      // Ignore storage write errors.
    }

    const normalizedRequestConcurrency = normalizeRequestConcurrency(requestConcurrency)

    const otherSettings: ProjectOtherSettings = {
      title: displayTitle.trim(),
      favicon: favicon.trim(),
      resolution: {
        width: Math.max(320, Math.round(resWidth || 1920)),
        height: Math.max(240, Math.round(resHeight || 1080)),
      },
      autoSaveProject,
      autoSaveInterval: normalizedAutoSaveInterval,
      requestConcurrency: normalizedRequestConcurrency,
    }

    const nextSettings: ProjectSettings = {
      ...settings,
      visitorConfig,
      params: cleanParams,
      projectParams: projectParamsRecord,
      requestConcurrency: normalizedRequestConcurrency,
      planTier,
      demoOrder,
      otherSettings,
      deployment: normalizeDeploymentSettings(deploymentDraft),
    }

    setSaving(true)
    try {
      await onSaveSettings(nextSettings, trimmedName !== projectName ? trimmedName : undefined)
      onOpenChange(false)
    } finally {
      setSaving(false)
    }
  }

  const boardMap = new Map(boards.map((b) => [b.id, b]))

  return (
    <form onSubmit={handleSubmit} noValidate className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
            {/* 左侧导航 */}
            <nav
              aria-label="项目设置分类"
              className="flex w-[150px] shrink-0 flex-col gap-0.5 border-r border-border bg-card/60 p-2"
            >
              {(
                [
                  { id: "visitor", label: "访客管理" },
                  { id: "params", label: "项目参数" },
                  { id: "demo", label: "演示顺序" },
                  { id: "deployment", label: "发布与部署" },
                  { id: "other", label: "其他设置" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMainTab(tab.id)}
                  className={cn(
                    "flex h-9 w-full items-center rounded-[3px] px-3 text-left text-xs transition-colors",
                    mainTab === tab.id
                      ? "bg-primary font-medium text-primary-foreground"
                      : "text-card-foreground hover:bg-secondary hover:text-foreground",
                  )}
                >
                  {tab.label}
                </button>
              ))}
            </nav>

            {/* 右侧内容区 */}
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">
              {mainTab === "visitor" && (
                <div className="flex shrink-0 items-center gap-1 border-b border-border px-4 pt-2">
                  {(
                    [
                      { id: "users", label: "用户列表" },
                      { id: "roles", label: "部门角色" },
                      { id: "permissions", label: "权限管理" },
                      { id: "sso", label: "单点登录" },
                    ] as const
                  ).map((sub) => (
                    <button
                      key={sub.id}
                      type="button"
                      onClick={() => setVisitorTab(sub.id)}
                      className={cn(
                        "border-b-2 px-3 py-2 text-xs transition-colors",
                        visitorTab === sub.id
                          ? "border-primary font-medium text-primary"
                          : "border-transparent text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {sub.label}
                    </button>
                  ))}
                </div>
              )}

              <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
                <div className="flex flex-col gap-4 p-4 text-xs">
                  {mainTab === "visitor" && visitorTab === "users" && (
                    <>
                      <div className="flex items-center justify-between rounded-[4px] border border-border bg-background/50 px-3 py-2.5">
                        <div>
                          <div className="font-medium text-foreground">访客密码验证</div>
                          <div className="text-[11px] text-muted-foreground">
                            开启后访问发布链接或访客预览需输入访问密码
                          </div>
                        </div>
                        <Switch
                          checked={requirePassword}
                          onCheckedChange={(checked) => {
                            setRequirePassword(checked)
                            setDeploymentDraft((prev) => ({
                              ...prev,
                              guestPasswordRequired: checked,
                            }))
                          }}
                        />
                      </div>

                      {requirePassword && (
                        <Field>
                          <FieldLabel>访问密码</FieldLabel>
                          <Input
                            type="text"
                            placeholder="输入访客访问密码"
                            value={password}
                            onChange={(e) => {
                              const nextPwd = e.target.value
                              setPassword(nextPwd)
                              setDeploymentDraft((prev) => ({
                                ...prev,
                                guestPassword: nextPwd,
                              }))
                            }}
                            className="h-8 text-xs"
                          />
                        </Field>
                      )}

                      <div className="flex items-center justify-between">
                        <span className="font-medium text-foreground">
                          授权访客列表 ({users.length})
                        </span>
                        <Button type="button" size="xs" variant="outline" onClick={addVisitorUser}>
                          <Plus className="size-3.5" />
                          添加访客
                        </Button>
                      </div>

                      {users.length === 0 ? (
                        <div className="rounded border border-dashed border-border py-6 text-center text-muted-foreground">
                          暂无指定访客账号，点击「添加访客」创建
                        </div>
                      ) : (
                        <div className="flex flex-col gap-2">
                          {users.map((user) => (
                            <div
                              key={user.id}
                              className="grid grid-cols-[1fr_110px_1fr_auto_auto] items-center gap-2 rounded border border-border p-2"
                            >
                              <Input
                                value={user.username}
                                placeholder="用户名"
                                onChange={(e) =>
                                  setUsers((prev) =>
                                    prev.map((u) => (u.id === user.id ? { ...u, username: e.target.value } : u)),
                                  )
                                }
                                className="h-7 text-xs"
                              />
                              <Select
                                value={user.role}
                                onValueChange={(val) =>
                                  setUsers((prev) =>
                                    prev.map((u) => (u.id === user.id ? { ...u, role: val } : u)),
                                  )
                                }
                              >
                                <SelectTrigger className="h-7 text-xs">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {roles.map((r) => (
                                    <SelectItem key={r.id} value={r.id}>
                                      {r.name}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <Input
                                value={user.note}
                                placeholder="备注"
                                onChange={(e) =>
                                  setUsers((prev) =>
                                    prev.map((u) => (u.id === user.id ? { ...u, note: e.target.value } : u)),
                                  )
                                }
                                className="h-7 text-xs"
                              />
                              <Switch
                                checked={user.enabled}
                                onCheckedChange={(checked) =>
                                  setUsers((prev) =>
                                    prev.map((u) => (u.id === user.id ? { ...u, enabled: checked } : u)),
                                  )
                                }
                              />
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label="删除访客"
                                onClick={() => setUsers((prev) => prev.filter((u) => u.id !== user.id))}
                              >
                                <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {mainTab === "visitor" && visitorTab === "roles" && (
                    <>
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-foreground">部门与角色 ({roles.length})</span>
                        <Button type="button" size="xs" variant="outline" onClick={addRole}>
                          <Plus className="size-3.5" />
                          新增角色
                        </Button>
                      </div>
                      <div className="flex flex-col gap-2">
                        {roles.map((role) => (
                          <div
                            key={role.id}
                            className="grid grid-cols-[1fr_1fr_auto] items-center gap-2 rounded border border-border p-2"
                          >
                            <Input
                              value={role.name}
                              disabled={role.builtin}
                              onChange={(e) =>
                                setRoles((prev) =>
                                  prev.map((r) => (r.id === role.id ? { ...r, name: e.target.value } : r)),
                                )
                              }
                              className="h-7 text-xs"
                            />
                            <Input
                              value={role.department}
                              placeholder="所属部门"
                              onChange={(e) =>
                                setRoles((prev) =>
                                  prev.map((r) =>
                                    r.id === role.id ? { ...r, department: e.target.value } : r,
                                  ),
                                )
                              }
                              className="h-7 text-xs"
                            />
                            {role.builtin ? (
                              <Badge variant="secondary">内置</Badge>
                            ) : (
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label="删除角色"
                                onClick={() => setRoles((prev) => prev.filter((r) => r.id !== role.id))}
                              >
                                <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                    </>
                  )}

                  {mainTab === "visitor" && visitorTab === "permissions" && (
                    <>
                      <div className="rounded border border-border">
                        <div className="grid grid-cols-[120px_repeat(4,1fr)] border-b border-border bg-card/60 px-3 py-2 font-medium text-muted-foreground">
                          <span>角色</span>
                          {PERMISSION_KEYS.map((perm) => (
                            <span key={perm.key} className="text-center">
                              {perm.label}
                            </span>
                          ))}
                        </div>
                        {roles.map((role) => {
                          const rolePerms = permissions[role.id] ?? {}
                          return (
                            <div
                              key={role.id}
                              className="grid grid-cols-[120px_repeat(4,1fr)] items-center border-b border-border/60 px-3 py-2 last:border-b-0"
                            >
                              <span className="truncate font-medium text-foreground">{role.name}</span>
                              {PERMISSION_KEYS.map((perm) => (
                                <label key={perm.key} className="flex cursor-pointer justify-center">
                                  <span className="sr-only">{role.name} {perm.label}</span>
                                  <input
                                    type="checkbox"
                                    checked={rolePerms[perm.key] === true}
                                    onChange={(e) =>
                                      setPermissions((prev) => ({
                                        ...prev,
                                        [role.id]: {
                                          ...prev[role.id],
                                          [perm.key]: e.target.checked,
                                        },
                                      }))
                                    }
                                    className="size-3.5 accent-primary"
                                  />
                                </label>
                              ))}
                            </div>
                          )
                        })}
                      </div>

                      <Field>
                        <FieldLabel>IP 白名单（逗号分隔）</FieldLabel>
                        <Input
                          value={allowedIpsText}
                          placeholder="例如：192.168.1.0/24, 10.0.0.1"
                          onChange={(e) => setAllowedIpsText(e.target.value)}
                          className="h-8 text-xs"
                        />
                      </Field>

                      <Field>
                        <FieldLabel>防泄密水印文字</FieldLabel>
                        <Input
                          value={watermark}
                          placeholder="留空则不显示水印"
                          onChange={(e) => {
                            const nextWm = e.target.value
                            setWatermark(nextWm)
                            setDeploymentDraft((prev) => ({
                              ...prev,
                              watermarkEnabled: Boolean(nextWm.trim()),
                              watermarkText: nextWm,
                            }))
                          }}
                          className="h-8 text-xs"
                        />
                      </Field>
                    </>
                  )}

                  {mainTab === "visitor" && visitorTab === "sso" && (
                    <>
                      <div className="flex items-center justify-between rounded-[4px] border border-border bg-background/50 px-3 py-2.5">
                        <div>
                          <div className="font-medium text-foreground">启用单点登录 (SSO)</div>
                          <div className="text-[11px] text-muted-foreground">
                            接入企业统一身份认证中心验证访问者身份
                          </div>
                        </div>
                        <Switch
                          checked={sso.enabled}
                          onCheckedChange={(enabled) => setSso((prev) => ({ ...prev, enabled }))}
                        />
                      </div>

                      <Field>
                        <FieldLabel>认证协议 / 平台</FieldLabel>
                        <Select
                          value={sso.provider}
                          onValueChange={(provider) => setSso((prev) => ({ ...prev, provider }))}
                        >
                          <SelectTrigger className="h-8 text-xs">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="OIDC">OIDC (OpenID Connect)</SelectItem>
                            <SelectItem value="SAML2">SAML 2.0</SelectItem>
                            <SelectItem value="CAS">CAS</SelectItem>
                            <SelectItem value="DingTalk">钉钉</SelectItem>
                            <SelectItem value="WeCom">企业微信</SelectItem>
                          </SelectContent>
                        </Select>
                      </Field>

                      <Field>
                        <FieldLabel>Client ID / AppKey</FieldLabel>
                        <Input
                          value={sso.clientId}
                          placeholder="输入应用 Client ID"
                          onChange={(e) => setSso((prev) => ({ ...prev, clientId: e.target.value }))}
                          className="h-8 text-xs"
                        />
                      </Field>

                      <Field>
                        <FieldLabel>Issuer / 登录入口地址</FieldLabel>
                        <Input
                          value={sso.issuerUrl}
                          placeholder="https://sso.example.com"
                          onChange={(e) => setSso((prev) => ({ ...prev, issuerUrl: e.target.value }))}
                          className="h-8 text-xs"
                        />
                      </Field>

                      <Field>
                        <FieldLabel>回调地址 (Callback URL)</FieldLabel>
                        <Input
                          value={sso.callbackUrl}
                          placeholder="https://your-host/api/auth/callback"
                          onChange={(e) => setSso((prev) => ({ ...prev, callbackUrl: e.target.value }))}
                          className="h-8 text-xs"
                        />
                      </Field>
                    </>
                  )}

                  {mainTab === "params" && (
                    <>
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="font-medium text-foreground">项目全局参数 ({params.length})</div>
                          <div className="text-[11px] text-muted-foreground">
                            可在 API 地址/SQL/WebSocket/脚本中通过 {"{:参数名}"}、{"{参数名:默认值}"} 或 {"{{参数名}}"} 引用，或通过「修改项目参数」交互更新
                          </div>
                        </div>
                        <Button type="button" size="xs" variant="outline" onClick={addParam}>
                          <Plus className="size-3.5" />
                          新增参数
                        </Button>
                      </div>

                      {params.length === 0 ? (
                        <div className="rounded border border-dashed border-border py-8 text-center text-muted-foreground">
                          暂无项目参数，点击「新增参数」添加全局键值变量
                        </div>
                      ) : (
                        <div className="flex flex-col gap-2">
                          {params.map(({ uid, data: param }) => (
                            <div
                              key={uid}
                              className="grid grid-cols-[120px_90px_1fr_1fr_auto] items-center gap-1.5 rounded border border-border p-2"
                            >
                              <Input
                                value={param.key}
                                placeholder="参数名"
                                onChange={(e) =>
                                  setParams((prev) =>
                                    prev.map((row) =>
                                      row.uid === uid
                                        ? { ...row, data: { ...row.data, key: e.target.value } }
                                        : row,
                                    ),
                                  )
                                }
                                className="h-7 text-xs"
                              />
                              <Select
                                value={param.type ?? "string"}
                                onValueChange={(type) =>
                                  setParams((prev) =>
                                    prev.map((row) =>
                                      row.uid === uid ? { ...row, data: { ...row.data, type } } : row,
                                    ),
                                  )
                                }
                              >
                                <SelectTrigger className="h-7 text-xs">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  <SelectItem value="string">文本</SelectItem>
                                  <SelectItem value="number">数字</SelectItem>
                                  <SelectItem value="boolean">布尔</SelectItem>
                                  <SelectItem value="json">JSON</SelectItem>
                                </SelectContent>
                              </Select>
                              <Input
                                value={param.value}
                                placeholder="默认值"
                                onChange={(e) =>
                                  setParams((prev) =>
                                    prev.map((row) =>
                                      row.uid === uid
                                        ? { ...row, data: { ...row.data, value: e.target.value } }
                                        : row,
                                    ),
                                  )
                                }
                                className="h-7 text-xs"
                              />
                              <Input
                                value={param.description ?? ""}
                                placeholder="说明"
                                onChange={(e) =>
                                  setParams((prev) =>
                                    prev.map((row) =>
                                      row.uid === uid
                                        ? { ...row, data: { ...row.data, description: e.target.value } }
                                        : row,
                                    ),
                                  )
                                }
                                className="h-7 text-xs"
                              />
                              <Button
                                type="button"
                                size="icon-xs"
                                variant="ghost"
                                aria-label="删除参数"
                                onClick={() => setParams((prev) => prev.filter((row) => row.uid !== uid))}
                              >
                                <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                              </Button>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {mainTab === "demo" && (
                    <>
                      <div className="grid grid-cols-3 gap-3">
                        <Field>
                          <FieldLabel>演示模式</FieldLabel>
                          <Select value={demoMode} onValueChange={setDemoMode}>
                            <SelectTrigger className="h-8 text-xs">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="manual">手动切换</SelectItem>
                              <SelectItem value="auto">自动轮播</SelectItem>
                              <SelectItem value="sequence">按顺序演示</SelectItem>
                            </SelectContent>
                          </Select>
                        </Field>
                        <Field>
                          <FieldLabel>切换间隔（秒）</FieldLabel>
                          <Input
                            type="number"
                            min={1}
                            max={3600}
                            value={demoIntervalSec}
                            onChange={(e) => setDemoIntervalSec(Number(e.target.value) || 5)}
                            className="h-8 text-xs tabular-nums"
                          />
                        </Field>
                        <div className="flex items-end justify-between rounded border border-border px-3 py-1.5">
                          <span className="text-card-foreground">循环演示</span>
                          <Switch checked={demoLoop} onCheckedChange={setDemoLoop} />
                        </div>
                      </div>

                      <div className="flex items-center justify-between">
                        <span className="font-medium text-foreground">
                          子看板演示顺序 ({demoBoardIds.length})
                        </span>
                      </div>

                      <div className="flex flex-col gap-1.5">
                        {demoBoardIds.map((boardId, index) => {
                          const boardItem = boardMap.get(boardId)
                          if (!boardItem) return null
                          return (
                            <div
                              key={boardId}
                              className="flex items-center justify-between rounded border border-border px-3 py-2"
                            >
                              <div className="flex items-center gap-2">
                                <span className="w-5 text-center text-muted-foreground tabular-nums">
                                  {index + 1}
                                </span>
                                <span className="font-medium text-foreground">{boardItem.name}</span>
                              </div>
                              <div className="flex items-center gap-1">
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  disabled={index === 0}
                                  aria-label="上移"
                                  onClick={() => moveDemoBoard(boardId, -1)}
                                >
                                  <ArrowUp className="size-3.5" />
                                </Button>
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  disabled={index === demoBoardIds.length - 1}
                                  aria-label="下移"
                                  onClick={() => moveDemoBoard(boardId, 1)}
                                >
                                  <ArrowDown className="size-3.5" />
                                </Button>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </>
                  )}

                  {mainTab === "deployment" && (
                    <DeploymentSettingsFields
                      value={deploymentDraft}
                      onChange={handleDeploymentChange}
                      disabled={busy || saving}
                    />
                  )}

                  {mainTab === "other" && (
                    <>
                      <Field data-invalid={nameInvalid || undefined}>
                        <FieldLabel htmlFor={nameId}>项目名称</FieldLabel>
                        <Input
                          id={nameId}
                          value={nameDraft}
                          required
                          maxLength={240}
                          aria-invalid={nameInvalid}
                          onChange={(e) => {
                            setNameDraft(e.target.value)
                            setNameInvalid(false)
                          }}
                          className="h-8 text-xs"
                        />
                        {nameInvalid && <FieldError>请输入 1 到 120 个字符。</FieldError>}
                      </Field>

                      <div className="grid grid-cols-2 gap-3">
                        <Field>
                          <FieldLabel>页面显示标题</FieldLabel>
                          <Input
                            value={displayTitle}
                            placeholder={nameDraft || "默认使用项目名称"}
                            onChange={(e) => setDisplayTitle(e.target.value)}
                            className="h-8 text-xs"
                          />
                        </Field>
                        <Field>
                          <FieldLabel>Favicon 地址</FieldLabel>
                          <Input
                            value={favicon}
                            placeholder="https://.../favicon.ico"
                            onChange={(e) => setFavicon(e.target.value)}
                            className="h-8 text-xs"
                          />
                        </Field>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <Field>
                          <FieldLabel>默认宽度 (px)</FieldLabel>
                          <Input
                            type="number"
                            min={320}
                            max={7680}
                            value={resWidth}
                            onChange={(e) => setResWidth(Number(e.target.value) || 1920)}
                            className="h-8 text-xs tabular-nums"
                          />
                        </Field>
                        <Field>
                          <FieldLabel>默认高度 (px)</FieldLabel>
                          <Input
                            type="number"
                            min={240}
                            max={4320}
                            value={resHeight}
                            onChange={(e) => setResHeight(Number(e.target.value) || 1080)}
                            className="h-8 text-xs tabular-nums"
                          />
                        </Field>
                      </div>

                      <div className="grid grid-cols-2 gap-3">
                        <Field>
                          <div className="flex items-center gap-1">
                            <FieldLabel htmlFor={concurrencyId}>请求数据并发数量</FieldLabel>
                            <HelpTip content={SHANHAIBI_TOOLTIPS.projectRequestConcurrency} />
                          </div>
                          <Input
                            id={concurrencyId}
                            type="number"
                            min={0}
                            value={requestConcurrency}
                            onChange={(e) =>
                              setRequestConcurrency(normalizeRequestConcurrency(e.target.value))
                            }
                            onBlur={() =>
                              setRequestConcurrency((prev) => normalizeRequestConcurrency(prev))
                            }
                            className="h-8 text-xs tabular-nums"
                          />
                          <FieldDescription className="text-[11px]">
                            0 = 不限制并发数量（默认 0），用于控制项目打开或刷新时的最大并发请求数
                          </FieldDescription>
                        </Field>

                        <Field>
                          <FieldLabel htmlFor={planTierId}>套餐版本</FieldLabel>
                          <Select
                            value={planTier}
                            onValueChange={(val) => setPlanTier(val as ProjectPlanTier)}
                          >
                            <SelectTrigger id={planTierId} className="h-8 text-xs">
                              <SelectValue>
                                {planTier === "free"
                                  ? "免费版（演示高级数据源使用条件拦截）"
                                  : planTier === "pro"
                                    ? "专业版"
                                    : planTier === "enterprise"
                                      ? "尊享版"
                                      : "基础版（含全部13类数据源）"}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="basic">基础版（含全部13类数据源）</SelectItem>
                              <SelectItem value="free">免费版（演示高级数据源使用条件拦截）</SelectItem>
                              <SelectItem value="pro">专业版</SelectItem>
                              <SelectItem value="enterprise">尊享版</SelectItem>
                            </SelectContent>
                          </Select>
                          <FieldDescription className="text-[11px]">
                            用于控制「连接数据」中高级数据源的使用条件
                          </FieldDescription>
                        </Field>
                      </div>

                      <div className="flex items-center justify-between gap-3 rounded border border-border px-3 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <Switch
                            checked={autoSaveProject}
                            onCheckedChange={setAutoSaveProject}
                            aria-label="自动保存项目"
                          />
                          <div>
                            <div className="text-xs font-medium text-foreground">自动保存项目</div>
                            <div className="text-[11px] text-muted-foreground">
                              默认关闭，开启后按设定间隔自动保存草稿
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                          <span>间隔</span>
                          <Input
                            type="number"
                            min={1}
                            max={60}
                            disabled={!autoSaveProject}
                            value={autoSaveInterval}
                            onChange={(e) =>
                              setAutoSaveInterval(
                                Math.min(60, Math.max(1, Number(e.target.value) || 1)),
                              )
                            }
                            className="h-7 w-16 text-xs tabular-nums"
                            aria-label="自动保存间隔（分钟）"
                          />
                          <span>分钟</span>
                        </div>
                      </div>

                      <div className="flex items-center justify-between rounded border border-border px-3 py-2.5">
                        <div className="text-muted-foreground">
                          当前子看板数量：<strong className="text-foreground tabular-nums">{boardCount}</strong> 个
                        </div>
                        {onCanvasSettings && (
                          <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            onClick={() => {
                              onOpenChange(false)
                              onCanvasSettings()
                            }}
                          >
                            <SlidersHorizontal className="size-3.5" />
                            画布背景设置
                          </Button>
                        )}
                      </div>
                    </>
                  )}
                </div>
              </ScrollArea>
            </div>
          </div>

          <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border bg-muted/50 px-5 py-3">
            <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" size="sm" disabled={busy || saving}>
              {saving ? "保存中..." : "保存设置"}
            </Button>
          </footer>
        </form>
  )
}
