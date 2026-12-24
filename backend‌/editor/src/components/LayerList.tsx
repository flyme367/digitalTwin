import { Suspense, lazy, useEffect, useMemo, useRef, useState, type ComponentType } from "react"
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUp,
  ArrowUpToLine,
  BarChart3,
  BookmarkPlus,
  Box,
  Camera,
  ChevronsDownUp,
  ChevronsUpDown,
  ClipboardPaste,
  Cloud,
  CloudSun,
  Compass,
  Copy,
  CopyPlus,
  Database,
  Droplets,
  Eye,
  EyeOff,
  Filter,
  Flame,
  Folder,
  FolderOpen,
  FolderPlus,
  Grid3x3,
  Image,
  Layers,
  LayoutTemplate,
  Lightbulb,
  Link,
  Link2,
  Lock,
  LockOpen,
  MapPin,
  Mountain,
  Network,
  Paintbrush,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  RectangleHorizontal,
  Repeat,
  RotateCw,
  Scan,
  Sliders,
  Sparkles,
  SquarePen,
  Trash2,
  Type,
  Ungroup,
  Waves,
  X,
  type LucideIcon,
} from "lucide-react"
import {
  ShanhaibiCirclePlusIcon,
  ShanhaibiCopyDocumentIcon,
  ShanhaibiMediaAudioIcon,
  ShanhaibiMediaCarouselIcon,
  ShanhaibiMediaCarouselVideoIcon,
  ShanhaibiMediaImageIcon,
  ShanhaibiMediaMonitorIcon,
  ShanhaibiMediaPdfIcon,
  ShanhaibiMediaVideoIcon,
  ShanhaibiMoveWidgetIcon,
  ShanhaibiSubBoardIcon,
} from "@/components/BoardIcons"
import {
  WidgetActionDialogs,
  type BoardTransferDialogState,
  type GroupMergeDialogState,
} from "@/components/contextMenu/WidgetActionDialogs"
import {
  canCollapseOrExpandSelection,
  defaultCopyWidgetName,
  expandBoardContextToggleIds,
  formatWidgetBatchLabel,
  isToggleBlockedByExternalAncestor,
  resolveBoardContextMenuTargets,
  resolveBoardLayerGroupMenuState,
  type BoardLayerGroupMenuState,
} from "@/lib/canvasContextMenu"
import { canDropBoardLayer, type BoardLayerDropPosition } from "@/lib/boardGroupPanels"
import { listBoardLayerGroups } from "@/lib/layerGroups"
import { isBoardGroupPanel, resolveLayerEffectiveStates, resolveLayerParents } from "@/lib/layerHierarchy"
import { RenameDialog } from "@/components/RenameDialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuPortal,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  isWhaleTwinLayer,
  type ComponentCategoryId,
  type EditableLayer,
  type TwinSelectedTarget,
} from "@/lib/editorTypes"
import {
  appendTerrainMaterialLayer,
  cloneIndependentMaterialForNode,
  isHiddenFromMaterialTab,
  isInternalHiddenMaterial,
  isMaterialAssignableNode,
  isMaterialRemovable,
  isMaterialUnableToReplace,
  listNodesUsingMaterial,
  resyncShallowWaterOutflowPoints,
  type MaterialPaintState,
  type SurfaceAuthoringState,
} from "@/lib/twinSurfaceAuthoring"
import {
  canDeleteTwinCamera,
  canDeleteTwinNode,
  canDragTwinNode as canDragTwinNodeRule,
  canReparentTwinNode,
  isAnimationsFolderNode,
  isFunctionalAreasFolderNode,
  isLightsFolderNode,
  isParticleChildNode,
  isParticlesFolderNode,
  isPhysicsConstraintNode,
  type PathAuthoringState,
} from "@/lib/twinFxSceneAuthoring"
import {
  applyMap3dChangeToCurrentOrigin,
  applyMap3dLookAtCamera,
  canApplyOriginOnMap3dNode,
  canReorderMap3dNode,
  findMap3dRootForNode,
  getMap3dDrillStack,
  isMap3dAnyNode,
  isMap3dChildHiddenByShowChildren,
  isMap3dMeshNode,
  isMap3dRootNode,
  isMap3dSubGroupNode,
  isMap3dSubNode,
  isMap3dVisibleUnderCityOrigin,
  resolveMap3dRegionDefaultPosition,
} from "@/lib/twinMap3dAuthoring"
import { ModelContextMenuItems, ModelRoleIcon } from "@/components/model"
import {
  countModelNodeInstances,
  createLinkedMeshInstance,
  isLibraryModelManagerNode,
  isLibraryModelPieceNode,
  isModelChildHiddenByShowChildren,
  isModelPathNode,
} from "@/lib/twinModelAuthoring"
import {
  resetModelNodeAllDefaults,
  resolveNodeModelRoleDefinition,
} from "@/lib/twinModelRoleRegistry"
import {
  addPlottingChildInstance,
  canClonePlottingNode,
  canDragPlottingNode,
  canDropPlottingNode,
  canRemovePlottingNode,
  canRenamePlottingNode,
  isDataPlottingChildNode,
  isMilitaryPlotLayerNode,
  isPlottingChildNode,
  isPlottingManagerNode,
  isPlottingNode,
} from "@/lib/twinPlottingAuthoring"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  type TwinMaterialDef,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import type { WhaleMap2dPlotTool } from "@/components/WhaleMap2dEditHud"
import { isWhaleMap2dTilePreset, type Map2dSelectedTarget } from "@/lib/whaleMap2dRuntime"
import { cn } from "@/lib/utils"

const WhaleMap2dLayerTree = lazy(() =>
  import("@/components/map2d/WhaleMap2dLayerTree").then((m) => ({
    default: m.WhaleMap2dLayerTree,
  })),
)

export type { EditableLayer } from "@/lib/editorTypes"

type LayerMetadata = Partial<Pick<EditableLayer, "name" | "locked" | "hidden" | "widgetConfig">>

type LayerTreeNode = {
  layer: EditableLayer
  index: number
  children: LayerTreeNode[]
  descendants: EditableLayer[]
  ancestorIds: string[]
}

type VisibleTreeNode = {
  node: LayerTreeNode
  children: VisibleTreeNode[]
}

type RenderRow =
  | {
      kind: "group-header"
      groupId: string
      groupName: string
      groupMembers: EditableLayer[]
      isGroupCollapsed: boolean
    }
  | {
      kind: "layer"
      node: LayerTreeNode
      depth: number
      hasVisibleChildren: boolean
    }

export type LayerListProps = {
  layers: EditableLayer[]
  selectedId?: string
  selectedIds?: string[]
  board: boolean
  boardName?: string
  projectName?: string
  currentBoardId?: string
  isTwinEditMode?: boolean
  twinName?: string
  twinScene?: TwinSceneDocument | null
  selectedTwinTarget?: TwinSelectedTarget
  disabled?: boolean
  atCapacity?: boolean
  canPasteLayer?: boolean
  canPasteStyle?: boolean
  canPasteLayerInteraction?: boolean
  canPasteBoardStyle?: boolean
  canPasteBoardInteraction?: boolean
  canPasteTwinData?: boolean
  moveTargetBoards?: Array<{ id: string; name: string }>
  copyTargetBoards?: Array<{ id: string; name: string }>
  collapsed?: boolean
  onToggleCollapse?: () => void
  onSelect: (id: string | undefined) => void
  onSelectIds?: (ids: string[]) => void
  onSelectTwinTarget?: (target: TwinSelectedTarget) => void
  onUpdateTwinScene?: (updater: (prev: TwinSceneDocument) => TwinSceneDocument, label?: string) => void
  onDeleteTwinTarget?: (target: TwinSelectedTarget) => void
  activeMaterialPaint?: MaterialPaintState | null
  onStartMaterialPaint?: (materialId: string) => void
  onAssignMaterialToNode?: (nodeId: string, materialId: string) => void
  onDropPresetOnNode?: (nodeId: string, presetId: string) => void
  onDropPresetOnCamera?: (cameraId: string, presetId: string) => void
  pathAuthoring?: PathAuthoringState | null
  surfaceAuthoring?: SurfaceAuthoringState | null
  onUpdate: (id: string, patch: LayerMetadata) => void
  onReloadLayer?: (id: string) => void
  onReloadChart?: (id: string) => void
  onBatchUpdate?: (updates: { id: string; patch: LayerMetadata }[], label?: string) => void
  onDuplicate: (id: string) => void
  onPasteLayer?: () => void
  onRemove: (id: string) => void
  onRemoveMany?: (ids: string[]) => void
  onMove: (id: string, target: number) => void
  onReorderLayer?: (
    draggedId: string,
    targetId: string | null,
    position: BoardLayerDropPosition,
  ) => void
  onMoveMany?: (ids: string[], action: "top" | "bottom" | "up" | "down") => void
  onEnterTwin3D?: (id: string) => void
  onExitTwin3D?: () => void
  onGroupSelection?: () => void
  onWrapInGroup?: (ids: string[]) => string | void
  onMoveToGroup?: (ids: string[], groupId: string, groupName: string) => void
  onRenameGroup?: (groupId: string, nextName: string) => void
  onMoveLayersToBoard?: (ids: string[], targetBoardId: string, name?: string) => void
  onCopyLayersToBoard?: (ids: string[], targetBoardId: string, name?: string) => void
  onUngroupSelection?: (ids?: string[]) => void
  onCopyBoardStyle?: () => void
  onPasteBoardStyle?: () => void
  onCopyBoardInteraction?: () => void
  onPasteBoardInteraction?: () => void
  onCopyTwinData?: (nodeId: string) => void
  onPasteTwinData?: (nodeId: string) => void
  onCopyLayerStyle?: (id: string) => void
  onPasteLayerStyle?: (id: string) => void
  onCopyLayerInteraction?: (id: string) => void
  onPasteLayerInteraction?: (id: string) => void
  onSaveToAssetLibrary?: (id: string) => void
  twinSubTab?: "scene" | "material" | "helper"
  onTwinSubTabChange?: (tab: "scene" | "material" | "helper") => void
  onDrillDownMap3dRegion?: (regionNode: TwinSceneNode) => void
  onDrillUpMap3d?: (rootNode: TwinSceneNode, targetIndex: number) => void
  onReplaceSceneModel?: (nodeId: string) => void
  onExpandSceneSubmeshes?: (nodeId: string) => void
  onCreateModelPath?: (parentId: string) => void
  onSyncModelPath?: (pathNodeId: string) => void
  onSprayVegetationCluster?: (brushNodeId: string) => void
  editingMap2dLayer?: EditableLayer | null
  selectedMap2dTarget?: Map2dSelectedTarget
  onSelectMap2dTarget?: (target: Map2dSelectedTarget) => void
  onSelectMap2dTool?: (tool: WhaleMap2dPlotTool) => void
  onSelectMap2dRegion?: (adcode: string, name: string, pos?: readonly [number, number]) => void
  onUpdateMap2dLayerConfig?: (layerId: string, nextWidgetConfig: EditableLayer["widgetConfig"]) => void
  onEnterMap2dEdit?: (id: string) => void
  onExitMap2dEdit?: () => void
}

const CATEGORY_ICONS: Record<Exclude<ComponentCategoryId, "all">, LucideIcon> = {
  chart: BarChart3,
  text: Type,
  media: Image,
  control: Sliders,
  map: MapPin,
  "3d": Box,
  topology: Network,
  suite: LayoutTemplate,
}

type LayerIconComponent = LucideIcon | ComponentType<{ className?: string }>

function getMediaLayerIcon(layer: EditableLayer): LayerIconComponent | null {
  const kind = layer.media?.kind
  if (kind === "image" || layer.presetId === "media-image") return ShanhaibiMediaImageIcon
  if (kind === "video" || layer.presetId === "media-video") return ShanhaibiMediaVideoIcon
  if (kind === "monitor" || layer.presetId === "media-monitor") return ShanhaibiMediaMonitorIcon
  if (kind === "carousel" || layer.presetId === "media-carousel") return ShanhaibiMediaCarouselIcon
  if (kind === "carouselVideo" || layer.presetId === "media-carousel-video") return ShanhaibiMediaCarouselVideoIcon
  if (kind === "pdf" || layer.presetId === "media-pdf") return ShanhaibiMediaPdfIcon
  if (kind === "audio" || layer.presetId === "media-audio") return ShanhaibiMediaAudioIcon
  return null
}

function getLayerIcon(layer: EditableLayer, board: boolean): LayerIconComponent {
  const mediaIcon = getMediaLayerIcon(layer)
  if (mediaIcon) return mediaIcon
  if (layer.category && layer.category !== "all") {
    return CATEGORY_ICONS[layer.category]
  }
  return board ? RectangleHorizontal : Box
}

function formatTwinFxTargetBadge(
  node: TwinSceneNode,
  allNodes: readonly TwinSceneNode[] | undefined,
): string | null {
  const nodes = allNodes ?? []
  const resolveName = (id: string) => nodes.find((candidate) => candidate.id === id)?.name ?? id
  if (node.kind === "pathAnimation") {
    const rawId =
      typeof node.props?.targetNodeId === "string" && node.props.targetNodeId
        ? node.props.targetNodeId
        : typeof node.props?.["target-id"] === "string" && node.props["target-id"]
          ? node.props["target-id"]
          : node.parentId
    if (!rawId || rawId === node.parentId) return null
    return `→ ${resolveName(rawId)}`
  }
  if (node.kind === "layerAnimation") {
    const bindings = Array.isArray(node.props?.layerBindings)
      ? node.props.layerBindings.filter((id): id is string => typeof id === "string" && id.length > 0)
      : []
    if (bindings.length > 0) return `${bindings.length}层`
    return node.parentId ? `→ ${resolveName(node.parentId)}` : null
  }
  if (node.kind === "explodeAnimation") {
    const bindings = Array.isArray(node.props?.fragmentBindings)
      ? node.props.fragmentBindings.filter(
          (id): id is string => typeof id === "string" && id.length > 0,
        )
      : []
    if (bindings.length > 0) return `${bindings.length}片`
    return node.parentId ? `→ ${resolveName(node.parentId)}` : null
  }
  if (node.kind === "carouselAnimation") {
    const targets = Array.isArray(node.props?.targetNodeIds)
      ? node.props.targetNodeIds.filter((id): id is string => typeof id === "string" && id.length > 0)
      : []
    return targets.length > 0 ? `${targets.length}物体` : null
  }
  if (node.kind === "particleSystem") {
    if (node.props?.particleRole === "particle") return "自由粒子"
    if (node.props?.particleRole === "particle-data") return "数据粒子"
    return "粒子组"
  }
  if (node.props?.kitPieceType === "physics-constraint") {
    const rawBodyA =
      node.constraint?.bodyANodeId ?? node.props?.bodyANodeId ?? node.props?.["body-a-id"]
    const targetId =
      typeof rawBodyA === "string" && rawBodyA && rawBodyA !== "none"
        ? rawBodyA
        : typeof node.props?.targetNodeId === "string"
          ? node.props.targetNodeId
          : ""
    return targetId ? `↔ ${resolveName(targetId)}` : "待绑目标"
  }
  return null
}

export { resolveBoardLayerGroupMenuState, type BoardLayerGroupMenuState }

export function LayerList({
  layers,
  selectedId,
  selectedIds,
  board,
  boardName = "子看板1",
  projectName,
  currentBoardId,
  isTwinEditMode = false,
  twinName,
  twinScene = null,
  selectedTwinTarget = null,
  disabled = false,
  atCapacity = false,
  canPasteLayer = false,
  canPasteStyle = false,
  canPasteLayerInteraction = false,
  canPasteBoardStyle = false,
  canPasteBoardInteraction = false,
  canPasteTwinData = false,
  moveTargetBoards = [],
  copyTargetBoards = [],
  collapsed = false,
  onToggleCollapse,
  onSelect,
  onSelectIds,
  onSelectTwinTarget,
  onUpdateTwinScene,
  onDeleteTwinTarget,
  activeMaterialPaint = null,
  onStartMaterialPaint,
  onAssignMaterialToNode,
  onDropPresetOnNode,
  onDropPresetOnCamera,
  pathAuthoring = null,
  surfaceAuthoring = null,
  onUpdate,
  onReloadLayer,
  onReloadChart,
  onBatchUpdate,
  onDuplicate,
  onPasteLayer,
  onRemove,
  onRemoveMany,
  onMove,
  onReorderLayer,
  onMoveMany,
  onEnterTwin3D,
  onExitTwin3D,
  onGroupSelection,
  onWrapInGroup,
  onMoveToGroup,
  onRenameGroup,
  onMoveLayersToBoard,
  onCopyLayersToBoard,
  onUngroupSelection,
  onCopyBoardStyle,
  onPasteBoardStyle,
  onCopyBoardInteraction,
  onPasteBoardInteraction,
  onCopyTwinData,
  onPasteTwinData,
  onCopyLayerStyle,
  onPasteLayerStyle,
  onCopyLayerInteraction,
  onPasteLayerInteraction,
  onSaveToAssetLibrary,
  twinSubTab: controlledTwinSubTab,
  onTwinSubTabChange,
  onDrillDownMap3dRegion,
  onDrillUpMap3d,
  onReplaceSceneModel,
  onExpandSceneSubmeshes,
  onCreateModelPath,
  onSyncModelPath,
  onSprayVegetationCluster,
  editingMap2dLayer = null,
  selectedMap2dTarget = null,
  onSelectMap2dTarget,
  onSelectMap2dTool,
  onSelectMap2dRegion,
  onUpdateMap2dLayerConfig,
  onEnterMap2dEdit,
  onExitMap2dEdit,
}: LayerListProps) {
  const isMap2dEditMode = Boolean(editingMap2dLayer)
  const [filterOpen, setFilterOpen] = useState(false)
  const [search, setSearch] = useState("")
  const [internalTwinSubTab, setInternalTwinSubTab] = useState<"scene" | "material" | "helper">("scene")
  const twinSubTab = controlledTwinSubTab ?? internalTwinSubTab
  const setTwinSubTab = (nextTab: "scene" | "material" | "helper") => {
    setInternalTwinSubTab(nextTab)
    onTwinSubTabChange?.(nextTab)
  }
  const [inlineMatRename, setInlineMatRename] = useState<{ id: string; draft: string } | null>(null)
  const inlineMatInputRef = useRef<HTMLInputElement | null>(null)
  const inlineMatRenameId = inlineMatRename?.id
  useEffect(() => {
    if (inlineMatRenameId) {
      inlineMatInputRef.current?.focus()
      inlineMatInputRef.current?.select()
    }
  }, [inlineMatRenameId])
  const commitInlineMatRename = (matId: string, draft: string, fallbackName: string) => {
    setInlineMatRename(null)
    const trimmed = draft.trim()
    if (!trimmed || trimmed === fallbackName) return
    onUpdateTwinScene?.(
      (prev) => ({
        ...prev,
        materials: (prev.materials ?? []).map((m) =>
          m.id === matId ? { ...m, name: trimmed } : m,
        ),
      }),
      `重命名材质 ${trimmed}`,
    )
  }
  const [expanded, setExpanded] = useState(true)
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(() => new Set())
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [collapsedTwinIds, setCollapsedTwinIds] = useState<Record<string, boolean>>({})
  const [prevAutoExpandKey, setPrevAutoExpandKey] = useState<string | undefined>(undefined)
  const [prevTwinAutoExpandKey, setPrevTwinAutoExpandKey] = useState<string | undefined>(undefined)
  const [renaming, setRenaming] = useState<{
    id: string
    name: string
    twinKind?: "node" | "camera" | "material" | "group"
    pairedLayerId?: string
  } | null>(null)
  const [inlineBoardRename, setInlineBoardRename] = useState<{
    id: string
    draft: string
  } | null>(null)
  const commitInlineBoardRename = () => {
    if (!inlineBoardRename) return
    const nextName = inlineBoardRename.draft.trim()
    const targetId = inlineBoardRename.id
    setInlineBoardRename(null)
    if (!nextName) return
    const existing = layers.find((item) => item.id === targetId)
    if (!existing || existing.name === nextName) return
    onUpdate(targetId, { name: nextName })
  }
  const existingBoardGroups = useMemo(() => listBoardLayerGroups(layers), [layers])
  const [moveGroupDialog, setMoveGroupDialog] = useState<GroupMergeDialogState | null>(null)
  const [transferBoardDialog, setTransferBoardDialog] = useState<BoardTransferDialogState | null>(null)
  const [dropTarget, setDropTarget] = useState<{
    id: string | "__root__"
    position: BoardLayerDropPosition
  } | null>(null)
  const dragId = useRef<string | null>(null)
  const [twinDropTarget, setTwinDropTarget] = useState<string | null>(null)
  const [materialDropTarget, setMaterialDropTarget] = useState<string | null>(null)
  const twinDragId = useRef<string | null>(null)
  const lastClickedId = useRef<string | null>(null)
  const lastScrolledIdRef = useRef<string | undefined>(undefined)
  const lastScrolledTwinIdRef = useRef<string | undefined>(undefined)
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const twinRowRefs = useRef<Map<string, HTMLDivElement>>(new Map())
  const searchInputRef = useRef<HTMLInputElement | null>(null)

  const showSearch = filterOpen || search.length > 0
  const objectLabel = board ? "矩形" : "方块"
  const RootIcon = board ? ShanhaibiSubBoardIcon : Box

  const selectedSet = useMemo(() => {
    if (selectedIds && selectedIds.length > 0) return new Set(selectedIds)
    return selectedId ? new Set([selectedId]) : new Set<string>()
  }, [selectedId, selectedIds])

  const primarySelectedId = selectedIds?.[0] ?? selectedId
  const rootSelected = isTwinEditMode
    ? selectedTwinTarget
      ? selectedTwinTarget.kind === "scene"
      : selectedSet.size === 0
    : selectedSet.size === 0

  const {
    shadowedLayerIds,
    layerById,
    twinNodeTreeRows,
    twinCameras,
    twinMaterials,
    materialRefCounts,
    helperNodes,
  } = useMemo(() => {
    const shadowed = new Set<string>()
    const lMap = new Map<string, EditableLayer>()
    for (const l of layers) lMap.set(l.id, l)

    const rawNodes = twinScene?.nodes ?? []
    const visibleTreeNodes = rawNodes.filter(
      (n) =>
        !n.id.startsWith("__cam_meta_") &&
        n.id !== "__scene_meta__" &&
        n.id !== "__sky_meta__" &&
        n.props?.kitPieceType !== "walk-patrol" &&
        n.props?.isMap3dVizOverlay !== true &&
        n.props?.hiddenInLayerTree !== true &&
        !(n.kind === "pathAnimation" && typeof n.props?.cameraId === "string") &&
        !isMap3dChildHiddenByShowChildren(n, rawNodes) &&
        !isModelChildHiddenByShowChildren(n, rawNodes),
    )
    const nodeMap = new Map<string, TwinSceneNode>()
    for (const n of visibleTreeNodes) {
      nodeMap.set(n.id, n)
      if (typeof n.props?.sourceLayerId === "string" && n.props.sourceLayerId) {
        shadowed.add(n.props.sourceLayerId)
      }
    }

    // Build parent -> children map with cycle breaking
    const childrenByParent = new Map<string, TwinSceneNode[]>()
    const rootTwinNodes: TwinSceneNode[] = []
    for (const n of visibleTreeNodes) {
      let parentId = n.parentId && n.parentId !== n.id && nodeMap.has(n.parentId) ? n.parentId : undefined
      if (parentId) {
        const seen = new Set<string>([n.id])
        let cur: string | undefined = parentId
        let cycle = false
        while (cur) {
          if (seen.has(cur)) {
            cycle = true
            break
          }
          seen.add(cur)
          cur = nodeMap.get(cur)?.parentId
        }
        if (cycle) parentId = undefined
      }
      if (parentId) {
        const arr = childrenByParent.get(parentId) ?? []
        arr.push(n)
        childrenByParent.set(parentId, arr)
      } else {
        rootTwinNodes.push(n)
      }
    }

    const cams = twinScene?.cameras?.length ? twinScene.cameras : [createDefaultTwinCamera()]
    const allMats = twinScene?.materials ?? []
    const matById = new Map<string, TwinMaterialDef>()
    for (const m of allMats) matById.set(m.id, m)
    const mats = allMats.filter((m) => !isHiddenFromMaterialTab(m, rawNodes))

    type TwinTreeRow =
      | {
          rowKind: "node"
          node: TwinSceneNode
          depth: number
          hasChildren: boolean
          isFolder: boolean
        }
      | {
          rowKind: "material-ref"
          node: TwinSceneNode
          material: TwinMaterialDef
          depth: number
        }

    const flatTwinRows: TwinTreeRow[] = []
    const appendTwinNode = (node: TwinSceneNode, depth: number) => {
      const children = childrenByParent.get(node.id) ?? []
      const linkedMat = node.materialId ? matById.get(node.materialId) : undefined
      const isFolder =
        node.kind === "transformGroup" &&
        !node.props?.kitPieceType &&
        (Boolean(node.props?.isBuiltinGroup) ||
          typeof node.props?.folderRole === "string" ||
          children.length > 0)
      const showLinkedMatRef =
        Boolean(linkedMat) &&
        !isInternalHiddenMaterial(linkedMat, rawNodes) &&
        node.props?.kitPieceType !== "decal" &&
        node.props?.kitPieceType !== "ao-region" &&
        node.props?.kitPieceType !== "inline-library-mesh" &&
        node.props?.kitPieceType !== "inline-primitive-leaf" &&
        !children.some((c) => c.props?.proxyMaterialId === linkedMat?.id)
      const hasChildren = children.length > 0 || showLinkedMatRef
      flatTwinRows.push({
        rowKind: "node",
        node,
        depth,
        hasChildren,
        isFolder,
      })
      const isDefaultCollapsedMap3d = isMap3dRootNode(node) || isMap3dSubGroupNode(node)
      const isNodeCollapsed =
        (collapsedTwinIds[node.id] !== undefined
          ? Boolean(collapsedTwinIds[node.id])
          : isDefaultCollapsedMap3d) && !search.trim()
      if (!isNodeCollapsed) {
        if (linkedMat && showLinkedMatRef) {
          flatTwinRows.push({
            rowKind: "material-ref",
            node,
            material: linkedMat,
            depth: depth + 1,
          })
        }
        for (const child of children) {
          appendTwinNode(child, depth + 1)
        }
      }
    }
    const isPanoramaRootFolder = (n: TwinSceneNode) =>
      n.kind === "transformGroup" &&
      (n.props?.folderRole === "panorama" || n.id === "group-panorama" || n.name === "全景层")
    const orderedRootTwinNodes = [
      ...rootTwinNodes.filter((n) => !isPanoramaRootFolder(n)),
      ...rootTwinNodes.filter(isPanoramaRootFolder),
    ]
    for (const rn of orderedRootTwinNodes) {
      appendTwinNode(rn, 0)
    }

    const refCounts = new Map<string, number>()
    for (const n of rawNodes) {
      if (n.materialId) {
        refCounts.set(n.materialId, (refCounts.get(n.materialId) ?? 0) + 1)
      }
      const proxyMatId =
        typeof n.props?.proxyMaterialId === "string" ? n.props.proxyMaterialId : undefined
      if (proxyMatId && proxyMatId !== n.materialId) {
        refCounts.set(proxyMatId, (refCounts.get(proxyMatId) ?? 0) + 1)
      }
      if (Array.isArray(n.props?.boundMaterialIds)) {
        for (const rawId of n.props.boundMaterialIds) {
          if (typeof rawId === "string" && rawId && rawId !== n.materialId && rawId !== proxyMatId) {
            refCounts.set(rawId, (refCounts.get(rawId) ?? 0) + 1)
          }
        }
      }
    }
    for (const l of layers) {
      if (l.materialId) {
        const pairedNode = rawNodes.find((n) => n.props?.sourceLayerId === l.id || n.id === l.id)
        if (!pairedNode || pairedNode.materialId !== l.materialId) {
          refCounts.set(l.materialId, (refCounts.get(l.materialId) ?? 0) + 1)
        }
      }
    }

    const helpers = rawNodes.filter(
      (n) =>
        n.kind === "spotLight" ||
        n.kind === "pointLight" ||
        n.kind === "volumetricCloud" ||
        n.props?.kitPieceType === "ao-region",
    )

    return {
      shadowedLayerIds: shadowed,
      layerById: lMap,
      twinNodeTreeRows: flatTwinRows,
      twinCameras: cams,
      twinMaterials: mats,
      materialRefCounts: refCounts,
      helperNodes: helpers,
    }
  }, [layers, twinScene, collapsedTwinIds, search])

  useEffect(() => {
    if (filterOpen) {
      searchInputRef.current?.focus()
    }
  }, [filterOpen])

  const {
    nodeById,
    parentIdById,
    rootNodes,
    groupMembersMap,
    kitTreeGroupIds,
    manualGroupIds,
    allContainerIds,
  } = useMemo(() => {
    const mapById = new Map<string, LayerTreeNode>()
    const membersByGroup = new Map<string, EditableLayer[]>()

    const orderedNodes: LayerTreeNode[] = layers.map((layer, index) => {
      const node: LayerTreeNode = {
        layer,
        index,
        children: [],
        descendants: [],
        ancestorIds: [],
      }
      mapById.set(layer.id, node)
      return node
    })

    for (let i = layers.length - 1; i >= 0; i -= 1) {
      const layer = layers[i]
      if (!layer?.groupId) continue
      const list = membersByGroup.get(layer.groupId) ?? []
      list.push(layer)
      membersByGroup.set(layer.groupId, list)
    }

    const parentIdById = resolveLayerParents(layers)

    const roots: LayerTreeNode[] = []
    const rootsByGroup = new Map<string, LayerTreeNode[]>()
    for (let i = orderedNodes.length - 1; i >= 0; i -= 1) {
      const node = orderedNodes[i]
      const parentId = parentIdById.get(node.layer.id)
      const parentNode = parentId ? mapById.get(parentId) : undefined
      if (parentNode) {
        parentNode.children.push(node)
      } else {
        roots.push(node)
        const gid = node.layer.groupId ?? undefined
        if (gid) {
          const list = rootsByGroup.get(gid) ?? []
          list.push(node)
          rootsByGroup.set(gid, list)
        }
      }
    }

    const containerIds: string[] = []
    const populateSubtreeMeta = (node: LayerTreeNode, ancestors: string[]): EditableLayer[] => {
      node.ancestorIds = ancestors
      if (node.children.length === 0) {
        node.descendants = []
        return []
      }
      containerIds.push(node.layer.id)
      const nextAncestors = [...ancestors, node.layer.id]
      const desc: EditableLayer[] = []
      for (const child of node.children) {
        desc.push(child.layer, ...populateSubtreeMeta(child, nextAncestors))
      }
      node.descendants = desc
      return desc
    }
    for (const root of roots) {
      populateSubtreeMeta(root, [])
    }

    const kitGroups = new Set<string>()
    const manualGroups: string[] = []
    for (const [gid, groupRoots] of rootsByGroup) {
      if (groupRoots.length === 1 && Boolean(groupRoots[0].layer.kit?.sourceUid)) {
        kitGroups.add(gid)
      } else {
        manualGroups.push(gid)
      }
    }

    return {
      nodeById: mapById,
      parentIdById,
      rootNodes: roots,
      groupMembersMap: membersByGroup,
      kitTreeGroupIds: kitGroups,
      manualGroupIds: manualGroups,
      allContainerIds: containerIds,
    }
  }, [layers])

  const effectiveStates = useMemo(() => resolveLayerEffectiveStates(layers), [layers])

  const selectedNode = primarySelectedId ? nodeById.get(primarySelectedId) : undefined
  const autoExpandKey = selectedNode ? primarySelectedId : undefined
  if (autoExpandKey !== prevAutoExpandKey) {
    setPrevAutoExpandKey(autoExpandKey)
    if (selectedNode) {
      if (selectedNode.ancestorIds.length > 0) {
        setExpanded(true)
        setExpandedNodes((prev) => {
          let changed = false
          const next = new Set(prev)
          for (const ancestorId of selectedNode.ancestorIds) {
            if (!next.has(ancestorId)) {
              next.add(ancestorId)
              changed = true
            }
          }
          return changed ? next : prev
        })
      }
      const gid = selectedNode.layer.groupId ?? undefined
      if (gid && !kitTreeGroupIds.has(gid)) {
        setExpanded(true)
        setCollapsedGroups((prev) => (prev[gid] ? { ...prev, [gid]: false } : prev))
      }
    }
  }

  const twinAutoExpandKey =
    selectedTwinTarget?.kind === "node" ? selectedTwinTarget.id : undefined
  if (twinAutoExpandKey !== prevTwinAutoExpandKey) {
    setPrevTwinAutoExpandKey(twinAutoExpandKey)
    if (twinAutoExpandKey && twinScene?.nodes) {
      const byId = new Map(twinScene.nodes.map((n) => [n.id, n]))
      const picked = byId.get(twinAutoExpandKey)
      if (picked && isMap3dSubNode(picked)) {
        const ancestorIds: string[] = []
        const visited = new Set<string>([picked.id])
        let curId = picked.parentId
        while (curId && !visited.has(curId)) {
          visited.add(curId)
          ancestorIds.push(curId)
          curId = byId.get(curId)?.parentId
        }
        if (ancestorIds.length > 0) {
          setCollapsedTwinIds((prev) => {
            let changed = false
            const next = { ...prev }
            for (const aid of ancestorIds) {
              if (next[aid] !== false) {
                next[aid] = false
                changed = true
              }
            }
            return changed ? next : prev
          })
        }
      }
    }
  }

  const query = search.trim().toLocaleLowerCase()
  const isFiltering = query.length > 0

  const { renderRows, visibleFlatIds } = useMemo(() => {
    function matchesSelf(node: LayerTreeNode): boolean {
      const { layer, index } = node
      const name = layer.name?.trim() || `${objectLabel} ${index + 1}`
      if (name.toLocaleLowerCase().includes(query)) return true
      if (layer.groupName?.toLocaleLowerCase().includes(query)) return true
      if (layer.groupStack?.some((entry) => entry.name?.toLocaleLowerCase().includes(query))) {
        return true
      }
      if (layer.category?.toLocaleLowerCase().includes(query)) return true
      if (layer.presetId?.toLocaleLowerCase().includes(query)) return true
      if (layer.chart?.kind?.toLocaleLowerCase().includes(query)) return true
      if (layer.kit?.widgetType?.toLocaleLowerCase().includes(query)) return true
      if (layer.kit?.label?.toLocaleLowerCase().includes(query)) return true
      if (layer.hidden && (query === "隐藏" || query === "hidden")) return true
      if (!layer.hidden && (query === "显示" || query === "visible")) return true
      if (layer.locked && (query === "锁定" || query === "locked")) return true
      if (!layer.locked && (query === "未锁定" || query === "unlocked")) return true
      return false
    }

    function filterNode(node: LayerTreeNode): VisibleTreeNode | null {
      const filteredChildren: VisibleTreeNode[] = []
      for (const child of node.children) {
        const visibleChild = filterNode(child)
        if (visibleChild) {
          filteredChildren.push(visibleChild)
        }
      }
      if (!isFiltering || matchesSelf(node) || filteredChildren.length > 0) {
        return { node, children: filteredChildren }
      }
      return null
    }

    const visibleRoots: VisibleTreeNode[] = []
    for (const root of rootNodes) {
      const filtered = filterNode(root)
      if (filtered) visibleRoots.push(filtered)
    }

    const manualGroupRoots = new Map<string, VisibleTreeNode[]>()
    for (const vr of visibleRoots) {
      const gid = vr.node.layer.groupId ?? undefined
      if (gid && !kitTreeGroupIds.has(gid)) {
        const list = manualGroupRoots.get(gid) ?? []
        list.push(vr)
        manualGroupRoots.set(gid, list)
      }
    }

    const rows: RenderRow[] = []
    const flatIds: string[] = []
    const renderedManualGroups = new Set<string>()

    function appendTree(vr: VisibleTreeNode, depth: number) {
      const hasVisibleChildren = vr.children.length > 0
      rows.push({
        kind: "layer",
        node: vr.node,
        depth,
        hasVisibleChildren,
      })
      flatIds.push(vr.node.layer.id)

      const isNodeExpanded =
        hasVisibleChildren && (isFiltering || expandedNodes.has(vr.node.layer.id))
      if (isNodeExpanded) {
        for (const child of vr.children) {
          appendTree(child, depth + 1)
        }
      }
    }

    for (const vr of visibleRoots) {
      const gid = vr.node.layer.groupId ?? undefined
      if (gid && !kitTreeGroupIds.has(gid)) {
        if (renderedManualGroups.has(gid)) continue
        renderedManualGroups.add(gid)

        const groupMembers = groupMembersMap.get(gid) ?? []
        const isGroupCollapsed = !isFiltering && Boolean(collapsedGroups[gid])
        rows.push({
          kind: "group-header",
          groupId: gid,
          groupName: vr.node.layer.groupName ?? "分组",
          groupMembers,
          isGroupCollapsed,
        })
        if (!isGroupCollapsed) {
          for (const memberRoot of manualGroupRoots.get(gid) ?? []) {
            appendTree(memberRoot, 1)
          }
        }
        continue
      }
      appendTree(vr, 0)
    }

    return {
      renderRows: rows,
      visibleFlatIds: flatIds,
    }
  }, [
    rootNodes,
    kitTreeGroupIds,
    groupMembersMap,
    collapsedGroups,
    expandedNodes,
    isFiltering,
    query,
    objectLabel,
  ])

  useEffect(() => {
    if (!primarySelectedId) {
      lastScrolledIdRef.current = undefined
      return
    }
    if (lastScrolledIdRef.current === primarySelectedId) return
    const row = rowRefs.current.get(primarySelectedId)
    if (!row) return
    lastScrolledIdRef.current = primarySelectedId
    row.scrollIntoView({ block: "nearest" })
  }, [primarySelectedId, expanded, expandedNodes, collapsedGroups, renderRows])

  const activeTwinNodeIdForScroll =
    selectedTwinTarget?.kind === "node" ? selectedTwinTarget.id : undefined
  useEffect(() => {
    if (!activeTwinNodeIdForScroll) {
      lastScrolledTwinIdRef.current = undefined
      return
    }
    if (lastScrolledTwinIdRef.current === activeTwinNodeIdForScroll) return
    const row = twinRowRefs.current.get(activeTwinNodeIdForScroll)
    if (!row) return
    lastScrolledTwinIdRef.current = activeTwinNodeIdForScroll
    row.scrollIntoView({ block: "nearest" })
  }, [activeTwinNodeIdForScroll, collapsedTwinIds, twinScene?.nodes])

  function displayName(layer: EditableLayer, index: number) {
    return layer.name?.trim() || `${objectLabel} ${index + 1}`
  }

  function applySelection(nextIds: string[]) {
    if (onSelectIds) {
      onSelectIds(nextIds)
      return
    }
    onSelect(nextIds[0])
  }

  function toggleVisibility(node: LayerTreeNode, name: string) {
    const nextHidden = !effectiveStates.get(node.layer.id)?.hidden
    if (node.children.length === 0 || (board && isBoardGroupPanel(node.layer))) {
      onUpdate(node.layer.id, { hidden: nextHidden })
      return
    }
    const targets = [node.layer, ...node.descendants]
    if (onBatchUpdate) {
      onBatchUpdate(
        targets.map((item) => ({ id: item.id, patch: { hidden: nextHidden } })),
        `${nextHidden ? "隐藏" : "显示"}${name}`,
      )
      return
    }
    for (const item of targets) {
      onUpdate(item.id, { hidden: nextHidden })
    }
  }

  function toggleLock(node: LayerTreeNode, name: string) {
    const nextLocked = !effectiveStates.get(node.layer.id)?.locked
    if (node.children.length === 0 || (board && isBoardGroupPanel(node.layer))) {
      onUpdate(node.layer.id, { locked: nextLocked })
      return
    }
    const targets = [node.layer, ...node.descendants]
    if (onBatchUpdate) {
      onBatchUpdate(
        targets.map((item) => ({ id: item.id, patch: { locked: nextLocked } })),
        `${nextLocked ? "锁定" : "解锁"}${name}`,
      )
      return
    }
    for (const item of targets) {
      onUpdate(item.id, { locked: nextLocked })
    }
  }

  function toggleNodeExpanded(layerId: string, forceExpanded?: boolean) {
    setExpandedNodes((prev) => {
      const next = new Set(prev)
      const shouldExpand = forceExpanded ?? !next.has(layerId)
      if (shouldExpand) next.add(layerId)
      else next.delete(layerId)
      return next
    })
  }

  function toggleTwinCollapsed(id: string) {
    const targetNode = (twinScene?.nodes ?? []).find((n) => n.id === id)
    const defaultCollapsed = Boolean(
      targetNode && (isMap3dRootNode(targetNode) || isMap3dSubGroupNode(targetNode)),
    )
    setCollapsedTwinIds((prev) => {
      const cur = prev[id] !== undefined ? Boolean(prev[id]) : defaultCollapsed
      return { ...prev, [id]: !cur }
    })
  }

  function handleExpandAll() {
    if (isTwinEditMode) {
      const nextTwinExpanded: Record<string, boolean> = { __folder_cameras__: false }
      for (const n of twinScene?.nodes ?? []) {
        nextTwinExpanded[n.id] = false
      }
      setCollapsedTwinIds(nextTwinExpanded)
      return
    }
    setExpanded(true)
    setExpandedNodes(new Set(allContainerIds))
    setCollapsedGroups({})
    setCollapsedTwinIds({})
  }

  function handleCollapseAll() {
    if (isTwinEditMode) {
      const nextTwinCollapsed: Record<string, boolean> = { __folder_cameras__: true }
      for (const n of twinScene?.nodes ?? []) {
        nextTwinCollapsed[n.id] = true
      }
      setCollapsedTwinIds(nextTwinCollapsed)
      return
    }
    setExpanded(false)
    setExpandedNodes(new Set())
    const nextGroups: Record<string, boolean> = {}
    for (const gid of manualGroupIds) {
      nextGroups[gid] = true
    }
    setCollapsedGroups(nextGroups)
  }

  function handleCollapseAllContainers() {
    setExpanded(true)
    setExpandedNodes(new Set())
    const nextGroups: Record<string, boolean> = {}
    for (const gid of manualGroupIds) {
      nextGroups[gid] = true
    }
    setCollapsedGroups(nextGroups)
  }

  function toggleMenuVisibility(targetIds: string[], node: LayerTreeNode, name: string) {
    if (targetIds.length <= 1) {
      toggleVisibility(node, name)
      return
    }
    const nextHidden = !effectiveStates.get(node.layer.id)?.hidden
    const updates = expandBoardContextToggleIds(targetIds, nodeById, board).map((id) => ({
      id,
      patch: { hidden: nextHidden },
    }))
    if (onBatchUpdate) {
      onBatchUpdate(updates, `${nextHidden ? "隐藏" : "显示"}所选组件`)
      return
    }
    for (const update of updates) {
      onUpdate(update.id, update.patch)
    }
  }

  function toggleMenuLock(targetIds: string[], node: LayerTreeNode, name: string) {
    if (targetIds.length <= 1) {
      toggleLock(node, name)
      return
    }
    const nextLocked = !effectiveStates.get(node.layer.id)?.locked
    const updates = expandBoardContextToggleIds(targetIds, nodeById, board).map((id) => ({
      id,
      patch: { locked: nextLocked },
    }))
    if (onBatchUpdate) {
      onBatchUpdate(updates, `${nextLocked ? "锁定" : "解锁"}所选组件`)
      return
    }
    for (const update of updates) {
      onUpdate(update.id, update.patch)
    }
  }

  function removeMenuTargets(targetIds: string[], fallbackId: string) {
    const ids = targetIds.length > 0 ? targetIds : [fallbackId]
    if (onRemoveMany) {
      onRemoveMany(ids)
      return
    }
    for (const id of ids) {
      onRemove(id)
    }
  }

  function finishDrag() {
    dragId.current = null
    setDropTarget(null)
  }

  function finishTwinDrag() {
    twinDragId.current = null
    setTwinDropTarget(null)
    setMaterialDropTarget(null)
  }

  function handleFilterToggle() {
    if (showSearch) {
      setFilterOpen(false)
      setSearch("")
      return
    }
    setFilterOpen(true)
  }

  function handleLayerClick(event: React.MouseEvent, layerId: string) {
    if (disabled) return
    if (event.shiftKey && lastClickedId.current) {
      const from = visibleFlatIds.indexOf(lastClickedId.current)
      const to = visibleFlatIds.indexOf(layerId)
      if (from !== -1 && to !== -1) {
        const start = Math.min(from, to)
        const end = Math.max(from, to)
        applySelection(visibleFlatIds.slice(start, end + 1))
        return
      }
    }
    if (event.ctrlKey || event.metaKey) {
      const next = new Set(selectedSet)
      if (next.has(layerId)) {
        next.delete(layerId)
      } else {
        next.add(layerId)
      }
      lastClickedId.current = layerId
      applySelection([...next])
      return
    }
    lastClickedId.current = layerId
    applySelection([layerId])
  }

  const unlockedSelectedCount = [...selectedSet].filter(
    (id) => !layers.find((l) => l.id === id)?.locked,
  ).length
  const canGroup = unlockedSelectedCount >= 2 && Boolean(onGroupSelection)
  const canUngroup =
    [...selectedSet].some((id) => {
      const target = layers.find((l) => l.id === id)
      return Boolean(target && !target.locked && (target.groupId || isBoardGroupPanel(target)))
    }) && Boolean(onUngroupSelection)

  if (collapsed) {
    return (
      <TooltipProvider delayDuration={300}>
        <aside
          aria-label="看板图层（已收起）"
          className="flex h-full min-h-0 w-full flex-col items-center border-r border-border bg-card py-2 select-none"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="展开看板图层"
                onClick={onToggleCollapse}
              >
                <PanelLeftOpen />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">展开看板图层</TooltipContent>
          </Tooltip>
          <span
            className="mt-3 text-[11px] tracking-widest text-muted-foreground select-none"
            style={{ writingMode: "vertical-rl" }}
          >
            {isTwinEditMode ? "组件图层" : "看板图层"}
          </span>
        </aside>
      </TooltipProvider>
    )
  }

  return (
    <TooltipProvider delayDuration={300}>
      <aside
        aria-labelledby="scene-objects-title"
        className="flex h-full min-h-0 flex-col bg-background select-none"
      >
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-border bg-card px-2">
          {isMap2dEditMode && onExitMap2dEdit ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="退出鲸地图编辑"
                  onClick={onExitMap2dEdit}
                  className="-ml-0.5 shrink-0 text-orange-400 hover:text-orange-300"
                >
                  <ArrowLeft />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">退出鲸地图编辑</TooltipContent>
            </Tooltip>
          ) : isTwinEditMode && onExitTwin3D ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="返回看板图层"
                  onClick={onExitTwin3D}
                  className="-ml-0.5 shrink-0 text-amber-400 hover:text-amber-300"
                >
                  <ArrowLeft />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">返回看板图层 (Esc)</TooltipContent>
            </Tooltip>
          ) : (
            <Layers className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <h2 id="scene-objects-title" className="truncate text-xs font-medium text-foreground">
            {isTwinEditMode || isMap2dEditMode ? "组件图层" : "看板图层"}
          </h2>
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="筛选/搜索图层"
                  aria-pressed={showSearch}
                  onClick={handleFilterToggle}
                  className={cn(showSearch && "text-primary")}
                >
                  <Filter />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">筛选/搜索图层</TooltipContent>
            </Tooltip>
            {onToggleCollapse && (!board || isTwinEditMode) && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="收起看板图层"
                    onClick={onToggleCollapse}
                  >
                    <PanelLeftClose />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="bottom">收起看板图层</TooltipContent>
              </Tooltip>
            )}
          </div>
        </div>

        {isTwinEditMode && (
          <Tabs
            value={twinSubTab}
            onValueChange={(value) => setTwinSubTab(value as "scene" | "material" | "helper")}
            className="shrink-0 gap-0"
          >
            <TabsList
              variant="line"
              aria-label="3D图层视图"
              className="flex h-7 w-full items-center rounded-none border-b border-border bg-card/80 px-1 text-[11px]"
            >
              <TabsTrigger
                value="scene"
                className="h-full flex-1 rounded-none px-1 text-[11px] font-normal data-active:text-amber-400 after:bg-amber-500"
              >
                场景
              </TabsTrigger>
              <TabsTrigger
                value="material"
                className="h-full flex-1 rounded-none px-1 text-[11px] font-normal data-active:text-amber-400 after:bg-amber-500"
              >
                材质
              </TabsTrigger>
              <TabsTrigger
                value="helper"
                className="h-full flex-1 rounded-none px-1 text-[11px] font-normal data-active:text-amber-400 after:bg-amber-500"
              >
                辅助
              </TabsTrigger>
            </TabsList>
          </Tabs>
        )}

        {showSearch && (
          <div className="flex shrink-0 flex-col gap-1.5 border-b border-border bg-card/60 px-1.5 py-1.5">
            <InputGroup className="h-7 rounded-[2px]">
              <InputGroupAddon>
                <Filter />
              </InputGroupAddon>
              <InputGroupInput
                ref={searchInputRef}
                type="search"
                aria-label="搜索组件"
                placeholder="搜索组件"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                className="h-7 text-xs"
              />
              {search && (
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    size="icon-xs"
                    aria-label="清空搜索"
                    onClick={() => setSearch("")}
                  >
                    <X />
                  </InputGroupButton>
                </InputGroupAddon>
              )}
            </InputGroup>
          </div>
        )}

        {atCapacity && (
          <p className="shrink-0 border-b border-border px-2.5 py-1 text-xs text-muted-foreground">
            已达到图层数量上限
          </p>
        )}

        <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:h-full [&_[data-slot=scroll-area-viewport]>div]:w-full">
          {editingMap2dLayer ? (
            <Suspense fallback={<div className="p-2 text-xs text-muted-foreground">正在加载地图图层树…</div>}>
              <WhaleMap2dLayerTree
                key={editingMap2dLayer.id}
                layer={editingMap2dLayer}
                search={search}
                disabled={disabled}
                defaultExpandAdmin={false}
                selectedTarget={selectedMap2dTarget}
                onSelectTarget={(t) => onSelectMap2dTarget?.(t)}
                onSelectTool={onSelectMap2dTool}
                onUpdateLayerConfig={(layerId, nextWc) =>
                  onUpdateMap2dLayerConfig?.(layerId, nextWc)
                }
                onSelectRegion={onSelectMap2dRegion}
              />
            </Suspense>
          ) : isTwinEditMode && twinSubTab === "material" ? (
            <div className="flex flex-col gap-1.5 p-2 text-xs">
              <div className="flex flex-wrap items-center gap-1">
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => {
                    const id = `mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
                    const nextMat: TwinMaterialDef = {
                      id,
                      name: `材质 ${twinMaterials.length + 1}`,
                      kind: "pbr",
                      pbr: {
                        albedoColor: "#94a3b8",
                        roughness: 0.5,
                        metallic: 0.1,
                      },
                    }
                    onUpdateTwinScene?.(
                      (prev) => ({
                        ...prev,
                        materials: [...(prev.materials ?? []), nextMat],
                      }),
                      "新建材质",
                    )
                    onSelectTwinTarget?.({ kind: "material", id })
                  }}
                  className="h-6 min-w-0 flex-1 whitespace-nowrap rounded-[2px] px-1.5 text-[11px]"
                >
                  <Plus className="size-3 shrink-0" aria-hidden="true" />
                  新建材质
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  disabled={
                    disabled ||
                    !twinMaterials.some(
                      (m) =>
                        (materialRefCounts.get(m.id) ?? 0) === 0 &&
                        isMaterialRemovable(m, twinScene?.nodes),
                    )
                  }
                  onClick={() => {
                    const removedIds = new Set(
                      twinMaterials
                        .filter(
                          (m) =>
                            (materialRefCounts.get(m.id) ?? 0) === 0 &&
                            isMaterialRemovable(m, twinScene?.nodes),
                        )
                        .map((m) => m.id),
                    )
                    if (removedIds.size === 0) return
                    onUpdateTwinScene?.(
                      (prev) => ({
                        ...prev,
                        materials: (prev.materials ?? []).filter((m) => !removedIds.has(m.id)),
                      }),
                      "清理未使用材质",
                    )
                    if (
                      selectedTwinTarget?.kind === "material" &&
                      removedIds.has(selectedTwinTarget.id)
                    ) {
                      onSelectTwinTarget?.({ kind: "scene" })
                    }
                  }}
                  className="h-6 shrink-0 whitespace-nowrap rounded-[2px] px-1.5 text-[11px]"
                >
                  清理未使用材质
                </Button>
              </div>

              <div role="tree" aria-label="3D材质列表" className="flex flex-col gap-0.5">
                {(() => {
                  const filteredMaterials = twinMaterials.filter(
                    (m) => !query || m.name.toLocaleLowerCase().includes(query),
                  )
                  if (twinMaterials.length === 0) {
                    return (
                      <p className="py-6 text-center text-muted-foreground">
                        暂无共享材质，可点击上方「新建材质」或从资源库添加
                      </p>
                    )
                  }
                  if (filteredMaterials.length === 0) {
                    return (
                      <p className="py-6 text-center text-muted-foreground">未找到匹配的材质</p>
                    )
                  }
                  return filteredMaterials.map((mat) => {
                    const refCount = materialRefCounts.get(mat.id) ?? 0
                    const isSelected =
                      selectedTwinTarget?.kind === "material" && selectedTwinTarget.id === mat.id
                    const swatch =
                      mat.pbr?.albedoColor ?? (mat.kind === "water" ? "#0ea5e9" : "#38bdf8")
                    const isPaintActive = activeMaterialPaint?.materialId === mat.id
                    const unableReplace = isMaterialUnableToReplace(mat, twinScene?.nodes)
                    const removable = isMaterialRemovable(mat, twinScene?.nodes)
                    const boundNodes = listNodesUsingMaterial(twinScene?.nodes, mat.id)
                    const canPaintMaterial = !disabled && !unableReplace
                    const isInlineRenaming = inlineMatRename?.id === mat.id
                    return (
                      <ContextMenu key={mat.id}>
                        <ContextMenuTrigger asChild disabled={disabled}>
                          <div
                            role="treeitem"
                            tabIndex={-1}
                            aria-level={1}
                            aria-selected={isSelected}
                            data-selected={isSelected || undefined}
                            draggable={canPaintMaterial && !isInlineRenaming}
                            onDragStart={(e) => {
                              if (!canPaintMaterial || isInlineRenaming) return
                              e.dataTransfer.effectAllowed = "copy"
                              e.dataTransfer.setData("application/x-dt-material-id", mat.id)
                            }}
                            onClick={() => {
                              if (!disabled && !isInlineRenaming) {
                                onSelectTwinTarget?.({ kind: "material", id: mat.id })
                              }
                            }}
                            onKeyDown={(e) => {
                              if (isInlineRenaming) return
                              if (!disabled && (e.key === "Enter" || e.key === " ")) {
                                e.preventDefault()
                                onSelectTwinTarget?.({ kind: "material", id: mat.id })
                              }
                            }}
                            className={cn(
                              "group/mat flex h-7 items-center gap-1.5 rounded-[2px] px-2 transition-colors",
                              !disabled && "cursor-pointer",
                              isSelected
                                ? "bg-primary text-primary-foreground"
                                : "text-card-foreground hover:bg-secondary",
                            )}
                          >
                            {isInlineRenaming ? (
                              <div className="flex h-full min-w-0 flex-1 items-center gap-1.5">
                                <span
                                  className="size-3 shrink-0 rounded-[2px] border border-border"
                                  style={{ backgroundColor: swatch }}
                                />
                                <input
                                  ref={inlineMatInputRef}
                                  type="text"
                                  aria-label="材质名称"
                                  value={inlineMatRename.draft}
                                  onClick={(e) => e.stopPropagation()}
                                  onChange={(e) =>
                                    setInlineMatRename({ id: mat.id, draft: e.target.value })
                                  }
                                  onBlur={() =>
                                    commitInlineMatRename(mat.id, inlineMatRename.draft, mat.name)
                                  }
                                  onKeyDown={(e) => {
                                    e.stopPropagation()
                                    if (e.key === "Enter") {
                                      e.preventDefault()
                                      commitInlineMatRename(mat.id, inlineMatRename.draft, mat.name)
                                    } else if (e.key === "Escape") {
                                      e.preventDefault()
                                      setInlineMatRename(null)
                                    }
                                  }}
                                  className="h-5 min-w-0 flex-1 rounded-[2px] border border-border bg-background px-1.5 text-xs text-foreground outline-none"
                                />
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={disabled}
                                onDoubleClick={(e) => {
                                  e.stopPropagation()
                                  if (!disabled) {
                                    setInlineMatRename({ id: mat.id, draft: mat.name })
                                  }
                                }}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onSelectTwinTarget?.({ kind: "material", id: mat.id })
                                }}
                                className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                              >
                                <span
                                  className="size-3 shrink-0 rounded-[2px] border border-border"
                                  style={{ backgroundColor: swatch }}
                                />
                                <span className="truncate">{mat.name}</span>
                              </button>
                            )}
                            <Badge
                              variant="outline"
                              className={cn(
                                "h-4 px-1 text-[10px]",
                                isSelected &&
                                  "border-primary-foreground/40 text-primary-foreground",
                              )}
                            >
                              引用 {refCount}
                            </Badge>
                            {onStartMaterialPaint && !unableReplace && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                disabled={disabled}
                                aria-label={`赋予材质 ${mat.name}`}
                                title="进入材质赋予模式"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onStartMaterialPaint(mat.id)
                                }}
                                className={cn(
                                  "size-5 shrink-0",
                                  isPaintActive
                                    ? "inline-flex text-emerald-400"
                                    : "hidden group-hover/mat:inline-flex",
                                  isSelected &&
                                    "text-primary-foreground hover:bg-primary-foreground/15",
                                )}
                              >
                                <Paintbrush className="size-3" aria-hidden="true" />
                              </Button>
                            )}
                            {onDeleteTwinTarget && removable && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                disabled={disabled}
                                aria-label={`删除材质 ${mat.name}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  onDeleteTwinTarget({ kind: "material", id: mat.id })
                                }}
                                className={cn(
                                  "hidden size-5 shrink-0 group-hover/mat:inline-flex",
                                  isSelected &&
                                    "text-primary-foreground hover:bg-primary-foreground/15",
                                )}
                              >
                                <Trash2 className="size-3" aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="shb-context-menu shb-context-menu--auto">
                          <ContextMenuGroup>
                            <ContextMenuItem
                              onSelect={() => setInlineMatRename({ id: mat.id, draft: mat.name })}
                            >
                              <Pencil aria-hidden="true" />
                              重命名
                            </ContextMenuItem>
                            {onStartMaterialPaint && (
                              <ContextMenuItem
                                disabled={unableReplace}
                                onSelect={() => onStartMaterialPaint(mat.id)}
                              >
                                <Paintbrush aria-hidden="true" />
                                赋予材质
                              </ContextMenuItem>
                            )}
                            <ContextMenuSub>
                              <ContextMenuSubTrigger disabled={boundNodes.length === 0}>
                                <Box aria-hidden="true" />
                                使用该材质的组件
                              </ContextMenuSubTrigger>
                              {boundNodes.length > 0 && (
                                <ContextMenuPortal>
                                  <ContextMenuSubContent className="shb-context-menu-sub">
                                    {boundNodes.map((bn) => (
                                      <ContextMenuItem
                                        key={bn.id}
                                        onSelect={() => {
                                          setTwinSubTab("scene")
                                          onSelectTwinTarget?.({ kind: "node", id: bn.id })
                                        }}
                                      >
                                        <Box aria-hidden="true" />
                                        <span className="truncate">{bn.name}</span>
                                      </ContextMenuItem>
                                    ))}
                                  </ContextMenuSubContent>
                                </ContextMenuPortal>
                              )}
                            </ContextMenuSub>
                          </ContextMenuGroup>
                          <ContextMenuSeparator />
                          <ContextMenuGroup>
                            <ContextMenuItem
                              disabled={!removable || !onDeleteTwinTarget}
                              onSelect={() =>
                                onDeleteTwinTarget?.({ kind: "material", id: mat.id })
                              }
                            >
                              <Trash2 aria-hidden="true" />
                              删除
                            </ContextMenuItem>
                          </ContextMenuGroup>
                        </ContextMenuContent>
                      </ContextMenu>
                    )
                  })
                })()}
              </div>
            </div>
          ) : isTwinEditMode && twinSubTab === "helper" ? (
            <div className="flex flex-col gap-2.5 p-2.5 text-xs">
              <div className="flex flex-col gap-1.5 rounded-[2px] border border-border bg-card/50 p-2">
                <div className="text-[11px] font-medium text-muted-foreground">辅助工具</div>
                <div className="flex items-center justify-between py-0.5">
                  <span className="flex items-center gap-1.5 text-foreground">
                    <Grid3x3 className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    地面网格
                  </span>
                  <Switch
                    size="sm"
                    aria-label="显示地面网格"
                    checked={twinScene?.sceneSettings?.grid?.enabled !== false}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      onUpdateTwinScene?.(
                        (prev) => {
                          const base = prev.sceneSettings ?? createDefaultTwinSceneSettings()
                          return {
                            ...prev,
                            sceneSettings: {
                              ...base,
                              grid: { ...base.grid, enabled: checked },
                            },
                          }
                        },
                        checked ? "显示地面网格" : "隐藏地面网格",
                      )
                    }
                  />
                </div>
                <div className="flex items-center justify-between py-0.5">
                  <span className="flex items-center gap-1.5 text-foreground">
                    <Box className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    小坐标轴
                  </span>
                  <Switch
                    size="sm"
                    aria-label="显示小坐标轴"
                    checked={twinScene?.sceneSettings?.axisHelper !== false}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      onUpdateTwinScene?.(
                        (prev) => ({
                          ...prev,
                          sceneSettings: {
                            ...(prev.sceneSettings ?? createDefaultTwinSceneSettings()),
                            axisHelper: checked,
                          },
                        }),
                        checked ? "显示小坐标轴" : "隐藏小坐标轴",
                      )
                    }
                  />
                </div>
                <div className="flex items-center justify-between py-0.5">
                  <span className="flex items-center gap-1.5 text-foreground">
                    <Compass className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    指北针
                  </span>
                  <Switch
                    size="sm"
                    aria-label="显示指北针"
                    checked={Boolean(twinScene?.sceneSettings?.compass?.visible)}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      onUpdateTwinScene?.(
                        (prev) => {
                          const base = prev.sceneSettings ?? createDefaultTwinSceneSettings()
                          return {
                            ...prev,
                            sceneSettings: {
                              ...base,
                              compass: { ...base.compass, visible: checked },
                            },
                          }
                        },
                        checked ? "显示指北针" : "隐藏指北针",
                      )
                    }
                  />
                </div>
              </div>

              <div className="flex flex-col gap-1">
                <div className="text-[11px] font-medium text-muted-foreground">
                  灯光、功能区域与大气 ({helperNodes.length})
                </div>
                {helperNodes.length === 0 ? (
                  <p className="py-2 text-[11px] text-muted-foreground">
                    暂无聚光灯、点光源、AO区域或体积云节点
                  </p>
                ) : (
                  <div role="tree" aria-label="3D辅助灯光" className="flex flex-col gap-0.5">
                    {helperNodes.map((hNode) => {
                      const isSelected =
                        selectedTwinTarget?.kind === "node" && selectedTwinTarget.id === hNode.id
                      const visible = hNode.visible !== false
                      return (
                        <div
                          key={hNode.id}
                          role="treeitem"
                          tabIndex={-1}
                          aria-level={1}
                          aria-selected={isSelected}
                          className={cn(
                            "flex h-7 items-center gap-1.5 rounded-[2px] px-2 transition-colors",
                            isSelected
                              ? "bg-primary text-primary-foreground"
                              : "text-card-foreground hover:bg-secondary",
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => onSelectTwinTarget?.({ kind: "node", id: hNode.id })}
                            className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                          >
                            {hNode.kind === "volumetricCloud" ? (
                              <Cloud
                                className={cn(
                                  "size-3.5 shrink-0",
                                  isSelected ? "text-primary-foreground" : "text-muted-foreground",
                                )}
                                aria-hidden="true"
                              />
                            ) : (
                              <Lightbulb
                                className={cn(
                                  "size-3.5 shrink-0",
                                  isSelected ? "text-primary-foreground" : "text-muted-foreground",
                                )}
                                aria-hidden="true"
                              />
                            )}
                            <span className={cn("truncate", !visible && "opacity-50")}>
                              {hNode.name}
                            </span>
                          </button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            aria-label={`${visible ? "隐藏" : "显示"} ${hNode.name}`}
                            onClick={() =>
                              onUpdateTwinScene?.(
                                (prev) => ({
                                  ...prev,
                                  nodes: (prev.nodes ?? []).map((n) =>
                                    n.id === hNode.id ? { ...n, visible: !visible } : n,
                                  ),
                                }),
                                `${visible ? "隐藏" : "显示"}${hNode.name}`,
                              )
                            }
                            className="size-5 shrink-0"
                          >
                            {visible ? <Eye /> : <EyeOff />}
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>

              <div className="flex flex-col gap-1">
                <div className="text-[11px] font-medium text-muted-foreground">
                  相机辅助 ({twinCameras.length})
                </div>
                {twinCameras.map((cam) => {
                  const camLabel =
                    cam.kind === "arcRotate" &&
                    (!cam.name || cam.name === "主相机" || cam.id === "cam-main")
                      ? "鸟瞰相机"
                      : cam.name
                  const isSelected =
                    selectedTwinTarget?.kind === "camera" && selectedTwinTarget.id === cam.id
                  return (
                    <button
                      key={cam.id}
                      type="button"
                      onClick={() => onSelectTwinTarget?.({ kind: "camera", id: cam.id })}
                      className={cn(
                        "flex h-7 items-center gap-1.5 rounded-[2px] px-2 text-left transition-colors",
                        isSelected
                          ? "bg-primary text-primary-foreground"
                          : "text-card-foreground hover:bg-secondary",
                      )}
                    >
                      <Camera
                        className={cn(
                          "size-3.5 shrink-0",
                          isSelected ? "text-primary-foreground" : "text-muted-foreground",
                        )}
                        aria-hidden="true"
                      />
                      <span className="truncate">{camLabel}</span>
                    </button>
                  )
                })}
              </div>

              {onExitTwin3D && (
                <Button
                  type="button"
                  size="xs"
                  variant="secondary"
                  onClick={onExitTwin3D}
                  className="mt-1 w-full rounded-[2px]"
                >
                  退出 3D 编辑
                </Button>
              )}
            </div>
          ) : (
          <div role="tree" aria-label={isTwinEditMode ? "3D模型图层" : "看板图层"} className="flex min-h-full flex-col py-1">
            <ContextMenu>
              <ContextMenuTrigger asChild disabled={disabled}>
                <div
                  role="treeitem"
                  tabIndex={-1}
                  aria-level={1}
                  aria-expanded={expanded}
                  aria-selected={rootSelected}
                  data-selected={rootSelected || undefined}
                  data-drop-target={dropTarget?.id === "__root__" ? "root" : undefined}
                  onDragOver={(event) => {
                    if (isTwinEditMode || !board || !onReorderLayer || !dragId.current) return
                    if (!canDropBoardLayer(layers, dragId.current, null, "before")) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = "move"
                    setDropTarget((cur) =>
                      cur?.id === "__root__" && cur.position === "before"
                        ? cur
                        : { id: "__root__", position: "before" },
                    )
                  }}
                  onDragLeave={(event) => {
                    if (
                      event.relatedTarget instanceof Node &&
                      event.currentTarget.contains(event.relatedTarget)
                    ) {
                      return
                    }
                    setDropTarget((cur) => (cur?.id === "__root__" ? null : cur))
                  }}
                  onDrop={(event) => {
                    if (isTwinEditMode || !board || !onReorderLayer || !dragId.current) return
                    const srcId = dragId.current
                    event.preventDefault()
                    onReorderLayer(srcId, null, "before")
                    finishDrag()
                  }}
                  className={cn(
                    "relative flex h-7 items-center gap-1 px-2 transition-colors",
                    rootSelected
                      ? "bg-primary text-primary-foreground"
                      : "text-card-foreground hover:bg-secondary",
                    dropTarget?.id === "__root__" && "ring-1 ring-primary ring-inset",
                  )}
                >
                  {dropTarget?.id === "__root__" && (
                    <span
                      aria-hidden="true"
                      className="pointer-events-none absolute right-1 bottom-0 left-3 h-0.5 bg-primary"
                    />
                  )}
                  {(isTwinEditMode || layers.length > 0) ? (
                    <button
                      type="button"
                      aria-label={expanded ? "收起图层" : "展开图层"}
                      onClick={(event) => {
                        event.stopPropagation()
                        setExpanded((current) => !current)
                      }}
                      className={cn(
                        "flex size-4 shrink-0 items-center justify-center rounded-sm",
                        rootSelected
                          ? "text-primary-foreground/85 hover:text-primary-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                    >
                      <svg
                        viewBox="0 0 8 8"
                        className={cn(
                          "size-2 shrink-0 transition-transform duration-150",
                          expanded && "rotate-90"
                        )}
                        fill="currentColor"
                        aria-hidden="true"
                      >
                        <polygon points="2,1 6.5,4 2,7" />
                      </svg>
                    </button>
                  ) : (
                    <span className="size-4 shrink-0" aria-hidden="true" />
                  )}

                  <button
                    type="button"
                    disabled={disabled}
                    title={isTwinEditMode ? `${twinName ?? "鲸孪生"} · 场景` : boardName}
                    onClick={() => {
                      if (isTwinEditMode && onSelectTwinTarget) {
                        onSelectTwinTarget({ kind: "scene" })
                      } else {
                        applySelection([])
                      }
                    }}
                    className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                  >
                    <RootIcon
                      className={cn(
                        "size-3.5 shrink-0",
                        rootSelected ? "text-primary-foreground" : "text-muted-foreground"
                      )}
                      aria-hidden="true"
                    />
                    <span className="truncate text-xs">
                      {isTwinEditMode ? "场景" : boardName}
                    </span>
                  </button>
                </div>
              </ContextMenuTrigger>

              <ContextMenuContent
                className={cn("shb-context-menu", isTwinEditMode && "shb-context-menu--auto")}
                backdrop={board}
              >
                {isTwinEditMode ? (
                  <>
                    <ContextMenuGroup>
                      <ContextMenuItem disabled>
                        <Pencil aria-hidden="true" />
                        重命名
                      </ContextMenuItem>
                    </ContextMenuGroup>
                    <ContextMenuSeparator />
                    <ContextMenuGroup>
                      <ContextMenuItem onSelect={() => onCopyBoardInteraction?.()}>
                        <Copy aria-hidden="true" />
                        复制交互
                      </ContextMenuItem>
                    </ContextMenuGroup>
                    <ContextMenuSeparator />
                    <ContextMenuGroup>
                      <ContextMenuItem onSelect={handleCollapseAll}>
                        <ChevronsDownUp aria-hidden="true" />
                        折叠所有
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={handleExpandAll}>
                        <ChevronsUpDown aria-hidden="true" />
                        展开所有
                      </ContextMenuItem>
                    </ContextMenuGroup>
                    <ContextMenuSeparator />
                    <ContextMenuGroup>
                      <ContextMenuItem disabled>
                        <ArrowUpToLine aria-hidden="true" />
                        置于顶层
                      </ContextMenuItem>
                      <ContextMenuItem disabled>
                        <ArrowDownToLine aria-hidden="true" />
                        置于底层
                      </ContextMenuItem>
                      <ContextMenuItem disabled>
                        <ArrowUp aria-hidden="true" />
                        上移一层
                      </ContextMenuItem>
                      <ContextMenuItem disabled>
                        <ArrowDown aria-hidden="true" />
                        下移一层
                      </ContextMenuItem>
                    </ContextMenuGroup>
                  </>
                ) : (
                  <>
                    {!board && canPasteLayer && onPasteLayer && (
                      <>
                        <ContextMenuGroup>
                          <ContextMenuItem disabled={atCapacity} onSelect={() => onPasteLayer()}>
                            <ClipboardPaste aria-hidden="true" />
                            粘贴组件
                          </ContextMenuItem>
                        </ContextMenuGroup>
                        <ContextMenuSeparator />
                      </>
                    )}
                    <ContextMenuGroup>
                      <ContextMenuItem onSelect={() => onCopyBoardInteraction?.()}>
                        <Copy aria-hidden="true" />
                        复制交互
                      </ContextMenuItem>
                      {!board && canPasteBoardInteraction && onPasteBoardInteraction && (
                        <ContextMenuItem onSelect={() => onPasteBoardInteraction()}>
                          <ClipboardPaste aria-hidden="true" />
                          粘贴交互
                        </ContextMenuItem>
                      )}
                      <ContextMenuItem onSelect={() => onCopyBoardStyle?.()}>
                        <ShanhaibiCopyDocumentIcon />
                        复制样式
                      </ContextMenuItem>
                      {!board && canPasteBoardStyle && onPasteBoardStyle && (
                        <ContextMenuItem onSelect={() => onPasteBoardStyle()}>
                          <ClipboardPaste aria-hidden="true" />
                          粘贴样式
                        </ContextMenuItem>
                      )}
                    </ContextMenuGroup>
                    <ContextMenuSeparator />
                    <ContextMenuGroup>
                      <ContextMenuItem onSelect={handleCollapseAll}>
                        <ChevronsDownUp aria-hidden="true" />
                        折叠所有
                      </ContextMenuItem>
                      <ContextMenuItem onSelect={handleExpandAll}>
                        <ChevronsUpDown aria-hidden="true" />
                        展开所有
                      </ContextMenuItem>
                    </ContextMenuGroup>
                  </>
                )}
              </ContextMenuContent>
            </ContextMenu>

            {expanded && isTwinEditMode && (
              <div className="flex flex-col">
                {(!isFiltering || "天空".includes(query)) && (
                  <ContextMenu>
                    <ContextMenuTrigger asChild disabled={disabled}>
                      <div
                        role="treeitem"
                        tabIndex={-1}
                        aria-level={2}
                        aria-selected={selectedTwinTarget?.kind === "sky"}
                        data-selected={selectedTwinTarget?.kind === "sky" || undefined}
                        className={cn(
                          "flex h-6 items-center gap-1.5 pl-6 pr-2 text-[11px] transition-colors",
                          selectedTwinTarget?.kind === "sky"
                            ? "bg-primary text-primary-foreground"
                            : "text-card-foreground hover:bg-secondary/60 hover:text-foreground",
                        )}
                      >
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => {
                            if (onSelectTwinTarget) onSelectTwinTarget({ kind: "sky" })
                            else applySelection([])
                          }}
                          className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                        >
                          <CloudSun
                            className={cn(
                              "size-3.5 shrink-0",
                              selectedTwinTarget?.kind === "sky"
                                ? "text-primary-foreground"
                                : "text-muted-foreground",
                            )}
                            aria-hidden="true"
                          />
                          <span className="truncate">天空</span>
                        </button>
                      </div>
                    </ContextMenuTrigger>
                    <ContextMenuContent className="shb-context-menu shb-context-menu--auto">
                      <ContextMenuGroup>
                        <ContextMenuItem disabled>
                          <Pencil aria-hidden="true" />
                          重命名
                        </ContextMenuItem>
                      </ContextMenuGroup>
                      <ContextMenuSeparator />
                      <ContextMenuGroup>
                        <ContextMenuItem onSelect={() => onCopyBoardInteraction?.()}>
                          <Copy aria-hidden="true" />
                          复制交互
                        </ContextMenuItem>
                      </ContextMenuGroup>
                      <ContextMenuSeparator />
                      <ContextMenuGroup>
                        <ContextMenuItem onSelect={handleCollapseAll}>
                          <ChevronsDownUp aria-hidden="true" />
                          折叠所有
                        </ContextMenuItem>
                        <ContextMenuItem onSelect={handleExpandAll}>
                          <ChevronsUpDown aria-hidden="true" />
                          展开所有
                        </ContextMenuItem>
                      </ContextMenuGroup>
                      <ContextMenuSeparator />
                      <ContextMenuGroup>
                        <ContextMenuItem disabled>
                          <ArrowUpToLine aria-hidden="true" />
                          置于顶层
                        </ContextMenuItem>
                        <ContextMenuItem disabled>
                          <ArrowDownToLine aria-hidden="true" />
                          置于底层
                        </ContextMenuItem>
                        <ContextMenuItem disabled>
                          <ArrowUp aria-hidden="true" />
                          上移一层
                        </ContextMenuItem>
                        <ContextMenuItem disabled>
                          <ArrowDown aria-hidden="true" />
                          下移一层
                        </ContextMenuItem>
                      </ContextMenuGroup>
                    </ContextMenuContent>
                  </ContextMenu>
                )}

                {/* 相机 分组 (子组件组) */}
                {(() => {
                  const filteredCameras = twinCameras.filter((cam) => {
                    if (!query) return true
                    const camLabel =
                      cam.kind === "arcRotate" &&
                      (!cam.name || cam.name === "主相机" || cam.id === "cam-main")
                        ? "鸟瞰相机"
                        : cam.name
                    return (
                      camLabel.toLocaleLowerCase().includes(query) ||
                      "相机".includes(query)
                    )
                  })
                  if (isFiltering && filteredCameras.length === 0) return null
                  const camFolderCollapsed = Boolean(collapsedTwinIds.__folder_cameras__) && !query
                  const activeMainCameraId =
                    twinScene?.sceneSettings?.mainCameraId ?? twinCameras[0]?.id ?? "cam-main"
                  const camFolderMetaNode = (twinScene?.nodes ?? []).find(
                    (n) => n.id === "__cam_meta___folder__",
                  )
                  const camFolderHidden = Boolean(camFolderMetaNode?.props?.hidden)
                  const camFolderLocked = Boolean(camFolderMetaNode?.props?.locked)
                  const patchCameraFolderMeta = (
                    patch: Record<string, unknown>,
                    label: string,
                  ) => {
                    onUpdateTwinScene?.((prev) => {
                      const metaId = "__cam_meta___folder__"
                      const existing = (prev.nodes ?? []).find((n) => n.id === metaId)
                      const nextMeta: TwinSceneNode = existing
                        ? { ...existing, props: { ...existing.props, ...patch } }
                        : {
                            id: metaId,
                            kind: "transformGroup",
                            name: metaId,
                            visible: false,
                            selectable: false,
                            props: patch,
                          }
                      return {
                        ...prev,
                        nodes: existing
                          ? (prev.nodes ?? []).map((n) => (n.id === metaId ? nextMeta : n))
                          : [...(prev.nodes ?? []), nextMeta],
                      }
                    }, label)
                  }
                  const reorderTwinCamera = (
                    camId: string,
                    camDisplayName: string,
                    dir: "top" | "bottom" | "up" | "down",
                  ) => {
                    if (!onUpdateTwinScene) return
                    onUpdateTwinScene((prev) => {
                      const list = [...(prev.cameras ?? [])]
                      const idx = list.findIndex((c) => c.id === camId)
                      if (idx < 0 || list.length <= 1) return prev
                      const [picked] = list.splice(idx, 1)
                      if (!picked) return prev
                      if (dir === "top") list.unshift(picked)
                      else if (dir === "bottom") list.push(picked)
                      else if (dir === "up") list.splice(Math.max(0, idx - 1), 0, picked)
                      else list.splice(Math.min(list.length, idx + 1), 0, picked)
                      return { ...prev, cameras: list }
                    }, `调整相机层级 ${camDisplayName}`)
                  }
                  return (
                    <>
                      <ContextMenu>
                        <ContextMenuTrigger asChild disabled={disabled}>
                          <div
                            role="treeitem"
                            tabIndex={-1}
                            aria-level={2}
                            aria-expanded={!camFolderCollapsed}
                            className={cn(
                              "flex h-6 items-center gap-1 pl-4 pr-2 text-[11px] text-card-foreground transition-colors hover:bg-secondary/60",
                              camFolderHidden && "opacity-55",
                            )}
                          >
                            <button
                              type="button"
                              aria-label={camFolderCollapsed ? "展开相机" : "收起相机"}
                              onClick={(e) => {
                                e.stopPropagation()
                                toggleTwinCollapsed("__folder_cameras__")
                              }}
                              className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
                            >
                              <svg
                                viewBox="0 0 8 8"
                                className={cn(
                                  "size-2 shrink-0 transition-transform duration-150",
                                  !camFolderCollapsed && "rotate-90",
                                )}
                                fill="currentColor"
                                aria-hidden="true"
                              >
                                <polygon points="2,1 6.5,4 2,7" />
                              </svg>
                            </button>
                            <button
                              type="button"
                              disabled={disabled}
                              onClick={() => toggleTwinCollapsed("__folder_cameras__")}
                              className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                            >
                              {camFolderCollapsed ? (
                                <Folder className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                              ) : (
                                <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                              )}
                              <span className="truncate">相机</span>
                            </button>
                            {(camFolderHidden || camFolderLocked) && (
                              <span className="flex shrink-0 items-center gap-1 text-muted-foreground">
                                {camFolderLocked && (
                                  <Lock className="size-2.5" aria-label="相机分组已锁定" />
                                )}
                                {camFolderHidden && (
                                  <EyeOff className="size-2.5" aria-label="相机分组已隐藏" />
                                )}
                              </span>
                            )}
                          </div>
                        </ContextMenuTrigger>
                        <ContextMenuContent className="shb-context-menu shb-context-menu--auto">
                          {camFolderLocked ? (
                            <ContextMenuGroup>
                              <ContextMenuItem
                                disabled={disabled || !onUpdateTwinScene}
                                onSelect={() =>
                                  patchCameraFolderMeta(
                                    { hidden: !camFolderHidden },
                                    camFolderHidden ? "显示相机分组" : "隐藏相机分组",
                                  )
                                }
                              >
                                {camFolderHidden ? (
                                  <Eye aria-hidden="true" />
                                ) : (
                                  <EyeOff aria-hidden="true" />
                                )}
                                {camFolderHidden ? "显示" : "隐藏"}
                              </ContextMenuItem>
                              <ContextMenuItem
                                disabled={disabled || !onUpdateTwinScene}
                                onSelect={() =>
                                  patchCameraFolderMeta(
                                    { locked: false },
                                    "解锁相机分组",
                                  )
                                }
                              >
                                <LockOpen aria-hidden="true" />
                                解锁
                              </ContextMenuItem>
                            </ContextMenuGroup>
                          ) : (
                          <>
                          <ContextMenuGroup>
                            <ContextMenuItem disabled>
                              <Pencil aria-hidden="true" />
                              重命名
                            </ContextMenuItem>
                          </ContextMenuGroup>
                          <ContextMenuSeparator />
                          <ContextMenuGroup>
                            <ContextMenuItem
                              disabled={disabled || !onUpdateTwinScene}
                              onSelect={() =>
                                patchCameraFolderMeta(
                                  { hidden: !camFolderHidden },
                                  camFolderHidden ? "显示相机分组" : "隐藏相机分组",
                                )
                              }
                            >
                              {camFolderHidden ? (
                                <Eye aria-hidden="true" />
                              ) : (
                                <EyeOff aria-hidden="true" />
                              )}
                              {camFolderHidden ? "显示" : "隐藏"}
                            </ContextMenuItem>
                            <ContextMenuItem
                              disabled={disabled || !onUpdateTwinScene}
                              onSelect={() =>
                                patchCameraFolderMeta(
                                  { locked: !camFolderLocked },
                                  camFolderLocked ? "解锁相机分组" : "锁定相机分组",
                                )
                              }
                            >
                              <Lock aria-hidden="true" />
                              锁定
                            </ContextMenuItem>
                          </ContextMenuGroup>
                          <ContextMenuSeparator />
                          <ContextMenuGroup>
                            <ContextMenuItem onSelect={() => onCopyBoardInteraction?.()}>
                              <Copy aria-hidden="true" />
                              复制交互
                            </ContextMenuItem>
                          </ContextMenuGroup>
                          <ContextMenuSeparator />
                          <ContextMenuGroup>
                            <ContextMenuItem onSelect={handleCollapseAll}>
                              <ChevronsDownUp aria-hidden="true" />
                              折叠所有
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={handleExpandAll}>
                              <ChevronsUpDown aria-hidden="true" />
                              展开所有
                            </ContextMenuItem>
                          </ContextMenuGroup>
                          <ContextMenuSeparator />
                          <ContextMenuGroup>
                            <ContextMenuItem disabled>
                              <ArrowUpToLine aria-hidden="true" />
                              置于顶层
                            </ContextMenuItem>
                            <ContextMenuItem disabled>
                              <ArrowDownToLine aria-hidden="true" />
                              置于底层
                            </ContextMenuItem>
                            <ContextMenuItem disabled>
                              <ArrowUp aria-hidden="true" />
                              上移一层
                            </ContextMenuItem>
                            <ContextMenuItem disabled>
                              <ArrowDown aria-hidden="true" />
                              下移一层
                            </ContextMenuItem>
                          </ContextMenuGroup>
                          </>
                          )}
                        </ContextMenuContent>
                      </ContextMenu>

                      {!camFolderCollapsed &&
                        filteredCameras.map((cam) => {
                          const camLabel =
                            cam.kind === "arcRotate" &&
                            (!cam.name || cam.name === "主相机")
                              ? "鸟瞰相机"
                              : cam.name
                          const isSelected =
                            selectedTwinTarget?.kind === "camera" &&
                            selectedTwinTarget.id === cam.id
                          const isMainCam = cam.id === activeMainCameraId
                          const camMetaNode = (twinScene?.nodes ?? []).find(
                            (n) => n.id === `__cam_meta_${cam.id}`,
                          )
                          const camHidden =
                            !isMainCam &&
                            (cam.enabled === false || Boolean(camMetaNode?.props?.cameraHidden))
                          const camLocked =
                            camFolderLocked || (!isMainCam && Boolean(camMetaNode?.props?.locked))
                          const camOrderIdx = twinCameras.findIndex((c) => c.id === cam.id)
                          const isFirstCam = camOrderIdx <= 0
                          const isLastCam = camOrderIdx < 0 || camOrderIdx >= twinCameras.length - 1
                          const cameraAnimNodes = (twinScene?.nodes ?? []).filter(
                            (n) =>
                              n.kind === "pathAnimation" &&
                              (n.props?.cameraId === cam.id || n.id === `patrol-${cam.id}`),
                          )
                          const camCollapsed = Boolean(collapsedTwinIds[cam.id]) && !query

                          const patchCameraMeta = (
                            patch: Record<string, unknown>,
                            cameraEnabled?: boolean,
                            label?: string,
                          ) => {
                            onUpdateTwinScene?.((prev) => {
                              const metaId = `__cam_meta_${cam.id}`
                              const existing = (prev.nodes ?? []).find((n) => n.id === metaId)
                              const nextMeta: TwinSceneNode = existing
                                ? { ...existing, props: { ...existing.props, ...patch } }
                                : {
                                    id: metaId,
                                    kind: "transformGroup",
                                    name: metaId,
                                    visible: false,
                                    selectable: false,
                                    props: patch,
                                  }
                              const nextNodes = existing
                                ? (prev.nodes ?? []).map((n) => (n.id === metaId ? nextMeta : n))
                                : [...(prev.nodes ?? []), nextMeta]
                              const nextCameras =
                                cameraEnabled === undefined
                                  ? prev.cameras
                                  : (prev.cameras ?? []).map((item) =>
                                      item.id === cam.id
                                        ? { ...item, enabled: cameraEnabled }
                                        : item,
                                    )
                              return {
                                ...prev,
                                ...(nextCameras ? { cameras: nextCameras } : {}),
                                nodes: nextNodes,
                              }
                            }, label)
                          }

                          return (
                            <div key={cam.id}>
                              <ContextMenu>
                                <ContextMenuTrigger asChild disabled={disabled}>
                                  <div
                                    role="treeitem"
                                    tabIndex={-1}
                                    aria-level={3}
                                    aria-expanded={cameraAnimNodes.length > 0 ? !camCollapsed : undefined}
                                    aria-selected={isSelected}
                                    data-selected={isSelected || undefined}
                                    onDragOver={(e) => {
                                      if (disabled) return
                                      if (e.dataTransfer.types.includes("application/x-dt-preset")) {
                                        e.preventDefault()
                                        e.dataTransfer.dropEffect = "copy"
                                      }
                                    }}
                                    onDrop={(e) => {
                                      if (disabled) return
                                      const presetId = e.dataTransfer.getData("application/x-dt-preset")
                                      if (presetId && onDropPresetOnCamera) {
                                        e.preventDefault()
                                        onDropPresetOnCamera(cam.id, presetId)
                                      }
                                    }}
                                    className={cn(
                                      "group/cam flex h-6 items-center gap-1 pr-1.5 text-[11px] transition-colors",
                                      cameraAnimNodes.length > 0 ? "pl-6" : "pl-9",
                                      isSelected
                                        ? "bg-primary text-primary-foreground"
                                        : "text-card-foreground hover:bg-secondary/60 hover:text-foreground",
                                      camHidden && !isSelected && "opacity-55",
                                    )}
                                  >
                                    {cameraAnimNodes.length > 0 && (
                                      <button
                                        type="button"
                                        aria-label={camCollapsed ? `展开${camLabel}` : `收起${camLabel}`}
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          toggleTwinCollapsed(cam.id)
                                        }}
                                        className={cn(
                                          "flex size-3.5 shrink-0 items-center justify-center rounded-sm",
                                          isSelected
                                            ? "text-primary-foreground/85 hover:text-primary-foreground"
                                            : "text-muted-foreground hover:text-foreground",
                                        )}
                                      >
                                        <svg
                                          viewBox="0 0 8 8"
                                          className={cn(
                                            "size-2 shrink-0 transition-transform duration-150",
                                            !camCollapsed && "rotate-90",
                                          )}
                                          fill="currentColor"
                                          aria-hidden="true"
                                        >
                                          <polygon points="2,1 6.5,4 2,7" />
                                        </svg>
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      disabled={disabled}
                                      onDoubleClick={() =>
                                        setRenaming({
                                          id: cam.id,
                                          name: camLabel,
                                          twinKind: "camera",
                                        })
                                      }
                                      onClick={() => {
                                        if (onSelectTwinTarget) {
                                          onSelectTwinTarget({ kind: "camera", id: cam.id })
                                        } else {
                                          applySelection([])
                                        }
                                      }}
                                      className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                                    >
                                      <Camera
                                        className={cn(
                                          "size-3.5 shrink-0",
                                          isSelected
                                            ? "text-primary-foreground"
                                            : "text-muted-foreground",
                                        )}
                                        aria-hidden="true"
                                      />
                                      <span className="truncate">{camLabel}</span>
                                    </button>
                                    {!isMainCam && (
                                      <div className="flex shrink-0 items-center gap-0.5">
                                        <button
                                          type="button"
                                          disabled={disabled || !onUpdateTwinScene}
                                          aria-label={camLocked ? "解锁相机" : "锁定相机"}
                                          title={camLocked ? "解锁相机" : "锁定相机"}
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            patchCameraMeta(
                                              { locked: !camLocked },
                                              undefined,
                                              `${camLocked ? "解锁" : "锁定"}相机：${camLabel}`,
                                            )
                                          }}
                                          className={cn(
                                            "flex size-4 items-center justify-center rounded-sm transition-opacity",
                                            camLocked || isSelected
                                              ? "opacity-100"
                                              : "opacity-0 group-hover/cam:opacity-100",
                                          )}
                                        >
                                          {camLocked ? (
                                            <Lock className="size-2.5" aria-hidden="true" />
                                          ) : (
                                            <LockOpen className="size-2.5" aria-hidden="true" />
                                          )}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={disabled || !onUpdateTwinScene}
                                          aria-label={camHidden ? "显示相机" : "隐藏相机"}
                                          title={camHidden ? "显示相机" : "隐藏相机"}
                                          onClick={(e) => {
                                            e.stopPropagation()
                                            const nextHidden = !camHidden
                                            patchCameraMeta(
                                              { cameraHidden: nextHidden },
                                              !nextHidden,
                                              `${nextHidden ? "隐藏" : "显示"}相机：${camLabel}`,
                                            )
                                          }}
                                          className={cn(
                                            "flex size-4 items-center justify-center rounded-sm transition-opacity",
                                            camHidden || isSelected
                                              ? "opacity-100"
                                              : "opacity-0 group-hover/cam:opacity-100",
                                          )}
                                        >
                                          {camHidden ? (
                                            <EyeOff className="size-2.5" aria-hidden="true" />
                                          ) : (
                                            <Eye className="size-2.5" aria-hidden="true" />
                                          )}
                                        </button>
                                      </div>
                                    )}
                                  </div>
                                </ContextMenuTrigger>
                                <ContextMenuContent className="shb-context-menu shb-context-menu--auto">
                                  {!isMainCam && camLocked ? (
                                    <ContextMenuGroup>
                                      <ContextMenuItem
                                        disabled={disabled || !onUpdateTwinScene}
                                        onSelect={() => {
                                          const nextHidden = !camHidden
                                          patchCameraMeta(
                                            { cameraHidden: nextHidden },
                                            !nextHidden,
                                            `${nextHidden ? "隐藏" : "显示"}相机：${camLabel}`,
                                          )
                                        }}
                                      >
                                        {camHidden ? (
                                          <Eye aria-hidden="true" />
                                        ) : (
                                          <EyeOff aria-hidden="true" />
                                        )}
                                        {camHidden ? "显示" : "隐藏"}
                                      </ContextMenuItem>
                                      <ContextMenuItem
                                        disabled={disabled || camFolderLocked || !onUpdateTwinScene}
                                        title={camFolderLocked ? "请先解锁相机分组" : undefined}
                                        onSelect={() => {
                                          if (camFolderLocked) return
                                          patchCameraMeta(
                                            { locked: false },
                                            undefined,
                                            `解锁相机：${camLabel}`,
                                          )
                                        }}
                                      >
                                        <LockOpen aria-hidden="true" />
                                        解锁
                                      </ContextMenuItem>
                                    </ContextMenuGroup>
                                  ) : (
                                  <>
                                  <ContextMenuGroup>
                                    <ContextMenuItem
                                      onSelect={() =>
                                        setRenaming({
                                          id: cam.id,
                                          name: camLabel,
                                          twinKind: "camera",
                                        })
                                      }
                                    >
                                      <Pencil aria-hidden="true" />
                                      重命名
                                    </ContextMenuItem>
                                  </ContextMenuGroup>
                                  {!isMainCam && (
                                    <>
                                      <ContextMenuSeparator />
                                      <ContextMenuGroup>
                                        <ContextMenuItem
                                          disabled={disabled || !onUpdateTwinScene}
                                          onSelect={() => {
                                            const nextHidden = !camHidden
                                            patchCameraMeta(
                                              { cameraHidden: nextHidden },
                                              !nextHidden,
                                              `${nextHidden ? "隐藏" : "显示"}相机：${camLabel}`,
                                            )
                                          }}
                                        >
                                          {camHidden ? (
                                            <Eye aria-hidden="true" />
                                          ) : (
                                            <EyeOff aria-hidden="true" />
                                          )}
                                          {camHidden ? "显示" : "隐藏"}
                                        </ContextMenuItem>
                                        <ContextMenuItem
                                          disabled={disabled || !onUpdateTwinScene}
                                          onSelect={() =>
                                            patchCameraMeta(
                                              { locked: true },
                                              undefined,
                                              `锁定相机：${camLabel}`,
                                            )
                                          }
                                        >
                                          <Lock aria-hidden="true" />
                                          锁定
                                        </ContextMenuItem>
                                      </ContextMenuGroup>
                                    </>
                                  )}
                                  <ContextMenuSeparator />
                                  <ContextMenuGroup>
                                    <ContextMenuItem onSelect={() => onCopyBoardInteraction?.()}>
                                      <Copy aria-hidden="true" />
                                      复制交互
                                    </ContextMenuItem>
                                    {onCopyTwinData && (
                                      <ContextMenuItem onSelect={() => onCopyTwinData(cam.id)}>
                                        <Database aria-hidden="true" />
                                        复制数据
                                      </ContextMenuItem>
                                    )}
                                    {canPasteTwinData && onPasteTwinData && (
                                      <ContextMenuItem
                                        disabled={disabled || camLocked}
                                        onSelect={() => onPasteTwinData(cam.id)}
                                      >
                                        <ClipboardPaste aria-hidden="true" />
                                        粘贴数据
                                      </ContextMenuItem>
                                    )}
                                    {cam.kind === "thirdPerson" && onSaveToAssetLibrary && (
                                      <ContextMenuItem
                                        disabled={disabled}
                                        onSelect={() => onSaveToAssetLibrary(cam.id)}
                                      >
                                        <BookmarkPlus aria-hidden="true" />
                                        添加到资产库
                                      </ContextMenuItem>
                                    )}
                                  </ContextMenuGroup>
                                  <ContextMenuSeparator />
                                  <ContextMenuGroup>
                                    <ContextMenuItem
                                      disabled={isMainCam || !onUpdateTwinScene}
                                      onSelect={() =>
                                        onUpdateTwinScene?.(
                                          (prev) => ({
                                            ...prev,
                                            sceneSettings: {
                                              ...(prev.sceneSettings ??
                                                createDefaultTwinSceneSettings()),
                                              mainCameraId: cam.id,
                                            },
                                          }),
                                          `设为主相机：${camLabel}`,
                                        )
                                      }
                                    >
                                      <Camera aria-hidden="true" />
                                      {isMainCam ? "已设为主相机" : "设为主相机"}
                                    </ContextMenuItem>
                                  </ContextMenuGroup>
                                  <ContextMenuSeparator />
                                  <ContextMenuGroup>
                                    <ContextMenuItem onSelect={handleCollapseAll}>
                                      <ChevronsDownUp aria-hidden="true" />
                                      折叠所有
                                    </ContextMenuItem>
                                    <ContextMenuItem onSelect={handleExpandAll}>
                                      <ChevronsUpDown aria-hidden="true" />
                                      展开所有
                                    </ContextMenuItem>
                                  </ContextMenuGroup>
                                  <ContextMenuSeparator />
                                  <ContextMenuGroup>
                                    <ContextMenuItem
                                      disabled={
                                        disabled ||
                                        camLocked ||
                                        twinCameras.length <= 1 ||
                                        isFirstCam ||
                                        !onUpdateTwinScene
                                      }
                                      onSelect={() => reorderTwinCamera(cam.id, camLabel, "top")}
                                    >
                                      <ArrowUpToLine aria-hidden="true" />
                                      置于顶层
                                    </ContextMenuItem>
                                    <ContextMenuItem
                                      disabled={
                                        disabled ||
                                        camLocked ||
                                        twinCameras.length <= 1 ||
                                        isLastCam ||
                                        !onUpdateTwinScene
                                      }
                                      onSelect={() => reorderTwinCamera(cam.id, camLabel, "bottom")}
                                    >
                                      <ArrowDownToLine aria-hidden="true" />
                                      置于底层
                                    </ContextMenuItem>
                                    <ContextMenuItem
                                      disabled={
                                        disabled ||
                                        camLocked ||
                                        twinCameras.length <= 1 ||
                                        isFirstCam ||
                                        !onUpdateTwinScene
                                      }
                                      onSelect={() => reorderTwinCamera(cam.id, camLabel, "up")}
                                    >
                                      <ArrowUp aria-hidden="true" />
                                      上移一层
                                    </ContextMenuItem>
                                    <ContextMenuItem
                                      disabled={
                                        disabled ||
                                        camLocked ||
                                        twinCameras.length <= 1 ||
                                        isLastCam ||
                                        !onUpdateTwinScene
                                      }
                                      onSelect={() => reorderTwinCamera(cam.id, camLabel, "down")}
                                    >
                                      <ArrowDown aria-hidden="true" />
                                      下移一层
                                    </ContextMenuItem>
                                  </ContextMenuGroup>
                                  {canDeleteTwinCamera(cam, twinCameras) && (
                                    <>
                                      <ContextMenuSeparator />
                                      <ContextMenuGroup>
                                        <ContextMenuItem
                                          disabled={disabled || !onDeleteTwinTarget}
                                          onSelect={() =>
                                            onDeleteTwinTarget?.({ kind: "camera", id: cam.id })
                                          }
                                        >
                                          <Trash2 aria-hidden="true" />
                                          删除
                                        </ContextMenuItem>
                                      </ContextMenuGroup>
                                    </>
                                  )}
                                  </>
                                  )}
                                </ContextMenuContent>
                              </ContextMenu>

                              {!camCollapsed &&
                                cameraAnimNodes.map((camAnimNode) => {
                                  const isAnimSelected =
                                    selectedTwinTarget?.kind === "node" &&
                                    selectedTwinTarget.id === camAnimNode.id
                                  const canDeleteCamAnim = canDeleteTwinNode(camAnimNode, pathAuthoring)
                                  return (
                                    <ContextMenu key={`cam-anim-${camAnimNode.id}`}>
                                      <ContextMenuTrigger asChild disabled={disabled}>
                                        <div
                                          role="treeitem"
                                          tabIndex={-1}
                                          aria-level={4}
                                          aria-selected={isAnimSelected}
                                          data-selected={isAnimSelected || undefined}
                                          className={cn(
                                            "flex h-6 items-center gap-1.5 pl-12 pr-2 text-[11px] transition-colors",
                                            isAnimSelected
                                              ? "bg-primary text-primary-foreground"
                                              : "text-card-foreground hover:bg-secondary/60 hover:text-foreground",
                                          )}
                                        >
                                          <button
                                            type="button"
                                            disabled={disabled}
                                            onClick={() =>
                                              onSelectTwinTarget?.({ kind: "node", id: camAnimNode.id })
                                            }
                                            className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                                          >
                                            <Link2
                                              className={cn(
                                                "size-3.5 shrink-0",
                                                isAnimSelected
                                                  ? "text-primary-foreground"
                                                  : "text-muted-foreground",
                                              )}
                                              aria-hidden="true"
                                            />
                                            <span className="truncate">
                                              {camAnimNode.name || "巡视动画"}
                                            </span>
                                          </button>
                                        </div>
                                      </ContextMenuTrigger>
                                      <ContextMenuContent className="shb-context-menu shb-context-menu--auto">
                                        <ContextMenuGroup>
                                          <ContextMenuItem
                                            disabled={disabled || !canDeleteCamAnim || !onDeleteTwinTarget}
                                            onSelect={() => {
                                              if (canDeleteCamAnim) {
                                                onDeleteTwinTarget?.({ kind: "node", id: camAnimNode.id })
                                              }
                                            }}
                                          >
                                            <Trash2 aria-hidden="true" />
                                            删除
                                          </ContextMenuItem>
                                        </ContextMenuGroup>
                                      </ContextMenuContent>
                                    </ContextMenu>
                                  )
                                })}
                            </div>
                          )
                        })}
                    </>
                  )
                })()}

                {twinNodeTreeRows
                  .filter((row) => {
                    if (row.rowKind === "material-ref") {
                      if (!query) return true
                      return (
                        row.material.name.toLocaleLowerCase().includes(query) ||
                        row.node.name.toLocaleLowerCase().includes(query)
                      )
                    }
                    const { node } = row
                    if (!query) return true
                    return (
                      node.name.toLocaleLowerCase().includes(query) ||
                      node.kind.toLocaleLowerCase().includes(query)
                    )
                  })
                  .map((row) => {
                    if (row.rowKind === "material-ref") {
                      const { node, material, depth } = row
                      const isMatSelected =
                        selectedTwinTarget?.kind === "material" &&
                        selectedTwinTarget.id === material.id
                      const canReplaceMatRef =
                        !disabled &&
                        isMaterialAssignableNode(node, twinScene?.materials) &&
                        !isMaterialUnableToReplace(material, twinScene?.nodes)
                      const isMatRefDropTarget = materialDropTarget === `${node.id}::matref`
                      return (
                        <ContextMenu key={`twin-matref-${node.id}-${material.id}`}>
                          <ContextMenuTrigger asChild disabled={disabled}>
                            <div
                              role="treeitem"
                              tabIndex={-1}
                              aria-level={depth + 2}
                              aria-selected={isMatSelected}
                              data-selected={isMatSelected || undefined}
                              data-drop-target={isMatRefDropTarget || undefined}
                              draggable={false}
                              onDragOver={(e) => {
                                if (twinDragId.current || !canReplaceMatRef) return
                                const hasMatDrag = e.dataTransfer.types.includes(
                                  "application/x-dt-material-id",
                                )
                                const hasPresetDrag =
                                  e.dataTransfer.types.includes("application/x-dt-preset")
                                if (hasMatDrag || hasPresetDrag) {
                                  e.preventDefault()
                                  e.dataTransfer.dropEffect = "copy"
                                  setMaterialDropTarget(`${node.id}::matref`)
                                }
                              }}
                              onDragLeave={() => {
                                setMaterialDropTarget((cur) =>
                                  cur === `${node.id}::matref` ? null : cur,
                                )
                              }}
                              onDrop={(e) => {
                                setMaterialDropTarget((cur) =>
                                  cur === `${node.id}::matref` ? null : cur,
                                )
                                if (twinDragId.current || !canReplaceMatRef) return
                                const matId = e.dataTransfer.getData("application/x-dt-material-id")
                                const presetId = e.dataTransfer.getData("application/x-dt-preset")
                                if (matId && onAssignMaterialToNode) {
                                  e.preventDefault()
                                  onAssignMaterialToNode(node.id, matId)
                                } else if (presetId && onDropPresetOnNode) {
                                  e.preventDefault()
                                  onDropPresetOnNode(node.id, presetId)
                                }
                              }}
                              style={{ paddingLeft: 16 + depth * 12 }}
                              className={cn(
                                "group/tmat flex h-6 items-center gap-1 pr-1 text-[11px] transition-colors",
                                isMatRefDropTarget && "ring-1 ring-emerald-400/70",
                                isMatSelected
                                  ? "bg-primary text-primary-foreground"
                                  : "text-muted-foreground hover:bg-secondary/60 hover:text-foreground",
                              )}
                            >
                              <span className="size-4 shrink-0" aria-hidden="true" />
                              <button
                                type="button"
                                disabled={disabled}
                                onDoubleClick={() => {
                                  setTwinSubTab("material")
                                  onSelectTwinTarget?.({ kind: "material", id: material.id })
                                }}
                                onClick={() => {
                                  if (onSelectTwinTarget) {
                                    onSelectTwinTarget({ kind: "material", id: material.id })
                                  }
                                }}
                                className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                              >
                                <Paintbrush
                                  className={cn(
                                    "size-3.5 shrink-0",
                                    isMatSelected ? "text-primary-foreground" : "text-muted-foreground",
                                  )}
                                  aria-hidden="true"
                                />
                                <span className="truncate">{material.name}</span>
                              </button>
                            </div>
                          </ContextMenuTrigger>
                          <ContextMenuContent className="shb-context-menu shb-context-menu--auto">
                            <ContextMenuGroup>
                              <ContextMenuItem
                                onSelect={() =>
                                  setRenaming({
                                    id: material.id,
                                    name: material.name,
                                    twinKind: "material",
                                  })
                                }
                              >
                                <Pencil aria-hidden="true" />
                                重命名
                              </ContextMenuItem>
                              <ContextMenuItem
                                onSelect={() => {
                                  setTwinSubTab("material")
                                  onSelectTwinTarget?.({ kind: "material", id: material.id })
                                }}
                              >
                                <Paintbrush aria-hidden="true" />
                                定位到材质列表
                              </ContextMenuItem>
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem
                                onSelect={() =>
                                  onUpdateTwinScene?.(
                                    (prev) => ({
                                      ...prev,
                                      nodes: (prev.nodes ?? []).map((n) =>
                                        n.id === node.id ? { ...n, visible: n.visible === false } : n,
                                      ),
                                    }),
                                    `${node.visible === false ? "显示" : "隐藏"} ${node.name}`,
                                  )
                                }
                              >
                                {node.visible === false ? (
                                  <Eye aria-hidden="true" />
                                ) : (
                                  <EyeOff aria-hidden="true" />
                                )}
                                {node.visible === false ? "显示" : "隐藏"}
                              </ContextMenuItem>
                              <ContextMenuItem
                                onSelect={() =>
                                  onUpdateTwinScene?.(
                                    (prev) => ({
                                      ...prev,
                                      nodes: (prev.nodes ?? []).map((n) =>
                                        n.id === node.id
                                          ? {
                                              ...n,
                                              props: {
                                                ...n.props,
                                                locked: !n.props?.locked,
                                              },
                                            }
                                          : n,
                                      ),
                                    }),
                                    `${node.props?.locked ? "解锁" : "锁定"} ${node.name}`,
                                  )
                                }
                              >
                                {node.props?.locked ? (
                                  <LockOpen aria-hidden="true" />
                                ) : (
                                  <Lock aria-hidden="true" />
                                )}
                                {node.props?.locked ? "解锁" : "锁定"}
                              </ContextMenuItem>
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem onSelect={() => onCopyBoardInteraction?.()}>
                                <Copy aria-hidden="true" />
                                复制交互
                              </ContextMenuItem>
                              {material.props?.isSurfaceWaterV2 !== true && (
                                <ContextMenuItem
                                  disabled={disabled || !onSaveToAssetLibrary}
                                  onSelect={() => onSaveToAssetLibrary?.(node.id)}
                                >
                                  <BookmarkPlus aria-hidden="true" />
                                  添加到资产库
                                </ContextMenuItem>
                              )}
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem onSelect={handleCollapseAll}>
                                <ChevronsDownUp aria-hidden="true" />
                                折叠所有
                              </ContextMenuItem>
                              <ContextMenuItem onSelect={handleExpandAll}>
                                <ChevronsUpDown aria-hidden="true" />
                                展开所有
                              </ContextMenuItem>
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem disabled>
                                <ArrowUpToLine aria-hidden="true" />
                                置于顶层
                              </ContextMenuItem>
                              <ContextMenuItem disabled>
                                <ArrowDownToLine aria-hidden="true" />
                                置于底层
                              </ContextMenuItem>
                              <ContextMenuItem disabled>
                                <ArrowUp aria-hidden="true" />
                                上移一层
                              </ContextMenuItem>
                              <ContextMenuItem disabled>
                                <ArrowDown aria-hidden="true" />
                                下移一层
                              </ContextMenuItem>
                            </ContextMenuGroup>
                          </ContextMenuContent>
                        </ContextMenu>
                      )
                    }

                    const { node, depth, hasChildren, isFolder } = row
                    const pairedLayer =
                      typeof node.props?.sourceLayerId === "string"
                        ? layerById.get(node.props.sourceLayerId)
                        : undefined
                    const isSelected =
                      (selectedTwinTarget?.kind === "node" && selectedTwinTarget.id === node.id) ||
                      (pairedLayer ? selectedSet.has(pairedLayer.id) : false) ||
                      selectedSet.has(node.id)
                    const isVisible = node.visible !== false && !pairedLayer?.hidden
                    const isLocked = Boolean(pairedLayer?.locked || node.props?.locked)
                    let isAncestorLocked = false
                    if (!isLocked && node.parentId) {
                      const allTwinNodes = twinScene?.nodes ?? []
                      const visitedAncestors = new Set<string>([node.id])
                      let ancId: string | undefined = node.parentId
                      while (ancId && !visitedAncestors.has(ancId)) {
                        visitedAncestors.add(ancId)
                        const anc = allTwinNodes.find((n) => n.id === ancId)
                        if (!anc) break
                        const ancPaired =
                          typeof anc.props?.sourceLayerId === "string"
                            ? layerById.get(anc.props.sourceLayerId)
                            : undefined
                        if (anc.props?.locked === true || ancPaired?.locked === true) {
                          isAncestorLocked = true
                          break
                        }
                        ancId = anc.parentId
                      }
                    }
                    const isProtectedRoot =
                      (node.kind as string) === "scene" || (node.kind as string) === "sky"
                    const renameGuard = canRenamePlottingNode(node)
                    const cloneGuard = canClonePlottingNode(node)
                    const removeGuard = canRemovePlottingNode(node)
                    const dragGuard = canDragPlottingNode(node)
                    const isPlottingMgr = isPlottingManagerNode(node)
                    const isMilitaryLayer = isMilitaryPlotLayerNode(node)
                    const isDataPlottingChild = isDataPlottingChildNode(node)
                    const isPanoramaNode = node.kind === "panorama"
                    const isPanoramaFolder =
                      node.kind === "transformGroup" &&
                      (node.props?.folderRole === "panorama" ||
                        node.id === "group-panorama" ||
                        node.name === "全景层")
                    const isDefaultCollapsedMap3d =
                      isMap3dRootNode(node) || isMap3dSubGroupNode(node)
                    const isNodeCollapsed =
                      (collapsedTwinIds[node.id] !== undefined
                        ? Boolean(collapsedTwinIds[node.id])
                        : isDefaultCollapsedMap3d) && !query
                    const NodeRowIcon = isFolder
                      ? isNodeCollapsed
                        ? Folder
                        : FolderOpen
                      : node.kind === "panorama"
                        ? CloudSun
                        : node.kind === "spotLight" || node.kind === "pointLight"
                          ? Lightbulb
                          : node.kind === "pathAnimation"
                            ? Link2
                            : node.kind === "layerAnimation"
                              ? Layers
                              : node.kind === "explodeAnimation" || node.props?.kitPieceType === "animation"
                                ? Sparkles
                                : node.kind === "carouselAnimation"
                                  ? Repeat
                                  : node.kind === "particleSystem"
                                    ? Flame
                                    : node.props?.kitPieceType === "physics-constraint"
                                      ? Link
                                      : node.props?.kitPieceType === "ao-region"
                                        ? Scan
                                        : node.kind === "marker"
                            ? MapPin
                            : node.kind === "water" || node.kind === "shallowWater"
                              ? Waves
                              : node.kind === "materialBrush" ||
                                  node.props?.kitPieceType === "pbr-material-proxy"
                                ? Paintbrush
                                : node.kind === "terrain"
                                  ? Mountain
                                  : node.props?.kitPieceType === "water-producer"
                                    ? Droplets
                                    : node.props?.kitPieceType === "terrain-material-layer"
                                      ? Layers
                                      : Box
                    const toggleNodeVisibility = () => {
                      if (!onUpdateTwinScene) {
                        if (pairedLayer) {
                          onUpdate(pairedLayer.id, { hidden: isVisible })
                        }
                        return
                      }
                      onUpdateTwinScene(
                        (prev) => {
                          const updated = {
                            ...prev,
                            ...(pairedLayer && prev.cuboids
                              ? {
                                  cuboids: prev.cuboids.map((c) =>
                                    c.id === pairedLayer.id ? { ...c, hidden: isVisible } : c,
                                  ),
                                }
                              : {}),
                            nodes: (prev.nodes ?? []).map((n) =>
                              n.id === node.id
                                ? { ...n, visible: !isVisible, props: { ...n.props, enable: !isVisible } }
                                : n,
                            ),
                          }
                          return node.props?.kitPieceType === "water-producer" && node.parentId
                            ? resyncShallowWaterOutflowPoints(updated, node.parentId)
                            : updated
                        },
                        `${isVisible ? "隐藏" : "显示"}${node.name}`,
                      )
                      if (isModelPathNode(node)) {
                        onSyncModelPath?.(node.id)
                      }
                    }
                    const toggleNodeLock = () => {
                      const nextLocked = !isLocked
                      const selectedIsChildOfThis =
                        isFolder &&
                        selectedTwinTarget?.kind === "node" &&
                        (twinScene?.nodes ?? []).some(
                          (n) => n.id === selectedTwinTarget.id && n.parentId === node.id,
                        )
                      if (nextLocked && (isSelected || selectedIsChildOfThis)) {
                        onSelectTwinTarget?.({ kind: "scene" })
                      }
                      if (!onUpdateTwinScene) {
                        if (pairedLayer) {
                          onUpdate(pairedLayer.id, { locked: nextLocked })
                        }
                        return
                      }
                      onUpdateTwinScene(
                        (prev) => ({
                          ...prev,
                          ...(pairedLayer && prev.cuboids
                            ? {
                                cuboids: prev.cuboids.map((c) =>
                                  c.id === pairedLayer.id ? { ...c, locked: nextLocked } : c,
                                ),
                              }
                            : {}),
                          nodes: (prev.nodes ?? []).map((n) =>
                            n.id === node.id
                              ? { ...n, props: { ...n.props, locked: nextLocked } }
                              : n,
                          ),
                        }),
                        `${isLocked ? "解锁" : "锁定"}${node.name}`,
                      )
                    }
                    const focusCameraOnNode = () => {
                      if (isMap3dAnyNode(node)) {
                        const check = applyMap3dLookAtCamera(
                          {
                            sceneSettings: twinScene?.sceneSettings,
                            cameras: twinScene?.cameras,
                            nodes: twinScene?.nodes,
                          },
                          node.id,
                        )
                        if (!check.ok) {
                          window.dispatchEvent(
                            new CustomEvent("dt:editor-toast", {
                              detail: { message: check.warning },
                            }),
                          )
                          return
                        }
                        onUpdateTwinScene?.((prev) => {
                          const framed = applyMap3dLookAtCamera(prev, node.id)
                          return framed.ok ? framed.nextScene : prev
                        }, `定位到 ${node.name}`)
                        window.dispatchEvent(
                          new CustomEvent("dt:focus-object-view", {
                            detail: { slotId: "", nodeId: node.id, durationSec: 0.45 },
                          }),
                        )
                        return
                      }
                      // Shanhaibi 1:1 camera focus: delegate directly to the Rust engine's
                      // bounding-sphere `focus_marker_view` without overwriting `scene.camera`
                      // with a hardcoded offset that breaks on small props or large mountains.
                      onSelectTwinTarget?.({ kind: "node", id: node.id })
                      window.dispatchEvent(
                        new CustomEvent("dt:focus-object-view", {
                          detail: { slotId: "", nodeId: node.id, durationSec: 0.45 },
                        }),
                      )
                    }
                    const reorderTwinNode = (dir: "top" | "bottom" | "up" | "down") => {
                      onUpdateTwinScene?.((prev) => {
                        const list = [...(prev.nodes ?? [])]
                        const siblingIndices: number[] = []
                        const targetParentId = node.parentId ?? undefined
                        for (let i = 0; i < list.length; i += 1) {
                          if ((list[i]?.parentId ?? undefined) === targetParentId) {
                            siblingIndices.push(i)
                          }
                        }
                        const posInSiblings = siblingIndices.findIndex(
                          (idx) => list[idx]?.id === node.id,
                        )
                        if (posInSiblings < 0 || siblingIndices.length < 2) return prev
                        const siblingNodes = siblingIndices.map((idx) => list[idx]!)
                        const [picked] = siblingNodes.splice(posInSiblings, 1)
                        if (!picked) return prev
                        if (dir === "top") siblingNodes.unshift(picked)
                        else if (dir === "bottom") siblingNodes.push(picked)
                        else if (dir === "up")
                          siblingNodes.splice(Math.max(0, posInSiblings - 1), 0, picked)
                        else
                          siblingNodes.splice(
                            Math.min(siblingNodes.length, posInSiblings + 1),
                            0,
                            picked,
                          )
                        for (let k = 0; k < siblingIndices.length; k += 1) {
                          list[siblingIndices[k]!] = siblingNodes[k]!
                        }
                        const reorderedIds = siblingNodes.map((n) => n.id)
                        const nextNodes = targetParentId
                          ? list.map((n) =>
                              n.id === targetParentId && Array.isArray(n.children)
                                ? {
                                    ...n,
                                    children: [
                                      ...reorderedIds.filter((cid) => n.children!.includes(cid)),
                                      ...n.children.filter((cid) => !reorderedIds.includes(cid)),
                                    ],
                                  }
                                : n,
                            )
                          : list
                        return { ...prev, nodes: nextNodes }
                      }, `调整层级 ${node.name}`)
                    }
                    const isTwinDropTarget = twinDropTarget === node.id
                    const isMaterialDropTarget = materialDropTarget === node.id
                    const canAssignMaterialHere =
                      !disabled &&
                      !isLocked &&
                      !isFolder &&
                      isMaterialAssignableNode(node, twinScene?.materials)
                    const canDropPresetHere = !disabled && !isLocked
                    const canDragTwinNode =
                      !disabled &&
                      !isLocked &&
                      dragGuard.allowed &&
                      canDragTwinNodeRule(node, twinScene?.nodes ?? [])
                    const canDeleteNode =
                      removeGuard.allowed &&
                      canDeleteTwinNode(
                        node,
                        pathAuthoring,
                        twinScene?.nodes ?? [],
                        surfaceAuthoring,
                      )
                    const isParticleManagerNode =
                      node.kind === "particleSystem" &&
                      node.props?.particleRole !== "particle" &&
                      node.props?.particleRole !== "particle-data"
                    const isLibManager = isLibraryModelManagerNode(node)
                    const isLibPiece = isLibraryModelPieceNode(node)
                    const isModelPath = isModelPathNode(node)
                    const nodeKpt = node.props?.kitPieceType
                    const isInsidePieceGroup = (() => {
                      const all = twinScene?.nodes ?? []
                      let curPid = node.parentId
                      let curId = node.id
                      for (let d = 0; d < 8 && curPid && curPid !== curId; d += 1) {
                        const p = all.find((n) => n.id === curPid)
                        if (!p) break
                        if (p.props?.kitPieceType === "piece-group") return true
                        curId = p.id
                        curPid = p.parentId
                      }
                      return false
                    })()
                    const isLibInternalSub =
                      isInsidePieceGroup ||
                      nodeKpt === "piece-group" ||
                      nodeKpt === "inline-library-mesh" ||
                      nodeKpt === "inline-primitive-leaf" ||
                      nodeKpt === "animation"
                    const isSurfaceRootNode =
                      node.kind === "water" ||
                      node.kind === "shallowWater" ||
                      node.kind === "terrain" ||
                      node.kind === "materialBrush"
                    const isSurfaceProxyNode = nodeKpt === "pbr-material-proxy"
                    const isSurfaceLayerNode = nodeKpt === "terrain-material-layer"
                    const isWaterProducerNode = nodeKpt === "water-producer"
                    const isModelsFolder = isFolder && node.props?.folderRole === "models"
                    const isLightsFolder = isLightsFolderNode(node)
                    const isFunctionalAreasFolder = isFunctionalAreasFolderNode(node)
                    const isAnimationsFolder = isAnimationsFolderNode(node)
                    const isParticlesFolder = isParticlesFolderNode(node)
                    const isParticleChild = isParticleChildNode(node)
                    const isPhysicsConstraint = isPhysicsConstraintNode(node)
                    const isFxAnimationNode =
                      node.kind === "pathAnimation" ||
                      node.kind === "layerAnimation" ||
                      node.kind === "explodeAnimation" ||
                      node.kind === "carouselAnimation"
                    const isGltfSubNode =
                      (node.props?.gltfSubMesh === true &&
                        node.props?.userLinkedInstance !== true) ||
                      node.props?.gltfSubGroup === true ||
                      (nodeKpt === "source-mesh-group" &&
                        typeof node.props?.gltfRootId === "string" &&
                        Boolean(node.props.gltfRootId))
                    const showCopyDataAction =
                      !isLibInternalSub &&
                      (isLibPiece ||
                        isModelPath ||
                        isSurfaceRootNode ||
                        isWaterProducerNode ||
                        node.kind === "pathAnimation" ||
                        node.kind === "spotLight" ||
                        node.kind === "pointLight" ||
                        nodeKpt === "ao-region" ||
                        node.kind === "primitive" ||
                        node.kind === "gltfModel" ||
                        nodeKpt === "mesh") &&
                      Boolean(onCopyTwinData)
                    const parentTwinNode = node.parentId
                      ? (twinScene?.nodes ?? []).find((n) => n.id === node.parentId)
                      : undefined
                    const isDirectChildOfLibPiece = Boolean(
                      parentTwinNode && isLibraryModelPieceNode(parentTwinNode),
                    )
                    const isBrushNonWaterProxy = Boolean(
                      isSurfaceProxyNode && parentTwinNode?.kind === "materialBrush",
                    )
                    const showFocusLocatorAction =
                      !isFolder &&
                      !isPanoramaNode &&
                      !isLibManager &&
                      !isLibInternalSub &&
                      !isModelPath &&
                      !isFxAnimationNode &&
                      !isParticleManagerNode &&
                      !isParticleChild &&
                      !isPhysicsConstraint &&
                      !isSurfaceProxyNode &&
                      !isSurfaceLayerNode
                    const showApplyOriginAction =
                      showFocusLocatorAction &&
                      !isLibPiece &&
                      !isDirectChildOfLibPiece &&
                      !isModelPath &&
                      !isGltfSubNode &&
                      node.kind !== "shallowWater" &&
                      !isWaterProducerNode
                    const canReorderNode =
                      !isLocked &&
                      !isPanoramaFolder &&
                      !isPanoramaNode &&
                      !isFolder &&
                      !isLibPiece &&
                      !isDirectChildOfLibPiece &&
                      !isModelPath &&
                      !isLibInternalSub &&
                      !isGltfSubNode &&
                      !isSurfaceProxyNode &&
                      !isSurfaceLayerNode &&
                      !isWaterProducerNode &&
                      node.kind !== "pathAnimation" &&
                      node.kind !== "layerAnimation" &&
                      node.kind !== "explodeAnimation" &&
                      !isParticleChild &&
                      !isPhysicsConstraint
                    const canContainDroppedTwinChild = (
                      dragSrc: TwinSceneNode,
                      targetParent: TwinSceneNode | undefined,
                      allNodes: TwinSceneNode[],
                    ): boolean => {
                      const plottingDrop = canDropPlottingNode(
                        allNodes,
                        dragSrc.id,
                        targetParent?.id,
                      )
                      if (!plottingDrop.allowed) return false
                      if (
                        isPlottingNode(dragSrc) ||
                        isPlottingManagerNode(targetParent) ||
                        isMilitaryPlotLayerNode(targetParent)
                      ) {
                        return plottingDrop.allowed
                      }
                      return canReparentTwinNode(dragSrc, targetParent, allNodes)
                    }
                    const handleDropTwinNode = (sourceId: string) => {
                      if (!sourceId || sourceId === node.id || !onUpdateTwinScene) return
                      onUpdateTwinScene((prev) => {
                        const list = [...(prev.nodes ?? [])]
                        const byId = new Map(list.map((item) => [item.id, item]))
                        const dragged = byId.get(sourceId)
                        const target = byId.get(node.id)
                        if (!dragged || !target || dragged.props?.isBuiltinGroup) return prev
                        const isTargetContainer =
                          isFolder || isMilitaryPlotLayerNode(target) || isPlottingManagerNode(target)
                        const nextParentId = isTargetContainer ? target.id : target.parentId
                        const targetParent = nextParentId ? byId.get(nextParentId) : undefined
                        if (!canContainDroppedTwinChild(dragged, targetParent, list)) return prev
                        const cleaned = list
                          .filter((item) => item.id !== sourceId)
                          .map((item) => {
                            const prevChildren = Array.isArray(item.children)
                              ? item.children.filter((cid) => cid !== sourceId)
                              : undefined
                            if (item.id === nextParentId) {
                              const base = prevChildren ?? []
                              return {
                                ...item,
                                children: base.includes(sourceId) ? base : [...base, sourceId],
                              }
                            }
                            return prevChildren !== undefined
                              ? { ...item, children: prevChildren }
                              : item
                          })
                        const updatedDragged: TwinSceneNode = {
                          ...dragged,
                          parentId: nextParentId,
                        }
                        if (isTargetContainer) {
                          cleaned.push(updatedDragged)
                        } else {
                          const targetIdx = cleaned.findIndex((item) => item.id === target.id)
                          if (targetIdx >= 0) {
                            cleaned.splice(targetIdx, 0, updatedDragged)
                          } else {
                            cleaned.push(updatedDragged)
                          }
                        }
                        return { ...prev, nodes: cleaned }
                      }, `移动图层 ${node.name}`)
                      if (isFolder && collapsedTwinIds[node.id]) {
                        setCollapsedTwinIds((prev) => ({ ...prev, [node.id]: false }))
                      }
                    }
                    return (
                      <ContextMenu key={`twin-node-${node.id}`}>
                        <ContextMenuTrigger asChild disabled={disabled}>
                          <div
                            ref={(el) => {
                              if (el) twinRowRefs.current.set(node.id, el)
                              else twinRowRefs.current.delete(node.id)
                            }}
                            role="treeitem"
                            tabIndex={-1}
                            aria-level={depth + 2}
                            aria-expanded={hasChildren ? !isNodeCollapsed : undefined}
                            aria-selected={isSelected}
                            data-selected={isSelected || undefined}
                            data-twin-node-id={node.id}
                            data-drop-target={isTwinDropTarget || isMaterialDropTarget || undefined}
                            draggable={canDragTwinNode}
                            onDragStart={(e) => {
                              if (!canDragTwinNode) return
                              twinDragId.current = node.id
                              e.dataTransfer.effectAllowed = "move"
                              e.dataTransfer.setData("text/plain", node.id)
                            }}
                            onDragOver={(e) => {
                              if (!twinDragId.current) {
                                const hasMatDrag = e.dataTransfer.types.includes(
                                  "application/x-dt-material-id",
                                )
                                const hasPresetDrag =
                                  e.dataTransfer.types.includes("application/x-dt-preset")
                                if (
                                  (hasMatDrag && canAssignMaterialHere) ||
                                  (hasPresetDrag && canDropPresetHere)
                                ) {
                                  e.preventDefault()
                                  e.dataTransfer.dropEffect = "copy"
                                  setMaterialDropTarget(node.id)
                                }
                                return
                              }
                              const dragSrc = (twinScene?.nodes ?? []).find(
                                (item) => item.id === twinDragId.current,
                              )
                              const isTargetContainer =
                                isFolder || isMilitaryPlotLayerNode(node) || isPlottingManagerNode(node)
                              const targetParent = isTargetContainer
                                ? node
                                : (twinScene?.nodes ?? []).find((item) => item.id === node.parentId)
                              if (
                                twinDragId.current === node.id ||
                                !dragSrc ||
                                !canContainDroppedTwinChild(dragSrc, targetParent, twinScene?.nodes ?? [])
                              ) {
                                return
                              }
                              e.preventDefault()
                              e.dataTransfer.dropEffect = "move"
                              setTwinDropTarget(node.id)
                            }}
                            onDragLeave={() => {
                              setTwinDropTarget((cur) => (cur === node.id ? null : cur))
                              setMaterialDropTarget((cur) => (cur === node.id ? null : cur))
                            }}
                            onDrop={(e) => {
                              const src = twinDragId.current
                              finishTwinDrag()
                              if (!src) {
                                const matId = e.dataTransfer.getData("application/x-dt-material-id")
                                const presetId = e.dataTransfer.getData("application/x-dt-preset")
                                if (matId && canAssignMaterialHere && onAssignMaterialToNode) {
                                  e.preventDefault()
                                  onAssignMaterialToNode(node.id, matId)
                                } else if (presetId && canDropPresetHere && onDropPresetOnNode) {
                                  e.preventDefault()
                                  onDropPresetOnNode(node.id, presetId)
                                }
                                return
                              }
                              e.preventDefault()
                              handleDropTwinNode(src)
                            }}
                            onDragEnd={finishTwinDrag}
                            style={{ paddingLeft: 16 + depth * 12 }}
                            className={cn(
                              "group/tnode relative flex h-7 items-center gap-1 pr-1 transition-colors",
                              isSelected
                                ? "bg-primary text-primary-foreground"
                                : "text-card-foreground hover:bg-secondary",
                              isTwinDropTarget && isFolder && "ring-1 ring-amber-400/70 ring-inset",
                              isMaterialDropTarget && "bg-emerald-500/15 ring-1 ring-emerald-400/80 ring-inset",
                            )}
                          >
                            {isTwinDropTarget && !isFolder && (
                              <span
                                aria-hidden="true"
                                className="pointer-events-none absolute inset-x-1 top-0 h-0.5 bg-amber-400"
                              />
                            )}
                            {hasChildren ? (
                              <button
                                type="button"
                                aria-label={isNodeCollapsed ? `展开 ${node.name}` : `收起 ${node.name}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  toggleTwinCollapsed(node.id)
                                }}
                                className={cn(
                                  "flex size-4 shrink-0 items-center justify-center rounded-sm",
                                  isSelected
                                    ? "text-primary-foreground/85 hover:text-primary-foreground"
                                    : "text-muted-foreground hover:text-foreground",
                                )}
                              >
                                <svg
                                  viewBox="0 0 8 8"
                                  className={cn(
                                    "size-2 shrink-0 transition-transform duration-150",
                                    !isNodeCollapsed && "rotate-90",
                                  )}
                                  fill="currentColor"
                                  aria-hidden="true"
                                >
                                  <polygon points="2,1 6.5,4 2,7" />
                                </svg>
                              </button>
                            ) : (
                              <span className="size-4 shrink-0" aria-hidden="true" />
                            )}
                            <button
                              type="button"
                              disabled={disabled}
                              onDoubleClick={() => {
                                if (
                                  !isLocked &&
                                  !isPanoramaFolder &&
                                  !isModelsFolder &&
                                  !isLightsFolder &&
                                  renameGuard.allowed
                                ) {
                                  setRenaming({
                                    id: node.id,
                                    name: node.name,
                                    twinKind: "node",
                                    pairedLayerId: pairedLayer?.id,
                                  })
                                }
                              }}
                              onClick={() => {
                                if (isLocked && (isPanoramaNode || isPanoramaFolder)) return
                                if (onSelectTwinTarget) {
                                  onSelectTwinTarget({ kind: "node", id: node.id })
                                } else {
                                  applySelection([pairedLayer?.id ?? node.id])
                                }
                              }}
                              className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                            >
                              {(() => {
                                const modelRoleDef = resolveNodeModelRoleDefinition(node)
                                return modelRoleDef ? (
                                  <ModelRoleIcon
                                    kind={modelRoleDef.iconKind}
                                    className={
                                      isSelected
                                        ? "text-primary-foreground"
                                        : "text-muted-foreground"
                                    }
                                  />
                                ) : (
                                  <NodeRowIcon
                                    className={cn(
                                      "size-3.5 shrink-0",
                                      isSelected ? "text-primary-foreground" : "text-muted-foreground",
                                    )}
                                    aria-hidden="true"
                                  />
                                )
                              })()}
                              <span className={cn("truncate text-xs", !isVisible && "opacity-50")}>
                                {node.name}
                              </span>
                              {(() => {
                                const instCount = countModelNodeInstances(
                                  node,
                                  twinScene?.nodes ?? [],
                                )
                                return instCount !== null ? (
                                  <span
                                    data-testid={`model-count-${node.id}`}
                                    className={cn(
                                      "shrink-0 font-mono text-[10px]",
                                      isSelected
                                        ? "text-primary-foreground/85"
                                        : "text-muted-foreground",
                                    )}
                                  >
                                    [{instCount}]
                                  </span>
                                ) : null
                              })()}
                              {isDataPlottingChild && (
                                <span
                                  title="由数据层驱动"
                                  className="ml-1 shrink-0 rounded-[2px] bg-sky-500/20 px-1 py-0 text-[9px] leading-tight text-sky-300"
                                >
                                  数据
                                </span>
                              )}
                              {isMilitaryLayer && (
                                <span
                                  title={renameGuard.reason}
                                  className="ml-1 shrink-0 rounded-[2px] bg-amber-500/15 px-1 py-0 text-[9px] leading-tight text-amber-300"
                                >
                                  只读
                                </span>
                              )}
                              {(() => {
                                const badgeText = formatTwinFxTargetBadge(node, twinScene?.nodes)
                                return badgeText ? (
                                  <span className="ml-1 max-w-[84px] shrink truncate rounded-[2px] bg-muted/70 px-1 py-0 text-[9px] leading-tight text-muted-foreground">
                                    {badgeText}
                                  </span>
                                ) : null
                              })()}
                            </button>
                            <div
                              className={cn(
                                "shrink-0 items-center gap-0.5",
                                !isVisible || isLocked
                                  ? "flex"
                                  : "hidden group-focus-within/tnode:flex group-hover/tnode:flex",
                              )}
                            >
                              {isPanoramaFolder || isPanoramaNode ? (
                                <>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    disabled={disabled}
                                    aria-label={`${isLocked ? "解锁" : "锁定"} ${node.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      toggleNodeLock()
                                    }}
                                    className={cn(
                                      "size-5",
                                      isSelected && "text-primary-foreground hover:bg-primary-foreground/15",
                                    )}
                                  >
                                    {isLocked ? <Lock /> : <LockOpen />}
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    disabled={disabled}
                                    aria-label={`${isVisible ? "隐藏" : "显示"} ${node.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      toggleNodeVisibility()
                                    }}
                                    className={cn(
                                      "size-5",
                                      isSelected && "text-primary-foreground hover:bg-primary-foreground/15",
                                    )}
                                  >
                                    {isVisible ? <Eye /> : <EyeOff />}
                                  </Button>
                                </>
                              ) : isSurfaceProxyNode ? null : (
                                <>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    disabled={disabled}
                                    aria-label={`${isVisible ? "隐藏" : "显示"} ${node.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      toggleNodeVisibility()
                                    }}
                                    className={cn(
                                      "size-5",
                                      isSelected && "text-primary-foreground hover:bg-primary-foreground/15",
                                    )}
                                  >
                                    {isVisible ? <Eye /> : <EyeOff />}
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-xs"
                                    disabled={disabled}
                                    aria-label={`${isLocked ? "解锁" : "锁定"} ${node.name}`}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      toggleNodeLock()
                                    }}
                                    className={cn(
                                      "size-5",
                                      isSelected && "text-primary-foreground hover:bg-primary-foreground/15",
                                    )}
                                  >
                                    {isLocked ? <Lock /> : <LockOpen />}
                                  </Button>
                                  {onDeleteTwinTarget && !isLocked && !isProtectedRoot && canDeleteNode && (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon-xs"
                                      disabled={disabled}
                                      aria-label={`删除 ${node.name}`}
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        onDeleteTwinTarget({ kind: "node", id: node.id })
                                      }}
                                      className={cn(
                                        "size-5",
                                        isSelected && "text-primary-foreground hover:bg-primary-foreground/15",
                                      )}
                                    >
                                      <Trash2 />
                                    </Button>
                                  )}
                                </>
                              )}
                            </div>
                          </div>
                        </ContextMenuTrigger>
                        {isLocked ? (
                          <ContextMenuContent className="shb-context-menu shb-context-menu--auto">
                            <ContextMenuGroup>
                              {!isBrushNonWaterProxy && (
                                <ContextMenuItem onSelect={toggleNodeVisibility}>
                                  {isVisible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                                  {isVisible ? "隐藏" : "显示"}
                                </ContextMenuItem>
                              )}
                              <ContextMenuItem onSelect={toggleNodeLock}>
                                <LockOpen aria-hidden="true" />
                                解锁
                              </ContextMenuItem>
                            </ContextMenuGroup>
                          </ContextMenuContent>
                        ) : isPanoramaFolder || isPanoramaNode ? (
                          <ContextMenuContent className="shb-context-menu shb-context-menu--auto">
                            <ContextMenuGroup>
                              <ContextMenuItem
                                disabled={disabled || isLocked || isPanoramaFolder}
                                onSelect={() => {
                                  if (isPanoramaFolder || isLocked) return
                                  setRenaming({
                                    id: node.id,
                                    name: node.name,
                                    twinKind: "node",
                                    pairedLayerId: pairedLayer?.id,
                                  })
                                }}
                              >
                                <Pencil aria-hidden="true" />
                                重命名
                              </ContextMenuItem>
                              <ContextMenuItem
                                disabled={disabled || isLocked || !canDeleteNode || !onDeleteTwinTarget}
                                onSelect={() => {
                                  if (!isLocked && canDeleteNode) {
                                    onDeleteTwinTarget?.({ kind: "node", id: node.id })
                                  }
                                }}
                              >
                                <Trash2 aria-hidden="true" />
                                删除
                              </ContextMenuItem>
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem onSelect={toggleNodeVisibility}>
                                {isVisible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                                {isVisible ? "隐藏" : "显示"}
                              </ContextMenuItem>
                              <ContextMenuItem onSelect={toggleNodeLock}>
                                {isLocked ? <LockOpen aria-hidden="true" /> : <Lock aria-hidden="true" />}
                                {isLocked ? "解锁" : "锁定"}
                              </ContextMenuItem>
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem onSelect={() => onCopyBoardInteraction?.()}>
                                <Copy aria-hidden="true" />
                                复制交互
                              </ContextMenuItem>
                              {isPanoramaNode && (
                                <ContextMenuItem
                                  disabled={disabled || !onSaveToAssetLibrary}
                                  onSelect={() => onSaveToAssetLibrary?.(pairedLayer?.id ?? node.id)}
                                >
                                  <BookmarkPlus aria-hidden="true" />
                                  添加到资产库
                                </ContextMenuItem>
                              )}
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem onSelect={handleCollapseAll}>
                                <ChevronsDownUp aria-hidden="true" />
                                折叠所有
                              </ContextMenuItem>
                              <ContextMenuItem onSelect={handleExpandAll}>
                                <ChevronsUpDown aria-hidden="true" />
                                展开所有
                              </ContextMenuItem>
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem disabled>
                                <ArrowUpToLine aria-hidden="true" />
                                置于顶层
                              </ContextMenuItem>
                              <ContextMenuItem disabled>
                                <ArrowDownToLine aria-hidden="true" />
                                置于底层
                              </ContextMenuItem>
                              <ContextMenuItem disabled>
                                <ArrowUp aria-hidden="true" />
                                上移一层
                              </ContextMenuItem>
                              <ContextMenuItem disabled>
                                <ArrowDown aria-hidden="true" />
                                下移一层
                              </ContextMenuItem>
                            </ContextMenuGroup>
                          </ContextMenuContent>
                        ) : isMap3dAnyNode(node) ? (
                          <ContextMenuContent className="shb-context-menu shb-context-menu--auto">
                            <ContextMenuGroup>
                              <ContextMenuItem
                                disabled={disabled || isLocked}
                                onSelect={() => {
                                  if (isLocked) return
                                  setRenaming({
                                    id: node.id,
                                    name: node.name,
                                    twinKind: "node",
                                    pairedLayerId: pairedLayer?.id,
                                  })
                                }}
                              >
                                <Pencil aria-hidden="true" />
                                重命名
                              </ContextMenuItem>
                              {!isMap3dSubNode(node) && (
                                <ContextMenuItem
                                  disabled={disabled || isLocked || !canDeleteNode || !onDeleteTwinTarget}
                                  onSelect={() => {
                                    if (!isLocked && canDeleteNode) {
                                      onDeleteTwinTarget?.({ kind: "node", id: node.id })
                                    }
                                  }}
                                >
                                  <Trash2 aria-hidden="true" />
                                  删除
                                </ContextMenuItem>
                              )}
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem onSelect={toggleNodeVisibility}>
                                {isVisible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                                {isVisible ? "隐藏" : "显示"}
                              </ContextMenuItem>
                              <ContextMenuItem onSelect={toggleNodeLock}>
                                {isLocked ? <LockOpen aria-hidden="true" /> : <Lock aria-hidden="true" />}
                                {isLocked ? "解锁" : "锁定"}
                              </ContextMenuItem>
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem onSelect={() => onCopyBoardInteraction?.()}>
                                <Copy aria-hidden="true" />
                                复制交互
                              </ContextMenuItem>
                              {onCopyTwinData && (
                                <ContextMenuItem onSelect={() => onCopyTwinData(node.id)}>
                                  <Database aria-hidden="true" />
                                  复制数据
                                </ContextMenuItem>
                              )}
                              {canPasteTwinData && onPasteTwinData && (
                                <ContextMenuItem
                                  disabled={disabled || isLocked || isAncestorLocked}
                                  onSelect={() => onPasteTwinData(node.id)}
                                >
                                  <ClipboardPaste aria-hidden="true" />
                                  粘贴数据
                                </ContextMenuItem>
                              )}
                              <ContextMenuItem
                                disabled={disabled || !onSaveToAssetLibrary}
                                onSelect={() => onSaveToAssetLibrary?.(pairedLayer?.id ?? node.id)}
                              >
                                <BookmarkPlus aria-hidden="true" />
                                添加到资产库
                              </ContextMenuItem>
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              {canApplyOriginOnMap3dNode(node) && (
                                <ContextMenuItem
                                  onSelect={() =>
                                    onUpdateTwinScene?.(
                                      (prev) => applyMap3dChangeToCurrentOrigin(prev, node.id),
                                      `原点应用 ${node.name}`,
                                    )
                                  }
                                >
                                  <MapPin aria-hidden="true" />
                                  原点应用
                                  {!isMap3dVisibleUnderCityOrigin(
                                    node,
                                    twinScene?.sceneSettings?.worldOrigin,
                                  ) ? (
                                    <Badge variant="outline" className="ml-auto h-4 px-1 text-[10px]">
                                      待同步原点
                                    </Badge>
                                  ) : null}
                                </ContextMenuItem>
                              )}
                              <ContextMenuItem onSelect={focusCameraOnNode}>
                                <Compass aria-hidden="true" />
                                定位
                              </ContextMenuItem>
                              {isMap3dSubNode(node) && (
                                <>
                                  <ContextMenuItem
                                    disabled={disabled || isLocked}
                                    onSelect={() => {
                                      const nextSelectable = !(node.selectable ?? node.props?.pickable ?? false)
                                      onUpdateTwinScene?.(
                                        (prev) => ({
                                          ...prev,
                                          nodes: (prev.nodes ?? []).map((n) =>
                                            n.id === node.id
                                              ? {
                                                  ...n,
                                                  selectable: nextSelectable,
                                                  highlightOnPick: nextSelectable
                                                    ? (n.highlightOnPick ?? true)
                                                    : false,
                                                  props: {
                                                    ...n.props,
                                                    pickable: nextSelectable,
                                                    "highlight-on-pick": nextSelectable
                                                      ? (n.highlightOnPick ?? true)
                                                      : false,
                                                  },
                                                }
                                              : n,
                                          ),
                                        }),
                                        `${nextSelectable ? "开启" : "关闭"}区域可选中 ${node.name}`,
                                      )
                                    }}
                                  >
                                    <Sparkles aria-hidden="true" />
                                    {node.selectable || node.props?.pickable
                                      ? "关闭可选中"
                                      : "开启可选中"}
                                  </ContextMenuItem>
                                  <ContextMenuItem
                                    disabled={disabled || isLocked}
                                    onSelect={() => {
                                      const targetMesh = isMap3dMeshNode(node)
                                        ? node
                                        : (twinScene?.nodes ?? []).find(
                                            (c) =>
                                              c.parentId === node.id &&
                                              isMap3dMeshNode(c) &&
                                              c.props?.mapMeshPart === "surface",
                                          ) ??
                                          (twinScene?.nodes ?? []).find(
                                            (c) => c.parentId === node.id && isMap3dMeshNode(c),
                                          )
                                      const sourceMat = targetMesh?.materialId
                                        ? (twinScene?.materials ?? []).find(
                                            (m) => m.id === targetMesh.materialId,
                                          )
                                        : undefined
                                      if (!targetMesh || !sourceMat) return
                                      const nextMatId = `mat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
                                      const cloned = cloneIndependentMaterialForNode(
                                        twinScene?.materials ?? [],
                                        sourceMat,
                                        nextMatId,
                                      )
                                      const renamed = {
                                        ...cloned,
                                        name: `${node.name}_独立材质`,
                                      }
                                      onUpdateTwinScene?.(
                                        (prev) => ({
                                          ...prev,
                                          materials: [...(prev.materials ?? []), renamed],
                                          nodes: (prev.nodes ?? []).map((n) =>
                                            n.id === targetMesh.id
                                              ? { ...n, materialId: renamed.id }
                                              : n,
                                          ),
                                        }),
                                        `创建区域独立材质 ${node.name}`,
                                      )
                                      onTwinSubTabChange?.("material")
                                      onSelectTwinTarget?.({ kind: "material", id: renamed.id })
                                    }}
                                  >
                                    <Copy aria-hidden="true" />
                                    独立材质
                                  </ContextMenuItem>
                                  <ContextMenuItem
                                    disabled={disabled || isLocked}
                                    onSelect={() => {
                                      const defaultPos = resolveMap3dRegionDefaultPosition(node)
                                      onUpdateTwinScene?.(
                                        (prev) => ({
                                          ...prev,
                                          nodes: (prev.nodes ?? []).map((n) =>
                                            n.id === node.id
                                              ? {
                                                  ...n,
                                                  position: defaultPos,
                                                  rotationDeg: [0, 0, 0],
                                                  scale: [1, 1, 1],
                                                }
                                              : n,
                                          ),
                                        }),
                                        `重置变换 ${node.name}`,
                                      )
                                    }}
                                  >
                                    <RotateCw aria-hidden="true" />
                                    重置变换
                                  </ContextMenuItem>
                                  {onDrillDownMap3dRegion && (
                                    <ContextMenuItem
                                      disabled={disabled}
                                      onSelect={() => onDrillDownMap3dRegion(node)}
                                    >
                                      <MapPin aria-hidden="true" />
                                      下钻至下级区域
                                    </ContextMenuItem>
                                  )}
                                  {(() => {
                                    if (!onDrillUpMap3d) return null
                                    const rootForDrill = findMap3dRootForNode(
                                      node,
                                      twinScene?.nodes ?? [],
                                    )
                                    const stack = getMap3dDrillStack(rootForDrill)
                                    if (!rootForDrill || stack.length <= 1) return null
                                    return (
                                      <ContextMenuItem
                                        disabled={disabled}
                                        onSelect={() =>
                                          onDrillUpMap3d(rootForDrill, stack.length - 2)
                                        }
                                      >
                                        <ArrowLeft aria-hidden="true" />
                                        返回上级 ({stack[stack.length - 2]?.name})
                                      </ContextMenuItem>
                                    )
                                  })()}
                                </>
                              )}
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem onSelect={handleCollapseAll}>
                                <ChevronsDownUp aria-hidden="true" />
                                折叠所有
                              </ContextMenuItem>
                              <ContextMenuItem onSelect={handleExpandAll}>
                                <ChevronsUpDown aria-hidden="true" />
                                展开所有
                              </ContextMenuItem>
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem
                                disabled={isLocked || !canReorderMap3dNode(node)}
                                onSelect={() => reorderTwinNode("top")}
                              >
                                <ArrowUpToLine aria-hidden="true" />
                                置于顶层
                              </ContextMenuItem>
                              <ContextMenuItem
                                disabled={isLocked || !canReorderMap3dNode(node)}
                                onSelect={() => reorderTwinNode("bottom")}
                              >
                                <ArrowDownToLine aria-hidden="true" />
                                置于底层
                              </ContextMenuItem>
                              <ContextMenuItem
                                disabled={isLocked || !canReorderMap3dNode(node)}
                                onSelect={() => reorderTwinNode("up")}
                              >
                                <ArrowUp aria-hidden="true" />
                                上移一层
                              </ContextMenuItem>
                              <ContextMenuItem
                                disabled={isLocked || !canReorderMap3dNode(node)}
                                onSelect={() => reorderTwinNode("down")}
                              >
                                <ArrowDown aria-hidden="true" />
                                下移一层
                              </ContextMenuItem>
                            </ContextMenuGroup>
                          </ContextMenuContent>
                        ) : (
                        <ContextMenuContent className="shb-context-menu shb-context-menu--auto">
                          <ContextMenuGroup>
                            <ContextMenuItem
                              disabled={
                                isLocked ||
                                isPanoramaFolder ||
                                isModelsFolder ||
                                isLightsFolder ||
                                !renameGuard.allowed
                              }
                              title={!renameGuard.allowed ? renameGuard.reason : undefined}
                              onSelect={() => {
                                if (!renameGuard.allowed || isModelsFolder || isLightsFolder) return
                                setRenaming({
                                  id: node.id,
                                  name: node.name,
                                  twinKind: "node",
                                  pairedLayerId: pairedLayer?.id,
                                })
                              }}
                            >
                              <Pencil aria-hidden="true" />
                              重命名
                            </ContextMenuItem>
                            {!isLibInternalSub &&
                              !isGltfSubNode &&
                              !isSurfaceProxyNode &&
                              !(isSurfaceLayerNode && !canDeleteNode) &&
                              !node.props?.isBuiltinGroup &&
                              (typeof node.props?.folderRole !== "string" ||
                                isLightsFolder ||
                                isFunctionalAreasFolder ||
                                isAnimationsFolder ||
                                isParticlesFolder) && (
                              <ContextMenuItem
                                disabled={
                                  disabled ||
                                  isProtectedRoot ||
                                  isLocked ||
                                  !canDeleteNode ||
                                  !onDeleteTwinTarget
                                }
                                title={!removeGuard.allowed ? removeGuard.reason : undefined}
                                onSelect={() => {
                                  if (!isProtectedRoot && canDeleteNode) {
                                    onDeleteTwinTarget?.({ kind: "node", id: node.id })
                                  }
                                }}
                              >
                                <Trash2 aria-hidden="true" />
                                删除
                              </ContextMenuItem>
                            )}
                            {isModelsFolder && onUpdateTwinScene && (
                              <ContextMenuItem
                                disabled={disabled || isLocked}
                                onSelect={() => {
                                  const groupId = `node-group-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
                                  onUpdateTwinScene((prev) => {
                                    const existingNames = new Set((prev.nodes ?? []).map((n) => n.name))
                                    let nextName = "模型组"
                                    let idx = 1
                                    while (existingNames.has(nextName)) {
                                      nextName = `模型组${idx}`
                                      idx += 1
                                    }
                                    const newGroup: TwinSceneNode = {
                                      id: groupId,
                                      name: nextName,
                                      parentId: node.id,
                                      kind: "transformGroup",
                                      visible: true,
                                      selectable: true,
                                      position: [0, 0, 0],
                                      rotationDeg: [0, 0, 0],
                                      scale: [1, 1, 1],
                                      children: [],
                                      props: {
                                        kitPieceType: "transform-node",
                                        "child-selection-exclusive": false,
                                      },
                                    }
                                    return {
                                      ...prev,
                                      nodes: [
                                        ...(prev.nodes ?? []).map((n) =>
                                          n.id === node.id
                                            ? { ...n, children: [...(n.children ?? []), groupId] }
                                            : n,
                                        ),
                                        newGroup,
                                      ],
                                    }
                                  }, "新建模型组")
                                  onSelectTwinTarget?.({ kind: "node", id: groupId })
                                }}
                              >
                                <FolderPlus aria-hidden="true" />
                                新建模型组
                              </ContextMenuItem>
                            )}
                            <ModelContextMenuItems
                              node={node}
                              canExpandSubmeshes={
                                resolveNodeModelRoleDefinition(node)?.role === "scene-model" &&
                                node.props?.encryptedGlb !== true &&
                                Boolean(node.props?.modelUrl ?? node.props?.gltfUrl) &&
                                !(twinScene?.nodes ?? []).some(
                                  (n) => n.parentId === node.id || n.props?.gltfRootId === node.id,
                                )
                              }
                              disabled={disabled || isLocked}
                              handlers={{
                                onReplaceSceneModel,
                                onExpandSceneSubmeshes,
                                onCreateLinkedInstance: onUpdateTwinScene
                                  ? (sourceNodeId) => {
                                      let createdId: string | null = null
                                      onUpdateTwinScene((prev) => {
                                        const res = createLinkedMeshInstance({
                                          scene: prev,
                                          sourceNodeId,
                                          makeId: () =>
                                            `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                                        })
                                        createdId = res.createdInstanceId
                                        return res.nextScene
                                      }, `创建关联实例 ${node.name}`)
                                      if (createdId) {
                                        onSelectTwinTarget?.({ kind: "node", id: createdId })
                                      }
                                    }
                                  : undefined,
                                onCreateModelPath,
                                onSprayVegetationCluster,
                                onResetModelDefaults: onUpdateTwinScene
                                  ? (targetNodeId) => {
                                      onUpdateTwinScene(
                                        (prev) => ({
                                          ...prev,
                                          nodes: (prev.nodes ?? []).map((n) =>
                                            n.id === targetNodeId
                                              ? resetModelNodeAllDefaults(n)
                                              : n,
                                          ),
                                        }),
                                        `恢复模型默认配置 ${node.name}`,
                                      )
                                      if (isModelPath) {
                                        onSyncModelPath?.(targetNodeId)
                                      }
                                    }
                                  : undefined,
                              }}
                            />
                            {isPlottingMgr && onUpdateTwinScene && (
                              <ContextMenuItem
                                disabled={disabled || isLocked}
                                onSelect={() =>
                                  onUpdateTwinScene(
                                    (prev) =>
                                      addPlottingChildInstance(
                                        prev,
                                        node.id,
                                        () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                                      ).nextScene,
                                    `添加子标绘 ${node.name}`,
                                  )
                                }
                              >
                                <MapPin aria-hidden="true" />
                                添加子标绘
                              </ContextMenuItem>
                            )}
                            {!isFolder && !isMilitaryLayer && !isDataPlottingChild && isPlottingChildNode(node) && onUpdateTwinScene && (
                              <ContextMenuItem
                                disabled={disabled || isLocked || !cloneGuard.allowed}
                                title={!cloneGuard.allowed ? cloneGuard.reason : undefined}
                                onSelect={() => {
                                  if (!cloneGuard.allowed || !node.parentId) return
                                  onUpdateTwinScene(
                                    (prev) =>
                                      addPlottingChildInstance(
                                        prev,
                                        node.parentId!,
                                        () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                                        node.position,
                                      ).nextScene,
                                    `克隆标绘 ${node.name}`,
                                  )
                                }}
                              >
                                <Layers aria-hidden="true" />
                                复制子标绘
                              </ContextMenuItem>
                            )}
                            {isSurfaceProxyNode && onUpdateTwinScene && (
                              <ContextMenuItem
                                disabled={disabled || isLocked}
                                onSelect={() => {
                                  let createdId: string | null = null
                                  let errMsg: string | null = null
                                  onUpdateTwinScene((prev) => {
                                    const res = appendTerrainMaterialLayer(prev, node.id)
                                    if (!res.ok) {
                                      errMsg = res.error
                                      return prev
                                    }
                                    createdId = res.createdLayerId
                                    return res.nextScene
                                  }, `添加材质层 ${node.name}`)
                                  if (createdId) {
                                    onSelectTwinTarget?.({ kind: "node", id: createdId })
                                  } else if (errMsg) {
                                    window.dispatchEvent(
                                      new CustomEvent("dt:editor-toast", {
                                        detail: { message: errMsg },
                                      }),
                                    )
                                  }
                                }}
                              >
                                <Plus aria-hidden="true" />
                                添加材质层
                              </ContextMenuItem>
                            )}
                          </ContextMenuGroup>
                          {!isBrushNonWaterProxy && (
                            <>
                              <ContextMenuSeparator />
                              <ContextMenuGroup>
                                <ContextMenuItem onSelect={toggleNodeVisibility}>
                                  {isVisible ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
                                  {isVisible ? "隐藏" : "显示"}
                                </ContextMenuItem>
                                <ContextMenuItem onSelect={toggleNodeLock}>
                                  {isLocked ? <LockOpen aria-hidden="true" /> : <Lock aria-hidden="true" />}
                                  {isLocked ? "解锁" : "锁定"}
                                </ContextMenuItem>
                              </ContextMenuGroup>
                            </>
                          )}
                          <ContextMenuSeparator />
                          <ContextMenuGroup>
                            <ContextMenuItem onSelect={() => onCopyBoardInteraction?.()}>
                              <Copy aria-hidden="true" />
                              复制交互
                            </ContextMenuItem>
                            {showCopyDataAction && (
                              <ContextMenuItem onSelect={() => onCopyTwinData?.(node.id)}>
                                <Database aria-hidden="true" />
                                复制数据
                              </ContextMenuItem>
                            )}
                            {showCopyDataAction && canPasteTwinData && onPasteTwinData && (
                              <ContextMenuItem
                                disabled={disabled || isLocked || isAncestorLocked}
                                onSelect={() => onPasteTwinData(node.id)}
                              >
                                <ClipboardPaste aria-hidden="true" />
                                粘贴数据
                              </ContextMenuItem>
                            )}
                            {(isPanoramaNode ||
                              isParticleManagerNode ||
                              (isGltfSubNode && !isLibInternalSub) ||
                              node.kind === "gltfModel" ||
                              node.kind === "primitive") &&
                              onSaveToAssetLibrary && (
                              <ContextMenuItem
                                onSelect={() => onSaveToAssetLibrary(pairedLayer?.id ?? node.id)}
                              >
                                <BookmarkPlus aria-hidden="true" />
                                添加到资产库
                              </ContextMenuItem>
                            )}
                          </ContextMenuGroup>
                          {showFocusLocatorAction && (
                            <>
                              <ContextMenuSeparator />
                              <ContextMenuGroup>
                                {showApplyOriginAction && (
                                  <ContextMenuItem
                                    onSelect={() =>
                                      onUpdateTwinScene?.((prev) => {
                                        const pos = pairedLayer?.center ?? node.position ?? [0, 0, 0]
                                        const nextPos: [number, number, number] = [0, pos[1], 0]
                                        return {
                                          ...prev,
                                          ...(pairedLayer && prev.cuboids
                                            ? {
                                                cuboids: prev.cuboids.map((c) =>
                                                  c.id === pairedLayer.id
                                                    ? { ...c, center: nextPos }
                                                    : c,
                                                ),
                                              }
                                            : {}),
                                          nodes: (prev.nodes ?? []).map((n) =>
                                            n.id === node.id ? { ...n, position: nextPos } : n,
                                          ),
                                        }
                                      }, `原点应用 ${node.name}`)
                                    }
                                  >
                                    <MapPin aria-hidden="true" />
                                    原点应用
                                  </ContextMenuItem>
                                )}
                                <ContextMenuItem onSelect={focusCameraOnNode}>
                                  <Compass aria-hidden="true" />
                                  定位
                                </ContextMenuItem>
                              </ContextMenuGroup>
                            </>
                          )}
                          <ContextMenuSeparator />
                          <ContextMenuGroup>
                            <ContextMenuItem onSelect={handleCollapseAll}>
                              <ChevronsDownUp aria-hidden="true" />
                              折叠所有
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={handleExpandAll}>
                              <ChevronsUpDown aria-hidden="true" />
                              展开所有
                            </ContextMenuItem>
                          </ContextMenuGroup>
                          <ContextMenuSeparator />
                          <ContextMenuGroup>
                            <ContextMenuItem
                              disabled={!canReorderNode}
                              onSelect={() => reorderTwinNode("top")}
                            >
                              <ArrowUpToLine aria-hidden="true" />
                              置于顶层
                            </ContextMenuItem>
                            <ContextMenuItem
                              disabled={!canReorderNode}
                              onSelect={() => reorderTwinNode("bottom")}
                            >
                              <ArrowDownToLine aria-hidden="true" />
                              置于底层
                            </ContextMenuItem>
                            <ContextMenuItem
                              disabled={!canReorderNode}
                              onSelect={() => reorderTwinNode("up")}
                            >
                              <ArrowUp aria-hidden="true" />
                              上移一层
                            </ContextMenuItem>
                            <ContextMenuItem
                              disabled={!canReorderNode}
                              onSelect={() => reorderTwinNode("down")}
                            >
                              <ArrowDown aria-hidden="true" />
                              下移一层
                            </ContextMenuItem>
                          </ContextMenuGroup>
                        </ContextMenuContent>
                        )}
                      </ContextMenu>
                    )
                  })}

                {layers.some((l) => !shadowedLayerIds.has(l.id)) &&
                  !twinNodeTreeRows.some(
                    (r) => r.rowKind === "node" && r.node.props?.folderRole === "models",
                  ) && (
                    <div className="flex h-6 items-center gap-1.5 pl-5 pr-2 text-[11px] font-medium text-muted-foreground">
                      <Box className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="truncate">
                        模型层 ({layers.filter((l) => !shadowedLayerIds.has(l.id)).length})
                      </span>
                    </div>
                  )}
              </div>
            )}

            {expanded && layers.length > 0 && renderRows.length === 0 && (
              <Empty className="py-6">
                <EmptyHeader>
                  <EmptyDescription>没有匹配的组件</EmptyDescription>
                </EmptyHeader>
              </Empty>
            )}

            {expanded &&
              renderRows
                .filter((row) =>
                  isTwinEditMode && row.kind === "layer"
                    ? !shadowedLayerIds.has(row.node.layer.id)
                    : true,
                )
                .map((row) => {
                if (row.kind === "group-header") {
                  const { groupId, groupName, groupMembers, isGroupCollapsed } = row
                  const hasGroupMembers = groupMembers.length > 0
                  const allGroupHidden =
                    hasGroupMembers && groupMembers.every((m) => Boolean(m.hidden))
                  const groupVisibleAction = allGroupHidden ? "显示分组" : "隐藏分组"
                  const GroupVisibilityIcon = allGroupHidden ? EyeOff : Eye
                  const allGroupLocked =
                    hasGroupMembers && groupMembers.every((m) => Boolean(m.locked))
                  const groupLockAction = allGroupLocked ? "解锁分组" : "锁定分组"
                  const GroupLockIcon = allGroupLocked ? Lock : LockOpen
                  const GroupFolderIcon = isGroupCollapsed ? Folder : FolderOpen
                  const allGroupSelected =
                    hasGroupMembers && groupMembers.every((m) => selectedSet.has(m.id))
                  const groupMemberIds = groupMembers.map((m) => m.id)
                  const updateGroupMembers = (patch: LayerMetadata, label: string) => {
                    if (onBatchUpdate) {
                      onBatchUpdate(
                        groupMembers.map((m) => ({ id: m.id, patch })),
                        label,
                      )
                    } else {
                      for (const m of groupMembers) {
                        onUpdate(m.id, patch)
                      }
                    }
                  }
                  const toggleGroupHidden = () => {
                    const nextHidden = !allGroupHidden
                    updateGroupMembers(
                      { hidden: nextHidden },
                      `${nextHidden ? "隐藏" : "显示"}${groupName}`,
                    )
                  }
                  const toggleGroupLocked = () => {
                    const nextLocked = !allGroupLocked
                    updateGroupMembers(
                      { locked: nextLocked },
                      `${nextLocked ? "锁定" : "解锁"}${groupName}`,
                    )
                  }

                  return (
                    <ContextMenu key={`group:${groupId}`}>
                      <ContextMenuTrigger asChild disabled={disabled}>
                        <div
                          role="treeitem"
                          tabIndex={-1}
                          aria-level={2}
                          aria-expanded={!isGroupCollapsed}
                          aria-selected={allGroupSelected}
                          className={cn(
                            "group/layer-group flex h-7 items-center gap-1 pr-1 pl-4 text-xs transition-colors",
                            allGroupSelected
                              ? "bg-primary/20 text-foreground"
                              : "text-card-foreground hover:bg-secondary/70",
                          )}
                        >
                          <button
                            type="button"
                            aria-label={isGroupCollapsed ? "展开分组" : "收起分组"}
                            onClick={() =>
                              setCollapsedGroups((prev) => ({
                                ...prev,
                                [groupId]: !prev[groupId],
                              }))
                            }
                            className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
                          >
                            <svg
                              viewBox="0 0 8 8"
                              className={cn(
                                "size-2 shrink-0 transition-transform duration-150",
                                !isGroupCollapsed && "rotate-90",
                              )}
                              fill="currentColor"
                              aria-hidden="true"
                            >
                              <polygon points="2,1 6.5,4 2,7" />
                            </svg>
                          </button>
                          <button
                            type="button"
                            disabled={disabled}
                            onClick={() => {
                              lastClickedId.current = groupMemberIds[0] ?? null
                              applySelection(groupMemberIds)
                            }}
                            className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                          >
                            <GroupFolderIcon
                              className={cn(
                                "size-3.5 shrink-0",
                                allGroupSelected ? "text-foreground" : "text-muted-foreground",
                              )}
                              aria-hidden="true"
                            />
                            <span className={cn("truncate font-medium", allGroupHidden && "opacity-50")}>
                              {groupName}
                            </span>
                            <span className="ml-auto text-[10px] text-muted-foreground tabular-nums">
                              {groupMembers.length}
                            </span>
                          </button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={disabled}
                            title={groupLockAction}
                            aria-label={groupLockAction}
                            onClick={(event) => {
                              event.stopPropagation()
                              toggleGroupLocked()
                            }}
                            className="size-5 shrink-0 text-muted-foreground hover:text-foreground"
                          >
                            <GroupLockIcon />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={disabled}
                            title={groupVisibleAction}
                            aria-label={groupVisibleAction}
                            onClick={(event) => {
                              event.stopPropagation()
                              toggleGroupHidden()
                            }}
                            className="size-5 shrink-0 text-muted-foreground hover:text-foreground"
                          >
                            <GroupVisibilityIcon />
                          </Button>
                        </div>
                      </ContextMenuTrigger>
                      <ContextMenuContent className="shb-context-menu" backdrop={board}>
                        {board && allGroupLocked ? (
                          <ContextMenuGroup>
                            <ContextMenuItem onSelect={toggleGroupHidden}>
                              {allGroupHidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                              {allGroupHidden ? "显示" : "隐藏"}
                            </ContextMenuItem>
                            <ContextMenuItem onSelect={toggleGroupLocked}>
                              {allGroupLocked ? <LockOpen aria-hidden="true" /> : <Lock aria-hidden="true" />}
                              {allGroupLocked ? "解锁" : "锁定"}
                            </ContextMenuItem>
                          </ContextMenuGroup>
                        ) : (
                        <>
                        <ContextMenuGroup>
                          <ContextMenuItem
                            disabled={allGroupLocked}
                            onSelect={() =>
                              setRenaming({ id: groupId, name: groupName, twinKind: "group" })
                            }
                          >
                            <Pencil aria-hidden="true" />
                            重命名
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={allGroupLocked}
                            onSelect={() => {
                              applySelection(groupMemberIds)
                              removeMenuTargets(groupMemberIds, groupMemberIds[0] ?? "")
                            }}
                          >
                            <Trash2 aria-hidden="true" />
                            删除
                          </ContextMenuItem>
                        </ContextMenuGroup>
                        <ContextMenuSeparator />
                        <ContextMenuGroup>
                          <ContextMenuItem onSelect={toggleGroupHidden}>
                            {allGroupHidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                            {allGroupHidden ? "显示" : "隐藏"}
                          </ContextMenuItem>
                          <ContextMenuItem onSelect={toggleGroupLocked}>
                            {allGroupLocked ? <LockOpen aria-hidden="true" /> : <Lock aria-hidden="true" />}
                            {allGroupLocked ? "解锁" : "锁定"}
                          </ContextMenuItem>
                        </ContextMenuGroup>
                        <ContextMenuSeparator />
                        <ContextMenuGroup>
                          <ContextMenuItem
                            disabled={allGroupLocked || !onWrapInGroup}
                            onSelect={() => {
                              const groupId = onWrapInGroup?.(groupMemberIds)
                              if (groupId) toggleNodeExpanded(groupId, true)
                            }}
                          >
                            <Layers aria-hidden="true" />
                            成组
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={allGroupLocked || !onUngroupSelection}
                            onSelect={() => {
                              applySelection(groupMemberIds)
                              onUngroupSelection?.(groupMemberIds)
                            }}
                          >
                            <Ungroup aria-hidden="true" />
                            取消分组
                          </ContextMenuItem>
                        </ContextMenuGroup>
                        <ContextMenuSeparator />
                        <ContextMenuGroup>
                          <ContextMenuItem
                            onSelect={() =>
                              setCollapsedGroups((prev) => ({ ...prev, [groupId]: true }))
                            }
                          >
                            <ChevronsDownUp aria-hidden="true" />
                            折叠所有
                          </ContextMenuItem>
                          <ContextMenuItem
                            onSelect={() =>
                              setCollapsedGroups((prev) => ({ ...prev, [groupId]: false }))
                            }
                          >
                            <ChevronsUpDown aria-hidden="true" />
                            展开所有
                          </ContextMenuItem>
                        </ContextMenuGroup>
                        </>
                        )}
                      </ContextMenuContent>
                    </ContextMenu>
                  )
                }

                const { node, depth, hasVisibleChildren } = row
                const { layer, index } = node
                const name = displayName(layer, index)
                const isSelected = selectedSet.has(layer.id)
                const activeDropPosition =
                  dropTarget?.id === layer.id ? dropTarget.position : null
                const isDropTarget = activeDropPosition !== null
                const isGroupPanelRow = board && isBoardGroupPanel(layer)
                const isTop = index === layers.length - 1
                const isBottom = index === 0
                const effectiveHidden = effectiveStates.get(layer.id)?.hidden ?? Boolean(layer.hidden)
                const effectiveLocked = effectiveStates.get(layer.id)?.locked ?? Boolean(layer.locked)
                const visibleAction = effectiveHidden ? "显示" : "隐藏"
                const lockAction = effectiveLocked ? "解锁" : "锁定"
                const VisibilityIcon = effectiveHidden ? EyeOff : Eye
                const LockIcon = effectiveLocked ? Lock : LockOpen
                const MenuVisibilityIcon = effectiveHidden ? Eye : EyeOff
                const MenuLockIcon = effectiveLocked ? LockOpen : Lock
                const LayerIcon = getLayerIcon(layer, board)
                const { targetIds: menuTargetIds, isMulti: isMultiMenuTarget } =
                  resolveBoardContextMenuTargets(layer.id, selectedSet)
                const lockBlockedByAncestor =
                  board &&
                  effectiveLocked &&
                  isToggleBlockedByExternalAncestor(
                    menuTargetIds,
                    "locked",
                    effectiveStates,
                    parentIdById,
                    layerById,
                  )
                const hideBlockedByAncestor =
                  board &&
                  effectiveHidden &&
                  isToggleBlockedByExternalAncestor(
                    menuTargetIds,
                    "hidden",
                    effectiveStates,
                    parentIdById,
                    layerById,
                  )
                const hasPersistentBadge = effectiveHidden || effectiveLocked
                const isNodeExpanded =
                  hasVisibleChildren && (isFiltering || expandedNodes.has(layer.id))
                const enterTwin =
                  !isTwinEditMode && isWhaleTwinLayer(layer) && onEnterTwin3D
                    ? () => onEnterTwin3D(layer.id)
                    : undefined
                const enterMap2d =
                  !isTwinEditMode &&
                  !isMap2dEditMode &&
                  layer.category === "map" &&
                  isWhaleMap2dTilePreset(layer.presetId) &&
                  onEnterMap2dEdit
                    ? () => onEnterMap2dEdit(layer.id)
                    : undefined
                const enterEditMode = enterTwin ?? enterMap2d

                return (
                  <ContextMenu key={layer.id}>
                    <ContextMenuTrigger asChild disabled={disabled}>
                      <div
                        ref={(el) => {
                          if (el) rowRefs.current.set(layer.id, el)
                          else rowRefs.current.delete(layer.id)
                        }}
                        role="treeitem"
                        tabIndex={-1}
                        aria-level={depth + 2}
                        aria-expanded={hasVisibleChildren ? isNodeExpanded : undefined}
                        aria-selected={isSelected}
                        data-selected={isSelected || undefined}
                        data-layer-id={layer.id}
                        data-parent-id={parentIdById.get(layer.id) ?? ""}
                        data-group-panel={isGroupPanelRow || undefined}
                        data-drop-target={isDropTarget || undefined}
                        data-drop-position={activeDropPosition ?? undefined}
                        onContextMenu={() => {
                          if (!disabled && !selectedSet.has(layer.id)) applySelection([layer.id])
                        }}
                        draggable={!disabled && !effectiveLocked && layers.length > 1}
                        style={{ paddingLeft: 16 + depth * 12 }}
                        onDragStart={(event) => {
                          dragId.current = layer.id
                          event.dataTransfer.effectAllowed = "move"
                          event.dataTransfer.setData("text/plain", layer.id)
                        }}
                        onDragOver={(event) => {
                          const srcId = dragId.current
                          if (!srcId || srcId === layer.id) return
                          const rect = event.currentTarget.getBoundingClientRect()
                          const relY = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5
                          let position: BoardLayerDropPosition
                          if (board && onReorderLayer && isGroupPanelRow) {
                            position = relY < 0.25 ? "before" : relY > 0.75 ? "after" : "inside"
                          } else {
                            position = relY < 0.5 ? "before" : "after"
                          }
                          if (board && onReorderLayer && !canDropBoardLayer(layers, srcId, layer.id, position)) {
                            setDropTarget((cur) => (cur?.id === layer.id ? null : cur))
                            return
                          }
                          event.preventDefault()
                          event.dataTransfer.dropEffect = "move"
                          setDropTarget((cur) =>
                            cur?.id === layer.id && cur.position === position
                              ? cur
                              : { id: layer.id, position },
                          )
                        }}
                        onDragLeave={(event) => {
                          if (
                            event.relatedTarget instanceof Node &&
                            event.currentTarget.contains(event.relatedTarget)
                          ) {
                            return
                          }
                          setDropTarget((current) => (current?.id === layer.id ? null : current))
                        }}
                        onDrop={(event) => {
                          const srcId = dragId.current
                          if (!srcId) return
                          event.preventDefault()
                          let pos: BoardLayerDropPosition
                          if (dropTarget?.id === layer.id) {
                            pos = dropTarget.position
                          } else {
                            const rect = event.currentTarget.getBoundingClientRect()
                            if (rect.height > 0 && event.clientY > 0) {
                              const relY = (event.clientY - rect.top) / rect.height
                              pos = isGroupPanelRow
                                ? relY < 0.25
                                  ? "before"
                                  : relY > 0.75
                                    ? "after"
                                    : "inside"
                                : relY < 0.5
                                  ? "before"
                                  : "after"
                            } else {
                              pos = isGroupPanelRow ? "inside" : "before"
                            }
                          }
                          if (board && onReorderLayer) {
                            if (canDropBoardLayer(layers, srcId, layer.id, pos)) {
                              onReorderLayer(srcId, layer.id, pos)
                              if (pos === "inside") {
                                toggleNodeExpanded(layer.id, true)
                              }
                            }
                          } else {
                            onMove(srcId, index)
                          }
                          finishDrag()
                        }}
                        onDragEnd={finishDrag}
                        className={cn(
                          "group/layer relative flex h-7 items-center gap-1 pr-1 transition-colors",
                          isSelected
                            ? "bg-primary text-primary-foreground"
                            : "text-card-foreground hover:bg-secondary",
                          activeDropPosition === "inside" &&
                            "bg-primary/15 ring-1 ring-primary ring-inset",
                        )}
                      >
                        {(activeDropPosition === "before" || activeDropPosition === "after") && (
                          <span
                            aria-hidden="true"
                            style={{ left: 12 + depth * 12 }}
                            className={cn(
                              "pointer-events-none absolute right-1 z-10 h-0.5 bg-primary",
                              activeDropPosition === "before" ? "top-0" : "bottom-0",
                            )}
                          >
                            <span className="absolute -top-[3px] -left-1 size-2 rounded-full bg-primary" />
                          </span>
                        )}
                        {activeDropPosition === "inside" && (
                          <span
                            aria-hidden="true"
                            className="pointer-events-none absolute right-2 z-10 rounded-[2px] bg-primary px-1 py-px text-[9px] leading-tight text-primary-foreground"
                          >
                            放入分组
                          </span>
                        )}

                        {hasVisibleChildren || enterEditMode ? (
                          <button
                            type="button"
                            disabled={hasVisibleChildren ? undefined : disabled}
                            title={
                              hasVisibleChildren
                                ? undefined
                                : enterTwin
                                  ? "展开并进入 3D 模型图层"
                                  : "展开并进入 2D 地图编辑"
                            }
                            aria-label={
                              hasVisibleChildren
                                ? isNodeExpanded
                                  ? `收起 ${name}`
                                  : `展开 ${name}`
                                : enterTwin
                                  ? `展开 ${name} 3D图层`
                                  : `展开 ${name} 2D地图图层`
                            }
                            onClick={(event) => {
                              event.stopPropagation()
                              if (hasVisibleChildren) toggleNodeExpanded(layer.id)
                              else enterEditMode?.()
                            }}
                            className={cn(
                              "flex size-4 shrink-0 items-center justify-center rounded-sm",
                              isSelected
                                ? "text-primary-foreground/85 hover:text-primary-foreground"
                                : "text-muted-foreground hover:text-foreground",
                            )}
                          >
                            <svg
                              viewBox="0 0 8 8"
                              className={cn(
                                "size-2 shrink-0",
                                hasVisibleChildren && "transition-transform duration-150",
                                isNodeExpanded && "rotate-90",
                              )}
                              fill="currentColor"
                              aria-hidden="true"
                            >
                              <polygon points="2,1 6.5,4 2,7" />
                            </svg>
                          </button>
                        ) : (
                          <span className="size-4 shrink-0" aria-hidden="true" />
                        )}

                        {inlineBoardRename?.id === layer.id ? (
                          <div className="flex h-full min-w-0 flex-1 items-center gap-1.5">
                            <LayerIcon
                              className={cn(
                                "size-3.5 shrink-0",
                                isSelected ? "text-primary-foreground" : "text-muted-foreground",
                              )}
                              aria-hidden="true"
                            />
                            <input
                              ref={(el) => {
                                if (el && document.activeElement !== el) {
                                  el.focus()
                                  el.select()
                                }
                              }}
                              type="text"
                              value={inlineBoardRename.draft}
                              aria-label={`重命名 ${name}`}
                              className="widget-name-input h-5 min-w-0 flex-1 rounded-[2px] border border-primary bg-background px-1 text-xs text-foreground outline-none"
                              onClick={(event) => event.stopPropagation()}
                              onDoubleClick={(event) => event.stopPropagation()}
                              onChange={(event) =>
                                setInlineBoardRename({ id: layer.id, draft: event.target.value })
                              }
                              onBlur={commitInlineBoardRename}
                              onKeyDown={(event) => {
                                event.stopPropagation()
                                if (event.key === "Enter") {
                                  event.preventDefault()
                                  commitInlineBoardRename()
                                } else if (event.key === "Escape") {
                                  event.preventDefault()
                                  setInlineBoardRename(null)
                                }
                              }}
                            />
                          </div>
                        ) : (
                        <button
                          type="button"
                          disabled={disabled}
                          title={
                            enterTwin
                              ? `${name}（双击进入 3D 模型图层）`
                              : enterMap2d
                                ? `${name}（双击进入 2D 地图编辑）`
                                : name
                          }
                          onClick={(event) => {
                            handleLayerClick(event, layer.id)
                            if (isTwinEditMode && onSelectTwinTarget) {
                              onSelectTwinTarget({ kind: "cuboid", id: layer.id })
                            }
                          }}
                          onDoubleClick={() => {
                            if (enterEditMode) {
                              enterEditMode()
                              return
                            }
                            if (effectiveLocked) return
                            if (board) {
                              setInlineBoardRename({ id: layer.id, draft: name })
                            } else {
                              setRenaming({ id: layer.id, name })
                            }
                          }}
                          className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left outline-none"
                        >
                          <LayerIcon
                            className={cn(
                              "size-3.5 shrink-0",
                              isSelected ? "text-primary-foreground" : "text-muted-foreground",
                            )}
                            aria-hidden="true"
                          />
                          <span className={cn("truncate text-xs", effectiveHidden && "opacity-50")}>
                            {name}
                          </span>
                        </button>
                        )}

                        <div
                          className={cn(
                            "shrink-0 items-center gap-0.5",
                            hasPersistentBadge
                              ? "flex"
                              : "hidden group-focus-within/layer:flex group-hover/layer:flex",
                          )}
                        >
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={disabled}
                            title={lockAction}
                            aria-label={`${lockAction} ${name}`}
                            onClick={(event) => {
                              event.stopPropagation()
                              toggleLock(node, name)
                            }}
                            className={cn(
                              "size-5",
                              isSelected &&
                                "text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground",
                              !effectiveLocked &&
                                "hidden group-focus-within/layer:inline-flex group-hover/layer:inline-flex",
                            )}
                          >
                            <LockIcon />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            disabled={disabled}
                            title={visibleAction}
                            aria-label={`${visibleAction} ${name}`}
                            onClick={(event) => {
                              event.stopPropagation()
                              toggleVisibility(node, name)
                            }}
                            className={cn(
                              "size-5",
                              isSelected &&
                                "text-primary-foreground hover:bg-primary-foreground/15 hover:text-primary-foreground",
                              !effectiveHidden &&
                                "hidden group-focus-within/layer:inline-flex group-hover/layer:inline-flex",
                            )}
                          >
                            <VisibilityIcon />
                          </Button>
                        </div>
                      </div>
                    </ContextMenuTrigger>

                    <ContextMenuContent className="shb-context-menu" backdrop={board}>
                      {board && effectiveLocked ? (
                        <ContextMenuGroup>
                          <ContextMenuItem
                            disabled={hideBlockedByAncestor}
                            onSelect={() => toggleMenuVisibility(menuTargetIds, node, name)}
                          >
                            <MenuVisibilityIcon aria-hidden="true" />
                            {visibleAction}
                          </ContextMenuItem>
                          <ContextMenuItem
                            disabled={lockBlockedByAncestor}
                            onSelect={() => toggleMenuLock(menuTargetIds, node, name)}
                          >
                            <MenuLockIcon aria-hidden="true" />
                            {lockAction}
                          </ContextMenuItem>
                        </ContextMenuGroup>
                      ) : (
                      <>
                      <ContextMenuGroup>
                        <ContextMenuItem
                          onSelect={() => {
                            if (onReloadLayer) {
                              onReloadLayer(layer.id)
                              return
                            }
                            if (layer.chart && onReloadChart) {
                              onReloadChart(layer.id)
                              return
                            }
                            const prev = layer.widgetConfig?.shouldLoad !== false
                            onUpdate(layer.id, {
                              widgetConfig: { ...layer.widgetConfig, shouldLoad: prev },
                            })
                          }}
                        >
                          <RotateCw aria-hidden="true" />
                          重新加载
                        </ContextMenuItem>
                      </ContextMenuGroup>
                      {enterEditMode && (
                        <>
                          <ContextMenuSeparator />
                          <ContextMenuGroup>
                            <ContextMenuItem onSelect={enterEditMode}>
                              <SquarePen aria-hidden="true" />
                              进入编辑
                            </ContextMenuItem>
                          </ContextMenuGroup>
                        </>
                      )}
                      <ContextMenuSeparator />
                      <ContextMenuGroup>
                        <ContextMenuItem
                          disabled={layer.locked}
                          onSelect={() => {
                            if (effectiveLocked) return
                            if (board) {
                              window.setTimeout(() => {
                                setInlineBoardRename({ id: layer.id, draft: name })
                              }, 0)
                            } else {
                              setRenaming({ id: layer.id, name })
                            }
                          }}
                        >
                          <Pencil aria-hidden="true" />
                          重命名
                        </ContextMenuItem>
                        <ContextMenuItem
                          disabled={layer.locked}
                          onSelect={() => removeMenuTargets(menuTargetIds, layer.id)}
                        >
                          <Trash2 aria-hidden="true" />
                          删除
                        </ContextMenuItem>
                      </ContextMenuGroup>
                      <ContextMenuSeparator />
                      <ContextMenuGroup>
                        <ContextMenuItem
                          disabled={hideBlockedByAncestor}
                          onSelect={() => toggleMenuVisibility(menuTargetIds, node, name)}
                        >
                          <MenuVisibilityIcon aria-hidden="true" />
                          {visibleAction}
                        </ContextMenuItem>
                        <ContextMenuItem
                          disabled={lockBlockedByAncestor}
                          onSelect={() => toggleMenuLock(menuTargetIds, node, name)}
                        >
                          <MenuLockIcon aria-hidden="true" />
                          {lockAction}
                        </ContextMenuItem>
                      </ContextMenuGroup>
                      <ContextMenuSeparator />
                      {(() => {
                        const groupMenu = resolveBoardLayerGroupMenuState({
                          layer,
                          selectedSet,
                          existingBoardGroups,
                          nodeById,
                          effectiveStates,
                          board,
                          moveTargetBoards,
                          canGroup,
                          hasGroupSelection: Boolean(onGroupSelection),
                          hasMoveToGroup: Boolean(onMoveToGroup),
                          hasMoveLayersToBoard: Boolean(onMoveLayersToBoard),
                        })
                        const batchLabel = formatWidgetBatchLabel(
                          layers,
                          groupMenu.targetIds,
                          name,
                          displayName,
                        )
                        const useCopyDialog =
                          board && Boolean(onCopyLayersToBoard) && copyTargetBoards.length > 0
                        return (
                          <>
                            <ContextMenuGroup>
                              {board && groupMenu.canMoveToBoard ? (
                                <ContextMenuItem
                                  onSelect={() =>
                                    setTransferBoardDialog({
                                      mode: "move",
                                      ids: groupMenu.targetIds,
                                      sourceName: batchLabel,
                                      name: batchLabel,
                                      targetId: "",
                                    })
                                  }
                                >
                                  <ShanhaibiMoveWidgetIcon />
                                  移动组件
                                </ContextMenuItem>
                              ) : !board && groupMenu.canMoveToBoard && onMoveLayersToBoard ? (
                                <ContextMenuSub>
                                  <ContextMenuSubTrigger>
                                    <ShanhaibiMoveWidgetIcon />
                                    移动组件
                                  </ContextMenuSubTrigger>
                                  <ContextMenuPortal>
                                    <ContextMenuSubContent className="shb-context-menu-sub">
                                      {moveTargetBoards.map((tb) => (
                                        <ContextMenuItem
                                          key={tb.id}
                                          onSelect={() => onMoveLayersToBoard(groupMenu.targetIds, tb.id)}
                                        >
                                          <span className="truncate">{tb.name}</span>
                                        </ContextMenuItem>
                                      ))}
                                    </ContextMenuSubContent>
                                  </ContextMenuPortal>
                                </ContextMenuSub>
                              ) : (
                                <ContextMenuItem disabled>
                                  <ShanhaibiMoveWidgetIcon />
                                  移动组件
                                </ContextMenuItem>
                              )}
                              <ContextMenuItem
                                disabled={!useCopyDialog && atCapacity}
                                onSelect={() => {
                                  if (useCopyDialog) {
                                    setTransferBoardDialog({
                                      mode: "copy",
                                      ids: groupMenu.targetIds,
                                      sourceName: batchLabel,
                                      name:
                                        groupMenu.targetIds.length === 1
                                          ? defaultCopyWidgetName(name)
                                          : batchLabel,
                                      targetId: currentBoardId ?? copyTargetBoards[0]?.id ?? "",
                                    })
                                    return
                                  }
                                  onDuplicate(layer.id)
                                }}
                              >
                                <CopyPlus aria-hidden="true" />
                                复制组件
                              </ContextMenuItem>
                              {!board && canPasteLayer && onPasteLayer && (
                                <ContextMenuItem
                                  disabled={atCapacity}
                                  onSelect={() => onPasteLayer()}
                                >
                                  <ClipboardPaste aria-hidden="true" />
                                  粘贴组件
                                </ContextMenuItem>
                              )}
                              <ContextMenuItem onSelect={() => onCopyLayerInteraction?.(layer.id)}>
                                <Copy aria-hidden="true" />
                                复制交互
                              </ContextMenuItem>
                              {!board && canPasteLayerInteraction && onPasteLayerInteraction && (
                                <ContextMenuItem
                                  disabled={layer.locked}
                                  onSelect={() => onPasteLayerInteraction(layer.id)}
                                >
                                  <ClipboardPaste aria-hidden="true" />
                                  粘贴交互
                                </ContextMenuItem>
                              )}
                              <ContextMenuItem onSelect={() => onCopyLayerStyle?.(layer.id)}>
                                <ShanhaibiCopyDocumentIcon />
                                复制样式
                              </ContextMenuItem>
                              {!board && canPasteStyle && (
                                <ContextMenuItem
                                  disabled={layer.locked}
                                  onSelect={() => onPasteLayerStyle?.(layer.id)}
                                >
                                  <ClipboardPaste aria-hidden="true" />
                                  粘贴样式
                                </ContextMenuItem>
                              )}
                              <ContextMenuItem
                                aria-label="添加到资产库 (保存到资产库)"
                                disabled={!onSaveToAssetLibrary}
                                onSelect={() => {
                                  if (!onSaveToAssetLibrary) return
                                  for (const id of groupMenu.targetIds) {
                                    onSaveToAssetLibrary(id)
                                  }
                                }}
                              >
                                <span className="shb-menu-icon" aria-hidden="true">
                                  <ShanhaibiCirclePlusIcon className="size-[14px]" />
                                </span>
                                添加到资产库
                              </ContextMenuItem>
                            </ContextMenuGroup>
                            <ContextMenuSeparator />
                            <ContextMenuGroup>
                              <ContextMenuItem
                                disabled={layer.locked || !onWrapInGroup}
                                onSelect={() => {
                                  const groupId = onWrapInGroup?.(groupMenu.targetIds)
                                  if (groupId) toggleNodeExpanded(groupId, true)
                                }}
                              >
                                <Layers aria-hidden="true" />
                                成组
                              </ContextMenuItem>
                              {groupMenu.canMoveToGroup ? (
                                <ContextMenuItem
                                  onSelect={() =>
                                    setMoveGroupDialog({
                                      action: "move",
                                      ids: groupMenu.targetIds,
                                      sourceName: batchLabel,
                                      groups: groupMenu.candidateGroups,
                                      targetId: groupMenu.candidateGroups[0]!.id,
                                    })
                                  }
                                >
                                  <Layers aria-hidden="true" />
                                  移入到分组
                                </ContextMenuItem>
                              ) : (
                                <ContextMenuItem disabled>
                                  <Layers aria-hidden="true" />
                                  移入到分组
                                </ContextMenuItem>
                              )}
                              <ContextMenuItem
                                disabled={!groupMenu.canMergeToGroup}
                                onSelect={() => {
                                  if (!board) {
                                    onGroupSelection?.()
                                    return
                                  }
                                  setMoveGroupDialog({
                                    action: "merge",
                                    ids: groupMenu.targetIds,
                                    sourceName: batchLabel,
                                    groups: groupMenu.candidateGroups,
                                    targetId: groupMenu.candidateGroups[0]?.id ?? "",
                                  })
                                }}
                              >
                                <Layers aria-hidden="true" />
                                合并到分组
                              </ContextMenuItem>
                              <ContextMenuItem
                                disabled={layer.locked || !(Boolean(layer.groupId) || isBoardGroupPanel(layer) || (selectedSet.has(layer.id) && canUngroup)) || !onUngroupSelection}
                                onSelect={() => {
                                  onUngroupSelection?.(groupMenu.targetIds)
                                }}
                              >
                                <Ungroup aria-hidden="true" />
                                取消分组
                              </ContextMenuItem>
                            </ContextMenuGroup>
                          </>
                        )
                      })()}
                      <ContextMenuSeparator />
                      <ContextMenuGroup>
                        <ContextMenuItem
                          disabled={!canCollapseOrExpandSelection(menuTargetIds, nodeById)}
                          onSelect={handleCollapseAllContainers}
                        >
                          <ChevronsDownUp aria-hidden="true" />
                          折叠所有
                        </ContextMenuItem>
                        <ContextMenuItem
                          disabled={!canCollapseOrExpandSelection(menuTargetIds, nodeById)}
                          onSelect={handleExpandAll}
                        >
                          <ChevronsUpDown aria-hidden="true" />
                          展开所有
                        </ContextMenuItem>
                      </ContextMenuGroup>
                      <ContextMenuSeparator />
                      <ContextMenuGroup>
                        <ContextMenuItem
                          disabled={
                            isMultiMenuTarget
                              ? !onMoveMany ||
                                menuTargetIds.every((id) => effectiveStates.get(id)?.locked ?? Boolean(layerById.get(id)?.locked))
                              : isTop || layer.locked
                          }
                          onSelect={() => {
                            if (onMoveMany) {
                              onMoveMany(menuTargetIds, "top")
                            } else {
                              onMove(layer.id, layers.length - 1)
                            }
                          }}
                        >
                          <ArrowUpToLine aria-hidden="true" />
                          置于顶层
                        </ContextMenuItem>
                        <ContextMenuItem
                          disabled={
                            isMultiMenuTarget
                              ? !onMoveMany ||
                                menuTargetIds.every((id) => effectiveStates.get(id)?.locked ?? Boolean(layerById.get(id)?.locked))
                              : isBottom || layer.locked
                          }
                          onSelect={() => {
                            if (onMoveMany) {
                              onMoveMany(menuTargetIds, "bottom")
                            } else {
                              onMove(layer.id, 0)
                            }
                          }}
                        >
                          <ArrowDownToLine aria-hidden="true" />
                          置于底层
                        </ContextMenuItem>
                        <ContextMenuItem
                          disabled={
                            isMultiMenuTarget
                              ? !onMoveMany ||
                                menuTargetIds.every((id) => effectiveStates.get(id)?.locked ?? Boolean(layerById.get(id)?.locked))
                              : isTop || layer.locked
                          }
                          onSelect={() => {
                            if (onMoveMany) {
                              onMoveMany(menuTargetIds, "up")
                            } else {
                              onMove(layer.id, index + 1)
                            }
                          }}
                        >
                          <ArrowUp aria-hidden="true" />
                          上移一层
                        </ContextMenuItem>
                        <ContextMenuItem
                          disabled={
                            isMultiMenuTarget
                              ? !onMoveMany ||
                                menuTargetIds.every((id) => effectiveStates.get(id)?.locked ?? Boolean(layerById.get(id)?.locked))
                              : isBottom || layer.locked
                          }
                          onSelect={() => {
                            if (onMoveMany) {
                              onMoveMany(menuTargetIds, "down")
                            } else {
                              onMove(layer.id, index - 1)
                            }
                          }}
                        >
                          <ArrowDown aria-hidden="true" />
                          下移一层
                        </ContextMenuItem>
                      </ContextMenuGroup>
                      </>
                      )}
                    </ContextMenuContent>
                  </ContextMenu>
                )
              })}

            <button
              type="button"
              aria-label="选中当前看板"
              onClick={() => applySelection([])}
              onContextMenu={(event) => event.preventDefault()}
              className="min-h-6 w-full flex-1 cursor-default bg-transparent outline-none"
            />
          </div>
          )}
        </ScrollArea>

        <WidgetActionDialogs
          projectName={projectName}
          boardName={boardName}
          moveTargetBoards={moveTargetBoards}
          copyTargetBoards={copyTargetBoards}
          transferDialog={transferBoardDialog}
          onTransferDialogChange={setTransferBoardDialog}
          onConfirmMoveToBoard={(ids, targetBoardId, nextName) => {
            onMoveLayersToBoard?.(ids, targetBoardId, nextName)
          }}
          onConfirmCopyToBoard={(ids, targetBoardId, nextName) => {
            onCopyLayersToBoard?.(ids, targetBoardId, nextName)
          }}
          groupDialog={moveGroupDialog}
          onGroupDialogChange={setMoveGroupDialog}
          onConfirmMoveToGroup={(action, ids, groupId, groupName) => {
            onMoveToGroup?.(ids, groupId, groupName)
            toggleNodeExpanded(groupId, true)
            if (action === "merge") applySelection([groupId])
          }}
        />

        {renaming && (
          <RenameDialog
            subject="图层"
            currentName={renaming.name}
            onClose={() => setRenaming(null)}
            onRename={(nextName) => {
              if (renaming.twinKind === "node") {
                if (!onUpdateTwinScene) {
                  if (renaming.pairedLayerId) {
                    onUpdate(renaming.pairedLayerId, { name: nextName })
                  }
                  return
                }
                onUpdateTwinScene(
                  (prev) => ({
                    ...prev,
                    ...(renaming.pairedLayerId && prev.cuboids
                      ? {
                          cuboids: prev.cuboids.map((c) =>
                            c.id === renaming.pairedLayerId ? { ...c, name: nextName } : c,
                          ),
                        }
                      : {}),
                    nodes: (prev.nodes ?? []).map((n) =>
                      n.id === renaming.id ? { ...n, name: nextName } : n,
                    ),
                  }),
                  `重命名 ${nextName}`,
                )
                return
              }
              if (renaming.twinKind === "camera") {
                onUpdateTwinScene?.(
                  (prev) => ({
                    ...prev,
                    cameras: (prev.cameras ?? []).map((c) =>
                      c.id === renaming.id ? { ...c, name: nextName } : c,
                    ),
                  }),
                  `重命名相机 ${nextName}`,
                )
                return
              }
              if (renaming.twinKind === "material") {
                onUpdateTwinScene?.(
                  (prev) => ({
                    ...prev,
                    materials: (prev.materials ?? []).map((m) =>
                      m.id === renaming.id ? { ...m, name: nextName } : m,
                    ),
                  }),
                  `重命名材质 ${nextName}`,
                )
                return
              }
              if (renaming.twinKind === "group") {
                onRenameGroup?.(renaming.id, nextName)
                return
              }
              onUpdate(renaming.id, { name: nextName })
            }}
          />
        )}
      </aside>
    </TooltipProvider>
  )
}
