import { useEffect, useId, useMemo, useState, type FormEvent } from "react"
import { ArrowRight, CheckCircle2, CircleAlert, Replace } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import {
  errorText,
  projectDataSourcesApi,
  type DataSourceDef,
  type Project,
} from "@/lib/api"
import { previewApiDomainReplacement } from "@/lib/apiDomainReplace"

export type ApiDomainReplaceDialogProps = {
  project: Project
  onClose: () => void
  onReplaced?: () => void
}

export function ApiDomainReplaceBody({
  project,
  initialSources = [],
  initialRevision = null,
  loadingInitial = false,
  onClose,
  onReplaced,
}: {
  project: Project
  initialSources?: DataSourceDef[]
  initialRevision?: string | null
  loadingInitial?: boolean
  onClose: () => void
  onReplaced?: () => void
}) {
  const oldInputId = useId()
  const newInputId = useId()
  const [sources, setSources] = useState<DataSourceDef[]>(initialSources)
  const [draftRevision, setDraftRevision] = useState<string | null>(initialRevision)
  const loading = loadingInitial
  const [oldDomain, setOldDomain] = useState("")
  const [newDomain, setNewDomain] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")

  const preview = useMemo(
    () => previewApiDomainReplacement(sources, oldDomain, newDomain),
    [sources, oldDomain, newDomain],
  )

  const canSubmit =
    !loading &&
    !busy &&
    oldDomain.trim().length > 0 &&
    newDomain.trim().length > 0 &&
    oldDomain.trim() !== newDomain.trim()

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!canSubmit) return
    setBusy(true)
    setError("")
    setNotice("")
    try {
      const resp = await projectDataSourcesApi.replaceApiDomain(project.id, {
        expectedRevision: draftRevision,
        oldDomain: oldDomain.trim(),
        newDomain: newDomain.trim(),
      })
      setSources(resp.dataSources)
      setDraftRevision(resp.draftRevision)
      setNotice(resp.message)
      if (resp.replacedCount > 0) {
        setOldDomain("")
        setNewDomain("")
        onReplaced?.()
      }
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
        <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
          <Replace className="size-4 text-primary" aria-hidden="true" />
          API 域名替换
        </DialogTitle>
        <DialogDescription className="text-xs">
          批量替换项目「{project.name}」内数据源接口域名（可连续执行多次）。
        </DialogDescription>
      </DialogHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-4 text-xs">
        <FieldGroup className="gap-3">
          <Field>
            <FieldLabel htmlFor={oldInputId} className="text-xs">原 API 域名</FieldLabel>
            <Input
              id={oldInputId}
              value={oldDomain}
              onChange={(e) => {
                setOldDomain(e.target.value)
                setError("")
                setNotice("")
              }}
              placeholder="https://old.example.com"
              disabled={busy || loading}
              className="h-8 font-mono text-xs"
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={newInputId} className="text-xs">新 API 域名</FieldLabel>
            <Input
              id={newInputId}
              value={newDomain}
              onChange={(e) => {
                setNewDomain(e.target.value)
                setError("")
                setNotice("")
              }}
              placeholder="https://new.example.com"
              disabled={busy || loading}
              className="h-8 font-mono text-xs"
            />
            <FieldDescription className="text-[11px]">
              请输入包含 http:// 或 https:// 的完整域名前缀，例如 https://api.old.com。
            </FieldDescription>
          </Field>
        </FieldGroup>

        <div className="rounded-md border border-border bg-background/60 p-3">
          <div className="mb-2 flex items-center justify-between text-[11px]">
            <span className="font-medium text-foreground">替换预览</span>
            {loading ? (
              <span className="text-muted-foreground">正在加载数据源...</span>
            ) : (
              <span className="text-muted-foreground">
                命中 {preview.matchedCount} 个数据源 / {preview.totalReplacements} 处 URL
              </span>
            )}
          </div>
          {loading ? (
            <div className="flex items-center gap-2 py-2 text-muted-foreground">
              <Spinner className="size-3.5" />
              <span>读取项目数据源列表中...</span>
            </div>
          ) : !oldDomain.trim() ? (
            <p className="text-[11px] text-muted-foreground">
              当前项目共 {sources.length} 个数据源，输入原域名即可实时预览受影响的接口地址。
            </p>
          ) : preview.items.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              未匹配到包含 <code className="font-mono">{oldDomain.trim()}</code> 的 URL 字段。
            </p>
          ) : (
            <ul className="grid max-h-44 gap-2 overflow-y-auto pr-1">
              {preview.items.map((item, idx) => (
                <li
                  key={`${item.sourceId}-${item.field}-${idx}`}
                  className="grid gap-1 rounded border border-border/80 bg-card px-2.5 py-2 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-foreground">{item.sourceName}</span>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {item.field}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] break-all">
                    <span className="text-muted-foreground">{item.before}</span>
                    <ArrowRight className="size-3 shrink-0 text-primary" aria-hidden="true" />
                    <span className="text-foreground">{item.after}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>

        {notice && (
          <Alert>
            <CheckCircle2 className="size-4 text-emerald-500" />
            <AlertDescription className="text-xs">{notice}</AlertDescription>
          </Alert>
        )}

        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription className="text-xs">{error}</AlertDescription>
          </Alert>
        )}
      </div>

      <DialogFooter className="m-0 mx-0 mb-0 shrink-0 rounded-none border-t border-border bg-muted/50 px-5 py-3">
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onClose}>
          {notice ? "完成" : "取消"}
        </Button>
        <Button type="submit" size="sm" disabled={!canSubmit}>
          {busy ? <Spinner data-icon="inline-start" /> : <Replace data-icon="inline-start" />}
          {busy ? "替换中..." : "确认替换"}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function ApiDomainReplaceDialog({
  project,
  onClose,
  onReplaced,
}: ApiDomainReplaceDialogProps) {
  const [loadState, setLoadState] = useState<
    | null
    | { sources: DataSourceDef[]; draftRevision: string | null }
    | { error: string }
  >(null)

  useEffect(() => {
    const controller = new AbortController()
    projectDataSourcesApi
      .list(project.id, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return
        setLoadState({
          sources: res.dataSources,
          draftRevision: res.draftRevision ?? project.draftRevision,
        })
      })
      .catch((cause) => {
        if (controller.signal.aborted) return
        setLoadState({ error: errorText(cause) })
      })
    return () => controller.abort()
  }, [project.id, project.draftRevision])

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex max-h-[86dvh] w-[540px] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[540px]">
        {loadState && "error" in loadState ? (
          <div className="grid gap-4 p-5">
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription className="text-xs">{loadState.error}</AlertDescription>
            </Alert>
            <div className="flex justify-end">
              <Button type="button" variant="outline" size="sm" onClick={onClose}>
                关闭
              </Button>
            </div>
          </div>
        ) : (
          <ApiDomainReplaceBody
            key={loadState ? `loaded:${loadState.draftRevision ?? "none"}` : "loading"}
            project={project}
            initialSources={loadState ? loadState.sources : []}
            initialRevision={loadState ? loadState.draftRevision : project.draftRevision}
            loadingInitial={loadState === null}
            onClose={onClose}
            onReplaced={onReplaced}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
