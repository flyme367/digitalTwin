import { useEffect, useMemo, useRef, useState } from "react"
import {
  ChevronDown,
  ChevronRight,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-react"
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
import type { DataSourceDef, DataTableDef } from "@/lib/api"
import {
  extractJsonTreeNodes,
  selectNextLayerNodes,
  type ColumnDataType,
  type ExtraJsonFieldDef,
  type JsonTreeNode,
} from "@/lib/dataEngine"
import { cn } from "@/lib/utils"
import { generateId, handleInlineRenameEscape } from "./types"

export interface JsonNodePickerProps {
  rawPayload: unknown
  initialJsonPath?: string
  initialFields?: ExtraJsonFieldDef[]
  onRefetchData?: () => void | Promise<void>
  refetching?: boolean
  onCancel: () => void
  onConfirm: (result: {
    selectedPath: string
    selectedFields: ExtraJsonFieldDef[]
    editedNodePath?: string
  }) => void
}

function inferPrimitiveType(node: JsonTreeNode): ColumnDataType {
  if (node.kind === "array") return "array"
  if (/^-?\d+(\.\d+)?$/.test(node.preview)) return "number"
  return "string"
}

function deriveCommonArrayRoot(fields: readonly ExtraJsonFieldDef[]): string | undefined {
  const paths = fields.map((f) => f.jsonPath.trim()).filter(Boolean)
  if (paths.length === 0) return undefined
  const firstIdx = paths[0]!.indexOf("[*]")
  if (firstIdx === -1) return undefined
  const prefix = paths[0]!.slice(0, firstIdx)
  if (!prefix || prefix === "$") return "$"
  const allMatch = paths.every((p) => p.startsWith(`${prefix}[*]`))
  return allMatch ? prefix : undefined
}

export function JsonNodePickerBody({
  rawPayload,
  initialJsonPath = "$",
  initialFields = [],
  onRefetchData,
  refetching = false,
  onCancel,
  onConfirm,
}: JsonNodePickerProps) {
  const treeRoot = useMemo(() => extractJsonTreeNodes(rawPayload ?? {}), [rawPayload])
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(() => new Set(["$"]))
  const [selectedNode, setSelectedNode] = useState<JsonTreeNode | null>(treeRoot)
  const [pendingFields, setPendingFields] = useState<ExtraJsonFieldDef[]>(() =>
    initialFields.map((f) => ({ ...f })),
  )
  const [editingNode, setEditingNode] = useState(false)
  const [editedPath, setEditedPath] = useState(initialJsonPath || "$")

  const toggleExpand = (path: string) => {
    setExpandedPaths((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })
  }

  const handleSelectNode = (node: JsonTreeNode) => {
    setSelectedNode(node)
    setEditedPath(node.path)
    if (node.kind === "primitive") {
      setPendingFields((prev) => {
        if (prev.some((f) => f.jsonPath === node.path)) return prev
        return [
          ...prev,
          {
            name: node.key,
            type: inferPrimitiveType(node),
            jsonPath: node.path,
          },
        ]
      })
    }
  }

  const handleSelectNextLayer = () => {
    const target = selectedNode ?? treeRoot
    const nextNodes = selectNextLayerNodes(target)
    if (nextNodes.length === 0) return
    setExpandedPaths((prev) => {
      const next = new Set(prev)
      next.add(target.path)
      return next
    })
    setPendingFields((prev) => {
      const seen = new Set(prev.map((f) => f.jsonPath))
      const merged = [...prev]
      for (const item of nextNodes) {
        if (!seen.has(item.jsonPath)) {
          seen.add(item.jsonPath)
          merged.push(item)
        }
      }
      return merged
    })
  }

  const handleReset = () => {
    setSelectedNode(treeRoot)
    setEditedPath("$")
    setPendingFields([])
    setEditingNode(false)
  }

  const handleConfirm = () => {
    const cleanPath = editedPath.trim() || selectedNode?.path || "$"
    if (pendingFields.length === 0 && selectedNode && selectedNode.kind === "primitive") {
      onConfirm({
        selectedPath: cleanPath,
        selectedFields: [
          {
            name: selectedNode.key,
            type: inferPrimitiveType(selectedNode),
            jsonPath: cleanPath,
          },
        ],
        editedNodePath: cleanPath,
      })
      return
    }
    onConfirm({
      selectedPath: cleanPath,
      selectedFields: pendingFields,
      editedNodePath: cleanPath,
    })
  }

  const renderTreeNode = (node: JsonTreeNode, depth: number) => {
    const hasChildren = Boolean(node.children && node.children.length > 0)
    const isExpanded = expandedPaths.has(node.path)
    const isSelected = selectedNode?.path === node.path
    const isFieldAdded = pendingFields.some((f) => f.jsonPath === node.path)

    return (
      <div key={node.path} className="flex flex-col">
        <div
          className={cn(
            "flex items-center gap-1 rounded-[2px] px-1 py-0.5 text-xs",
            isSelected && "bg-primary/20 text-primary",
            !isSelected && isFieldAdded && "bg-emerald-500/10",
          )}
          style={{ paddingLeft: `${depth * 14 + 4}px` }}
        >
          {hasChildren ? (
            <button
              type="button"
              aria-label={isExpanded ? `折叠 ${node.key}` : `展开 ${node.key}`}
              onClick={() => toggleExpand(node.path)}
              className="flex size-4 shrink-0 items-center justify-center rounded hover:bg-muted"
            >
              {isExpanded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
            </button>
          ) : (
            <span className="inline-block size-4 shrink-0" />
          )}
          <button
            type="button"
            onClick={() => handleSelectNode(node)}
            className="flex min-w-0 flex-1 items-center justify-between gap-2 text-left hover:text-primary"
          >
            <span className="truncate font-mono text-[11px] font-medium">{node.key}</span>
            <span className="truncate font-mono text-[10px] text-muted-foreground">
              {node.preview}
            </span>
          </button>
        </div>
        {hasChildren && isExpanded
          ? node.children!.map((child) => renderTreeNode(child, depth + 1))
          : null}
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-3" data-testid="json-node-picker-body">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="xs" variant="outline" onClick={handleSelectNextLayer}>
          全选下一层
        </Button>
        <Button
          type="button"
          size="xs"
          variant={editingNode ? "default" : "outline"}
          onClick={() => setEditingNode((prev) => !prev)}
        >
          <Pencil className="mr-1 size-3" />
          编辑节点
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={handleReset}>
          <RotateCcw className="mr-1 size-3" />
          重置
        </Button>
        {onRefetchData ? (
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={refetching}
            onClick={() => void onRefetchData()}
          >
            <RefreshCw className={cn("mr-1 size-3", refetching && "animate-spin")} />
            重新获取数据
          </Button>
        ) : null}
      </div>

      {editingNode ? (
        <div className="flex items-center gap-2 rounded-[2px] border border-border bg-muted/20 p-2">
          <Label htmlFor="json-node-edit-path" className="shrink-0 text-xs">
            节点路径
          </Label>
          <Input
            id="json-node-edit-path"
            value={editedPath}
            onChange={(e) => setEditedPath(e.target.value)}
            placeholder="$.data[*]"
            className="h-7 flex-1 rounded-[2px] font-mono text-xs"
          />
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">JSON 节点树</span>
          <div className="h-64 overflow-y-auto rounded-[2px] border border-border bg-background p-1.5">
            {renderTreeNode(treeRoot, 0)}
          </div>
        </div>

        <div className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-muted-foreground">
            已选择字段 ({pendingFields.length})
          </span>
          <div className="flex h-64 flex-col gap-1 overflow-y-auto rounded-[2px] border border-border bg-background p-2">
            <div className="rounded-[2px] bg-muted/30 px-2 py-1 font-mono text-[10px] text-muted-foreground">
              当前路径：{editedPath || "$"}
            </div>
            {pendingFields.length === 0 ? (
              <p className="py-8 text-center text-xs text-muted-foreground">
                点击左侧叶子节点添加字段，或选中对象/数组节点后点击「全选下一层」
              </p>
            ) : (
              pendingFields.map((field, idx) => (
                <div
                  key={`${field.jsonPath}_${idx}`}
                  className="flex items-center justify-between gap-1.5 rounded-[2px] border border-border/60 px-2 py-1 text-xs"
                >
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{field.name}</div>
                    <div className="truncate font-mono text-[10px] text-muted-foreground">
                      {field.jsonPath}
                    </div>
                  </div>
                  <button
                    type="button"
                    aria-label={`移除节点 ${field.name}`}
                    onClick={() =>
                      setPendingFields((prev) => prev.filter((_, i) => i !== idx))
                    }
                    className="rounded p-1 text-muted-foreground hover:text-destructive"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      <div className="flex justify-end gap-2 border-t border-border pt-2">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button type="button" size="sm" onClick={handleConfirm}>
          确定
        </Button>
      </div>
    </div>
  )
}

export function JsonNodePickerModal({
  open,
  onOpenChange,
  ...props
}: JsonNodePickerProps & {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <DialogContent className="sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle className="text-sm">选择JSON节点</DialogTitle>
            <DialogDescription className="text-xs">
              选择 JSON 数据节点或使用「全选下一层」批量提取字段映射
            </DialogDescription>
          </DialogHeader>
          <JsonNodePickerBody
            {...props}
            onCancel={() => {
              props.onCancel()
              onOpenChange(false)
            }}
            onConfirm={(res) => {
              props.onConfirm(res)
              onOpenChange(false)
            }}
          />
          <DialogFooter className="hidden" />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}

export interface ApiJsonPathEditorProps {
  source: DataSourceDef
  rawPayload: unknown
  onChange: (nextSource: DataSourceDef) => void
  onRefetchData?: () => void | Promise<void>
  refetching?: boolean
}

const JSONPATH_FIELD_TYPES: readonly ColumnDataType[] = [
  "string",
  "number",
  "date",
  "boolean",
  "array",
]

export function buildJsonPathTableCommit(
  source: DataSourceDef,
  nextTables: DataTableDef[],
  nextTableExtraMap: Record<string, ExtraJsonFieldDef[]>,
): DataSourceDef {
  const firstId = nextTables[0]?.id ?? ""
  const normalizedMap: Record<string, ExtraJsonFieldDef[]> = { ...nextTableExtraMap }
  if (
    nextTables.length > 1 &&
    firstId &&
    normalizedMap[firstId] === undefined &&
    Array.isArray(source.config?.extraFields)
  ) {
    normalizedMap[firstId] = (source.config.extraFields as ExtraJsonFieldDef[]).map((f) => ({
      ...f,
    }))
  }
  const activeFields = normalizedMap[firstId] ?? []
  const nextConfig: Record<string, unknown> = {
    ...source.config,
    tableExtraFields: normalizedMap,
  }
  if (nextTables.length === 1) {
    nextConfig.extraFields = activeFields
  } else {
    delete nextConfig.extraFields
  }
  return {
    ...source,
    tables: nextTables,
    jsonPath: nextTables[0]?.jsonPath ?? source.jsonPath,
    config: nextConfig,
  }
}

export function addJsonPathTable(
  source: DataSourceDef,
  newId = generateId("tbl"),
): { nextSource: DataSourceDef; newTableId: string } {
  const baseTables: DataTableDef[] =
    source.tables && source.tables.length > 0
      ? source.tables
      : [{ id: "tbl_default", name: "table", jsonPath: source.jsonPath || "$" }]
  const rawMap = source.config?.tableExtraFields
  const baseMap =
    rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)
      ? (rawMap as Record<string, ExtraJsonFieldDef[]>)
      : {}
  const nextIdx = baseTables.length + 1
  const nextTables: DataTableDef[] = [
    ...baseTables,
    { id: newId, name: `table${nextIdx}`, jsonPath: "$" },
  ]
  const nextMap: Record<string, ExtraJsonFieldDef[]> = {
    ...baseMap,
    [newId]: [],
  }
  return {
    nextSource: buildJsonPathTableCommit({ ...source, tables: baseTables }, nextTables, nextMap),
    newTableId: newId,
  }
}

export function ApiJsonPathEditor({
  source,
  rawPayload,
  onChange,
  onRefetchData,
  refetching = false,
}: ApiJsonPathEditorProps) {
  const tables: DataTableDef[] = useMemo(() => {
    if (source.tables && source.tables.length > 0) return source.tables
    return [{ id: "tbl_default", name: "table", jsonPath: source.jsonPath || "$" }]
  }, [source.tables, source.jsonPath])

  const [activeTableId, setActiveTableId] = useState<string>(() => tables[0]!.id)
  const [renamingTableId, setRenamingTableId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState("")
  const [pickerOpen, setPickerOpen] = useState(false)
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const skipRenameBlurCommitRef = useRef(false)

  useEffect(() => {
    if (!renamingTableId) return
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
          setRenamingTableId(null)
          setRenameDraft("")
        },
      })
    }
    window.addEventListener("keydown", onWindowKeyDown, true)
    return () => window.removeEventListener("keydown", onWindowKeyDown, true)
  }, [renamingTableId])

  const resolvedActiveTable =
    tables.find((t) => t.id === activeTableId) ?? tables[0]!

  const rawConfig = source.config

  const tableExtraMap = useMemo(() => {
    const rawMap = rawConfig?.tableExtraFields
    if (rawMap && typeof rawMap === "object" && !Array.isArray(rawMap)) {
      return rawMap as Record<string, ExtraJsonFieldDef[]>
    }
    return {}
  }, [rawConfig])

  const activeExtraFields: ExtraJsonFieldDef[] = useMemo(() => {
    const byId = tableExtraMap[resolvedActiveTable.id]
    if (Array.isArray(byId)) return byId
    if (
      Array.isArray(rawConfig?.extraFields) &&
      (tables.length === 1 || resolvedActiveTable.id === tables[0]?.id)
    ) {
      return rawConfig.extraFields as ExtraJsonFieldDef[]
    }
    return []
  }, [tableExtraMap, resolvedActiveTable.id, tables, rawConfig])

  const commitTableAndFields = (
    nextTables: DataTableDef[],
    nextTableExtraMap: Record<string, ExtraJsonFieldDef[]>,
  ) => {
    onChange(buildJsonPathTableCommit(source, nextTables, nextTableExtraMap))
  }

  const updateActiveExtraFields = (nextFields: ExtraJsonFieldDef[]) => {
    const nextMap: Record<string, ExtraJsonFieldDef[]> = {
      ...tableExtraMap,
      [resolvedActiveTable.id]: nextFields,
    }
    commitTableAndFields(tables, nextMap)
  }

  const handleAddTable = () => {
    const { nextSource, newTableId } = addJsonPathTable({ ...source, tables })
    onChange(nextSource)
    setActiveTableId(newTableId)
  }

  const handleDeleteTable = (tableId: string) => {
    if (tables.length <= 1) return
    const nextTables = tables.filter((t) => t.id !== tableId)
    const nextMap = { ...tableExtraMap }
    delete nextMap[tableId]
    commitTableAndFields(nextTables, nextMap)
    if (activeTableId === tableId) {
      setActiveTableId(nextTables[0]!.id)
    }
  }

  const commitRename = (tableId: string) => {
    if (skipRenameBlurCommitRef.current) {
      skipRenameBlurCommitRef.current = false
      return
    }
    const trimmed = renameDraft.trim()
    setRenamingTableId(null)
    setRenameDraft("")
    if (!trimmed) return
    const nextTables = tables.map((t) => (t.id === tableId ? { ...t, name: trimmed } : t))
    commitTableAndFields(nextTables, tableExtraMap)
  }

  return (
    <div
      className="grid grid-cols-1 gap-3 rounded-[2px] border border-border bg-muted/10 p-3 md:grid-cols-[190px_1fr]"
      data-testid="api-jsonpath-editor"
    >
      <div className="flex flex-col gap-2 border-b border-border pb-2 md:border-r md:border-b-0 md:pr-3 md:pb-0">
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={handleAddTable}
          className="h-7 justify-start rounded-[2px] text-xs"
        >
          <Plus className="mr-1 size-3.5" />
          添加数据表
        </Button>

        <div className="flex flex-col gap-1">
          {tables.map((tbl) => {
            const isActive = tbl.id === resolvedActiveTable.id
            const isRenaming = renamingTableId === tbl.id
            return (
              <div
                key={tbl.id}
                className={cn(
                  "flex items-center justify-between gap-1 rounded-[2px] border px-2 py-1 text-xs",
                  isActive
                    ? "border-primary bg-primary/15 text-primary"
                    : "border-transparent hover:bg-muted/40",
                )}
              >
                {isRenaming ? (
                  <Input
                    ref={renameInputRef}
                    value={renameDraft}
                    aria-label="重命名数据表"
                    data-inline-rename-input="true"
                    onChange={(e) => setRenameDraft(e.target.value)}
                    onBlur={() => commitRename(tbl.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault()
                        commitRename(tbl.id)
                      } else if (e.key === "Escape") {
                        e.preventDefault()
                        e.stopPropagation()
                        skipRenameBlurCommitRef.current = true
                        setRenamingTableId(null)
                        setRenameDraft("")
                      }
                    }}
                    className="h-6 flex-1 rounded-[2px] px-1 text-xs"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveTableId(tbl.id)}
                    className="min-w-0 flex-1 truncate text-left"
                  >
                    {tbl.name}
                  </button>
                )}
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    aria-label={`重命名表 ${tbl.name}`}
                    onClick={() => {
                      setRenamingTableId(tbl.id)
                      setRenameDraft(tbl.name)
                    }}
                    className="rounded p-0.5 text-muted-foreground hover:text-foreground"
                  >
                    <Pencil className="size-3" />
                  </button>
                  <button
                    type="button"
                    aria-label={`删除表 ${tbl.name}`}
                    disabled={tables.length <= 1}
                    onClick={() => handleDeleteTable(tbl.id)}
                    className="rounded p-0.5 text-muted-foreground hover:text-destructive disabled:cursor-not-allowed disabled:opacity-35"
                  >
                    <Trash2 className="size-3" />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Label htmlFor={`jsonpath-root-${resolvedActiveTable.id}`} className="shrink-0 text-xs">
              根路径
            </Label>
            <Input
              id={`jsonpath-root-${resolvedActiveTable.id}`}
              value={resolvedActiveTable.jsonPath ?? "$"}
              onChange={(e) => {
                const val = e.target.value
                const nextTables = tables.map((t) =>
                  t.id === resolvedActiveTable.id ? { ...t, jsonPath: val } : t,
                )
                commitTableAndFields(nextTables, tableExtraMap)
              }}
              placeholder="$ 或 $.data"
              className="h-7 max-w-xs rounded-[2px] font-mono text-xs"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setPickerOpen(true)}
              className="h-7 rounded-[2px] text-xs"
            >
              选择JSON节点
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() =>
                updateActiveExtraFields([
                  ...activeExtraFields,
                  { name: "", type: "string", jsonPath: "$." },
                ])
              }
              className="h-7 rounded-[2px] text-xs"
            >
              + 添加空字段
            </Button>
          </div>
        </div>

        <div className="overflow-x-auto rounded-[2px] border border-border">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="bg-muted/50 text-[11px] text-muted-foreground">
              <tr>
                <th className="border-b border-border px-2 py-1.5 font-medium">解析后字段名称</th>
                <th className="w-28 border-b border-border px-2 py-1.5 font-medium">字段类型</th>
                <th className="border-b border-border px-2 py-1.5 font-medium">解析路径</th>
                <th className="w-16 border-b border-border px-2 py-1.5 text-center font-medium">
                  操作
                </th>
              </tr>
            </thead>
            <tbody>
              {activeExtraFields.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-3 py-4 text-center text-[11px] text-muted-foreground">
                    暂无字段映射，点击「选择JSON节点」或「+ 添加空字段」配置解析规则
                  </td>
                </tr>
              ) : (
                activeExtraFields.map((field, idx) => (
                  <tr key={`${resolvedActiveTable.id}_field_${idx}`} className="border-b border-border/60">
                    <td className="px-1.5 py-1">
                      <Input
                        value={field.name}
                        aria-label={`解析后字段名称 ${idx + 1}`}
                        placeholder="字段名称"
                        onChange={(e) =>
                          updateActiveExtraFields(
                            activeExtraFields.map((item, i) =>
                              i === idx ? { ...item, name: e.target.value } : item,
                            ),
                          )
                        }
                        className="h-7 rounded-[2px] text-xs"
                      />
                    </td>
                    <td className="px-1.5 py-1">
                      <select
                        value={field.type}
                        aria-label={`字段类型 ${idx + 1}`}
                        onChange={(e) =>
                          updateActiveExtraFields(
                            activeExtraFields.map((item, i) =>
                              i === idx
                                ? { ...item, type: e.target.value as ColumnDataType }
                                : item,
                            ),
                          )
                        }
                        className="h-7 w-full rounded-[2px] border border-input bg-background px-1.5 text-xs outline-none focus:border-ring"
                      >
                        {JSONPATH_FIELD_TYPES.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="px-1.5 py-1">
                      <Input
                        value={field.jsonPath}
                        aria-label={`解析路径 ${idx + 1}`}
                        placeholder="请输入解析路径，如 $.data[*].name"
                        onChange={(e) =>
                          updateActiveExtraFields(
                            activeExtraFields.map((item, i) =>
                              i === idx ? { ...item, jsonPath: e.target.value } : item,
                            ),
                          )
                        }
                        className="h-7 rounded-[2px] font-mono text-xs"
                      />
                    </td>
                    <td className="px-1.5 py-1 text-center">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`删除字段 ${field.name || idx + 1}`}
                        onClick={() =>
                          updateActiveExtraFields(
                            activeExtraFields.filter((_, i) => i !== idx),
                          )
                        }
                      >
                        <Trash2 className="size-3.5 text-muted-foreground hover:text-destructive" />
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      <JsonNodePickerModal
        open={pickerOpen}
        onOpenChange={setPickerOpen}
        rawPayload={rawPayload}
        initialJsonPath={resolvedActiveTable.jsonPath || "$"}
        initialFields={activeExtraFields}
        onRefetchData={onRefetchData}
        refetching={refetching}
        onCancel={() => setPickerOpen(false)}
        onConfirm={({ selectedPath, selectedFields }) => {
          const mergedFields = [...activeExtraFields]
          const seen = new Set(mergedFields.map((f) => f.jsonPath))
          for (const item of selectedFields) {
            if (!seen.has(item.jsonPath)) {
              seen.add(item.jsonPath)
              mergedFields.push(item)
            }
          }
          const inferredRoot =
            selectedFields.length > 0
              ? deriveCommonArrayRoot(mergedFields)
              : selectedPath && selectedPath !== "$"
                ? selectedPath
                : undefined
          const currentRoot = (resolvedActiveTable.jsonPath ?? "").trim()
          const nextRoot =
            (!currentRoot || currentRoot === "$") && inferredRoot
              ? inferredRoot
              : currentRoot || "$"
          const nextTables = tables.map((t) =>
            t.id === resolvedActiveTable.id ? { ...t, jsonPath: nextRoot } : t,
          )
          const nextMap: Record<string, ExtraJsonFieldDef[]> = {
            ...tableExtraMap,
            [resolvedActiveTable.id]: mergedFields,
          }
          commitTableAndFields(nextTables, nextMap)
        }}
      />
    </div>
  )
}
