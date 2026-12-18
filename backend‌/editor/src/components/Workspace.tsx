import { useState } from "react"
import {
  Activity, ArrowDownWideNarrow, BarChart3, BookOpen, Box, ChevronRight, CircleAlert,
  CopyPlus, Ellipsis, ExternalLink, FileDown, FileUp, Folder, FolderOpen, FolderPlus,
  Globe2, Headphones, LayoutGrid, LayoutPanelTop, MessageSquare, Pencil, Plus, RotateCcw,
  Search, Send, Sparkles, Tag, Trash2, Video,
} from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { WorkspaceGridSkeleton } from "@/components/EditorSkeletons"
import { SceneCanvas } from "@/components/SceneCanvas"
import type { ProjectCommand, WorkspaceAction } from "@/components/ProjectDialogs"
import {
  editorUrl,
  folderTrail,
  folderUrl,
  publishedUrl,
  type Project,
  type ProjectTemplate,
  type ProjectTemplateCategory,
} from "@/lib/projects"

export type WorkspaceView = "projects" | "trash" | "plaza"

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
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" aria-label={`${item.name}的更多操作`} disabled={pending}>
          <Ellipsis />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        <DropdownMenuGroup>
          <DropdownMenuItem onSelect={() => choose("rename")}><Pencil />重命名</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => choose("move")}><FolderOpen />移动文件夹</DropdownMenuItem>
          {item.kind === "project" && (
            <>
              <DropdownMenuItem onSelect={() => onAction({ kind: "duplicate", project: item })}><CopyPlus />复制</DropdownMenuItem>
              <DropdownMenuItem onSelect={() => choose("export-dtpj")}><FileDown />另存为</DropdownMenuItem>
              {item.publishedSlug && (
                <DropdownMenuItem asChild>
                  <a href={publishedUrl(item.publishedSlug)} target="_blank" rel="noopener noreferrer">
                    <ExternalLink />打开发布页
                  </a>
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" onSelect={() => choose("delete")}><Trash2 />删除</DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function ProjectCard({ item, pending, onAction }: {
  item: Project
  pending: boolean
  onAction: WorkspaceProps["onAction"]
}) {
  const url = editorUrl(item.id)
  const hasScene = item.scene?.view === "board" || Boolean(item.scene?.cuboids?.length) || Boolean(item.scene?.nodes?.length)
  return (
    <Card className="project-card group">
      <CardContent className="project-card-visual">
        <a href={url} tabIndex={-1} aria-hidden="true" className="project-preview">
          {hasScene && item.scene ? (
            <SceneCanvas scene={item.scene} decorative />
          ) : (
            <div className="project-preview-empty"><Box /></div>
          )}
          <span className="project-preview-open"><Pencil />打开编辑器</span>
        </a>
        <Badge variant={item.publishedSlug ? "default" : "secondary"} className="project-state rounded-[3px]">
          {item.publishedSlug ? <><Globe2 />已发布</> : "草稿"}
        </Badge>
        <div className="absolute top-2 right-2 z-10 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          {item.kind === "project" && (
            <Button
              type="button"
              variant="secondary"
              size="icon-xs"
              aria-label={`导出 ${item.name}`}
              title="导出 (.dtpj)"
              disabled={pending}
              onClick={(e) => {
                e.preventDefault()
                e.stopPropagation()
                onAction({ kind: "export-dtpj", project: item })
              }}
            >
              <FileDown />
            </Button>
          )}
          <Button
            type="button"
            variant="destructive"
            size="icon-xs"
            aria-label={`删除 ${item.name}`}
            title="删除"
            disabled={pending}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              onAction({ kind: "delete", project: item })
            }}
          >
            <Trash2 />
          </Button>
        </div>
      </CardContent>
      <CardHeader>
        <CardTitle className="min-w-0 text-sm font-medium">
          <a href={url} className="project-title" title={item.name}>{item.name}</a>
        </CardTitle>
        <CardDescription className="text-xs">
          <time dateTime={item.updatedAt}>{timeFormat.format(new Date(item.updatedAt))} 更新</time>
        </CardDescription>
        <CardAction>
          <ItemMenu item={item} pending={pending} onAction={onAction} />
        </CardAction>
      </CardHeader>
      <CardFooter className="project-card-footer">
        <div className="project-tags">
          {item.tags.slice(0, 2).map((tag) => <Badge key={tag} title={tag} variant="outline" className="rounded-[3px]">{tag}</Badge>)}
          {item.tags.length > 2 && <Badge variant="outline" className="rounded-[3px]">+{item.tags.length - 2}</Badge>}
          <Button variant="ghost" size={item.tags.length ? "icon-xs" : "xs"} type="button" aria-label={`编辑 ${item.name} 的标签`}
            title="编辑标签" disabled={pending} onClick={() => onAction({ kind: "tags", project: item })}>
            <Tag data-icon="inline-start" />{!item.tags.length && "添加标签"}
          </Button>
        </div>
        <Button variant="ghost" size="sm" type="button" disabled={pending}
          className="text-xs text-muted-foreground hover:text-primary"
          aria-label={`发布 ${item.name}`} onClick={() => onAction({ kind: "publish", project: item })}>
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
  const hasScene = item.scene?.view === "board" || Boolean(item.scene?.cuboids?.length) || Boolean(item.scene?.nodes?.length)
  const deletedDate = item.deletedAt ? new Date(item.deletedAt) : new Date(item.updatedAt)
  return (
    <Card className="project-card">
      <CardContent className="project-card-visual">
        <div className="project-preview">
          {hasScene && item.scene ? (
            <SceneCanvas scene={item.scene} decorative />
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
  const [plazaCategory, setPlazaCategory] = useState<"all" | ProjectTemplateCategory>("all")
  const [cloningId, setCloningId] = useState<string | null>(null)
  const folders = new Map((items ?? []).filter((item) => item.kind === "folder").map((item) => [item.id, item]))
  const trail = folderTrail(folders, folderId)
  const rootFolders = [...folders.values()]
    .filter((folder) => folder.folderId === null)
    .sort((left, right) => left.name.localeCompare(right.name, "zh-CN"))
  const invalidFolder = Boolean(view === "projects" && items && folderId && !folders.has(folderId))
  const name = trail.at(-1)?.name ?? "我的项目"
  const query = search.trim().toLocaleLowerCase()
  const direct = (items ?? []).filter((item) => item.folderId === folderId)
  const folderCount = direct.filter((item) => item.kind === "folder").length
  const visible = direct.filter((item) => matches(item, query)).sort((left, right) => {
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
    if (!query) return true
    return (
      tpl.name.toLocaleLowerCase().includes(query) ||
      tpl.description.toLocaleLowerCase().includes(query) ||
      templateCategoryLabels[tpl.category].toLocaleLowerCase().includes(query)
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
    } finally {
      setCloningId(null)
    }
  }

  return (
    <div className="workspace">
      <aside className="workspace-sidebar flex flex-col">
        <a className="brand" href="/" onClick={(e) => {
          if (view !== "projects" || folderId) {
            e.preventDefault()
            onViewChange("projects")
          }
        }}>
          <span className="brand-mark"><Box aria-hidden="true" /></span>
          <span>数孪工作台</span>
        </a>
        <nav className="workspace-nav flex-1" aria-label="工作台">
          <button
            type="button"
            className="workspace-nav-link w-full text-left"
            aria-current={view === "projects" && !folderId ? "page" : undefined}
            onClick={() => onViewChange("projects")}
          >
            <LayoutGrid aria-hidden="true" />我的项目
          </button>
          <button
            type="button"
            className="workspace-nav-link w-full text-left"
            aria-current={view === "trash" ? "page" : undefined}
            onClick={() => onViewChange("trash")}
          >
            <Trash2 aria-hidden="true" />回收站
          </button>
          <button
            type="button"
            className="workspace-nav-link w-full text-left"
            aria-current={view === "plaza" ? "page" : undefined}
            onClick={() => onViewChange("plaza")}
          >
            <Sparkles aria-hidden="true" />素材广场
          </button>
          {view === "projects" && rootFolders.length > 0 && (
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

        <div className="mt-auto border-t border-border pt-3">
          <ul className="grid gap-1">
            {supportLinks.map(({ label, href, icon: Icon }) => (
              <li key={label}>
                <a
                  href={href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="workspace-nav-link text-xs text-muted-foreground hover:text-foreground"
                >
                  <Icon aria-hidden="true" />
                  <span>{label}</span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      </aside>
      <main className="workspace-main">
        {view === "projects" && trail.length > 0 && (
          <nav className="breadcrumbs" aria-label="当前位置">
            <a href="/">我的项目</a>
            {trail.map((entry, index) => (
              <span key={entry.id}><ChevronRight aria-hidden="true" />
                {index === trail.length - 1 ? <span aria-current="page">{entry.name}</span> : <a href={folderUrl(entry.id)}>{entry.name}</a>}
              </span>
            ))}
          </nav>
        )}

        {view === "projects" && (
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

        {view === "trash" && (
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

        {error && (
          <Alert variant="destructive" className="mb-5">
            <CircleAlert /><AlertTitle>{items ? "操作失败" : "无法加载工作台"}</AlertTitle>
            <AlertDescription>{error}{!items && <Button type="button" variant="outline" size="sm" onClick={onReload}>重试</Button>}</AlertDescription>
          </Alert>
        )}

        {view === "trash" ? (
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
        ) : view === "plaza" ? (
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

            <div className="mb-4 flex flex-wrap gap-2">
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
            </div>

            {!templates && !error && <WorkspaceGridSkeleton />}

            {visibleTemplates.length > 0 && (
              <section className="workspace-section" aria-labelledby="plaza-section">
                <h2 id="plaza-section">精选模板库</h2>
                <div className="workspace-grid">
                  {visibleTemplates.map((tpl) => {
                    const hasScene =
                      (tpl.scene.cuboids?.length ?? 0) > 0 || (tpl.scene.nodes?.length ?? 0) > 0
                    const sizeKb = tpl.dtpjByteLength
                      ? `${Math.max(1, Math.round(tpl.dtpjByteLength / 1024))}KB`
                      : "12KB"
                    return (
                      <Card key={tpl.id} className="project-card">
                        <CardContent className="project-card-visual">
                          <div className="project-preview">
                            {hasScene ? (
                              <SceneCanvas scene={tpl.scene} decorative />
                            ) : (
                              <div className="project-preview-empty"><Box /></div>
                            )}
                          </div>
                          <Badge variant="secondary" className="project-state rounded-[3px]">
                            {templateCategoryLabels[tpl.category]}
                          </Badge>
                        </CardContent>
                        <CardHeader>
                          <CardTitle className="min-w-0 text-sm font-medium">
                            <span className="project-title" title={tpl.name}>{tpl.name}</span>
                          </CardTitle>
                          <CardDescription className="line-clamp-2 text-xs">
                            {tpl.description}
                          </CardDescription>
                        </CardHeader>
                        <CardFooter className="project-card-footer">
                          <span className="text-[11px] text-muted-foreground">大小 {sizeKb}</span>
                          <Button
                            type="button"
                            size="sm"
                            disabled={pending || cloningId === tpl.id}
                            onClick={() => void handleClone(tpl)}
                          >
                            <Plus data-icon="inline-start" />
                            {cloningId === tpl.id ? "创建中..." : "使用模板"}
                          </Button>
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
                  <EmptyDescription>尝试切换分类或更换搜索关键词。</EmptyDescription>
                </EmptyHeader>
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
                          <span title={item.name}>{item.name}</span>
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
  )
}
