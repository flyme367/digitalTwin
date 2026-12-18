import { useEffect, useRef, useState, type FormEvent } from "react"
import {
  Activity,
  BarChart3,
  Box,
  CheckCircle2,
  CircleAlert,
  Folder,
  Globe2,
  LayoutGrid,
  LayoutPanelTop,
  Plus,
} from "lucide-react"
import { SceneCanvas } from "@/components/SceneCanvas"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  editorUrl,
  errorText,
  projectsApi,
  type Project,
  type ProjectTemplate,
  type ProjectTemplateCategory,
} from "@/lib/projects"

const categories: Record<ProjectTemplateCategory, { label: string; icon: typeof LayoutPanelTop }> = {
  visualization: { label: "大屏看板", icon: LayoutPanelTop },
  twin: { label: "数字孪生", icon: Box },
  physics: { label: "物理和仿真", icon: Activity },
  gis_map: { label: "GIS和地图", icon: Globe2 },
  bi_report: { label: "BI报表看板", icon: BarChart3 },
}

const categoryTabs: Array<{ key: "all" | ProjectTemplateCategory; label: string; icon: typeof LayoutPanelTop }> = [
  { key: "all", label: "全部", icon: LayoutGrid },
  { key: "visualization", label: "大屏看板", icon: LayoutPanelTop },
  { key: "twin", label: "数字孪生", icon: Box },
  { key: "physics", label: "物理和仿真", icon: Activity },
  { key: "gis_map", label: "GIS和地图", icon: Globe2 },
  { key: "bi_report", label: "BI报表看板", icon: BarChart3 },
]

type FilterCategory = "all" | ProjectTemplateCategory

type Props = {
  location: string
  onClose: () => void
  onCreate: (name: string, templateId: string) => Promise<Project | void>
}

type Catalog = { templates: ProjectTemplate[] } | { error: string }

function formatTemplateSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "12KB"
  if (bytes < 1024) return `${bytes}B`
  const kb = Math.max(1, Math.round(bytes / 1024))
  if (kb >= 1024) {
    return `${(kb / 1024).toFixed(1)}MB`
  }
  return `${kb}KB`
}

function TemplatePreview({ template }: { template: ProjectTemplate }) {
  if ((template.scene.cuboids?.length ?? 0) > 0 || (template.scene.nodes?.length ?? 0) > 0) {
    return <SceneCanvas scene={template.scene} decorative />
  }
  const Icon = categories[template.category]?.icon ?? LayoutPanelTop
  return <span className="template-preview-empty" aria-hidden="true"><Icon /></span>
}

function TemplatePicker({ templates, busy, setBusy, onCreate, onCreated }: {
  templates: ProjectTemplate[]
  busy: boolean
  setBusy: (busy: boolean) => void
  onCreate: Props["onCreate"]
  onCreated: (created: Project) => void
}) {
  const [category, setCategory] = useState<FilterCategory>("all")
  const [templateId, setTemplateId] = useState(templates[0].id)
  const [customName, setCustomName] = useState<string | null>(null)
  const [invalid, setInvalid] = useState(false)
  const [error, setError] = useState("")
  const submitting = useRef(false)

  const available = category === "all"
    ? templates
    : templates.filter((template) => template.category === category)
  const selected = available.find((template) => template.id === templateId) ?? available[0] ?? templates[0]
  const name = customName ?? selected.suggestedName

  function chooseCategory(value: string) {
    if (!value) return
    if (
      value !== "all" &&
      value !== "visualization" &&
      value !== "twin" &&
      value !== "physics" &&
      value !== "gis_map" &&
      value !== "bi_report"
    ) {
      return
    }
    setCategory(value)
    const nextList = value === "all" ? templates : templates.filter((template) => template.category === value)
    setTemplateId(nextList[0]?.id ?? "")
    setError("")
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current || !selected) return
    const value = name.trim()
    if (!value || Array.from(value).length > 120 || /\p{Cc}/u.test(value)) {
      setInvalid(true)
      event.currentTarget.querySelector<HTMLInputElement>("#new-project-name")?.focus()
      return
    }
    submitting.current = true
    setBusy(true)
    setError("")
    try {
      const created = await onCreate(value, selected.id)
      submitting.current = false
      setBusy(false)
      if (created && typeof created === "object" && "id" in created) {
        onCreated(created)
      }
    } catch (cause) {
      submitting.current = false
      setBusy(false)
      setError(errorText(cause))
    }
  }

  return (
    <form id="create-project-form" className="create-project-form" onSubmit={submit} noValidate>
      <div className="template-catalog">
        <ToggleGroup type="single" value={category} onValueChange={chooseCategory} aria-label="项目类型"
          variant="outline" disabled={busy} className="template-categories flex-wrap">
          {categoryTabs.map(({ key, label, icon: Icon }) => (
            <ToggleGroupItem key={key} value={key} className="text-xs">
              <Icon aria-hidden="true" />
              {label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        {available.length === 0 ? (
          <Empty><EmptyHeader><EmptyDescription>当前分类下暂无模板</EmptyDescription></EmptyHeader></Empty>
        ) : (
          <RadioGroup aria-label="项目模板" value={selected.id} onValueChange={(value) => { setTemplateId(value); setError("") }}
            disabled={busy} className="template-grid">
            {available.map((template) => (
              <div key={template.id} className="template-option">
                <div className="template-option-preview"><TemplatePreview template={template} /></div>
                <div className="template-option-label">
                  <RadioGroupItem id={`template-${template.id}`} value={template.id} />
                  <label htmlFor={`template-${template.id}`}>{template.name}</label>
                </div>
              </div>
            ))}
          </RadioGroup>
        )}
      </div>

      <section className="template-details" aria-label="所选模板">
        <div className="template-details-preview"><TemplatePreview template={selected} /></div>
        <h2>{selected.name}</h2>
        <p className="mt-1.5 text-xs font-medium text-foreground/90">
          · 项目信息 ： 大小{formatTemplateSize(selected.dtpjByteLength)}
        </p>
        <p>{selected.description}</p>
      </section>

      <div className="create-project-confirm">
        <FieldGroup>
          <Field data-invalid={invalid || undefined} data-disabled={busy || undefined}>
            <FieldLabel htmlFor="new-project-name">项目名称</FieldLabel>
            <Input id="new-project-name" value={name} required maxLength={240} aria-invalid={invalid}
              aria-describedby={invalid ? "new-project-name-error" : undefined} disabled={busy}
              onChange={(event) => { setCustomName(event.target.value); setInvalid(false); setError("") }} />
            {invalid && <FieldError id="new-project-name-error">请输入 1 至 120 个字符，名称里不能有控制字符。</FieldError>}
          </Field>
        </FieldGroup>
        <div className="create-project-buttons">
          <DialogClose asChild><Button type="button" variant="outline" disabled={busy}>取消</Button></DialogClose>
          <Button type="submit" disabled={busy || !selected}>
            {busy ? <Spinner data-icon="inline-start" /> : <Plus data-icon="inline-start" />}
            {busy ? "正在创建" : "创建项目"}
          </Button>
        </div>
        {error && <Alert variant="destructive" className="create-project-error"><CircleAlert /><AlertDescription>{error}</AlertDescription></Alert>}
      </div>
    </form>
  )
}

export function CreateProjectDialog({ location, onCreate, onClose }: Props) {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [creating, setCreating] = useState(false)
  const [createdProject, setCreatedProject] = useState<Project | null>(null)
  const [trigger] = useState(() => document.activeElement instanceof HTMLElement ? document.activeElement : null)

  useEffect(() => {
    const controller = new AbortController()
    projectsApi.templates(controller.signal)
      .then((templates) => { if (!controller.signal.aborted) setCatalog({ templates }) })
      .catch((cause) => { if (!controller.signal.aborted) setCatalog({ error: errorText(cause) }) })
    return () => controller.abort()
  }, [attempt])

  if (createdProject) {
    return (
      <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
        <DialogContent
          className="w-[420px] max-w-[calc(100%-2rem)] gap-0 overflow-hidden p-0 sm:max-w-[420px]"
          onCloseAutoFocus={(event) => { if (trigger?.isConnected) { event.preventDefault(); trigger.focus() } }}
        >
          <DialogHeader className="gap-1 border-b border-border px-5 py-4 pr-11">
            <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
              <CheckCircle2 className="size-4 text-emerald-500" aria-hidden="true" />
              项目已创建，是否打开项目？
            </DialogTitle>
            <DialogDescription className="text-xs">
              已创建项目「{createdProject.name}」，您可以立即进入编辑器或暂留工作台。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="m-0 mx-0 mb-0 rounded-none bg-muted/50 px-5 py-3">
            <Button type="button" variant="outline" size="sm" onClick={onClose}>
              暂不
            </Button>
            <Button type="button" size="sm" onClick={() => window.location.assign(editorUrl(createdProject.id))}>
              打开项目
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !creating) onClose() }}>
      <DialogContent className="create-project-dialog" showCloseButton={!creating}
        onCloseAutoFocus={(event) => { if (trigger?.isConnected) { event.preventDefault(); trigger.focus() } }}>
        <DialogHeader className="create-project-header">
          <DialogTitle>新建项目</DialogTitle>
          <DialogDescription className="create-project-location"><Folder aria-hidden="true" /><span title={location}>{location}</span></DialogDescription>
        </DialogHeader>

        {catalog === null ? (
          <div className="create-project-loading">
            <output className="sr-only">正在加载项目模板</output>
            <Skeleton className="h-8 w-52" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : "error" in catalog ? (
          <div className="create-project-loading">
            <Alert variant="destructive"><CircleAlert /><AlertDescription>{catalog.error}</AlertDescription></Alert>
            <Button type="button" variant="outline" onClick={() => { setCatalog(null); setAttempt((value) => value + 1) }}>重试</Button>
          </div>
        ) : catalog.templates.length === 0 ? (
          <Empty><EmptyHeader><EmptyDescription>暂无可用模板</EmptyDescription></EmptyHeader></Empty>
        ) : (
          <TemplatePicker
            templates={catalog.templates}
            busy={creating}
            setBusy={setCreating}
            onCreate={onCreate}
            onCreated={setCreatedProject}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
