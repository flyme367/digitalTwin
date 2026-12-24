import { useEffect, useRef, useState } from "react"
import {
  Activity, ArrowDownWideNarrow, BarChart3, Box, ChevronDown, ChevronRight, CircleAlert,
  Clock, CopyPlus, Database, Ellipsis, EllipsisVertical, Eye, FileDown, FileUp, Folder,
  FolderOpen, FolderPlus, Globe2, Layers, LayoutGrid, LayoutPanelTop, List, LogOut,
  Maximize2, Pencil, Pin, Plus, Replace, RotateCcw, Search, Send, Settings,
  Sparkles, Trash2, User,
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
import { Kbd } from "@/components/ui/kbd"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { AuthAccountDialog } from "@/components/AuthAccountDialog"
import { WorkspaceGridSkeleton } from "@/components/EditorSkeletons"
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

function formatRelativeUpdated(iso: string): string {
  const ts = new Date(iso).valueOf()
  if (!Number.isFinite(ts)) return ""
  const diffMin = Math.floor((Date.now() - ts) / 60_000)
  if (diffMin >= 0 && diffMin < 1) return "刚刚"
  if (diffMin >= 1 && diffMin < 60) return `${diffMin} 分钟前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr >= 1 && diffHr < 24) return `${diffHr} 小时前`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay >= 1 && diffDay < 7) return `${diffDay} 天前`
  return timeFormat.format(new Date(ts))
}

function EmptyBoardGlyph({ published = false }: { published?: boolean }) {
  return (
    <div className={cn("project-preview-empty-v2", published && "is-live-tint")} aria-hidden="true">
      <svg viewBox="0 0 112 68" fill="none">
        <rect x="6" y="6" width="100" height="56" rx="5" stroke="currentColor" strokeWidth="1.2" fill="currentColor" fillOpacity="0.06" />
        <line x1="6" y1="18" x2="106" y2="18" stroke="currentColor" strokeWidth="1" opacity="0.55" />
        <circle cx="14" cy="12" r="1.6" fill="currentColor" opacity="0.65" />
        <circle cx="21" cy="12" r="1.6" fill="currentColor" opacity="0.45" />
        <circle cx="28" cy="12" r="1.6" fill="currentColor" opacity="0.3" />
        <rect x="14" y="25" width="24" height="29" rx="2.5" stroke="currentColor" strokeWidth="1" fill="currentColor" fillOpacity="0.08" opacity="0.8" />
        <rect x="44" y="25" width="54" height="17" rx="2.5" stroke="currentColor" strokeWidth="1" fill="currentColor" fillOpacity="0.1" opacity="0.9" />
        <rect x="44" y="47" width="24" height="7" rx="2" fill="currentColor" fillOpacity="0.16" />
        <rect x="74" y="47" width="24" height="7" rx="2" fill="currentColor" fillOpacity="0.12" />
      </svg>
    </div>
  )
}

function BrandGlyph() {
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3.2 4.5 7.4v9.2L12 20.8l7.5-4.2V7.4L12 3.2Z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M4.5 7.4 12 11.6l7.5-4.2M12 11.6v9.2" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" opacity="0.88" />
      <circle cx="12" cy="11.6" r="1.8" fill="currentColor" />
    </svg>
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
  const updatedLabel = formatRelativeUpdated(item.updatedAt)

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
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label={`导出 ${item.name}`}
            title="导出项目 (.dtpj)"
            className="text-muted-foreground hover:text-foreground"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onAction({ kind: "export-dtpj", project: item })
            }}
          >
            <FileDown />
          </Button>
          <ItemMenu item={item} pending={pending} onAction={onAction} />
        </div>
      </div>

      <CardContent className="p-0">
        <div className="project-preview project-preview-v2">
          {coverSrc ? (
            <img
              src={coverSrc}
              alt={item.name}
              loading="lazy"
              className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            />
          ) : (
            <EmptyBoardGlyph published={isPublished} />
          )}
          {isPublished && (
            <Badge variant="outline" className="project-state project-badge-live rounded-full px-2 text-[10px] font-medium">
              <span className="project-badge-live-dot" aria-hidden="true" />
              已发布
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
              <Button size="sm" variant="default" asChild>
                <a href={url}>
                  <Pencil data-icon="inline-start" />进入编辑
                </a>
              </Button>
            )}
          </div>
        </div>
      </CardContent>

      <div className="project-card-meta-row">
        <span className="inline-flex min-w-0 items-center gap-1 tabular-nums">
          <Clock className="size-3 shrink-0 opacity-70" aria-hidden="true" />
          <span className="truncate">{updatedLabel || "未记录"}</span>
        </span>
        <span className="shrink-0 text-[10px] uppercase tracking-wider opacity-65">
          {isPublished ? "LIVE" : "DRAFT"}
        </span>
      </div>

      <CardFooter className="project-card-footer project-card-footer-v2">
        <div className="project-tags">
          {item.tags.slice(0, 2).map((tag) => (
            <Badge key={tag} title={tag} variant="outline" className="h-5 rounded px-1.5 text-[10px] font-normal">
              {tag}
            </Badge>
          ))}
          {item.tags.length > 2 && (
            <Badge variant="outline" className="h-5 rounded px-1.5 text-[10px] font-normal">
              +{item.tags.length - 2}
            </Badge>
          )}
          <Button
            variant="ghost"
            size={item.tags.length ? "icon-xs" : "xs"}
            type="button"
            aria-label={`编辑 ${item.name} 的标签`}
            title="编辑标签"
            className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
            disabled={pending}
            onClick={() => onAction({ kind: "tags", project: item })}
          >
            <Plus data-icon="inline-start" />
            {!item.tags.length && "添加标签"}
          </Button>
        </div>
        <Button
          variant={isPublished ? "default" : "outline"}
          size="xs"
          type="button"
          disabled={pending}
          className={cn(
            "project-publish-btn text-[11px] font-medium",
            isPublished ? "is-published" : "border-[var(--card-border)] bg-transparent hover:border-primary/60 hover:text-primary",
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

function ProjectListRow({ item, pending, onAction }: {
  item: Project
  pending: boolean
  onAction: WorkspaceProps["onAction"]
}) {
  const url = editorUrl(item.id)
  const coverSrc = resolveProjectCoverSrc(item)
  const isPublished = Boolean(item.publishedSlug)
  const isPinned = Boolean(item.pinnedAt)
  const updatedLabel = formatRelativeUpdated(item.updatedAt)

  return (
    <div className={cn("project-list-row group", isPinned && "bg-primary/[0.03]")}>
      <a href={url} className="relative aspect-video w-full overflow-hidden rounded border border-[var(--card-border)] bg-[var(--preview-empty-bg)]">
        {coverSrc ? (
          <img src={coverSrc} alt={item.name} loading="lazy" className="size-full object-cover" />
        ) : (
          <EmptyBoardGlyph published={isPublished} />
        )}
      </a>

      <div className="flex min-w-0 flex-col gap-0.5">
        <a href={url} className="project-title flex items-center gap-1.5 text-[13.5px] font-medium" title={item.name}>
          {isPinned && <Pin className="size-3 shrink-0 text-primary" aria-label="已置顶" />}
          <span className="truncate">{item.name}</span>
        </a>
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground tabular-nums">
          <Clock className="size-3 opacity-70" aria-hidden="true" />
          <span>{updatedLabel || "未记录"}</span>
        </div>
      </div>

      <div className="project-tags hidden md:flex">
        {item.tags.slice(0, 3).map((tag) => (
          <Badge key={tag} title={tag} variant="outline" className="h-5 rounded px-1.5 text-[10px] font-normal">
            {tag}
          </Badge>
        ))}
        <Button
          variant="ghost"
          size={item.tags.length ? "icon-xs" : "xs"}
          type="button"
          aria-label={`编辑 ${item.name} 的标签`}
          className="h-5 px-1.5 text-[11px] font-normal text-muted-foreground hover:text-foreground"
          disabled={pending}
          onClick={() => onAction({ kind: "tags", project: item })}
        >
          <Plus data-icon="inline-start" />
          {!item.tags.length && "添加标签"}
        </Button>
      </div>

      <div>
        {isPublished ? (
          <Badge variant="outline" className="project-badge-live rounded-full px-2 text-[10px] font-medium">
            <span className="project-badge-live-dot" aria-hidden="true" />
            已发布
          </Badge>
        ) : (
          <Badge variant="secondary" className="rounded-full px-2 text-[10px] font-normal text-muted-foreground">
            草稿
          </Badge>
        )}
      </div>

      <div className="flex items-center gap-1.5">
        <Button
          variant={isPublished ? "default" : "outline"}
          size="xs"
          type="button"
          disabled={pending}
          className={cn("project-publish-btn text-[11px]", isPublished && "is-published")}
          aria-label={`发布 ${item.name}`}
          onClick={() => onAction({ kind: "publish", project: item })}
        >
          <Send data-icon="inline-start" />发布
        </Button>
      </div>

      <div className="flex items-center justify-end gap-1">
        {isPublished && item.publishedSlug && (
          <Button size="icon-xs" variant="ghost" title="全屏查看" asChild>
            <a href={publishedUrl(item.publishedSlug)} target="_blank" rel="noopener noreferrer" aria-label={`全屏查看 ${item.name}`}>
              <Maximize2 />
            </a>
          </Button>
        )}
        <Button size="icon-xs" variant="ghost" title="进入编辑" asChild>
          <a href={url} aria-label={`进入编辑 ${item.name}`}>
            <Pencil />
          </a>
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title="导出项目 (.dtpj)"
          aria-label={`导出 ${item.name}`}
          disabled={pending}
          onClick={() => onAction({ kind: "export-dtpj", project: item })}
        >
          <FileDown />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          title="删除"
          aria-label={`删除 ${item.name}`}
          className="text-muted-foreground hover:text-destructive"
          disabled={pending}
          onClick={() => onAction({ kind: "delete", project: item })}
        >
          <Trash2 />
        </Button>
        <ItemMenu item={item} pending={pending} onAction={onAction} />
      </div>
    </div>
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
    <Card className="project-card project-card-v2 group">
      <div className="project-card-head-v2">
        <span className="project-title" title={item.name}>{item.name}</span>
        <Badge variant="secondary" className="h-5 shrink-0 rounded-[3px] px-1.5 text-[10px] font-normal">
          {item.kind === "folder" ? "文件夹" : "已删除"}
        </Badge>
      </div>
      <CardContent className="p-0">
        <div className="project-preview project-preview-v2">
          {coverSrc ? (
            <img src={coverSrc} alt={item.name} loading="lazy" className="size-full object-cover opacity-80" />
          ) : (
            <div className="project-preview-empty-v2">
              {item.kind === "folder" ? (
                <Folder className="size-10 text-muted-foreground/60" aria-hidden="true" />
              ) : (
                <EmptyBoardGlyph />
              )}
            </div>
          )}
        </div>
      </CardContent>
      <CardFooter className="project-card-footer project-card-footer-v2 mt-2.5 h-auto">
        <time dateTime={deletedDate.toISOString()} className="truncate text-[11px] text-muted-foreground">
          {timeFormat.format(deletedDate)} 删除
        </time>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={pending}
            onClick={() => onAction({ kind: "restore", project: item })}
          >
            <RotateCcw data-icon="inline-start" />
            恢复
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="xs"
            disabled={pending}
            onClick={() => onAction({ kind: "purge", project: item })}
          >
            <Trash2 data-icon="inline-start" />
            删除
          </Button>
        </div>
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
  const [projectFilter, setProjectFilter] = useState<"all" | "published" | "draft" | "pinned">("all")
  const [layoutMode, setLayoutMode] = useState<"grid" | "list">("grid")
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [plazaCategory, setPlazaCategory] = useState<"all" | ProjectTemplateCategory>("all")
  const [plazaIndustry, setPlazaIndustry] = useState<PlazaIndustryFilter>("all")
  const [detailTemplate, setDetailTemplate] = useState<ProjectTemplate | null>(null)
  const [cloningId, setCloningId] = useState<string | null>(null)
  const [authSession, setAuthSession] = useState<AuthSessionWireResult | null>(null)
  const [authDialogOpen, setAuthDialogOpen] = useState(false)
  const topbarSearchRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    initWorkbenchTheme()
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return
      }
      event.preventDefault()
      topbarSearchRef.current?.focus()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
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
  const allDirectProjects = visible.filter((item) => item.kind === "project")
  const directProjectsAll = direct.filter((item) => item.kind === "project")
  const publishedCount = directProjectsAll.filter((item) => Boolean(item.publishedSlug)).length
  const draftCount = directProjectsAll.length - publishedCount
  const pinnedCount = directProjectsAll.filter((item) => Boolean(item.pinnedAt)).length
  const visibleProjects = allDirectProjects.filter((item) => {
    if (projectFilter === "published") return Boolean(item.publishedSlug)
    if (projectFilter === "draft") return !item.publishedSlug
    if (projectFilter === "pinned") return Boolean(item.pinnedAt)
    return true
  })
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

  const categoryCounts = new Map<"all" | ProjectTemplateCategory, number>()
  categoryCounts.set("all", templates?.length ?? 0)
  const industryCounts = new Map<PlazaIndustryFilter, number>()
  industryCounts.set("all", templates?.length ?? 0)
  for (const tpl of templates ?? []) {
    categoryCounts.set(tpl.category, (categoryCounts.get(tpl.category) ?? 0) + 1)
    for (const tag of getTemplateIndustryTags(tpl)) {
      industryCounts.set(tag, (industryCounts.get(tag) ?? 0) + 1)
    }
  }
  const featuredPreferredNames = ["未来园区沙盘", "仓储调度模型", "基础看板布局"]
  const withScene = (templates ?? []).filter(
    (tpl) => (tpl.scene.cuboids?.length ?? 0) > 0 || (tpl.scene.nodes?.length ?? 0) > 0,
  )
  const featuredTemplates = [
    ...featuredPreferredNames
      .map((target) => withScene.find((tpl) => tpl.name === target))
      .filter((tpl): tpl is ProjectTemplate => Boolean(tpl)),
    ...withScene.filter((tpl) => !featuredPreferredNames.includes(tpl.name)),
  ].slice(0, 3)
  const showPlazaHero = plazaCategory === "all" && plazaIndustry === "all" && !query && featuredTemplates.length > 0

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
          <span className="brand-mark"><BrandGlyph /></span>
          <span className="flex min-w-0 flex-col leading-tight">
            <span>数孪工作台</span>
            <span className="text-[10px] font-normal tracking-wide text-muted-foreground">Digital Twin Studio</span>
          </span>
        </a>
        <nav className="workspace-nav flex-1" aria-label="工作台">
          <p className="workspace-nav-group-label">工作区</p>
          <div className="workspace-nav-list">
            <button
              type="button"
              className="workspace-nav-link w-full text-left"
              aria-current={effectiveView === "projects" && !folderId ? "page" : undefined}
              onClick={() => switchPrimaryView("projects")}
            >
              <LayoutGrid aria-hidden="true" />
              <span className="workspace-nav-label">我的项目</span>
              {items && <span className="workspace-nav-count">{items.filter((i) => i.kind === "project").length}</span>}
            </button>
            <button
              type="button"
              className="workspace-nav-link w-full text-left"
              aria-current={effectiveView === "trash" ? "page" : undefined}
              onClick={() => switchPrimaryView("trash")}
            >
              <Trash2 aria-hidden="true" />
              <span className="workspace-nav-label">回收站</span>
              {trashItems && trashItems.length > 0 && (
                <span className="workspace-nav-count">{trashItems.length}</span>
              )}
            </button>
          </div>

          <p className="workspace-nav-group-label mt-4">资源与配置</p>
          <div className="workspace-nav-list">
            <button
              type="button"
              className="workspace-nav-link w-full text-left"
              aria-current={effectiveView === "plaza" ? "page" : undefined}
              onClick={() => switchPrimaryView("plaza")}
            >
              <Sparkles aria-hidden="true" />
              <span className="workspace-nav-label">素材广场</span>
              {templates && templates.length > 0 && (
                <span className="workspace-nav-count">{templates.length}</span>
              )}
            </button>
            <button
              type="button"
              className="workspace-nav-link w-full text-left"
              aria-current={effectiveView === "assets" ? "page" : undefined}
              onClick={() => switchPrimaryView("assets")}
            >
              <Layers aria-hidden="true" />
              <span className="workspace-nav-label">我的资产</span>
            </button>
            <button
              type="button"
              className="workspace-nav-link w-full text-left"
              aria-current={effectiveView === "settings" ? "page" : undefined}
              onClick={() => setSettingsOpen(true)}
            >
              <Settings aria-hidden="true" />
              <span className="workspace-nav-label">设置中心</span>
            </button>
          </div>
          {effectiveView === "projects" && rootFolders.length > 0 && (
            <div className="workspace-nav-folders">
              <p className="workspace-nav-group-label">文件夹</p>
              <ul>
                {rootFolders.map((folder) => (
                  <li key={folder.id}>
                    <a className="workspace-nav-link" href={folderUrl(folder.id)} title={folder.name}
                      aria-current={folderId === folder.id ? "page" : trail[0]?.id === folder.id ? "location" : undefined}>
                      <Folder aria-hidden="true" />
                      <span className="workspace-nav-label">{folder.name}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </nav>
      </aside>
      <div className="workspace-shell">
        <header className="workspace-topbar">
          <InputGroup className="workspace-topbar-search">
            <InputGroupInput
              ref={topbarSearchRef}
              id="workspace-topbar-search"
              name="workspace-topbar-search"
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
            <InputGroupAddon align="inline-end">
              {search ? (
                <InputGroupButton type="button" size="xs" onClick={() => setSearch("")}>
                  清除
                </InputGroupButton>
              ) : (
                <Kbd className="hidden sm:inline-flex">/</Kbd>
              )}
            </InputGroupAddon>
          </InputGroup>
          <div className="ml-auto flex items-center gap-2">
            {authSession?.authenticated ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className="flex items-center gap-2.5 rounded-md px-2 py-1 text-left transition-colors hover:bg-[var(--sidebar-link-hover)] focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary ring-1 ring-primary/30">
                      {(authSession.displayName ?? authSession.username ?? "U").slice(0, 1).toUpperCase()}
                    </span>
                    <span className="flex min-w-0 flex-col items-start gap-0.5">
                      <span className="max-w-32 truncate text-[13px] leading-none font-semibold text-foreground">
                        {authSession.displayName ?? authSession.username}
                      </span>
                      <span className="text-[10px] leading-none text-muted-foreground">
                        本地工作空间
                      </span>
                    </span>
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-44">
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
                className="h-8 rounded-md border-[var(--topbar-btn-border)] bg-transparent px-3 text-[12.5px] font-medium text-[var(--card-title)] hover:bg-[var(--sidebar-link-hover)] hover:text-foreground"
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
            <header className="workspace-page-head">
              <div className="workspace-page-title-group">
                <h1>回收站</h1>
                <p className="workspace-page-subtitle">
                  <span>{trashItems ? `${trashItems.length} 个已删除条目` : "加载中…"}</span>
                  <span aria-hidden="true">·</span>
                  <span>支持一键恢复或永久清理</span>
                </p>
              </div>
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
            </header>

            <div className="workspace-toolbar">
              <div className="workspace-tab-heading">
                <span className="text-[13.5px] font-medium">已删除列表</span>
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
                  <InputGroupInput id="workspace-trash-search" name="workspace-trash-search" type="search" aria-label="搜索项目" placeholder="搜索项目或标签"
                    value={search} onChange={(event) => setSearch(event.target.value)} />
                  <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
                  {search && (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton type="button" size="xs" onClick={() => setSearch("")}>清除</InputGroupButton>
                    </InputGroupAddon>
                  )}
                </InputGroup>
              </div>
            </div>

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
            <header className="workspace-page-head">
              <div className="workspace-page-title-group">
                <h1>素材广场</h1>
                <p className="workspace-page-subtitle">
                  <span>{templates ? `${templates.length} 个精选模板与场景套件` : "正在加载模板库…"}</span>
                  <span aria-hidden="true">·</span>
                  <span>点击卡片查看详情或一键套用创建项目</span>
                </p>
              </div>
              <div className="workspace-filters pb-0">
                <InputGroup className="workspace-search">
                  <InputGroupInput id="workspace-plaza-search" name="workspace-plaza-search" type="search" aria-label="搜索项目" placeholder="搜索模板名称或行业类型"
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

            <div className="grid items-start gap-5 lg:grid-cols-[208px_minmax(0,1fr)]">
              <aside
                aria-label="素材筛选"
                className="flex flex-col gap-3 rounded-lg border border-[var(--card-border)] bg-card p-3 lg:sticky lg:top-[4.75rem]"
              >
                <fieldset className="m-0 flex flex-col gap-1 border-0 p-0" aria-label="模板主分类">
                  <legend className="mb-1 px-2 text-[11px] font-medium text-muted-foreground">
                    模板分类
                  </legend>
                  {plazaCategories.map(({ key, label, icon: Icon }) => {
                    const isActive = plazaCategory === key
                    const count = categoryCounts.get(key) ?? 0
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setPlazaCategory(key)}
                        className={cn(
                          "flex h-8 w-full items-center justify-between gap-2 rounded-[4px] px-2 text-[13px] transition-colors",
                          isActive
                            ? "bg-primary/15 font-medium text-primary"
                            : "text-[var(--card-title)] hover:bg-[var(--sidebar-link-hover)] hover:text-foreground",
                        )}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Icon className="size-3.5 shrink-0" aria-hidden="true" />
                          <span className="truncate">{label}</span>
                        </span>
                        <span
                          className={cn(
                            "rounded-full px-1.5 py-0.5 text-[10px] leading-none tabular-nums",
                            isActive
                              ? "bg-primary/20 text-primary"
                              : "bg-secondary text-muted-foreground",
                          )}
                        >
                          {count}
                        </span>
                      </button>
                    )
                  })}
                </fieldset>

                <Separator className="bg-[var(--sidebar-divider)]" />

                <fieldset className="m-0 flex flex-col gap-1 border-0 p-0" aria-label="行业与特性筛选">
                  <legend className="mb-1 px-2 text-[11px] font-medium text-muted-foreground">
                    行业标签
                  </legend>
                  {PLAZA_INDUSTRY_FILTERS.map(({ key, label }) => {
                    const isActive = plazaIndustry === key
                    const count = industryCounts.get(key) ?? 0
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setPlazaIndustry(key)}
                        className={cn(
                          "flex h-7 w-full items-center justify-between gap-2 rounded-[4px] px-2 text-[12px] transition-colors",
                          isActive
                            ? "bg-secondary font-medium text-foreground"
                            : "text-muted-foreground hover:bg-[var(--sidebar-link-hover)] hover:text-foreground",
                        )}
                      >
                        <span className="truncate">{label}</span>
                        <span className="rounded-full bg-background/70 px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground tabular-nums">
                          {count}
                        </span>
                      </button>
                    )
                  })}
                </fieldset>
              </aside>

              <div className="flex min-w-0 flex-col gap-5">
                {showPlazaHero && (
                  <section aria-label="推荐专题" className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_280px]">
                    <div className="plaza-hero-banner flex min-h-[212px] flex-col justify-between p-6">
                      <div className="plaza-hero-grid" aria-hidden="true" />
                      <div className="relative flex flex-col gap-2">
                        <Badge variant="outline" className="w-fit rounded-[3px] border-primary/40 bg-primary/10 text-[11px] text-primary">
                          开箱即用 · 场景套件
                        </Badge>
                        <h2 className="text-2xl leading-tight font-semibold tracking-tight text-foreground">
                          精选数字孪生与可视化模板
                        </h2>
                        <p className="max-w-xl text-[13px] leading-relaxed text-muted-foreground">
                          覆盖大屏看板、三维孪生、物理仿真、GIS 地图与 BI 多维报表，一键套用即可进入编辑器定制数据与光影。
                        </p>
                      </div>
                      <div className="relative mt-5 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-3 text-[12px] text-[var(--card-title)]">
                          <span>大屏设计</span>
                          <span aria-hidden="true" className="text-muted-foreground/50">·</span>
                          <span>三维建模</span>
                          <span aria-hidden="true" className="text-muted-foreground/50">·</span>
                          <span>数据对接</span>
                          <span aria-hidden="true" className="text-muted-foreground/50">·</span>
                          <span>实时发布</span>
                        </div>
                        <Button type="button" size="sm" onClick={() => onAction({ kind: "project" })}>
                          <Plus data-icon="inline-start" aria-hidden="true" />
                          新建空白项目
                        </Button>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2">
                      {featuredTemplates.map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => setDetailTemplate(tpl)}
                          className="group flex flex-1 items-center gap-3 rounded-[4px] border border-[var(--card-border)] bg-card p-2 text-left transition-colors hover:border-primary/60"
                        >
                          <div className="aspect-[16/10] w-24 shrink-0 overflow-hidden rounded-[2px] bg-[var(--background)]">
                            <SceneCanvas scene={tpl.scene} decorative />
                          </div>
                          <div className="flex min-w-0 flex-1 flex-col gap-1">
                            <span className="truncate text-[13px] font-medium text-foreground group-hover:text-primary">
                              {tpl.name}
                            </span>
                            <span className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                              {tpl.description}
                            </span>
                          </div>
                        </button>
                      ))}
                    </div>
                  </section>
                )}

                {!templates && !error && <WorkspaceGridSkeleton count={6} />}

                {visibleTemplates.length > 0 && (
                  <section className="workspace-section" aria-labelledby="plaza-section">
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <h2 id="plaza-section" className="m-0 text-[14px] font-medium text-foreground">
                        精选模板库（{visibleTemplates.length}）
                      </h2>
                      {(plazaCategory !== "all" || plazaIndustry !== "all" || query) && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => {
                            setPlazaCategory("all")
                            setPlazaIndustry("all")
                            setSearch("")
                          }}
                        >
                          重置筛选
                        </Button>
                      )}
                    </div>
                    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] gap-4">
                      {visibleTemplates.map((tpl) => {
                        const hasScene =
                          (tpl.scene.cuboids?.length ?? 0) > 0 || (tpl.scene.nodes?.length ?? 0) > 0
                        const sizeKb = formatTemplateBytes(tpl.dtpjByteLength)
                        const industryTags = getTemplateIndustryTags(tpl)
                        return (
                          <Card key={tpl.id} className="project-card group gap-0 overflow-hidden p-0">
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
                              <Badge variant="secondary" className="project-state rounded-[3px] text-[10px]">
                                {templateCategoryLabels[tpl.category]}
                              </Badge>
                              {industryTags[0] && (
                                <Badge
                                  variant="outline"
                                  className="pointer-events-none absolute top-2 right-2 rounded-[3px] border-border/80 bg-[var(--badge-live-bg)] px-1.5 text-[10px] font-normal text-foreground backdrop-blur-sm"
                                >
                                  {industryTags[0]}
                                </Badge>
                              )}
                            </CardContent>
                            <CardHeader className="gap-1.5 px-3.5 pt-3 pb-2.5">
                              <CardTitle className="min-w-0 text-[13.5px] font-medium">
                                <button
                                  type="button"
                                  className="project-title w-full text-left"
                                  title={tpl.name}
                                  onClick={() => setDetailTemplate(tpl)}
                                >
                                  {tpl.name}
                                </button>
                              </CardTitle>
                              <CardDescription className="line-clamp-2 text-[12px] leading-snug">
                                {tpl.description}
                              </CardDescription>
                            </CardHeader>
                            <CardFooter className="mt-auto justify-between gap-2 border-t border-[var(--card-border)] bg-transparent px-3.5 py-2.5">
                              <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
                                大小 {sizeKb}
                              </span>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="xs"
                                  onClick={() => setDetailTemplate(tpl)}
                                >
                                  详情
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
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
              </div>
            </div>
          </>
        ) : invalidFolder ? (
          <Empty>
            <EmptyHeader><EmptyMedia variant="icon"><Folder /></EmptyMedia><EmptyTitle><h1>文件夹不存在</h1></EmptyTitle></EmptyHeader>
            <EmptyContent><Button asChild variant="outline"><a href="/">返回我的项目</a></Button></EmptyContent>
          </Empty>
        ) : (
          <>
            <header className="workspace-page-head">
              <div className="workspace-page-title-group">
                <h1>{name}</h1>
                <p className="workspace-page-subtitle">
                  {items ? (
                    <>
                      <span>{directProjectsAll.length} 个项目</span>
                      <span aria-hidden="true">·</span>
                      <span>{publishedCount} 个已发布</span>
                      <span aria-hidden="true">·</span>
                      <span>{folderCount} 个文件夹</span>
                    </>
                  ) : (
                    <span>正在加载工作台…</span>
                  )}
                </p>
              </div>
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
            </header>

            <div className="workspace-toolbar">
              <fieldset className="workspace-filter-tabs m-0 border-0 p-0" aria-label="项目状态筛选">
                {([
                  ["all", "全部", directProjectsAll.length],
                  ["published", "已发布", publishedCount],
                  ["draft", "草稿", draftCount],
                  ["pinned", "已置顶", pinnedCount],
                ] as const).map(([key, label, count]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={projectFilter === key}
                    className="workspace-filter-tab"
                    onClick={() => setProjectFilter(key)}
                  >
                    <span>{label}</span>
                    {items && (
                      <span className="rounded-full bg-secondary px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground tabular-nums">
                        {count}
                      </span>
                    )}
                  </button>
                ))}
              </fieldset>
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
                  <InputGroupInput id="workspace-filter-search" name="workspace-filter-search" type="search" aria-label="搜索项目" placeholder="搜索项目、文件夹或标签"
                    value={search} onChange={(event) => setSearch(event.target.value)} />
                  <InputGroupAddon><Search aria-hidden="true" /></InputGroupAddon>
                  {search && (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton type="button" size="xs" onClick={() => setSearch("")}>清除</InputGroupButton>
                    </InputGroupAddon>
                  )}
                </InputGroup>
                <ToggleGroup
                  type="single"
                  variant="outline"
                  size="sm"
                  spacing={0}
                  value={layoutMode}
                  onValueChange={(value) => {
                    if (value === "grid" || value === "list") setLayoutMode(value)
                  }}
                  aria-label="视图切换"
                >
                  <ToggleGroupItem value="grid" aria-label="网格视图" title="网格视图">
                    <LayoutGrid aria-hidden="true" />
                  </ToggleGroupItem>
                  <ToggleGroupItem value="list" aria-label="列表视图" title="列表视图">
                    <List aria-hidden="true" />
                  </ToggleGroupItem>
                </ToggleGroup>
              </div>
            </div>

            {!items && !error && <WorkspaceGridSkeleton />}

            {visibleFolders.length > 0 && projectFilter === "all" && (
              <section className="workspace-section" aria-labelledby="folder-section">
                <div className="workspace-section-head">
                  <h2 id="folder-section">文件夹（{visibleFolders.length}）</h2>
                </div>
                <div className="workspace-folder-grid">
                  {visibleFolders.map((item) => (
                    <div className="folder-card group" key={item.id}>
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
                        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100" aria-hidden="true" />
                      </a>
                      <ItemMenu item={item} pending={pending} onAction={onAction} />
                    </div>
                  ))}
                </div>
              </section>
            )}

            {visibleProjects.length > 0 && (
              <section className="workspace-section" aria-labelledby="project-section">
                <div className="workspace-section-head">
                  <h2 id="project-section">项目（{visibleProjects.length}）</h2>
                </div>
                {layoutMode === "list" ? (
                  <div className="overflow-hidden rounded-lg border border-[var(--card-border)] bg-card">
                    {visibleProjects.map((item) => (
                      <ProjectListRow key={item.id} item={item} pending={pending} onAction={onAction} />
                    ))}
                  </div>
                ) : (
                  <div className="workspace-grid">
                    {visibleProjects.map((item) => (
                      <ProjectCard key={item.id} item={item} pending={pending} onAction={onAction} />
                    ))}
                  </div>
                )}
              </section>
            )}

            {items && visibleProjects.length === 0 && (visibleFolders.length === 0 || projectFilter !== "all") && (
              <Empty className="workspace-empty">
                <EmptyHeader>
                  <EmptyMedia variant="icon">{query || projectFilter !== "all" ? <Search /> : <FolderOpen />}</EmptyMedia>
                  <EmptyTitle>{query || projectFilter !== "all" ? "没有匹配结果" : "这里还是空的"}</EmptyTitle>
                  <EmptyDescription>
                    {query
                      ? "试试其他项目名称或标签。"
                      : projectFilter !== "all"
                        ? "当前筛选条件下暂无项目，可切换回全部项目查看。"
                        : "新建项目，从空白画布或示例模板开始。"}
                  </EmptyDescription>
                </EmptyHeader>
                <EmptyContent>
                  {query || projectFilter !== "all" ? (
                    <Button variant="outline" onClick={() => { setSearch(""); setProjectFilter("all") }}>
                      重置筛选
                    </Button>
                  ) : (
                    <Button onClick={() => onAction({ kind: "project" })}>
                      <Plus data-icon="inline-start" />新建项目
                    </Button>
                  )}
                </EmptyContent>
              </Empty>
            )}
          </>
        )}
      </main>
      </div>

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
              <div className="flex flex-col gap-3 px-5 py-4 text-xs">
                <div className="aspect-video overflow-hidden rounded border border-border bg-[var(--background)]">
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
