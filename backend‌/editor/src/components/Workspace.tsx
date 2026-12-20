import { useEffect, useState } from "react"
import {
  Activity, ArrowDownWideNarrow, BarChart3, BookOpen, Box, ChevronRight, CircleAlert,
  CopyPlus, Database, Download, Ellipsis, Eye, FileDown, FileUp, Folder, FolderOpen, FolderPlus,
  Globe2, Headphones, Layers, LayoutGrid, LayoutPanelTop, LogOut, Maximize2, MessageSquare,
  EllipsisVertical, Pencil, Pin, Plus, Replace, RotateCcw, Search, Send, Settings, Sparkles, Tag,
  Trash2, User, Video,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { AuthAccountDialog } from "@/components/AuthAccountDialog"
import { WorkspaceGridSkeleton } from "@/components/EditorSkeletons"
import { ClientDownloadDialog, QuickStartGuide } from "@/components/QuickStartGuide"
import { SceneCanvas } from "@/components/SceneCanvas"
import { WorkspaceAssetsView } from "@/components/WorkspaceAssetsView"
import { WorkspaceSettingsView } from "@/components/WorkspaceSettingsView"
import type { ProjectCommand, WorkspaceAction } from "@/components/ProjectDialogs"
import { authApi, type AuthSessionWireResult } from "@/lib/api"
import { emitAuthChanged, subscribeAuthChanged } from "@/lib/authSession"
import {
  editorUrl,
  folderTrail,
  folderUrl,
  projectsApi,
  publishedUrl,
  type Project,
  type ProjectTemplate,
  type ProjectTemplateCategory,
} from "@/lib/projects"
import { cn } from "@/lib/utils"
import { initWorkbenchTheme } from "@/lib/workspaceSettings"

export type WorkspaceView = "projects" | "assets" | "trash" | "plaza"

type PlazaIndustryFilter =
  | "all"
  | "城市与建筑"
  | "工业制造"
  | "水利水务"
  | "交通管理"
  | "能源管网"
  | "机房运维"
  | "农业"
  | "物理仿真"

const PLAZA_INDUSTRY_FILTERS: Array<{
  key: PlazaIndustryFilter
  label: string
  keywords: string[]
}> = [
  { key: "all", label: "全部行业", keywords: [] },
  {
    key: "城市与建筑",
    label: "城市与建筑",
    keywords: ["城市", "园区", "建筑", "楼", "ioc", "city", "building", "park"],
  },
  {
    key: "工业制造",
    label: "工业制造",
    keywords: ["工业", "工厂", "产线", "仓储", "矿", "warehouse", "factory", "industrial"],
  },
  {
    key: "水利水务",
    label: "水利水务",
    keywords: ["水", "水库", "水闸", "流域", "海洋", "undersea", "reservoir", "water"],
  },
  {
    key: "交通管理",
    label: "交通管理",
    keywords: ["交通", "高速", "车", "路", "vehicle", "traffic", "highway"],
  },
  {
    key: "能源管网",
    label: "能源管网",
    keywords: ["能源", "管", "风", "变电", "电网", "pipeline", "energy", "wind"],
  },
  {
    key: "机房运维",
    label: "机房运维",
    keywords: ["机房", "运维", "数据中心", "datacenter", "监控", "product"],
  },
  {
    key: "农业",
    label: "农业",
    keywords: ["农", "林", "养殖", "agri", "crop"],
  },
  {
    key: "物理仿真",
    label: "物理仿真",
    keywords: ["物理", "仿真", "流体", "碰撞", "模拟", "physics", "fluid"],
  },
]

function getTemplateIndustryTags(tpl: ProjectTemplate): PlazaIndustryFilter[] {
  const haystack = `${tpl.id} ${tpl.name} ${tpl.description}`.toLocaleLowerCase()
  const matched: PlazaIndustryFilter[] = []
  for (const item of PLAZA_INDUSTRY_FILTERS) {
    if (item.key === "all") continue
    if (item.key === "物理仿真" && tpl.category === "physics") {
      matched.push(item.key)
      continue
    }
    if (item.keywords.some((kw) => haystack.includes(kw))) {
      matched.push(item.key)
    }
  }
  return matched
}

function formatTemplateBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return "12KB"
  if (bytes < 1024) return `${bytes}B`
  const kb = Math.max(1, Math.round(bytes / 1024))
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)}MB`
  return `${kb}KB`
}

type WorkspaceProps = {
  view: WorkspaceView
  onViewChange: (view: WorkspaceView) => void
  items: Project[] | null
  trashItems: Project[] | null
  templates: ProjectTemplate[] | null
  folderId: string | null
  error: string
  pending: boolean
  onReload: () => void
  onAction: (action: WorkspaceAction) => void
  onCloneTemplate?: (template: ProjectTemplate) => Promise<void> | void
}

const timeFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric", month: "2-digit", day: "2-digit",
})

const templateCategoryLabels: Record<ProjectTemplateCategory, string> = {
  visualization: "大屏看板",
  twin: "数字孪生",
  physics: "物理和仿真",
  gis_map: "GIS和地图",
  bi_report: "BI报表看板",
}

const plazaCategories: Array<{ key: "all" | ProjectTemplateCategory; label: string; icon: typeof LayoutGrid }> = [
  { key: "all", label: "全部", icon: LayoutGrid },
  { key: "visualization", label: "大屏看板", icon: LayoutPanelTop },
  { key: "twin", label: "数字孪生", icon: Box },
  { key: "physics", label: "物理和仿真", icon: Activity },
  { key: "gis_map", label: "GIS和地图", icon: Globe2 },
  { key: "bi_report", label: "BI报表看板", icon: BarChart3 },
]

const supportLinks = [
  { label: "图文教程", href: "https://www.shanhaibi.com/docs/v1/mwynbm/", icon: BookOpen },
  { label: "视频教程", href: "https://www.shanhaibi.com/docs/v1/mwynbm/", icon: Video },
  { label: "人工客服", href: "https://www.shanhaibi.com/", icon: Headphones },
  { label: "问答社区", href: "https://www.shanhaibi.com/", icon: MessageSquare },
]

function ItemMenu({ item, pending, onAction }: {
  item: Project
  pending: boolean
  onAction: (action: WorkspaceAction) => void
}) {
  const choose = (kind: ProjectCommand) => onAction({ kind, project: item })
  const isPinned = Boolean(item.pinnedAt)

  if (item.kind === "folder") {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`${item.name}的更多操作`}
            disabled={pending}
          >
            <Ellipsis />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-36">
          <DropdownMenuGroup>
            <DropdownMenuItem onSelect={() => choose("rename")}><Pencil />重命名...</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => choose("move")}><FolderOpen />移动至...</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onAction({ kind: "duplicate", project: item })}><CopyPlus />复制</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onAction({ kind: "pin", project: item })}>
              <Pin />{isPinned ? "取消置顶" : "置顶"}
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem variant="destructive" onSelect={() => choose("delete")}><Trash2 />删除</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={`${item.name}的更多操作`}
          disabled={pending}
        >
          <EllipsisVertical />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-40">
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => choose("rename")}><Pencil />重命名...</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => choose("export-dtpj")}><FileDown />另存为...</DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a href={editorUrl(item.id)}><Pencil />编辑项目</a>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onAction({ kind: "duplicate", project: item })}><CopyPlus />复制项目</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onAction({ kind: "edit-data", project: item })}><Database />编辑数据...</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onAction({ kind: "pin", project: item })}>
            <Pin />{isPinned ? "取消置顶" : "置顶"}
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><Ellipsis />其他</DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="min-w-36">
              <DropdownMenuItem onSelect={() => choose("move")}><FolderOpen />移动至...</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onAction({ kind: "replace-api-domain", project: item })}>
                <Replace />API 域名替换...
              </DropdownMenuItem>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function resolveProjectCoverSrc(item: Project): string {
  const direct = item.coverUrl?.trim()
  if (direct) return direct
  const boardCover = item.boards?.[0]?.scene?.settings?.coverDataUrl?.trim()
  if (boardCover) return boardCover
  const sceneCover = item.scene?.settings?.coverDataUrl?.trim()
  if (sceneCover) return sceneCover
  return ""
}

function EmptyBoardGlyph() {
  return (
    <div className="project-preview-empty-v2" aria-hidden="true">
      <div className="project-empty-stack" />
    </div>
  )
}

function ProjectCard({ item, pending, onAction }: {
  item: Project
  pending: boolean
  onAction: WorkspaceProps["onAction"]
}) {
  const url = editorUrl(item.id)
  const coverSrc = resolveProjectCoverSrc(item)
  const isPublished = Boolean(item.publishedSlug)
  const isPinned = Boolean(item.pinnedAt)

  return (
    <Card className={cn("project-card project-card-v2 group", isPinned && "is-pinned")}>
      <div className="project-card-head-v2">
        <a href={url} className="project-title flex min-w-0 items-center gap-1.5" title={item.name}>
          {isPinned && <Pin className="size-3 shrink-0 text-primary" aria-label="已置顶" />}
          <span className="truncate">{item.name}</span>
        </a>
        <div className="project-card-head-actions">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`删除 ${item.name}`}
            title="删除"
            className="text-muted-foreground hover:text-destructive"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onAction({ kind: "delete", project: item })
            }}
          >
            <Trash2 />
          </Button>
          <ItemMenu item={item} pending={pending} onAction={onAction} />
        </div>
      </div>

      <CardContent className="project-card-visual px-3 pb-0">
        <div className="project-preview project-preview-v2">
          {coverSrc ? (
            <img
              src={coverSrc}
              alt={item.name}
              loading="lazy"
              className="h-full w-full object-cover"
            />
          ) : (
            <EmptyBoardGlyph />
          )}
          {isPublished && (
            <Badge variant="default" className="project-state rounded-[3px] text-[10px]">
              <Globe2 />已发布
            </Badge>
          )}
          <div className="project-preview-open project-preview-overlay-v2">
            {isPublished && item.publishedSlug ? (
              <>
                <Button size="xs" variant="secondary" asChild>
                  <a href={publishedUrl(item.publishedSlug)} target="_blank" rel="noopener noreferrer">
                    <Maximize2 data-icon="inline-start" />全屏查看
                  </a>
                </Button>
                <Button size="xs" variant="default" asChild>
                  <a href={url}>
                    <Pencil data-icon="inline-start" />进入编辑
                  </a>
                </Button>
              </>
            ) : (
              <a href={url} className="inline-flex items-center gap-1.5 text-sm text-foreground">
                <Pencil className="size-3.5" aria-hidden="true" />进入编辑
              </a>
            )}
          </div>
        </div>
      </CardContent>

      <CardFooter className="project-card-footer project-card-footer-v2">
        <div className="project-tags">
          {item.tags.slice(0, 2).map((tag) => (
            <Badge key={tag} title={tag} variant="outline" className="rounded-[3px] text-[11px]">
              {tag}
            </Badge>
          ))}
          {item.tags.length > 2 && (
            <Badge variant="outline" className="rounded-[3px] text-[11px]">
              +{item.tags.length - 2}
            </Badge>
          )}
          <Button
            variant="ghost"
            size={item.tags.length ? "icon-xs" : "xs"}
            type="button"
            aria-label={`编辑 ${item.name} 的标签`}
            title="编辑标签"
            disabled={pending}
            onClick={() => onAction({ kind: "tags", project: item })}
          >
            <Tag data-icon="inline-start" />
            {!item.tags.length && "添加标签"}
          </Button>
        </div>
        <Button
          variant={isPublished ? "default" : "ghost"}
          size="sm"
          type="button"
          disabled={pending}
          className={cn(
            "project-publish-btn text-xs",
            isPublished ? "is-published" : "text-muted-foreground hover:text-primary",
          )}
          aria-label={`发布 ${item.name}`}
          onClick={() => onAction({ kind: "publish", project: item })}
        >
          <Send data-icon="inline-start" />发布
        </Button>
      </CardFooter>
    </Card>
  )
}

function TrashCard({ item, pending, onAction }: {
  item: Project
  pending: boolean
  onAction: WorkspaceProps["onAction"]
}) {
  const coverSrc = resolveProjectCoverSrc(item)
  const deletedDate = item.deletedAt ? new Date(item.deletedAt) : new Date(item.updatedAt)
  return (
    <Card className="project-card">
      <CardContent className="project-card-visual">
        <div className="project-preview">
          {coverSrc ? (
            <img src={coverSrc} alt={item.name} loading="lazy" className="h-full w-full object-cover" />
          ) : (
            <div className="project-preview-empty">
              {item.kind === "folder" ? <Folder /> : <Box />}
            </div>
          )}
        </div>
        <Badge variant="secondary" className="project-state rounded-[3px]">
          {item.kind === "folder" ? "文件夹" : "已删除"}
        </Badge>
      </CardContent>
      <CardHeader>
        <CardTitle className="min-w-0 text-sm font-medium">
          <span className="project-title" title={item.name}>{item.name}</span>
        </CardTitle>
        <CardDescription className="text-xs">
          <time dateTime={deletedDate.toISOString()}>{timeFormat.format(deletedDate)} 删除</time>
        </CardDescription>
      </CardHeader>
      <CardFooter className="project-card-footer justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending}
          onClick={() => onAction({ kind: "restore", project: item })}
        >
          <RotateCcw data-icon="inline-start" />
          恢复
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={pending}
          onClick={() => onAction({ kind: "purge", project: item })}
        >
          <Trash2 data-icon="inline-start" />
          删除
        </Button>
      </CardFooter>
    </Card>
  )
}

const sorts = {
  newest: "时间倒序",
  oldest: "时间正序",
  name: "按名称",
}
type Sort = keyof typeof sorts

function matches(item: Project, value: string) {
  return [item.name, ...item.tags].some((part) => part.toLocaleLowerCase().includes(value))
}

export function Workspace({
  view,
  onViewChange,
  items,
  trashItems,
  templates,
  folderId,
  error,
  pending,
  onReload,
  onAction,
  onCloneTemplate,
}: WorkspaceProps) {
  const [search, setSearch] = useState("")
  const [sort, setSort] = useState<Sort>("newest")
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [clientDialogOpen, setClientDialogOpen] = useState(false)
  const [plazaCategory, setPlazaCategory] = useState<"all" | ProjectTemplateCategory>("all")
  const [plazaIndustry, setPlazaIndustry] = useState<PlazaIndustryFilter>("all")
  const [detailTemplate, setDetailTemplate] = useState<ProjectTemplate | null>(null)
  const [cloningId, setCloningId] = useState<string | null>(null)
  const [starterBusy, setStarterBusy] = useState(false)
  const [authSession, setAuthSession] = useState<AuthSessionWireResult | null>(null)
  const [authDialogOpen, setAuthDialogOpen] = useState(false)

  useEffect(() => {
    initWorkbenchTheme()
  }, [])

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

  const effectiveView: WorkspaceView | "settings" = settingsOpen ? "settings" : view
  const folders = new Map((items ?? []).filter((item) => item.kind === "folder").map((item) => [item.id, item]))
  const trail = folderTrail(folders, folderId)
  const rootFolders = [...folders.values()]
    .filter((folder) => folder.folderId === null)
    .sort((left, right) => left.name.localeCompare(right.name, "zh-CN"))
  const invalidFolder = Boolean(effectiveView === "projects" && items && folderId && !folders.has(folderId))
  const name = trail.at(-1)?.name ?? "我的项目"
  const query = search.trim().toLocaleLowerCase()
  const direct = (items ?? []).filter((item) => item.folderId === folderId)
  const folderCount = direct.filter((item) => item.kind === "folder").length
  const visible = direct.filter((item) => matches(item, query)).sort((left, right) => {
    const leftPinned = left.pinnedAt ? new Date(left.pinnedAt).valueOf() : 0
    const rightPinned = right.pinnedAt ? new Date(right.pinnedAt).valueOf() : 0
    if (leftPinned !== rightPinned) return rightPinned - leftPinned
    if (sort === "name") return left.name.localeCompare(right.name, "zh-CN")
    const delta = new Date(right.updatedAt).valueOf() - new Date(left.updatedAt).valueOf()
    return sort === "oldest" ? -delta : delta
  })
  const visibleFolders = visible.filter((item) => item.kind === "folder")
  const visibleProjects = visible.filter((item) => item.kind === "project")
  const visibleTrash = (trashItems ?? [])
    .filter((item) => matches(item, query))
    .sort((left, right) => {
      const delta =
        new Date(right.deletedAt ?? right.updatedAt).valueOf() -
        new Date(left.deletedAt ?? left.updatedAt).valueOf()
      return sort === "oldest" ? -delta : delta
    })

  const visibleTemplates = (templates ?? []).filter((tpl) => {
    if (plazaCategory !== "all" && tpl.category !== plazaCategory) return false
    if (plazaIndustry !== "all" && !getTemplateIndustryTags(tpl).includes(plazaIndustry)) return false
    if (!query) return true
    return (
      tpl.name.toLocaleLowerCase().includes(query) ||
      tpl.description.toLocaleLowerCase().includes(query) ||
      templateCategoryLabels[tpl.category].toLocaleLowerCase().includes(query) ||
      getTemplateIndustryTags(tpl).some((tag) => tag.toLocaleLowerCase().includes(query))
    )
  })

  const childCounts = new Map<string, number>()
  for (const item of items ?? []) {
    if (item.folderId) childCounts.set(item.folderId, (childCounts.get(item.folderId) ?? 0) + 1)
  }

  async function handleClone(tpl: ProjectTemplate) {
    if (!onCloneTemplate || cloningId) return
    setCloningId(tpl.id)
    try {
      await onCloneTemplate(tpl)
      setDetailTemplate(null)
    } finally {
      setCloningId(null)
    }
  }

  async function handleLaunchStarterExample() {
    if (!onCloneTemplate) {
      onAction({ kind: "project" })
      return
    }
    if (starterBusy) return
    setStarterBusy(true)
    try {
      const catalog = templates?.length ? templates : await projectsApi.templates()
      const starter =
        catalog.find((tpl) => tpl.id === "starter-onboarding-tutorial") ??
        catalog.find((tpl) => tpl.id === "basic-dashboard") ??
        catalog.find((tpl) => tpl.id === "blank") ??
        catalog[0]
      if (starter) {
        await onCloneTemplate(starter)
      } else {
        onAction({ kind: "project" })
      }
    } catch {
      onAction({ kind: "project" })
    } finally {
      setStarterBusy(false)
    }
  }

  function switchPrimaryView(nextView: WorkspaceView) {
    setSettingsOpen(false)
    onViewChange(nextView)
  }

  return (
    <div className="workspace">
      <aside className="workspace-sidebar flex flex-col">
        <a className="brand" href="/" onClick={(e) => {
          if (effectiveView !== "projects" || folderId) {
            e.preventDefault()
            switchPrimaryView("projects")
          }
        }}>
          <span className="brand-mark"><Box aria-hidden="true" /></span>
          <span>数孪工作台</span>
        </a>
        <nav className="workspace-nav flex-1" aria-label="工作台">
          <button
            type="button"
            className="workspace-nav-link w-full text-left"
            aria-current={effectiveView === "projects" && !folderId ? "page" : undefined}
            onClick={() => switchPrimaryView("projects")}
          >
            <LayoutGrid aria-hidden="true" />我的项目
          </button>
          <button
            type="button"
            className="workspace-nav-link w-full text-left"
            aria-current={effectiveView === "trash" ? "page" : undefined}
            onClick={() => switchPrimaryView("trash")}
          >
            <Trash2 aria-hidden="true" />回收站
          </button>
          <div className="my-2 border-t border-border/80" />
          <button
            type="button"
            className="workspace-nav-link w-full text-left"
            aria-current={effectiveView === "plaza" ? "page" : undefined}
            onClick={() => switchPrimaryView("plaza")}
          >
            <Sparkles aria-hidden="true" />素材广场
          </button>
          <button
            type="button"
            className="workspace-nav-link w-full text-left"
            aria-current={effectiveView === "assets" ? "page" : undefined}
            onClick={() => switchPrimaryView("assets")}
          >
            <Layers aria-hidden="true" />我的资产
          </button>
          <button
            type="button"
            className="workspace-nav-link w-full text-left"
            aria-current={effectiveView === "settings" ? "page" : undefined}
            onClick={() => setSettingsOpen(true)}
          >
            <Settings aria-hidden="true" />设置中心
          </button>
          {effectiveView === "projects" && rootFolders.length > 0 && (
            <div className="workspace-nav-folders">
              <p>文件夹</p>
              <ul>
                {rootFolders.map((folder) => (
                  <li key={folder.id}>
                    <a className="workspace-nav-link" href={folderUrl(folder.id)} title={folder.name}
                      aria-current={folderId === folder.id ? "page" : trail[0]?.id === folder.id ? "location" : undefined}>
                      <Folder aria-hidden="true" /><span>{folder.name}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </nav>

        <div className="mt-auto border-t border-border px-2.5 pt-2.5 pb-3">
          <ul className="grid grid-cols-2 gap-x-1 gap-y-0.5">
            {supportLinks.map(({ label, href, icon: Icon }) => (
              <li key={label}>
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1 rounded px-1.5 py-1.5 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{label}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </aside>
      <div className="workspace-shell">
        <header className="workspace-topbar">
          <InputGroup className="workspace-topbar-search">
            <InputGroupInput
              type="search"
              aria-label="搜索模板"
              placeholder="输入关键词搜索模板"
              value={search}
              onChange={(event) => {
                const next = event.target.value
                setSearch(next)
                if (next.trim() && effectiveView !== "plaza") {
                  switchPrimaryView("plaza")
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && effectiveView !== "plaza") {
                  switchPrimaryView("plaza")
                }
              }}
            />
            <InputGroupAddon>
              <Search aria-hidden="true" />
            </InputGroupAddon>
            {search && (
              <InputGroupAddon align="inline-end">
                <InputGroupButton type="button" size="xs" onClick={() => setSearch("")}>
                  清除
                </InputGroupButton>
              </InputGroupAddon>
            )}
          </InputGroup>
          <div className="ml-auto flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-8 text-xs"
              onClick={() => setClientDialogOpen(true)}
            >
              <Download data-icon="inline-start" aria-hidden="true" />
              下载客户端
            </Button>
            {authSession?.authenticated ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="sm" className="h-8 gap-1.5 text-xs">
                    <User className="size-3.5" aria-hidden="true" />
                    <span className="max-w-32 truncate">
                      {authSession.displayName ?? authSession.username}
                    </span>
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-40">
                  <DropdownMenuGroup>
                    <DropdownMenuItem onSelect={() => setSettingsOpen(true)}>
                      <Settings />设置中心
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      variant="destructive"
                      onSelect={() => {
                        void authApi.logout().finally(() => {
                          emitAuthChanged()
                        })
                      }}
                    >
                      <LogOut />退出登录
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-xs"
                onClick={() => setAuthDialogOpen(true)}
              >
                <User data-icon="inline-start" aria-hidden="true" />
                登录 / 注册账号
              </Button>
            )}
          </div>
        </header>
        <main className="workspace-main">
        {effectiveView === "projects" && trail.length > 0 && (
          <nav className="breadcrumbs" aria-label="当前位置">
            <a href="/">我的项目</a>
            {trail.map((entry, index) => (
              <span key={entry.id}><ChevronRight aria-hidden="true" />
                {index === trail.length - 1 ? <span aria-current="page">{entry.name}</span> : <a href={folderUrl(entry.id)}>{entry.name}</a>}
              </span>
            ))}
          </nav>
        )}

        {effectiveView === "projects" && !invalidFolder && (
          <QuickStartGuide
            pending={pending}
            starterBusy={starterBusy}
            onOpenCreateProject={() => onAction({ kind: "project" })}
            onOpenPlaza={() => switchPrimaryView("plaza")}
            onLaunchStarterExample={() => { void handleLaunchStarterExample() }}
          />
        )}

        {effectiveView === "projects" && (
          <div className="workspace-actions">
            <Button size="lg" disabled={pending || !items || invalidFolder} onClick={() => onAction({ kind: "project" })}>
              <Plus data-icon="inline-start" />新建项目
            </Button>
            <Button variant="outline" size="lg" disabled={pending || !items || invalidFolder} onClick={() => onAction({ kind: "folder" })}>
              <FolderPlus data-icon="inline-start" />新建文件夹
            </Button>
            <Button variant="outline" size="lg" disabled={pending || !items || invalidFolder} onClick={() => onAction({ kind: "import-dtpj" })}>
              <FileUp data-icon="inline-start" />导入
            </Button>
          </div>
        )}

        {effectiveView === "trash" && (
          <div className="workspace-actions">
            <Button
              variant="destructive"
              size="lg"
              disabled={pending || !trashItems || trashItems.length === 0}
              onClick={() => onAction({ kind: "empty-trash" })}
            >
              <Trash2 data-icon="inline-start" />清空
            </Button>
          </div>
        )}

        {error && effectiveView !== "settings" && (
          <Alert variant="destructive" className="mb-5">
            <CircleAlert /><AlertTitle>{items ? "操作失败" : "无法加载工作台"}</AlertTitle>
            <AlertDescription>{error}{!items && <Button type="button" variant="outline" size="sm" onClick={onReload}>重试</Button>}</AlertDescription>
          </Alert>
        )}

        {effectiveView === "settings" ? (
          <WorkspaceSettingsView />
        ) : effectiveView === "trash" ? (
          <>
            <header className="workspace-toolbar">
              <div className="workspace-heading">
                <h1>回收站</h1>
                {trashItems && <p>{trashItems.length} 个已删除条目</p>}
              </div>
              <div className="workspace-filters">
                <Select value={sort} onValueChange={(value: Sort) => setSort(value)}>
                  <SelectTrigger aria-label="项目排序">
                    <ArrowDownWideNarrow aria-hidden="true" /><SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      {Object.entries(sorts).map(([key, label]) => <SelectItem value={key} key={key}>{label}</SelectItem>)}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <InputGroup className="workspace-search">
                  <InputGroupInput type="search" aria-label="搜索项目" placeholder="搜索项目或标签"
                    value={search} onChange={(event) => setSearch(event.target.value)} />
                  <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
                  {search && (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton type="button" size="xs" onClick={() => setSearch("")}>清除</InputGroupButton>
                    </InputGroupAddon>
                  )}
                </InputGroup>
              </div>
            </header>

            {!trashItems && !error && <WorkspaceGridSkeleton />}

            {visibleTrash.length > 0 && (
              <section className="workspace-section" aria-labelledby="trash-section">
                <h2 id="trash-section">已删除项目</h2>
                <div className="workspace-grid">
                  {visibleTrash.map((item) => (
                    <TrashCard key={item.id} item={item} pending={pending} onAction={onAction} />
                  ))}
                </div>
              </section>
            )}

            {trashItems && !visibleTrash.length && (
              <Empty className="workspace-empty">
                <EmptyHeader>
                  <EmptyMedia variant="icon">{query ? <Search /> : <Trash2 />}</EmptyMedia>
                  <EmptyTitle>{query ? "没有匹配结果" : "回收站为空"}</EmptyTitle>
                  <EmptyDescription>{query ? "试试其他项目名称。" : "删除的项目与文件夹会暂存在这里，支持随时恢复或永久删除。"}</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}
          </>
        ) : effectiveView === "assets" ? (
          <WorkspaceAssetsView />
        ) : effectiveView === "plaza" ? (
          <>
            <header className="workspace-toolbar">
              <div className="workspace-heading">
                <h1>素材广场</h1>
                {templates && <p>{templates.length} 个精选模板与场景套件</p>}
              </div>
              <div className="workspace-filters">
                <InputGroup className="workspace-search">
                  <InputGroupInput type="search" aria-label="搜索项目" placeholder="搜索模板名称或行业类型"
                    value={search} onChange={(event) => setSearch(event.target.value)} />
                  <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
                  {search && (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton type="button" size="xs" onClick={() => setSearch("")}>清除</InputGroupButton>
                    </InputGroupAddon>
                  )}
                </InputGroup>
              </div>
            </header>

            <fieldset className="m-0 mb-3 flex flex-wrap gap-2 border-0 p-0" aria-label="模板主分类">
              {plazaCategories.map(({ key, label, icon: Icon }) => (
                <Button
                  key={key}
                  type="button"
                  size="sm"
                  variant={plazaCategory === key ? "default" : "outline"}
                  onClick={() => setPlazaCategory(key)}
                >
                  <Icon data-icon="inline-start" aria-hidden="true" />
                  {label}
                </Button>
              ))}
            </fieldset>

            <fieldset className="m-0 mb-4 flex flex-wrap items-center gap-1.5 border-0 p-0" aria-label="行业与特性筛选">
              <span className="mr-1 text-xs text-muted-foreground">行业标签：</span>
              {PLAZA_INDUSTRY_FILTERS.map(({ key, label }) => (
                <Button
                  key={key}
                  type="button"
                  size="xs"
                  variant={plazaIndustry === key ? "secondary" : "ghost"}
                  onClick={() => setPlazaIndustry(key)}
                >
                  {label}
                </Button>
              ))}
            </fieldset>

            {!templates && !error && <WorkspaceGridSkeleton />}

            {visibleTemplates.length > 0 && (
              <section className="workspace-section" aria-labelledby="plaza-section">
                <h2 id="plaza-section">精选模板库（{visibleTemplates.length}）</h2>
                <div className="workspace-grid">
                  {visibleTemplates.map((tpl) => {
                    const hasScene =
                      (tpl.scene.cuboids?.length ?? 0) > 0 || (tpl.scene.nodes?.length ?? 0) > 0
                    const sizeKb = formatTemplateBytes(tpl.dtpjByteLength)
                    const industryTags = getTemplateIndustryTags(tpl)
                    return (
                      <Card key={tpl.id} className="project-card">
                        <CardContent className="project-card-visual">
                          <button
                            type="button"
                            className="project-preview w-full text-left"
                            aria-label={`查看 ${tpl.name} 详情`}
                            onClick={() => setDetailTemplate(tpl)}
                          >
                            {hasScene ? (
                              <SceneCanvas scene={tpl.scene} decorative />
                            ) : (
                              <div className="project-preview-empty"><Box /></div>
                            )}
                            <span className="project-preview-open"><Eye />查看详情</span>
                          </button>
                          <Badge variant="secondary" className="project-state rounded-[3px]">
                            {templateCategoryLabels[tpl.category]}
                          </Badge>
                        </CardContent>
                        <CardHeader>
                          <CardTitle className="min-w-0 text-sm font-medium">
                            <button
                              type="button"
                              className="project-title w-full text-left"
                              title={tpl.name}
                              onClick={() => setDetailTemplate(tpl)}
                            >
                              {tpl.name}
                            </button>
                          </CardTitle>
                          <CardDescription className="line-clamp-2 text-xs">
                            {tpl.description}
                          </CardDescription>
                        </CardHeader>
                        <CardFooter className="project-card-footer">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="text-[11px] text-muted-foreground">大小 {sizeKb}</span>
                            {industryTags[0] && (
                              <Badge variant="outline" className="rounded-[3px] text-[10px]">
                                {industryTags[0]}
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => setDetailTemplate(tpl)}
                            >
                              详情
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              disabled={pending || cloningId === tpl.id}
                              onClick={() => void handleClone(tpl)}
                            >
                              <Plus data-icon="inline-start" />
                              {cloningId === tpl.id ? "创建中..." : "使用模板"}
                            </Button>
                          </div>
                        </CardFooter>
                      </Card>
                    )
                  })}
                </div>
              </section>
            )}

            {templates && !visibleTemplates.length && (
              <Empty className="workspace-empty">
                <EmptyHeader>
                  <EmptyMedia variant="icon"><Search /></EmptyMedia>
                  <EmptyTitle>没有匹配的模板</EmptyTitle>
                  <EmptyDescription>尝试切换分类、行业标签或更换搜索关键词。</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      setPlazaCategory("all")
                      setPlazaIndustry("all")
                      setSearch("")
                    }}
                  >
                    重置筛选条件
                  </Button>
                </EmptyContent>
              </Empty>
            )}
          </>
        ) : invalidFolder ? (
          <Empty>
            <EmptyHeader><EmptyMedia variant="icon"><Folder /></EmptyMedia><EmptyTitle><h1>文件夹不存在</h1></EmptyTitle></EmptyHeader>
            <EmptyContent><Button asChild variant="outline"><a href="/">返回我的项目</a></Button></EmptyContent>
          </Empty>
        ) : (
          <>
            <header className="workspace-toolbar">
              <div className="workspace-heading">
                <h1>{name}</h1>
                {items && (
                  <p>{direct.length - folderCount} 个项目<span aria-hidden="true">·</span>{folderCount} 个文件夹</p>
                )}
              </div>
              <div className="workspace-filters">
                <Select value={sort} onValueChange={(value: Sort) => setSort(value)}>
                  <SelectTrigger aria-label="项目排序">
                    <ArrowDownWideNarrow aria-hidden="true" /><SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      {Object.entries(sorts).map(([key, label]) => <SelectItem value={key} key={key}>{label}</SelectItem>)}
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <InputGroup className="workspace-search">
                  <InputGroupInput type="search" aria-label="搜索项目" placeholder="搜索项目、文件夹或标签"
                    value={search} onChange={(event) => setSearch(event.target.value)} />
                  <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
                  {search && (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton type="button" size="xs" onClick={() => setSearch("")}>清除</InputGroupButton>
                    </InputGroupAddon>
                  )}
                </InputGroup>
              </div>
            </header>

            {!items && !error && <WorkspaceGridSkeleton />}

            {visibleFolders.length > 0 && (
              <section className="workspace-section" aria-labelledby="folder-section">
                <h2 id="folder-section">文件夹</h2>
                <div className="workspace-grid">
                  {visibleFolders.map((item) => (
                    <div className="folder-card" key={item.id}>
                      <a href={folderUrl(item.id)} className="folder-link">
                        <span className="folder-icon"><Folder aria-hidden="true" /></span>
                        <span className="folder-details">
                          <span className="flex items-center gap-1" title={item.name}>
                            {item.pinnedAt && (
                              <Pin className="size-3 shrink-0 text-primary" aria-label="已置顶" />
                            )}
                            <span className="truncate">{item.name}</span>
                          </span>
                          <small>{childCounts.get(item.id) ?? 0} 个条目</small>
                        </span>
                      </a>
                      <ItemMenu item={item} pending={pending} onAction={onAction} />
                    </div>
                  ))}
                </div>
              </section>
            )}

            {visibleProjects.length > 0 && (
              <section className="workspace-section" aria-labelledby="project-section">
                <h2 id="project-section">项目</h2>
                <div className="workspace-grid">
                  {visibleProjects.map((item) => <ProjectCard key={item.id} item={item} pending={pending} onAction={onAction} />)}
                </div>
              </section>
            )}

            {items && !visible.length && (
              <Empty className="workspace-empty">
                <EmptyHeader>
                  <EmptyMedia variant="icon">{query ? <Search /> : <FolderOpen />}</EmptyMedia>
                  <EmptyTitle>{query ? "没有匹配结果" : "这里还是空的"}</EmptyTitle>
                  <EmptyDescription>{query ? "试试其他项目名称或标签。" : "新建项目，从空白画布或示例模板开始。"}</EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  {query ? <Button variant="outline" onClick={() => setSearch("")}>清除搜索</Button>
                    : <Button onClick={() => onAction({ kind: "project" })}><Plus data-icon="inline-start" />新建项目</Button>}
                </EmptyContent>
              </Empty>
            )}
          </>
        )}
      </main>
      </div>

      <ClientDownloadDialog open={clientDialogOpen} onOpenChange={setClientDialogOpen} />

      <Dialog open={detailTemplate !== null} onOpenChange={(open) => { if (!open) setDetailTemplate(null) }}>
        <DialogContent className="w-[580px] max-w-[calc(100%-2rem)] gap-0 overflow-hidden p-0 sm:max-w-[580px]">
          {detailTemplate && (
            <>
              <DialogHeader className="gap-1 border-b border-border px-5 py-4 pr-11">
                <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
                  <Sparkles className="size-4 text-primary" aria-hidden="true" />
                  {detailTemplate.name}
                </DialogTitle>
                <DialogDescription className="flex flex-wrap items-center gap-2 text-xs">
                  <Badge variant="secondary" className="rounded-[3px] text-[10px]">
                    {templateCategoryLabels[detailTemplate.category]}
                  </Badge>
                  <span>大小：{formatTemplateBytes(detailTemplate.dtpjByteLength)}</span>
                  <span>
                    分辨率：{detailTemplate.scene.settings?.widthPx ?? 1920} ×{" "}
                    {detailTemplate.scene.settings?.heightPx ?? 1080}
                  </span>
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-3 px-5 py-4 text-xs">
                <div className="aspect-video overflow-hidden rounded border border-border bg-[#16181c]">
                  {(detailTemplate.scene.cuboids?.length ?? 0) > 0 || (detailTemplate.scene.nodes?.length ?? 0) > 0 ? (
                    <SceneCanvas scene={detailTemplate.scene} decorative />
                  ) : (
                    <div className="project-preview-empty"><Box /></div>
                  )}
                </div>
                <p className="leading-relaxed text-muted-foreground">{detailTemplate.description}</p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-muted-foreground">适用行业：</span>
                  {getTemplateIndustryTags(detailTemplate).length > 0 ? (
                    getTemplateIndustryTags(detailTemplate).map((tag) => (
                      <Badge key={tag} variant="outline" className="rounded-[3px] text-[10px]">
                        {tag}
                      </Badge>
                    ))
                  ) : (
                    <Badge variant="outline" className="rounded-[3px] text-[10px]">通用模板</Badge>
                  )}
                </div>
              </div>
              <DialogFooter className="m-0 mx-0 mb-0 rounded-none border-t border-border bg-muted/50 px-5 py-3">
                <Button type="button" variant="outline" size="sm" onClick={() => setDetailTemplate(null)}>
                  关闭
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={pending || cloningId === detailTemplate.id}
                  onClick={() => void handleClone(detailTemplate)}
                >
                  <Plus data-icon="inline-start" aria-hidden="true" />
                  {cloningId === detailTemplate.id ? "创建中..." : "一键套用模板"}
                </Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      <AuthAccountDialog
        open={authDialogOpen}
        onOpenChange={setAuthDialogOpen}
        onAuthenticated={(session) => setAuthSession(session)}
      />
    </div>
  )
}
