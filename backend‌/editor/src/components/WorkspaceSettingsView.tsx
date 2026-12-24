import { useEffect, useState } from "react"
import {
  CheckCircle2,
  Code2,
  Cpu,
  HardDrive,
  History,
  Info,
  LogOut,
  Moon,
  RotateCcw,
  Send,
  Settings,
  ShieldCheck,
  Sun,
  User,
} from "lucide-react"
import { AuthAccountDialog } from "@/components/AuthAccountDialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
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
import { assetGcApi, authApi, type AuthSessionWireResult } from "@/lib/api"
import { emitAuthChanged, subscribeAuthChanged } from "@/lib/authSession"
import { formatAssetByteSize } from "@/lib/assetFolderTree"
import type { AssetGcWireResult } from "@/lib/projectCatalogWire"
import {
  WORKBENCH_VERSION,
  isValidAssetScope,
  listLocalHistorySnapshots,
  loadWorkspaceSettings,
  normalizeAssetScope,
  normalizeAutoSaveInterval,
  resetWorkspaceSettings,
  saveWorkspaceSettings,
  type WorkbenchTheme,
  type WorkspaceSettingsState,
} from "@/lib/workspaceSettings"

export function WorkspaceSettingsView() {
  const [settings, setSettings] = useState<WorkspaceSettingsState>(() => loadWorkspaceSettings())
  const [savedNotice, setSavedNotice] = useState("")
  const [scopeDraft, setScopeDraft] = useState(() => loadWorkspaceSettings().assetScope)
  const [scopeError, setScopeError] = useState("")
  const [gcBusy, setGcBusy] = useState(false)
  const [gcResult, setGcResult] = useState<AssetGcWireResult | null>(null)
  const [gcError, setGcError] = useState("")
  const [gcConfirmOpen, setGcConfirmOpen] = useState(false)
  const [historySnapshots] = useState(() => listLocalHistorySnapshots())
  const [authSession, setAuthSession] = useState<AuthSessionWireResult | null>(null)
  const [authDialogOpen, setAuthDialogOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    const syncSession = () => {
      authApi
        .session()
        .then((session) => {
          if (!cancelled) setAuthSession(session)
        })
        .catch(() => {
          if (!cancelled) setAuthSession(null)
        })
    }
    syncSession()
    const unsubscribe = subscribeAuthChanged(syncSession)
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  function commit(next: WorkspaceSettingsState, notice = "设置已自动保存") {
    const persisted = saveWorkspaceSettings(next)
    setSettings(persisted)
    setSavedNotice(notice)
  }

  function handleApplyScope() {
    if (!isValidAssetScope(scopeDraft)) {
      setScopeError("仅支持 1-64 位字母、数字、下划线或短横线")
      return
    }
    setScopeError("")
    const normalized = normalizeAssetScope(scopeDraft)
    setScopeDraft(normalized)
    commit({ ...settings, assetScope: normalized }, `已切换资产空间：${normalized}`)
  }

  async function runAssetGc(dryRun: boolean) {
    setGcBusy(true)
    setGcError("")
    try {
      const result = await assetGcApi.run({ dryRun, minAgeSeconds: 3600 })
      setGcResult(result)
      setSavedNotice(dryRun ? "已完成孤儿资产扫描（只读）" : `已清理 ${result.deletedObjects} 个孤儿对象`)
    } catch (cause) {
      setGcError(cause instanceof Error ? cause.message : "对象存储 GC 执行失败")
    } finally {
      setGcBusy(false)
    }
  }

  function setTheme(theme: WorkbenchTheme) {
    commit({ ...settings, theme }, theme === "light" ? "已切换至浅色主题" : "已切换至深色主题")
  }

  function handleReset() {
    const defaults = resetWorkspaceSettings()
    setSettings(defaults)
    setScopeDraft(defaults.assetScope)
    setScopeError("")
    setSavedNotice("已恢复默认设置")
  }

  return (
    <section aria-label="设置中心" className="flex max-w-5xl flex-col gap-4">
      <header className="workspace-page-head mb-0">
        <div className="workspace-page-title-group">
          <h1>设置中心</h1>
          <p className="workspace-page-subtitle">
            工作台全局偏好、默认发布策略、二次开发扩展与协议版本信息
          </p>
        </div>
        <div className="flex items-center gap-2">
          {savedNotice && (
            <Badge variant="outline" className="gap-1 rounded-full px-2.5 text-xs text-primary">
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              {savedNotice}
            </Badge>
          )}
          <Button type="button" variant="outline" size="sm" onClick={handleReset}>
            <RotateCcw data-icon="inline-start" aria-hidden="true" />
            恢复默认
          </Button>
        </div>
      </header>

      {settings.showAccountInfo && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--card-border)] bg-card px-4 py-3.5">
          <div className="flex items-center gap-3">
            <span className="inline-flex size-9 items-center justify-center rounded-full bg-primary/15 text-primary ring-1 ring-primary/25">
              <User className="size-4" aria-hidden="true" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                {authSession?.authenticated ? (
                  <>
                    <span>{authSession.displayName ?? authSession.username}</span>
                    <span className="text-xs font-normal text-muted-foreground">
                      @{authSession.username}
                    </span>
                    <Badge variant="outline" className="rounded px-1.5 text-[10px]">
                      租户：{authSession.tenantId}
                    </Badge>
                    <Badge variant="secondary" className="rounded px-1.5 text-[10px] text-primary">
                      已绑定鉴权
                    </Badge>
                  </>
                ) : (
                  <>
                    <span>本地工作台用户</span>
                    <Badge variant="secondary" className="rounded-[3px] text-[10px]">
                      本地私有部署版
                    </Badge>
                  </>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                存储引擎：MySQL + Redis + RustFS/S3 · 二进制协议：FlatBuffers (DTPJ/DTCD/DTPC/DTDF/DTSC)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {authSession?.authenticated ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  void authApi.logout().finally(() => {
                    emitAuthChanged()
                    setSavedNotice("已退出登录")
                  })
                }}
              >
                <LogOut data-icon="inline-start" aria-hidden="true" />
                退出登录
              </Button>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAuthDialogOpen(true)}
              >
                登录 / 注册
              </Button>
            )}
            <Badge variant="outline" className="rounded-[3px] text-xs">
              v{WORKBENCH_VERSION}
            </Badge>
          </div>
        </div>
      )}

      <Tabs defaultValue="basic" className="w-full gap-4">
        <TabsList variant="line" className="w-full justify-start border-b border-border bg-transparent p-0">
          <TabsTrigger value="basic" className="px-4 py-2 text-xs">
            <Settings className="size-3.5" aria-hidden="true" />
            基本设置
          </TabsTrigger>
          <TabsTrigger value="publish" className="px-4 py-2 text-xs">
            <Send className="size-3.5" aria-hidden="true" />
            发布设置
          </TabsTrigger>
          <TabsTrigger value="extensions" className="px-4 py-2 text-xs">
            <Code2 className="size-3.5" aria-hidden="true" />
            拓展模块
          </TabsTrigger>
          <TabsTrigger value="version" className="px-4 py-2 text-xs">
            <Info className="size-3.5" aria-hidden="true" />
            软件版本
          </TabsTrigger>
        </TabsList>

        <TabsContent value="basic" className="grid gap-3">
          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium text-foreground">主题</h2>
                <p className="text-xs text-muted-foreground">切换工作台深色/浅色视觉主题（立即生效并持久化）</p>
              </div>
              <fieldset className="m-0 flex items-center gap-2 border-0 p-0" aria-label="主题切换">
                <Button
                  type="button"
                  size="sm"
                  variant={settings.theme === "dark" ? "default" : "outline"}
                  aria-pressed={settings.theme === "dark"}
                  onClick={() => setTheme("dark")}
                >
                  <Moon data-icon="inline-start" aria-hidden="true" />
                  深色
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={settings.theme === "light" ? "default" : "outline"}
                  aria-pressed={settings.theme === "light"}
                  onClick={() => setTheme("light")}
                >
                  <Sun data-icon="inline-start" aria-hidden="true" />
                  浅色
                </Button>
              </fieldset>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium text-foreground">显示账户信息：</h2>
                <p className="text-xs text-muted-foreground">开启后将在设置页顶部显示账户信息（默认开启）</p>
              </div>
              <Switch
                aria-label="显示账户信息"
                checked={settings.showAccountInfo}
                onCheckedChange={(checked) =>
                  commit({ ...settings, showAccountInfo: checked })
                }
              />
            </div>
          </div>

          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium text-foreground">删除提示：</h2>
                <p className="text-xs text-muted-foreground">开启后删除组件将会出现弹窗提示</p>
              </div>
              <Switch
                aria-label="删除提示"
                checked={settings.deleteConfirm}
                onCheckedChange={(checked) =>
                  commit({ ...settings, deleteConfirm: checked })
                }
              />
            </div>
          </div>

          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium text-foreground">开启自动保存项目：</h2>
                <p className="text-xs text-muted-foreground">
                  开启后每隔 {settings.autoSave.autoSaveInterval} 分钟保存一次项目（同步至编辑器 AUTO_SAVE）
                </p>
              </div>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span>每隔</span>
                  <Input
                    type="number"
                    min={1}
                    max={60}
                    aria-label="自动保存间隔分钟数"
                    disabled={!settings.autoSave.autoSaveProject}
                    value={settings.autoSave.autoSaveInterval}
                    onChange={(event) => {
                      const nextMinutes = normalizeAutoSaveInterval(Number(event.target.value))
                      commit({
                        ...settings,
                        autoSave: {
                          ...settings.autoSave,
                          autoSaveInterval: nextMinutes,
                        },
                      })
                    }}
                    className="h-8 w-20 text-center text-xs"
                  />
                  <span>分钟</span>
                </div>
                <Switch
                  aria-label="开启自动保存项目"
                  checked={settings.autoSave.autoSaveProject}
                  onCheckedChange={(checked) =>
                    commit({
                      ...settings,
                      autoSave: {
                        ...settings.autoSave,
                        autoSaveProject: checked,
                      },
                    })
                  }
                />
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium text-foreground">保存时进行历史记录截图：</h2>
                <p className="text-xs text-muted-foreground">
                  开启后，保存项目时会额外生成对应历史记录截图与快照元数据
                </p>
              </div>
              <Switch
                aria-label="保存时进行历史记录截图"
                checked={settings.saveHistorySnapshot}
                onCheckedChange={(checked) =>
                  commit({ ...settings, saveHistorySnapshot: checked })
                }
              />
            </div>
            {historySnapshots.length > 0 && (
              <div className="mt-3 border-t border-border pt-3">
                <div className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <History className="size-3.5" aria-hidden="true" />
                  最近历史记录快照（{historySnapshots.length}）
                </div>
                <div className="grid gap-1 text-[11px] text-muted-foreground">
                  {historySnapshots.slice(0, 5).map((snap) => (
                    <div key={snap.id} className="flex items-center justify-between rounded bg-background/60 px-2.5 py-1">
                      <span className="truncate">{snap.label}</span>
                      <span>{new Date(snap.savedAt).toLocaleString("zh-CN")}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-medium text-foreground">资产工作空间隔离（Scope）：</h2>
                <p className="text-xs text-muted-foreground">
                  {authSession?.boundByAuth
                    ? `当前资产空间已由登录账号租户「${authSession.tenantId}」自动绑定，前端请求头无法越权覆盖`
                    : "通过 X-Workspace-Scope 请求头隔离私有资产文件夹、模板与回收站（默认 default）"}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Input
                  aria-label="资产工作空间标识"
                  disabled={Boolean(authSession?.boundByAuth)}
                  value={authSession?.boundByAuth ? (authSession.tenantId ?? "") : scopeDraft}
                  placeholder="default"
                  onChange={(event) => {
                    setScopeDraft(event.target.value)
                    setScopeError("")
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") handleApplyScope()
                  }}
                  className="h-8 w-44 text-xs"
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={Boolean(authSession?.boundByAuth)}
                  onClick={handleApplyScope}
                >
                  应用
                </Button>
              </div>
            </div>
            {scopeError && <p className="mt-2 text-xs text-destructive">{scopeError}</p>}
          </div>

          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-1.5 text-sm font-medium text-foreground">
                  <HardDrive className="size-4" aria-hidden="true" />
                  对象存储孤儿资产维护（GC）：
                </h2>
                <p className="text-xs text-muted-foreground">
                  扫描 RustFS/S3 与本地回退目录中未被任何项目或资产模板（含回收站）引用的过期二进制对象（默认保留 1 小时保护期）
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={gcBusy}
                  onClick={() => void runAssetGc(true)}
                >
                  扫描孤儿资产（只读预览）
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  disabled={gcBusy}
                  onClick={() => setGcConfirmOpen(true)}
                >
                  清理孤儿资产
                </Button>
              </div>
            </div>
            {gcError && <p className="mt-2 text-xs text-destructive">{gcError}</p>}
            {gcResult && (
              <div className="mt-3 grid gap-2 rounded border border-border bg-background/60 p-3 text-xs">
                <div className="flex flex-wrap gap-4 tabular-nums">
                  <span>模式：{gcResult.dryRun ? "只读预览" : "已执行清理"}</span>
                  <span>扫描：{gcResult.scannedObjects}</span>
                  <span>被引用：{gcResult.referencedObjects}</span>
                  <span>孤儿：{gcResult.orphanObjects}</span>
                  <span>保护期跳过：{gcResult.skippedRecentObjects}</span>
                  <span>已删除：{gcResult.deletedObjects}</span>
                  <span>
                    可释放/已释放：{formatAssetByteSize(gcResult.reclaimedBytes)}
                  </span>
                </div>
                {gcResult.sampleOrphanKeys.length > 0 && (
                  <div className="text-[11px] text-muted-foreground">
                    示例对象：{gcResult.sampleOrphanKeys.slice(0, 5).join("、")}
                  </div>
                )}
              </div>
            )}
          </div>

          <AlertDialog open={gcConfirmOpen} onOpenChange={setGcConfirmOpen}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>确认清理对象存储孤儿资产？</AlertDialogTitle>
                <AlertDialogDescription>
                  将永久删除超过 1 小时且未被任何项目（草稿/发布/回收站）或资产模板引用的二进制对象，操作不可撤销。
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>取消</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() => {
                    setGcConfirmOpen(false)
                    void runAssetGc(false)
                  }}
                >
                  确认清理
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </TabsContent>

        <TabsContent value="publish" className="grid gap-3">
          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <span className="text-xs font-medium text-foreground">默认更新同步方式</span>
                <Select
                  value={settings.publishDefaults.syncMode}
                  onValueChange={(value) =>
                    commit({
                      ...settings,
                      publishDefaults: {
                        ...settings.publishDefaults,
                        syncMode: value === "manual" ? "manual" : "realtime",
                      },
                    })
                  }
                >
                  <SelectTrigger aria-label="默认更新同步方式" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="realtime">实时更新（无缓存即时同步）</SelectItem>
                    <SelectItem value="manual">手动同步（仅手动发布更新）</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-1.5">
                <span className="text-xs font-medium text-foreground">默认访问安全模式</span>
                <Select
                  value={settings.publishDefaults.accessMode}
                  onValueChange={(value) =>
                    commit({
                      ...settings,
                      publishDefaults: {
                        ...settings.publishDefaults,
                        accessMode:
                          value === "directOnly" || value === "iframeWhitelist"
                            ? value
                            : "directAndIframe",
                      },
                    })
                  }
                >
                  <SelectTrigger aria-label="默认访问安全模式" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectItem value="directAndIframe">允许直接访问与 iframe 嵌入</SelectItem>
                    <SelectItem value="directOnly">仅允许直接访问（禁止 iframe）</SelectItem>
                    <SelectItem value="iframeWhitelist">仅允许 iframe 白名单域名</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="grid gap-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-sm font-medium text-foreground">发布页默认显示底部工具栏</h2>
                  <p className="text-xs text-muted-foreground">可通过快捷键 Ctrl+Alt+H 切换显隐</p>
                </div>
                <Switch
                  aria-label="发布页默认显示底部工具栏"
                  checked={settings.publishDefaults.showToolbar}
                  onCheckedChange={(checked) =>
                    commit({
                      ...settings,
                      publishDefaults: { ...settings.publishDefaults, showToolbar: checked },
                    })
                  }
                />
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                <div>
                  <h2 className="text-sm font-medium text-foreground">移动端默认等比缩放</h2>
                  <p className="text-xs text-muted-foreground">在手机与平板浏览器中自动适配看板视口</p>
                </div>
                <Switch
                  aria-label="移动端默认等比缩放"
                  checked={settings.publishDefaults.mobileScale}
                  onCheckedChange={(checked) =>
                    commit({
                      ...settings,
                      publishDefaults: { ...settings.publishDefaults, mobileScale: checked },
                    })
                  }
                />
              </div>
              <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
                <div>
                  <h2 className="text-sm font-medium text-foreground">默认启用云渲染并发控制</h2>
                  <p className="text-xs text-muted-foreground">
                    开启后由后端 Redis 原子会话信号量限制最大并发（当前默认 {settings.publishDefaults.cloudMaxConcurrency} 路）
                  </p>
                </div>
                <Switch
                  aria-label="默认启用云渲染并发控制"
                  checked={settings.publishDefaults.cloudRenderEnabled}
                  onCheckedChange={(checked) =>
                    commit({
                      ...settings,
                      publishDefaults: {
                        ...settings.publishDefaults,
                        cloudRenderEnabled: checked,
                      },
                    })
                  }
                />
              </div>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="extensions" className="grid gap-3">
          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-medium text-foreground">Lua 5.4 脚本扩展引擎</h2>
                  <Badge variant="outline" className="rounded-[3px] text-[10px]">wasmoon / Lua 5.4</Badge>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  支持在组件交互、状态联动与自定义数据预处理中运行沙箱化 Lua 5.4 脚本。
                </p>
              </div>
              <Switch
                aria-label="Lua 5.4 脚本扩展引擎"
                checked={settings.extensions.luaEnabled}
                onCheckedChange={(checked) =>
                  commit({
                    ...settings,
                    extensions: { ...settings.extensions, luaEnabled: checked },
                  })
                }
              />
            </div>
          </div>

          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <Cpu className="size-4 text-primary" aria-hidden="true" />
                  <h2 className="text-sm font-medium text-foreground">优先图形渲染后端</h2>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  本地自研 Rust/WASM (`digitaltwin_engine`) 支持 WebGPU 原生渲染并自动回退至 WebGL2。
                </p>
              </div>
              <Select
                value={settings.extensions.gpuPreference}
                onValueChange={(value) =>
                  commit({
                    ...settings,
                    extensions: {
                      ...settings.extensions,
                      gpuPreference: value === "webgl2" ? "webgl2" : "webgpu",
                    },
                  })
                }
              >
                <SelectTrigger aria-label="优先图形渲染后端" className="h-8 w-44 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="webgpu">WebGPU 优先（推荐）</SelectItem>
                  <SelectItem value="webgl2">WebGL2 兼容模式</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        </TabsContent>

        <TabsContent value="version" className="grid gap-3">
          <div className="rounded-lg border border-[var(--card-border)] bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <ShieldCheck className="size-4 text-emerald-500" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-foreground">
                    数孪工作台 · 本地 1:1 复刻版 v{WORKBENCH_VERSION}
                  </h2>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  全链路纯二进制 FlatBuffers 通信协议，本地私有化独立部署无云端强依赖。
                </p>
              </div>
              <Badge variant="default" className="rounded-[3px] text-xs">
                最新版本 {WORKBENCH_VERSION}
              </Badge>
            </div>

            <div className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {[
                { code: "DTPJ", desc: "项目与发布包全量快照协议（多看板 + 资源 + 部署配置）" },
                { code: "DTCD", desc: "画布文档与 2D/3D 图层节点二进制快照" },
                { code: "DTPC", desc: "工作台目录、模板市场与资产管理控制协议" },
                { code: "DTDF", desc: "数据代理、文件解析与数据库查询二进制通道" },
                { code: "DTSC", desc: "图表/控件/媒体/套件实时渲染指令协议" },
                { code: "ENGINE", desc: "digitaltwin_engine (Rust + WASM WebGPU/WebGL2)" },
              ].map((item) => (
                <div key={item.code} className="rounded border border-border bg-background/60 p-3">
                  <div className="font-mono text-xs font-semibold text-primary">{item.code}</div>
                  <div className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{item.desc}</div>
                </div>
              ))}
            </div>
          </div>
        </TabsContent>
      </Tabs>
      <AuthAccountDialog
        open={authDialogOpen}
        onOpenChange={setAuthDialogOpen}
        onAuthenticated={(session) => {
          setAuthSession(session)
          setSavedNotice(`已登录账号：${session.displayName ?? session.username}`)
        }}
      />
    </section>
  )
}
