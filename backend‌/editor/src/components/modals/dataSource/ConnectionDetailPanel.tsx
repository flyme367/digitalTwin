import { useEffect, useId, useRef, useState } from "react"
import {
  Download,
  FolderOpen,
  Lightbulb,
  Loader2,
  Pencil,
  RefreshCw,
  Settings2,
  Table2,
  Trash2,
} from "lucide-react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { DataSourceDef, DataTableDef } from "@/lib/api"
import {
  AUTO_REFRESH_NOTICE,
  getConnectorMeta,
  getConnectorThumbnailUrl,
  getSourceDataCategory,
  resolveFileCopyPolicy,
  resolveRefreshIntervalSec,
  type RuntimeEnvironmentMode,
} from "@/lib/dataEngine"
import { isSourceTableUsed, renderConnectorIcon } from "./DataSourceSidebar"
import {
  TEXT_SOURCE_MIN_REFRESH_NOTICE,
  UI_REFRESH_OPTIONS,
  clampRefreshSecondsForSource,
  downloadDataSourceFile,
  formatDateTimeLabel,
  handleInlineRenameEscape,
  isStaticTextRefreshSource,
  type ModalToastVariant,
  type UiRefreshPresetId,
} from "./types"

type CustomRefreshUnit = "sec" | "min" | "hour"

const UNIT_MULTIPLIERS: Record<CustomRefreshUnit, number> = {
  sec: 1,
  min: 60,
  hour: 3600,
}

export interface ConnectionDetailPanelProps {
  source: DataSourceDef
  runtimeMode?: RuntimeEnvironmentMode
  refreshing?: boolean
  usedSourceTableKeys?: ReadonlySet<string>
  onRenameSource: (sourceId: string, nextName: string) => void
  onUpdateRefreshPolicy: (sourceId: string, presetId: UiRefreshPresetId, customSec?: number) => void
  onEditSource: (source: DataSourceDef) => void
  onDeleteSource: (sourceId: string) => void
  onRefreshSource?: (source: DataSourceDef) => void
  onSelectTable: (sourceId: string, tableId: string) => void
  onOpenFolder?: (source: DataSourceDef) => void
  onDownloadFile?: (source: DataSourceDef) => void
  onToast?: (message: string, variant?: ModalToastVariant) => void
}

function resolveCurrentPresetId(source: DataSourceDef): UiRefreshPresetId {
  const rawPreset = String(
    source.refreshPolicy?.presetId ?? source.config?.refreshPreset ?? "",
  )
  if (source.refreshPolicy?.mode === "custom" || rawPreset === "custom") {
    return "custom"
  }
  const matchedById = UI_REFRESH_OPTIONS.find((opt) => opt.id === rawPreset)
  if (matchedById) return matchedById.id
  const sec = resolveRefreshIntervalSec(source)
  if (sec <= 0) return "none"
  const matchedBySec = UI_REFRESH_OPTIONS.find(
    (opt) => opt.id !== "custom" && opt.intervalSec === sec,
  )
  return matchedBySec ? matchedBySec.id : "custom"
}

function resolveConnectionAddressSummary(source: DataSourceDef): string {
  const cfg = (source.config ?? {}) as Record<string, unknown>
  if (source.endpoint?.trim()) return source.endpoint.trim()
  if (source.filePath?.trim()) return source.filePath.trim()
  if (typeof cfg.filename === "string" && cfg.filename.trim()) return cfg.filename.trim()
  const host = typeof cfg.host === "string" ? cfg.host.trim() : ""
  const port = cfg.port !== undefined && cfg.port !== "" ? String(cfg.port) : ""
  const db = typeof cfg.database === "string" ? cfg.database.trim() : ""
  if (host) {
    const base = port ? `${host}:${port}` : host
    return db ? `${base} / ${db}` : base
  }
  if (typeof cfg.linkId === "string" && cfg.linkId.trim()) {
    return `linkId: ${cfg.linkId.trim()}`
  }
  return "-"
}

export function ConnectionDetailPanel({
  source,
  runtimeMode = "bs",
  refreshing = false,
  usedSourceTableKeys,
  onRenameSource,
  onUpdateRefreshPolicy,
  onEditSource,
  onDeleteSource,
  onRefreshSource,
  onSelectTable,
  onOpenFolder,
  onDownloadFile,
  onToast,
}: ConnectionDetailPanelProps) {
  const refreshSelectId = useId()
  const customInputId = useId()
  const effectiveType = source.connectorType ?? source.type
  const meta = getConnectorMeta(effectiveType)
  const category = getSourceDataCategory(source)
  const isStaticFile = isStaticTextRefreshSource(source)
  const filePolicy = resolveFileCopyPolicy(
    effectiveType,
    runtimeMode,
    source.copyToProjectRoot ?? Boolean(source.config?.copyToProjectRoot),
  )

  const currentPreset = resolveCurrentPresetId(source)
  const currentSec = Math.max(
    isStaticFile ? 10 : 1,
    Math.trunc(
      Number(source.refreshPolicy?.customSec ?? source.refreshSec) || 10,
    ),
  )

  const [renaming, setRenaming] = useState(false)
  const [nameDraft, setNameDraft] = useState(source.name)
  const [customSecDraft, setCustomSecDraft] = useState<string | null>(null)
  const [customUnit, setCustomUnit] = useState<CustomRefreshUnit>("sec")
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false)
  const [failedThumbUrl, setFailedThumbUrl] = useState<string | null>(null)
  const renameInputRef = useRef<HTMLInputElement | null>(null)
  const skipRenameBlurCommitRef = useRef(false)

  useEffect(() => {
    if (!renaming) return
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
          setNameDraft(source.name)
          setRenaming(false)
        },
      })
    }
    window.addEventListener("keydown", onWindowKeyDown, true)
    return () => window.removeEventListener("keydown", onWindowKeyDown, true)
  }, [renaming, source.name])

  const commitRename = () => {
    if (skipRenameBlurCommitRef.current) {
      skipRenameBlurCommitRef.current = false
      return
    }
    const trimmed = nameDraft.trim()
    if (trimmed && trimmed !== source.name) {
      onRenameSource(source.id, trimmed)
    } else {
      setNameDraft(source.name)
    }
    setRenaming(false)
  }

  const displayedCustomValue = Math.max(1, Math.round(currentSec / UNIT_MULTIPLIERS[customUnit]))

  const commitCustomInterval = (rawValue: string, unit: CustomRefreshUnit = customUnit) => {
    const parsed = Number(rawValue)
    const totalSec =
      Number.isFinite(parsed) && parsed >= 1
        ? Math.trunc(parsed) * UNIT_MULTIPLIERS[unit]
        : UNIT_MULTIPLIERS[unit]
    const { seconds, clamped } = clampRefreshSecondsForSource(source, totalSec)
    if (clamped && isStaticFile) {
      setCustomUnit("sec")
      onToast?.(TEXT_SOURCE_MIN_REFRESH_NOTICE, "error")
    }
    setCustomSecDraft(null)
    onUpdateRefreshPolicy(source.id, "custom", seconds)
  }

  const tables: DataTableDef[] =
    source.tables && source.tables.length > 0
      ? source.tables
      : [{ id: "default", name: source.name || "table" }]

  const isWebhook = String(effectiveType).toLowerCase() === "webhook"
  const thumbUrl = getConnectorThumbnailUrl(effectiveType)
  const showThumb = Boolean(thumbUrl) && failedThumbUrl !== thumbUrl

  return (
    <div
      data-testid="ds-connection-detail"
      className="connection-layer flex h-full min-h-0 flex-col gap-4 overflow-y-auto p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          {showThumb && thumbUrl ? (
            <div className="h-10 w-[60px] shrink-0 overflow-hidden rounded-md border border-border bg-[#1b1d23]">
              <img
                src={thumbUrl}
                alt={meta.label}
                width={90}
                height={60}
                decoding="async"
                draggable={false}
                onError={() => setFailedThumbUrl(thumbUrl)}
                className="h-full w-full object-cover"
              />
            </div>
          ) : (
            <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-secondary/50 text-primary">
              {renderConnectorIcon(effectiveType, "size-5")}
            </div>
          )}
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              {renaming ? (
                <Input
                  ref={renameInputRef}
                  value={nameDraft}
                  aria-label="编辑数据源名称"
                  data-inline-rename-input="true"
                  onChange={(e) => setNameDraft(e.target.value)}
                  onBlur={commitRename}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      commitRename()
                    } else if (e.key === "Escape") {
                      e.preventDefault()
                      e.stopPropagation()
                      skipRenameBlurCommitRef.current = true
                      setNameDraft(source.name)
                      setRenaming(false)
                    }
                  }}
                  className="h-7 max-w-xs text-sm font-semibold"
                />
              ) : (
                <div className="flex items-center gap-1.5">
                  <h3 className="truncate text-base font-semibold text-foreground">
                    {source.name}
                  </h3>
                  <button
                    type="button"
                    aria-label="重命名数据源"
                    title="重命名数据源"
                    onClick={() => {
                      setNameDraft(source.name)
                      setRenaming(true)
                    }}
                    className="table-rename flex size-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-secondary hover:text-foreground"
                  >
                    <Pencil className="size-3.5" aria-hidden="true" />
                  </button>
                </div>
              )}

              <Badge variant="secondary" className="text-[11px]">
                {meta.label}
              </Badge>
              <Badge variant="outline" className="text-[11px]">
                {category === "static" ? "静态数据" : "动态数据"}
              </Badge>
              {source.unsaved ? (
                <Badge
                  variant="outline"
                  className="border-amber-500/40 bg-amber-500/15 text-[11px] text-amber-400"
                >
                  unsaved
                </Badge>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="truncate">
                连接地址/文件：<span className="text-foreground/90">{resolveConnectionAddressSummary(source)}</span>
              </span>
              <span>
                导入/更新时间：
                <span className="text-foreground/90">
                  {formatDateTimeLabel(source.lastImportedAt ?? source.updatedAt)}
                </span>
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onRefreshSource ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={refreshing}
              onClick={() => onRefreshSource(source)}
            >
              {refreshing ? (
                <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="mr-1.5 size-3.5" aria-hidden="true" />
              )}
              {isWebhook ? "立即轮询" : "立即刷新"}
            </Button>
          ) : null}

          {runtimeMode === "bs" && filePolicy.applicable ? (
            <Button
              type="button"
              size="sm"
              onClick={() => {
                if (onDownloadFile) {
                  onDownloadFile(source)
                } else {
                  const res = downloadDataSourceFile(source)
                  if (!res.ok && res.error) onToast?.(res.error, "error")
                }
              }}
            >
              <Download className="mr-1.5 size-3.5" aria-hidden="true" />
              下载文件
            </Button>
          ) : null}

          {filePolicy.canOpenFolder ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onOpenFolder?.(source)}
            >
              <FolderOpen className="mr-1.5 size-3.5" aria-hidden="true" />
              打开文件夹
            </Button>
          ) : null}

          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onEditSource(source)}
          >
            <Settings2 className="mr-1.5 size-3.5" aria-hidden="true" />
            修改数据源
          </Button>

          <Button
            type="button"
            size="sm"
            variant="destructive"
            onClick={() => setDeleteConfirmOpen(true)}
          >
            <Trash2 className="mr-1.5 size-3.5" aria-hidden="true" />
            删除数据源
          </Button>
        </div>
      </div>

      <section className="flex flex-col gap-2.5 rounded-lg border border-border bg-card/60 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <Label htmlFor={refreshSelectId} className="w-28 shrink-0 text-xs font-medium">
            数据刷新频率
          </Label>
          <select
            id={refreshSelectId}
            aria-label="数据刷新频率"
            value={currentPreset}
            onChange={(e) => {
              const nextPreset = e.target.value as UiRefreshPresetId
              if (nextPreset === "1s" && isStaticFile) {
                setCustomSecDraft(null)
                onToast?.(TEXT_SOURCE_MIN_REFRESH_NOTICE, "error")
                onUpdateRefreshPolicy(source.id, "10s")
                return
              }
              if (nextPreset === "custom") {
                const parsed = Number(customSecDraft ?? currentSec)
                const rawSec =
                  Number.isFinite(parsed) && parsed >= 1 ? Math.trunc(parsed) : 10
                const { seconds, clamped } = clampRefreshSecondsForSource(source, rawSec)
                if (clamped && isStaticFile) {
                  onToast?.(TEXT_SOURCE_MIN_REFRESH_NOTICE, "error")
                }
                setCustomSecDraft(null)
                onUpdateRefreshPolicy(source.id, "custom", seconds)
              } else {
                setCustomSecDraft(null)
                onUpdateRefreshPolicy(source.id, nextPreset)
              }
            }}
            className="h-8 w-44 rounded-lg border border-input bg-input/30 px-2.5 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            {UI_REFRESH_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id} className="bg-popover text-popover-foreground">
                {opt.label}
              </option>
            ))}
          </select>

          {currentPreset === "custom" ? (
            <div className="flex items-center gap-1.5">
              <Label htmlFor={customInputId} className="sr-only">
                自定义刷新间隔秒数
              </Label>
              <Input
                id={customInputId}
                type="number"
                min={isStaticFile && customUnit === "sec" ? 10 : 1}
                aria-label="自定义刷新频率（秒）"
                value={customSecDraft ?? String(displayedCustomValue)}
                onChange={(e) => setCustomSecDraft(e.target.value)}
                onBlur={() => commitCustomInterval(customSecDraft ?? String(displayedCustomValue))}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault()
                    commitCustomInterval(customSecDraft ?? String(displayedCustomValue))
                  }
                }}
                className="h-8 w-24 text-xs"
              />
              <select
                aria-label="自定义刷新单位"
                value={customUnit}
                onChange={(e) => {
                  const nextUnit = e.target.value as CustomRefreshUnit
                  const currentInput = customSecDraft ?? String(displayedCustomValue)
                  setCustomUnit(nextUnit)
                  commitCustomInterval(currentInput, nextUnit)
                }}
                className="h-8 rounded-lg border border-input bg-input/30 px-2 text-xs text-foreground outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
              >
                <option value="sec" className="bg-popover text-popover-foreground">
                  秒
                </option>
                <option value="min" className="bg-popover text-popover-foreground">
                  分
                </option>
                <option value="hour" className="bg-popover text-popover-foreground">
                  时
                </option>
              </select>
            </div>
          ) : null}
        </div>

        <p className="text-xs text-amber-400/90">{AUTO_REFRESH_NOTICE}</p>
      </section>

      <section className="flex flex-col gap-2 rounded-lg border border-border bg-card/60 p-4">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold text-foreground">
            包含的数据表 ({tables.length})
          </h4>
          <span className="text-[11px] text-muted-foreground">
            点击数据表查看数据明细与字段结构
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          {tables.map((tbl) => {
            const used = isSourceTableUsed(source.id, tbl, usedSourceTableKeys)
            return (
              <button
                key={tbl.id}
                type="button"
                onClick={() => onSelectTable(source.id, tbl.id)}
                className="inline-flex items-center gap-1.5 rounded-md border border-border bg-secondary/40 px-2.5 py-1.5 text-xs text-foreground transition-colors hover:border-primary/60 hover:bg-primary/10"
              >
                <Table2 className="size-3.5 text-primary" aria-hidden="true" />
                <span>{tbl.name}</span>
                {!used ? (
                  <span className="text-[10px] text-muted-foreground">(未使用)</span>
                ) : null}
              </button>
            )
          })}
        </div>
      </section>

      <section className="flex flex-col gap-2 rounded-lg border border-border/80 bg-secondary/20 p-4">
        <div className="flex items-center gap-1.5">
          <Lightbulb className="size-3.5 text-amber-400" aria-hidden="true" />
          <h4 className="text-xs font-semibold text-foreground">操作说明</h4>
        </div>
        <ol className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          <li>1. 点击左侧“添加新数据”按钮可以添加新的数据源</li>
          <li>2. 点击左侧“替换数据源”按钮可以对当前已添加的数据源进行互相替换</li>
          <li>3. 点击左侧的数据源名称可以查看对应的数据源属性（当前界面）</li>
          <li>4. 点击左侧的表格名称可以切换到对应的表格，查看或编辑数据</li>
        </ol>
      </section>

      <AlertDialog open={deleteConfirmOpen} onOpenChange={setDeleteConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除数据源</AlertDialogTitle>
            <AlertDialogDescription>
              你确定要删除这个数据源吗?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              onClick={() => {
                setDeleteConfirmOpen(false)
                onDeleteSource(source.id)
              }}
            >
              确定
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
