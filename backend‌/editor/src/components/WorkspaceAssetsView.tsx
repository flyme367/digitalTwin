import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  FolderPlus,
  History,
  Layers,
  Link2,
  Pencil,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  Upload,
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
import { Card, CardContent, CardFooter } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  assetFoldersApi,
  assetReferencesApi,
  assetTemplatesApi,
  assetTrashApi,
  assetVersionsApi,
  authApi,
  multipartUploadsApi,
  projectsApi,
  type AssetCategory,
  type AssetFolder,
  type AssetReferencesWireResult,
  type AssetTemplate,
  type AssetVersionWireItem,
  type AuthSessionWireResult,
} from "@/lib/api"
import {
  ASSET_CATEGORY_LABELS,
  buildAssetFolderTree,
  buildUploadedAssetTemplateInput,
  collectDescendantFolderIds,
  filterAssetTemplatesByFolder,
  formatAssetByteSize,
  prepareAssetFileForUpload,
} from "@/lib/assetFolderTree"
import { subscribeAuthChanged } from "@/lib/authSession"
import {
  clearAllResumableUploads,
  listResumableUploads,
  type ResumableUploadEntry,
} from "@/lib/projects"
import { cn } from "@/lib/utils"
import { loadAssetScope, loadWorkspaceSettings } from "@/lib/workspaceSettings"

const UPLOAD_ACCEPT =
  ".glb,.gltf,.obj,.obj3,.stl,.ply,.splat,.hdr,.ktx2,.dds,.geojson,.json,.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm"

type ConfirmAction =
  | { kind: "delete-template"; id: string; name: string }
  | { kind: "delete-folder"; id: string; name: string; childCount: number }
  | { kind: "batch-delete"; ids: string[] }
  | { kind: "purge-template"; id: string; name: string }
  | { kind: "purge-folder"; id: string; name: string }
  | { kind: "empty-trash" }

const CATEGORY_OPTIONS: Array<{ key: "all" | AssetCategory; label: string }> = [
  { key: "all", label: "全部分类" },
  { key: "3d", label: "3D 模型/场景" },
  { key: "media", label: "媒体素材" },
  { key: "chart", label: "图表组件" },
  { key: "text", label: "文本组件" },
  { key: "control", label: "交互控件" },
  { key: "map", label: "地图组件" },
  { key: "topology", label: "拓扑组件" },
  { key: "suite", label: "组件套件" },
  { key: "shape", label: "形状图元" },
]

export function WorkspaceAssetsView() {
  const [folders, setFolders] = useState<AssetFolder[]>([])
  const [templates, setTemplates] = useState<AssetTemplate[]>([])
  const [trashFolders, setTrashFolders] = useState<AssetFolder[]>([])
  const [trashTemplates, setTrashTemplates] = useState<AssetTemplate[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [tab, setTab] = useState<"active" | "trash">("active")
  const [selectedFolderId, setSelectedFolderId] = useState<"all" | "root" | string>("all")
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set())
  const [categoryFilter, setCategoryFilter] = useState<"all" | AssetCategory>("all")
  const [search, setSearch] = useState("")
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState("")
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null)
  const [renamingFolderDraft, setRenamingFolderDraft] = useState("")
  const [renamingAssetId, setRenamingAssetId] = useState<string | null>(null)
  const [renamingAssetDraft, setRenamingAssetDraft] = useState("")
  const [selectedAssetIds, setSelectedAssetIds] = useState<Set<string>>(() => new Set())
  const [uploading, setUploading] = useState<{ label: string; percent: number } | null>(null)
  const [dropActive, setDropActive] = useState(false)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null)
  const [authSession, setAuthSession] = useState<AuthSessionWireResult | null>(null)
  const [resumableUploads, setResumableUploads] = useState<ResumableUploadEntry[]>(() =>
    listResumableUploads(),
  )
  const [confirmRefsState, setConfirmRefsState] = useState<{
    key: string
    loading: boolean
    data?: AssetReferencesWireResult
    error?: string
  } | null>(null)
  const [refDialog, setRefDialog] = useState<{
    template: AssetTemplate
    loading: boolean
    data?: AssetReferencesWireResult
    error?: string
  } | null>(null)
  const [versionDialog, setVersionDialog] = useState<{
    template: AssetTemplate
    loading: boolean
    items: AssetVersionWireItem[]
    error?: string
  } | null>(null)
  const [restoreVersionConfirm, setRestoreVersionConfirm] = useState<{
    template: AssetTemplate
    version: AssetVersionWireItem
  } | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const fallbackScope = loadAssetScope()
  const ownerScope = authSession?.effectiveOwnerScope ?? fallbackScope

  const loadAll = useCallback(async () => {
    setLoading(true)
    setError("")
    try {
      const [nextFolders, nextTemplates, trash] = await Promise.all([
        assetFoldersApi.list(),
        assetTemplatesApi.list(),
        assetTrashApi.list(),
      ])
      setFolders(nextFolders)
      setTemplates(nextTemplates)
      setTrashFolders(trash.folders)
      setTrashTemplates(trash.templates)
      setExpandedIds((prev) => {
        if (prev.size > 0) return prev
        return new Set(nextFolders.map((f) => f.id))
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "加载资产失败")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    const syncAll = () => {
      authApi
        .session()
        .then((session) => {
          if (!cancelled) setAuthSession(session)
        })
        .catch(() => {
          if (!cancelled) setAuthSession(null)
        })
      Promise.all([assetFoldersApi.list(), assetTemplatesApi.list(), assetTrashApi.list()])
        .then(([nextFolders, nextTemplates, trash]) => {
          if (cancelled) return
          setFolders(nextFolders)
          setTemplates(nextTemplates)
          setTrashFolders(trash.folders)
          setTrashTemplates(trash.templates)
          setExpandedIds((prev) => {
            if (prev.size > 0) return prev
            return new Set(nextFolders.map((f) => f.id))
          })
        })
        .catch((cause) => {
          if (cancelled) return
          setError(cause instanceof Error ? cause.message : "加载资产失败")
        })
    }
    syncAll()
    const unsubscribe = subscribeAuthChanged(syncAll)
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (
      !confirmAction ||
      (confirmAction.kind !== "delete-template" &&
        confirmAction.kind !== "purge-template" &&
        confirmAction.kind !== "delete-folder" &&
        confirmAction.kind !== "purge-folder")
    ) {
      return
    }
    const key = `${confirmAction.kind}:${confirmAction.id}`
    const isFolder =
      confirmAction.kind === "delete-folder" || confirmAction.kind === "purge-folder"
    let cancelled = false
    const promise = isFolder
      ? assetReferencesApi.folder(confirmAction.id)
      : assetReferencesApi.template(confirmAction.id)
    promise
      .then((data) => {
        if (!cancelled) setConfirmRefsState({ key, loading: false, data })
      })
      .catch((cause) => {
        if (!cancelled) {
          setConfirmRefsState({
            key,
            loading: false,
            error: cause instanceof Error ? cause.message : "引用检查失败",
          })
        }
      })
    return () => {
      cancelled = true
    }
  }, [confirmAction])

  const folderTree = useMemo(() => buildAssetFolderTree(folders), [folders])
  const folderPathById = useMemo(() => {
    const map = new Map<string, string>()
    for (const row of folderTree) map.set(row.folder.id, row.pathLabel)
    return map
  }, [folderTree])

  const visibleFolderRows = useMemo(() => {
    const hiddenParents = new Set<string>()
    return folderTree.filter((row) => {
      if (row.parentId && hiddenParents.has(row.parentId)) {
        hiddenParents.add(row.folder.id)
        return false
      }
      if (row.hasChildren && !expandedIds.has(row.folder.id)) {
        hiddenParents.add(row.folder.id)
      }
      return true
    })
  }, [folderTree, expandedIds])

  const query = search.trim().toLocaleLowerCase()
  const filteredTemplates = useMemo(() => {
    const byFolder = filterAssetTemplatesByFolder(templates, folders, selectedFolderId, true)
    return byFolder.filter((tpl) => {
      if (categoryFilter !== "all" && tpl.category !== categoryFilter) return false
      if (!query) return true
      return (
        tpl.name.toLocaleLowerCase().includes(query) ||
        (tpl.description?.toLocaleLowerCase().includes(query) ?? false) ||
        (tpl.subCategory?.toLocaleLowerCase().includes(query) ?? false)
      )
    })
  }, [templates, folders, selectedFolderId, categoryFilter, query])

  const filteredTrashTemplates = useMemo(() => {
    if (!query) return trashTemplates
    return trashTemplates.filter(
      (tpl) =>
        tpl.name.toLocaleLowerCase().includes(query) ||
        (tpl.description?.toLocaleLowerCase().includes(query) ?? false),
    )
  }, [trashTemplates, query])

  const filteredTrashFolders = useMemo(() => {
    if (!query) return trashFolders
    return trashFolders.filter((f) => f.name.toLocaleLowerCase().includes(query))
  }, [trashFolders, query])

  async function handleUploadFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList)
    if (files.length === 0) return
    setError("")
    setNotice("")
    const targetFolder =
      selectedFolderId !== "all" && selectedFolderId !== "root" ? selectedFolderId : null
    try {
      const created: AssetTemplate[] = []
      const warnings: string[] = []
      let anyResumed = false
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i]!
        const prepared = await prepareAssetFileForUpload(file)
        if (prepared.warnings.length > 0) {
          warnings.push(...prepared.warnings.map((w) => `${file.name}: ${w}`))
        }
        setUploading({ label: `${prepared.fileName} (${i + 1}/${files.length})`, percent: 0 })
        const uploaded = await projectsApi.uploadAsset(prepared.blob, prepared.fileName, {
          onProgress: (p) => {
            if (p.resumed) anyResumed = true
            setUploading({
              label: `${prepared.fileName} (${i + 1}/${files.length})${p.resumed ? " · 断点续传" : ""}`,
              percent: p.percent,
            })
          },
        })
        const input = buildUploadedAssetTemplateInput(prepared.templateFile, uploaded.url, targetFolder)
        const tpl = await assetTemplatesApi.create(input)
        created.push(tpl)
      }
      setTemplates((prev) => [...created, ...prev])
      setNotice(
        warnings.length > 0
          ? `${anyResumed ? "已断点续传并入库" : "已上传并入库"} ${created.length} 项资产（${warnings[0]}）`
          : `${anyResumed ? "已断点续传并入库" : "已上传并入库"} ${created.length} 项资产`,
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "上传资产失败")
    } finally {
      setUploading(null)
      setResumableUploads(listResumableUploads())
      if (fileInputRef.current) fileInputRef.current.value = ""
    }
  }

  async function handleClearResumableUploads() {
    const entries = [...resumableUploads]
    clearAllResumableUploads()
    setResumableUploads([])
    await Promise.all(
      entries.map((entry) => multipartUploadsApi.abort(entry.uploadId).catch(() => undefined)),
    )
    setNotice("已清除未完成的分片上传记录")
  }

  function openRefDialog(tpl: AssetTemplate) {
    setRefDialog({ template: tpl, loading: true })
    assetReferencesApi
      .template(tpl.id)
      .then((data) => {
        setRefDialog((prev) =>
          prev?.template.id === tpl.id ? { template: tpl, loading: false, data } : prev,
        )
      })
      .catch((cause) => {
        setRefDialog((prev) =>
          prev?.template.id === tpl.id
            ? {
                template: tpl,
                loading: false,
                error: cause instanceof Error ? cause.message : "查询引用失败",
              }
            : prev,
        )
      })
  }

  function openVersionDialog(tpl: AssetTemplate) {
    setVersionDialog({ template: tpl, loading: true, items: [] })
    assetVersionsApi
      .list(tpl.id)
      .then((items) => {
        setVersionDialog((prev) =>
          prev?.template.id === tpl.id ? { template: tpl, loading: false, items } : prev,
        )
      })
      .catch((cause) => {
        setVersionDialog((prev) =>
          prev?.template.id === tpl.id
            ? {
                template: tpl,
                loading: false,
                items: [],
                error: cause instanceof Error ? cause.message : "加载版本历史失败",
              }
            : prev,
        )
      })
  }

  async function executeRestoreVersion() {
    const target = restoreVersionConfirm
    setRestoreVersionConfirm(null)
    if (!target) return
    try {
      const updated = await assetVersionsApi.restore(target.template.id, target.version.id)
      setTemplates((prev) => prev.map((t) => (t.id === updated.id ? updated : t)))
      setNotice(`已将「${updated.name}」回滚至 v${target.version.versionNumber}`)
      if (versionDialog?.template.id === target.template.id) {
        openVersionDialog(updated)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "回滚版本失败")
    }
  }

  async function handleCreateFolder() {
    const trimmed = newFolderName.trim()
    if (!trimmed) return
    try {
      const parentId =
        selectedFolderId !== "all" && selectedFolderId !== "root" ? selectedFolderId : null
      const created = await assetFoldersApi.create({ name: trimmed, parentId })
      setFolders((prev) => [...prev, created])
      if (parentId) {
        setExpandedIds((prev) => new Set(prev).add(parentId))
      }
      setNewFolderName("")
      setCreatingFolder(false)
      setSelectedFolderId(created.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "创建文件夹失败")
    }
  }

  async function handleRenameFolder(id: string) {
    const trimmed = renamingFolderDraft.trim()
    setRenamingFolderId(null)
    if (!trimmed) return
    try {
      const updated = await assetFoldersApi.update(id, { name: trimmed })
      setFolders((prev) => prev.map((f) => (f.id === id ? updated : f)))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "重命名文件夹失败")
    }
  }

  async function handleRenameAsset(id: string) {
    const trimmed = renamingAssetDraft.trim()
    setRenamingAssetId(null)
    if (!trimmed) return
    try {
      const updated = await assetTemplatesApi.update(id, { name: trimmed })
      setTemplates((prev) => prev.map((a) => (a.id === id ? updated : a)))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "重命名资产失败")
    }
  }

  async function handleMoveAsset(assetId: string, folderId: string | null) {
    try {
      const updated = await assetTemplatesApi.update(assetId, { folderId })
      setTemplates((prev) => prev.map((a) => (a.id === assetId ? updated : a)))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "移动资产失败")
    }
  }

  async function handleBatchMove(folderId: string | null) {
    const ids = [...selectedAssetIds]
    if (ids.length === 0) return
    try {
      const updates = await Promise.all(ids.map((id) => assetTemplatesApi.update(id, { folderId })))
      const byId = new Map(updates.map((u) => [u.id, u]))
      setTemplates((prev) => prev.map((item) => byId.get(item.id) ?? item))
      setSelectedAssetIds(new Set())
      setNotice(`已移动 ${ids.length} 项资产`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "批量移动资产失败")
    }
  }

  function requestDeleteTemplate(tpl: AssetTemplate) {
    if (!loadWorkspaceSettings().deleteConfirm) {
      void executeDeleteTemplate(tpl.id)
      return
    }
    setConfirmAction({ kind: "delete-template", id: tpl.id, name: tpl.name })
  }

  async function executeDeleteTemplate(id: string) {
    try {
      await assetTemplatesApi.remove(id)
      const removed = templates.find((t) => t.id === id)
      setTemplates((prev) => prev.filter((t) => t.id !== id))
      setSelectedAssetIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      if (removed) {
        setTrashTemplates((prev) => [{ ...removed, deletedAt: new Date().toISOString() }, ...prev])
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "删除资产失败")
    }
  }

  async function executeConfirmAction() {
    const action = confirmAction
    setConfirmAction(null)
    if (!action) return
    try {
      if (action.kind === "delete-template") {
        await executeDeleteTemplate(action.id)
      } else if (action.kind === "delete-folder") {
        await assetFoldersApi.remove(action.id)
        const removedIds = collectDescendantFolderIds(folders, action.id)
        const removedFolders = folders.filter((f) => removedIds.has(f.id))
        const removedTpls = templates.filter((t) => t.folderId && removedIds.has(t.folderId))
        setFolders((prev) => prev.filter((f) => !removedIds.has(f.id)))
        setTemplates((prev) => prev.filter((t) => !t.folderId || !removedIds.has(t.folderId)))
        const nowIso = new Date().toISOString()
        setTrashFolders((prev) => [
          ...removedFolders.map((f) => ({ ...f, deletedAt: nowIso })),
          ...prev,
        ])
        setTrashTemplates((prev) => [
          ...removedTpls.map((t) => ({ ...t, deletedAt: nowIso })),
          ...prev,
        ])
        if (removedIds.has(selectedFolderId)) setSelectedFolderId("all")
      } else if (action.kind === "batch-delete") {
        await Promise.all(action.ids.map((id) => assetTemplatesApi.remove(id)))
        const idSet = new Set(action.ids)
        const nowIso = new Date().toISOString()
        const moved = templates.filter((t) => idSet.has(t.id))
        setTemplates((prev) => prev.filter((t) => !idSet.has(t.id)))
        setTrashTemplates((prev) => [
          ...moved.map((t) => ({ ...t, deletedAt: nowIso })),
          ...prev,
        ])
        setSelectedAssetIds(new Set())
        setNotice(`已移入回收站 ${action.ids.length} 项资产`)
      } else if (action.kind === "purge-template") {
        await assetTrashApi.purgeTemplate(action.id)
        setTrashTemplates((prev) => prev.filter((t) => t.id !== action.id))
      } else if (action.kind === "purge-folder") {
        await assetTrashApi.purgeFolder(action.id)
        const removedIds = collectDescendantFolderIds(trashFolders, action.id)
        setTrashFolders((prev) => prev.filter((f) => !removedIds.has(f.id)))
        setTrashTemplates((prev) => prev.filter((t) => !t.folderId || !removedIds.has(t.folderId)))
      } else if (action.kind === "empty-trash") {
        await assetTrashApi.emptyTrash()
        setTrashFolders([])
        setTrashTemplates([])
        setNotice("资产回收站已清空")
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败")
    }
  }

  async function handleRestoreTemplate(id: string) {
    try {
      const restored = await assetTrashApi.restoreTemplate(id)
      setTrashTemplates((prev) => prev.filter((t) => t.id !== id))
      setTemplates((prev) => [restored, ...prev])
      setNotice(`已恢复资产「${restored.name}」`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "恢复资产失败")
    }
  }

  async function handleRestoreFolder(id: string) {
    try {
      await assetTrashApi.restoreFolder(id)
      await loadAll()
      setNotice("已恢复文件夹及其下属资产")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "恢复文件夹失败")
    }
  }

  const trashTotal = trashFolders.length + trashTemplates.length

  return (
    <section aria-label="我的资产" className="grid gap-4">
      <div
        className={cn(
          "grid gap-4 rounded-md transition-colors",
          dropActive && "ring-2 ring-primary/60",
        )}
        onDragOver={(e) => {
          if (tab !== "active") return
          e.preventDefault()
          setDropActive(true)
        }}
        onDragLeave={() => setDropActive(false)}
        onDrop={(e) => {
          if (tab !== "active") return
          e.preventDefault()
          setDropActive(false)
          if (e.dataTransfer.files?.length) {
            void handleUploadFiles(e.dataTransfer.files)
          }
        }}
      >
      <header className="workspace-page-head mb-0">
        <div className="workspace-page-title-group">
          <div className="flex flex-wrap items-center gap-2">
            <h1>我的资产</h1>
            <Badge variant="outline" className="rounded-full px-2 text-[10px]">
              空间：{ownerScope}
            </Badge>
            {authSession?.boundByAuth && (
              <Badge variant="secondary" className="rounded-full px-2 text-[10px] text-primary">
                账号绑定
              </Badge>
            )}
          </div>
          <p className="workspace-page-subtitle">
            {tab === "active"
              ? `${templates.length} 项私有资产 · ${folders.length} 个文件夹`
              : `回收站中共有 ${trashTotal} 项已删除资产与文件夹`}
          </p>
        </div>
        <div className="workspace-filters">
          <InputGroup className="workspace-search">
            <InputGroupInput
              type="search"
              aria-label="搜索资产"
              placeholder="搜索资产名称或描述"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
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

          <Button
            type="button"
            variant={tab === "active" ? "default" : "outline"}
            size="sm"
            onClick={() => setTab("active")}
          >
            全部资产
          </Button>
          <Button
            type="button"
            variant={tab === "trash" ? "default" : "outline"}
            size="sm"
            onClick={() => setTab("trash")}
          >
            <Trash2 data-icon="inline-start" aria-hidden="true" />
            回收站 ({trashTotal})
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadAll()}
            disabled={loading}
          >
            <RefreshCw className={cn(loading && "animate-spin")} aria-hidden="true" />
          </Button>
          {tab === "active" && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept={UPLOAD_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) void handleUploadFiles(e.target.files)
                }}
              />
              <Button
                type="button"
                size="sm"
                disabled={uploading !== null}
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload data-icon="inline-start" aria-hidden="true" />
                上传资产
              </Button>
            </>
          )}
        </div>
      </header>

      {tab === "active" && resumableUploads.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--accent-border)] bg-[var(--accent-surface)] px-3.5 py-2.5 text-xs text-foreground">
          <div className="flex items-center gap-2">
            <AlertTriangle className="size-4 shrink-0 text-primary" aria-hidden="true" />
            <span>
              检测到 {resumableUploads.length} 个未完成的大文件分片上传，重新选择同名同体积文件即可自动断点续传
            </span>
          </div>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void handleClearResumableUploads()}
          >
            清除记录
          </Button>
        </div>
      )}

      {uploading && (
        <div className="rounded-lg border border-primary/40 bg-primary/10 px-3.5 py-2.5 text-xs">
          <div className="mb-1 flex items-center justify-between">
            <span>正在上传：{uploading.label}</span>
            <span className="tabular-nums">{uploading.percent}%</span>
          </div>
          <div className="h-1.5 overflow-hidden rounded-full bg-background/60">
            <div
              className="h-full bg-primary transition-all"
              style={{ width: `${uploading.percent}%` }}
            />
          </div>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-xs text-destructive">
          {error}
        </div>
      )}
      {notice && !error && (
        <div className="rounded-lg border border-[var(--accent-border)] bg-[var(--accent-surface)] px-3.5 py-2.5 text-xs text-primary">
          {notice}
        </div>
      )}

      {tab === "active" ? (
        <div className="grid min-h-[480px] gap-4 lg:grid-cols-[240px_1fr]">
          <aside className="flex flex-col rounded-lg border border-[var(--card-border)] bg-card">
            <div className="flex items-center justify-between border-b border-border px-3 py-2 text-xs">
              <span className="font-medium">文件夹层级</span>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setCreatingFolder((prev) => !prev)}
              >
                <FolderPlus className="size-3.5" aria-hidden="true" />
                新建
              </Button>
            </div>
            {creatingFolder && (
              <div className="flex items-center gap-1 border-b border-border p-2">
                <Input
                  value={newFolderName}
                  placeholder="文件夹名称"
                  onChange={(e) => setNewFolderName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void handleCreateFolder()
                    else if (e.key === "Escape") setCreatingFolder(false)
                  }}
                  className="h-7 flex-1 text-xs"
                />
                <Button type="button" size="xs" onClick={() => void handleCreateFolder()}>
                  确定
                </Button>
              </div>
            )}
            <ScrollArea className="max-h-[560px] flex-1">
              <div className="flex flex-col py-1 text-xs">
                <button
                  type="button"
                  onClick={() => setSelectedFolderId("all")}
                  className={cn(
                    "flex h-8 items-center gap-1.5 px-3 text-left transition-colors",
                    selectedFolderId === "all"
                      ? "bg-primary/15 font-medium text-primary"
                      : "hover:bg-secondary",
                  )}
                >
                  <FolderOpen className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">全部资产 ({templates.length})</span>
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedFolderId("root")}
                  className={cn(
                    "flex h-8 items-center gap-1.5 px-3 text-left transition-colors",
                    selectedFolderId === "root"
                      ? "bg-primary/15 font-medium text-primary"
                      : "hover:bg-secondary",
                  )}
                >
                  <Folder className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">
                    未分组 ({templates.filter((t) => !t.folderId).length})
                  </span>
                </button>
                {visibleFolderRows.map((row) => {
                  const isSelected = selectedFolderId === row.folder.id
                  const isExpanded = expandedIds.has(row.folder.id)
                  const isRenaming = renamingFolderId === row.folder.id
                  const descendantCount = templates.filter(
                    (t) => t.folderId && row.descendantIds.has(t.folderId),
                  ).length
                  return (
                    <div
                      key={row.folder.id}
                      style={{ paddingLeft: `${10 + row.depth * 14}px` }}
                      className={cn(
                        "group flex h-8 items-center gap-1 pr-2 transition-colors",
                        isSelected ? "bg-primary/15 text-primary" : "hover:bg-secondary",
                      )}
                    >
                      {row.hasChildren ? (
                        <button
                          type="button"
                          aria-label={isExpanded ? "折叠文件夹" : "展开文件夹"}
                          onClick={() =>
                            setExpandedIds((prev) => {
                              const next = new Set(prev)
                              if (next.has(row.folder.id)) next.delete(row.folder.id)
                              else next.add(row.folder.id)
                              return next
                            })
                          }
                          className="shrink-0 text-muted-foreground hover:text-foreground"
                        >
                          {isExpanded ? (
                            <ChevronDown className="size-3" />
                          ) : (
                            <ChevronRight className="size-3" />
                          )}
                        </button>
                      ) : (
                        <span className="w-3 shrink-0" />
                      )}
                      {isRenaming ? (
                        <Input
                          value={renamingFolderDraft}
                          onChange={(e) => setRenamingFolderDraft(e.target.value)}
                          onBlur={() => void handleRenameFolder(row.folder.id)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void handleRenameFolder(row.folder.id)
                            else if (e.key === "Escape") setRenamingFolderId(null)
                          }}
                          className="h-6 flex-1 px-1 text-xs"
                        />
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setSelectedFolderId(row.folder.id)}
                            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                          >
                            {isSelected ? (
                              <FolderOpen className="size-3.5 shrink-0" aria-hidden="true" />
                            ) : (
                              <Folder className="size-3.5 shrink-0" aria-hidden="true" />
                            )}
                            <span className="truncate">{row.folder.name}</span>
                            <span className="ml-auto text-[10px] text-muted-foreground tabular-nums">
                              {descendantCount}
                            </span>
                          </button>
                          <div className="hidden shrink-0 items-center gap-1 group-hover:flex">
                            <button
                              type="button"
                              aria-label={`重命名文件夹 ${row.folder.name}`}
                              onClick={() => {
                                setRenamingFolderId(row.folder.id)
                                setRenamingFolderDraft(row.folder.name)
                              }}
                              className="text-muted-foreground hover:text-foreground"
                            >
                              <Pencil className="size-3" />
                            </button>
                            <button
                              type="button"
                              aria-label={`删除文件夹 ${row.folder.name}`}
                              onClick={() =>
                                setConfirmAction({
                                  kind: "delete-folder",
                                  id: row.folder.id,
                                  name: row.folder.name,
                                  childCount: descendantCount,
                                })
                              }
                              className="text-muted-foreground hover:text-destructive"
                            >
                              <Trash2 className="size-3" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )
                })}
              </div>
            </ScrollArea>
          </aside>

          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-card px-3 py-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {CATEGORY_OPTIONS.map((opt) => (
                  <Button
                    key={opt.key}
                    type="button"
                    size="xs"
                    variant={categoryFilter === opt.key ? "default" : "ghost"}
                    onClick={() => setCategoryFilter(opt.key)}
                  >
                    {opt.label}
                  </Button>
                ))}
              </div>
              {selectedAssetIds.size > 0 && (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">
                    已选 {selectedAssetIds.size} 项
                  </span>
                  <Select
                    onValueChange={(value) =>
                      void handleBatchMove(value === "__unassigned__" ? null : value)
                    }
                  >
                    <SelectTrigger size="sm" className="h-7 w-[140px] text-xs">
                      <SelectValue placeholder="批量移动到..." />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__unassigned__" className="text-xs">
                        未分组
                      </SelectItem>
                      {folderTree.map((row) => (
                        <SelectItem key={row.folder.id} value={row.folder.id} className="text-xs">
                          {row.pathLabel}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    size="xs"
                    variant="destructive"
                    onClick={() =>
                      setConfirmAction({
                        kind: "batch-delete",
                        ids: [...selectedAssetIds],
                      })
                    }
                  >
                    批量删除
                  </Button>
                </div>
              )}
            </div>

            {filteredTemplates.length === 0 ? (
              <Empty className="workspace-empty">
                <EmptyHeader>
                  <EmptyMedia variant="icon">
                    <Layers />
                  </EmptyMedia>
                  <EmptyTitle>{query ? "没有匹配的资产" : "暂无私有资产"}</EmptyTitle>
                  <EmptyDescription>
                    {query
                      ? "试试更换关键词、分类或文件夹筛选。"
                      : "点击右上角「上传资产」、拖拽文件到此区域，或在编辑器画布中保存组件到资产库。"}
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {filteredTemplates.map((tpl) => {
                  const isChecked = selectedAssetIds.has(tpl.id)
                  const isRenaming = renamingAssetId === tpl.id
                  const pathLabel = tpl.folderId ? folderPathById.get(tpl.folderId) : undefined
                  return (
                    <Card key={tpl.id} className="overflow-hidden">
                      <CardContent className="relative p-0">
                        <div className="absolute top-2 left-2 z-10">
                          <Checkbox
                            aria-label={`选择资产 ${tpl.name}`}
                            checked={isChecked}
                            onCheckedChange={(checked) => {
                              setSelectedAssetIds((prev) => {
                                const next = new Set(prev)
                                if (checked) next.add(tpl.id)
                                else next.delete(tpl.id)
                                return next
                              })
                            }}
                          />
                        </div>
                        <div className="flex h-36 items-center justify-center bg-muted/40">
                          {tpl.thumbnailUrl ? (
                            <img
                              src={tpl.thumbnailUrl}
                              alt=""
                              loading="lazy"
                              className="size-full object-contain"
                            />
                          ) : (
                            <Layers className="size-8 text-muted-foreground/60" aria-hidden="true" />
                          )}
                        </div>
                      </CardContent>
                      <CardFooter className="flex flex-col items-stretch gap-1.5 p-3">
                        {isRenaming ? (
                          <div className="flex items-center gap-1">
                            <Input
                              value={renamingAssetDraft}
                              onChange={(e) => setRenamingAssetDraft(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") void handleRenameAsset(tpl.id)
                                else if (e.key === "Escape") setRenamingAssetId(null)
                              }}
                              className="h-7 flex-1 text-xs"
                            />
                            <Button
                              type="button"
                              size="icon-xs"
                              aria-label="确认重命名"
                              onClick={() => void handleRenameAsset(tpl.id)}
                            >
                              <Check className="size-3.5" />
                            </Button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium">{tpl.name}</span>
                            <div className="flex shrink-0 items-center gap-1">
                              <button
                                type="button"
                                aria-label={`查看引用 ${tpl.name}`}
                                title="查看项目引用"
                                onClick={() => openRefDialog(tpl)}
                                className="text-muted-foreground hover:text-foreground"
                              >
                                <Link2 className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`版本历史 ${tpl.name}`}
                                title="版本历史"
                                onClick={() => openVersionDialog(tpl)}
                                className="text-muted-foreground hover:text-foreground"
                              >
                                <History className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`重命名 ${tpl.name}`}
                                onClick={() => {
                                  setRenamingAssetId(tpl.id)
                                  setRenamingAssetDraft(tpl.name)
                                }}
                                className="text-muted-foreground hover:text-foreground"
                              >
                                <Pencil className="size-3.5" />
                              </button>
                              <button
                                type="button"
                                aria-label={`删除 ${tpl.name}`}
                                onClick={() => requestDeleteTemplate(tpl)}
                                className="text-muted-foreground hover:text-destructive"
                              >
                                <Trash2 className="size-3.5" />
                              </button>
                            </div>
                          </div>
                        )}
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                            {ASSET_CATEGORY_LABELS[tpl.category] ?? tpl.category}
                          </Badge>
                          {pathLabel && <span className="truncate">{pathLabel}</span>}
                        </div>
                        {folderTree.length > 0 && (
                          <Select
                            value={tpl.folderId ?? "__unassigned__"}
                            onValueChange={(next) =>
                              void handleMoveAsset(tpl.id, next === "__unassigned__" ? null : next)
                            }
                          >
                            <SelectTrigger size="sm" className="h-6 text-[11px]">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__unassigned__" className="text-xs">
                                未分组
                              </SelectItem>
                              {folderTree.map((row) => (
                                <SelectItem key={row.folder.id} value={row.folder.id} className="text-xs">
                                  {row.pathLabel}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        )}
                      </CardFooter>
                    </Card>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {trashTotal > 0 && (
            <div className="flex justify-end">
              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => setConfirmAction({ kind: "empty-trash" })}
              >
                <Trash2 data-icon="inline-start" aria-hidden="true" />
                清空资产回收站
              </Button>
            </div>
          )}
          {filteredTrashFolders.length === 0 && filteredTrashTemplates.length === 0 ? (
            <Empty className="workspace-empty">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Trash2 />
                </EmptyMedia>
                <EmptyTitle>资产回收站为空</EmptyTitle>
                <EmptyDescription>软删除的文件夹和资产模板会保留在这里，可随时恢复或彻底清除。</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <div className="grid gap-3">
              {filteredTrashFolders.length > 0 && (
                <section className="grid gap-2">
                  <h2 className="text-sm font-medium text-muted-foreground">
                    已删除文件夹（{filteredTrashFolders.length}）
                  </h2>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {filteredTrashFolders.map((folder) => (
                      <Card key={folder.id} className="flex flex-row items-center justify-between gap-3 p-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-sm font-medium">
                            <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span className="truncate">{folder.name}</span>
                          </div>
                          <p className="text-[11px] text-muted-foreground">
                            删除于 {folder.deletedAt ? new Date(folder.deletedAt).toLocaleString("zh-CN") : "--"}
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            onClick={() => void handleRestoreFolder(folder.id)}
                          >
                            <RotateCcw className="size-3" aria-hidden="true" />
                            恢复
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant="destructive"
                            onClick={() =>
                              setConfirmAction({
                                kind: "purge-folder",
                                id: folder.id,
                                name: folder.name,
                              })
                            }
                          >
                            彻底删除
                          </Button>
                        </div>
                      </Card>
                    ))}
                  </div>
                </section>
              )}
              {filteredTrashTemplates.length > 0 && (
                <section className="grid gap-2">
                  <h2 className="text-sm font-medium text-muted-foreground">
                    已删除资产（{filteredTrashTemplates.length}）
                  </h2>
                  <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                    {filteredTrashTemplates.map((tpl) => (
                      <Card key={tpl.id} className="overflow-hidden">
                        <CardContent className="flex h-28 items-center justify-center bg-muted/40 p-0">
                          {tpl.thumbnailUrl ? (
                            <img src={tpl.thumbnailUrl} alt="" className="size-full object-contain opacity-75" />
                          ) : (
                            <Layers className="size-7 text-muted-foreground/60" aria-hidden="true" />
                          )}
                        </CardContent>
                        <CardFooter className="flex flex-col items-stretch gap-2 p-3">
                          <div className="truncate text-sm font-medium">{tpl.name}</div>
                          <div className="text-[11px] text-muted-foreground">
                            删除于 {tpl.deletedAt ? new Date(tpl.deletedAt).toLocaleString("zh-CN") : "--"}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              type="button"
                              size="xs"
                              variant="outline"
                              className="flex-1"
                              onClick={() => void handleRestoreTemplate(tpl.id)}
                            >
                              <RotateCcw className="size-3" aria-hidden="true" />
                              恢复
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="destructive"
                              onClick={() =>
                                setConfirmAction({
                                  kind: "purge-template",
                                  id: tpl.id,
                                  name: tpl.name,
                                })
                              }
                            >
                              彻底删除
                            </Button>
                          </div>
                        </CardFooter>
                      </Card>
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      )}

      <AlertDialog
        open={confirmAction !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmAction(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmAction?.kind === "delete-folder"
                ? "确认删除文件夹及其子项？"
                : confirmAction?.kind === "empty-trash"
                  ? "确认清空资产回收站？"
                  : confirmAction?.kind === "purge-template" || confirmAction?.kind === "purge-folder"
                    ? "确认彻底删除？"
                    : "确认删除资产？"}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="grid gap-2 text-sm text-muted-foreground">
                <p>
                  {confirmAction?.kind === "delete-folder"
                    ? `将把文件夹「${confirmAction.name}」及其所有子文件夹和 ${confirmAction.childCount} 项资产移入回收站。`
                    : confirmAction?.kind === "batch-delete"
                      ? `将选中的 ${confirmAction.ids.length} 项资产移入回收站，可在回收站中恢复。`
                      : confirmAction?.kind === "delete-template"
                        ? `将把资产「${confirmAction.name}」移入回收站，可在回收站中恢复。`
                        : confirmAction?.kind === "purge-folder"
                          ? `彻底删除文件夹「${confirmAction.name}」及其下属所有资产后将无法恢复。`
                          : confirmAction?.kind === "purge-template"
                            ? `彻底删除资产「${confirmAction.name}」后将无法恢复。`
                            : "清空后所有已删除的文件夹与资产记录将永久移除，无法恢复。"}
                </p>
                {confirmAction &&
                  (confirmAction.kind === "delete-template" ||
                    confirmAction.kind === "purge-template" ||
                    confirmAction.kind === "delete-folder" ||
                    confirmAction.kind === "purge-folder") && (() => {
                    const activeKey = `${confirmAction.kind}:${confirmAction.id}`
                    const refInfo = confirmRefsState?.key === activeKey ? confirmRefsState : null
                    if (!refInfo || refInfo.loading) {
                      return <p className="text-xs text-muted-foreground">正在检查项目引用...</p>
                    }
                    if (refInfo.error) {
                      return <p className="text-xs text-destructive">{refInfo.error}</p>
                    }
                    const refs = refInfo.data?.references ?? []
                    if (refs.length === 0) {
                      return (
                        <p className="text-xs text-emerald-600 dark:text-emerald-400">
                          当前未被任何项目引用，可安全操作。
                        </p>
                      )
                    }
                    return (
                      <div className="grid gap-1.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-700 dark:text-amber-300">
                        <div className="flex items-center gap-1.5 font-medium">
                          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>该资产正被 {refs.length} 个项目引用：</span>
                        </div>
                        <ul className="grid gap-1">
                          {refs.map((r) => (
                            <li key={r.projectId} className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium">{r.projectName}</span>
                              {r.inDraft && <Badge variant="outline" className="h-4 px-1 text-[10px]">草稿</Badge>}
                              {r.inPublished && <Badge variant="secondary" className="h-4 px-1 text-[10px]">已发布</Badge>}
                              {r.inTrash && <Badge variant="destructive" className="h-4 px-1 text-[10px]">回收站</Badge>}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )
                  })()}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void executeConfirmAction()}>
              确认
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={refDialog !== null}
        onOpenChange={(open) => {
          if (!open) setRefDialog(null)
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>项目引用反查：{refDialog?.template.name}</DialogTitle>
            <DialogDescription>
              扫描所有项目（含草稿、已发布快照与回收站）对当前资产二进制对象的引用关系。
            </DialogDescription>
          </DialogHeader>
          {refDialog?.loading ? (
            <p className="py-4 text-xs text-muted-foreground">正在扫描引用关系...</p>
          ) : refDialog?.error ? (
            <p className="py-4 text-xs text-destructive">{refDialog.error}</p>
          ) : (
            <div className="grid gap-3 text-xs">
              <div className="text-muted-foreground">
                提取到 {refDialog?.data?.assetHashes.length ?? 0} 个资源指纹
              </div>
              {(refDialog?.data?.references.length ?? 0) === 0 ? (
                <p className="rounded border border-border bg-muted/40 p-3 text-muted-foreground">
                  当前未被任何项目引用，可安全删除或清理。
                </p>
              ) : (
                <ul className="grid max-h-72 gap-2 overflow-y-auto">
                  {refDialog?.data?.references.map((r) => (
                    <li
                      key={r.projectId}
                      className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-card p-2.5"
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-foreground">{r.projectName}</span>
                        {r.inDraft && <Badge variant="outline" className="h-4 px-1 text-[10px]">草稿</Badge>}
                        {r.inPublished && <Badge variant="secondary" className="h-4 px-1 text-[10px]">已发布</Badge>}
                        {r.inTrash && <Badge variant="destructive" className="h-4 px-1 text-[10px]">回收站</Badge>}
                      </div>
                      {!r.inTrash && (
                        <a
                          href={`/editor/${encodeURIComponent(r.projectId)}`}
                          className="text-primary hover:underline"
                        >
                          打开项目
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setRefDialog(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={versionDialog !== null}
        onOpenChange={(open) => {
          if (!open) setVersionDialog(null)
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>版本历史：{versionDialog?.template.name}</DialogTitle>
            <DialogDescription>
              每次创建、重命名或修改资产都会自动保存不可变版本快照，可随时回滚。
            </DialogDescription>
          </DialogHeader>
          {versionDialog?.loading ? (
            <p className="py-4 text-xs text-muted-foreground">正在加载版本记录...</p>
          ) : versionDialog?.error ? (
            <p className="py-4 text-xs text-destructive">{versionDialog.error}</p>
          ) : (versionDialog?.items.length ?? 0) === 0 ? (
            <p className="py-4 text-xs text-muted-foreground">暂无历史版本记录。</p>
          ) : (
            <ScrollArea className="max-h-80 pr-2">
              <div className="grid gap-2">
                {versionDialog?.items.map((ver, idx) => (
                  <div
                    key={ver.id}
                    className="flex items-start justify-between gap-3 rounded-md border border-border bg-card p-3 text-xs"
                  >
                    <div className="grid gap-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={idx === 0 ? "default" : "secondary"} className="h-4 px-1.5 text-[10px]">
                          v{ver.versionNumber}
                        </Badge>
                        <span className="font-medium text-foreground">{ver.name}</span>
                        {idx === 0 && (
                          <span className="text-[10px] text-emerald-500">当前</span>
                        )}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {ver.changeNote || "无说明"} · {ver.createdBy || "本地用户"} ·{" "}
                        {formatAssetByteSize(ver.payloadByteLen)}
                      </div>
                      <div className="text-[10px] text-muted-foreground/80">
                        {new Date(ver.createdAt).toLocaleString("zh-CN")}
                      </div>
                    </div>
                    {idx > 0 && versionDialog && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          setRestoreVersionConfirm({
                            template: versionDialog.template,
                            version: ver,
                          })
                        }
                      >
                        恢复此版本
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </ScrollArea>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="sm" onClick={() => setVersionDialog(null)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={restoreVersionConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setRestoreVersionConfirm(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认回滚至 v{restoreVersionConfirm?.version.versionNumber}？</AlertDialogTitle>
            <AlertDialogDescription>
              将把资产「{restoreVersionConfirm?.template.name}」恢复为「{restoreVersionConfirm?.version.name}」，并自动生成新的版本记录，历史版本不会丢失。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void executeRestoreVersion()}>
              确认回滚
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      </div>
    </section>
  )
}
