import { useEffect, useMemo, useRef, useState } from "react"
import {
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Database,
  FileJson,
  FileSpreadsheet,
  FileText,
  Globe,
  MessageSquare,
  Pencil,
  Plus,
  Radio,
  RefreshCw,
  Search,
  Table2,
  Webhook,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { Input } from "@/components/ui/input"
import type { DataConnectorType, DataSourceDef, DataTableDef } from "@/lib/api"
import { getConnectorMeta } from "@/lib/dataEngine"
import { cn } from "@/lib/utils"
import { handleInlineRenameEscape } from "./types"

export type DataSourceMainView = "add" | "replace" | "connection" | "table"

export interface DataSourceSidebarProps {
  dataSources: readonly DataSourceDef[]
  activeView: DataSourceMainView
  selectedSourceId?: string
  selectedTableId?: string
  collapsed: boolean
  usedSourceTableKeys?: ReadonlySet<string>
  onToggleCollapse: () => void
  onSelectAdd: () => void
  onSelectReplace: () => void
  onSelectSource: (sourceId: string) => void
  onSelectTable: (sourceId: string, tableId: string) => void
  onRenameSource: (sourceId: string, nextName: string) => void
  onRenameTable?: (sourceId: string, tableId: string, nextName: string) => void
  onRefreshSource?: (source: DataSourceDef) => void
  onResetSource?: (source: DataSourceDef) => void
}

type RenameTarget =
  | { kind: "source"; sourceId: string; originalName: string }
  | { kind: "table"; sourceId: string; tableId: string; originalName: string }

export function renderConnectorIcon(connectorType: DataConnectorType | string | undefined, className = "size-3.5 shrink-0") {
  const lower = String(connectorType ?? "").toLowerCase()
  if (lower === "websocket") return <Radio className={className} aria-hidden="true" />
  if (lower === "webhook") return <Webhook className={className} aria-hidden="true" />
  if (lower === "postmessage") return <MessageSquare className={className} aria-hidden="true" />
  if (lower === "excel") return <FileSpreadsheet className={className} aria-hidden="true" />
  if (lower === "csv") return <FileText className={className} aria-hidden="true" />
  if (lower === "json") return <FileJson className={className} aria-hidden="true" />
  const meta = getConnectorMeta(lower)
  if (meta.category === "database") return <Database className={className} aria-hidden="true" />
  return <Globe className={className} aria-hidden="true" />
}

export function isSourceTableUsed(
  sourceId: string,
  table: Pick<DataTableDef, "id" | "used">,
  usedSourceTableKeys?: ReadonlySet<string>,
): boolean {
  if (table.used === true) return true
  if (!usedSourceTableKeys) return false
  return usedSourceTableKeys.has(`${sourceId}:${table.id}`) || usedSourceTableKeys.has(sourceId)
}

export function DataSourceSidebar({
  dataSources,
  activeView,
  selectedSourceId,
  selectedTableId,
  collapsed,
  usedSourceTableKeys,
  onToggleCollapse,
  onSelectAdd,
  onSelectReplace,
  onSelectSource,
  onSelectTable,
  onRenameSource,
  onRenameTable,
  onRefreshSource,
  onResetSource,
}: DataSourceSidebarProps) {
  const [searchOpen, setSearchOpen] = useState(false)
  const [keyword, setKeyword] = useState("")
  const [collapsedSourceIds, setCollapsedSourceIds] = useState<Set<string>>(() => new Set())
  const [renameTarget, setRenameTarget] = useState<RenameTarget | null>(null)
  const [renameDraft, setRenameDraft] = useState("")
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const skipRenameBlurCommitRef = useRef(false)

  useEffect(() => {
    if (!renameTarget) return
    skipRenameBlurCommitRef.current = false
    renameInputRef.current?.focus()
    renameInputRef.current?.select()
    if (typeof window === "undefined") return
    const onWindowKeyDown = (e: KeyboardEvent) => {
      handleInlineRenameEscape({
        key: e.key,
        isRenaming: true,
        preventDefault: () => e.preventDefault(),
        stopPropagation: () => e.stopPropagation(),
        stopImmediatePropagation: () => e.stopImmediatePropagation(),
        cancelRename: () => {
          skipRenameBlurCommitRef.current = true
          setRenameTarget(null)
          setRenameDraft("")
        },
      })
    }
    window.addEventListener("keydown", onWindowKeyDown, true)
    return () => window.removeEventListener("keydown", onWindowKeyDown, true)
  }, [renameTarget])

  const normalizedKw = searchOpen ? keyword.trim().toLowerCase() : ""

  const filteredSources = useMemo(() => {
    if (!normalizedKw) return dataSources
    return dataSources.filter((ds) => {
      if (ds.name.toLowerCase().includes(normalizedKw)) return true
      return (ds.tables ?? []).some((t) => t.name.toLowerCase().includes(normalizedKw))
    })
  }, [dataSources, normalizedKw])

  const toggleSourceExpand = (sourceId: string) => {
    setCollapsedSourceIds((prev) => {
      const next = new Set(prev)
      if (next.has(sourceId)) next.delete(sourceId)
      else next.add(sourceId)
      return next
    })
  }

  const commitRename = () => {
    if (skipRenameBlurCommitRef.current) {
      skipRenameBlurCommitRef.current = false
      return
    }
    if (!renameTarget) return
    const trimmed = renameDraft.trim()
    if (trimmed && trimmed !== renameTarget.originalName) {
      if (renameTarget.kind === "source") {
        onRenameSource(renameTarget.sourceId, trimmed)
      } else {
        onRenameTable?.(renameTarget.sourceId, renameTarget.tableId, trimmed)
      }
    }
    setRenameTarget(null)
    setRenameDraft("")
  }

  const cancelRename = () => {
    skipRenameBlurCommitRef.current = true
    setRenameTarget(null)
    setRenameDraft("")
  }

  if (collapsed) {
    return (
      <aside
        data-testid="ds-sidebar"
        data-collapsed="true"
        className="flex w-11 shrink-0 flex-col items-center border-r border-border bg-card/60 py-2"
      >
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label="展开"
          title="展开"
          className="mb-2 flex flex-col items-center gap-0.5 rounded px-1 py-1 text-[10px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
        >
          <ChevronsRight className="size-3.5" aria-hidden="true" />
          <span>展开</span>
        </button>
        <button
          type="button"
          onClick={onSelectAdd}
          aria-label="添加新数据"
          title="添加新数据"
          aria-pressed={activeView === "add"}
          className={cn(
            "mb-1 flex size-8 items-center justify-center rounded transition-colors",
            activeView === "add"
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:bg-secondary hover:text-foreground",
          )}
        >
          <Plus className="size-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={onSelectReplace}
          aria-label="替换数据源"
          title="替换数据源"
          aria-pressed={activeView === "replace"}
          className={cn(
            "flex size-8 items-center justify-center rounded transition-colors",
            activeView === "replace"
              ? "bg-primary/15 text-primary"
              : "text-muted-foreground hover:bg-secondary hover:text-foreground",
          )}
        >
          <RefreshCw className="size-3.5" aria-hidden="true" />
        </button>
      </aside>
    )
  }

  return (
    <aside
      data-testid="ds-sidebar"
      data-collapsed="false"
      className="flex w-[200px] shrink-0 flex-col border-r border-border bg-card/60 select-none"
    >
      <div className="flex flex-col gap-1 border-b border-border p-2">
        <button
          type="button"
          onClick={onSelectAdd}
          aria-pressed={activeView === "add"}
          className={cn(
            "flex h-8 w-full items-center gap-1.5 rounded px-2.5 text-left text-xs font-medium transition-colors",
            activeView === "add"
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-secondary",
          )}
        >
          <Plus className="size-3.5 shrink-0" aria-hidden="true" />
          <span>添加新数据</span>
        </button>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onSelectReplace}
            aria-pressed={activeView === "replace"}
            className={cn(
              "flex h-7 min-w-0 flex-1 items-center gap-1 rounded px-2 text-left text-xs transition-colors",
              activeView === "replace"
                ? "bg-primary/15 font-medium text-primary"
                : "text-muted-foreground hover:bg-secondary hover:text-foreground",
            )}
          >
            <span aria-hidden="true">⇆</span>
            <span className="truncate">替换数据源</span>
          </button>
          <button
            type="button"
            aria-label="搜索"
            title="搜索"
            aria-pressed={searchOpen}
            onClick={() => {
              setSearchOpen((prev) => {
                if (prev) setKeyword("")
                return !prev
              })
            }}
            className={cn(
              "flex size-7 shrink-0 items-center justify-center rounded transition-colors",
              searchOpen
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-secondary hover:text-foreground",
            )}
          >
            <Search className="size-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="flex items-center justify-between pt-0.5">
          <span className="text-[11px] text-muted-foreground">
            已有数据源 ({dataSources.length})
          </span>
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label="点击收起"
            className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
          >
            <ChevronsLeft className="size-3" aria-hidden="true" />
            <span>点击收起</span>
          </button>
        </div>

        {searchOpen ? (
          <div className="search-box pt-1">
            <Input
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索关键词"
              aria-label="搜索关键词"
              className="h-7 text-xs"
            />
          </div>
        ) : null}
      </div>

      <div
        role="tree"
        aria-label="项目数据源列表"
        data-testid="ds-connection-tree"
        className="connections min-h-0 flex-1 overflow-y-auto p-1.5"
      >
        {filteredSources.length === 0 ? (
          <div className="px-2 py-6 text-center text-[11px] text-muted-foreground">
            {normalizedKw ? "未找到匹配的数据源" : "暂无数据源，请点击添加新数据"}
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {filteredSources.map((ds) => {
              const effectiveType = ds.connectorType ?? ds.type
              const tables: DataTableDef[] =
                ds.tables && ds.tables.length > 0
                  ? ds.tables
                  : [{ id: "default", name: ds.name || "table" }]
              const isExpanded = normalizedKw.length > 0 || !collapsedSourceIds.has(ds.id)
              const isSourceSelected =
                activeView === "connection" && selectedSourceId === ds.id
              const isRenamingSource =
                renameTarget?.kind === "source" && renameTarget.sourceId === ds.id

              const visibleTables = normalizedKw
                ? ds.name.toLowerCase().includes(normalizedKw)
                  ? tables
                  : tables.filter((t) => t.name.toLowerCase().includes(normalizedKw))
                : tables

              return (
                <div
                  key={ds.id}
                  role="treeitem"
                  aria-expanded={isExpanded}
                  aria-selected={isSourceSelected}
                  className="flex flex-col"
                >
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <div
                        className={cn(
                          "group flex items-center gap-1 rounded px-1 py-1 text-xs transition-colors",
                          isSourceSelected
                            ? "bg-primary/15 text-primary"
                            : "text-foreground hover:bg-secondary/70",
                        )}
                      >
                        <button
                          type="button"
                          aria-label={isExpanded ? `收起 ${ds.name}` : `展开 ${ds.name}`}
                          onClick={() => toggleSourceExpand(ds.id)}
                          className="flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
                        >
                          {isExpanded ? (
                            <ChevronDown className="size-3" aria-hidden="true" />
                          ) : (
                            <ChevronRight className="size-3" aria-hidden="true" />
                          )}
                        </button>

                        {isRenamingSource ? (
                          <Input
                            ref={renameInputRef}
                            value={renameDraft}
                            aria-label="编辑数据源名称"
                            data-inline-rename-input="true"
                            onChange={(e) => setRenameDraft(e.target.value)}
                            onBlur={commitRename}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault()
                                commitRename()
                              } else if (e.key === "Escape") {
                                e.preventDefault()
                                e.stopPropagation()
                                cancelRename()
                              }
                            }}
                            className="h-6 min-w-0 flex-1 px-1.5 text-xs"
                          />
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => onSelectSource(ds.id)}
                              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                            >
                              {renderConnectorIcon(effectiveType, "size-3.5 shrink-0 text-primary")}
                              <span className="truncate font-medium">{ds.name}</span>
                              {ds.unsaved ? (
                                <span
                                  aria-hidden="true"
                                  title="未保存"
                                  className="size-1.5 shrink-0 rounded-full bg-amber-400"
                                />
                              ) : null}
                            </button>
                            {ds.unsaved ? (
                              <Badge
                                variant="outline"
                                className="h-4 shrink-0 border-amber-500/40 bg-amber-500/15 px-1 text-[10px] text-amber-400"
                              >
                                unsaved
                              </Badge>
                            ) : null}
                            <button
                              type="button"
                              aria-label="重命名数据源"
                              title="重命名数据源"
                              onClick={() => {
                                setRenameTarget({
                                  kind: "source",
                                  sourceId: ds.id,
                                  originalName: ds.name,
                                })
                                setRenameDraft(ds.name)
                              }}
                              className="table-rename flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-70 transition-opacity hover:bg-secondary hover:text-foreground group-hover:opacity-100"
                            >
                              <Pencil className="size-3" aria-hidden="true" />
                            </button>
                          </>
                        )}
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="w-36">
                      <ContextMenuItem onSelect={() => onResetSource?.(ds)}>
                        初始化数据源
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={() => onRefreshSource?.(ds)}>
                        刷新数据
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>

                  {isExpanded ? (
                    <div className="mt-0.5 ml-4 flex flex-col gap-0.5 border-l border-border/60 pl-1.5">
                      {visibleTables.map((tbl) => {
                        const used = isSourceTableUsed(ds.id, tbl, usedSourceTableKeys)
                        const isTableSelected =
                          activeView === "table" &&
                          selectedSourceId === ds.id &&
                          selectedTableId === tbl.id
                        const isRenamingTable =
                          renameTarget?.kind === "table" &&
                          renameTarget.sourceId === ds.id &&
                          renameTarget.tableId === tbl.id

                        return (
                          <div
                            key={tbl.id}
                            role="treeitem"
                            aria-selected={isTableSelected}
                            className={cn(
                              "group/tbl flex items-center gap-1 rounded px-1.5 py-1 text-[11px] transition-colors",
                              isTableSelected
                                ? "bg-primary/15 text-primary"
                                : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                            )}
                          >
                            {isRenamingTable ? (
                              <Input
                                ref={renameInputRef}
                                value={renameDraft}
                                aria-label="编辑数据表名称"
                                data-inline-rename-input="true"
                                onChange={(e) => setRenameDraft(e.target.value)}
                                onBlur={commitRename}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault()
                                    commitRename()
                                  } else if (e.key === "Escape") {
                                    e.preventDefault()
                                    e.stopPropagation()
                                    cancelRename()
                                  }
                                }}
                                className="h-5 min-w-0 flex-1 px-1 text-[11px]"
                              />
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => onSelectTable(ds.id, tbl.id)}
                                  className="flex min-w-0 flex-1 items-center gap-1 text-left"
                                >
                                  <Table2 className="size-3 shrink-0" aria-hidden="true" />
                                  <span className="truncate">{tbl.name}</span>
                                </button>
                                {!used ? (
                                  <span className="shrink-0 text-[10px] text-muted-foreground/80">
                                    (未使用)
                                  </span>
                                ) : null}
                                {onRenameTable ? (
                                  <button
                                    type="button"
                                    aria-label="重命名数据表"
                                    title="重命名数据表"
                                    onClick={() => {
                                      setRenameTarget({
                                        kind: "table",
                                        sourceId: ds.id,
                                        tableId: tbl.id,
                                        originalName: tbl.name,
                                      })
                                      setRenameDraft(tbl.name)
                                    }}
                                    className="edit-alias-icon flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground opacity-60 transition-opacity hover:bg-secondary hover:text-foreground group-hover/tbl:opacity-100"
                                  >
                                    <Pencil className="size-2.5" aria-hidden="true" />
                                  </button>
                                ) : null}
                              </>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </aside>
  )
}
