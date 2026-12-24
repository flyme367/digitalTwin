import { useId, useState, type FormEvent } from "react"
import { ProjectPackageField, useProjectPackage } from "@/components/ProjectPackageField"
import type { InspectProject } from "@/lib/projectDependencies"
import type { PortableOptions } from "@/lib/portableProject"
import {
  AlignCenterHorizontal,
  BarChart3,
  Box,
  ChevronDown,
  Database,
  Download,
  FileText,
  Heading,
  LogOut,
  Maximize2,
  Scan,
  Send,
  Sparkles,
} from "lucide-react"
import {
  OpAlignBottomIcon,
  OpAlignCenterHIcon,
  OpAlignHorizontalCenterIcon,
  OpAlignIcon,
  OpAlignLeftIcon,
  OpAlignMiddleVIcon,
  OpAlignRightIcon,
  OpAlignTopIcon,
  OpAlignVerticalCenterIcon,
  OpCopyIcon,
  OpDeleteIcon,
  OpDistributeBottomIcon,
  OpDistributeCenterHIcon,
  OpDistributeIcon,
  OpDistributeLeftIcon,
  OpDistributeMiddleVIcon,
  OpDistributeRightIcon,
  OpDistributeTopIcon,
  OpGroupIcon,
  OpHistoryIcon,
  OpLayerBottomIcon,
  OpLayerDownIcon,
  OpLayerIcon,
  OpLayerTopIcon,
  OpLayerUpIcon,
  OpMenuTriggerIcon,
  OpPasteIcon,
  OpRedoIcon,
  OpResourceCheckIcon,
  OpSelectAllIcon,
  OpUndoIcon,
  OpUngroupIcon,
} from "@/components/OperationMenuIcons"
import { RenameDialog } from "@/components/RenameDialog"
import {
  AssetCheckModal,
  type AssetBoardRole,
  type AssetCheckModalProps,
} from "@/components/modals/AssetCheckModal"
import { HistoryModal } from "@/components/modals/HistoryModal"
import { ProjectSettingsModal } from "@/components/modals/ProjectSettingsModal"
import { editorUrl, projectsApi, type DataSourceDef, type ProjectSettings, type ProjectWithExtras } from "@/lib/api"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Menubar,
  MenubarContent,
  MenubarGroup,
  MenubarItem,
  MenubarMenu,
  MenubarSeparator,
  MenubarShortcut,
  MenubarSub,
  MenubarSubContent,
  MenubarSubTrigger,
  MenubarTrigger,
} from "@/components/ui/menubar"
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Separator } from "@/components/ui/separator"
import { Spinner } from "@/components/ui/spinner"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type {
  AlignmentAction,
  DistributeAction,
  EditableBoard,
  LayerOrderAction,
} from "@/lib/editorTypes"
import { cn } from "@/lib/utils"

export type ToolbarHistoryEntry = {
  id: string
  label: string
  time: string
  current?: boolean
}

export type EditorToolbarProps = {
  projectId?: string
  name: string
  board?: boolean
  boardCount?: number
  boards?: EditableBoard[]
  foreboard?: EditableBoard | null
  backboard?: EditableBoard | null
  dataSources?: DataSourceDef[]
  projectSettings?: ProjectSettings
  isTwinEditMode?: boolean
  selectedIsWhaleTwin?: boolean
  dirty: boolean
  invalidName: boolean
  pending: "save" | "publish" | null
  atCapacity?: boolean
  canUndo?: boolean
  canRedo?: boolean
  historyEntries?: ToolbarHistoryEntry[]
  hasSelection?: boolean
  selectedCount?: number
  unlockedSelectedCount?: number
  visibleUnlockedSelectedCount?: number
  canPaste?: boolean
  canGroup?: boolean
  canUngroup?: boolean
  selectedLocked?: boolean
  allSelectedLocked?: boolean
  grid?: boolean
  rulers?: boolean
  guidesVisible?: boolean
  guidesLocked?: boolean
  hasCustomGuides?: boolean
  renameOpen?: boolean
  onRenameOpenChange?: (open: boolean) => void
  settingsOpen?: boolean
  onSettingsOpenChange?: (open: boolean) => void
  saveAsOpen?: boolean
  onSaveAsOpenChange?: (open: boolean) => void
  onName: (name: string) => void
  onSaveProjectSettings?: (nextSettings: ProjectSettings, nextProjectName?: string) => void | Promise<void>
  onSaveAs?: (nextName: string) => Promise<ProjectWithExtras | null | undefined>
  getExportProject?: InspectProject
  onExportDtpj?: (opts: { convertDynamicToStatic: boolean; filename: string; portable?: PortableOptions }) => Promise<void>
  onJumpToLayer?: (boardId: string, role: AssetBoardRole, layerId?: string) => void
  onReplaceAsset?: AssetCheckModalProps["onReplaceAsset"]
  onRestoredHistory?: (project: ProjectWithExtras) => void
  onBack: () => void
  onSave: () => void
  onAddBoard: () => void
  onExport?: () => void
  onExportDeployment?: () => void
  onCanvasSettings?: () => void
  onOpenDataTab?: () => void
  onAddData?: () => void
  onEditData?: () => void
  onReplaceData?: () => void
  onOpenDataConditions?: () => void
  onRefreshData?: () => void
  onUndo?: () => void
  onRedo?: () => void
  onJumpHistory?: (index: number) => void
  onCopy?: () => void
  onPaste?: () => void
  onDelete?: () => void
  onSelectAll?: () => void
  onGroupSelection?: () => void
  onUngroupSelection?: () => void
  onLayerOrder?: (action: LayerOrderAction) => void
  onAlign?: (action: AlignmentAction) => void
  onDistribute?: (action: DistributeAction) => void
  onToggleGrid?: (checked: boolean) => void
  onToggleRulers?: (checked: boolean) => void
  onToggleGuidesVisible?: (checked: boolean) => void
  onToggleGuidesLocked?: (checked: boolean) => void
  onAddCenterGuides?: () => void
  onClearGuides?: () => void
  onOpenHistory?: () => void
  onAdd3D?: () => void
  onSelectCanvas?: (mode: "2d" | "3d") => void
  onImportModel?: () => void
  onAiAddTitleSuite?: () => void
  onAiCenterSelected?: () => void
  onAiAddSampleChart?: () => void
  onFit?: () => void
  onPreview: () => void
  onPreviewHome?: () => void
  onPreviewFromStart?: () => void
  onLogoutGuest?: () => void
  onPublish: () => void
}

const menubarTriggerClass =
  "h-[34px] gap-1.5 rounded-none px-2.5 py-0 text-xs font-normal text-foreground hover:bg-secondary hover:text-foreground aria-expanded:bg-secondary aria-expanded:text-foreground [&>svg]:size-3.5 [&>svg]:shrink-0"

function isValidProjectName(value: string): boolean {
  const trimmed = value.trim()
  return Boolean(trimmed) && Array.from(trimmed).length <= 120 && !/\p{Cc}/u.test(trimmed)
}

function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return true
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const platform = nav.userAgentData?.platform ?? nav.platform ?? nav.userAgent ?? ""
  return /mac|iphone|ipad|ipod/i.test(platform)
}

const ALIGN_TOOLBAR_ITEMS: Array<{ action: AlignmentAction; label: string; Icon: typeof OpAlignTopIcon }> = [
  { action: "top", label: "顶对齐", Icon: OpAlignTopIcon },
  { action: "middle-v", label: "垂直居中对齐", Icon: OpAlignMiddleVIcon },
  { action: "bottom", label: "底对齐", Icon: OpAlignBottomIcon },
  { action: "left", label: "左对齐", Icon: OpAlignLeftIcon },
  { action: "center-x", label: "水平居中对齐", Icon: OpAlignCenterHIcon },
  { action: "right", label: "右对齐", Icon: OpAlignRightIcon },
]

const DISTRIBUTE_TOOLBAR_ITEMS: Array<{ action: DistributeAction; label: string; Icon: typeof OpDistributeTopIcon }> = [
  { action: "top", label: "按顶分布", Icon: OpDistributeTopIcon },
  { action: "middle-v", label: "垂直居中分布", Icon: OpDistributeMiddleVIcon },
  { action: "bottom", label: "按底分布", Icon: OpDistributeBottomIcon },
  { action: "left", label: "按左分布", Icon: OpDistributeLeftIcon },
  { action: "center-x", label: "水平居中分布", Icon: OpDistributeCenterHIcon },
  { action: "right", label: "按右分布", Icon: OpDistributeRightIcon },
]

export function EditorToolbar({
  projectId,
  name,
  board: _board = true,
  boardCount = 1,
  boards = [],
  foreboard = null,
  backboard = null,
  dataSources = [],
  projectSettings = {},
  isTwinEditMode = false,
  selectedIsWhaleTwin = false,
  dirty,
  invalidName,
  pending,
  atCapacity = false,
  canUndo = false,
  canRedo = false,
  historyEntries,
  hasSelection = false,
  selectedCount,
  unlockedSelectedCount,
  visibleUnlockedSelectedCount,
  canPaste = false,
  canGroup = false,
  canUngroup = false,
  selectedLocked = false,
  allSelectedLocked,
  grid: _grid = true,
  rulers: _rulers = true,
  guidesVisible: _guidesVisible = true,
  guidesLocked: _guidesLocked = false,
  hasCustomGuides: _hasCustomGuides = false,
  renameOpen: controlledRenameOpen,
  onRenameOpenChange,
  settingsOpen: controlledSettingsOpen,
  onSettingsOpenChange,
  saveAsOpen: controlledSaveAsOpen,
  onSaveAsOpenChange,
  onName,
  onSaveProjectSettings,
  onSaveAs,
  onExportDtpj,
  getExportProject,
  onJumpToLayer,
  onReplaceAsset,
  onRestoredHistory,
  onBack,
  onSave,
  onAddBoard,
  onExport,
  onExportDeployment,
  onCanvasSettings,
  onOpenDataTab,
  onAddData,
  onEditData,
  onReplaceData,
  onOpenDataConditions,
  onRefreshData,
  onUndo,
  onRedo,
  onJumpHistory,
  onCopy,
  onPaste,
  onDelete,
  onSelectAll,
  onGroupSelection,
  onUngroupSelection,
  onLayerOrder,
  onAlign,
  onDistribute,
  onToggleGrid: _onToggleGrid,
  onToggleRulers: _onToggleRulers,
  onToggleGuidesVisible: _onToggleGuidesVisible,
  onToggleGuidesLocked: _onToggleGuidesLocked,
  onAddCenterGuides: _onAddCenterGuides,
  onClearGuides: _onClearGuides,
  onOpenHistory,
  onAdd3D,
  onSelectCanvas,
  onImportModel,
  onAiAddTitleSuite,
  onAiCenterSelected,
  onAiAddSampleChart,
  onFit,
  onPreview,
  onPreviewHome,
  onPreviewFromStart,
  onLogoutGuest,
  onPublish,
}: EditorToolbarProps) {
  const [internalRenameOpen, setInternalRenameOpen] = useState(false)
  const [internalSettingsOpen, setInternalSettingsOpen] = useState(false)
  const [internalSaveAsOpen, setInternalSaveAsOpen] = useState(false)
  const [assetCheckOpen, setAssetCheckOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)

  const renameOpen = controlledRenameOpen ?? internalRenameOpen
  const setRenameOpen = (open: boolean) => {
    setInternalRenameOpen(open)
    onRenameOpenChange?.(open)
  }

  const settingsOpen = controlledSettingsOpen ?? internalSettingsOpen
  const setSettingsOpen = (open: boolean) => {
    setInternalSettingsOpen(open)
    onSettingsOpenChange?.(open)
  }

  const saveAsOpen = controlledSaveAsOpen ?? internalSaveAsOpen
  const setSaveAsOpen = (open: boolean) => {
    setInternalSaveAsOpen(open)
    onSaveAsOpenChange?.(open)
  }

  const busy = pending !== null
  const canSave = !busy && !invalidName
  const effectiveLocked = allSelectedLocked ?? selectedLocked
  const layerMutateDisabled = busy || !hasSelection || effectiveLocked
  const effectiveUnlockedCount =
    unlockedSelectedCount ?? selectedCount ?? (hasSelection && !effectiveLocked ? 1 : 0)
  const effectiveDistributeCount = visibleUnlockedSelectedCount ?? effectiveUnlockedCount
  const isMac = isMacPlatform()
  const showAlignToolbar = !isTwinEditMode && effectiveUnlockedCount >= 2
  const saveStateLabel = pending ? "保存中" : dirty ? "未保存" : "已保存"
  const avatarInitial = Array.from(name.trim())[0]?.toUpperCase() || "项"
  const visitorPasswordActive = Boolean(projectSettings.visitorConfig?.requirePassword)

  function openHistoryDialog() {
    onOpenHistory?.()
    setHistoryOpen(true)
  }

  return (
    <TooltipProvider>
      <header className="project-editor-menu flex h-9 shrink-0 items-center border-b border-border bg-card text-xs select-none">
        <div className="left-menu flex h-full items-center">
          <Menubar className="h-full gap-0 rounded-none border-0 bg-transparent p-0">
            <MenubarMenu>
              <MenubarTrigger className={menubarTriggerClass}>
                <FileText aria-hidden="true" />
                <span>项目</span>
                <ChevronDown aria-hidden="true" />
              </MenubarTrigger>
              <MenubarContent className="min-w-52">
                <MenubarGroup>
                  <MenubarItem disabled={busy || atCapacity} onSelect={onAddBoard}>
                    新建子看板(N)
                    <MenubarShortcut>⌘N</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem disabled={!canSave} onSelect={onSave}>
                    保存项目(S)
                    <MenubarShortcut>⌘S</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem
                    disabled={busy}
                    onSelect={() => {
                      if (onSaveAs) setSaveAsOpen(true)
                      else onExport?.()
                    }}
                  >
                    另存为...
                    <MenubarShortcut>Ctrl+Shift+S</MenubarShortcut>
                  </MenubarItem>
                  <MenubarSub>
                    <MenubarSubTrigger disabled={busy}>项目部署</MenubarSubTrigger>
                    <MenubarSubContent className="min-w-36">
                      <MenubarGroup>
                        <MenubarItem
                          disabled={busy}
                          onSelect={() => (onExportDeployment ?? onExport)?.()}
                        >
                          导出部署文件
                        </MenubarItem>
                        <MenubarItem
                          disabled={invalidName || busy}
                          onSelect={onPublish}
                        >
                          发布Web链接
                        </MenubarItem>
                      </MenubarGroup>
                    </MenubarSubContent>
                  </MenubarSub>
                </MenubarGroup>
                <MenubarSeparator />
                <MenubarGroup>
                  <MenubarItem disabled={busy} onSelect={() => setRenameOpen(true)}>
                    重命名(R)...
                    <MenubarShortcut>⌘R</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem disabled={busy} onSelect={() => setSettingsOpen(true)}>
                    项目设置(P)...
                    <MenubarShortcut>⌘P</MenubarShortcut>
                  </MenubarItem>
                </MenubarGroup>
                <MenubarSeparator />
                <MenubarGroup>
                  <MenubarItem disabled={busy} onSelect={onBack}>
                    关闭项目
                  </MenubarItem>
                </MenubarGroup>
              </MenubarContent>
            </MenubarMenu>

            <Separator orientation="vertical" />

            <MenubarMenu>
              <MenubarTrigger className={menubarTriggerClass}>
                <Database aria-hidden="true" />
                <span>数据</span>
                <ChevronDown aria-hidden="true" />
              </MenubarTrigger>
              <MenubarContent className="min-w-44">
                <MenubarGroup>
                  <MenubarItem
                    disabled={busy}
                    onSelect={() => (onAddData ?? onOpenDataTab)?.()}
                  >
                    添加数据...
                  </MenubarItem>
                  <MenubarItem
                    disabled={busy}
                    onSelect={() => (onEditData ?? onOpenDataTab)?.()}
                  >
                    编辑数据(D)...
                    <MenubarShortcut>⌘D</MenubarShortcut>
                  </MenubarItem>
                  {onReplaceData ? (
                    <MenubarItem
                      disabled={busy}
                      onSelect={() => onReplaceData()}
                    >
                      替换数据源...
                    </MenubarItem>
                  ) : null}
                  <MenubarItem disabled={busy} onSelect={() => onRefreshData?.()}>
                    刷新数据
                    <MenubarShortcut>⌘F5</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem
                    disabled={busy}
                    onSelect={() => (onOpenDataConditions ?? onOpenDataTab)?.()}
                  >
                    数据条件...
                  </MenubarItem>
                </MenubarGroup>
              </MenubarContent>
            </MenubarMenu>

            <Separator orientation="vertical" />

            <MenubarMenu>
              <MenubarTrigger className={menubarTriggerClass}>
                <OpMenuTriggerIcon />
                <span>操作</span>
                <ChevronDown aria-hidden="true" />
              </MenubarTrigger>
              <MenubarContent className="min-w-48">
                <MenubarGroup>
                  <MenubarItem
                    disabled={!canUndo || busy}
                    onSelect={() => onUndo?.()}
                  >
                    <OpUndoIcon />
                    撤销(Z)
                    <MenubarShortcut>{isMac ? "⌘Z" : "Ctrl + Z"}</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem
                    disabled={!canRedo || busy}
                    onSelect={() => onRedo?.()}
                  >
                    <OpRedoIcon />
                    恢复(Y)
                    <MenubarShortcut>{isMac ? "⌘Y" : "Ctrl + Y"}</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem
                    disabled={!hasSelection || busy}
                    onSelect={() => onCopy?.()}
                  >
                    <OpCopyIcon />
                    复制(C)
                    <MenubarShortcut>{isMac ? "⌘C" : "Ctrl + C"}</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem
                    disabled={!canPaste || busy}
                    onSelect={() => onPaste?.()}
                  >
                    <OpPasteIcon />
                    粘贴(V)
                    <MenubarShortcut>{isMac ? "⌘V" : "Ctrl + V"}</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem
                    disabled={layerMutateDisabled}
                    onSelect={() => onDelete?.()}
                  >
                    <OpDeleteIcon />
                    删除
                    <MenubarShortcut>{isMac ? "⌘Backspace" : "Delete"}</MenubarShortcut>
                  </MenubarItem>
                  <MenubarItem disabled={busy} onSelect={() => onSelectAll?.()}>
                    <OpSelectAllIcon />
                    全选(A)
                    <MenubarShortcut>{isMac ? "⌘A" : "Ctrl + A"}</MenubarShortcut>
                  </MenubarItem>
                  <MenubarSub>
                    <MenubarSubTrigger disabled={busy || effectiveUnlockedCount < 1}>
                      <OpLayerIcon />
                      图层
                    </MenubarSubTrigger>
                    <MenubarSubContent className="min-w-32">
                      <MenubarGroup>
                        <MenubarItem onSelect={() => onLayerOrder?.("top")}>
                          <OpLayerTopIcon />
                          置于顶层
                        </MenubarItem>
                        <MenubarItem onSelect={() => onLayerOrder?.("bottom")}>
                          <OpLayerBottomIcon />
                          置于底层
                        </MenubarItem>
                        <MenubarItem onSelect={() => onLayerOrder?.("up")}>
                          <OpLayerUpIcon />
                          上移一层
                        </MenubarItem>
                        <MenubarItem onSelect={() => onLayerOrder?.("down")}>
                          <OpLayerDownIcon />
                          下移一层
                        </MenubarItem>
                      </MenubarGroup>
                    </MenubarSubContent>
                  </MenubarSub>
                  <MenubarSub>
                    <MenubarSubTrigger disabled={busy || effectiveUnlockedCount < 1}>
                      <OpAlignIcon />
                      对齐
                    </MenubarSubTrigger>
                    <MenubarSubContent className="min-w-36">
                      <MenubarGroup>
                        <MenubarItem
                          disabled={busy || effectiveUnlockedCount !== 1}
                          onSelect={() => onAlign?.("center-h")}
                        >
                          <OpAlignHorizontalCenterIcon />
                          水平居中
                        </MenubarItem>
                        <MenubarItem
                          disabled={busy || effectiveUnlockedCount !== 1}
                          onSelect={() => onAlign?.("center-v")}
                        >
                          <OpAlignVerticalCenterIcon />
                          垂直居中
                        </MenubarItem>
                        <MenubarItem
                          disabled={busy || effectiveUnlockedCount < 2}
                          onSelect={() => onAlign?.("top")}
                        >
                          <OpAlignTopIcon />
                          顶对齐(T)
                        </MenubarItem>
                        <MenubarItem
                          disabled={busy || effectiveUnlockedCount < 2}
                          onSelect={() => onAlign?.("middle-v")}
                        >
                          <OpAlignMiddleVIcon />
                          垂直居中对齐(M)
                        </MenubarItem>
                        <MenubarItem
                          disabled={busy || effectiveUnlockedCount < 2}
                          onSelect={() => onAlign?.("bottom")}
                        >
                          <OpAlignBottomIcon />
                          底对齐(B)
                        </MenubarItem>
                        <MenubarItem
                          disabled={busy || effectiveUnlockedCount < 2}
                          onSelect={() => onAlign?.("left")}
                        >
                          <OpAlignLeftIcon />
                          左对齐(L)
                        </MenubarItem>
                        <MenubarItem
                          disabled={busy || effectiveUnlockedCount < 2}
                          onSelect={() => onAlign?.("center-x")}
                        >
                          <OpAlignCenterHIcon />
                          水平居中对齐(C)
                        </MenubarItem>
                        <MenubarItem
                          disabled={busy || effectiveUnlockedCount < 2}
                          onSelect={() => onAlign?.("right")}
                        >
                          <OpAlignRightIcon />
                          右对齐(R)
                        </MenubarItem>
                      </MenubarGroup>
                    </MenubarSubContent>
                  </MenubarSub>
                  <MenubarSub>
                    <MenubarSubTrigger disabled={busy || effectiveDistributeCount < 3}>
                      <OpDistributeIcon />
                      排列
                    </MenubarSubTrigger>
                    <MenubarSubContent className="min-w-36">
                      <MenubarGroup>
                        <MenubarItem onSelect={() => onDistribute?.("top")}>
                          <OpDistributeTopIcon />
                          按顶分布(T)
                        </MenubarItem>
                        <MenubarItem onSelect={() => onDistribute?.("middle-v")}>
                          <OpDistributeMiddleVIcon />
                          垂直居中分布(M)
                        </MenubarItem>
                        <MenubarItem onSelect={() => onDistribute?.("bottom")}>
                          <OpDistributeBottomIcon />
                          按底分布(B)
                        </MenubarItem>
                        <MenubarItem onSelect={() => onDistribute?.("left")}>
                          <OpDistributeLeftIcon />
                          按左分布(L)
                        </MenubarItem>
                        <MenubarItem onSelect={() => onDistribute?.("center-x")}>
                          <OpDistributeCenterHIcon />
                          水平居中分布(C)
                        </MenubarItem>
                        <MenubarItem onSelect={() => onDistribute?.("right")}>
                          <OpDistributeRightIcon />
                          按右分布(R)
                        </MenubarItem>
                      </MenubarGroup>
                    </MenubarSubContent>
                  </MenubarSub>
                  <MenubarItem
                    disabled={busy || !canGroup || !onGroupSelection}
                    onSelect={() => onGroupSelection?.()}
                  >
                    <OpGroupIcon />
                    合并到分组
                  </MenubarItem>
                  <MenubarItem
                    disabled={busy || !canUngroup || !onUngroupSelection}
                    onSelect={() => onUngroupSelection?.()}
                  >
                    <OpUngroupIcon />
                    取消分组
                  </MenubarItem>
                  <MenubarItem disabled={busy} onSelect={() => setAssetCheckOpen(true)}>
                    <OpResourceCheckIcon />
                    项目素材检查
                  </MenubarItem>
                  <MenubarItem disabled={busy} onSelect={openHistoryDialog}>
                    <OpHistoryIcon />
                    历史记录
                  </MenubarItem>
                </MenubarGroup>
              </MenubarContent>
            </MenubarMenu>

            <Separator orientation="vertical" />

            <MenubarMenu>
              <MenubarTrigger className={menubarTriggerClass}>
                <Box aria-hidden="true" />
                <span>3D</span>
                <ChevronDown aria-hidden="true" />
              </MenubarTrigger>
              <MenubarContent className="min-w-36">
                <MenubarGroup>
                  <MenubarItem
                    disabled={busy || atCapacity}
                    onSelect={() => onAdd3D?.()}
                  >
                    添加3D
                  </MenubarItem>
                  <MenubarItem
                    disabled={busy || isTwinEditMode || !selectedIsWhaleTwin}
                    onSelect={() => onSelectCanvas?.("3d")}
                  >
                    进入3D编辑
                  </MenubarItem>
                  <MenubarItem
                    disabled={busy || !isTwinEditMode}
                    onSelect={() => onSelectCanvas?.("2d")}
                  >
                    退出3D编辑
                  </MenubarItem>
                  <MenubarItem
                    disabled={busy || atCapacity}
                    onSelect={() => (onImportModel ?? onAdd3D)?.()}
                  >
                    导入模型
                  </MenubarItem>
                </MenubarGroup>
              </MenubarContent>
            </MenubarMenu>
          </Menubar>

          <Separator orientation="vertical" />

          <Popover open={aiOpen} onOpenChange={setAiOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className={cn(
                  "ai-assistant-item h-[34px] gap-1.5 rounded-none px-2.5 text-xs font-normal text-foreground hover:bg-secondary hover:text-foreground",
                  aiOpen && "bg-secondary"
                )}
              >
                <Sparkles data-icon="inline-start" aria-hidden="true" />
                <span>AI助手</span>
              </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-60 p-2">
              <PopoverHeader className="px-1.5 pb-1">
                <PopoverTitle className="text-xs font-medium">
                  AI 快捷助手
                </PopoverTitle>
                <PopoverDescription className="text-[11px]">
                  快速生成常用组件与智能布局
                </PopoverDescription>
              </PopoverHeader>
              <Separator />
              <div className="flex flex-col gap-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="justify-start text-xs font-normal text-card-foreground hover:text-foreground"
                  disabled={busy || atCapacity}
                  onClick={() => {
                    onAiAddTitleSuite?.()
                    setAiOpen(false)
                  }}
                >
                  <Heading data-icon="inline-start" aria-hidden="true" />
                  添加大屏标题套件
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="justify-start text-xs font-normal text-card-foreground hover:text-foreground"
                  disabled={layerMutateDisabled}
                  onClick={() => {
                    onAiCenterSelected?.()
                    setAiOpen(false)
                  }}
                >
                  <AlignCenterHorizontal data-icon="inline-start" aria-hidden="true" />
                  自动居中选中组件
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="justify-start text-xs font-normal text-card-foreground hover:text-foreground"
                  disabled={busy || atCapacity}
                  onClick={() => {
                    onAiAddSampleChart?.()
                    setAiOpen(false)
                  }}
                >
                  <BarChart3 data-icon="inline-start" aria-hidden="true" />
                  添加示例统计图表
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="justify-start text-xs font-normal text-card-foreground hover:text-foreground"
                  disabled={busy}
                  onClick={() => {
                    onFit?.()
                    setAiOpen(false)
                  }}
                >
                  <Maximize2 data-icon="inline-start" aria-hidden="true" />
                  一键适应画布
                </Button>
              </div>
            </PopoverContent>
          </Popover>

          <Separator orientation="vertical" />
        </div>

        {showAlignToolbar && (
          <div className="tools flex h-full min-w-0 flex-1 items-center justify-center overflow-x-auto px-2">
            <div className="align-toolbar flex items-center gap-0.5" aria-label="对齐与分布工具栏">
              <div className="align active flex items-center">
                {ALIGN_TOOLBAR_ITEMS.map(({ action, label, Icon }) => (
                  <Tooltip key={action}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={label}
                        title={label}
                        disabled={busy || effectiveUnlockedCount < 2}
                        onClick={() => onAlign?.(action)}
                        className="btn-wrapper flex h-[28px] w-[30px] items-center justify-center rounded-[2px] text-foreground transition-colors hover:bg-secondary hover:text-primary disabled:cursor-not-allowed disabled:text-muted-foreground/45 disabled:hover:bg-transparent"
                      >
                        <Icon className="size-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" sideOffset={6}>
                      <span>{label}</span>
                    </TooltipContent>
                  </Tooltip>
                ))}
              </div>
              <Separator orientation="vertical" className="mx-1.5 h-5" />
              <div
                className={cn(
                  "distribute flex items-center",
                  effectiveDistributeCount >= 3 && "active",
                )}
              >
                {DISTRIBUTE_TOOLBAR_ITEMS.map(({ action, label, Icon }) => (
                  <Tooltip key={action}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label={label}
                        title={label}
                        disabled={busy || effectiveDistributeCount < 3}
                        onClick={() => onDistribute?.(action)}
                        className="btn-wrapper flex h-[28px] w-[30px] items-center justify-center rounded-[2px] text-foreground transition-colors hover:bg-secondary hover:text-primary disabled:cursor-not-allowed disabled:text-muted-foreground/45 disabled:hover:bg-transparent"
                      >
                        <Icon className="size-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom" sideOffset={6}>
                      <span>{label}</span>
                    </TooltipContent>
                  </Tooltip>
                ))}
              </div>
            </div>
          </div>
        )}

        <div className="right-menu ml-auto flex items-center gap-2 pr-4">
          <output className="sr-only" aria-live="polite">{saveStateLabel}</output>

          {visitorPasswordActive && (
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-[27px] gap-1 px-2 text-xs text-card-foreground hover:text-foreground"
                >
                  <LogOut className="size-3" aria-hidden="true" />
                  登出访客账号
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-56 p-3 text-xs">
                <div className="font-medium text-foreground">访客密码保护已开启</div>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  当前项目开启了访客访问验证，可清除本地访客会话或前往项目设置管理访客。
                </p>
                <div className="mt-2.5 flex justify-end gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setSettingsOpen(true)}
                  >
                    管理访客
                  </Button>
                  {onLogoutGuest && (
                    <Button type="button" size="xs" onClick={onLogoutGuest}>
                      清除访客态
                    </Button>
                  )}
                </div>
              </PopoverContent>
            </Popover>
          )}

          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label={`${name || "未命名项目"} (${saveStateLabel})`}
                className="relative flex size-[25px] items-center justify-center rounded-full bg-[var(--editor-avatar)] text-[11px] font-medium text-primary-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => setRenameOpen(true)}
              >
                <span>{avatarInitial}</span>
                {(dirty || invalidName) && (
                  <span
                    className={cn(
                      "absolute -top-0.5 -right-0.5 size-2 rounded-full border border-card",
                      invalidName ? "bg-destructive" : "bg-primary"
                    )}
                    aria-hidden="true"
                  />
                )}
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6}>
              <span>{name || "未命名项目"} · {saveStateLabel}</span>
            </TooltipContent>
          </Tooltip>

          <Button
            type="button"
            size="sm"
            className="btn-share h-[27px] min-w-[68px] rounded-[3px] px-3 text-xs"
            disabled={invalidName || busy}
            onClick={onPublish}
          >
            {pending === "publish" ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <Send data-icon="inline-start" aria-hidden="true" />
            )}
            发布
          </Button>

          <div className="btn-play inline-flex h-[27px] min-w-[88px] items-stretch overflow-hidden rounded-[3px] border border-border bg-transparent">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-full flex-1 gap-1 rounded-none px-2 text-xs text-card-foreground hover:bg-secondary hover:text-foreground"
              disabled={busy}
              onClick={onPreview}
            >
              <Scan data-icon="inline-start" aria-hidden="true" />
              预览
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="h-full w-5 rounded-none px-0 text-card-foreground hover:bg-secondary hover:text-foreground"
                  aria-label="更多预览选项"
                  disabled={busy}
                >
                  <ChevronDown aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-auto min-w-40">
                <DropdownMenuGroup>
                  <DropdownMenuItem onSelect={onPreview}>
                    预览当前看板
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => (onPreviewFromStart ?? onPreviewHome ?? onPreview)()}
                  >
                    从头开始
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem disabled={!canSave} onSelect={onSave}>
                    保存项目(S)
                    <DropdownMenuShortcut>⌘S</DropdownMenuShortcut>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {renameOpen && (
          <RenameDialog
            subject="项目"
            currentName={name}
            onClose={() => setRenameOpen(false)}
            onRename={onName}
          />
        )}

        <Dialog open={saveAsOpen} onOpenChange={setSaveAsOpen}>
          <DialogContent className="flex max-h-[86dvh] w-[460px] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[460px]">
            {saveAsOpen && (
              <SaveAsDialogBody
                projectName={name || "未命名项目"}
                initialName={`${name || "未命名项目"} 副本`}
                onClose={() => setSaveAsOpen(false)}
                onSaveAs={onSaveAs}
                onExportDtpj={onExportDtpj}
                getExportProject={getExportProject}
                onFallbackExport={onExport}
              />
            )}
          </DialogContent>
        </Dialog>

        <ProjectSettingsModal
          open={settingsOpen}
          onOpenChange={setSettingsOpen}
          projectName={name}
          boardCount={boardCount}
          boards={boards.map((b) => ({ id: b.id, name: b.name }))}
          settings={projectSettings}
          busy={busy}
          onSaveSettings={(nextSettings, nextProjectName) => {
            if (onSaveProjectSettings) {
              return onSaveProjectSettings(nextSettings, nextProjectName)
            }
            if (nextProjectName) onName(nextProjectName)
          }}
          onCanvasSettings={onCanvasSettings}
        />

        <AssetCheckModal
          open={assetCheckOpen}
          onOpenChange={setAssetCheckOpen}
          boards={boards}
          foreboard={foreboard}
          backboard={backboard}
          dataSources={dataSources}
          onJumpToLayer={(boardId, role, layerId) => {
            onJumpToLayer?.(boardId, role, layerId)
          }}
          onReplaceAsset={onReplaceAsset}
        />

        <HistoryModal
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          projectId={projectId}
          hasPendingChanges={dirty}
          onRestoredProject={onRestoredHistory}
          entries={historyEntries}
          canUndo={canUndo}
          canRedo={canRedo}
          busy={busy}
          onUndo={onUndo}
          onRedo={onRedo}
          onJumpHistory={onJumpHistory}
        />
      </header>
    </TooltipProvider>
  )
}

function SaveAsDialogBody({
  projectName,
  initialName,
  onClose,
  onSaveAs,
  onExportDtpj,
  getExportProject,
  onFallbackExport,
}: {
  projectName: string
  initialName: string
  onClose: () => void
  onSaveAs?: (nextName: string) => Promise<ProjectWithExtras | null | undefined>
  getExportProject?: InspectProject
  onExportDtpj?: (opts: { convertDynamicToStatic: boolean; filename: string; portable?: PortableOptions }) => Promise<void>
  onFallbackExport?: () => void
}) {
  const saveAsInputId = useId()
  const exportStaticId = useId()
  const packageState = useProjectPackage()
  const exportFilenameId = useId()
  const [mode, setMode] = useState<"export" | "clone">("export")
  const [convertDynamicToStatic, setConvertDynamicToStatic] = useState(false)
  const [exportFilename, setExportFilename] = useState(projectName)
  const [saveAsName, setSaveAsName] = useState(initialName)
  const [saveAsInvalid, setSaveAsInvalid] = useState(false)
  const [saveAsPending, setSaveAsPending] = useState(false)
  const [saveAsError, setSaveAsError] = useState("")
  const [savedAsProject, setSavedAsProject] = useState<ProjectWithExtras | null>(null)

  async function submitSaveAs(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (mode === "export") {
      const safeName = exportFilename.trim()
      if (!isValidProjectName(safeName)) {
        setSaveAsInvalid(true)
        return
      }
      const editorId =
        typeof window !== "undefined"
          ? /^\/editor\/([\w-]+)\/?$/.exec(window.location.pathname)?.[1]
          : undefined
      if (!editorId) {
        onClose()
        onFallbackExport?.()
        return
      }
      setSaveAsPending(true)
      setSaveAsError("")
      try {
        const finalFilename = `${safeName}.dtpj`
        if (onExportDtpj) {
          await onExportDtpj({
            convertDynamicToStatic,
            filename: finalFilename,
            portable: packageState.options,
          })
        } else {
          await projectsApi.exportDtpj(editorId, {
            convertDynamicToStatic,
            filename: finalFilename,
            portable: packageState.options,
          })
        }
        onClose()
      } catch (cause) {
        setSaveAsError(cause instanceof Error ? cause.message : "项目导出失败，请重试。")
      } finally {
        setSaveAsPending(false)
      }
      return
    }

    const trimmed = saveAsName.trim()
    if (!isValidProjectName(trimmed)) {
      setSaveAsInvalid(true)
      return
    }
    if (!onSaveAs) {
      onClose()
      onFallbackExport?.()
      return
    }
    setSaveAsPending(true)
    setSaveAsError("")
    try {
      const created = await onSaveAs(trimmed)
      if (created?.id) {
        setSavedAsProject(created)
      } else {
        onClose()
      }
    } catch (cause) {
      setSaveAsError(cause instanceof Error ? cause.message : "另存为失败，请重试。")
    } finally {
      setSaveAsPending(false)
    }
  }

  if (savedAsProject) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
          <DialogTitle className="text-sm font-semibold">另存为成功</DialogTitle>
          <DialogDescription className="text-xs">
            已成功创建项目副本「{savedAsProject.name}」。
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="m-0 mx-0 mb-0 shrink-0 rounded-none border-t border-border bg-muted/50 px-5 py-3">
          <DialogClose asChild>
            <Button type="button" variant="outline" size="sm">
              留在当前项目
            </Button>
          </DialogClose>
          <Button
            type="button"
            size="sm"
            onClick={() => window.location.assign(editorUrl(savedAsProject.id))}
          >
            打开新项目
          </Button>
        </DialogFooter>
      </div>
    )
  }

  return (
    <form onSubmit={submitSaveAs} noValidate className="flex min-h-0 flex-1 flex-col">
      <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
        <DialogTitle className="text-sm font-semibold">项目另存为</DialogTitle>
        <DialogDescription className="text-xs">
          导出工程文件、含本地素材的 ZIP，或保存工作台副本。
        </DialogDescription>
      </DialogHeader>
      <div className="flex min-h-0 flex-col gap-3.5 overflow-y-auto px-5 py-4 text-xs">
        <div className="grid grid-cols-2 gap-1.5 rounded-md border border-border bg-muted/40 p-1">
          <Button
            type="button"
            size="xs"
            variant={mode === "export" ? "default" : "ghost"}
            disabled={saveAsPending}
            onClick={() => {
              setMode("export")
              setSaveAsInvalid(false)
              setSaveAsError("")
            }}
          >
            {packageState.includeAssets ? "导出工程包 (.zip)" : "导出项目文件 (.dtpj)"}
          </Button>
          <Button
            type="button"
            size="xs"
            variant={mode === "clone" ? "default" : "ghost"}
            disabled={saveAsPending || !onSaveAs}
            onClick={() => {
              setMode("clone")
              setSaveAsInvalid(false)
              setSaveAsError("")
            }}
          >
            保存为工作台副本
          </Button>
        </div>

        {mode === "export" ? (
          <FieldGroup className="gap-3.5">
            <Field data-invalid={saveAsInvalid || undefined}>
              <FieldLabel htmlFor={exportFilenameId} className="text-xs">导出文件名</FieldLabel>
              <Input
                id={exportFilenameId}
                value={exportFilename}
                required
                maxLength={240}
                disabled={saveAsPending}
                aria-invalid={saveAsInvalid}
                className="h-8 text-xs"
                onChange={(e) => {
                  setExportFilename(e.target.value)
                  setSaveAsInvalid(false)
                }}
              />
              {saveAsInvalid && <FieldError className="text-xs">请输入 1 到 120 个字符。</FieldError>}
            </Field>
            <ProjectPackageField state={packageState} disabled={saveAsPending} getProject={getExportProject} />
            <label
              htmlFor={exportStaticId}
              className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border bg-background/60 p-3 text-xs"
            >
              <Checkbox
                id={exportStaticId}
                checked={convertDynamicToStatic}
                disabled={saveAsPending}
                onCheckedChange={(checked) => setConvertDynamicToStatic(checked === true)}
                className="mt-0.5"
              />
              <span className="grid gap-1">
                <span className="font-medium text-foreground">
                  是否将动态数据源转换为静态数据源（适用于数据库和 API）
                </span>
                <span className="text-[11px] text-muted-foreground">
                  开启后将每个动态数据表前 100 行数据快照内嵌为静态表。
                </span>
              </span>
            </label>
          </FieldGroup>
        ) : (
          <FieldGroup className="gap-3.5">
            <Field data-invalid={saveAsInvalid || undefined}>
              <FieldLabel htmlFor={saveAsInputId} className="text-xs">新项目名称</FieldLabel>
              <Input
                id={saveAsInputId}
                value={saveAsName}
                required
                maxLength={240}
                disabled={saveAsPending}
                aria-invalid={saveAsInvalid}
                className="h-8 text-xs"
                onChange={(e) => {
                  setSaveAsName(e.target.value)
                  setSaveAsInvalid(false)
                }}
              />
              {saveAsInvalid && <FieldError className="text-xs">请输入 1 到 120 个字符。</FieldError>}
            </Field>
          </FieldGroup>
        )}
        {saveAsError && <p className="text-xs text-destructive">{saveAsError}</p>}
      </div>
      <DialogFooter className="m-0 mx-0 mb-0 shrink-0 rounded-none border-t border-border bg-muted/50 px-5 py-3">
        <DialogClose asChild>
          <Button type="button" variant="outline" size="sm" disabled={saveAsPending}>
            取消
          </Button>
        </DialogClose>
        <Button type="submit" size="sm" disabled={saveAsPending}>
          {mode === "export" && <Download data-icon="inline-start" />}
          {saveAsPending ? (mode === "export" ? "导出中…" : "保存中…") : (mode === "export" ? packageState.includeAssets ? "导出 .zip" : "导出 .dtpj" : "确认另存为")}
        </Button>
      </DialogFooter>
    </form>
  )
}
