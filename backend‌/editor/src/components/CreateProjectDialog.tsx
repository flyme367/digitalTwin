import { useEffect, useRef, useState, type FormEvent } from "react"
import {
  Activity,
  BarChart3,
  Box,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Globe2,
  LayoutPanelTop,
} from "lucide-react"
import { SceneCanvas } from "@/components/SceneCanvas"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { projectsApi } from "@/lib/api"
import { DEFAULT_BOARD_SETTINGS } from "@/lib/boardRuntimeDefaults"
import {
  editorUrl,
  errorText,
  type Project,
  type ProjectBoard,
  type ProjectTemplate,
  type ProjectTemplateCategory,
} from "@/lib/projects"
import { cn } from "@/lib/utils"
import { stationTemplates } from "@/lib/stationTemplates"

const CATEGORY_ORDER: ProjectTemplateCategory[] = [
  "visualization",
  "twin",
  "physics",
  "gis_map",
  "bi_report",
]

const categories: Record<
  ProjectTemplateCategory,
  {
    label: string
    icon: typeof LayoutPanelTop
    bannerSrc: string
  }
> = {
  visualization: {
    label: "大屏看板",
    icon: LayoutPanelTop,
    bannerSrc: "/create-project-banners/visualization.jpg",
  },
  twin: {
    label: "数字孪生",
    icon: Box,
    bannerSrc: "/create-project-banners/twin.jpg",
  },
  physics: {
    label: "物理和仿真",
    icon: Activity,
    bannerSrc: "/create-project-banners/physics.jpg",
  },
  gis_map: {
    label: "GIS和地图",
    icon: Globe2,
    bannerSrc: "/create-project-banners/gis_map.jpg",
  },
  bi_report: {
    label: "BI报表看板",
    icon: BarChart3,
    bannerSrc: "/create-project-banners/bi_report.jpg",
  },
}

type BoardSizePresetKey = "1920x1080" | "3840x2160" | "3840x1080" | "2560x1440" | "custom"

const BOARD_SIZE_PRESETS: Array<{
  key: BoardSizePresetKey
  label: string
  widthPx: number
  heightPx: number
}> = [
  { key: "1920x1080", label: "1920×1080 (默认 16:9)", widthPx: 1920, heightPx: 1080 },
  { key: "3840x2160", label: "3840×2160 (4K 超清)", widthPx: 3840, heightPx: 2160 },
  { key: "3840x1080", label: "3840×1080 (32:9 超宽)", widthPx: 3840, heightPx: 1080 },
  { key: "2560x1440", label: "2560×1440 (2K QHD)", widthPx: 2560, heightPx: 1440 },
  { key: "custom", label: "自定义尺寸", widthPx: 1920, heightPx: 1080 },
]

function clampBoardDimension(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback
  return Math.min(16384, Math.max(320, Math.round(value)))
}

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
  const cover = template.scene.settings?.coverDataUrl?.trim()
  if (cover) {
    return <img src={cover} alt={template.name} className="h-full w-full object-cover" loading="lazy" />
  }
  if ((template.scene.cuboids?.length ?? 0) > 0 || (template.scene.nodes?.length ?? 0) > 0) {
    return <SceneCanvas scene={template.scene} decorative />
  }
  const Icon = categories[template.category]?.icon ?? LayoutPanelTop
  return (
    <span className="template-preview-empty" aria-hidden="true">
      <Icon />
    </span>
  )
}

export function TemplatePicker({
  templates,
  busy,
  setBusy,
  onCreate,
  onCreated,
}: {
  templates: ProjectTemplate[]
  busy: boolean
  setBusy: (busy: boolean) => void
  onCreate: Props["onCreate"]
  onCreated: (created: Project) => void
}) {
  const initialCategory: ProjectTemplateCategory = templates.some((t) => t.category === "visualization")
    ? "visualization"
    : (templates[0]?.category ?? "visualization")
  const initialList = templates.filter((t) => t.category === initialCategory)
  const [category, setCategory] = useState<ProjectTemplateCategory>(initialCategory)
  const [templateId, setTemplateId] = useState(initialList[0]?.id ?? templates[0]?.id ?? "")
  const [customName, setCustomName] = useState<string | null>(null)
  const [boardSizeExpanded, setBoardSizeExpanded] = useState(false)
  const [sizePreset, setSizePreset] = useState<BoardSizePresetKey>("1920x1080")
  const [customWidth, setCustomWidth] = useState(1920)
  const [customHeight, setCustomHeight] = useState(1080)
  const [invalid, setInvalid] = useState(false)
  const [error, setError] = useState("")
  const submitting = useRef(false)

  const available = templates.filter((template) => template.category === category)
  const selected =
    available.find((template) => template.id === templateId) ?? available[0] ?? templates[0]
  const name = customName ?? selected?.suggestedName ?? selected?.name ?? "未命名项目"

  const activePreset = BOARD_SIZE_PRESETS.find((item) => item.key === sizePreset) ?? BOARD_SIZE_PRESETS[0]!
  const targetWidthPx =
    sizePreset === "custom" ? clampBoardDimension(customWidth, 1920) : activePreset.widthPx
  const targetHeightPx =
    sizePreset === "custom" ? clampBoardDimension(customHeight, 1080) : activePreset.heightPx

  function chooseCategory(next: ProjectTemplateCategory) {
    setCategory(next)
    const nextList = templates.filter((template) => template.category === next)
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
      if (created && typeof created === "object" && "id" in created) {
        const defaultW = selected.scene.settings?.widthPx ?? 1920
        const defaultH = selected.scene.settings?.heightPx ?? 1080
        let finalProject: Project = created
        if (targetWidthPx !== defaultW || targetHeightPx !== defaultH) {
          const full = await projectsApi.get(created.id)
          const sourceBoards: ProjectBoard[] = full.boards?.length
            ? full.boards
            : [{ id: full.id, name: "看板 1", scene: full.scene ?? selected.scene }]
          const updatedBoards: ProjectBoard[] = sourceBoards.map((board, index) =>
            index === 0
              ? {
                  ...board,
                  scene: {
                    ...board.scene,
                    settings: {
                      ...DEFAULT_BOARD_SETTINGS,
                      ...board.scene.settings,
                      widthPx: targetWidthPx,
                      heightPx: targetHeightPx,
                    },
                  },
                }
              : board,
          )
          finalProject = await projectsApi.update(created.id, {
            name: full.name,
            boards: updatedBoards,
            settings: full.projectSettings ?? full.settings,
            expectedRevision: full.draftRevision,
          })
        }
        submitting.current = false
        setBusy(false)
        onCreated(finalProject)
        return
      }
      submitting.current = false
      setBusy(false)
    } catch (cause) {
      submitting.current = false
      setBusy(false)
      setError(errorText(cause))
    }
  }

  return (
    <form id="create-project-form" className="create-project-form-v2" onSubmit={submit} noValidate>
      <aside className="create-project-cats" aria-label="项目类型">
        {CATEGORY_ORDER.map((key) => {
          const meta = categories[key]
          const active = category === key
          return (
            <button
              key={key}
              type="button"
              disabled={busy}
              aria-pressed={active}
              onClick={() => chooseCategory(key)}
              className={cn("create-cat-card group", active && "is-active")}
            >
              <img src={meta.bannerSrc} alt="" className="create-cat-img" />
              <span className="create-cat-scrim" aria-hidden="true" />
              <span className="create-cat-title">{meta.label}</span>
            </button>
          )
        })}
      </aside>

      <section className="create-project-templates" aria-label="模板列表">
        <div className="create-templates-tabs" role="tablist" aria-label="模板子分类">
          <button type="button" role="tab" aria-selected="true" className="create-templates-tab is-active">
            全部
          </button>
        </div>

        <div className="create-templates-scroll">
          {available.length === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyDescription>当前分类下暂无模板</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <RadioGroup
              aria-label="项目模板"
              value={selected?.id ?? ""}
              onValueChange={(value) => {
                setTemplateId(value)
                setError("")
              }}
              disabled={busy}
              className="template-grid-v2"
            >
              {available.map((template) => {
                const isChecked = selected?.id === template.id
                return (
                  <div
                    key={template.id}
                    className={cn("template-option-v2", isChecked && "is-checked")}
                  >
                    <div className="template-option-preview">
                      <TemplatePreview template={template} />
                    </div>
                    <div className="template-option-label-v2">
                      <RadioGroupItem
                        id={`template-${template.id}`}
                        value={template.id}
                        className="sr-only"
                      />
                      <label htmlFor={`template-${template.id}`} title={template.name}>
                        {template.name}
                      </label>
                    </div>
                  </div>
                )
              })}
            </RadioGroup>
          )}
        </div>
      </section>

      <section className="create-project-details" aria-label="所选模板">
        {selected && (
          <>
            <div className="template-details-preview">
              <TemplatePreview template={selected} />
            </div>
            <div className="mt-4 flex flex-col gap-1">
              <h2 className="create-detail-title">{selected.name}</h2>
              <p className="create-detail-desc">{selected.description}</p>
            </div>
          </>
        )}

        <div className="mt-auto flex flex-col pt-4">
          {selected && (
            <p className="create-project-info">
              · 项目信息 ： 大小{formatTemplateSize(selected.dtpjByteLength)}
            </p>
          )}

          <div className="mt-1.5">
            <button
              type="button"
              disabled={busy}
              aria-expanded={boardSizeExpanded}
              aria-controls="new-project-board-size-panel"
              onClick={() => setBoardSizeExpanded((prev) => !prev)}
              className="create-board-size-toggle"
            >
              <span>
                看板尺寸：{targetWidthPx} × {targetHeightPx}
              </span>
              {boardSizeExpanded ? (
                <ChevronDown className="size-3 shrink-0" aria-hidden="true" />
              ) : (
                <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
              )}
            </button>
            {boardSizeExpanded && (
              <div
                id="new-project-board-size-panel"
                className="mt-2 flex flex-col gap-2 border border-[var(--cp-border)] p-2.5"
              >
                <Select
                  value={sizePreset}
                  onValueChange={(value) => {
                    const key = value as BoardSizePresetKey
                    setSizePreset(key)
                    const found = BOARD_SIZE_PRESETS.find((item) => item.key === key)
                    if (found && key !== "custom") {
                      setCustomWidth(found.widthPx)
                      setCustomHeight(found.heightPx)
                    }
                  }}
                  disabled={busy}
                >
                  <SelectTrigger
                    id="new-project-board-size"
                    aria-label="看板尺寸"
                    className="h-8 w-full rounded-none border-[var(--cp-border)] bg-transparent text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      {BOARD_SIZE_PRESETS.map((preset) => (
                        <SelectItem key={preset.key} value={preset.key}>
                          {preset.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                {sizePreset === "custom" && (
                  <div className="grid grid-cols-2 gap-2">
                    <div className="flex flex-col gap-1">
                      <FieldLabel
                        htmlFor="new-project-board-width"
                        className="text-[11px] text-muted-foreground"
                      >
                        宽度 (px)
                      </FieldLabel>
                      <Input
                        id="new-project-board-width"
                        type="number"
                        min={320}
                        max={16384}
                        disabled={busy}
                        value={customWidth}
                        onChange={(event) => setCustomWidth(Number(event.target.value))}
                        className="h-8 rounded-none border-[var(--cp-border)] bg-transparent text-xs"
                      />
                    </div>
                    <div className="flex flex-col gap-1">
                      <FieldLabel
                        htmlFor="new-project-board-height"
                        className="text-[11px] text-muted-foreground"
                      >
                        高度 (px)
                      </FieldLabel>
                      <Input
                        id="new-project-board-height"
                        type="number"
                        min={320}
                        max={16384}
                        disabled={busy}
                        value={customHeight}
                        onChange={(event) => setCustomHeight(Number(event.target.value))}
                        className="h-8 rounded-none border-[var(--cp-border)] bg-transparent text-xs"
                      />
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <FieldGroup className="mt-2">
            <Field className="gap-1.5" data-invalid={invalid || undefined} data-disabled={busy || undefined}>
              <FieldLabel htmlFor="new-project-name" className="create-name-label">
                项目名称
              </FieldLabel>
              <Input
                id="new-project-name"
                value={name}
                required
                maxLength={240}
                aria-invalid={invalid}
                aria-describedby={invalid ? "new-project-name-error" : undefined}
                disabled={busy}
                className="create-name-input"
                onChange={(event) => {
                  setCustomName(event.target.value)
                  setInvalid(false)
                  setError("")
                }}
              />
              {invalid && (
                <FieldError id="new-project-name-error">
                  请输入 1 至 120 个字符，名称里不能有控制字符。
                </FieldError>
              )}
            </Field>
          </FieldGroup>

          {error && (
            <Alert variant="destructive" className="mt-2">
              <CircleAlert />
              <AlertDescription className="text-xs">{error}</AlertDescription>
            </Alert>
          )}

          <div className="mt-8 flex items-center justify-end gap-3">
            <DialogClose asChild>
              <Button type="button" variant="outline" className="create-btn-cancel" disabled={busy}>
                取消
              </Button>
            </DialogClose>
            <Button type="submit" className="create-btn-submit" disabled={busy || !selected}>
              {busy && <Spinner data-icon="inline-start" />}
              {busy ? "正在创建" : "创建项目"}
            </Button>
          </div>
        </div>
      </section>
    </form>
  )
}

export function CreateProjectDialog({ location, onCreate, onClose }: Props) {
  const [catalog, setCatalog] = useState<Catalog | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [creating, setCreating] = useState(false)
  const [trigger] = useState(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  )

  useEffect(() => {
    const controller = new AbortController()
    projectsApi
      .templates(controller.signal)
      .then((templates) => {
        if (!controller.signal.aborted) {
          const ids = new Set(templates.map(t => t.id))
          const items = [...templates]
          const firstTwin = items.findIndex(t => t.category === "twin")
          items.splice(firstTwin < 0 ? items.length : firstTwin + 1, 0, ...stationTemplates.filter(t => !ids.has(t.id)))
          setCatalog({ templates: items })
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) setCatalog({ error: errorText(cause) })
      })
    return () => controller.abort()
  }, [attempt])

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !creating) onClose() }}>
      <DialogContent
        className="create-project-dialog create-project-dialog-v2"
        showCloseButton={!creating}
        onCloseAutoFocus={(event) => {
          if (trigger?.isConnected) {
            event.preventDefault()
            trigger.focus()
          }
        }}
      >
        <DialogHeader className="create-project-header create-project-header-v2">
          <DialogTitle>创建新的项目</DialogTitle>
          <DialogDescription className="sr-only">
            创建位置：{location}
          </DialogDescription>
        </DialogHeader>

        {catalog === null ? (
          <div className="create-project-loading">
            <output className="sr-only">正在加载项目模板</output>
            <Skeleton className="h-8 w-52" />
            <Skeleton className="h-56 w-full" />
          </div>
        ) : "error" in catalog ? (
          <div className="create-project-loading">
            <Alert variant="destructive">
              <CircleAlert />
              <AlertDescription>{catalog.error}</AlertDescription>
            </Alert>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setCatalog(null)
                setAttempt((value) => value + 1)
              }}
            >
              重试
            </Button>
          </div>
        ) : catalog.templates.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyDescription>暂无可用模板</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <TemplatePicker
            templates={catalog.templates}
            busy={creating}
            setBusy={setCreating}
            onCreate={onCreate}
            onCreated={(project) => {
              window.location.assign(editorUrl(project.id))
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}
