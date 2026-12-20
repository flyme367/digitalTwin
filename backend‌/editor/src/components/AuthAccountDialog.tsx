import { useState } from "react"
import { LogIn, UserPlus } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { authApi, type AuthSessionWireResult } from "@/lib/api"
import { emitAuthChanged, saveAuthToken } from "@/lib/authSession"

export type AuthAccountDialogProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  onAuthenticated?: (session: AuthSessionWireResult) => void
}

export function AuthAccountDialog({
  open,
  onOpenChange,
  onAuthenticated,
}: AuthAccountDialogProps) {
  const [tab, setTab] = useState<"login" | "register">("login")
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [displayName, setDisplayName] = useState("")
  const [tenantId, setTenantId] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")

  async function handleSubmit() {
    const trimmedUser = username.trim()
    if (!trimmedUser || !password) {
      setError("请输入用户名与密码")
      return
    }
    setBusy(true)
    setError("")
    try {
      const session =
        tab === "register"
          ? await authApi.register({
              username: trimmedUser,
              password,
              ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
              ...(tenantId.trim() ? { tenantId: tenantId.trim() } : {}),
            })
          : await authApi.login({
              username: trimmedUser,
              password,
            })
      if (session.accessToken) {
        saveAuthToken(session.accessToken)
      }
      emitAuthChanged()
      setPassword("")
      onAuthenticated?.(session)
      onOpenChange(false)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tab === "register" ? "注册失败" : "登录失败")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>工作台账号与租户空间</DialogTitle>
          <DialogDescription>
            登录后，私有资产库将强制绑定至账号所属租户（owner_scope），防止跨租户越权访问。
          </DialogDescription>
        </DialogHeader>

        <Tabs
          value={tab}
          onValueChange={(next) => {
            setTab(next === "register" ? "register" : "login")
            setError("")
          }}
          className="grid gap-4"
        >
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="login" className="gap-1.5 text-xs">
              <LogIn className="size-3.5" aria-hidden="true" />
              登录账号
            </TabsTrigger>
            <TabsTrigger value="register" className="gap-1.5 text-xs">
              <UserPlus className="size-3.5" aria-hidden="true" />
              注册账号
            </TabsTrigger>
          </TabsList>

          <TabsContent value="login" className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="auth-login-username">用户名</Label>
              <Input
                id="auth-login-username"
                value={username}
                autoComplete="username"
                placeholder="例如：alice"
                onChange={(e) => setUsername(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSubmit()
                }}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="auth-login-password">密码</Label>
              <Input
                id="auth-login-password"
                type="password"
                value={password}
                autoComplete="current-password"
                placeholder="至少 6 位字符"
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSubmit()
                }}
              />
            </div>
          </TabsContent>

          <TabsContent value="register" className="grid gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="auth-reg-username">用户名</Label>
              <Input
                id="auth-reg-username"
                value={username}
                autoComplete="username"
                placeholder="3-48 位字母、数字、下划线或短横线"
                onChange={(e) => setUsername(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="auth-reg-display">显示名称（可选）</Label>
              <Input
                id="auth-reg-display"
                value={displayName}
                placeholder="例如：Alice"
                onChange={(e) => setDisplayName(e.target.value)}
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="auth-reg-tenant">租户空间 ID（可选）</Label>
              <Input
                id="auth-reg-tenant"
                value={tenantId}
                placeholder="例如：team-alpha"
                onChange={(e) => setTenantId(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">
                留空则自动创建独立个人租户 user-&lt;账号&gt;；填写相同租户名可与团队共享资产空间
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="auth-reg-password">密码</Label>
              <Input
                id="auth-reg-password"
                type="password"
                value={password}
                autoComplete="new-password"
                placeholder="至少 6 位字符"
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleSubmit()
                }}
              />
            </div>
          </TabsContent>
        </Tabs>

        {error && <p className="text-xs text-destructive">{error}</p>}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" disabled={busy} onClick={() => void handleSubmit()}>
            {busy ? "提交中..." : tab === "register" ? "注册并登录" : "登录"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
