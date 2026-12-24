import { useEffect, useId, useMemo, useRef, useState } from "react"
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Folder,
  Lightbulb,
  Plus,
  Search,
  Trash2,
  X,
} from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { DataConditionDef, DataConditionGroup, DataSourceDef, ProjectParamItem } from "@/lib/api"
import {
  CONDITION_OPERATORS,
  CONDITION_SELECTORS,
  CONDITION_SPECIAL_FIELDS,
  inferColumnsMeta,
  mapConditionSelector,
  parseCsvTextLocal,
  parsePayloadToTables,
  validateDataConditionDef,
  type ExtendedDataConditionRule,
  type ResolvedTable,
} from "@/lib/dataEngine"
import type { ConditionSelector } from "@/vendor/data-wind/data/dataConditions"
import { cn } from "@/lib/utils"

function resolveConditionIndexDraft(raw: string, curValue: number): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  if (!Number.isFinite(parsed)) return null
  const clamped = Math.max(1, Math.trunc(parsed))
  return clamped !== curValue ? clamped : null
}

function ConditionIndexDraftInput({
  value,
  onCommit,
}: {
  value: number
  onCommit: (next: number) => void
}) {
  const safeValue = Number.isFinite(value) ? value : 1
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const latestRef = useRef({ value: safeValue, onCommit })
  const committedRef = useRef(false)

  useEffect(() => {
    latestRef.current = { value: safeValue, onCommit }
  })

  const commit = () => {
    if (committedRef.current) return
    const pending = draftRef.current
    if (pending === null) return
    committedRef.current = true
    draftRef.current = null
    setDraft(null)
    const next = resolveConditionIndexDraft(pending, latestRef.current.value)
    if (next !== null) latestRef.current.onCommit(next)
  }

  useEffect(() => {
    return () => {
      if (!committedRef.current && draftRef.current !== null) {
        const pending = draftRef.current
        draftRef.current = null
        const next = resolveConditionIndexDraft(pending, latestRef.current.value)
        if (next !== null) latestRef.current.onCommit(next)
      }
    }
  }, [])

  return (
    <Input
      type="number"
      step={1}
      min={1}
      value={draft ?? String(safeValue)}
      onChange={(e) => {
        const text = e.target.value
        committedRef.current = false
        draftRef.current = text
        setDraft(text)
        const trimmed = text.trim()
        if (!trimmed) return
        const parsed = Number(trimmed)
        if (Number.isFinite(parsed) && Number.isInteger(parsed) && parsed >= 1) {
          if (parsed !== safeValue) onCommit(parsed)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commit()
        } else if (e.key === "Escape") {
          committedRef.current = false
          draftRef.current = null
          setDraft(null)
        }
      }}
      onBlur={commit}
      className="h-7 w-14 shrink-0 rounded-[2px] border-input bg-transparent px-1.5 text-center text-xs text-foreground"
      aria-label="指定行号"
      title="自定义第几条数据（从 1 开始）"
      placeholder="第几条"
    />
  )
}

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  dataConditions: DataConditionDef[]
  dataConditionFolders?: string[]
  dataSources: DataSourceDef[]
  projectParams?: ProjectParamItem[]
  onSave: (nextConditions: DataConditionDef[], nextFolders?: string[]) => void
}

export type DataConditionsBodyProps = Omit<Props, "open">

/** 山海鲸 v4.7.14 判断方式下拉 5 项（精确顺序与文案） */
const SHANHAIBI_JUDGE_MODES: readonly {
  value: ConditionSelector
  label: string
  menuLabel: string
}[] = [
  { value: "first", label: "第一条数据", menuLabel: "第一条数据" },
  { value: "last", label: "最后一条数据", menuLabel: "最后一条数据" },
  { value: "any", label: "任一条数据", menuLabel: "任一条数据" },
  { value: "all", label: "每一条数据", menuLabel: "每一条数据" },
  { value: "index", label: "自定义第几条数据", menuLabel: "自定义第几条数据（需输入）" },
]

let idSeq = 0
function nextId(prefix: string): string {
  idSeq += 1
  return `${prefix}_${Date.now().toString(36)}_${idSeq}`
}

function normalizeOperatorValue(op: string | undefined): string {
  switch (op) {
    case "":
    case undefined:
      return ""
    case "=":
    case "eq":
      return "eq"
    case "!=":
    case "neq":
    case "ne":
      return "neq"
    case ">":
    case "gt":
      return "gt"
    case ">=":
    case "gte":
      return "gte"
    case "<":
    case "lt":
      return "lt"
    case "<=":
    case "lte":
      return "lte"
    case "⊃":
    case "contains":
      return "contains"
    case "!⊃":
    case "notContains":
    case "not_contains":
      return "notContains"
    case "∅":
    case "empty":
      return "empty"
    case "!∅":
    case "notEmpty":
    case "not_empty":
      return "notEmpty"
    default:
      return ""
  }
}

function createBlankRule(): ExtendedDataConditionRule {
  return {
    id: nextId("rule"),
    sourceId: "",
    selector: "any",
    index: 1,
    field: "",
    operator: "",
    value: "",
  }
}

function nextUniqueName(existingNames: Iterable<string>, prefix: string): string {
  const used = new Set(Array.from(existingNames, (name) => name.trim()))
  let n = 1
  while (used.has(`${prefix}${n}`)) {
    n += 1
  }
  return `${prefix}${n}`
}

function createBlankCondition(
  existingConditions: readonly DataConditionDef[],
  folder = "",
): DataConditionDef {
  return {
    id: nextId("cond"),
    name: nextUniqueName(
      existingConditions.map((c) => c.name),
      "条件",
    ),
    folder,
    field: "",
    operator: "eq",
    value: "",
    groups: [],
  }
}

function normalizeGroups(cond: DataConditionDef): DataConditionGroup[] {
  if (Array.isArray(cond.groups) && cond.groups.length > 0) {
    return cond.groups.map((g) => ({
      id: g.id || nextId("grp"),
      rules: Array.isArray(g.rules)
        ? g.rules.map((r) => ({
            ...r,
            sourceId: typeof r.sourceId === "string" ? r.sourceId : "",
            selector: r.selector ? mapConditionSelector(r.selector) : "any",
            operator: normalizeOperatorValue(r.operator),
          }))
        : [],
    }))
  }
  if (cond.field?.trim()) {
    const fallbackRule: ExtendedDataConditionRule = {
      id: `rule_${cond.id}`,
      sourceId: "$current",
      selector: "any",
      index: 1,
      field: cond.field,
      operator: normalizeOperatorValue(cond.operator),
      value: cond.value ?? "",
    }
    return [
      {
        id: `grp_${cond.id}`,
        rules: [fallbackRule],
      },
    ]
  }
  return []
}

function buildInitialDraft(dataConditions: DataConditionDef[]): DataConditionDef[] {
  return dataConditions.map((c) => ({
    ...c,
    folder: c.folder?.trim() ?? "",
    groups: normalizeGroups(c),
  }))
}

function buildInitialFolders(
  dataConditionFolders: readonly string[] | undefined,
  dataConditions: readonly DataConditionDef[],
): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const name of dataConditionFolders ?? []) {
    const trimmed = name.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  for (const cond of dataConditions) {
    const trimmed = cond.folder?.trim() ?? ""
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  return result
}

function parseSourceTablesForConditions(ds: DataSourceDef): ResolvedTable[] {
  if (Array.isArray(ds.tables) && ds.tables.some((t) => Array.isArray(t.rows) && t.rows.length > 0)) {
    return ds.tables.map((t) => {
      const meta = inferColumnsMeta(t.rows ?? [])
      const cols =
        t.columns && t.columns.length > 0
          ? t.columns
          : t.columnSchemas && t.columnSchemas.length > 0
            ? t.columnSchemas.map((s) => s.alias?.trim() || s.name || s.originalName)
            : meta.columns
      return {
        id: t.id,
        name: t.name,
        columns: cols,
        rows: t.rows ?? [],
        columnTypes: t.columnTypes ?? meta.columnTypes,
        columnSchemas: t.columnSchemas ?? [],
      }
    })
  }
  let payload: unknown = ds.config?.cachedData
  if (payload === undefined && ds.sampleJson) {
    const connector = ds.connectorType ?? ds.type
    const delimiter = typeof ds.config?.delimiter === "string" && ds.config.delimiter ? ds.config.delimiter : ","
    const headerRow = ds.config?.headerRow !== false
    const trimmed = ds.sampleJson.trim()
    if (connector === "csv" && trimmed && !trimmed.startsWith("[") && !trimmed.startsWith("{")) {
      payload = parseCsvTextLocal(ds.sampleJson, delimiter, headerRow)
    } else {
      try {
        payload = JSON.parse(ds.sampleJson)
      } catch {
        payload = connector === "csv" ? parseCsvTextLocal(ds.sampleJson, delimiter, headerRow) : []
      }
    }
  }
  return parsePayloadToTables(payload ?? [], ds)
}

export function resolveDataSourceFieldsMap(
  dataSources: DataSourceDef[],
  projectParams: ProjectParamItem[] = [],
): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const ds of dataSources) {
    const tables = parseSourceTablesForConditions(ds)
    const primaryCols = inferColumnsMeta(tables[0]?.rows ?? []).columns
    map.set(ds.id, primaryCols.length > 0 ? primaryCols : (tables[0]?.columns ?? []))
    for (const tbl of tables) {
      const tblCols = inferColumnsMeta(tbl.rows ?? []).columns
      map.set(`${ds.id}:${tbl.id}`, tblCols.length > 0 ? tblCols : (tbl.columns ?? []))
    }
  }
  map.set(
    "builtin:project-params",
    projectParams.map((p) => p.key).filter(Boolean),
  )
  return map
}

/** 山海鲸 1:1 弹窗右上角全屏切换图标（方框内含斜箭头） */
function ShanhaibiFullscreenToggleIcon({
  fullscreen,
  className,
}: {
  fullscreen: boolean
  className?: string
}) {
  if (fullscreen) {
    return (
      <svg
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={className}
        aria-hidden="true"
      >
        <rect x="2.5" y="2.5" width="11" height="11" rx="1.5" />
        <path d="M9.5 6.5L13 3M9.5 6.5H12M9.5 6.5V4" />
        <path d="M6.5 9.5L3 13M6.5 9.5H4M6.5 9.5V12" />
      </svg>
    )
  }
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M10 2.5h3.5V6" />
      <path d="M13.5 2.5L9 7" />
      <path d="M7.5 2.5H4a1.5 1.5 0 0 0-1.5 1.5v8A1.5 1.5 0 0 0 4 13.5h8a1.5 1.5 0 0 0 1.5-1.5V8.5" />
    </svg>
  )
}

/** 山海鲸 1:1 新建数据条件分组图标（方框文件夹 + 右下角加号） */
function ShanhaibiGroupPlusIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M2.5 4.2A1.2 1.2 0 0 1 3.7 3h3l1.3 1.4h4.3a1.2 1.2 0 0 1 1.2 1.2v2.4" />
      <path d="M2.5 5.8h11" />
      <path d="M8.5 13H3.7a1.2 1.2 0 0 1-1.2-1.2V4.2" />
      <path d="M11.5 9.2v4.6M9.2 11.5h4.6" />
    </svg>
  )
}

/** 山海鲸 1:1 新建条件图标（循环路径框） */
function ShanhaibiNewConditionIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h7A1.5 1.5 0 0 1 13 5.5v1.8" />
      <path d="M11.2 5.8L13 7.4l1.5-1.6" />
      <path d="M13 10.5A1.5 1.5 0 0 1 11.5 12h-7A1.5 1.5 0 0 1 3 10.5V8.7" />
      <path d="M4.8 10.2L3 8.6 1.5 10.2" />
    </svg>
  )
}

/** 山海鲸 1:1 分组右侧三点图标（内联 SVG） */
function ShanhaibiThreeDotsIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 16" fill="currentColor" className={className} aria-hidden="true">
      <circle cx="8" cy="3.5" r="1.2" />
      <circle cx="8" cy="8" r="1.2" />
      <circle cx="8" cy="12.5" r="1.2" />
    </svg>
  )
}

/** 山海鲸 1:1 条件项复制图标（双叠方框） */
function ShanhaibiCopyItemIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="5.5" y="5.5" width="7.5" height="7.5" rx="1" />
      <path d="M10.5 5.5V4a1 1 0 0 0-1-1H4a1 1 0 0 0-1 1v5.5a1 1 0 0 0 1 1h1.5" />
    </svg>
  )
}

/** 山海鲸 1:1 规则表为空插画（云朵 + 放大镜列表，对应 step_288_shot_2） */
function ShanhaibiEmptyRulesIllustration() {
  return (
    <svg
      viewBox="0 0 140 96"
      fill="none"
      className="h-[88px] w-[132px] text-muted-foreground/40"
      aria-hidden="true"
    >
      <ellipse cx="70" cy="82" rx="52" ry="7" fill="currentColor" fillOpacity="0.25" />
      <path
        d="M42 68h56a14 14 0 0 0 2.5-27.7A22 22 0 0 0 58 32a17 17 0 0 0-16 36Z"
        fill="currentColor"
        fillOpacity="0.32"
      />
      <circle cx="32" cy="58" r="2.2" fill="currentColor" fillOpacity="0.5" />
      <circle cx="110" cy="48" r="2.6" fill="currentColor" fillOpacity="0.45" />
      <circle cx="102" cy="30" r="1.8" fill="currentColor" fillOpacity="0.4" />
      <g stroke="var(--muted-foreground)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M51 48h16" />
        <path d="M51 56h12" />
        <path d="M51 64h10" />
        <circle cx="78" cy="58" r="9.5" fill="var(--popover)" />
        <path d="M85 65l7 7" />
      </g>
    </svg>
  )
}

export function DataConditionsModal(props: Props) {
  const [fullscreen, setFullscreen] = useState(false)
  return (
    <Dialog
      open={props.open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setFullscreen(false)
        props.onOpenChange(nextOpen)
      }}
    >
      {props.open ? (
        <DialogContent
          aria-label="数据条件管理"
          overlayClassName="z-[58]"
          className={cn(
            "z-[60] flex flex-col gap-0 overflow-hidden border-border bg-popover p-0 text-foreground shadow-[var(--dialog-shadow)]",
            fullscreen
              ? "top-0 left-0 h-screen max-h-screen w-screen max-w-screen translate-x-0 translate-y-0 rounded-none border-0 sm:max-w-screen"
              : "h-[92vh] max-h-[92vh] w-[96vw] max-w-[96vw] rounded-[4px] sm:max-w-[96vw]",
          )}
        >
          <DialogHeader className="relative flex h-11 shrink-0 items-center justify-center border-b border-border bg-popover px-4 py-0">
            <DialogTitle className="text-center text-[15px] font-normal text-foreground">
              数据条件
            </DialogTitle>
            <DialogDescription className="sr-only">
              数据条件管理：配置条件分组与全局数据条件（组间关系、组内关系、数据表/项目参数、字段/参数、判断方式、条件、值）。
            </DialogDescription>
            <button
              type="button"
              title={fullscreen ? "还原" : "全屏"}
              aria-label="切换数据条件全屏"
              onClick={() => setFullscreen((v) => !v)}
              className="absolute top-1/2 right-10 inline-flex size-7 -translate-y-1/2 items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <ShanhaibiFullscreenToggleIcon fullscreen={fullscreen} className="size-3.5" />
            </button>
          </DialogHeader>
          <DataConditionsBody
            key={`dc-${props.dataConditions.length}-${(props.dataConditionFolders ?? []).length}`}
            onOpenChange={props.onOpenChange}
            dataConditions={props.dataConditions}
            dataConditionFolders={props.dataConditionFolders}
            dataSources={props.dataSources}
            projectParams={props.projectParams}
            onSave={props.onSave}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}

export function DataConditionsBody({
  onOpenChange,
  dataConditions,
  dataConditionFolders,
  dataSources,
  projectParams = [],
  onSave,
}: DataConditionsBodyProps) {
  const condNameId = useId()
  const renameInputId = useId()

  const [draftList, setDraftList] = useState<DataConditionDef[]>(() =>
    buildInitialDraft(dataConditions),
  )
  const [folders, setFolders] = useState<string[]>(() =>
    buildInitialFolders(dataConditionFolders, dataConditions),
  )
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    () => new Set(buildInitialFolders(dataConditionFolders, dataConditions)),
  )
  const [activeId, setActiveId] = useState<string>(() => dataConditions[0]?.id ?? "")
  const [searchKeyword, setSearchKeyword] = useState("")
  const [alertError, setAlertError] = useState<string | null>(null)
  const [selectedGroupIdx, setSelectedGroupIdx] = useState<number>(0)

  // 分组子弹窗与菜单状态（严格对齐 live 山海鲸 v4.7.14）
  const [openFolderMenu, setOpenFolderMenu] = useState<string | null>(null)
  const [addConditionDialogOpen, setAddConditionDialogOpen] = useState(false)
  const [addConditionTargetFolder, setAddConditionTargetFolder] = useState<string>("__ungrouped__")
  const [renameFolderTarget, setRenameFolderTarget] = useState<string | null>(null)
  const [renameFolderValue, setRenameFolderValue] = useState("")
  const [deleteFolderTarget, setDeleteFolderTarget] = useState<string | null>(null)
  const [draggingCondId, setDraggingCondId] = useState<string | null>(null)
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null)

  const trimmedKeyword = searchKeyword.trim().toLowerCase()

  const activeCondition = useMemo(
    () => draftList.find((c) => c.id === activeId) ?? draftList[0] ?? null,
    [draftList, activeId],
  )

  const effectiveSelectedGroupIdx = useMemo(() => {
    const count = activeCondition?.groups?.length ?? 0
    if (count === 0) return 0
    return Math.max(0, Math.min(selectedGroupIdx, count - 1))
  }, [activeCondition, selectedGroupIdx])

  const sourceFieldsMap = useMemo(
    () => resolveDataSourceFieldsMap(dataSources, projectParams),
    [dataSources, projectParams],
  )

  const resolvedTablesBySourceId = useMemo(() => {
    const map = new Map<string, ResolvedTable[]>()
    for (const ds of dataSources) {
      map.set(ds.id, parseSourceTablesForConditions(ds))
    }
    return map
  }, [dataSources])

  const folderEntries = useMemo(() => {
    const byFolder = new Map<string, DataConditionDef[]>()
    for (const f of folders) {
      byFolder.set(f, [])
    }
    const ungrouped: DataConditionDef[] = []
    for (const cond of draftList) {
      const f = cond.folder?.trim() ?? ""
      if (f && byFolder.has(f)) {
        byFolder.get(f)!.push(cond)
      } else if (f) {
        byFolder.set(f, [cond])
      } else {
        ungrouped.push(cond)
      }
    }

    const visibleFolders = Array.from(byFolder.entries())
      .map(([folderName, allItems]) => {
        const matchedItems = trimmedKeyword
          ? allItems.filter((c) => c.name.toLowerCase().includes(trimmedKeyword))
          : allItems
        const folderMatchesKeyword =
          !trimmedKeyword ||
          folderName.toLowerCase().includes(trimmedKeyword) ||
          matchedItems.length > 0
        return {
          folderName,
          allCount: allItems.length,
          items: trimmedKeyword && !folderName.toLowerCase().includes(trimmedKeyword)
            ? matchedItems
            : trimmedKeyword
              ? allItems
              : allItems,
          visible: folderMatchesKeyword,
        }
      })
      .filter((entry) => entry.visible)

    const visibleUngrouped = trimmedKeyword
      ? ungrouped.filter((c) => c.name.toLowerCase().includes(trimmedKeyword))
      : ungrouped

    return { visibleFolders, visibleUngrouped }
  }, [folders, draftList, trimmedKeyword])

  const updateActive = (patch: Partial<DataConditionDef>) => {
    if (!activeCondition) return
    setAlertError(null)
    setDraftList((prev) => prev.map((c) => (c.id === activeCondition.id ? { ...c, ...patch } : c)))
  }

  const updateGroups = (groups: DataConditionGroup[]) => {
    const firstRule = groups[0]?.rules[0]
    updateActive({
      groups,
      ...(firstRule
        ? {
            field: firstRule.field,
            operator: (["eq", "neq", "gt", "gte", "lt", "lte", "contains"].includes(firstRule.operator)
              ? firstRule.operator
              : "eq") as DataConditionDef["operator"],
            value: firstRule.value,
          }
        : { field: "" }),
    })
  }

  const handleClickAddCondition = () => {
    if (folders.length === 0) {
      const created = createBlankCondition(draftList, "")
      setDraftList((prev) => [...prev, created])
      setActiveId(created.id)
      setSelectedGroupIdx(0)
      setAlertError(null)
      return
    }
    setAddConditionTargetFolder("__ungrouped__")
    setAddConditionDialogOpen(true)
  }

  const handleConfirmAddConditionDialog = () => {
    const targetFolder =
      addConditionTargetFolder === "__ungrouped__" ? "" : addConditionTargetFolder
    const created = createBlankCondition(draftList, targetFolder)
    setDraftList((prev) => [...prev, created])
    setActiveId(created.id)
    setSelectedGroupIdx(0)
    if (targetFolder) {
      setExpandedFolders((prev) => new Set([...prev, targetFolder]))
    }
    setAddConditionDialogOpen(false)
    setAlertError(null)
  }

  const handleCreateFolder = () => {
    const folderName = nextUniqueName(folders, "分组")
    setFolders((prev) => [...prev, folderName])
    setExpandedFolders((prev) => new Set([...prev, folderName]))
    setAlertError(null)
  }

  const handleConfirmRenameFolder = () => {
    if (!renameFolderTarget) return
    const nextName = renameFolderValue.trim()
    if (!nextName) return
    if (nextName !== renameFolderTarget && folders.includes(nextName)) {
      setAlertError(`分组名称「${nextName}」已存在`)
      return
    }
    setFolders((prev) => prev.map((f) => (f === renameFolderTarget ? nextName : f)))
    setDraftList((prev) =>
      prev.map((c) => ((c.folder?.trim() ?? "") === renameFolderTarget ? { ...c, folder: nextName } : c)),
    )
    setExpandedFolders((prev) => {
      const next = new Set(prev)
      if (next.has(renameFolderTarget)) {
        next.delete(renameFolderTarget)
        next.add(nextName)
      }
      return next
    })
    setRenameFolderTarget(null)
    setRenameFolderValue("")
    setAlertError(null)
  }

  const handleConfirmDeleteFolder = () => {
    if (!deleteFolderTarget) return
    const target = deleteFolderTarget
    setFolders((prev) => prev.filter((f) => f !== target))
    setDraftList((prev) =>
      prev.map((c) => ((c.folder?.trim() ?? "") === target ? { ...c, folder: "" } : c)),
    )
    setExpandedFolders((prev) => {
      const next = new Set(prev)
      next.delete(target)
      return next
    })
    setDeleteFolderTarget(null)
  }

  const handleMoveConditionToFolder = (condId: string, folderName: string) => {
    setDraftList((prev) => prev.map((c) => (c.id === condId ? { ...c, folder: folderName } : c)))
    if (folderName) {
      setExpandedFolders((prev) => new Set([...prev, folderName]))
    }
    setDraggingCondId(null)
    setDragOverFolder(null)
  }

  const handleCopyCondition = (cond: DataConditionDef) => {
    const baseCopyName = `${cond.name || "未命名条件"}(副本)`
    let copyName = baseCopyName
    const used = new Set(draftList.map((c) => c.name))
    let suffix = 2
    while (used.has(copyName)) {
      copyName = `${cond.name || "未命名条件"}(副本${suffix})`
      suffix += 1
    }
    const cloned: DataConditionDef = {
      ...structuredClone(cond),
      id: nextId("cond"),
      name: copyName,
    }
    setDraftList((prev) => [...prev, cloned])
    setActiveId(cloned.id)
    setSelectedGroupIdx(0)
    setAlertError(null)
  }

  const handleDeleteCondition = (cond: DataConditionDef) => {
    const next = draftList.filter((item) => item.id !== cond.id)
    setDraftList(next)
    if (activeCondition?.id === cond.id) {
      setActiveId(next[0]?.id ?? "")
      setSelectedGroupIdx(0)
    }
    setAlertError(null)
  }

  const handleSave = () => {
    const normalized = draftList.map((cond, idx) => ({
      ...cond,
      name: cond.name.trim() || `条件${idx + 1}`,
      folder: cond.folder?.trim() ?? "",
    }))
    // DEF-DATA-19: validate every condition before saving so empty-field/empty-group rules cannot slip through.
    for (const cond of normalized) {
      const check = validateDataConditionDef(cond)
      if (!check.ok) {
        setActiveId(cond.id)
        setAlertError(`条件「${cond.name}」配置不完整：${check.error}`)
        return
      }
    }
    setAlertError(null)
    onSave(normalized, folders)
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("dt:data-conditions-updated", {
          detail: { conditions: normalized, folders },
        }),
      )
    }
    onOpenChange(false)
  }

  const renderConditionRow = (cond: DataConditionDef, indented: boolean) => {
    const isActive = activeCondition?.id === cond.id
    return (
      <div
        key={cond.id}
        draggable
        onDragStart={(e) => {
          setDraggingCondId(cond.id)
          e.dataTransfer.effectAllowed = "move"
          e.dataTransfer.setData("text/plain", cond.id)
        }}
        onDragEnd={() => {
          setDraggingCondId(null)
          setDragOverFolder(null)
        }}
        className={cn(
          "group flex h-8 items-center justify-between gap-1 text-[13px] transition-colors",
          indented ? "pl-8 pr-2.5" : "pl-4 pr-2.5",
          isActive
            ? "bg-[var(--accent-surface)] text-primary"
            : "text-card-foreground hover:bg-secondary",
        )}
      >
        <button
          type="button"
          onClick={() => {
            setActiveId(cond.id)
            setSelectedGroupIdx(0)
            setAlertError(null)
          }}
          className="min-w-0 flex-1 truncate text-left focus-visible:outline-none"
        >
          {cond.name || "未命名条件"}
        </button>
        <div
          className={cn(
            "flex shrink-0 items-center gap-1 transition-opacity",
            isActive
              ? "opacity-80 hover:opacity-100"
              : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
          )}
        >
          <button
            type="button"
            aria-label={`复制${cond.name}`}
            onClick={(e) => {
              e.stopPropagation()
              handleCopyCondition(cond)
            }}
            className="inline-flex size-5 items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:text-foreground"
          >
            <ShanhaibiCopyItemIcon className="size-3.5" />
          </button>
          <button
            type="button"
            aria-label={`删除${cond.name}`}
            onClick={(e) => {
              e.stopPropagation()
              handleDeleteCondition(cond)
            }}
            className="inline-flex size-5 items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:text-destructive"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    )
  }

  const activeGroups = activeCondition?.groups ?? []
  const hasAnyRules = activeGroups.some((g) => g.rules.length > 0)

  return (
    <div className="relative flex min-h-0 flex-1 overflow-hidden bg-popover">
      {/* 左侧全高侧栏（1:1 复刻图2：蓝按钮「+ 添加条件」+「新建数据条件分组」+ 搜索框 + 分组条件树，分割线直通底部） */}
      <div className="flex w-[224px] shrink-0 flex-col border-r border-border bg-background">
        <div className="flex items-center gap-2 px-3 pt-3 pb-2.5">
          <Button
            type="button"
            size="sm"
            className="h-9 flex-1 rounded-[3px] bg-primary px-3 text-[13px] font-normal text-white hover:bg-primary/90"
            onClick={handleClickAddCondition}
          >
            <Plus className="mr-1 size-3.5" aria-hidden="true" />
            添加条件
          </Button>
          <button
            type="button"
            title="新建数据条件分组"
            aria-label="新建数据条件分组"
            onClick={handleCreateFolder}
            className="inline-flex size-9 shrink-0 items-center justify-center rounded-[3px] border border-input bg-secondary text-card-foreground transition-colors hover:border-primary hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <ShanhaibiGroupPlusIcon className="size-4" />
          </button>
        </div>

        <div className="px-3 pb-2.5">
          <div className="relative">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={searchKeyword}
              onChange={(e) => setSearchKeyword(e.target.value)}
              placeholder="输入关键词搜索"
              aria-label="搜索条件关键词"
              className="h-8 rounded-[2px] border-input bg-transparent pl-8 text-xs text-foreground placeholder:text-muted-foreground focus-visible:border-primary"
            />
          </div>
        </div>

        {/* 条件分组树（空列表与搜索无结果均保持干净空白，1:1 对齐图2及 step_282_shot_1 / step_298_shot_4） */}
        <div
          className={cn(
            "flex-1 overflow-y-auto pb-3",
            dragOverFolder === "__root__" && "bg-primary/5",
          )}
          onDragOver={(e) => {
            if (!draggingCondId) return
            e.preventDefault()
            setDragOverFolder("__root__")
          }}
          onDragLeave={() => {
            if (dragOverFolder === "__root__") setDragOverFolder(null)
          }}
          onDrop={(e) => {
            e.preventDefault()
            const cid = draggingCondId || e.dataTransfer.getData("text/plain")
            if (cid) handleMoveConditionToFolder(cid, "")
          }}
        >
          {folderEntries.visibleFolders.map(({ folderName, allCount, items }) => {
            const expanded = expandedFolders.has(folderName)
            const hasChildren = allCount > 0
            return (
              <div key={folderName} className="select-none">
                <div
                  onDragOver={(e) => {
                    if (!draggingCondId) return
                    e.preventDefault()
                    e.stopPropagation()
                    setDragOverFolder(folderName)
                  }}
                  onDragLeave={() => {
                    if (dragOverFolder === folderName) setDragOverFolder(null)
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    const cid = draggingCondId || e.dataTransfer.getData("text/plain")
                    if (cid) handleMoveConditionToFolder(cid, folderName)
                  }}
                  className={cn(
                    "group flex h-8 items-center gap-1 pr-2 pl-2 text-[13px] text-card-foreground transition-colors hover:bg-secondary",
                    dragOverFolder === folderName && "bg-[var(--accent-surface)] ring-1 ring-inset ring-primary",
                  )}
                >
                  <button
                    type="button"
                    aria-label={expanded ? `收起${folderName}` : `展开${folderName}`}
                    onClick={() => {
                      if (!hasChildren) return
                      setExpandedFolders((prev) => {
                        const next = new Set(prev)
                        if (next.has(folderName)) next.delete(folderName)
                        else next.add(folderName)
                        return next
                      })
                    }}
                    className={cn(
                      "inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground",
                      !hasChildren && "invisible",
                    )}
                  >
                    {expanded ? (
                      <ChevronDown className="size-3" aria-hidden="true" />
                    ) : (
                      <ChevronRight className="size-3" aria-hidden="true" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!hasChildren) return
                      setExpandedFolders((prev) => {
                        const next = new Set(prev)
                        if (next.has(folderName)) next.delete(folderName)
                        else next.add(folderName)
                        return next
                      })
                    }}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus-visible:outline-none"
                  >
                    <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span title={folderName} className="truncate">
                      {folderName}
                    </span>
                  </button>

                  <Popover
                    open={openFolderMenu === folderName}
                    onOpenChange={(open) => setOpenFolderMenu(open ? folderName : null)}
                  >
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        aria-label={`分组菜单 ${folderName}`}
                        onClick={(e) => e.stopPropagation()}
                        className={cn(
                          "inline-flex size-6 shrink-0 items-center justify-center rounded-[2px] text-muted-foreground transition-colors hover:text-primary",
                          openFolderMenu === folderName && "text-primary",
                        )}
                      >
                        <ShanhaibiThreeDotsIcon className="size-3.5" />
                      </button>
                    </PopoverTrigger>
                    <PopoverContent
                      side="bottom"
                      align="end"
                      sideOffset={2}
                      className="z-[75] w-28 rounded-[3px] border-border bg-secondary p-1 text-xs text-card-foreground shadow-xl"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setOpenFolderMenu(null)
                          setRenameFolderTarget(folderName)
                          setRenameFolderValue(folderName)
                        }}
                        className="flex w-full items-center rounded-[2px] px-2.5 py-1.5 text-left transition-colors hover:bg-accent hover:text-foreground"
                      >
                        重命名
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenFolderMenu(null)
                          setDeleteFolderTarget(folderName)
                        }}
                        className="flex w-full items-center rounded-[2px] px-2.5 py-1.5 text-left transition-colors hover:bg-accent hover:text-destructive"
                      >
                        删除
                      </button>
                    </PopoverContent>
                  </Popover>
                </div>

                {expanded && items.length > 0 ? (
                  <div>{items.map((cond) => renderConditionRow(cond, true))}</div>
                ) : null}
              </div>
            )
          })}

          {/* 未分组条件直接显示在根节点（无多余「默认分组」标题，1:1 对齐 live 山海鲸） */}
          {folderEntries.visibleUngrouped.map((cond) => renderConditionRow(cond, false))}
        </div>
      </div>

      {/* 右侧主区域 + 底部栏（1:1 复刻图2：底栏位于右侧主区内，左侧分割线直通窗口底边） */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-popover">
        {alertError ? (
          <div className="border-b border-border px-5 py-2">
            <Alert variant="destructive" className="py-1.5">
              <AlertCircle className="size-3.5" aria-hidden="true" />
              <AlertDescription className="text-xs">{alertError}</AlertDescription>
            </Alert>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {!activeCondition ? (
            /* 空状态：与图2 (media_1797077292447_7ea2b500.jpg) 及 step_282_shot_1 完全一致的干净深色空白画布 */
            <div className="flex-1" />
          ) : (
            <div className="flex min-h-0 flex-1 flex-col px-5 pt-4 pb-4">
              {/* 右侧顶栏：条件名称 + 新建条件 + 新建分组（严格 1:1 对齐 step_288_shot_2 / step_304_shot_3） */}
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-[240px] max-w-[460px] flex-1 items-center gap-3">
                  <Label htmlFor={condNameId} className="shrink-0 text-[13px] font-normal text-card-foreground">
                    条件名称：
                  </Label>
                  <Input
                    id={condNameId}
                    aria-label="条件名称"
                    value={activeCondition.name}
                    onChange={(e) => updateActive({ name: e.target.value })}
                    placeholder="请输入条件名称"
                    className="h-8 rounded-[2px] border-input bg-transparent px-3 text-[13px] text-foreground placeholder:text-muted-foreground focus-visible:border-primary"
                  />
                </div>

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => {
                      const curGroups = activeCondition.groups ?? []
                      if (curGroups.length === 0) {
                        updateGroups([{ id: nextId("grp"), rules: [createBlankRule()] }])
                        setSelectedGroupIdx(0)
                      } else {
                        const targetIdx = effectiveSelectedGroupIdx
                        updateGroups(
                          curGroups.map((g, i) =>
                            i === targetIdx
                              ? { ...g, rules: [...g.rules, createBlankRule()] }
                              : g,
                          ),
                        )
                      }
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-[3px] border border-border bg-secondary px-3.5 text-xs text-card-foreground transition-colors hover:border-input hover:text-primary"
                  >
                    <ShanhaibiNewConditionIcon className="size-3.5" />
                    <span>新建条件</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const nextGroups = [
                        ...(activeCondition.groups ?? []),
                        { id: nextId("grp"), rules: [createBlankRule()] },
                      ]
                      updateGroups(nextGroups)
                      setSelectedGroupIdx(nextGroups.length - 1)
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-[3px] border border-border bg-secondary px-3.5 text-xs text-card-foreground transition-colors hover:border-input hover:text-primary"
                  >
                    <ShanhaibiGroupPlusIcon className="size-3.5" />
                    <span>新建分组</span>
                  </button>
                </div>
              </div>

              {/* 山海鲸 1:1 八列规则表格 */}
              <div className="flex min-h-0 flex-1 flex-col">
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-xs">
                    <thead>
                      <tr className="border border-input bg-transparent text-card-foreground">
                        <th className="w-[72px] border-r border-input px-2 py-2.5 text-center font-normal">
                          组间关系
                        </th>
                        <th className="w-[72px] border-r border-input px-2 py-2.5 text-center font-normal">
                          组内关系
                        </th>
                        <th className="min-w-[140px] border-r border-input px-2.5 py-2.5 text-center font-normal">
                          数据表/项目参数
                        </th>
                        <th className="min-w-[120px] border-r border-input px-2.5 py-2.5 text-center font-normal">
                          字段/参数
                        </th>
                        <th className="min-w-[152px] border-r border-input px-2.5 py-2.5 text-center font-normal">
                          判断方式
                        </th>
                        <th className="min-w-[116px] border-r border-input px-2.5 py-2.5 text-center font-normal">
                          条件
                        </th>
                        <th className="min-w-[120px] border-r border-input px-2.5 py-2.5 text-center font-normal">
                          值
                        </th>
                        <th className="w-[92px] px-2 py-2.5 text-center font-normal">操作</th>
                      </tr>
                    </thead>

                    {hasAnyRules ? (
                      <tbody className="border-x border-b border-input">
                        {activeGroups.map((grp, grpIdx) =>
                          grp.rules.map((rawRule, ruleIdx) => {
                            const rule = rawRule as ExtendedDataConditionRule
                            const srcId = rule.sourceId ?? ""
                            const availableFields = sourceFieldsMap.get(srcId) ?? []
                            const selector: ConditionSelector = rule.selector
                              ? mapConditionSelector(rule.selector)
                              : "any"
                            const operatorValue = normalizeOperatorValue(rule.operator)

                            const updateRule = (patch: Partial<ExtendedDataConditionRule>) => {
                              updateGroups(
                                activeGroups.map((g, i) =>
                                  i === grpIdx
                                    ? {
                                        ...g,
                                        rules: g.rules.map((r, ri) =>
                                          ri === ruleIdx ? { ...r, ...patch } : r,
                                        ),
                                      }
                                    : g,
                                ),
                              )
                            }

                            const sourceLabel = (() => {
                              if (!srcId) return ""
                              if (srcId === "$current") return "当前组件数据"
                              if (srcId === "builtin:project-params") return "项目参数"
                              if (srcId.includes(":")) {
                                const [sid, tid] = srcId.split(":", 2)
                                const dsMatch = dataSources.find((d) => d.id === sid)
                                const tblMatch =
                                  resolvedTablesBySourceId
                                    .get(sid)
                                    ?.find((t) => t.id === tid) ??
                                  dsMatch?.tables?.find((t) => t.id === tid)
                                if (tblMatch?.name) return tblMatch.name
                                if (dsMatch) return dsMatch.name
                              }
                              return dataSources.find((d) => d.id === srcId)?.name ?? srcId
                            })()

                            const specialFieldMatch = CONDITION_SPECIAL_FIELDS.find(
                              (sp) => sp.value === rule.field,
                            )
                            const fieldLabel = specialFieldMatch
                              ? specialFieldMatch.label
                              : rule.field || ""

                            const selectorLabel =
                              CONDITION_SELECTORS.find((s) => s.value === selector)?.label ??
                              SHANHAIBI_JUDGE_MODES.find((s) => s.value === selector)?.label ??
                              "任一条数据"

                            const operatorLabel =
                              CONDITION_OPERATORS.find((o) => o.value === operatorValue)?.label ??
                              ""

                            const isProjectParamsSource = srcId === "builtin:project-params"
                            const fieldChoices: { value: string; label: string }[] =
                              isProjectParamsSource
                                ? projectParams
                                    .filter((p) => Boolean(p.key))
                                    .map((p) => ({ value: p.key, label: p.key }))
                                : [
                                    ...CONDITION_SPECIAL_FIELDS.map((sp) => ({
                                      value: sp.value,
                                      label: sp.label,
                                    })),
                                    ...availableFields.map((f) => ({ value: f, label: f })),
                                  ]
                            if (
                              rule.field &&
                              !fieldChoices.some((opt) => opt.value === rule.field)
                            ) {
                              fieldChoices.push({ value: rule.field, label: fieldLabel })
                            }

                            const isLastGroup = grpIdx === activeGroups.length - 1
                            const isLastInGroup = ruleIdx === grp.rules.length - 1

                            return (
                              <tr
                                key={rule.id ?? `${grp.id}-${ruleIdx}`}
                                onClick={() => setSelectedGroupIdx(grpIdx)}
                                className={cn(
                                  "transition-colors",
                                  !isLastGroup && isLastInGroup && "border-b border-border",
                                )}
                              >
                                {/* 1. 组间关系（按组 rowspan 合并 + 右侧竖向分组线，严格对齐 step_304_shot_3） */}
                                {ruleIdx === 0 ? (
                                  <td
                                    rowSpan={grp.rules.length}
                                    className="relative px-2 py-2.5 text-center align-middle text-xs text-card-foreground"
                                  >
                                    <span>{grpIdx > 0 ? "或者" : ""}</span>
                                    <span
                                      aria-hidden="true"
                                      className="pointer-events-none absolute top-2.5 right-0 bottom-2.5 w-px bg-muted"
                                    />
                                  </td>
                                ) : null}

                                {/* 2. 组内关系（静态文本「并且」） */}
                                <td className="px-2 py-2.5 text-center text-xs text-card-foreground">
                                  {ruleIdx > 0 ? "并且" : ""}
                                </td>

                                {/* 3. 数据表/项目参数 */}
                                <td className="px-2.5 py-2">
                                  <Select
                                    value={srcId}
                                    onValueChange={(nextSrc) => {
                                      const nextFields = sourceFieldsMap.get(nextSrc) ?? []
                                      const isSpecial = CONDITION_SPECIAL_FIELDS.some(
                                        (sp) => sp.value === rule.field,
                                      )
                                      const keepField =
                                        nextSrc === "builtin:project-params"
                                          ? nextFields.includes(rule.field)
                                          : isSpecial || nextFields.includes(rule.field)
                                      updateRule({
                                        sourceId: nextSrc,
                                        ...(keepField ? {} : { field: "" }),
                                      })
                                    }}
                                  >
                                    <SelectTrigger
                                      size="sm"
                                      aria-label="数据来源"
                                      className="h-7 w-full rounded-[2px] border-input bg-transparent px-2 text-xs text-foreground data-[placeholder]:text-muted-foreground"
                                    >
                                      <SelectValue placeholder="请选择...">
                                        {sourceLabel || undefined}
                                      </SelectValue>
                                    </SelectTrigger>
                                    <SelectContent
                                      position="popper"
                                      className="z-[72] border border-border bg-secondary text-foreground shadow-md"
                                    >
                                      <SelectGroup>
                                        <SelectItem value="$current" className="text-xs">
                                          当前组件数据
                                        </SelectItem>
                                      </SelectGroup>
                                      {dataSources.map((ds) => {
                                        const tables = resolvedTablesBySourceId.get(ds.id) ?? []
                                        if (tables.length > 0) {
                                          return (
                                            <SelectGroup key={ds.id}>
                                              <SelectLabel className="text-[11px] font-normal text-muted-foreground">
                                                {ds.name}
                                              </SelectLabel>
                                              {srcId === ds.id ? (
                                                <SelectItem value={ds.id} className="pl-5 text-xs">
                                                  {ds.name}
                                                </SelectItem>
                                              ) : null}
                                              {tables.map((tbl) => (
                                                <SelectItem
                                                  key={`${ds.id}:${tbl.id}`}
                                                  value={`${ds.id}:${tbl.id}`}
                                                  className="pl-5 text-xs"
                                                >
                                                  {tbl.name || ds.name}
                                                </SelectItem>
                                              ))}
                                            </SelectGroup>
                                          )
                                        }
                                        return (
                                          <SelectGroup key={ds.id}>
                                            <SelectItem value={ds.id} className="text-xs">
                                              {ds.name}
                                            </SelectItem>
                                          </SelectGroup>
                                        )
                                      })}
                                      <SelectGroup>
                                        <SelectItem value="builtin:project-params" className="text-xs">
                                          项目参数
                                        </SelectItem>
                                      </SelectGroup>
                                    </SelectContent>
                                  </Select>
                                </td>

                                {/* 4. 字段/参数（单一下拉框，未选数据表时显示 <行号>/<倒数行号>/<数据条数>） */}
                                <td className="px-2.5 py-2">
                                  <Select
                                    value={rule.field}
                                    onValueChange={(nextField) => updateRule({ field: nextField })}
                                  >
                                    <SelectTrigger
                                      size="sm"
                                      aria-label="条件字段"
                                      className="h-7 w-full rounded-[2px] border-input bg-transparent px-2 text-xs text-foreground data-[placeholder]:text-muted-foreground"
                                    >
                                      <SelectValue placeholder="请选择...">
                                        {fieldLabel || undefined}
                                      </SelectValue>
                                    </SelectTrigger>
                                    <SelectContent
                                      position="popper"
                                      className="z-[72] border border-border bg-secondary text-foreground shadow-md"
                                    >
                                      <SelectGroup>
                                        {fieldChoices.length === 0 ? (
                                          <SelectItem
                                            value="__no_data__"
                                            disabled
                                            className="text-xs text-muted-foreground"
                                          >
                                            暂无数据
                                          </SelectItem>
                                        ) : (
                                          fieldChoices.map((opt) => (
                                            <SelectItem
                                              key={opt.value}
                                              value={opt.value}
                                              className="text-xs"
                                            >
                                              {opt.label}
                                            </SelectItem>
                                          ))
                                        )}
                                      </SelectGroup>
                                    </SelectContent>
                                  </Select>
                                </td>

                                {/* 5. 判断方式（5 项精确对齐 step_306_shot_4，自定义第几条支持输入行号） */}
                                <td className="px-2.5 py-2">
                                  <div className="flex items-center gap-1.5">
                                    <Select
                                      value={selector}
                                      onValueChange={(val) =>
                                        updateRule({ selector: val as ConditionSelector })
                                      }
                                    >
                                      <SelectTrigger
                                        size="sm"
                                        aria-label="匹配行方式"
                                        className="h-7 min-w-0 flex-1 rounded-[2px] border-input bg-transparent px-2 text-xs text-foreground"
                                      >
                                        <SelectValue>{selectorLabel}</SelectValue>
                                      </SelectTrigger>
                                      <SelectContent
                                      position="popper"
                                      className="z-[72] border border-border bg-secondary text-foreground shadow-md"
                                    >
                                        <SelectGroup>
                                          {SHANHAIBI_JUDGE_MODES.map((mode) => (
                                            <SelectItem
                                              key={mode.value}
                                              value={mode.value}
                                              className="text-xs"
                                            >
                                              {mode.menuLabel}
                                            </SelectItem>
                                          ))}
                                          {selector === "each" ? (
                                            <SelectItem value="each" className="text-xs">
                                              逐行匹配
                                            </SelectItem>
                                          ) : null}
                                        </SelectGroup>
                                      </SelectContent>
                                    </Select>
                                    {selector === "index" ? (
                                      <ConditionIndexDraftInput
                                        value={rule.index ?? 1}
                                        onCommit={(nextIndex) => updateRule({ index: nextIndex })}
                                      />
                                    ) : null}
                                  </div>
                                </td>

                                {/* 6. 条件（10 个运算符精确顺序，初始占位「请选择...」） */}
                                <td className="px-2.5 py-2">
                                  <Select
                                    value={operatorValue}
                                    onValueChange={(operator) => updateRule({ operator })}
                                  >
                                    <SelectTrigger
                                      size="sm"
                                      aria-label="比较运算符"
                                      className="h-7 w-full rounded-[2px] border-input bg-transparent px-2 text-xs text-foreground data-[placeholder]:text-muted-foreground"
                                    >
                                      <SelectValue placeholder="请选择...">
                                        {operatorLabel || undefined}
                                      </SelectValue>
                                    </SelectTrigger>
                                    <SelectContent
                                      position="popper"
                                      className="z-[72] border border-border bg-secondary text-foreground shadow-md"
                                    >
                                      <SelectGroup>
                                        {CONDITION_OPERATORS.map((op) => (
                                          <SelectItem
                                            key={op.value}
                                            value={op.value}
                                            className="text-xs"
                                          >
                                            {op.label}
                                          </SelectItem>
                                        ))}
                                      </SelectGroup>
                                    </SelectContent>
                                  </Select>
                                </td>

                                {/* 7. 值（始终显示输入框，占位「请输入...」，对齐 step_306_shot_7） */}
                                <td className="px-2.5 py-2">
                                  <Input
                                    value={rule.value}
                                    onChange={(e) => updateRule({ value: e.target.value })}
                                    aria-label="条件阈值"
                                    placeholder="请输入..."
                                    className="h-7 w-full rounded-[2px] border-input bg-transparent px-2 text-xs text-foreground placeholder:text-muted-foreground focus-visible:border-primary"
                                  />
                                </td>

                                {/* 8. 操作（🗑 删除） */}
                                <td className="px-2 py-2 text-center">
                                  <button
                                    type="button"
                                    aria-label={`删除规则 ${ruleIdx + 1}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      const nextGroups = activeGroups
                                        .map((g, i) =>
                                          i === grpIdx
                                            ? {
                                                ...g,
                                                rules: g.rules.filter((_, ri) => ri !== ruleIdx),
                                              }
                                            : g,
                                        )
                                        .filter((g) => g.rules.length > 0)
                                      updateGroups(nextGroups)
                                    }}
                                    className="inline-flex items-center gap-1.5 rounded-[2px] px-1.5 py-1 text-xs text-card-foreground transition-colors hover:bg-accent hover:text-destructive"
                                  >
                                    <Trash2 className="size-3.5" aria-hidden="true" />
                                    <span>删除</span>
                                  </button>
                                </td>
                              </tr>
                            )
                          }),
                        )}
                      </tbody>
                    ) : null}
                  </table>
                </div>

                {/* 条件已有名称但尚无规则时的居中空态插画 +「请先添加条件」（严格对齐 step_288_shot_2） */}
                {!hasAnyRules ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 py-12">
                    <ShanhaibiEmptyRulesIllustration />
                    <span className="text-[13px] text-muted-foreground">请先添加条件</span>
                  </div>
                ) : null}
              </div>
            </div>
          )}
        </div>

        {/* 右侧底栏：左下「💡 如何设置数据条件」直达官方文档 + 右下「取消」「确认」（1:1 对齐图2） */}
        <footer className="flex shrink-0 items-center justify-between border-t border-border bg-popover px-5 py-3">
          <a
            href="https://www.shanhaibi.com/docs/v1/isz9fh/"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-primary transition-colors hover:text-primary"
          >
            <Lightbulb className="size-3.5" aria-hidden="true" />
            <span>如何设置数据条件</span>
          </a>
          <div className="flex items-center gap-3">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-9 min-w-[90px] rounded-[3px] bg-secondary px-5 text-[13px] font-normal text-foreground hover:bg-accent hover:text-foreground"
              onClick={() => onOpenChange(false)}
            >
              取消
            </Button>
            <Button
              type="button"
              size="sm"
              aria-label="确认 (保存条件 / 确定)"
              className="h-9 min-w-[90px] rounded-[3px] bg-primary px-5 text-[13px] font-normal text-white hover:bg-primary/90"
              onClick={handleSave}
            >
              确认
            </Button>
          </div>
        </footer>
      </div>

      {/* 子弹窗 1：存在分组时点击「+ 添加条件」弹出「添加条件（选择分组）」（1:1 对齐 step_286_shot_4） */}
      {addConditionDialogOpen ? (
        <dialog
          open
          aria-label="添加条件分组选择"
          className="absolute inset-0 z-[65] m-0 flex size-full max-h-none max-w-none items-center justify-center border-0 bg-transparent p-0 text-inherit"
        >
          <button
            type="button"
            aria-label="关闭添加条件遮罩"
            onClick={() => setAddConditionDialogOpen(false)}
            className="absolute inset-0 bg-black/45"
          />
          <div className="relative z-10 w-[388px] rounded-[4px] border border-border bg-popover px-6 py-5 shadow-[var(--dialog-shadow)]">
            <div className="relative mb-5 flex items-center justify-center">
              <h3 className="text-[15px] font-normal text-foreground">添加条件</h3>
              <button
                type="button"
                aria-label="关闭添加条件弹窗"
                onClick={() => setAddConditionDialogOpen(false)}
                className="absolute top-0 right-0 inline-flex size-6 items-center justify-center text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
            <div className="mb-6 flex items-center gap-4">
              <span className="w-12 shrink-0 text-[13px] text-card-foreground">分组</span>
              <Select
                value={addConditionTargetFolder}
                onValueChange={setAddConditionTargetFolder}
              >
                <SelectTrigger
                  size="sm"
                  aria-label="选择条件所属分组"
                  className="h-9 flex-1 rounded-[2px] border-input bg-transparent px-3 text-[13px] text-foreground"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent
                  position="popper"
                  className="z-[75] border border-border bg-secondary text-foreground shadow-md"
                >
                  <SelectGroup>
                    <SelectItem value="__ungrouped__" className="text-xs">
                      不分组
                    </SelectItem>
                    {folders.map((folderName) => (
                      <SelectItem key={folderName} value={folderName} className="text-xs">
                        {folderName}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-center gap-3">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAddConditionDialogOpen(false)}
                className="h-8 min-w-[68px] rounded-[3px] border-input bg-transparent px-4 text-xs text-card-foreground hover:bg-accent hover:text-foreground"
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleConfirmAddConditionDialog}
                className="h-8 min-w-[68px] rounded-[3px] bg-primary px-4 text-xs text-white hover:bg-primary/90"
              >
                确认
              </Button>
            </div>
          </div>
        </dialog>
      ) : null}

      {/* 子弹窗 2：分组 ⋮ ->「重命名」弹出「重命名分组」（1:1 对齐 step_288_shot_3） */}
      {renameFolderTarget ? (
        <dialog
          open
          aria-label="重命名分组"
          className="absolute inset-0 z-[65] m-0 flex size-full max-h-none max-w-none items-center justify-center border-0 bg-transparent p-0 text-inherit"
        >
          <button
            type="button"
            aria-label="关闭重命名分组遮罩"
            onClick={() => setRenameFolderTarget(null)}
            className="absolute inset-0 bg-black/45"
          />
          <div className="relative z-10 w-[388px] rounded-[4px] border border-border bg-popover px-5 py-4 shadow-[var(--dialog-shadow)]">
            <div className="mb-3 flex items-center justify-between">
              <label htmlFor={renameInputId} className="text-[13px] font-normal text-foreground">
                重命名分组
              </label>
              <button
                type="button"
                aria-label="关闭重命名分组弹窗"
                onClick={() => setRenameFolderTarget(null)}
                className="inline-flex size-6 items-center justify-center text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            </div>
            <Input
              id={renameInputId}
              autoFocus
              aria-label="分组名称"
              value={renameFolderValue}
              onChange={(e) => setRenameFolderValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleConfirmRenameFolder()
                if (e.key === "Escape") setRenameFolderTarget(null)
              }}
              className="mb-4 h-9 rounded-[2px] border-primary bg-transparent px-3 text-[13px] text-foreground focus-visible:border-primary"
            />
            <div className="flex items-center justify-end gap-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setRenameFolderTarget(null)}
                className="h-8 min-w-[64px] rounded-[3px] border-input bg-transparent px-4 text-xs text-card-foreground hover:bg-accent hover:text-foreground"
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleConfirmRenameFolder}
                className="h-8 min-w-[64px] rounded-[3px] bg-primary px-4 text-xs text-white hover:bg-primary/90"
              >
                确认
              </Button>
            </div>
          </div>
        </dialog>
      ) : null}

      {/* 子弹窗 3：分组 ⋮ ->「删除」确认框（1:1 对齐 step_314_shot_3） */}
      {deleteFolderTarget ? (
        <dialog
          open
          aria-label="删除分组确认"
          className="absolute inset-0 z-[65] m-0 flex size-full max-h-none max-w-none items-center justify-center border-0 bg-transparent p-0 text-inherit"
        >
          <button
            type="button"
            aria-label="关闭删除分组确认遮罩"
            onClick={() => setDeleteFolderTarget(null)}
            className="absolute inset-0 bg-black/45"
          />
          <div className="relative z-10 w-[412px] rounded-[4px] border border-border bg-popover px-6 py-5 shadow-[var(--dialog-shadow)]">
            <div className="mb-5 flex items-center gap-3">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-[#e6a23c] text-xs font-bold text-black/85">
                !
              </span>
              <p className="text-[13px] leading-relaxed text-foreground">
                删除分组后，组内的数据条件将变为未分组，是否继续？
              </p>
            </div>
            <div className="flex items-center justify-end gap-2.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setDeleteFolderTarget(null)}
                className="h-8 min-w-[64px] rounded-[3px] border-input bg-transparent px-4 text-xs text-card-foreground hover:bg-accent hover:text-foreground"
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleConfirmDeleteFolder}
                className="h-8 min-w-[64px] rounded-[3px] bg-primary px-4 text-xs text-white hover:bg-primary/90"
              >
                确认
              </Button>
            </div>
          </div>
        </dialog>
      ) : null}
    </div>
  )
}
