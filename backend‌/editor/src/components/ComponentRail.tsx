import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react"
import {
  AlertTriangle,
  BarChart3,
  BookmarkPlus,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Film,
  Folder,
  FolderOpen,
  FolderPlus,
  History,
  Layers,
  LayoutGrid,
  Loader2,
  Map as MapIcon,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Share2,
  Shirt,
  SlidersHorizontal,
  Trash2,
  Type,
  Upload,
  X,
  type LucideIcon,
} from "lucide-react"
import {
  assetFoldersApi,
  assetReferencesApi,
  assetTemplatesApi,
  assetTrashApi,
  assetVersionsApi,
  projectsApi,
  type AssetFolder,
  type AssetReferencesWireResult,
  type AssetTemplate,
  type AssetVersionWireItem,
} from "@/lib/api"
import {
  buildAssetFolderTree,
  buildUploadedAssetTemplateInput,
  collectDescendantFolderIds,
  filterAssetTemplatesByFolder,
  formatAssetByteSize,
  prepareAssetFileForUpload,
  type AssetFolderTreeRow,
} from "@/lib/assetFolderTree"
import { subscribeAuthChanged } from "@/lib/authSession"
import { loadWorkspaceSettings } from "@/lib/workspaceSettings"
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ControlThumbnail } from "@/components/ControlThumbnail"
import {
  AssetFolderListSkeleton,
  AssetLibraryGridSkeleton,
} from "@/components/EditorSkeletons"
import { TextThumbnail } from "@/components/TextThumbnail"
import { Empty, EmptyDescription, EmptyHeader } from "@/components/ui/empty"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  COMPONENT_CATEGORIES,
  COMPONENT_PRESETS,
  COMPONENT_SUBCATEGORIES,
  LIGHT_CHART_SUBCATEGORIES,
  LIGHT_TEXT_SUBCATEGORIES,
  colorHex,
  type ComponentCategoryId,
  type ComponentPreset,
  type ComponentPresetTheme,
  type Twin3DAddAction,
  type Twin3DCategoryId,
  type Twin3DPreset,
} from "@/lib/editorTypes"
import {
  TWIN_3D_CATEGORIES,
  TWIN_3D_PRESETS,
  getTwin3DSecondaryCategories,
  getTwin3DTertiaryTags,
} from "@/lib/twin3dCatalog"
import { TOPOLOGY_ROLE_TAGS, type TopologyPresetMeta } from "@/lib/topologyCatalog"
import {
  Twin3DCardThumb,
  Twin3DCategoryIcon,
  Twin3DGisBanner,
  Twin3DModelGroupIcon,
} from "@/components/Twin3DMenuIcons"
import {
  currentAddTimestampMs,
  isRailEnclosureCatalogPreset,
  isVegetationCatalogPreset,
  shouldGuardDuplicatePresetAdd,
} from "@/lib/twinModelAuthoring"
import {
  countMatchingKits,
  filterKitEntries,
  kitAssetUrl,
  kitCatalog,
  kitFamilies,
} from "@/kits/catalog"
import type { KitCatalogEntry } from "@/kits/types"
import {
  WHALETWIN_MAP_CROSS_LIST_ORDER,
  WHALETWIN_MAP_CROSS_LIST_SET,
  WHALETWIN_OFFICIAL_THUMBNAILS,
} from "@/lib/whaleTwinPresets"
import type { WhaleMap2dPlotTool } from "@/components/WhaleMap2dEditHud"
import type {
  Map2dSelectedTarget,
  WhaleMap2dConfig,
  WhaleMapMilitaryPlotKind,
} from "@/lib/whaleMap2dRuntime"
import { cn } from "@/lib/utils"

const WhaleMap2dResourceRail = lazy(() =>
  import("@/components/map2d/WhaleMap2dResourceRail").then((m) => ({
    default: m.WhaleMap2dResourceRail,
  })),
)

export type ComponentRailProps = {
  mode?: "2d" | "3d"
  disabled?: boolean
  atCapacity?: boolean
  hasSelectedLayer?: boolean
  assetRefreshKey?: number
  onAddPreset: (
    preset: ComponentPreset,
    sourceTheme?: ComponentPresetTheme,
    options?: { continuousPlacement?: boolean },
  ) => void
  onAddKit?: (entry: KitCatalogEntry) => Promise<void> | void
  onAddAssetTemplate?: (asset: AssetTemplate) => void
  onSaveSelectedToAssetLibrary?: (folderId?: string | null) => void
  onImportModel?: () => void
  onImportModelFiles?: (files: File[]) => void
  onOpenAiModelGenerate?: () => void
  customAiPresets?: readonly Twin3DPreset[]
  onImportMap3dGeoJson?: () => void
  onImportGis?: (kind: "imagery" | "terrain" | "tiles3d" | "vector") => void
  onNotify?: (message: string) => void
  onDragPresetStart?: (
    presetId: string,
    theme: ComponentPresetTheme,
    assetTemplate?: AssetTemplate,
  ) => void
  onDragKitStart?: (kitId: string) => void
  onDragPresetEnd?: () => void
  onDrawerOpenChange?: (open: boolean) => void
  className?: string
  editingMap2dId?: string | null
  liveMap2dCameraCenter?: [number, number] | null
  onCommitMap2dConfig?: (updater: (prev: WhaleMap2dConfig) => WhaleMap2dConfig) => void
  onSelectMap2dTool?: (tool: WhaleMap2dPlotTool) => void
  onSelectMap2dMilitaryKind?: (kind: WhaleMapMilitaryPlotKind) => void
  onSelectMap2dTarget?: (target: Map2dSelectedTarget) => void
  onOpenMap2dImageryImport?: () => void
}

export const SUITE_KIT_FAMILIES = kitFamilies.filter((family) => family.id !== "wastewater")
export const SUITE_KIT_CATALOG = kitCatalog.filter((entry) => entry.familyId !== "wastewater")
export const WASTEWATER_TOPOLOGY_KITS = kitCatalog.filter(
  (entry) => entry.familyId === "wastewater",
)

function defaultKitFamilyId(): string {
  return (
    SUITE_KIT_FAMILIES.find((family) => family.id === "free")?.id ??
    SUITE_KIT_FAMILIES[0]?.id ??
    ""
  )
}

const RAIL_CATEGORY_ICONS: Record<ComponentCategoryId, LucideIcon> = {
  all: LayoutGrid,
  chart: BarChart3,
  text: Type,
  media: Film,
  control: SlidersHorizontal,
  map: MapIcon,
  "3d": Box,
  topology: Share2,
  suite: Shirt,
}

const SHANHAIBI_CATEGORY_ICON_URLS: Record<ComponentCategoryId, string> = {
  all: "/kits/whaletwin/icons/all.svg",
  chart: "/kits/whaletwin/icons/chart.svg",
  text: "/kits/whaletwin/icons/text.svg",
  media: "/kits/whaletwin/icons/media.svg",
  control: "/kits/whaletwin/icons/control.svg",
  map: "/kits/whaletwin/icons/map.svg",
  "3d": "/kits/whaletwin/icons/3d.svg",
  topology: "/kits/whaletwin/icons/topology.svg",
  suite: "/kits/whaletwin/icons/suite.svg",
}

function ShanhaibiCategoryIcon({
  categoryId,
  active,
  sizeClassName = "size-[18px]",
}: {
  categoryId: ComponentCategoryId
  active: boolean
  sizeClassName?: string
}) {
  const [failed, setFailed] = useState(false)
  const iconUrl = SHANHAIBI_CATEGORY_ICON_URLS[categoryId]
  const FallbackIcon = RAIL_CATEGORY_ICONS[categoryId]
  if (!iconUrl || failed) {
    return <FallbackIcon className={cn(sizeClassName, "shrink-0")} aria-hidden="true" />
  }
  return (
    <img
      src={iconUrl}
      alt=""
      aria-hidden="true"
      draggable={false}
      onError={() => setFailed(true)}
      className={cn(
        sizeClassName,
        "shrink-0 object-contain select-none transition-opacity",
        active ? "opacity-100" : "opacity-75 group-hover:opacity-100",
      )}
    />
  )
}

const THEME_TABS: { id: ComponentPresetTheme; label: string }[] = [
  { id: "dark", label: "深色" },
  { id: "light", label: "浅色" },
  { id: "asset", label: "资产库" },
]

function DockedMoveToLeftIcon() {
  return (
    <svg aria-hidden="true" className="size-4" fill="currentColor" viewBox="0 0 16 16">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M13.1797 9.61133C13.1797 9.38516 13.3637 9.20117 13.5898 9.20117C13.816 9.20117 14 9.38516 14 9.61133V12.3406C14 13.2559 13.2559 14 12.3406 14H3.65938C2.74414 14 2 13.2559 2 12.3406V3.65938C2 2.74414 2.74414 2 3.65938 2H6.38867C6.61484 2 6.79883 2.18398 6.79883 2.41016C6.79883 2.63633 6.61484 2.82031 6.38867 2.82031H3.65938C3.19648 2.82031 2.82031 3.19648 2.82031 3.65938V12.3406C2.82031 12.4191 2.83203 12.4953 2.85195 12.568L7.11523 8.30586H4.94141C4.71523 8.30586 4.53125 8.12188 4.53125 7.8957C4.53125 7.66953 4.71523 7.48555 4.94141 7.48555H8.12656C8.13008 7.48672 8.13242 7.48672 8.13594 7.48672C8.13945 7.48789 8.14297 7.48789 8.14648 7.48789C8.14824 7.48789 8.15029 7.48818 8.15234 7.48848C8.15439 7.48877 8.15645 7.48906 8.1582 7.48906C8.15937 7.48906 8.16084 7.48936 8.1623 7.48965C8.16377 7.48994 8.16523 7.49023 8.16641 7.49023C8.16875 7.49082 8.1708 7.49111 8.17285 7.49141C8.1749 7.4917 8.17695 7.49199 8.1793 7.49258C8.18164 7.49258 8.18398 7.49375 8.18633 7.49375C8.19102 7.49375 8.19453 7.49492 8.19922 7.49609C8.20039 7.49609 8.20156 7.49639 8.20273 7.49668C8.20391 7.49697 8.20508 7.49727 8.20625 7.49727C8.21094 7.49844 8.21563 7.49961 8.21914 7.50078C8.22031 7.50137 8.22148 7.50166 8.22266 7.50195C8.22383 7.50225 8.225 7.50254 8.22617 7.50313C8.23086 7.5043 8.23437 7.50547 8.23788 7.50664L8.23789 7.50664C8.24023 7.50664 8.24375 7.50781 8.24609 7.50898L8.25664 7.5125C8.26016 7.51367 8.2625 7.51484 8.26602 7.51602C8.26719 7.5166 8.26865 7.51719 8.27011 7.51777C8.27158 7.51836 8.27305 7.51894 8.27422 7.51953C8.27656 7.5207 8.28008 7.52305 8.28359 7.52422L8.29062 7.52773C8.29238 7.52891 8.29414 7.52979 8.2959 7.53066C8.29766 7.53154 8.29941 7.53242 8.30117 7.53359C8.30234 7.53477 8.30469 7.53594 8.30703 7.53711C8.31172 7.53828 8.31523 7.54063 8.31875 7.54297C8.31992 7.54355 8.3208 7.54414 8.32168 7.54473C8.32256 7.54531 8.32344 7.5459 8.32461 7.54648L8.33516 7.55352C8.33633 7.5541 8.33721 7.55469 8.33809 7.55527C8.33896 7.55586 8.33984 7.55645 8.34102 7.55703L8.35156 7.56406C8.35273 7.56523 8.35508 7.56758 8.35742 7.56875C8.35918 7.56992 8.36065 7.57109 8.36211 7.57227C8.36357 7.57344 8.36504 7.57461 8.3668 7.57578C8.36797 7.57695 8.36943 7.57812 8.3709 7.5793C8.37236 7.58047 8.37383 7.58164 8.375 7.58281C8.37734 7.58398 8.37969 7.58633 8.38203 7.58867C8.38789 7.59336 8.39258 7.59805 8.39727 7.60273C8.40195 7.60859 8.40664 7.61328 8.41133 7.61797C8.4125 7.62031 8.41484 7.62266 8.41719 7.625C8.41953 7.62851 8.42187 7.63086 8.42422 7.6332L8.42422 7.6332C8.42539 7.63496 8.42656 7.63643 8.42773 7.63789C8.42891 7.63935 8.43008 7.64082 8.43125 7.64258C8.43184 7.64375 8.43271 7.64463 8.43359 7.64551C8.43447 7.64639 8.43535 7.64727 8.43594 7.64844L8.44297 7.65898C8.44355 7.66016 8.44414 7.66104 8.44473 7.66191C8.44531 7.66279 8.4459 7.66367 8.44648 7.66484C8.44883 7.66953 8.45117 7.67304 8.45351 7.67656L8.45352 7.67656C8.4541 7.67773 8.45469 7.67861 8.45527 7.67949C8.45586 7.68037 8.45645 7.68125 8.45703 7.68242C8.45937 7.68711 8.46172 7.69062 8.46406 7.69414L8.46406 7.69414C8.46523 7.69531 8.46641 7.69766 8.46758 7.7C8.46875 7.70176 8.46963 7.70352 8.47051 7.70527C8.47139 7.70703 8.47227 7.70879 8.47344 7.71055L8.47695 7.71758C8.47813 7.71992 8.48047 7.72344 8.48164 7.72695C8.48281 7.7293 8.48398 7.73164 8.48516 7.73516C8.48586 7.73727 8.48657 7.73897 8.48727 7.74075C8.48774 7.74192 8.48821 7.74313 8.48867 7.74453L8.49219 7.75508C8.4927 7.75662 8.49299 7.75794 8.49325 7.75913C8.49359 7.76065 8.49387 7.76196 8.49453 7.76328C8.4957 7.76797 8.49687 7.77148 8.49805 7.775C8.49863 7.77617 8.49893 7.77734 8.49922 7.77851C8.49951 7.77969 8.4998 7.78086 8.50039 7.78203C8.50156 7.78672 8.50273 7.79023 8.50391 7.79492C8.50391 7.79609 8.5042 7.79727 8.50449 7.79844C8.50478 7.79961 8.50508 7.80078 8.50508 7.80195C8.50508 7.80584 8.50588 7.80891 8.50682 7.81252C8.50702 7.81327 8.50722 7.81404 8.50742 7.81484C8.50742 7.81602 8.50771 7.81719 8.50801 7.81836C8.5083 7.81953 8.50859 7.8207 8.50859 7.82187C8.50918 7.82422 8.50947 7.82627 8.50977 7.82832C8.51006 7.83037 8.51035 7.83242 8.51094 7.83477C8.51094 7.8367 8.51129 7.83828 8.51161 7.8397C8.51187 7.84086 8.51211 7.84192 8.51211 7.84297C8.51211 7.84473 8.5124 7.84678 8.5127 7.84883C8.51299 7.85088 8.51328 7.85293 8.51328 7.85469C8.51445 7.8582 8.51445 7.86172 8.51445 7.86523C8.51562 7.86875 8.51562 7.87109 8.51562 7.8746V7.87461V7.89453V11.0586C8.51562 11.2848 8.33164 11.4688 8.10547 11.4688C7.8793 11.4688 7.69531 11.2848 7.69531 11.0586V8.88477L3.43203 13.148C3.50469 13.168 3.58086 13.1797 3.65938 13.1797H12.3406C12.8035 13.1797 13.1797 12.8035 13.1797 12.3406V9.61133ZM10.7691 2H12.5434C13.3473 2 14 2.65273 14 3.45664V5.23086C14 6.03477 13.3484 6.6875 12.5434 6.6875H10.7691C9.96523 6.6875 9.3125 6.03594 9.3125 5.23086V3.45664C9.3125 2.65273 9.96523 2 10.7691 2ZM12.5434 5.86719C12.8938 5.86719 13.1797 5.58242 13.1797 5.23086V3.45664C13.1797 3.10625 12.8949 2.82031 12.5434 2.82031H10.7691C10.4187 2.82031 10.1328 3.10508 10.1328 3.45664V5.23086C10.1328 5.58125 10.4176 5.86719 10.7691 5.86719H12.5434Z"
      />
    </svg>
  )
}

function FloatingDockBackIcon() {
  return (
    <svg aria-hidden="true" className="size-4" fill="currentColor" viewBox="0 0 16 16">
      <path
        fillRule="evenodd"
        clipRule="evenodd"
        d="M12.8831 14H3.10769C2.46154 14 2 13.5385 2 12.8923V3.10769C2 2.46154 2.46154 2 3.10769 2H8C8.26769 2 8.46154 2.18462 8.46154 2.46154C8.46154 2.72923 8.26769 2.92308 8 2.92308H3.10769C3.00615 2.92308 2.92308 3.01538 2.92308 3.10769V12.8923C2.92308 12.9846 3.00615 13.0769 3.10769 13.0769H12.8831C12.9846 13.0769 13.0769 12.9846 13.0769 12.8923V8C13.0769 7.72308 13.2615 7.53846 13.5385 7.53846C13.8062 7.53846 14 7.72308 14 8V12.8923C14 13.5385 13.5385 14 12.8831 14ZM12.4216 7.07692H10.4924C9.65237 7.07692 8.92314 6.33846 8.92314 5.50769V3.56923C8.92314 2.73846 9.65237 2 10.4924 2H12.4216C13.2616 2 14.0001 2.73846 14.0001 3.56923V5.50769C14.0001 6.33846 13.2616 7.07692 12.4216 7.07692ZM10.4924 2.92308C10.1139 2.92308 9.84621 3.2 9.84621 3.56923V5.50769C9.84621 5.87692 10.1139 6.15385 10.4924 6.15385H12.4216C12.8001 6.15385 13.077 5.87692 13.077 5.50769V3.56923C13.077 3.2 12.8001 2.92308 12.4216 2.92308H10.4924ZM4.76929 10.6769L8.00006 7.43692C8.08314 7.26154 8.4616 7.26154 8.64621 7.43692C8.83083 7.63077 8.83083 7.89846 8.64621 8.09231L5.49852 11.2308H8.00006C8.26775 11.2308 8.4616 11.4154 8.4616 11.6923C8.4616 11.9692 8.26775 12.1538 8.00006 12.2462H4.30775C4.03083 12.2462 3.84621 12.0615 3.84621 11.7846V8.09231C3.84621 7.81538 4.03083 7.63077 4.30775 7.63077C4.57544 7.63077 4.76929 7.81538 4.76929 8.09231V10.6769Z"
      />
    </svg>
  )
}

export function defaultTwin3DSubCategoryFor(
  categoryId: string | null,
  is3DMode = true,
): string {
  if (!is3DMode) return "全部"
  if (categoryId === "model") return "形状"
  if (categoryId === "marker") return "标记"
  if (categoryId === "material") return "石材"
  if (categoryId === "effect") return "动画"
  if (categoryId === "terrain") return "水体"
  if (categoryId === "scene") return "相机"
  return "全部"
}

export function isStickyTwin3DCategory(categoryId: string | null, is3DMode = true): boolean {
  return (
    is3DMode &&
    (categoryId === "model" ||
      categoryId === "marker" ||
      categoryId === "material" ||
      categoryId === "effect" ||
      categoryId === "terrain" ||
      categoryId === "scene")
  )
}

export function resolveEffectiveTwin3DSubCategory(params: {
  is3DMode: boolean
  activeCategory: string | null
  subCategory: string
  normalizedQuery: string
}): string {
  if (params.is3DMode && params.normalizedQuery.length > 0) {
    return "全部"
  }
  return params.subCategory
}

export function handleComponentRailEscapeKeyDown(
  event: Pick<KeyboardEvent, "key" | "preventDefault" | "stopPropagation" | "stopImmediatePropagation">,
  closePopup: () => void,
): boolean {
  if (event.key !== "Escape") return false
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
  closePopup()
  return true
}

export function presetMatchesTheme(preset: ComponentPreset, theme: ComponentPresetTheme): boolean {
  const themes = preset.themes ?? ["dark", "light"]
  return themes.includes(theme)
}

export function presetMatchesQuery(preset: ComponentPreset, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true
  const compactQuery = normalizedQuery.replace(/\s+/g, "")
  const twinPreset = preset as Partial<Twin3DPreset>
  return (
    preset.name.toLocaleLowerCase().includes(normalizedQuery) ||
    preset.description.toLocaleLowerCase().includes(normalizedQuery) ||
    (preset.subCategory?.toLocaleLowerCase().includes(normalizedQuery) ?? false) ||
    (compactQuery.length > 0 &&
      (preset.name.replace(/\s+/g, "").toLocaleLowerCase().includes(compactQuery) ||
        (preset.subCategory?.replace(/\s+/g, "").toLocaleLowerCase().includes(compactQuery) ??
          false))) ||
    (twinPreset.subGroup?.toLocaleLowerCase().includes(normalizedQuery) ?? false) ||
    (twinPreset.tertiaryTag?.toLocaleLowerCase().includes(normalizedQuery) ?? false) ||
    (twinPreset.assetUrl?.toLocaleLowerCase().includes(normalizedQuery) ?? false) ||
    (twinPreset.thumbnailUrl?.toLocaleLowerCase().includes(normalizedQuery) ?? false) ||
    (twinPreset.tags?.some((tag) => tag.toLocaleLowerCase().includes(normalizedQuery)) ?? false)
  )
}

export function computeCategoryCounts(
  presets: readonly (ComponentPreset | Twin3DPreset)[],
  themeTab: ComponentPresetTheme,
  normalizedQuery: string,
  is3DMode = false,
): Map<string, number> {
  const counts = new Map<string, number>()
  let total = 0
  for (const preset of presets) {
    if (!presetMatchesTheme(preset, themeTab)) continue
    if (!presetMatchesQuery(preset, normalizedQuery)) continue
    total += 1
    const key = is3DMode && "twinCategory" in preset ? preset.twinCategory : preset.category
    counts.set(key, (counts.get(key) ?? 0) + 1)
    if (
      !is3DMode &&
      themeTab === "dark" &&
      preset.category === "chart" &&
      preset.subCategory === "3D图表"
    ) {
      counts.set("3d", (counts.get("3d") ?? 0) + 1)
    }
    if (
      !is3DMode &&
      themeTab === "dark" &&
      WHALETWIN_MAP_CROSS_LIST_SET.has(preset.id)
    ) {
      counts.set("map", (counts.get("map") ?? 0) + 1)
    }
  }
  counts.set("all", total)
  return counts
}

export function filterComponentPresets(params: {
  is3DMode: boolean
  themeTab: ComponentPresetTheme
  activeCategory: string | null
  subCategory: string
  tertiaryTag?: string
  normalizedQuery: string
  extra3DPresets?: readonly Twin3DPreset[]
}): ComponentPreset[] {
  const {
    is3DMode,
    themeTab,
    activeCategory,
    subCategory,
    tertiaryTag = "全部",
    normalizedQuery,
    extra3DPresets,
  } = params
  if (is3DMode) {
    const pool =
      extra3DPresets && extra3DPresets.length > 0
        ? [...TWIN_3D_PRESETS, ...extra3DPresets]
        : TWIN_3D_PRESETS
    return pool.filter((preset) => {
      if (!presetMatchesTheme(preset, themeTab)) return false
      if (activeCategory && activeCategory !== "all" && preset.twinCategory !== activeCategory) {
        return false
      }
      if (subCategory !== "全部" && preset.subCategory !== subCategory) {
        return false
      }
      if (
        tertiaryTag &&
        tertiaryTag !== "全部" &&
        preset.tertiaryTag !== tertiaryTag &&
        !preset.tertiaryTags?.includes(tertiaryTag)
      ) {
        return false
      }
      return presetMatchesQuery(preset, normalizedQuery)
    })
  }
  if (activeCategory === "3d") {
    if (themeTab === "light") return []
    const matched3d = COMPONENT_PRESETS.filter((preset) => {
      if (!presetMatchesTheme(preset, themeTab)) return false
      const inWhaleTwin = preset.category === "3d"
      const in3DChart =
        themeTab === "dark" && preset.category === "chart" && preset.subCategory === "3D图表"
      if (!inWhaleTwin && !in3DChart) return false
      if (subCategory !== "全部" && preset.subCategory !== subCategory) return false
      return presetMatchesQuery(preset, normalizedQuery)
    })
    return matched3d.sort((a, b) => {
      const aRank = a.category === "3d" ? 0 : 1
      const bRank = b.category === "3d" ? 0 : 1
      return aRank - bRank
    })
  }
  if (activeCategory === "map") {
    const crossOrder = new Map(WHALETWIN_MAP_CROSS_LIST_ORDER.map((id, idx) => [id, idx]))
    const matchedMaps = COMPONENT_PRESETS.filter((preset) => {
      if (!presetMatchesTheme(preset, themeTab)) return false
      const in2DMap = preset.category === "map"
      const in3DMap = themeTab === "dark" && WHALETWIN_MAP_CROSS_LIST_SET.has(preset.id)
      if (!in2DMap && !in3DMap) return false
      if (subCategory === "三维地图") {
        if (!in3DMap) return false
      } else if (subCategory !== "全部") {
        if (!in2DMap || preset.subCategory !== subCategory) return false
      }
      return presetMatchesQuery(preset, normalizedQuery)
    })
    return matchedMaps.sort((a, b) => {
      const aIs3D = WHALETWIN_MAP_CROSS_LIST_SET.has(a.id)
      const bIs3D = WHALETWIN_MAP_CROSS_LIST_SET.has(b.id)
      if (aIs3D !== bIs3D) return aIs3D ? 1 : -1
      if (aIs3D && bIs3D) {
        return (crossOrder.get(a.id) ?? 99) - (crossOrder.get(b.id) ?? 99)
      }
      return 0
    })
  }
  const matched = COMPONENT_PRESETS.filter((preset) => {
    if (!presetMatchesTheme(preset, themeTab)) return false
    if (activeCategory && activeCategory !== "all" && preset.category !== activeCategory) {
      return false
    }
    if (subCategory !== "全部" && preset.subCategory !== subCategory) {
      return false
    }
    if (
      activeCategory === "topology" &&
      tertiaryTag &&
      tertiaryTag !== "全部" &&
      preset.topologyEntry?.role !== tertiaryTag
    ) {
      return false
    }
    return presetMatchesQuery(preset, normalizedQuery)
  })
  if (themeTab === "light" && subCategory === "全部") {
    const lightChartOrder = new Map(LIGHT_CHART_SUBCATEGORIES.map((sub, idx) => [sub, idx]))
    const chartStart = matched.findIndex((p) => p.category === "chart")
    if (chartStart >= 0) {
      const charts = matched.filter((p) => p.category === "chart")
      charts.sort((a, b) => {
        const ai = lightChartOrder.get(a.subCategory ?? "") ?? Number.MAX_SAFE_INTEGER
        const bi = lightChartOrder.get(b.subCategory ?? "") ?? Number.MAX_SAFE_INTEGER
        return ai - bi
      })
      let chartCursor = 0
      return matched.map((item) => (item.category === "chart" ? charts[chartCursor++]! : item))
    }
  }
  return matched
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max))
}

function PresetSvgFallback({
  preset,
  light = false,
}: {
  preset: ComponentPreset
  light?: boolean
}) {
  const accent = colorHex(preset.defaultColor)
  const mutedLine = light ? "#cbd5e1" : "#383d46"
  const surface = light ? "#ffffff" : "#1e2228"
  const ink = light ? "#334155" : "#ffffff"

  if (preset.category === "chart") {
    switch (preset.subCategory) {
      case "条形图":
        return (
          <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
            <line x1="18" y1="9" x2="18" y2="39" stroke={mutedLine} strokeWidth="1" />
            <rect x="20" y="11" width="58" height="5" rx="1.5" fill={accent} />
            <rect x="20" y="19" width="42" height="5" rx="1.5" fill={accent} fillOpacity="0.8" />
            <rect x="20" y="27" width="50" height="5" rx="1.5" fill={accent} fillOpacity="0.65" />
            <rect x="20" y="35" width="30" height="4" rx="1.5" fill={mutedLine} />
          </svg>
        )
      case "折线图":
      case "双轴图":
        return (
          <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
            <line x1="12" y1="8" x2="12" y2="39" stroke={mutedLine} strokeWidth="1" />
            <line x1="12" y1="39" x2="84" y2="39" stroke={mutedLine} strokeWidth="1" />
            <polyline
              points="14,34 28,25 42,29 58,15 72,20 82,11"
              fill="none"
              stroke={accent}
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="28" cy="25" r="2" fill={accent} />
            <circle cx="58" cy="15" r="2" fill={accent} />
            <circle cx="82" cy="11" r="2" fill={accent} />
          </svg>
        )
      case "面积图":
        return (
          <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
            <line x1="12" y1="39" x2="84" y2="39" stroke={mutedLine} strokeWidth="1" />
            <path
              d="M14 36 C26 24, 38 30, 50 18 C62 8, 72 22, 82 14 L82 39 L14 39 Z"
              fill={accent}
              fillOpacity="0.35"
            />
            <path
              d="M14 36 C26 24, 38 30, 50 18 C62 8, 72 22, 82 14"
              fill="none"
              stroke={accent}
              strokeWidth="1.8"
            />
          </svg>
        )
      case "饼图":
      case "百分比图":
        return (
          <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
            <circle cx="38" cy="24" r="13" fill="none" stroke={mutedLine} strokeWidth="5" />
            <circle
              cx="38"
              cy="24"
              r="13"
              fill="none"
              stroke={accent}
              strokeWidth="5"
              strokeDasharray="52 82"
              transform="rotate(-90 38 24)"
            />
            <rect x="60" y="15" width="18" height="3" rx="1" fill={accent} />
            <rect x="60" y="23" width="14" height="3" rx="1" fill={mutedLine} />
            <rect x="60" y="31" width="16" height="3" rx="1" fill={accent} fillOpacity="0.55" />
          </svg>
        )
      case "仪表盘":
      case "水球图":
        return (
          <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
            <path d="M26 35 A22 22 0 1 1 70 35" fill="none" stroke={mutedLine} strokeWidth="4" strokeLinecap="round" />
            <path d="M26 35 A22 22 0 0 1 61 16" fill="none" stroke={accent} strokeWidth="4" strokeLinecap="round" />
            <line x1="48" y1="30" x2="60" y2="18" stroke={ink} strokeWidth="1.8" strokeLinecap="round" />
            <circle cx="48" cy="30" r="2.8" fill={accent} />
          </svg>
        )
      case "雷达图":
        return (
          <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
            <polygon points="48,7 66,18 60,38 36,38 30,18" fill="none" stroke={mutedLine} strokeWidth="1" />
            <polygon points="48,14 59,20 55,33 41,33 37,20" fill="none" stroke={mutedLine} strokeWidth="0.8" />
            <polygon
              points="48,10 62,21 56,35 39,31 35,19"
              fill={accent}
              fillOpacity="0.28"
              stroke={accent}
              strokeWidth="1.4"
            />
          </svg>
        )
      case "散点图":
        return (
          <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
            <line x1="14" y1="8" x2="14" y2="39" stroke={mutedLine} strokeWidth="1" />
            <line x1="14" y1="39" x2="84" y2="39" stroke={mutedLine} strokeWidth="1" />
            <circle cx="26" cy="30" r="3" fill={accent} fillOpacity="0.65" />
            <circle cx="38" cy="21" r="4.5" fill={accent} fillOpacity="0.8" />
            <circle cx="52" cy="27" r="2.5" fill={accent} />
            <circle cx="64" cy="14" r="5" fill={accent} fillOpacity="0.7" />
            <circle cx="75" cy="23" r="3.5" fill={accent} fillOpacity="0.85" />
          </svg>
        )
      case "柱状图":
      default:
        return (
          <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
            <line x1="14" y1="8" x2="14" y2="39" stroke={mutedLine} strokeWidth="1" />
            <line x1="14" y1="39" x2="84" y2="39" stroke={mutedLine} strokeWidth="1" />
            <line x1="14" y1="24" x2="84" y2="24" stroke={mutedLine} strokeWidth="0.6" strokeDasharray="2 2" />
            <rect x="20" y="23" width="8" height="16" rx="1" fill={accent} fillOpacity="0.65" />
            <rect x="33" y="14" width="8" height="25" rx="1" fill={accent} />
            <rect x="46" y="20" width="8" height="19" rx="1" fill={accent} fillOpacity="0.8" />
            <rect x="59" y="10" width="8" height="29" rx="1" fill={accent} />
            <rect x="72" y="17" width="8" height="22" rx="1" fill={accent} fillOpacity="0.7" />
          </svg>
        )
    }
  }

  if (preset.id === "3d-whaletwin" || preset.id.startsWith("3d-whaletwin-")) {
    return <WhaleTwinThumbSvg presetId={preset.id} />
  }

  if (preset.category === "map") {
    return <Map2dThumbSvg presetId={preset.id} />
  }

  if ("twinCategory" in preset) {
    return <Twin3DCardThumb preset={preset as Twin3DPreset} />
  }

  switch (preset.id) {
    case "media-image":
    case "media-video":
    case "media-monitor":
    case "media-carousel":
    case "media-carousel-video":
    case "media-pdf":
    case "media-audio":
      return <MediaThumbSvg kind={preset.id.slice("media-".length).replace(/-([a-z])/g, (_, c) => c.toUpperCase())} />
    case "control-tabs":
      return (
        <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
          <rect x="14" y="10" width="68" height="28" rx="3" fill={surface} stroke={mutedLine} strokeWidth="1" />
          <rect x="18" y="14" width="30" height="8" rx="2" fill={accent} />
          <rect x="50" y="14" width="28" height="8" rx="2" fill={surface} stroke={mutedLine} strokeWidth="0.8" />
          <rect x="18" y="26" width="60" height="8" rx="2" fill={accent} fillOpacity="0.25" />
        </svg>
      )
    case "3d-ground":
      return (
        <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
          <polygon
            points="48,12 80,24 48,36 16,24"
            fill={accent}
            fillOpacity="0.2"
            stroke={accent}
            strokeWidth="1.2"
          />
          <line x1="32" y1="18" x2="64" y2="30" stroke={mutedLine} strokeWidth="0.9" />
          <line x1="64" y1="18" x2="32" y2="30" stroke={mutedLine} strokeWidth="0.9" />
        </svg>
      )
    default:
      return (
        <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
          <rect x="12" y="8" width="72" height="32" rx="2" fill={surface} stroke={mutedLine} strokeWidth="1" />
          <rect x="17" y="13" width="20" height="22" rx="1.5" fill={accent} fillOpacity="0.3" stroke={accent} strokeWidth="1" />
          <rect x="42" y="14" width="34" height="3.5" rx="1" fill={accent} />
          <rect x="42" y="21" width="26" height="3" rx="1" fill={mutedLine} />
          <rect x="42" y="29" width="18" height="5" rx="1.5" fill={accent} fillOpacity="0.65" />
        </svg>
      )
  }
}

function PresetThumbnail({
  preset,
  light = false,
}: {
  preset: ComponentPreset
  light?: boolean
}) {
  const thumb = preset.chartEntry?.thumbnail
  const twinThumb = "twinCategory" in preset ? (preset as Twin3DPreset).thumbnailUrl : undefined
  const whaleThumb = WHALETWIN_OFFICIAL_THUMBNAILS[preset.id]
  const [failedThumb, setFailedThumb] = useState<string | null>(null)

  if (preset.controlKind) {
    return (
      <ControlThumbnail
        kind={preset.controlKind}
        accent={colorHex(preset.defaultColor)}
        light={light}
        thumbnail={preset.controlTemplate?.thumbnail}
      />
    )
  }

  if (preset.textEntry) {
    return <TextThumbnail entry={preset.textEntry} light={light} />
  }

  if (preset.topologyEntry) {
    return <TopologyThumbSvg preset={preset} meta={preset.topologyEntry} />
  }

  if (whaleThumb && failedThumb !== whaleThumb) {
    return (
      <img
        src={whaleThumb}
        alt=""
        loading="lazy"
        draggable={false}
        data-whaletwin-thumb={preset.id}
        onError={() => setFailedThumb(whaleThumb)}
        className="size-full object-cover"
      />
    )
  }

  if (twinThumb && failedThumb !== twinThumb) {
    return (
      <img
        src={twinThumb}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setFailedThumb(twinThumb)}
        className="size-full object-cover"
      />
    )
  }

  if (thumb && failedThumb !== thumb) {
    return (
      <img
        src={`/chart-thumbs/${thumb}.webp`}
        alt=""
        loading="lazy"
        draggable={false}
        onError={() => setFailedThumb(thumb)}
        className="size-full object-contain"
      />
    )
  }

  return <PresetSvgFallback preset={preset} light={light} />
}

const MAP_BASE_BADGE_IDS: ReadonlySet<string> = new Set([
  "map-world-1",
  "map-world-2",
  "map-gis-satellite",
  "map-gis",
  "map-gis-blackgold",
  "map-gis-blueblack",
  "map-gis-grassgreen",
  "map-gis-lightblue",
  "map-gis-darkblue",
])

const MAP2D_CHINA_PATH =
  "M53.5,42.9L52.7,42.5L52.6,41.6L54.9,40.8ZM22.2,17.0L22.9,16.1L21.9,14.2L24.6,13.6L25.4,11.6L27.5,12.0L28.1,10.4L30.3,9.5L33.7,12.1L33.7,13.8L38.4,15.0L39.5,16.6L44.3,16.6L48.7,17.8L53.3,16.8L56.1,15.5L55.6,14.7L56.1,14.0L57.8,14.3L62.1,12.4L64.5,12.3L62.7,10.9L60.0,10.8L61.3,8.9L62.5,9.3L64.1,8.6L65.6,6.7L65.0,5.8L67.2,5.1L71.2,5.8L73.0,9.0L74.9,9.4L76.6,11.2L80.9,10.4L78.9,14.0L76.6,14.2L76.2,16.9L75.5,16.3L73.4,17.4L73.6,17.9L72.2,17.6L69.4,19.6L66.0,20.7L67.1,19.0L66.6,18.5L62.2,20.9L64.5,22.5L65.7,21.8L67.3,22.2L67.5,22.8L66.0,23.1L63.9,25.0L65.1,25.5L66.9,28.4L66.2,29.5L67.1,30.4L66.6,32.1L63.4,36.1L60.4,37.9L54.9,39.4L54.6,40.6L54.0,40.6L54.0,39.4L50.9,39.0L50.6,37.9L49.1,37.3L45.2,38.4L45.3,39.7L42.6,38.7L42.9,37.8L42.0,36.6L40.8,36.8L42.0,32.9L41.2,32.0L39.4,31.9L39.2,30.8L37.6,31.0L35.4,32.5L32.7,32.0L31.4,33.1L31.3,32.3L28.2,32.1L20.6,28.6L20.8,25.6L19.6,24.3L17.9,23.9L15.2,20.1ZM66.7,36.2L65.6,38.8L64.9,37.1L66.4,35.3Z"

const MAP2D_WORLD_PATH =
  "M90.7,35.8L91.6,36.1L90.8,37.1ZM60.2,30.2L58.8,33.0L58.9,30.9ZM83.1,30.3L85.4,33.3L84.7,36.1L82.4,36.2L80.1,34.6L76.1,35.3L75.9,32.3L80.4,29.7L82.3,31.3L82.8,29.5ZM74.6,28.6L76.3,29.0L73.8,28.6ZM80.8,27.2L84.8,29.5L81.6,29.0L79.9,27.2ZM78.6,26.6L77.2,28.2L77.3,26.8ZM76.8,26.5L76.4,27.9L74.7,27.0L76.5,25.2ZM28.5,21.4L29.9,22.0L27.2,21.6ZM82.5,17.9L79.8,19.3L82.6,16.8ZM34.3,14.5L35.0,15.5L33.5,15.3ZM83.1,14.5L82.7,15.7L82.8,13.7ZM47.3,12.6L48.4,14.4L46.7,14.7ZM5.2,10.7L6.5,10.8L4.0,11.0L4.0,10.1ZM25.9,9.9L28.1,10.4L25.2,11.8L25.4,13.0L28.5,14.4L28.9,11.7L30.0,11.7L34.4,14.2L30.6,15.5L33.4,15.7L29.3,17.4L28.4,20.8L27.4,19.6L24.4,20.0L24.5,22.2L26.7,21.7L26.3,23.0L27.6,23.2L28.1,24.8L32.9,24.3L39.5,28.7L38.0,32.3L33.7,35.2L30.6,40.1L29.5,38.3L30.8,31.8L28.1,28.4L28.9,24.9L22.7,22.5L19.9,19.2L20.6,20.9L17.6,17.1L18.0,15.0L15.2,12.7L11.2,12.0L7.7,13.6L9.6,12.5L6.9,10.9L9.7,9.5ZM20.1,9.1L23.3,9.9L18.8,9.4ZM26.8,9.1L32.9,10.6L31.4,10.7L31.8,11.8L29.0,11.2L30.2,10.4L26.0,9.5ZM18.6,9.5L17.2,9.4L19.8,9.0ZM62.1,9.6L60.6,9.3L64.8,8.2ZM74.1,8.1L80.1,9.6L91.0,9.9L92.0,11.0L88.0,12.3L86.3,14.5L86.1,13.1L88.2,11.6L81.0,13.6L82.6,14.2L79.2,17.2L79.6,18.4L76.9,17.4L77.9,17.8L77.7,20.0L73.9,22.1L74.7,23.7L73.7,24.8L72.5,23.7L73.5,26.6L70.3,21.4L67.6,23.0L67.0,25.0L64.2,20.7L59.7,19.6L62.6,21.5L58.6,23.8L55.9,19.6L58.4,24.1L60.5,24.3L57.6,28.1L58.0,30.5L55.9,34.0L52.5,35.3L50.3,26.0L45.8,25.8L43.9,24.0L43.9,21.6L46.6,18.2L50.3,17.8L52.7,19.5L56.3,19.4L56.8,18.0L54.4,17.3L58.2,16.7L57.6,15.4L55.5,15.5L53.5,18.0L51.2,15.8L51.9,17.6L50.2,16.1L45.8,17.9L45.7,16.4L47.7,16.2L46.9,15.0L50.1,13.0L52.8,13.6L55.1,12.3L53.2,12.1L54.2,11.0L53.4,10.9L51.2,13.4L49.2,11.8L54.0,9.6L58.0,10.4L56.1,10.6L57.0,11.3L58.6,10.2L64.7,10.3L64.3,9.6L65.7,9.1L65.7,10.8L66.3,9.1ZM52.5,7.5L53.3,7.6L50.6,7.5ZM31.3,6.9L32.9,6.9L28.3,8.3L26.1,8.2L28.0,7.3L25.6,6.9ZM41.4,6.9L42.9,6.9L40.2,6.9L45.0,7.1L43.1,7.3L43.3,8.8L41.6,9.8L42.5,9.8L38.3,10.9L37.4,12.2L35.4,11.4L35.6,9.8L33.7,8.5L30.1,7.9Z"

const MAP2D_USA_PATH =
  "M12.8,8.2L49.0,8.2L49.5,7.7L50.1,8.6L53.6,9.3L57.9,9.1L65.5,12.9L66.1,15.3L64.8,17.2L65.3,17.8L70.3,16.2L69.9,15.4L70.5,15.2L73.0,15.2L75.6,13.4L80.0,13.4L82.9,10.2L84.8,10.7L84.8,12.5L85.9,13.7L81.8,15.1L80.9,16.9L82.0,17.8L77.1,18.7L79.4,18.7L76.8,19.0L75.5,21.3L74.7,20.6L75.3,22.0L74.2,23.6L74.5,22.6L73.6,21.1L73.7,22.5L72.8,22.2L73.7,22.7L74.5,25.8L67.1,31.1L67.1,33.0L68.8,37.1L68.4,39.3L67.3,39.3L66.6,38.4L64.0,33.1L62.2,33.5L60.5,32.5L56.3,32.8L56.6,34.1L51.6,33.3L49.6,33.7L46.4,35.9L46.4,38.4L45.9,38.5L44.0,37.8L41.4,33.8L39.5,33.3L38.6,34.4L37.5,34.0L34.2,30.7L28.3,31.3L23.4,29.5L20.3,29.7L18.5,27.8L15.7,27.0L10.8,19.5L10.6,16.3L11.4,12.7L10.4,9.2L12.5,9.4L13.2,10.7Z"

const MAP2D_OFFICIAL_THUMBS: Readonly<Record<string, string>> = {
  "map-china": "/kits/map2d/thumbs/map-china.webp",
  "map-world": "/kits/map2d/thumbs/map-world.webp",
  "map-usa": "/kits/map2d/thumbs/map-usa.webp",
  "map-custom": "/kits/map2d/thumbs/map-custom.webp",
  "map-world-1": "/kits/map2d/thumbs/map-world-1.webp",
  "map-world-2": "/kits/map2d/thumbs/map-world-2.webp",
  "map-gis-satellite": "/kits/map2d/thumbs/map-gis-satellite.webp",
  "map-gis": "/kits/map2d/thumbs/map-gis.webp",
  "map-gis-blackgold": "/kits/map2d/thumbs/map-gis-blackgold.webp",
  "map-gis-blueblack": "/kits/map2d/thumbs/map-gis-blueblack.webp",
  "map-gis-grassgreen": "/kits/map2d/thumbs/map-gis-grassgreen.webp",
  "map-gis-lightblue": "/kits/map2d/thumbs/map-gis-lightblue.webp",
  "map-gis-darkblue": "/kits/map2d/thumbs/map-gis-darkblue.webp",
}

function Map2dThumbSvg({ presetId }: { presetId: string }) {
  const [thumbFailed, setThumbFailed] = useState(false)
  const thumbUrl = MAP2D_OFFICIAL_THUMBS[presetId]
  if (thumbUrl && !thumbFailed) {
    return (
      <img
        src={thumbUrl}
        alt=""
        loading="lazy"
        draggable={false}
        data-map2d-thumb={presetId}
        onError={() => setThumbFailed(true)}
        className="size-full object-cover"
      />
    )
  }

  const gisPalettes: Record<string, { bg: string; land: string; road: string; glow: string; text: string; tag: string }> = {
    "map-gis-satellite": { bg: "#0a2034", land: "#58704e", road: "#b8cfa4", glow: "#e8f5ff", text: "#e0f2fe", tag: "卫星" },
    "map-gis": { bg: "#79c4f6", land: "#e7f3df", road: "#94a3b8", glow: "#1d6ef5", text: "#1e3a8a", tag: "基础" },
    "map-gis-blackgold": { bg: "#0c0a07", land: "#241f14", road: "#ca8a04", glow: "#e8be60", text: "#fef08a", tag: "黑金" },
    "map-gis-blueblack": { bg: "#0b1020", land: "#3c4b75", road: "#7c94cc", glow: "#d6e8ff", text: "#dbeafe", tag: "蓝黑" },
    "map-gis-grassgreen": { bg: "#092123", land: "#1b6b4c", road: "#5eead4", glow: "#ecfff8", text: "#d1fae5", tag: "草绿" },
    "map-gis-lightblue": { bg: "#9fd8f8", land: "#eef7fc", road: "#60a5fa", glow: "#148eeb", text: "#0c4a6e", tag: "浅蓝" },
    "map-gis-darkblue": { bg: "#06142c", land: "#123466", road: "#2580c7", glow: "#00abff", text: "#cde6ff", tag: "深蓝" },
  }
  const gp = gisPalettes[presetId]
  if (gp) {
    return (
      <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
        <rect width="96" height="48" fill={gp.bg} />
        <g stroke={gp.road} strokeOpacity="0.28" strokeWidth="0.6" fill="none">
          <line x1="0" y1="12" x2="96" y2="12" />
          <line x1="0" y1="24" x2="96" y2="24" />
          <line x1="0" y1="36" x2="96" y2="36" />
          <line x1="24" y1="0" x2="24" y2="48" />
          <line x1="48" y1="0" x2="48" y2="48" />
          <line x1="72" y1="0" x2="72" y2="48" />
          <path d="M6,38 Q28,16 50,24 T92,10" strokeOpacity="0.45" strokeWidth="0.9" />
        </g>
        <path
          d={MAP2D_CHINA_PATH}
          fill={gp.land}
          fillOpacity="0.88"
          stroke={gp.glow}
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
        <circle cx="58" cy="24" r="1.9" fill={gp.glow} />
        <circle cx="62" cy="27" r="1.4" fill={gp.glow} fillOpacity="0.85" />
        <circle cx="52" cy="21" r="1.3" fill={gp.glow} fillOpacity="0.75" />
        <rect x="77" y="30" width="11" height="14" fill="none" stroke={gp.glow} strokeOpacity="0.55" strokeWidth="0.7" />
        <text x="5" y="43" fill={gp.text} fontSize="6.5" fontWeight="600" fontFamily="sans-serif">{gp.tag}</text>
      </svg>
    )
  }

  if (presetId.startsWith("map-world")) {
    const isLightWorld = presetId === "map-world-2"
    const bg = isLightWorld ? "#dce6f2" : "#07162e"
    const fill = isLightWorld ? "#3b5b7c" : "#2563eb"
    const stroke = isLightWorld ? "#0f172a" : "#7dd3fc"
    return (
      <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
        <rect width="96" height="48" fill={bg} />
        <ellipse cx="48" cy="24" rx="44" ry="20" fill="none" stroke={stroke} strokeOpacity="0.2" strokeWidth="0.7" />
        <line x1="4" y1="24" x2="92" y2="24" stroke={stroke} strokeOpacity="0.18" strokeWidth="0.6" strokeDasharray="2 2" />
        <path
          d={MAP2D_WORLD_PATH}
          fill={fill}
          fillOpacity="0.88"
          stroke={stroke}
          strokeWidth="0.55"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  if (presetId === "map-usa") {
    return (
      <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
        <rect width="96" height="48" fill="#07162e" />
        <g stroke="#38bdf8" strokeOpacity="0.18" strokeWidth="0.5">
          <line x1="0" y1="16" x2="96" y2="16" />
          <line x1="0" y1="32" x2="96" y2="32" />
          <line x1="32" y1="0" x2="32" y2="48" />
          <line x1="64" y1="0" x2="64" y2="48" />
        </g>
        <path
          d={MAP2D_USA_PATH}
          fill="#1d6fd6"
          fillOpacity="0.9"
          stroke="#7dd3fc"
          strokeWidth="1"
          strokeLinejoin="round"
        />
        <circle cx="15" cy="20" r="1.5" fill="#38bdf8" />
        <circle cx="79" cy="18" r="1.6" fill="#facc15" />
      </svg>
    )
  }

  if (presetId === "map-custom") {
    return (
      <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
        <rect width="96" height="48" fill="#07162e" />
        <g stroke="#38bdf8" strokeOpacity="0.16" strokeWidth="0.5">
          <line x1="0" y1="12" x2="96" y2="12" />
          <line x1="0" y1="24" x2="96" y2="24" />
          <line x1="0" y1="36" x2="96" y2="36" />
          <line x1="24" y1="0" x2="24" y2="48" />
          <line x1="48" y1="0" x2="48" y2="48" />
          <line x1="72" y1="0" x2="72" y2="48" />
        </g>
        <path
          d="M28,11 L52,8 L72,17 L68,36 L44,40 L22,30 L24,18 Z"
          fill="#0ea5e9"
          fillOpacity="0.32"
          stroke="#38bdf8"
          strokeDasharray="3 2"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
        <path d="M40,26 L48,18 L57,26" fill="none" stroke="#7dd3fc" strokeWidth="1" />
        <circle cx="48" cy="22" r="2.6" fill="#facc15" />
        <text x="5" y="43" fill="#7dd3fc" fontSize="6" fontFamily="monospace">GeoJSON</text>
      </svg>
    )
  }

  return (
    <svg viewBox="0 0 96 48" className="size-full" aria-hidden="true">
      <rect width="96" height="48" fill="#07162e" />
      <path
        d={MAP2D_CHINA_PATH}
        fill="#2563eb"
        fillOpacity="0.92"
        stroke="#7dd3fc"
        strokeWidth="1.1"
        strokeLinejoin="round"
      />
      <circle cx="58" cy="24" r="1.9" fill="#22d3ee" />
      <circle cx="52" cy="19" r="1.5" fill="#facc15" />
      <rect x="77" y="30" width="11" height="14" fill="none" stroke="#7dd3fc" strokeOpacity="0.65" strokeWidth="0.7" />
    </svg>
  )
}

function TopologyThumbSvg({
  preset,
  meta,
}: {
  preset: ComponentPreset
  meta: TopologyPresetMeta
}) {
  const fill = meta.fillColor
  const stroke = meta.strokeColor
  const text = meta.textColor
  const accent = meta.accentColor ?? stroke
  const uid = preset.id.replace(/[^a-zA-Z0-9_-]/g, "-")
  const gradId = `topo-grad-${uid}`
  const glowId = `topo-glow-${uid}`
  const shortLabel =
    preset.name.length > 6 ? `${preset.name.slice(0, 5)}…` : preset.name

  if (meta.role === "示例") {
    return (
      <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={fill} stopOpacity="1" />
            <stop offset="100%" stopColor="#050b14" stopOpacity="1" />
          </linearGradient>
        </defs>
        <rect x="4" y="4" width="112" height="64" rx="4" fill={`url(#${gradId})`} stroke={stroke} strokeWidth="1.2" />
        <rect x="20" y="9" width="80" height="10" rx="2.5" fill={stroke} fillOpacity="0.22" stroke={stroke} strokeWidth="0.9" />
        <line x1="28" y1="14" x2="92" y2="14" stroke={text} strokeOpacity="0.55" strokeWidth="1.2" strokeLinecap="round" />
        {/* Row 1: 4 balanced nodes + arrows */}
        <rect x="10" y="27" width="18" height="12" rx="6" fill={fill} stroke={accent} strokeWidth="1.1" />
        <line x1="28" y1="33" x2="34" y2="33" stroke={accent} strokeWidth="1.2" />
        <polygon points="36,33 33,31 33,35" fill={accent} />
        <rect x="37" y="27" width="18" height="12" rx="2" fill={fill} stroke={stroke} strokeWidth="1.1" />
        <line x1="55" y1="33" x2="61" y2="33" stroke={accent} strokeWidth="1.2" />
        <polygon points="63,33 60,31 60,35" fill={accent} />
        <rect x="64" y="27" width="18" height="12" rx="2.5" fill={fill} stroke="#f59e0b" strokeWidth="1.1" />
        <line x1="82" y1="33" x2="88" y2="33" stroke={accent} strokeWidth="1.2" />
        <polygon points="90,33 87,31 87,35" fill={accent} />
        <rect x="91" y="27" width="19" height="12" rx="2" fill={fill} stroke={stroke} strokeWidth="1.1" />
        {/* Vertical connectors + Row 2 */}
        <line x1="73" y1="39" x2="73" y2="48" stroke="#22c55e" strokeWidth="1.1" />
        <line x1="100" y1="39" x2="100" y2="48" stroke={accent} strokeWidth="1.1" />
        <rect x="63" y="49" width="20" height="12" rx="6" fill="#0b3d2e" stroke="#22c55e" strokeWidth="1.1" />
        <line x1="83" y1="55" x2="89" y2="55" stroke="#22c55e" strokeWidth="1.1" />
        <rect x="90" y="49" width="20" height="12" rx="6" fill={fill} stroke={accent} strokeWidth="1.1" />
      </svg>
    )
  }

  if (meta.role === "大标题") {
    return (
      <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="0">
            <stop offset="0%" stopColor={stroke} stopOpacity="0.15" />
            <stop offset="50%" stopColor={fill} stopOpacity="1" />
            <stop offset="100%" stopColor={stroke} stopOpacity="0.15" />
          </linearGradient>
        </defs>
        <polygon points="8,22 22,16 98,16 112,22 105,54 15,54" fill={`url(#${gradId})`} stroke={stroke} strokeWidth="1.4" />
        <polyline points="16,20 26,20" stroke={accent} strokeWidth="2.2" strokeLinecap="round" />
        <polyline points="94,20 104,20" stroke={accent} strokeWidth="2.2" strokeLinecap="round" />
        <line x1="28" y1="50" x2="92" y2="50" stroke={accent} strokeOpacity="0.55" strokeWidth="1.2" />
        <text x="60" y="39" textAnchor="middle" fill={text} fontSize="11" fontWeight="700">
          {shortLabel}
        </text>
      </svg>
    )
  }

  if (meta.role === "连接线") {
    if (meta.shape === "pill") {
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <rect x="30" y="22" width="60" height="28" rx="14" fill={fill} stroke={stroke} strokeWidth="1.7" />
          <rect x="33" y="25" width="54" height="22" rx="11" fill="none" stroke={accent} strokeOpacity="0.35" strokeWidth="0.8" />
          <text x="60" y="40" textAnchor="middle" fill={text} fontSize="11" fontWeight="700">
            {shortLabel}
          </text>
        </svg>
      )
    }
    return (
      <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
        <polyline
          points="14,50 48,50 48,22 96,22"
          fill="none"
          stroke={stroke}
          strokeOpacity="0.25"
          strokeWidth={(meta.shape === "line-solid" ? 4.2 : 2.4) + 3}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polyline
          points="14,50 48,50 48,22 96,22"
          fill="none"
          stroke={stroke}
          strokeWidth={meta.shape === "line-solid" ? 4.2 : 2.4}
          strokeDasharray={meta.dashed ? "5 4" : undefined}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <polygon points="107,22 93,15.5 96,22 93,28.5" fill={stroke} />
        <circle cx="14" cy="50" r="4" fill={fill} stroke={accent} strokeWidth="1.8" />
      </svg>
    )
  }

  if (meta.role === "背景") {
    return (
      <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={fill} stopOpacity="1" />
            <stop offset="100%" stopColor="#050a12" stopOpacity="1" />
          </linearGradient>
        </defs>
        <rect x="9" y="9" width="102" height="54" rx="4" fill={`url(#${gradId})`} stroke={stroke} strokeOpacity="0.7" strokeWidth="1.2" />
        <polyline points="9,21 9,9 21,9" fill="none" stroke={accent} strokeWidth="2.4" strokeLinecap="square" />
        <polyline points="99,9 111,9 111,21" fill="none" stroke={accent} strokeWidth="2.4" strokeLinecap="square" />
        <polyline points="9,51 9,63 21,63" fill="none" stroke={accent} strokeWidth="2.4" strokeLinecap="square" />
        <polyline points="99,63 111,63 111,51" fill="none" stroke={accent} strokeWidth="2.4" strokeLinecap="square" />
        <rect x="19" y="19" width="82" height="34" rx="2" fill={stroke} fillOpacity="0.08" stroke={stroke} strokeOpacity="0.32" strokeDasharray="3 3" />
        <line x1="25" y1="24" x2="46" y2="24" stroke={accent} strokeOpacity="0.6" strokeWidth="1.5" />
      </svg>
    )
  }

  switch (meta.shape) {
    case "diamond":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <polygon points="60,10 105,36 60,62 15,36" fill={fill} stroke={stroke} strokeWidth="1.6" />
          <polygon points="60,15 97,36 60,57 23,36" fill="none" stroke={accent} strokeOpacity="0.35" strokeWidth="0.9" />
          <text x="60" y="39" textAnchor="middle" fill={text} fontSize="9.5" fontWeight="600">
            {shortLabel}
          </text>
        </svg>
      )
    case "circle":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <circle cx="60" cy="36" r="23" fill={fill} stroke={stroke} strokeWidth="1.7" />
          <circle cx="60" cy="36" r="18" fill="none" stroke={accent} strokeOpacity="0.45" strokeWidth="1" strokeDasharray="4 2" />
          <text x="60" y="39.5" textAnchor="middle" fill={text} fontSize="9.5" fontWeight="600">
            {shortLabel}
          </text>
        </svg>
      )
    case "pill":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <rect x="16" y="20" width="88" height="32" rx="16" fill={fill} stroke={stroke} strokeWidth="1.6" />
          <rect x="19" y="23" width="82" height="26" rx="13" fill="none" stroke={accent} strokeOpacity="0.3" strokeWidth="0.9" />
          <text x="60" y="40" textAnchor="middle" fill={text} fontSize="10" fontWeight="600">
            {shortLabel}
          </text>
        </svg>
      )
    case "server":
    case "host":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <rect x="33" y="9" width="54" height="54" rx="4" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <line x1="39" y1="23" x2="81" y2="23" stroke={stroke} strokeOpacity="0.5" strokeWidth="1" />
          <line x1="39" y1="37" x2="81" y2="37" stroke={stroke} strokeOpacity="0.5" strokeWidth="1" />
          <line x1="39" y1="51" x2="81" y2="51" stroke={stroke} strokeOpacity="0.35" strokeWidth="1" />
          <circle cx="43" cy="16" r="2.3" fill="#22c55e" />
          <circle cx="43" cy="30" r="2.3" fill={accent} />
          <circle cx="43" cy="44" r="2.3" fill={accent} />
          <rect x="51" y="14.5" width="25" height="3" rx="1.5" fill={stroke} fillOpacity="0.5" />
          <rect x="51" y="28.5" width="25" height="3" rx="1.5" fill={stroke} fillOpacity="0.5" />
          <rect x="51" y="42.5" width="25" height="3" rx="1.5" fill={stroke} fillOpacity="0.5" />
        </svg>
      )
    case "firewall":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <path d="M60 9 L92 20 V38 C92 51 77 59 60 64 C43 59 28 51 28 38 V20 Z" fill={fill} stroke={stroke} strokeWidth="1.6" />
          <path d="M60 14 L86 23 V37 C86 47 74 54 60 58 C46 54 34 47 34 37 V23 Z" fill="none" stroke={stroke} strokeOpacity="0.35" strokeWidth="1" />
          <line x1="35" y1="32" x2="85" y2="32" stroke={stroke} strokeOpacity="0.7" strokeWidth="1.1" />
          <line x1="39" y1="43" x2="81" y2="43" stroke={stroke} strokeOpacity="0.7" strokeWidth="1.1" />
          <line x1="60" y1="21" x2="60" y2="32" stroke={stroke} strokeOpacity="0.7" strokeWidth="1.1" />
          <line x1="50" y1="32" x2="50" y2="43" stroke={stroke} strokeOpacity="0.7" strokeWidth="1.1" />
          <line x1="70" y1="32" x2="70" y2="43" stroke={stroke} strokeOpacity="0.7" strokeWidth="1.1" />
        </svg>
      )
    case "cloud":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <path d="M34 52 H85 A12.5 12.5 0 0 0 87 27.5 A18.5 18.5 0 0 0 50.5 21.5 A14.5 14.5 0 0 0 34 52 Z" fill={fill} stroke={stroke} strokeWidth="1.7" />
          <path d="M39 48 H81" stroke={accent} strokeOpacity="0.4" strokeWidth="1.2" strokeLinecap="round" />
          <text x="60" y="41" textAnchor="middle" fill={text} fontSize="10" fontWeight="600">
            {shortLabel}
          </text>
        </svg>
      )
    case "router":
    case "switch":
    case "device":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <ellipse cx="60" cy="45" rx="31" ry="12" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <path d="M29 33 V45 A31 12 0 0 0 91 45 V33" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <ellipse cx="60" cy="33" rx="31" ry="12" fill={fill} stroke={accent} strokeWidth="1.6" />
          <path d="M44 33 H76 M60 25.5 V40.5" stroke={accent} strokeWidth="1.6" strokeLinecap="round" />
          <polygon points="40,33 46,30.5 46,35.5" fill={accent} />
          <polygon points="80,33 74,30.5 74,35.5" fill={accent} />
        </svg>
      )
    case "laptop":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <rect x="29" y="13" width="62" height="35" rx="3" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <rect x="34" y="18" width="52" height="25" rx="1.5" fill={accent} fillOpacity="0.18" />
          <line x1="40" y1="26" x2="68" y2="26" stroke={accent} strokeOpacity="0.7" strokeWidth="1.5" strokeLinecap="round" />
          <line x1="40" y1="33" x2="58" y2="33" stroke={text} strokeOpacity="0.45" strokeWidth="1.3" strokeLinecap="round" />
          <polygon points="20,51 100,51 94,58 26,58" fill={fill} stroke={stroke} strokeWidth="1.5" />
        </svg>
      )
    case "furnace":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <defs>
            <linearGradient id={glowId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={stroke} stopOpacity="0.5" />
              <stop offset="100%" stopColor={fill} stopOpacity="0.95" />
            </linearGradient>
          </defs>
          <polygon points="35,12 85,12 92,46 77,58 43,58 28,46" fill={`url(#${glowId})`} stroke={stroke} strokeWidth="1.6" />
          <path d="M40 28 Q60 22 80 28 L76 42 H44 Z" fill={accent} fillOpacity="0.28" stroke={accent} strokeWidth="1" />
          <text x="60" y="53" textAnchor="middle" fill={text} fontSize="8.5" fontWeight="700">
            {shortLabel}
          </text>
        </svg>
      )
    case "caster":
    case "roller":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <rect x="22" y="16" width="76" height="40" rx="5" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <circle cx="44" cy="31" r="7" fill={accent} fillOpacity="0.28" stroke={accent} strokeWidth="1.3" />
          <circle cx="76" cy="31" r="7" fill={accent} fillOpacity="0.28" stroke={accent} strokeWidth="1.3" />
          <line x1="28" y1="40" x2="92" y2="40" stroke={stroke} strokeWidth="2" />
          <text x="60" y="52" textAnchor="middle" fill={text} fontSize="8.5" fontWeight="600">
            {shortLabel}
          </text>
        </svg>
      )
    case "radiator":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <rect x="20" y="15" width="80" height="42" rx="3.5" fill={fill} stroke={stroke} strokeWidth="1.6" />
          <line x1="24" y1="22" x2="96" y2="22" stroke={stroke} strokeOpacity="0.6" strokeWidth="1.2" />
          <line x1="24" y1="50" x2="96" y2="50" stroke={stroke} strokeOpacity="0.6" strokeWidth="1.2" />
          {[30, 40, 50, 60, 70, 80, 90].map((x) => (
            <rect key={x} x={x - 2.5} y="24" width="5" height="24" rx="1.2" fill={accent} fillOpacity="0.6" />
          ))}
        </svg>
      )
    case "bolt":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <rect x="24" y="14" width="72" height="44" rx="6" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <polygon points="64,19 47,38 59,38 55,54 74,34 61,34" fill={stroke} />
        </svg>
      )
    case "popup":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <rect x="14" y="11" width="92" height="50" rx="4" fill={fill} stroke={stroke} strokeWidth="1.5" />
          <rect x="14" y="11" width="92" height="13" rx="4" fill={stroke} fillOpacity="0.28" />
          <circle cx="98" cy="17.5" r="2.2" fill={accent} />
          <circle cx="91" cy="17.5" r="2.2" fill={text} fillOpacity="0.45" />
          <text x="60" y="44" textAnchor="middle" fill={text} fontSize="9.5" fontWeight="600">
            {shortLabel}
          </text>
        </svg>
      )
    case "tag":
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <polygon points="16,22 96,22 106,36 96,50 16,50" fill={fill} stroke={stroke} strokeWidth="1.6" />
          <circle cx="25" cy="36" r="3" fill={accent} />
          <text x="62" y="40" textAnchor="middle" fill={text} fontSize="10" fontWeight="600">
            {shortLabel}
          </text>
        </svg>
      )
    default:
      return (
        <svg viewBox="0 0 120 72" className="size-full" aria-hidden="true">
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor={fill} stopOpacity="1" />
              <stop offset="100%" stopColor="#081321" stopOpacity="1" />
            </linearGradient>
          </defs>
          <rect x="12" y="16" width="96" height="40" rx="5" fill={`url(#${gradId})`} stroke={stroke} strokeWidth="1.5" />
          <rect x="16" y="21" width="3.5" height="30" rx="1.75" fill={accent} />
          <text x="63" y="40" textAnchor="middle" fill={text} fontSize="10" fontWeight="600">
            {shortLabel}
          </text>
        </svg>
      )
  }
}

/** 鲸孪生 3D 场景预设缩略图（1:1 复刻山海鲸 3D > 鲸孪生 卡片视觉，含 3D空场景 天际线+浅灰网格地面）。 */
function WhaleTwinThumbSvg({ presetId }: { presetId: string }) {
  const uid = presetId.replace(/[^a-zA-Z0-9_-]/g, "-")
  if (presetId === "3d-whaletwin") {
    return (
      <svg
        viewBox="0 0 160 90"
        preserveAspectRatio="xMidYMid slice"
        className="size-full"
        data-whaletwin-thumb={presetId}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={`wt-sky-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#9ab9de" />
            <stop offset="68%" stopColor="#d7e5f4" />
            <stop offset="92%" stopColor="#ebf1f7" />
            <stop offset="100%" stopColor="#bfc4ca" />
          </linearGradient>
          <linearGradient id={`wt-gnd-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#b7b6b4" />
            <stop offset="18%" stopColor="#c4c0ba" />
            <stop offset="100%" stopColor="#b1ada7" />
          </linearGradient>
        </defs>
        <rect x="0" y="0" width="160" height="29" fill={`url(#wt-sky-${uid})`} />
        <rect x="0" y="28" width="160" height="62" fill={`url(#wt-gnd-${uid})`} />
        <line x1="0" y1="28" x2="160" y2="28" stroke="#9ea4ac" strokeWidth="0.7" strokeOpacity="0.65" />
        {/* 透视地面浅网格（对应 1000×1000 平面 UV 100×100） */}
        <g stroke="#99948e" strokeWidth="0.45" strokeOpacity="0.38">
          <line x1="0" y1="33" x2="160" y2="33" />
          <line x1="0" y1="39" x2="160" y2="39" />
          <line x1="0" y1="47" x2="160" y2="47" />
          <line x1="0" y1="57" x2="160" y2="57" />
          <line x1="0" y1="70" x2="160" y2="70" />
          <line x1="0" y1="85" x2="160" y2="85" />
          <line x1="80" y1="28" x2="-20" y2="90" />
          <line x1="80" y1="28" x2="18" y2="90" />
          <line x1="80" y1="28" x2="50" y2="90" />
          <line x1="80" y1="28" x2="80" y2="90" />
          <line x1="80" y1="28" x2="110" y2="90" />
          <line x1="80" y1="28" x2="142" y2="90" />
          <line x1="80" y1="28" x2="180" y2="90" />
        </g>
      </svg>
    )
  }

  switch (presetId) {
    case "3d-whaletwin-gis":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <defs>
            <linearGradient id={`wt-sky-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#86a8d2" />
              <stop offset="100%" stopColor="#d8e4f0" />
            </linearGradient>
            <linearGradient id={`wt-gnd-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#4f6146" />
              <stop offset="50%" stopColor="#6c7b53" />
              <stop offset="100%" stopColor="#48583d" />
            </linearGradient>
          </defs>
          <rect width="160" height="22" fill={`url(#wt-sky-${uid})`} />
          <ellipse cx="42" cy="12" rx="22" ry="4" fill="#ffffff" fillOpacity="0.55" />
          <ellipse cx="116" cy="10" rx="26" ry="4.5" fill="#ffffff" fillOpacity="0.5" />
          <rect y="22" width="160" height="68" fill={`url(#wt-gnd-${uid})`} />
          <polygon points="48,22 62,22 24,90 4,90" fill="#8f8978" fillOpacity="0.7" />
          <polygon points="94,22 102,22 138,90 122,90" fill="#9c9480" fillOpacity="0.65" />
          <polygon points="62,38 96,38 108,58 54,58" fill="#ab9b7a" fillOpacity="0.55" />
          <line x1="0" y1="42" x2="160" y2="46" stroke="#c8c0ad" strokeWidth="1.2" strokeOpacity="0.65" />
        </svg>
      )
    case "3d-whaletwin-realistic-map":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <rect width="160" height="90" fill="#171914" />
          <ellipse cx="80" cy="48" rx="48" ry="26" fill="none" stroke="#363d2d" strokeWidth="0.9" strokeDasharray="3 3" />
          <polygon points="46,42 62,24 88,27 112,20 120,36 106,56 84,66 56,58" fill="#324829" />
          <polygon points="46,38 62,20 88,23 112,16 120,32 106,52 84,62 56,54" fill="#63824c" stroke="#8aa86e" strokeWidth="0.8" />
        </svg>
      )
    case "3d-whaletwin-tech-map":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <rect width="160" height="90" fill="#091122" />
          <ellipse cx="80" cy="47" rx="44" ry="28" fill="none" stroke="#1e4b8a" strokeWidth="0.9" strokeDasharray="4 3" />
          <ellipse cx="80" cy="47" rx="34" ry="21" fill="#1658c7" fillOpacity="0.22" />
          <polygon points="52,44 65,26 88,24 108,32 104,54 82,66 58,58" fill="#1d6fe8" fillOpacity="0.85" stroke="#7cc4ff" strokeWidth="1.2" />
          <polyline points="62,42 76,36 90,44 98,36" fill="none" stroke="#bfe6ff" strokeWidth="0.9" strokeOpacity="0.85" />
        </svg>
      )
    case "3d-whaletwin-building-a":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <rect width="160" height="90" fill="#4c5b73" />
          <polygon points="46,24 114,22 132,62 28,64" fill="#42592f" stroke="#2c3a22" strokeWidth="1" />
          <polygon points="96,22 110,22 122,63 106,63" fill="#1b222c" />
          <rect x="58" y="29" width="16" height="9" transform="skewX(-14)" fill="#d8cfc2" />
          <rect x="80" y="28" width="18" height="10" transform="skewX(-14)" fill="#cfc5b6" />
          <rect x="64" y="42" width="22" height="10" transform="skewX(-14)" fill="#e2d9cc" />
        </svg>
      )
    case "3d-whaletwin-building-b":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <rect width="160" height="90" fill="#233248" />
          <polygon points="58,22 122,34 104,72 36,54" fill="#596e52" stroke="#cfd8e3" strokeWidth="1.5" />
          <rect x="60" y="16" width="9" height="22" fill="#cbd5e1" stroke="#64748b" strokeWidth="0.6" />
          <rect x="73" y="13" width="10" height="25" fill="#e2e8f0" stroke="#64748b" strokeWidth="0.6" />
          <rect x="90" y="24" width="14" height="14" fill="#94a3b8" />
        </svg>
      )
    case "3d-whaletwin-product":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <defs>
            <linearGradient id={`wt-bg-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#353d52" />
              <stop offset="100%" stopColor="#182032" />
            </linearGradient>
          </defs>
          <rect width="160" height="90" fill={`url(#wt-bg-${uid})`} />
          <ellipse cx="80" cy="60" rx="46" ry="15" fill="none" stroke="#5aa9e6" strokeWidth="1" strokeOpacity="0.6" />
          <ellipse cx="80" cy="60" rx="28" ry="9" fill="#38bdf8" fillOpacity="0.16" stroke="#7dd3fc" strokeWidth="1" />
          <rect x="73" y="25" width="14" height="33" rx="1" fill="#1e293b" stroke="#60a5fa" strokeWidth="0.9" />
          <line x1="76" y1="31" x2="84" y2="31" stroke="#38bdf8" strokeWidth="1.2" />
          <line x1="76" y1="36" x2="84" y2="36" stroke="#38bdf8" strokeWidth="1.2" />
        </svg>
      )
    case "3d-whaletwin-pipeline":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <rect width="160" height="90" fill="#182030" />
          <rect x="46" y="26" width="16" height="24" rx="1" fill="#94a3b8" />
          <rect x="68" y="30" width="18" height="22" rx="1" fill="#cbd5e1" />
          <rect x="96" y="36" width="14" height="18" rx="1" fill="#64748b" />
          <path d="M42 54 H76 V64 H114 V46" fill="none" stroke="#38bdf8" strokeWidth="2.2" strokeLinejoin="round" />
          <path d="M54 50 V60 H92 V42 H118" fill="none" stroke="#60a5fa" strokeWidth="1.5" strokeLinejoin="round" />
        </svg>
      )
    case "3d-whaletwin-city":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <rect width="160" height="90" fill="#071124" />
          <path d="M8 68 L62 34 L152 52 M24 84 L96 32 M54 28 L134 84" stroke="#22d3ee" strokeWidth="1.8" strokeOpacity="0.85" fill="none" />
          <rect x="44" y="34" width="10" height="18" fill="#1e3a8a" stroke="#60a5fa" strokeWidth="0.7" />
          <rect x="60" y="26" width="12" height="26" fill="#1d4ed8" stroke="#93c5fd" strokeWidth="0.8" />
          <rect x="78" y="30" width="11" height="22" fill="#1e40af" stroke="#60a5fa" strokeWidth="0.7" />
          <rect x="96" y="38" width="14" height="16" fill="#1e3a8a" stroke="#38bdf8" strokeWidth="0.7" />
        </svg>
      )
    case "3d-whaletwin-product-demo":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <defs>
            <linearGradient id={`wt-studio-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#9aa1ab" />
              <stop offset="45%" stopColor="#d5dae0" />
              <stop offset="100%" stopColor="#adb4be" />
            </linearGradient>
          </defs>
          <rect width="160" height="90" fill={`url(#wt-studio-${uid})`} />
          <ellipse cx="82" cy="64" rx="46" ry="11" fill="#7c8591" fillOpacity="0.45" />
          <path d="M50 58 L56 44 L72 38 L98 39 L112 48 L114 58 Z" fill="#f8fafc" stroke="#475569" strokeWidth="1" />
          <polygon points="62,45 73,40 94,41 102,47" fill="#1e293b" />
          <circle cx="64" cy="59" r="5.5" fill="#1e293b" stroke="#cbd5e1" strokeWidth="1.5" />
          <circle cx="101" cy="59" r="5.5" fill="#1e293b" stroke="#cbd5e1" strokeWidth="1.5" />
          <circle cx="64" cy="80" r="2.2" fill="#f8fafc" />
          <circle cx="72" cy="80" r="2.2" fill="#ef4444" />
          <circle cx="80" cy="80" r="2.2" fill="#3b82f6" />
          <circle cx="88" cy="80" r="2.2" fill="#eab308" />
          <circle cx="96" cy="80" r="2.2" fill="#22c55e" />
        </svg>
      )
    case "3d-whaletwin-cesium":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <defs>
            <linearGradient id={`wt-ces-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2c5aa8" />
              <stop offset="36%" stopColor="#a7c8f2" />
              <stop offset="40%" stopColor="#1b2b44" />
              <stop offset="100%" stopColor="#111c2d" />
            </linearGradient>
          </defs>
          <rect width="160" height="90" fill={`url(#wt-ces-${uid})`} />
          <polygon points="34,68 74,40 132,54 98,78" fill="#475569" />
          <rect x="64" y="28" width="5" height="28" fill="#f1f5f9" />
          <rect x="71" y="34" width="6" height="24" fill="#cbd5e1" />
          <rect x="79" y="31" width="6" height="26" fill="#e2e8f0" />
          <rect x="87" y="37" width="7" height="21" fill="#cbd5e1" />
          <rect x="56" y="39" width="6" height="18" fill="#cbd5e1" />
        </svg>
      )
    case "3d-whaletwin-oblique":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <rect width="160" height="90" fill="#6b6552" />
          <polygon points="0,18 160,10 160,90 0,90" fill="#5b5844" />
          <polygon points="44,20 118,20 136,84 24,84" fill="#7c725c" />
          <polygon points="75,28 85,28 89,58 71,58" fill="#a68a6d" stroke="#4a3c2f" strokeWidth="0.8" />
          <line x1="73" y1="36" x2="87" y2="36" stroke="#4a3c2f" strokeWidth="1" />
          <line x1="72" y1="44" x2="88" y2="44" stroke="#4a3c2f" strokeWidth="1" />
          <line x1="71" y1="52" x2="89" y2="52" stroke="#4a3c2f" strokeWidth="1" />
        </svg>
      )
    case "3d-whaletwin-reservoir":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <rect width="160" height="90" fill="#1c313a" />
          <polygon points="0,24 64,34 48,90 0,90" fill="#465c47" />
          <polygon points="96,30 160,20 160,90 110,90" fill="#4e644d" />
          <polygon points="56,34 104,32 112,90 48,90" fill="#1976a5" />
          <rect x="54" y="42" width="52" height="6" fill="#cbd5e1" />
        </svg>
      )
    case "3d-whaletwin-undersea":
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <defs>
            <linearGradient id={`wt-sea-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0c4a6e" />
              <stop offset="100%" stopColor="#082438" />
            </linearGradient>
          </defs>
          <rect width="160" height="90" fill={`url(#wt-sea-${uid})`} />
          <path d="M0 66 Q42 54 84 64 T160 60 L160 90 L0 90 Z" fill="#0f3752" />
          <circle cx="80" cy="48" r="10" fill="#38bdf8" fillOpacity="0.28" stroke="#7dd3fc" strokeWidth="1" />
        </svg>
      )
      default:
      return (
        <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-whaletwin-thumb={presetId} aria-hidden="true">
          <rect width="160" height="90" fill="#0d131f" />
          <polygon points="80,22 118,40 80,58 42,40" fill="#14b8a6" fillOpacity="0.18" stroke="#2dd4bf" strokeWidth="1" strokeDasharray="2 2" />
          <circle cx="68" cy="38" r="1.5" fill="#5eead4" />
          <circle cx="80" cy="32" r="1.5" fill="#5eead4" />
          <circle cx="92" cy="40" r="1.5" fill="#5eead4" />
          <circle cx="80" cy="46" r="1.5" fill="#5eead4" />
        </svg>
      )
  }
}

/** 媒体缩略图：160×90 径向微光深底 + 银灰金属渐变 7 款山海鲸实机质感立体矢量图标（移植 data-wind MediaThumb）。 */
function MediaThumbSvg({ kind }: { kind: string }) {
  const bgId = `media-bg-${kind}`
  const glowId = `media-glow-${kind}`
  const silverId = `media-silver-${kind}`
  const darkCut = "#12151a"
  const sideTone = "#68707c"

  const foldedDoc = <>
    <path d="M65 23 H88 L98 33 V64 A3 3 0 0 1 95 67 H65 A3 3 0 0 1 62 64 V26 A3 3 0 0 1 65 23 Z" fill={`url(#${silverId})`} />
    <path d="M88 23 V30 A3 3 0 0 0 91 33 H98 Z" fill={sideTone} />
  </>

  return <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice" className="size-full" data-media-thumb={kind} aria-hidden="true">
    <defs>
      <radialGradient id={bgId} cx="80" cy="45" r="78" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#1b1f26" />
        <stop offset="100%" stopColor="#07080a" />
      </radialGradient>
      <radialGradient id={glowId} cx="80" cy="46" r="34" gradientUnits="userSpaceOnUse">
        <stop offset="0%" stopColor="#9aa3af" stopOpacity="0.16" />
        <stop offset="100%" stopColor="#07080a" stopOpacity="0" />
      </radialGradient>
      <linearGradient id={silverId} x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stopColor="#f0f3f7" />
        <stop offset="100%" stopColor="#9aa3af" />
      </linearGradient>
    </defs>
    <rect width="160" height="90" fill={`url(#${bgId})`} />
    <ellipse cx="80" cy="48" rx="34" ry="24" fill={`url(#${glowId})`} />
    {kind === "image" && <g>
      {foldedDoc}
      <circle cx="73" cy="38" r="3.5" fill={darkCut} />
      <path d="M66 60 L74.5 47 L80.5 54 L85.5 48.5 L94 60 Z" fill={darkCut} />
    </g>}
    {kind === "video" && <g>
      <rect x="58" y="28" width="44" height="34" rx="4" fill={`url(#${silverId})`} />
      {[31.5, 39.2, 46.9, 54.6].map((y) => <g key={y} fill={darkCut}>
        <rect x="61.2" y={y} width="3.5" height="3.5" rx="0.8" />
        <rect x="95.3" y={y} width="3.5" height="3.5" rx="0.8" />
      </g>)}
      <rect x="67.5" y="31.5" width="25" height="27" rx="2" fill={darkCut} />
      <polygon points="76.5,38.5 86.8,45 76.5,51.5" fill={`url(#${silverId})`} />
    </g>}
    {kind === "monitor" && <g>
      <rect x="98" y="42" width="5.5" height="22" rx="2" fill={sideTone} />
      <path d="M81 46 L90 54 H98" fill="none" stroke={sideTone} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="90" cy="54" r="3.6" fill={`url(#${silverId})`} />
      <g transform="translate(77 39) rotate(-12)">
        <rect x="-22" y="-6.5" width="6" height="13" rx="1.5" fill={sideTone} />
        <circle cx="-22" cy="0" r="5.2" fill={sideTone} />
        <circle cx="-22" cy="0" r="3.1" fill={darkCut} />
        <path d="M-17 -8.5 H15 A3 3 0 0 1 18 -5.5 V6.5 A3 3 0 0 1 15 9.5 H-13 L-17 5.5 Z" fill={`url(#${silverId})`} />
        <path d="M-21 -10.5 H14 L17 -7.5 H-18 Z" fill="#f0f3f7" />
        <circle cx="11" cy="-2" r="1.5" fill={darkCut} />
      </g>
    </g>}
    {kind === "carousel" && <g>
      <rect x="54" y="32" width="10" height="26" rx="2" fill="#6b7280" opacity="0.78" />
      <rect x="96" y="32" width="10" height="26" rx="2" fill="#6b7280" opacity="0.78" />
      <rect x="67" y="28" width="26" height="34" rx="2.8" fill={`url(#${silverId})`} />
      <circle cx="75" cy="38" r="2.6" fill={darkCut} />
      <path d="M70.5 55 L76.8 45.5 L81.2 50.8 L84.8 47 L89.5 55 Z" fill={darkCut} />
    </g>}
    {kind === "carouselVideo" && <g>
      <rect x="52" y="34" width="9" height="22" rx="2" fill={sideTone} opacity="0.82" />
      <rect x="99" y="34" width="9" height="22" rx="2" fill={sideTone} opacity="0.82" />
      <rect x="64" y="31" width="32" height="28" rx="3" fill={`url(#${silverId})`} />
      {[67.5, 74.5, 81.5, 88.5].map((x) => <g key={x} fill={darkCut}>
        <rect x={x} y="33.5" width="3.2" height="2.6" rx="0.6" />
        <rect x={x} y="53.9" width="3.2" height="2.6" rx="0.6" />
      </g>)}
      <polygon points="77,39.8 85.8,45 77,50.2" fill={darkCut} />
    </g>}
    {kind === "pdf" && <g>
      {foldedDoc}
      <rect x="67" y="30" width="14" height="2.2" rx="1" fill={sideTone} opacity="0.75" />
      <rect x="67" y="35" width="20" height="2.2" rx="1" fill={sideTone} opacity="0.75" />
      <rect x="58" y="43" width="44" height="15" rx="3" fill={darkCut} stroke={sideTone} strokeWidth="1" />
      <text x="80" y="53.5" textAnchor="middle" fill="#f0f3f7" fontFamily="sans-serif" fontSize="9.5" fontWeight="800" letterSpacing="0.6">PDF</text>
    </g>}
    {kind === "audio" && <g>
      {foldedDoc}
      <path d="M76.2 38.5 L89.2 35.8 V39.8 L76.2 42.5 Z" fill={darkCut} />
      <rect x="76.2" y="38.5" width="2.2" height="15.5" fill={darkCut} />
      <rect x="87" y="35.8" width="2.2" height="15.5" fill={darkCut} />
      <ellipse cx="74" cy="54.2" rx="3.8" ry="2.8" transform="rotate(-18 74 54.2)" fill={darkCut} />
      <ellipse cx="84.8" cy="51.6" rx="3.8" ry="2.8" transform="rotate(-18 84.8 51.6)" fill={darkCut} />
    </g>}
  </svg>
}

type AssetCardItemProps = {
  asset: AssetTemplate
  is3DMode: boolean
  isDisabled: boolean
  isRenaming: boolean
  isSelected?: boolean
  batchMode?: boolean
  isChecked?: boolean
  renamingAssetDraft: string
  renameAssetInputRef: RefObject<HTMLInputElement | null>
  assetFolderRows: AssetFolderTreeRow[]
  onDragStartCard: (asset: AssetTemplate) => void
  onDragEndCard: () => void
  onSelectCard: (asset: AssetTemplate) => void
  onToggleCheckCard?: (assetId: string, checked: boolean) => void
  onDoubleClickCard: (asset: AssetTemplate, event: MouseEvent<HTMLButtonElement>) => void
  onChangeRenameDraft: (value: string) => void
  onCommitRename: (id: string) => void
  onCancelRename: () => void
  onStartRename: (asset: AssetTemplate) => void
  onOpenVersions?: (asset: AssetTemplate) => void
  onMoveFolder: (assetId: string, folderId: string | null) => void
  onDelete: (asset: AssetTemplate) => void
}

function AssetCardItem({
  asset,
  is3DMode,
  isDisabled,
  isRenaming,
  isSelected = false,
  batchMode = false,
  isChecked = false,
  renamingAssetDraft,
  renameAssetInputRef,
  assetFolderRows,
  onDragStartCard,
  onDragEndCard,
  onSelectCard,
  onToggleCheckCard,
  onDoubleClickCard,
  onChangeRenameDraft,
  onCommitRename,
  onCancelRename,
  onStartRename,
  onOpenVersions,
  onMoveFolder,
  onDelete,
}: AssetCardItemProps) {
  return (
    <div
      className={cn(
        "group/asset relative flex flex-col gap-1",
        is3DMode &&
          "cubist-detail rounded-[4px] p-2 transition-colors hover:bg-[var(--twin-menu-hover)]",
      )}
    >
      {batchMode && (
        <div className="absolute top-2.5 left-2.5 z-10">
          <Checkbox
            aria-label={`选择资产 ${asset.name}`}
            checked={isChecked}
            onCheckedChange={(checked) => onToggleCheckCard?.(asset.id, Boolean(checked))}
          />
        </div>
      )}
      <button
        type="button"
        disabled={isDisabled}
        draggable={!isDisabled}
        aria-pressed={isSelected}
        title={asset.description ?? asset.name}
        onDragStart={(event) => {
          if (isDisabled) {
            event.preventDefault()
            return
          }
          const token = `__asset__:${asset.id}`
          event.dataTransfer.setData("application/x-dt-preset", token)
          event.dataTransfer.setData("text/plain", token)
          event.dataTransfer.effectAllowed = "copy"
          onDragStartCard(asset)
        }}
        onDragEnd={onDragEndCard}
        onClick={() => onSelectCard(asset)}
        onDoubleClick={(event) => onDoubleClickCard(asset, event)}
        className="flex w-full flex-col items-center gap-1.5 text-center disabled:pointer-events-none disabled:opacity-50"
      >
        <div
          className={cn(
            "w-full overflow-hidden border transition-colors",
            is3DMode
              ? cn(
                  "h-[80px] rounded-[2px] bg-[var(--twin-menu-overlay-bg)]",
                  isSelected
                    ? "border-[var(--twin-menu-primary)] ring-1 ring-[var(--twin-menu-primary)]/45"
                    : "border-transparent group-hover/asset:border-[var(--twin-menu-primary-hover)]",
                )
              : cn(
                  "h-[86px] bg-[var(--thumb-card-bg)]",
                  isSelected
                    ? "border-primary ring-1 ring-primary/45"
                    : "border-[var(--thumb-card-border)] group-hover/asset:border-primary",
                ),
          )}
        >
          {asset.thumbnailUrl ? (
            <img
              src={asset.thumbnailUrl}
              alt=""
              loading="lazy"
              draggable={false}
              className="size-full object-contain"
            />
          ) : (
            <div className="flex size-full items-center justify-center text-muted-foreground">
              <Layers className="size-6 opacity-60" />
            </div>
          )}
        </div>
      </button>

      <div className="flex items-center justify-between gap-1 px-0.5">
        {isRenaming ? (
          <div className="flex flex-1 items-center gap-1">
            <Input
              ref={renameAssetInputRef}
              type="text"
              aria-label="资产名称"
              value={renamingAssetDraft}
              onChange={(e) => onChangeRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") onCommitRename(asset.id)
                else if (e.key === "Escape") {
                  e.stopPropagation()
                  onCancelRename()
                }
              }}
              className="h-5 min-w-0 flex-1 rounded-[2px] border-primary bg-card px-1 text-[11px]"
            />
            <button
              type="button"
              aria-label="确认重命名"
              onClick={() => onCommitRename(asset.id)}
              className="text-primary"
            >
              <Check className="size-3" />
            </button>
          </div>
        ) : (
          <>
            <span
              className={cn(
                "min-w-0 flex-1 truncate text-xs",
                is3DMode ? "text-center text-[var(--twin-menu-text)]" : "text-card-foreground",
              )}
            >
              {asset.name}
            </span>
            <div className="hidden shrink-0 items-center gap-1 group-hover/asset:flex">
              {assetFolderRows.length > 0 && (
                <Select
                  value={asset.folderId ?? "__unassigned__"}
                  onValueChange={(nextFolderId) =>
                    onMoveFolder(
                      asset.id,
                      nextFolderId === "__unassigned__" ? null : nextFolderId,
                    )
                  }
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={`移动 ${asset.name} 到文件夹`}
                    className="h-5 max-w-[72px] rounded-[2px] border border-border bg-card px-1 text-[10px] text-foreground data-[size=sm]:h-5"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__unassigned__" className="text-xs">
                      未分组
                    </SelectItem>
                    {assetFolderRows.map((row) => (
                      <SelectItem key={row.folder.id} value={row.folder.id} className="text-xs">
                        {row.pathLabel}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
              {onOpenVersions && (
                <button
                  type="button"
                  aria-label={`版本历史 ${asset.name}`}
                  title="版本历史"
                  onClick={() => onOpenVersions(asset)}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <History className="size-3" />
                </button>
              )}
              <button
                type="button"
                aria-label={`重命名 ${asset.name}`}
                onClick={() => onStartRename(asset)}
                className="text-muted-foreground hover:text-foreground"
              >
                <Pencil className="size-3" />
              </button>
              <button
                type="button"
                aria-label={`删除 ${asset.name}`}
                onClick={() => onDelete(asset)}
                className="text-muted-foreground hover:text-destructive"
              >
                <Trash2 className="size-3" />
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

export function ComponentRail({
  mode = "2d",
  disabled = false,
  atCapacity = false,
  hasSelectedLayer = false,
  assetRefreshKey = 0,
  onAddPreset,
  onAddKit,
  onAddAssetTemplate,
  onSaveSelectedToAssetLibrary,
  onImportModel,
  onImportModelFiles,
  onOpenAiModelGenerate,
  customAiPresets,
  onImportMap3dGeoJson,
  onImportGis,
  onNotify,
  onDragPresetStart,
  onDragKitStart,
  onDragPresetEnd,
  onDrawerOpenChange,
  className,
  editingMap2dId = null,
  liveMap2dCameraCenter = null,
  onCommitMap2dConfig,
  onSelectMap2dTool,
  onSelectMap2dMilitaryKind,
  onSelectMap2dTarget,
  onOpenMap2dImageryImport,
}: ComponentRailProps) {
  const is3DMode = mode === "3d"
  const [activeCategory, setActiveCategory] = useState<string | null>(null)

  useEffect(() => {
    onDrawerOpenChange?.(activeCategory !== null)
    return () => {
      onDrawerOpenChange?.(false)
    }
  }, [activeCategory, onDrawerOpenChange])
  const [themeTab, setThemeTab] = useState<ComponentPresetTheme>("dark")
  const [subCategory, setSubCategory] = useState<string>("全部")
  const [tertiaryTag, setTertiaryTag] = useState<string>("全部")
  const lastSubCategoryByCategoryRef = useRef<Record<string, string>>({})
  const [kitFamilyId, setKitFamilyId] = useState<string>(() => defaultKitFamilyId())
  const [kitCategory, setKitCategory] = useState<string>("全部")
  const [loadingKitId, setLoadingKitId] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [detached, setDetached] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const [isPresetDragging, setIsPresetDragging] = useState(false)
  const [floatPos, setFloatPos] = useState<{ left: number; top: number }>({ left: 0, top: 36 })
  const [anchor, setAnchor] = useState<{
    left: number
    top: number
    maxWidth: number
    maxHeight: number
    viewportWidth: number
    viewportHeight: number
  }>({
    left: 166,
    top: 36,
    maxWidth: 740,
    maxHeight: 632,
    viewportWidth: 1920,
    viewportHeight: 874,
  })

  // 资产库状态
  const [assetFolders, setAssetFolders] = useState<AssetFolder[]>([])
  const [assetTemplates, setAssetTemplates] = useState<AssetTemplate[]>([])
  const [trashFolders, setTrashFolders] = useState<AssetFolder[]>([])
  const [trashTemplates, setTrashTemplates] = useState<AssetTemplate[]>([])
  const [assetSubView, setAssetSubView] = useState<"active" | "trash">("active")
  const [expandedFolderIds, setExpandedFolderIds] = useState<Set<string>>(() => new Set())
  const [batchMode, setBatchMode] = useState(false)
  const [checkedAssetIds, setCheckedAssetIds] = useState<Set<string>>(() => new Set())
  const [assetUploading, setAssetUploading] = useState<{ label: string; percent: number } | null>(null)
  const [assetConfirm, setAssetConfirm] = useState<
    | { kind: "delete-asset"; asset: AssetTemplate }
    | { kind: "delete-folder"; folder: AssetFolder; descendantCount: number }
    | { kind: "batch-delete"; ids: string[] }
    | { kind: "purge-asset"; id: string; name: string }
    | { kind: "purge-folder"; id: string; name: string }
    | { kind: "empty-trash" }
    | null
  >(null)
  const assetUploadInputRef = useRef<HTMLInputElement | null>(null)
  const [assetLoading, setAssetLoading] = useState(false)
  const [assetError, setAssetError] = useState("")
  const [selectedFolderId, setSelectedFolderId] = useState<"all" | "root" | string>("all")
  const [creatingFolder, setCreatingFolder] = useState(false)
  const [newFolderName, setNewFolderName] = useState("")
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null)
  const [renamingFolderDraft, setRenamingFolderDraft] = useState("")
  const [renamingAssetId, setRenamingAssetId] = useState<string | null>(null)
  const [renamingAssetDraft, setRenamingAssetDraft] = useState("")
  const [recentlyAddedId, setRecentlyAddedId] = useState<string | null>(null)
  const [hoveredPreset, setHoveredPreset] = useState<Twin3DPreset | null>(null)
  const [selectedCardId, setSelectedCardId] = useState<string | null>(null)
  const [importDropHover, setImportDropHover] = useState(false)
  const recentAddedTimerRef = useRef<number | null>(null)
  const lastAddedTriggerRef = useRef<{ id: string; atMs: number } | null>(null)

  const isSuitePane = !is3DMode && activeCategory === "suite" && themeTab !== "asset"
  const basePopupWidth = is3DMode ? 740 : isSuitePane ? 686 : 716

  const railRef = useRef<HTMLElement | null>(null)
  const popupRef = useRef<HTMLElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const renameFolderInputRef = useRef<HTMLInputElement | null>(null)
  const renameAssetInputRef = useRef<HTMLInputElement | null>(null)
  const focusSearchOnOpen = useRef(false)
  const anchorTopRef = useRef(36)
  const dragHiddenRafRef = useRef<number | null>(null)
  const dragStateRef = useRef<{
    pointerId: number
    offsetX: number
    offsetY: number
    width: number
  } | null>(null)

  const loadAssetLibrary = useCallback(async () => {
    setAssetLoading(true)
    setAssetError("")
    try {
      const [folders, templates, trash] = await Promise.all([
        assetFoldersApi.list(),
        assetTemplatesApi.list(),
        assetTrashApi.list(),
      ])
      setAssetFolders(folders)
      setAssetTemplates(templates)
      setTrashFolders(trash.folders)
      setTrashTemplates(trash.templates)
      setExpandedFolderIds((prev) => (prev.size > 0 ? prev : new Set(folders.map((f) => f.id))))
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "加载资产库失败")
    } finally {
      setAssetLoading(false)
    }
  }, [])

  const [authRefreshNonce, setAuthRefreshNonce] = useState(0)
  const [confirmRefsState, setConfirmRefsState] = useState<{
    key: string
    loading: boolean
    data?: AssetReferencesWireResult
    error?: string
  } | null>(null)
  const [versionDialog, setVersionDialog] = useState<{
    asset: AssetTemplate
    loading: boolean
    items: AssetVersionWireItem[]
    error?: string
  } | null>(null)

  useEffect(() => subscribeAuthChanged(() => setAuthRefreshNonce((n) => n + 1)), [])

  useEffect(() => {
    if (
      !assetConfirm ||
      (assetConfirm.kind !== "delete-asset" &&
        assetConfirm.kind !== "purge-asset" &&
        assetConfirm.kind !== "delete-folder" &&
        assetConfirm.kind !== "purge-folder")
    ) {
      return
    }
    const targetId =
      assetConfirm.kind === "delete-asset"
        ? assetConfirm.asset.id
        : assetConfirm.kind === "delete-folder"
          ? assetConfirm.folder.id
          : assetConfirm.id
    const isFolder =
      assetConfirm.kind === "delete-folder" || assetConfirm.kind === "purge-folder"
    const key = `${assetConfirm.kind}:${targetId}`
    let cancelled = false
    const req = isFolder
      ? assetReferencesApi.folder(targetId)
      : assetReferencesApi.template(targetId)
    req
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
  }, [assetConfirm])

  function openAssetVersionDialog(asset: AssetTemplate) {
    setVersionDialog({ asset, loading: true, items: [] })
    assetVersionsApi
      .list(asset.id)
      .then((items) => {
        setVersionDialog((prev) =>
          prev?.asset.id === asset.id ? { asset, loading: false, items } : prev,
        )
      })
      .catch((cause) => {
        setVersionDialog((prev) =>
          prev?.asset.id === asset.id
            ? {
                asset,
                loading: false,
                items: [],
                error: cause instanceof Error ? cause.message : "加载版本历史失败",
              }
            : prev,
        )
      })
  }

  async function handleRestoreAssetVersion(asset: AssetTemplate, ver: AssetVersionWireItem) {
    try {
      const updated = await assetVersionsApi.restore(asset.id, ver.id)
      setAssetTemplates((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))
      onNotify?.(`已将「${updated.name}」回滚至 v${ver.versionNumber}`)
      openAssetVersionDialog(updated)
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "回滚版本失败")
    }
  }

  useEffect(() => {
    if (activeCategory === null || themeTab !== "asset") return
    let cancelled = false
    Promise.all([assetFoldersApi.list(), assetTemplatesApi.list(), assetTrashApi.list()])
      .then(([folders, templates, trash]) => {
        if (cancelled) return
        setAssetFolders(folders)
        setAssetTemplates(templates)
        setTrashFolders(trash.folders)
        setTrashTemplates(trash.templates)
        setExpandedFolderIds((prev) => (prev.size > 0 ? prev : new Set(folders.map((f) => f.id))))
        setAssetError("")
        setAssetLoading(false)
      })
      .catch((cause) => {
        if (cancelled) return
        setAssetError(cause instanceof Error ? cause.message : "加载资产库失败")
        setAssetLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeCategory, themeTab, assetRefreshKey, authRefreshNonce])

  useEffect(() => {
    function handleOpenSearch() {
      focusSearchOnOpen.current = true
      setSubCategory("全部")
      setTertiaryTag("全部")
      setActiveCategory("all")
      window.requestAnimationFrame(() => {
        searchInputRef.current?.focus()
        searchInputRef.current?.select()
      })
    }
    window.addEventListener("dt:open-component-search", handleOpenSearch)
    return () => window.removeEventListener("dt:open-component-search", handleOpenSearch)
  }, [])

  const closePopup = useCallback(() => {
    if (dragHiddenRafRef.current !== null) {
      window.cancelAnimationFrame(dragHiddenRafRef.current)
      dragHiddenRafRef.current = null
    }
    dragStateRef.current = null
    setIsDragging(false)
    setIsPresetDragging(false)
    setHoveredPreset(null)
    setSelectedCardId(null)
    setImportDropHover(false)
    setActiveCategory(null)
    setDetached(false)
  }, [])

  const finishPresetDrag = useCallback(() => {
    if (dragHiddenRafRef.current !== null) {
      window.cancelAnimationFrame(dragHiddenRafRef.current)
      dragHiddenRafRef.current = null
    }
    setIsPresetDragging(false)
    if (!detached) {
      closePopup()
    }
    onDragPresetEnd?.()
  }, [detached, closePopup, onDragPresetEnd])

  useEffect(() => {
    if (!isPresetDragging) return
    window.addEventListener("dragend", finishPresetDrag)
    return () => window.removeEventListener("dragend", finishPresetDrag)
  }, [isPresetDragging, finishPresetDrag])

  const syncAnchor = useCallback(() => {
    const rail = railRef.current
    if (!rail) return
    const rect = rail.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const minTop = Math.round(rect.top)
    anchorTopRef.current = minTop
    const nextMaxWidth = Math.max(320, Math.round(viewportWidth - rect.left - 16))
    const nextMaxHeight = Math.max(260, Math.round(viewportHeight - minTop - 44))
    setAnchor({
      left: Math.round(rect.left),
      top: minTop,
      maxWidth: nextMaxWidth,
      maxHeight: nextMaxHeight,
      viewportWidth,
      viewportHeight,
    })
    setFloatPos((current) => {
      const width = Math.min(basePopupWidth, viewportWidth)
      return {
        left: clamp(current.left, 0, Math.max(0, viewportWidth - width)),
        top: clamp(current.top, minTop, Math.max(minTop, viewportHeight - 48)),
      }
    })
  }, [basePopupWidth])

  useLayoutEffect(() => {
    if (activeCategory === null) return
    syncAnchor()
  }, [activeCategory, detached, syncAnchor])

  useEffect(() => {
    if (activeCategory === null) return
    const rail = railRef.current
    const observer = rail ? new ResizeObserver(syncAnchor) : null
    if (rail && observer) observer.observe(rail)
    window.addEventListener("resize", syncAnchor)
    return () => {
      observer?.disconnect()
      window.removeEventListener("resize", syncAnchor)
    }
  }, [activeCategory, syncAnchor])

  useEffect(() => {
    if (activeCategory !== null && focusSearchOnOpen.current) {
      focusSearchOnOpen.current = false
      searchInputRef.current?.focus()
    }
  }, [activeCategory])

  useEffect(() => {
    if (activeCategory === null) return
    function handleKeyDown(event: KeyboardEvent) {
      handleComponentRailEscapeKeyDown(event, closePopup)
    }
    function handlePointerDown(event: PointerEvent) {
      if (detached) return
      const target = event.target as Node | null
      if (!target) return
      if (popupRef.current?.contains(target) || railRef.current?.contains(target)) {
        return
      }
      closePopup()
    }
    window.addEventListener("keydown", handleKeyDown, true)
    window.addEventListener("pointerdown", handlePointerDown)
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true)
      window.removeEventListener("pointerdown", handlePointerDown)
    }
  }, [activeCategory, detached, closePopup])

  useEffect(() => {
    if (!detached) {
      dragStateRef.current = null
      return
    }
    function handlePointerMove(event: PointerEvent) {
      const drag = dragStateRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      const minTop = anchorTopRef.current
      setFloatPos({
        left: clamp(event.clientX - drag.offsetX, 0, Math.max(0, window.innerWidth - drag.width)),
        top: clamp(event.clientY - drag.offsetY, minTop, Math.max(minTop, window.innerHeight - 48)),
      })
    }
    function handlePointerUp(event: PointerEvent) {
      const drag = dragStateRef.current
      if (!drag || drag.pointerId !== event.pointerId) return
      dragStateRef.current = null
      setIsDragging(false)
    }
    window.addEventListener("pointermove", handlePointerMove)
    window.addEventListener("pointerup", handlePointerUp)
    window.addEventListener("pointercancel", handlePointerUp)
    return () => {
      window.removeEventListener("pointermove", handlePointerMove)
      window.removeEventListener("pointerup", handlePointerUp)
      window.removeEventListener("pointercancel", handlePointerUp)
    }
  }, [detached])

  const popupWidth = detached
    ? Math.min(basePopupWidth, anchor.viewportWidth)
    : Math.min(basePopupWidth, anchor.maxWidth)
  const targetPopupHeight = is3DMode ? 632 : 631
  const popupHeight = detached
    ? Math.min(targetPopupHeight, Math.max(360, anchor.viewportHeight - anchor.top - 44))
    : Math.min(targetPopupHeight, anchor.maxHeight)

  function handleSearchToggle() {
    if (activeCategory !== null) {
      focusSearchOnOpen.current = true
      searchInputRef.current?.focus()
      return
    }
    focusSearchOnOpen.current = true
    setSubCategory("全部")
    setTertiaryTag("全部")
    setActiveCategory("all")
  }

  function defaultSubCategoryFor(categoryId: string | null): string {
    return defaultTwin3DSubCategoryFor(categoryId, is3DMode)
  }

  function handleCategoryClick(categoryId: string) {
    if (activeCategory && isStickyTwin3DCategory(activeCategory, is3DMode) && subCategory !== "全部") {
      lastSubCategoryByCategoryRef.current[activeCategory] = subCategory
    }
    if (!(categoryId === activeCategory && isStickyTwin3DCategory(categoryId, is3DMode))) {
      const remembered = isStickyTwin3DCategory(categoryId, is3DMode)
        ? lastSubCategoryByCategoryRef.current[categoryId]
        : undefined
      setSubCategory(remembered ?? defaultSubCategoryFor(categoryId))
      setTertiaryTag("全部")
    }
    setKitCategory("全部")
    setHoveredPreset(null)
    setSelectedCardId(null)
    setImportDropHover(false)
    if (activeCategory === null && themeTab === "asset") {
      setAssetLoading(true)
    }
    setActiveCategory(categoryId)
  }

  function handleThemeTabChange(nextTheme: ComponentPresetTheme) {
    setThemeTab(nextTheme)
    setSubCategory(defaultSubCategoryFor(activeCategory))
    setTertiaryTag("全部")
    setHoveredPreset(null)
    setSelectedCardId(null)
    setImportDropHover(false)
    if (nextTheme === "asset") {
      setAssetLoading(true)
    } else if (nextTheme === "dark" || nextTheme === "light") {
      setKitFamilyId(defaultKitFamilyId())
      setKitCategory("全部")
    }
  }

  function handleResetFilters() {
    setQuery("")
    const defaultSub = defaultSubCategoryFor(activeCategory)
    if (activeCategory) {
      lastSubCategoryByCategoryRef.current[activeCategory] = defaultSub
    }
    setSubCategory(defaultSub)
    setTertiaryTag("全部")
    setHoveredPreset(null)
    setSelectedCardId(null)
    setImportDropHover(false)
    setKitFamilyId(defaultKitFamilyId())
    setKitCategory("全部")
    if (themeTab === "asset") {
      void loadAssetLibrary()
    }
  }

  function handleTwin3DAddAction(action: Twin3DAddAction) {
    if (disabled || atCapacity) return
    const addById = (presetId: string) => {
      const target = TWIN_3D_PRESETS.find((item) => item.id === presetId)
      if (!target) return
      onAddPreset(target, themeTab)
      if (!detached) closePopup()
    }
    switch (action.actionKind) {
      case "import-model":
        if (!detached) closePopup()
        onImportModel?.()
        return
      case "import-map3d-geojson":
        if (!detached) closePopup()
        if (onImportMap3dGeoJson) {
          onImportMap3dGeoJson()
        } else {
          addById("3d-map-01")
        }
        return
      case "ai-generate":
        if (onOpenAiModelGenerate) {
          if (!detached) closePopup()
          onOpenAiModelGenerate()
        } else {
          onNotify?.("请进入 3D 场景编辑后打开 AI 生成模型弹窗")
        }
        return
      case "import-gis-imagery":
        if (onImportGis) {
          if (!detached) closePopup()
          onImportGis("imagery")
        } else {
          addById("3d-gis-url-template")
        }
        return
      case "import-gis-terrain":
        if (onImportGis) {
          if (!detached) closePopup()
          onImportGis("terrain")
        } else {
          addById("3d-gis-terrain-cesium")
        }
        return
      case "import-gis-3dtiles":
        if (onImportGis) {
          if (!detached) closePopup()
          onImportGis("tiles3d")
        } else {
          addById("3d-gis-tiles3d")
        }
        return
      case "import-gis-vector":
        if (onImportGis) {
          if (!detached) closePopup()
          onImportGis("vector")
        } else {
          addById("3d-gis-vector")
        }
        return
    }
  }

  function handleToggleDetach() {
    dragStateRef.current = null
    setIsDragging(false)
    if (detached) {
      setDetached(false)
      return
    }
    anchorTopRef.current = anchor.top
    setFloatPos({
      left: 0,
      top: anchor.top,
    })
    setDetached(true)
  }

  function handleHeaderPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!detached || event.button !== 0) return
    const target = event.target as HTMLElement | null
    if (target?.closest('input, button, [role="tab"], [data-no-drag]')) {
      return
    }
    const popupRect = popupRef.current?.getBoundingClientRect()
    const currentLeft = popupRect ? popupRect.left : floatPos.left
    const currentTop = popupRect ? popupRect.top : floatPos.top
    dragStateRef.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX - currentLeft,
      offsetY: event.clientY - currentTop,
      width: popupRect ? popupRect.width : popupWidth,
    }
    setIsDragging(true)
  }

  function handlePresetAdd(preset: ComponentPreset, event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (disabled || atCapacity) return
    const now = currentAddTimestampMs()
    if (shouldGuardDuplicatePresetAdd(lastAddedTriggerRef.current, preset.id, now)) {
      return
    }
    lastAddedTriggerRef.current = { id: preset.id, atMs: now }
    recordRecentAndFlash(preset)
    onAddPreset(preset, themeTab, event.shiftKey ? { continuousPlacement: true } : undefined)
    if (!detached && !event.shiftKey) {
      closePopup()
    }
  }

  async function handleKitAdd(entry: KitCatalogEntry, event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (disabled || atCapacity || loadingKitId !== null || !onAddKit) return
    const now = currentAddTimestampMs()
    if (shouldGuardDuplicatePresetAdd(lastAddedTriggerRef.current, `kit:${entry.id}`, now)) {
      return
    }
    lastAddedTriggerRef.current = { id: `kit:${entry.id}`, atMs: now }
    const keepOpen = detached || event.shiftKey
    setLoadingKitId(entry.id)
    try {
      await onAddKit(entry)
      if (!keepOpen) {
        closePopup()
      }
    } finally {
      setLoadingKitId((current) => (current === entry.id ? null : current))
    }
  }

  function handleAssetAdd(asset: AssetTemplate, event: MouseEvent<HTMLButtonElement>) {
    event.stopPropagation()
    if (disabled || atCapacity || !onAddAssetTemplate) return
    const now = currentAddTimestampMs()
    if (shouldGuardDuplicatePresetAdd(lastAddedTriggerRef.current, `asset:${asset.id}`, now)) {
      return
    }
    lastAddedTriggerRef.current = { id: `asset:${asset.id}`, atMs: now }
    onAddAssetTemplate(asset)
    if (!detached && !event.shiftKey) {
      closePopup()
    }
  }

  async function handleCreateFolder() {
    const trimmed = newFolderName.trim()
    if (!trimmed) return
    try {
      const parentId =
        selectedFolderId !== "all" && selectedFolderId !== "root" ? selectedFolderId : null
      const created = await assetFoldersApi.create({ name: trimmed, parentId })
      setAssetFolders((prev) => [...prev, created])
      if (parentId) setExpandedFolderIds((prev) => new Set(prev).add(parentId))
      setNewFolderName("")
      setCreatingFolder(false)
      setSelectedFolderId(created.id)
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "创建文件夹失败")
    }
  }

  async function handleRenameFolder(id: string) {
    const trimmed = renamingFolderDraft.trim()
    setRenamingFolderId(null)
    if (!trimmed) return
    try {
      const updated = await assetFoldersApi.update(id, { name: trimmed })
      setAssetFolders((prev) => prev.map((f) => (f.id === id ? updated : f)))
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "重命名文件夹失败")
    }
  }

  async function handleDeleteFolder(id: string) {
    try {
      await assetFoldersApi.remove(id)
      const removedIds = collectDescendantFolderIds(assetFolders, id)
      const nowIso = new Date().toISOString()
      const removedFolders = assetFolders.filter((f) => removedIds.has(f.id))
      const removedTemplates = assetTemplates.filter(
        (t) => t.folderId !== null && removedIds.has(t.folderId),
      )
      setAssetFolders((prev) => prev.filter((f) => !removedIds.has(f.id)))
      setAssetTemplates((prev) =>
        prev.filter((t) => t.folderId === null || !removedIds.has(t.folderId)),
      )
      setTrashFolders((prev) => [
        ...removedFolders.map((f) => ({ ...f, deletedAt: nowIso })),
        ...prev,
      ])
      setTrashTemplates((prev) => [
        ...removedTemplates.map((t) => ({ ...t, deletedAt: nowIso })),
        ...prev,
      ])
      if (removedIds.has(selectedFolderId)) setSelectedFolderId("all")
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "删除文件夹失败")
    }
  }

  async function handleRenameAsset(id: string) {
    const trimmed = renamingAssetDraft.trim()
    setRenamingAssetId(null)
    if (!trimmed) return
    try {
      const updated = await assetTemplatesApi.update(id, { name: trimmed })
      setAssetTemplates((prev) => prev.map((a) => (a.id === id ? updated : a)))
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "重命名资产失败")
    }
  }

  async function handleMoveAssetFolder(assetId: string, folderId: string | null) {
    try {
      const updated = await assetTemplatesApi.update(assetId, { folderId })
      setAssetTemplates((prev) => prev.map((a) => (a.id === assetId ? updated : a)))
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "移动资产失败")
    }
  }

  async function handleDeleteAsset(id: string) {
    try {
      await assetTemplatesApi.remove(id)
      const removed = assetTemplates.find((a) => a.id === id)
      setAssetTemplates((prev) => prev.filter((a) => a.id !== id))
      setCheckedAssetIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      if (removed) {
        setTrashTemplates((prev) => [{ ...removed, deletedAt: new Date().toISOString() }, ...prev])
      }
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "删除资产失败")
    }
  }

  function requestDeleteAsset(asset: AssetTemplate) {
    if (!loadWorkspaceSettings().deleteConfirm) {
      void handleDeleteAsset(asset.id)
      return
    }
    setAssetConfirm({ kind: "delete-asset", asset })
  }

  function requestDeleteFolder(folder: AssetFolder) {
    const ids = collectDescendantFolderIds(assetFolders, folder.id)
    const descendantCount = assetTemplates.filter(
      (t) => t.folderId !== null && ids.has(t.folderId),
    ).length
    setAssetConfirm({ kind: "delete-folder", folder, descendantCount })
  }

  async function handleAssetUploadFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList)
    if (files.length === 0) return
    setAssetError("")
    const targetFolder =
      selectedFolderId !== "all" && selectedFolderId !== "root" ? selectedFolderId : null
    try {
      const created: AssetTemplate[] = []
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i]!
        const prepared = await prepareAssetFileForUpload(file)
        if (prepared.warnings.length > 0) {
          onNotify?.(`${file.name}: ${prepared.warnings[0]}`)
        }
        setAssetUploading({ label: `${prepared.fileName} (${i + 1}/${files.length})`, percent: 0 })
        const uploaded = await projectsApi.uploadAsset(prepared.blob, prepared.fileName, {
          onProgress: (p) => {
            setAssetUploading({
              label: `${prepared.fileName} (${i + 1}/${files.length})`,
              percent: p.percent,
            })
          },
        })
        const tpl = await assetTemplatesApi.create(
          buildUploadedAssetTemplateInput(prepared.templateFile, uploaded.url, targetFolder),
        )
        created.push(tpl)
      }
      setAssetTemplates((prev) => [...created, ...prev])
      onNotify?.(`已上传 ${created.length} 项资产到资产库`)
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "上传资产失败")
    } finally {
      setAssetUploading(null)
      if (assetUploadInputRef.current) assetUploadInputRef.current.value = ""
    }
  }

  async function handleBatchMoveAssets(folderId: string | null) {
    const ids = [...checkedAssetIds]
    if (ids.length === 0) return
    try {
      const updatedList = await Promise.all(ids.map((id) => assetTemplatesApi.update(id, { folderId })))
      const byId = new Map(updatedList.map((u) => [u.id, u]))
      setAssetTemplates((prev) => prev.map((a) => byId.get(a.id) ?? a))
      setCheckedAssetIds(new Set())
      onNotify?.(`已批量移动 ${ids.length} 项资产`)
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "批量移动资产失败")
    }
  }

  async function executeAssetConfirm() {
    const pending = assetConfirm
    setAssetConfirm(null)
    if (!pending) return
    try {
      if (pending.kind === "delete-asset") {
        await handleDeleteAsset(pending.asset.id)
      } else if (pending.kind === "delete-folder") {
        await handleDeleteFolder(pending.folder.id)
      } else if (pending.kind === "batch-delete") {
        await Promise.all(pending.ids.map((id) => assetTemplatesApi.remove(id)))
        const idSet = new Set(pending.ids)
        const nowIso = new Date().toISOString()
        const moved = assetTemplates.filter((a) => idSet.has(a.id))
        setAssetTemplates((prev) => prev.filter((a) => !idSet.has(a.id)))
        setTrashTemplates((prev) => [...moved.map((t) => ({ ...t, deletedAt: nowIso })), ...prev])
        setCheckedAssetIds(new Set())
      } else if (pending.kind === "purge-asset") {
        await assetTrashApi.purgeTemplate(pending.id)
        setTrashTemplates((prev) => prev.filter((a) => a.id !== pending.id))
      } else if (pending.kind === "purge-folder") {
        await assetTrashApi.purgeFolder(pending.id)
        const removedIds = collectDescendantFolderIds(trashFolders, pending.id)
        setTrashFolders((prev) => prev.filter((f) => !removedIds.has(f.id)))
        setTrashTemplates((prev) =>
          prev.filter((t) => t.folderId === null || !removedIds.has(t.folderId)),
        )
      } else if (pending.kind === "empty-trash") {
        await assetTrashApi.emptyTrash()
        setTrashFolders([])
        setTrashTemplates([])
      }
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "资产操作失败")
    }
  }

  async function handleRestoreTrashAsset(id: string) {
    try {
      const restored = await assetTrashApi.restoreTemplate(id)
      setTrashTemplates((prev) => prev.filter((t) => t.id !== id))
      setAssetTemplates((prev) => [restored, ...prev])
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "恢复资产失败")
    }
  }

  async function handleRestoreTrashFolder(id: string) {
    try {
      await assetTrashApi.restoreFolder(id)
      await loadAssetLibrary()
    } catch (cause) {
      setAssetError(cause instanceof Error ? cause.message : "恢复文件夹失败")
    }
  }

  const normalizedQuery = query.trim().toLocaleLowerCase()
  const activeCategories = is3DMode ? TWIN_3D_CATEGORIES : COMPONENT_CATEGORIES

  const subCategories = is3DMode
    ? (() => {
        const subs = Array.from(
          new Set(
            TWIN_3D_PRESETS.filter(
              (preset) => !activeCategory || activeCategory === "all" || preset.twinCategory === activeCategory
            )
              .map((preset) => preset.subCategory)
              .filter((s): s is string => Boolean(s))
          )
        )
        return ["全部", ...subs]
      })()
    : activeCategory === "chart"
      ? [
          "全部",
          ...(themeTab === "light" ? LIGHT_CHART_SUBCATEGORIES : COMPONENT_SUBCATEGORIES.chart),
        ]
      : activeCategory === "text"
        ? [
            "全部",
            ...(themeTab === "light" ? LIGHT_TEXT_SUBCATEGORIES : COMPONENT_SUBCATEGORIES.text),
          ]
        : activeCategory && activeCategory !== "all" && activeCategory in COMPONENT_SUBCATEGORIES
          ? ["全部", ...COMPONENT_SUBCATEGORIES[activeCategory as Exclude<ComponentCategoryId, "all">]]
          : ["全部"]

  const twin3DSecondaryCategories = useMemo(
    () => (is3DMode ? getTwin3DSecondaryCategories(activeCategory) : []),
    [is3DMode, activeCategory],
  )

  const activeTwin3DSecondary = useMemo(
    () =>
      is3DMode && subCategory !== "全部"
        ? twin3DSecondaryCategories.find((item) => item.id === subCategory) ?? null
        : null,
    [is3DMode, subCategory, twin3DSecondaryCategories],
  )

  const activeTwin3DTertiaryTags = useMemo(
    () =>
      is3DMode && subCategory !== "全部"
        ? getTwin3DTertiaryTags(activeCategory, subCategory)
        : [],
    [is3DMode, activeCategory, subCategory],
  )

  const assetFolderRows = useMemo(() => buildAssetFolderTree(assetFolders), [assetFolders])
  const visibleAssetFolderRows = useMemo(() => {
    const hiddenParents = new Set<string>()
    return assetFolderRows.filter((row) => {
      if (row.parentId && hiddenParents.has(row.parentId)) {
        hiddenParents.add(row.folder.id)
        return false
      }
      if (row.hasChildren && !expandedFolderIds.has(row.folder.id)) {
        hiddenParents.add(row.folder.id)
      }
      return true
    })
  }, [assetFolderRows, expandedFolderIds])

  const filteredAssetTemplates = useMemo(() => {
    const byFolder = filterAssetTemplatesByFolder(
      assetTemplates,
      assetFolders,
      selectedFolderId,
      true,
    )
    return byFolder.filter((asset) => {
      if (is3DMode) {
        if (asset.category !== "3d") return false
      } else if (activeCategory && activeCategory !== "all" && asset.category !== activeCategory) {
        return false
      }
      if (!normalizedQuery) return true
      return (
        asset.name.toLocaleLowerCase().includes(normalizedQuery) ||
        (asset.description?.toLocaleLowerCase().includes(normalizedQuery) ?? false) ||
        (asset.subCategory?.toLocaleLowerCase().includes(normalizedQuery) ?? false)
      )
    })
  }, [assetTemplates, assetFolders, selectedFolderId, is3DMode, activeCategory, normalizedQuery])

  const categoryCounts = useMemo(() => {
    if (themeTab === "asset") {
      const counts = new Map<string, number>()
      let total = 0
      for (const asset of assetTemplates) {
        if (
          normalizedQuery &&
          !asset.name.toLocaleLowerCase().includes(normalizedQuery) &&
          !(asset.description?.toLocaleLowerCase().includes(normalizedQuery) ?? false) &&
          !(asset.subCategory?.toLocaleLowerCase().includes(normalizedQuery) ?? false)
        ) {
          continue
        }
        total += 1
        counts.set(asset.category, (counts.get(asset.category) ?? 0) + 1)
      }
      counts.set("all", total)
      return counts
    }
    const counts = computeCategoryCounts(
      is3DMode ? TWIN_3D_PRESETS : COMPONENT_PRESETS,
      themeTab,
      normalizedQuery,
      is3DMode,
    )
    if (!is3DMode) {
      const suitePool =
        themeTab === "light"
          ? SUITE_KIT_CATALOG.filter((entry) => entry.familyId === "light")
          : SUITE_KIT_CATALOG
      const topologyKitPool = themeTab === "light" ? [] : WASTEWATER_TOPOLOGY_KITS
      const kitCount = countMatchingKits({ query: normalizedQuery }, suitePool)
      const topologyKitCount = countMatchingKits({ query: normalizedQuery }, topologyKitPool)
      const prevSuite = counts.get("suite") ?? 0
      const prevTopology = counts.get("topology") ?? 0
      const prevAll = counts.get("all") ?? 0
      counts.set("suite", kitCount)
      counts.set("topology", prevTopology + topologyKitCount)
      counts.set("all", Math.max(0, prevAll - prevSuite) + kitCount + topologyKitCount)
    }
    return counts
  }, [themeTab, assetTemplates, normalizedQuery, is3DMode])

  const visibleKitFamilies = useMemo(
    () =>
      themeTab === "light"
        ? SUITE_KIT_FAMILIES.filter((family) => family.id === "light")
        : SUITE_KIT_FAMILIES,
    [themeTab],
  )

  const activeKitFamily = useMemo(
    () => visibleKitFamilies.find((family) => family.id === kitFamilyId) ?? visibleKitFamilies[0],
    [visibleKitFamilies, kitFamilyId],
  )

  const filteredKits = useMemo(() => {
    const kitPool =
      themeTab === "light"
        ? SUITE_KIT_CATALOG.filter((entry) => entry.familyId === "light")
        : SUITE_KIT_CATALOG
    if (normalizedQuery) {
      return filterKitEntries({ category: kitCategory, query: normalizedQuery }, kitPool)
    }
    return filterKitEntries(
      { familyId: activeKitFamily?.id, category: kitCategory },
      kitPool,
    )
  }, [normalizedQuery, themeTab, kitCategory, activeKitFamily])

  const filteredTopologyKits = useMemo(() => {
    if (is3DMode || themeTab === "light" || themeTab === "asset" || activeCategory !== "topology") {
      return []
    }
    if (!normalizedQuery && subCategory !== "全部" && subCategory !== "污水厂") {
      return []
    }
    const baseMatched = filterKitEntries({ query: normalizedQuery }, WASTEWATER_TOPOLOGY_KITS)
    if (!normalizedQuery && tertiaryTag !== "全部") {
      return baseMatched.filter((entry) => {
        if (tertiaryTag === "示例") return entry.category === "示例"
        if (tertiaryTag === "节点图形") {
          return entry.category === "图标" || entry.category === "主视觉"
        }
        return entry.category === tertiaryTag
      })
    }
    return baseMatched
  }, [is3DMode, themeTab, activeCategory, subCategory, tertiaryTag, normalizedQuery])

  const filteredAllSearchKits = useMemo(() => {
    if (
      is3DMode ||
      themeTab === "light" ||
      themeTab === "asset" ||
      activeCategory !== "all" ||
      !normalizedQuery
    ) {
      return []
    }
    return filterKitEntries(
      { query: normalizedQuery },
      [...WASTEWATER_TOPOLOGY_KITS, ...SUITE_KIT_CATALOG],
    )
  }, [is3DMode, themeTab, activeCategory, normalizedQuery])

  const filteredPresets: ComponentPreset[] = useMemo(() => {
    return filterComponentPresets({
      is3DMode,
      themeTab,
      activeCategory,
      subCategory: resolveEffectiveTwin3DSubCategory({
        is3DMode,
        activeCategory,
        subCategory,
        normalizedQuery,
      }),
      tertiaryTag: (is3DMode || activeCategory === "topology") && !normalizedQuery ? tertiaryTag : "全部",
      normalizedQuery,
      extra3DPresets: customAiPresets,
    })
  }, [
    is3DMode,
    themeTab,
    activeCategory,
    subCategory,
    tertiaryTag,
    normalizedQuery,
    customAiPresets,
  ])

  const recordRecentAndFlash = useCallback(
    (preset: ComponentPreset) => {
      if (!is3DMode) return
      setRecentlyAddedId(preset.id)
      if (recentAddedTimerRef.current !== null) {
        window.clearTimeout(recentAddedTimerRef.current)
      }
      recentAddedTimerRef.current = window.setTimeout(() => {
        recentAddedTimerRef.current = null
        setRecentlyAddedId((cur) => (cur === preset.id ? null : cur))
      }, 950)
    },
    [is3DMode],
  )

  useEffect(() => {
    return () => {
      if (recentAddedTimerRef.current !== null) {
        window.clearTimeout(recentAddedTimerRef.current)
      }
    }
  }, [])

  const beginCardDragHide = useCallback(() => {
    if (dragHiddenRafRef.current !== null) {
      window.cancelAnimationFrame(dragHiddenRafRef.current)
    }
    dragHiddenRafRef.current = window.requestAnimationFrame(() => {
      dragHiddenRafRef.current = null
      setIsPresetDragging(true)
    })
  }, [])

  const isFlushTop = !detached || floatPos.top <= anchor.top
  const isFlushLeft = detached && floatPos.left <= 0

  if (editingMap2dId) {
    return (
      <Suspense fallback={<aside className={cn("h-full w-[50px] shrink-0 border-r border-border bg-card", className)} />}>
        <WhaleMap2dResourceRail
          disabled={disabled}
          defaultOpen={false}
          liveCameraCenter={liveMap2dCameraCenter}
          onCommitConfig={onCommitMap2dConfig}
          onSelectTool={onSelectMap2dTool}
          onSelectMilitaryKind={onSelectMap2dMilitaryKind}
          onSelectTarget={onSelectMap2dTarget}
          onOpenImageryImport={onOpenMap2dImageryImport}
          onNotify={onNotify}
          onDrawerOpenChange={onDrawerOpenChange}
          className={className}
        />
      </Suspense>
    )
  }

  return (
    <TooltipProvider delayDuration={300}>
      <aside
        ref={railRef}
        aria-label="组件栏"
        className={cn(
          "flex h-full min-h-0 w-[50px] shrink-0 flex-col border-r select-none",
          is3DMode
            ? "border-[var(--twin-menu-border)] bg-[var(--twin-menu-overlay-bg)]"
            : "border-border bg-card",
          className
        )}
      >
        <div
          className={cn(
            "flex h-10 w-full shrink-0 items-center justify-center border-b",
            is3DMode ? "border-[var(--twin-menu-border)]" : "border-border"
          )}
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="搜索组件"
                aria-expanded={activeCategory !== null}
                onClick={handleSearchToggle}
              >
                <Search />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right">搜索组件 (Ctrl+F)</TooltipContent>
          </Tooltip>
        </div>

        <ScrollArea className="min-h-0 flex-1">
          <nav aria-label={is3DMode ? "三维模型分类" : "组件分类"} className="flex flex-col">
            {activeCategories.map((category) => {
              const isActive = activeCategory === category.id
              return (
                <button
                  key={category.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => handleCategoryClick(category.id)}
                  className={cn(
                    "group flex h-[52px] w-full flex-col items-center justify-center gap-1 text-[12px] transition-colors",
                    is3DMode
                      ? cn(
                          "text-[var(--twin-menu-text)] hover:bg-[var(--twin-menu-hover)] hover:text-[var(--twin-menu-text-strong)]",
                          isActive && "bg-[var(--twin-menu-hover)] text-[var(--twin-menu-text-strong)]",
                        )
                      : cn(
                          "text-card-foreground hover:bg-secondary hover:text-foreground",
                          isActive && "bg-secondary text-primary",
                        ),
                  )}
                >
                  {is3DMode ? (
                    <Twin3DCategoryIcon
                      categoryId={category.id as Twin3DCategoryId}
                      className="size-[18px] shrink-0"
                    />
                  ) : (
                    <ShanhaibiCategoryIcon
                      categoryId={category.id as ComponentCategoryId}
                      active={isActive}
                      sizeClassName="size-4"
                    />
                  )}
                  <span className="leading-none">{category.label}</span>
                </button>
              )
            })}
          </nav>
        </ScrollArea>

        {activeCategory !== null && (
          <section
            ref={popupRef}
            aria-label="组件库"
            data-detached={detached ? "true" : "false"}
            style={{
              left: detached ? floatPos.left : anchor.left,
              top: detached ? floatPos.top : anchor.top,
              width: popupWidth,
              height: popupHeight,
            }}
            className={cn(
              "widget-template-list-dialog fixed z-30 flex flex-col overflow-hidden border select-none",
              is3DMode
                ? "bg-[var(--twin-menu-overlay-bg)] text-[var(--twin-menu-text)]"
                : "bg-card",
              !isDragging && "transition-[left,top] duration-150 ease-out",
              isPresetDragging && "pointer-events-none opacity-0",
              detached
                ? "border-[var(--popup-detached-border)] shadow-[5px_5px_15px_5px_rgba(0,0,0,0.35)]"
                : is3DMode
                  ? "border-[var(--twin-menu-border)] shadow-2xl"
                  : "border-border shadow-2xl",
              isFlushTop ? "rounded-t-none rounded-b-[4px] border-t-0" : "rounded-[4px]",
              isFlushLeft && "border-l-0"
            )}
          >
            <div
              onPointerDown={handleHeaderPointerDown}
              className={cn(
                "template-header main-title flex shrink-0 items-center border-b select-none",
                is3DMode
                  ? "h-[42px] border-[var(--twin-menu-border)] bg-[var(--twin-menu-overlay-bg)]"
                  : "h-[41px] border-border bg-card",
                detached && "cursor-move"
              )}
            >
              <div
                className={cn(
                  "flex shrink-0 items-center",
                  is3DMode ? "w-[118px] px-2" : "w-[184px] px-2.5",
                )}
              >
                <InputGroup
                  className={cn(
                    "rounded-[2px]",
                    is3DMode
                      ? "h-8 border-[var(--twin-menu-border)] bg-[var(--twin-menu-content-bg)]"
                      : "h-7",
                  )}
                >
                  <InputGroupAddon className={cn(is3DMode && "pl-2 pr-0")}>
                    <Search className={cn(is3DMode && "size-3.5")} />
                  </InputGroupAddon>
                  <InputGroupInput
                    ref={searchInputRef}
                    type="search"
                    aria-label="搜索组件"
                    placeholder="搜索组件"
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    className={cn("text-xs", is3DMode ? "h-8 px-1.5" : "h-7")}
                  />
                  {query && (
                    <InputGroupAddon align="inline-end">
                      <InputGroupButton
                        size="icon-xs"
                        aria-label="清空搜索"
                        onClick={() => setQuery("")}
                      >
                        <X />
                      </InputGroupButton>
                    </InputGroupAddon>
                  )}
                </InputGroup>
              </div>

              <div
                className={cn(
                  "flex h-full min-w-0 flex-1 items-center justify-between",
                  is3DMode && "border-l border-[var(--twin-menu-border)]",
                )}
              >
                <div role="tablist" aria-label="组件主题" className="flex h-full items-center">
                  {is3DMode ? (
                    <>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={themeTab !== "asset"}
                        onClick={() => handleThemeTabChange("dark")}
                        className={cn(
                          "flex h-[40px] w-[127px] items-center justify-center text-[14px] transition-colors",
                          themeTab !== "asset"
                            ? "bg-[var(--twin-menu-primary)] text-white"
                            : "text-[var(--twin-menu-text)] hover:bg-[var(--twin-menu-hover)] hover:text-[var(--twin-menu-text-strong)]",
                        )}
                      >
                        资源库
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={themeTab === "asset"}
                        onClick={() => handleThemeTabChange("asset")}
                        className={cn(
                          "flex h-[40px] w-[127px] items-center justify-center text-[14px] transition-colors",
                          themeTab === "asset"
                            ? "bg-[var(--twin-menu-primary)] text-white"
                            : "text-[var(--twin-menu-text)] hover:bg-[var(--twin-menu-hover)] hover:text-[var(--twin-menu-text-strong)]",
                        )}
                      >
                        资产库
                      </button>
                    </>
                  ) : (
                    THEME_TABS.map((tab) => {
                      const isActive = themeTab === tab.id
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          role="tab"
                          aria-selected={isActive}
                          onClick={() => handleThemeTabChange(tab.id)}
                          className={cn(
                            "flex h-full w-[112px] items-center justify-center text-xs transition-colors",
                            isActive
                              ? "bg-primary text-primary-foreground"
                              : "text-card-foreground hover:bg-secondary hover:text-foreground",
                          )}
                        >
                          {tab.label}
                        </button>
                      )
                    })
                  )}
                </div>

                <div data-no-drag className="flex shrink-0 items-center gap-1 pr-2.5">
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label="刷新/重置筛选"
                        onClick={handleResetFilters}
                      >
                        <RefreshCw className={cn(assetLoading && "animate-spin")} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      {themeTab === "asset" ? "刷新资产库" : "重置筛选"}
                    </TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={detached ? "停靠组件栏" : "弹出悬浮窗"}
                        onClick={handleToggleDetach}
                      >
                        {detached ? <FloatingDockBackIcon /> : <DockedMoveToLeftIcon />}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent side="bottom">
                      {detached ? "停靠组件栏" : "弹出悬浮窗"}
                    </TooltipContent>
                  </Tooltip>
                </div>
              </div>
            </div>

            {is3DMode && themeTab === "asset" ? (
              <div className="cubist-container flex min-h-0 flex-1">
                <div className="cubist-folder-tree flex w-[200px] shrink-0 flex-col border-r border-[var(--twin-menu-border)] bg-[var(--twin-menu-overlay-bg)]">
                  <div className="flex shrink-0 items-center justify-between border-b border-[var(--twin-menu-divider)] px-2.5 py-2 text-xs">
                    <span className="font-medium text-[var(--twin-menu-text)]">文件夹</span>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => setCreatingFolder((prev) => !prev)}
                    >
                      <FolderPlus className="size-3.5" />
                      新建文件夹
                    </Button>
                  </div>

                  {creatingFolder && (
                    <div className="flex shrink-0 items-center gap-1 border-b border-[var(--twin-menu-divider)] bg-[var(--twin-menu-sub-bg)] px-2 py-1.5">
                      <Input
                        value={newFolderName}
                        placeholder="输入新文件夹名称"
                        onChange={(e) => setNewFolderName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault()
                            void handleCreateFolder()
                          } else if (e.key === "Escape") {
                            e.stopPropagation()
                            setCreatingFolder(false)
                          }
                        }}
                        className="h-6 flex-1 text-xs"
                      />
                      <Button type="button" size="xs" onClick={() => void handleCreateFolder()}>
                        确定
                      </Button>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        onClick={() => setCreatingFolder(false)}
                      >
                        取消
                      </Button>
                    </div>
                  )}

                  <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
                    <div className="flex flex-col py-1 text-xs">
                      <button
                        type="button"
                        onClick={() => setSelectedFolderId("all")}
                        className={cn(
                          "flex h-7 w-full items-center gap-1.5 px-2.5 text-left transition-colors",
                          selectedFolderId === "all"
                            ? "bg-[var(--twin-menu-tree-selected)] font-medium text-[var(--twin-menu-primary)]"
                            : "text-[var(--twin-menu-text)] hover:bg-[var(--twin-menu-hover)]",
                        )}
                      >
                        <FolderOpen className="size-3.5 shrink-0" />
                        <span className="truncate">全部资产 ({assetTemplates.length})</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setSelectedFolderId("root")}
                        className={cn(
                          "flex h-7 w-full items-center gap-1.5 px-2.5 text-left transition-colors",
                          selectedFolderId === "root"
                            ? "bg-[var(--twin-menu-tree-selected)] font-medium text-[var(--twin-menu-primary)]"
                            : "text-[var(--twin-menu-text)] hover:bg-[var(--twin-menu-hover)]",
                        )}
                      >
                        <Folder className="size-3.5 shrink-0" />
                        <span className="truncate">
                          未分组 ({assetTemplates.filter((a) => !a.folderId).length})
                        </span>
                      </button>

                      {assetLoading && assetFolders.length === 0 ? (
                        <AssetFolderListSkeleton />
                      ) : visibleAssetFolderRows.map((row) => {
                        const folder = row.folder
                        const isSelected = selectedFolderId === folder.id
                        const isRenaming = renamingFolderId === folder.id
                        const isExpanded = expandedFolderIds.has(folder.id)
                        return (
                          <div
                            key={folder.id}
                            style={{ paddingLeft: `${8 + row.depth * 12}px` }}
                            className={cn(
                              "group/folder flex h-7 w-full items-center justify-between gap-1 pr-2 transition-colors",
                              isSelected
                                ? "bg-[var(--twin-menu-tree-selected)] text-[var(--twin-menu-primary)]"
                                : "text-[var(--twin-menu-text)] hover:bg-[var(--twin-menu-hover)]",
                            )}
                          >
                            {row.hasChildren ? (
                              <button
                                type="button"
                                aria-label={isExpanded ? "折叠文件夹" : "展开文件夹"}
                                onClick={() =>
                                  setExpandedFolderIds((prev) => {
                                    const next = new Set(prev)
                                    if (next.has(folder.id)) next.delete(folder.id)
                                    else next.add(folder.id)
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
                                ref={renameFolderInputRef}
                                type="text"
                                aria-label="文件夹名称"
                                value={renamingFolderDraft}
                                onChange={(e) => setRenamingFolderDraft(e.target.value)}
                                onBlur={() => void handleRenameFolder(folder.id)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") void handleRenameFolder(folder.id)
                                  else if (e.key === "Escape") {
                                    e.stopPropagation()
                                    setRenamingFolderId(null)
                                  }
                                }}
                                className="h-5 flex-1 rounded-[2px] px-1 text-xs"
                              />
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setAssetSubView("active")
                                    setSelectedFolderId(folder.id)
                                  }}
                                  className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                >
                                  {isSelected ? (
                                    <FolderOpen className="size-3.5 shrink-0" />
                                  ) : (
                                    <Folder className="size-3.5 shrink-0" />
                                  )}
                                  <span className="truncate">{folder.name}</span>
                                </button>
                                <div className="hidden shrink-0 items-center gap-1 group-hover/folder:flex">
                                  <button
                                    type="button"
                                    aria-label={`重命名文件夹 ${folder.name}`}
                                    onClick={() => {
                                      setRenamingFolderId(folder.id)
                                      setRenamingFolderDraft(folder.name)
                                      window.requestAnimationFrame(() =>
                                        renameFolderInputRef.current?.focus(),
                                      )
                                    }}
                                    className="text-muted-foreground hover:text-foreground"
                                  >
                                    <Pencil className="size-2.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`删除文件夹 ${folder.name}`}
                                    onClick={() => requestDeleteFolder(folder)}
                                    className="text-muted-foreground hover:text-destructive"
                                  >
                                    <Trash2 className="size-2.5" />
                                  </button>
                                </div>
                              </>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  </ScrollArea>
                </div>

                <div className="cubist-library flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--twin-menu-content-bg)]">
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-1.5 border-b border-[var(--twin-menu-border)] px-3 py-1.5 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="text-[var(--twin-menu-count)]">
                        {assetSubView === "active"
                          ? `${filteredAssetTemplates.length} 项资产`
                          : `回收站 ${trashFolders.length + trashTemplates.length} 项`}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setAssetSubView((prev) => (prev === "active" ? "trash" : "active"))
                        }
                        className={cn(
                          "rounded-[2px] px-1.5 py-0.5 text-[11px] transition-colors",
                          assetSubView === "trash"
                            ? "bg-[var(--twin-menu-primary)] text-white"
                            : "text-[var(--twin-menu-text)] hover:bg-[var(--twin-menu-hover)]",
                        )}
                      >
                        {assetSubView === "trash"
                          ? "返回资产"
                          : `回收站(${trashFolders.length + trashTemplates.length})`}
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {assetSubView === "active" && (
                        <>
                          <input
                            ref={assetUploadInputRef}
                            type="file"
                            multiple
                            accept=".glb,.gltf,.obj,.obj3,.stl,.ply,.splat,.hdr,.ktx2,.dds,.geojson,.json,.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm"
                            className="hidden"
                            onChange={(e) => {
                              if (e.target.files) void handleAssetUploadFiles(e.target.files)
                            }}
                          />
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={disabled || assetUploading !== null}
                            onClick={() => assetUploadInputRef.current?.click()}
                          >
                            <Upload className="size-3.5" />
                            上传资产
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            variant={batchMode ? "secondary" : "outline"}
                            onClick={() => {
                              setBatchMode((prev) => !prev)
                              setCheckedAssetIds(new Set())
                            }}
                          >
                            {batchMode ? "退出批量" : "批量管理"}
                          </Button>
                          {onSaveSelectedToAssetLibrary && (
                            <Button
                              type="button"
                              size="xs"
                              disabled={disabled || !hasSelectedLayer}
                              onClick={() =>
                                onSaveSelectedToAssetLibrary(
                                  selectedFolderId !== "all" && selectedFolderId !== "root"
                                    ? selectedFolderId
                                    : null,
                                )
                              }
                            >
                              <BookmarkPlus className="size-3.5" />
                              保存选中组件到资产库
                            </Button>
                          )}
                        </>
                      )}
                      {assetSubView === "trash" &&
                        trashFolders.length + trashTemplates.length > 0 && (
                          <Button
                            type="button"
                            size="xs"
                            variant="destructive"
                            onClick={() => setAssetConfirm({ kind: "empty-trash" })}
                          >
                            清空回收站
                          </Button>
                        )}
                    </div>
                  </div>

                  {assetUploading && (
                    <div className="shrink-0 border-b border-[var(--twin-menu-border)] bg-[var(--twin-menu-overlay-bg)] px-3 py-1.5 text-[11px]">
                      <div className="mb-1 flex items-center justify-between">
                        <span className="truncate">上传中：{assetUploading.label}</span>
                        <span className="tabular-nums">{assetUploading.percent}%</span>
                      </div>
                      <div className="h-1 overflow-hidden rounded bg-border">
                        <div
                          className="h-full bg-[var(--twin-menu-primary)] transition-all"
                          style={{ width: `${assetUploading.percent}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {batchMode && assetSubView === "active" && (
                    <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-[var(--twin-menu-border)] bg-[var(--twin-menu-overlay-bg)] px-3 py-1 text-[11px]">
                      <div className="flex items-center gap-2">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            setCheckedAssetIds(
                              checkedAssetIds.size === filteredAssetTemplates.length
                                ? new Set()
                                : new Set(filteredAssetTemplates.map((a) => a.id)),
                            )
                          }
                        >
                          {checkedAssetIds.size === filteredAssetTemplates.length &&
                          filteredAssetTemplates.length > 0
                            ? "取消全选"
                            : "全选当前"}
                        </Button>
                        <span className="text-muted-foreground">已选 {checkedAssetIds.size} 项</span>
                      </div>
                      {checkedAssetIds.size > 0 && (
                        <div className="flex items-center gap-1.5">
                          <Select
                            onValueChange={(next) =>
                              void handleBatchMoveAssets(next === "__unassigned__" ? null : next)
                            }
                          >
                            <SelectTrigger size="sm" className="h-6 w-[120px] text-[10px]">
                              <SelectValue placeholder="移动到..." />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="__unassigned__" className="text-xs">
                                未分组
                              </SelectItem>
                              {assetFolderRows.map((row) => (
                                <SelectItem
                                  key={row.folder.id}
                                  value={row.folder.id}
                                  className="text-xs"
                                >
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
                              setAssetConfirm({
                                kind: "batch-delete",
                                ids: [...checkedAssetIds],
                              })
                            }
                          >
                            批量删除
                          </Button>
                        </div>
                      )}
                    </div>
                  )}

                  <div
                    data-testid="asset-library-dta-boundary"
                    className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--twin-menu-border)] bg-[var(--twin-menu-overlay-bg)] px-3 py-1.5 text-[11px] text-muted-foreground"
                  >
                    <span className="min-w-0 truncate">
                      本地 3D 资产库支持 GLB/GLTF/OBJ/STL/PLY/SPLAT/HDR/KTX2（超过 30 MB 自动分片）；不支持 .dta 云端封装包。
                    </span>
                    <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]">
                      本地等效
                    </Badge>
                  </div>

                  {assetError && (
                    <div className="shrink-0 border-b border-border bg-destructive/10 px-3 py-1.5 text-[11px] text-destructive">
                      {assetError}
                    </div>
                  )}

                  <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
                    {assetSubView === "trash" ? (
                      trashFolders.length === 0 && trashTemplates.length === 0 ? (
                        <Empty className="py-14">
                          <EmptyHeader>
                            <EmptyDescription>资产回收站为空</EmptyDescription>
                          </EmptyHeader>
                        </Empty>
                      ) : (
                        <div className="grid gap-2 p-3 text-xs">
                          {trashFolders.map((folder) => (
                            <div
                              key={folder.id}
                              className="flex items-center justify-between gap-2 rounded border border-[var(--twin-menu-border)] px-2.5 py-1.5"
                            >
                              <span className="flex min-w-0 items-center gap-1.5 truncate">
                                <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                                <span className="truncate">{folder.name}</span>
                              </span>
                              <div className="flex shrink-0 items-center gap-1">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() => void handleRestoreTrashFolder(folder.id)}
                                >
                                  <RotateCcw className="size-3" />
                                  恢复
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="destructive"
                                  onClick={() =>
                                    setAssetConfirm({
                                      kind: "purge-folder",
                                      id: folder.id,
                                      name: folder.name,
                                    })
                                  }
                                >
                                  彻底删除
                                </Button>
                              </div>
                            </div>
                          ))}
                          {trashTemplates.map((tpl) => (
                            <div
                              key={tpl.id}
                              className="flex items-center justify-between gap-2 rounded border border-[var(--twin-menu-border)] px-2.5 py-1.5"
                            >
                              <span className="flex min-w-0 items-center gap-1.5 truncate">
                                <Layers className="size-3.5 shrink-0 text-muted-foreground" />
                                <span className="truncate">{tpl.name}</span>
                              </span>
                              <div className="flex shrink-0 items-center gap-1">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  onClick={() => void handleRestoreTrashAsset(tpl.id)}
                                >
                                  <RotateCcw className="size-3" />
                                  恢复
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="destructive"
                                  onClick={() =>
                                    setAssetConfirm({
                                      kind: "purge-asset",
                                      id: tpl.id,
                                      name: tpl.name,
                                    })
                                  }
                                >
                                  彻底删除
                                </Button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )
                    ) : assetLoading && filteredAssetTemplates.length === 0 ? (
                      <AssetLibraryGridSkeleton variant="3d" />
                    ) : filteredAssetTemplates.length === 0 ? (
                      <Empty className="py-14">
                        <EmptyHeader>
                          <EmptyDescription>
                            {assetTemplates.length === 0
                              ? "暂无私有资产模板，选中画布组件后可保存至此或直接上传"
                              : "当前文件夹下没有匹配的资产模板"}
                          </EmptyDescription>
                        </EmptyHeader>
                      </Empty>
                    ) : (
                      <div className="cubist-details grid grid-cols-3 gap-[14px] p-2">
                        {filteredAssetTemplates.map((asset) => (
                          <AssetCardItem
                            key={asset.id}
                            asset={asset}
                            is3DMode={true}
                            isDisabled={disabled || atCapacity}
                            isRenaming={renamingAssetId === asset.id}
                            isSelected={selectedCardId === `__asset__:${asset.id}`}
                            batchMode={batchMode}
                            isChecked={checkedAssetIds.has(asset.id)}
                            renamingAssetDraft={renamingAssetDraft}
                            renameAssetInputRef={renameAssetInputRef}
                            assetFolderRows={assetFolderRows}
                            onDragStartCard={(item) => {
                              onDragPresetStart?.(`__asset__:${item.id}`, "asset", item)
                              beginCardDragHide()
                            }}
                            onDragEndCard={finishPresetDrag}
                            onSelectCard={(item) => setSelectedCardId(`__asset__:${item.id}`)}
                            onToggleCheckCard={(assetId, checked) => {
                              setCheckedAssetIds((prev) => {
                                const next = new Set(prev)
                                if (checked) next.add(assetId)
                                else next.delete(assetId)
                                return next
                              })
                            }}
                            onDoubleClickCard={handleAssetAdd}
                            onChangeRenameDraft={setRenamingAssetDraft}
                            onCommitRename={(id) => void handleRenameAsset(id)}
                            onCancelRename={() => setRenamingAssetId(null)}
                            onStartRename={(item) => {
                              setRenamingAssetId(item.id)
                              setRenamingAssetDraft(item.name)
                              window.requestAnimationFrame(() => renameAssetInputRef.current?.focus())
                            }}
                            onOpenVersions={openAssetVersionDialog}
                            onMoveFolder={(assetId, folderId) =>
                              void handleMoveAssetFolder(assetId, folderId)
                            }
                            onDelete={requestDeleteAsset}
                          />
                        ))}
                      </div>
                    )}
                  </ScrollArea>
                </div>
              </div>
            ) : is3DMode ? (
              <div className="vn-stack flex min-h-0 flex-1">
                <div className="category-tabs-list w-[118px] shrink-0 border-r border-[var(--twin-menu-border)] bg-[var(--twin-menu-overlay-bg)]">
                  <ScrollArea className="h-full [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
                    <nav aria-label="组件库分类" className="flex flex-col">
                      {activeCategories.map((category) => {
                        const isActive = activeCategory === category.id
                        const count = categoryCounts.get(category.id) ?? 0
                        return (
                          <button
                            key={category.id}
                            type="button"
                            aria-pressed={isActive}
                            onClick={() => handleCategoryClick(category.id)}
                            className={cn(
                              "flex h-[52px] w-full items-center justify-between pl-[14px] pr-[10px] text-[14px] transition-colors",
                              isActive
                                ? "bg-[var(--twin-menu-active-orange)] text-white"
                                : "text-[var(--twin-menu-text)] hover:bg-[var(--twin-menu-hover)] hover:text-[var(--twin-menu-text-strong)]",
                            )}
                          >
                            <span className="flex items-center gap-[5px]">
                              <Twin3DCategoryIcon
                                categoryId={category.id as Twin3DCategoryId}
                                className="size-[18px] shrink-0"
                              />
                              <span>{category.label}</span>
                            </span>
                            <span
                              className={cn(
                                "text-[13px] tabular-nums",
                                isActive ? "text-white/50" : "text-[var(--twin-menu-count)]",
                              )}
                            >
                              {count}
                            </span>
                          </button>
                        )
                      })}
                    </nav>
                  </ScrollArea>
                </div>

                {activeCategory !== "all" && (
                  <div className="type-container w-[106px] shrink-0 bg-[var(--twin-menu-sub-bg)]">
                    <ScrollArea className="h-full [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
                      <nav aria-label="3D二级分类" className="flex flex-col pb-4">
                        {(() => {
                          let lastGroup: string | undefined
                          return twin3DSecondaryCategories.map((item) => {
                            const showGroupHeader = Boolean(item.group && item.group !== lastGroup)
                            if (item.group) lastGroup = item.group
                            const isSelected = subCategory === item.id
                            return (
                              <div key={item.id}>
                                {showGroupHeader && (
                                  <>
                                    <div className="divide mt-[14px] h-px bg-[var(--twin-menu-divider)]" />
                                    <div className="mt-[14px] flex items-center gap-[3px] pl-[14px] text-[10px] leading-[16px] text-[var(--twin-menu-count)]">
                                      <Twin3DModelGroupIcon />
                                      <span>{item.group}</span>
                                    </div>
                                  </>
                                )}
                                <button
                                  type="button"
                                  aria-pressed={isSelected}
                                  onClick={() => {
                                    setHoveredPreset(null)
                                    setImportDropHover(false)
                                    setSubCategory((cur) => {
                                      const next = isStickyTwin3DCategory(activeCategory, true)
                                        ? item.id
                                        : cur === item.id
                                          ? "全部"
                                          : item.id
                                      if (activeCategory && next !== "全部") {
                                        lastSubCategoryByCategoryRef.current[activeCategory] = next
                                      }
                                      return next
                                    })
                                    setTertiaryTag("全部")
                                  }}
                                  className={cn(
                                    "type-label mt-[14px] flex w-full items-center justify-between pl-[14px] pr-[6px] text-left text-[12px] leading-[20px] transition-colors",
                                    isSelected
                                      ? "font-medium text-[var(--twin-menu-primary)]"
                                      : "text-[var(--twin-menu-text-strong)] hover:text-[var(--twin-menu-primary)]",
                                  )}
                                >
                                  <span className="truncate">{item.label}</span>
                                  <ChevronRight
                                    className="size-3.5 shrink-0 text-[#7C7C7C]"
                                    aria-hidden="true"
                                  />
                                </button>
                              </div>
                            )
                          })
                        })()}
                      </nav>
                    </ScrollArea>
                  </div>
                )}

                <div className="category-layers flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--twin-menu-content-bg)]">
                  {activeCategory === "gis" && (
                    <>
                      <Twin3DGisBanner />
                      {onImportGis && (
                        <div
                          data-testid="twin3d-gis-quick-import-bar"
                          className="mx-[10px] mt-2 flex shrink-0 flex-wrap items-center justify-between gap-1.5 rounded-[3px] border border-[var(--twin-menu-border)] bg-[var(--twin-menu-overlay-bg)] px-2.5 py-1.5 text-xs"
                        >
                          <span className="text-[11px] font-medium text-[var(--twin-menu-text)]">
                            导入自定义 GIS 服务
                          </span>
                          <div className="flex flex-wrap items-center gap-1">
                            {(
                              [
                                ["imagery", "+ 影像 (天地图/Cesium)"],
                                ["terrain", "+ 地形高程"],
                                ["tiles3d", "+ 3D Tiles"],
                                ["vector", "+ 矢量数据"],
                              ] as const
                            ).map(([kind, label]) => (
                              <button
                                key={kind}
                                type="button"
                                disabled={disabled || atCapacity}
                                onClick={() => {
                                  if (!detached) closePopup()
                                  onImportGis(kind)
                                }}
                                className="h-6 rounded-[2px] border border-sky-500/40 bg-sky-500/12 px-2 text-[11px] font-medium text-sky-300 transition-colors hover:bg-sky-500/22 disabled:pointer-events-none disabled:opacity-50"
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </>
                  )}

                  {normalizedQuery && (subCategory !== "全部" || tertiaryTag !== "全部") && (
                    <div className="mx-[10px] mt-1.5 flex shrink-0 items-center justify-between rounded-[2px] bg-[var(--twin-menu-overlay-bg)] px-2 py-1 text-[11px] text-[var(--twin-menu-count)]">
                      <span>
                        已在全部「
                        {activeCategories.find((c) => c.id === activeCategory)?.label ?? "3D"}
                        」中匹配 {filteredPresets.length} 项
                      </span>
                      <button
                        type="button"
                        onClick={() => setQuery("")}
                        className="text-[var(--twin-menu-primary)] hover:underline"
                      >
                        清空搜索
                      </button>
                    </div>
                  )}

                  {activeTwin3DTertiaryTags.length > 0 && (
                    <div className="piece-category-tags mx-[10px] mt-2 flex shrink-0 flex-wrap gap-x-3 gap-y-2 pt-1">
                      {activeTwin3DTertiaryTags.map((tag) => {
                        const isTagActive = tertiaryTag === tag
                        return (
                          <button
                            key={tag}
                            type="button"
                            aria-pressed={isTagActive}
                            onClick={() => setTertiaryTag(tag)}
                            className={cn(
                              "category-tag h-6 max-w-[100px] truncate rounded-[2px] px-2 text-xs leading-6 transition-colors",
                              isTagActive
                                ? "bg-[var(--twin-menu-primary)] text-white"
                                : "bg-[var(--twin-menu-overlay-bg)] text-[var(--twin-menu-text)] hover:bg-[var(--twin-menu-hover)] hover:text-[var(--twin-menu-text-strong)]",
                            )}
                          >
                            {tag}
                          </button>
                        )
                      })}
                    </div>
                  )}

                  {atCapacity && (
                    <p className="shrink-0 border-b border-[var(--twin-menu-border)] px-3 py-1.5 text-xs text-muted-foreground">
                      已达到图层数量上限
                    </p>
                  )}

                  <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
                    {(() => {
                      const addAction = activeTwin3DSecondary?.addAction
                      const showAddActionCard = Boolean(addAction && !normalizedQuery)
                      if (filteredPresets.length === 0 && !showAddActionCard) {
                        return (
                          <Empty className="py-16">
                            <EmptyHeader>
                              <EmptyDescription>未找到匹配结果</EmptyDescription>
                            </EmptyHeader>
                          </Empty>
                        )
                      }
                      return (
                        <div
                          className={cn(
                            "mold-list grid gap-[10px] px-[10px] py-[14px]",
                            activeCategory === "all"
                              ? "grid-cols-[repeat(6,90px)]"
                              : "grid-cols-[repeat(5,90px)]",
                          )}
                        >
                          {showAddActionCard && addAction && (
                            <button
                              type="button"
                              disabled={disabled || atCapacity}
                              title={
                                addAction.actionKind === "import-map3d-geojson" ||
                                addAction.actionKind === "import-model"
                                  ? "导入"
                                  : addAction.label
                              }
                              onClick={() => handleTwin3DAddAction(addAction)}
                              onDragOver={
                                addAction.actionKind === "import-model"
                                  ? (event: ReactDragEvent<HTMLButtonElement>) => {
                                      if (disabled || atCapacity) return
                                      if (event.dataTransfer.types.includes("Files")) {
                                        event.preventDefault()
                                        event.stopPropagation()
                                        event.dataTransfer.dropEffect = "copy"
                                        setImportDropHover(true)
                                      }
                                    }
                                  : undefined
                              }
                              onDragLeave={
                                addAction.actionKind === "import-model"
                                  ? (event: ReactDragEvent<HTMLButtonElement>) => {
                                      event.stopPropagation()
                                      setImportDropHover(false)
                                    }
                                  : undefined
                              }
                              onDrop={
                                addAction.actionKind === "import-model"
                                  ? (event: ReactDragEvent<HTMLButtonElement>) => {
                                      event.preventDefault()
                                      event.stopPropagation()
                                      setImportDropHover(false)
                                      if (disabled || atCapacity) return
                                      const files = Array.from(event.dataTransfer.files ?? [])
                                      if (files.length > 0 && onImportModelFiles) {
                                        if (!detached) closePopup()
                                        onImportModelFiles(files)
                                      } else {
                                        handleTwin3DAddAction(addAction)
                                      }
                                    }
                                  : undefined
                              }
                              className="add-mold flex w-full flex-col items-center text-center disabled:pointer-events-none disabled:opacity-50"
                            >
                              <div
                                className={cn(
                                  "flex h-[90px] w-full flex-col items-center justify-center gap-1.5 rounded-[4px] border border-dashed text-xs transition-colors",
                                  addAction.actionKind === "import-model" && importDropHover
                                    ? "border-[var(--twin-menu-primary)] bg-[var(--twin-menu-primary)]/12 text-[var(--twin-menu-primary)]"
                                    : "border-[var(--twin-menu-dashed-border)] text-[var(--twin-menu-text)] hover:border-[var(--twin-menu-primary)] hover:text-[var(--twin-menu-primary)]",
                                )}
                              >
                                <Plus className="size-5" aria-hidden="true" />
                                <span>{addAction.label}</span>
                              </div>
                            </button>
                          )}

                          {filteredPresets.map((preset) => {
                            const isDisabled = disabled || atCapacity
                            const twinPreset = preset as Twin3DPreset
                            const isSelected = selectedCardId === preset.id
                            const hoverActionLabel =
                              twinPreset.itemKind === "material"
                                ? "拖拽 / 双击应用"
                                : isVegetationCatalogPreset(twinPreset) ||
                                    isRailEnclosureCatalogPreset(twinPreset)
                                  ? "拖拽 / 双击绘制"
                                  : "拖拽 / 双击"
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                disabled={isDisabled}
                                draggable={!isDisabled}
                                aria-pressed={isSelected}
                                title={
                                  preset.subCategory === "3D地图"
                                    ? preset.name
                                    : preset.description
                                }
                                onMouseEnter={() => setHoveredPreset(twinPreset)}
                                onFocus={() => setHoveredPreset(twinPreset)}
                                onMouseLeave={() =>
                                  setHoveredPreset((cur) => (cur?.id === preset.id ? null : cur))
                                }
                                onBlur={() =>
                                  setHoveredPreset((cur) => (cur?.id === preset.id ? null : cur))
                                }
                                onDragStart={(event) => {
                                  if (isDisabled) {
                                    event.preventDefault()
                                    return
                                  }
                                  event.dataTransfer.setData("application/x-dt-preset", preset.id)
                                  event.dataTransfer.setData("text/plain", preset.id)
                                  event.dataTransfer.effectAllowed = "copy"
                                  onDragPresetStart?.(preset.id, themeTab)
                                  beginCardDragHide()
                                }}
                                onDragEnd={finishPresetDrag}
                                onClick={() => setSelectedCardId(preset.id)}
                                onDoubleClick={(event) => handlePresetAdd(preset, event)}
                                className="mold group flex h-[112px] w-[90px] flex-col items-center justify-between text-center disabled:pointer-events-none disabled:opacity-50"
                              >
                                <div
                                  className={cn(
                                    "relative size-[90px] shrink-0 overflow-hidden rounded-[3px] border bg-[var(--twin-menu-overlay-bg)] transition-colors",
                                    isSelected
                                      ? "border-[var(--twin-menu-primary)] ring-1 ring-[var(--twin-menu-primary)]/45"
                                      : "border-transparent group-hover:border-[var(--twin-menu-primary-hover)]",
                                  )}
                                >
                                  <div className="size-full transition-transform duration-150 group-hover:scale-[1.04]">
                                    <Twin3DCardThumb preset={twinPreset} />
                                  </div>
                                  <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-center bg-gradient-to-t from-black/80 via-black/45 to-transparent px-1 pt-2 pb-0.5 text-[9px] font-medium text-white/90 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
                                    {hoverActionLabel}
                                  </div>
                                  {recentlyAddedId === preset.id && (
                                    <div className="pointer-events-none absolute top-1 left-1 flex items-center gap-0.5 rounded-[2px] bg-emerald-500/95 px-1 py-0.5 text-[9px] font-semibold text-white shadow">
                                      <Check className="size-2.5" aria-hidden="true" />
                                      已添加
                                    </div>
                                  )}
                                </div>
                                <span
                                  className={cn(
                                    "h-[22px] w-[90px] truncate text-center text-[12px] leading-[22px]",
                                    isSelected
                                      ? "text-[var(--twin-menu-text-strong)]"
                                      : "text-[var(--twin-menu-text)] group-hover:text-[var(--twin-menu-text-strong)]",
                                  )}
                                >
                                  {preset.name}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      )
                    })()}
                  </ScrollArea>

                  <div
                    data-testid="twin3d-catalog-status-bar"
                    className="flex h-8 shrink-0 items-center justify-between gap-2 border-t border-[var(--twin-menu-border)] bg-[var(--twin-menu-overlay-bg)] px-2.5 text-[11px] text-[var(--twin-menu-count)]"
                  >
                    {(() => {
                      const statusPreset =
                        hoveredPreset ??
                        (selectedCardId
                          ? ((filteredPresets.find((item) => item.id === selectedCardId) as
                              | Twin3DPreset
                              | undefined) ?? null)
                          : null)
                      return statusPreset ? (
                        <>
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="max-w-[160px] truncate font-medium text-[var(--twin-menu-text-strong)]">
                              {statusPreset.name}
                            </span>
                            {(statusPreset.tertiaryTag || statusPreset.subCategory) && (
                              <span className="shrink-0 rounded-[2px] bg-[var(--twin-menu-content-bg)] px-1.5 py-0.5 text-[10px] text-[var(--twin-menu-text)]">
                                {statusPreset.tertiaryTag || statusPreset.subCategory}
                              </span>
                            )}
                            {statusPreset.twinCategory === "model" && (
                              <span className="shrink-0 font-mono text-[10px] text-sky-400">
                                {statusPreset.defaultSize3D[0]}×{statusPreset.defaultSize3D[1]}×
                                {statusPreset.defaultSize3D[2]}m
                              </span>
                            )}
                          </div>
                          <span className="shrink-0 truncate text-[10px]">
                            拖拽至场景精准定位 · 双击快速添加
                          </span>
                        </>
                      ) : (
                        <>
                          <span>共 {filteredPresets.length} 项</span>
                          <span className="truncate text-[10px]">
                            拖拽至画布精准定位 · 双击添加
                          </span>
                        </>
                      )
                    })()}
                  </div>
                </div>
              </div>
            ) : (
              <div className="flex min-h-0 flex-1">
                <div className="category-tabs-list w-[184px] shrink-0 border-r border-border bg-card">
                  <ScrollArea className="h-full [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
                    <nav aria-label="组件库分类" className="flex flex-col">
                      {activeCategories.map((category) => {
                        const isActive = activeCategory === category.id
                        const count = categoryCounts.get(category.id) ?? 0
                        return (
                          <button
                            key={category.id}
                            type="button"
                            aria-pressed={isActive}
                            onClick={() => handleCategoryClick(category.id)}
                            className={cn(
                              "group flex h-[52px] w-full items-center justify-between border-b border-black/15 px-3.5 text-[14px] transition-colors",
                              isActive
                                ? "bg-primary text-primary-foreground"
                                : "text-card-foreground hover:bg-secondary hover:text-foreground",
                            )}
                          >
                            <span className="flex items-center gap-2.5">
                              <ShanhaibiCategoryIcon
                                categoryId={category.id as ComponentCategoryId}
                                active={isActive}
                                sizeClassName="size-[18px]"
                              />
                              <span>{category.label}</span>
                            </span>
                            <span className="text-[14px] tabular-nums">{count}</span>
                          </button>
                        )
                      })}
                    </nav>
                  </ScrollArea>
                </div>

                {themeTab === "asset" ? (
                  <div className="cubist-library flex min-h-0 min-w-0 flex-1 flex-col bg-background">
                    <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/50 px-3 py-2 text-xs">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setAssetSubView("active")
                            setSelectedFolderId("all")
                          }}
                          className={cn(
                            "rounded-[2px] px-2 py-0.5 transition-colors",
                            assetSubView === "active" && selectedFolderId === "all"
                              ? "bg-primary/15 font-medium text-primary"
                              : "text-card-foreground hover:bg-secondary",
                          )}
                        >
                          全部资产 ({assetTemplates.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setAssetSubView("active")
                            setSelectedFolderId("root")
                          }}
                          className={cn(
                            "rounded-[2px] px-2 py-0.5 transition-colors",
                            assetSubView === "active" && selectedFolderId === "root"
                              ? "bg-primary/15 font-medium text-primary"
                              : "text-card-foreground hover:bg-secondary",
                          )}
                        >
                          未分组 ({assetTemplates.filter((a) => !a.folderId).length})
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setAssetSubView((prev) => (prev === "active" ? "trash" : "active"))
                          }
                          className={cn(
                            "rounded-[2px] px-2 py-0.5 transition-colors",
                            assetSubView === "trash"
                              ? "bg-primary/15 font-medium text-primary"
                              : "text-card-foreground hover:bg-secondary",
                          )}
                        >
                          回收站 ({trashFolders.length + trashTemplates.length})
                        </button>
                      </div>
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                        <input
                          ref={assetUploadInputRef}
                          type="file"
                          multiple
                          accept=".glb,.gltf,.obj,.obj3,.stl,.ply,.splat,.hdr,.ktx2,.dds,.geojson,.json,.png,.jpg,.jpeg,.webp,.gif,.mp4,.webm"
                          className="hidden"
                          onChange={(e) => {
                            if (e.target.files) void handleAssetUploadFiles(e.target.files)
                          }}
                        />
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={disabled || assetUploading !== null}
                          onClick={() => assetUploadInputRef.current?.click()}
                        >
                          <Upload className="size-3.5" />
                          上传
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          onClick={() => setCreatingFolder((prev) => !prev)}
                        >
                          <FolderPlus className="size-3.5" />
                          新建文件夹
                        </Button>
                        {onSaveSelectedToAssetLibrary && (
                          <Button
                            type="button"
                            size="xs"
                            disabled={disabled || !hasSelectedLayer}
                            onClick={() =>
                              onSaveSelectedToAssetLibrary(
                                selectedFolderId !== "all" && selectedFolderId !== "root"
                                  ? selectedFolderId
                                  : null,
                              )
                            }
                          >
                            <BookmarkPlus className="size-3.5" />
                            保存选中组件到资产库
                          </Button>
                        )}
                      </div>
                    </div>

                    {creatingFolder && (
                      <div className="flex shrink-0 items-center gap-1.5 border-b border-border bg-card/50 px-3 py-1.5">
                        <Input
                          value={newFolderName}
                          placeholder="输入新文件夹名称"
                          onChange={(e) => setNewFolderName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault()
                              void handleCreateFolder()
                            } else if (e.key === "Escape") {
                              e.stopPropagation()
                              setCreatingFolder(false)
                            }
                          }}
                          className="h-7 flex-1 text-xs"
                        />
                        <Button type="button" size="xs" onClick={() => void handleCreateFolder()}>
                          确定
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => setCreatingFolder(false)}
                        >
                          取消
                        </Button>
                      </div>
                    )}

                    {assetFolderRows.length > 0 && assetSubView === "active" && (
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/50 px-3 py-1.5 text-xs">
                        {assetFolderRows.map((row) => {
                          const folder = row.folder
                          const isSelected = selectedFolderId === folder.id
                          const isRenaming = renamingFolderId === folder.id
                          return (
                            <div
                              key={folder.id}
                              className={cn(
                                "group/folder inline-flex items-center gap-1 rounded-[2px] border px-2 py-0.5 transition-colors",
                                isSelected
                                  ? "border-primary bg-primary/15 text-primary"
                                  : "border-border bg-card text-card-foreground hover:border-primary/50",
                              )}
                            >
                              {isRenaming ? (
                                <Input
                                  ref={renameFolderInputRef}
                                  type="text"
                                  aria-label="文件夹名称"
                                  value={renamingFolderDraft}
                                  onChange={(e) => setRenamingFolderDraft(e.target.value)}
                                  onBlur={() => void handleRenameFolder(folder.id)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") void handleRenameFolder(folder.id)
                                    else if (e.key === "Escape") {
                                      e.stopPropagation()
                                      setRenamingFolderId(null)
                                    }
                                  }}
                                  className="h-5 w-24 rounded-[2px] px-1 text-xs"
                                />
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setSelectedFolderId(folder.id)}
                                    className="inline-flex items-center gap-1"
                                  >
                                    {isSelected ? (
                                      <FolderOpen className="size-3" />
                                    ) : (
                                      <Folder className="size-3" />
                                    )}
                                    <span>{row.pathLabel}</span>
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`重命名文件夹 ${folder.name}`}
                                    onClick={() => {
                                      setRenamingFolderId(folder.id)
                                      setRenamingFolderDraft(folder.name)
                                      window.requestAnimationFrame(() =>
                                        renameFolderInputRef.current?.focus(),
                                      )
                                    }}
                                    className="hidden text-muted-foreground hover:text-foreground group-hover/folder:inline-flex"
                                  >
                                    <Pencil className="size-2.5" />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`删除文件夹 ${folder.name}`}
                                    onClick={() => requestDeleteFolder(folder)}
                                    className="hidden text-muted-foreground hover:text-destructive group-hover/folder:inline-flex"
                                  >
                                    <Trash2 className="size-2.5" />
                                  </button>
                                </>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}

                    {assetUploading && (
                      <div className="shrink-0 border-b border-border bg-card/60 px-3 py-1.5 text-[11px]">
                        <div className="mb-1 flex items-center justify-between">
                          <span className="truncate">上传中：{assetUploading.label}</span>
                          <span className="tabular-nums">{assetUploading.percent}%</span>
                        </div>
                        <div className="h-1 overflow-hidden rounded bg-border">
                          <div
                            className="h-full bg-primary transition-all"
                            style={{ width: `${assetUploading.percent}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {assetError && (
                      <div className="shrink-0 border-b border-border bg-destructive/10 px-3 py-1.5 text-[11px] text-destructive">
                        {assetError}
                      </div>
                    )}

                    <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
                      {assetSubView === "trash" ? (
                        trashFolders.length === 0 && trashTemplates.length === 0 ? (
                          <Empty className="py-14">
                            <EmptyHeader>
                              <EmptyDescription>资产回收站为空</EmptyDescription>
                            </EmptyHeader>
                          </Empty>
                        ) : (
                          <div className="grid gap-2 p-3 text-xs">
                            <div className="flex justify-end">
                              <Button
                                type="button"
                                size="xs"
                                variant="destructive"
                                onClick={() => setAssetConfirm({ kind: "empty-trash" })}
                              >
                                清空回收站
                              </Button>
                            </div>
                            {trashFolders.map((folder) => (
                              <div
                                key={folder.id}
                                className="flex items-center justify-between gap-2 rounded border border-border px-2.5 py-1.5"
                              >
                                <span className="truncate">{folder.name}</span>
                                <div className="flex shrink-0 items-center gap-1">
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    onClick={() => void handleRestoreTrashFolder(folder.id)}
                                  >
                                    <RotateCcw className="size-3" />
                                    恢复
                                  </Button>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="destructive"
                                    onClick={() =>
                                      setAssetConfirm({
                                        kind: "purge-folder",
                                        id: folder.id,
                                        name: folder.name,
                                      })
                                    }
                                  >
                                    彻底删除
                                  </Button>
                                </div>
                              </div>
                            ))}
                            {trashTemplates.map((tpl) => (
                              <div
                                key={tpl.id}
                                className="flex items-center justify-between gap-2 rounded border border-border px-2.5 py-1.5"
                              >
                                <span className="truncate">{tpl.name}</span>
                                <div className="flex shrink-0 items-center gap-1">
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    onClick={() => void handleRestoreTrashAsset(tpl.id)}
                                  >
                                    <RotateCcw className="size-3" />
                                    恢复
                                  </Button>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="destructive"
                                    onClick={() =>
                                      setAssetConfirm({
                                        kind: "purge-asset",
                                        id: tpl.id,
                                        name: tpl.name,
                                      })
                                    }
                                  >
                                    彻底删除
                                  </Button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )
                      ) : assetLoading && filteredAssetTemplates.length === 0 ? (
                        <AssetLibraryGridSkeleton variant="2d" />
                      ) : filteredAssetTemplates.length === 0 ? (
                        <Empty className="py-14">
                          <EmptyHeader>
                            <EmptyDescription>
                              {assetTemplates.length === 0
                                ? "暂无私有资产模板，选中画布组件后可保存至此或直接上传"
                                : "当前文件夹下没有匹配的资产模板"}
                            </EmptyDescription>
                          </EmptyHeader>
                        </Empty>
                      ) : (
                        <div className="grid grid-cols-3 gap-x-[13px] gap-y-4 p-3.5">
                          {filteredAssetTemplates.map((asset) => (
                            <AssetCardItem
                              key={asset.id}
                              asset={asset}
                              is3DMode={false}
                              isDisabled={disabled || atCapacity}
                              isRenaming={renamingAssetId === asset.id}
                              isSelected={selectedCardId === `__asset__:${asset.id}`}
                              renamingAssetDraft={renamingAssetDraft}
                              renameAssetInputRef={renameAssetInputRef}
                              assetFolderRows={assetFolderRows}
                              onDragStartCard={(item) => {
                                onDragPresetStart?.(`__asset__:${item.id}`, "asset", item)
                                beginCardDragHide()
                              }}
                              onDragEndCard={finishPresetDrag}
                              onSelectCard={(item) => setSelectedCardId(`__asset__:${item.id}`)}
                              onDoubleClickCard={handleAssetAdd}
                              onChangeRenameDraft={setRenamingAssetDraft}
                              onCommitRename={(id) => void handleRenameAsset(id)}
                              onCancelRename={() => setRenamingAssetId(null)}
                              onStartRename={(item) => {
                                setRenamingAssetId(item.id)
                                setRenamingAssetDraft(item.name)
                                window.requestAnimationFrame(() => renameAssetInputRef.current?.focus())
                              }}
                              onOpenVersions={openAssetVersionDialog}
                              onMoveFolder={(assetId, folderId) =>
                                void handleMoveAssetFolder(assetId, folderId)
                              }
                              onDelete={requestDeleteAsset}
                            />
                          ))}
                        </div>
                      )}
                    </ScrollArea>
                  </div>
                ) : activeCategory === "suite" ? (
                  <div className="flex min-h-0 min-w-0 flex-1 bg-background">
                    {visibleKitFamilies.length > 0 && (
                      <div className="widgets-tabs-list w-[146px] shrink-0 border-r border-border bg-card/50">
                        <ScrollArea className="h-full [&_[data-slot=scroll-area-viewport]>div]:block! [&_[data-slot=scroll-area-viewport]>div]:w-full">
                          <nav aria-label="套件系列" className="flex flex-col gap-3 px-2 py-2.5">
                            {visibleKitFamilies.map((family) => {
                              const isSelected = activeKitFamily?.id === family.id
                              return (
                                <button
                                  key={family.id}
                                  type="button"
                                  aria-label={family.label}
                                  aria-pressed={isSelected}
                                  onClick={() => {
                                    setKitFamilyId(family.id)
                                    setKitCategory("全部")
                                  }}
                                  className={cn(
                                    "relative h-[74px] w-full overflow-hidden rounded-none border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                    isSelected
                                      ? "border-[#0969bc]"
                                      : "border-[#2c2f36] hover:border-[#0969bc]/70",
                                  )}
                                >
                                  <img
                                    src={kitAssetUrl(family.thumbnail)}
                                    alt=""
                                    loading="lazy"
                                    draggable={false}
                                    className="size-full bg-[#16181c] object-cover"
                                  />
                                  <span className="absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-black/85 via-black/45 to-transparent px-1.5 pt-3 pb-1 text-center text-xs leading-tight text-white">
                                    {family.label}
                                  </span>
                                </button>
                              )
                            })}
                          </nav>
                        </ScrollArea>
                      </div>
                    )}

                    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
                      {activeKitFamily && (
                        <div className="type-container flex shrink-0 flex-wrap items-center gap-2 px-3 pt-2.5 pb-1.5 text-xs">
                          {(activeKitFamily.categories ?? ["全部"]).map((item) => {
                            const isActive = kitCategory === item
                            return (
                              <button
                                key={item}
                                type="button"
                                aria-label={item}
                                aria-pressed={isActive}
                                onClick={() => setKitCategory(item)}
                                className={cn(
                                  "type-label rounded-none px-2 py-0.5 text-xs leading-5 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                  isActive
                                    ? "bg-[#0089ff] text-white"
                                    : "bg-[#1e1e1e] text-[#cccccc] hover:bg-[#2a2a2a] hover:text-white",
                                )}
                              >
                                {item}
                              </button>
                            )
                          })}
                        </div>
                      )}

                      {atCapacity && (
                        <p className="shrink-0 border-b border-border px-3.5 py-1.5 text-xs text-muted-foreground">
                          已达到图层数量上限
                        </p>
                      )}

                      <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:block! [&_[data-slot=scroll-area-viewport]>div]:w-full">
                        {filteredKits.length === 0 ? (
                          <Empty className="py-16">
                            <EmptyHeader>
                              <EmptyDescription>未找到匹配结果</EmptyDescription>
                            </EmptyHeader>
                          </Empty>
                        ) : (
                          <div className="widgets-name-list grid grid-cols-2 gap-x-3 gap-y-4 px-3 py-2.5">
                            {filteredKits.map((entry) => {
                              const isLoading = loadingKitId === entry.id
                              const isDisabled = disabled || atCapacity || loadingKitId !== null
                              const isSelected = selectedCardId === `kit:${entry.id}`
                              return (
                                <button
                                  key={entry.id}
                                  type="button"
                                  disabled={isDisabled}
                                  draggable={!isDisabled}
                                  aria-pressed={isSelected}
                                  aria-label={`${entry.label} · ${entry.familyLabel}`}
                                  title={`${entry.familyLabel} · ${entry.label}`}
                                  onDragStart={(event) => {
                                    if (isDisabled) {
                                      event.preventDefault()
                                      return
                                    }
                                    event.dataTransfer.setData("application/x-dt-kit", entry.id)
                                    event.dataTransfer.setData("text/plain", entry.id)
                                    event.dataTransfer.effectAllowed = "copy"
                                    onDragKitStart?.(entry.id)
                                    beginCardDragHide()
                                  }}
                                  onDragEnd={finishPresetDrag}
                                  onClick={() => setSelectedCardId(`kit:${entry.id}`)}
                                  onDoubleClick={(event) => void handleKitAdd(entry, event)}
                                  className="mold group flex w-full flex-col items-center gap-1.5 rounded-none text-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                                >
                                  <div
                                    className={cn(
                                      "relative h-[98px] w-full overflow-hidden rounded-none border bg-[#16181c] transition-colors",
                                      isSelected
                                        ? "border-[#0089ff] ring-1 ring-[#0089ff]/45"
                                        : "border-[#3f3f46] group-hover:border-[#0089ff]",
                                    )}
                                  >
                                    <img
                                      src={kitAssetUrl(entry.thumbnail)}
                                      alt=""
                                      loading="lazy"
                                      draggable={false}
                                      className="size-full object-contain p-0.5"
                                    />
                                    {isLoading && (
                                      <div className="absolute inset-0 flex items-center justify-center bg-background/70">
                                        <Loader2
                                          className="size-4 animate-spin text-primary"
                                          aria-hidden="true"
                                        />
                                      </div>
                                    )}
                                  </div>
                                  <span className="w-full truncate text-center text-xs text-[#d4d4d8] group-hover:text-white">
                                    {entry.label}
                                  </span>
                                </button>
                              )
                            })}
                          </div>
                        )}
                      </ScrollArea>
                    </div>
                  </div>
                ) : (
                  <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
                    <div className="type-container flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1.5 px-4 pt-3 pb-1 text-[14px]">
                      {subCategories.map((item) => {
                        const isActive = subCategory === item
                        return (
                          <button
                            key={item}
                            type="button"
                            aria-pressed={isActive}
                            onClick={() => {
                              setSubCategory(item)
                              setTertiaryTag("全部")
                            }}
                            className={cn(
                              "type-label transition-colors",
                              isActive
                                ? "font-medium text-[#0089ff]"
                                : "text-[#cccccc] hover:text-white",
                            )}
                          >
                            {item}
                          </button>
                        )
                      })}
                    </div>

                    {activeCategory === "topology" && themeTab === "dark" && (
                      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-4 pt-1 pb-2 text-xs">
                        {TOPOLOGY_ROLE_TAGS.map((tag) => {
                          const isTagActive = tertiaryTag === tag
                          return (
                            <button
                              key={tag}
                              type="button"
                              aria-pressed={isTagActive}
                              onClick={() => setTertiaryTag(tag)}
                              className={cn(
                                "h-5 rounded-[2px] px-2 text-[11px] transition-colors",
                                isTagActive
                                  ? "bg-[#0089ff] font-medium text-white"
                                  : "bg-[#23262c] text-[#cccccc] hover:text-white",
                              )}
                            >
                              {tag}
                            </button>
                          )
                        })}
                      </div>
                    )}

                    {atCapacity && (
                      <p className="shrink-0 border-b border-border px-3.5 py-1.5 text-xs text-muted-foreground">
                        已达到图层数量上限
                      </p>
                    )}

                    <ScrollArea className="min-h-0 flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
                      {activeCategory === "topology" ? (
                        filteredPresets.length === 0 && filteredTopologyKits.length === 0 ? (
                          <Empty className="py-16">
                            <EmptyHeader>
                              <EmptyDescription>
                                {themeTab === "light" ? "浅色主题暂无拓扑组件" : "暂无匹配的拓扑组件"}
                              </EmptyDescription>
                            </EmptyHeader>
                          </Empty>
                        ) : (
                          <div className="widgets-name-list grid grid-cols-3 gap-x-4 gap-y-4 px-4 py-3">
                            {filteredPresets.map((preset) => {
                              const isDisabled = disabled || atCapacity
                              const isSelected = selectedCardId === preset.id
                              return (
                                <button
                                  key={preset.id}
                                  type="button"
                                  disabled={isDisabled}
                                  draggable={!isDisabled}
                                  aria-pressed={isSelected}
                                  aria-label={`${preset.name} · ${preset.subCategory ?? "拓扑"}`}
                                  title={preset.description}
                                  onDragStart={(event) => {
                                    if (isDisabled) {
                                      event.preventDefault()
                                      return
                                    }
                                    event.dataTransfer.setData("application/x-dt-preset", preset.id)
                                    event.dataTransfer.setData("text/plain", preset.id)
                                    event.dataTransfer.effectAllowed = "copy"
                                    onDragPresetStart?.(preset.id, themeTab)
                                    beginCardDragHide()
                                  }}
                                  onDragEnd={finishPresetDrag}
                                  onClick={() => setSelectedCardId(preset.id)}
                                  onDoubleClick={(event) => handlePresetAdd(preset, event)}
                                  className="mold group flex w-full min-w-0 flex-col items-center text-center disabled:pointer-events-none disabled:opacity-50"
                                >
                                  <div
                                    className={cn(
                                      "relative h-[90px] w-full overflow-hidden border bg-[#1e1e1e] transition-colors",
                                      isSelected
                                        ? "border-[#0089ff] ring-1 ring-[#0089ff]/45"
                                        : "border-[#545556] group-hover:border-[#0089ff]",
                                    )}
                                  >
                                    <PresetThumbnail
                                      preset={preset}
                                      light={themeTab === "light"}
                                    />
                                  </div>
                                  <span className="w-full truncate px-[5px] pt-[10px] pb-[5px] text-center text-[12px] leading-[16px] text-[#cccccc] group-hover:text-white">
                                    {preset.name}
                                  </span>
                                </button>
                              )
                            })}
                            {filteredTopologyKits.map((entry) => {
                              const isLoading = loadingKitId === entry.id
                              const isDisabled = disabled || atCapacity || loadingKitId !== null
                              const isSelected = selectedCardId === `kit:${entry.id}`
                              return (
                                <button
                                  key={entry.id}
                                  type="button"
                                  disabled={isDisabled}
                                  draggable={!isDisabled}
                                  aria-pressed={isSelected}
                                  aria-label={`${entry.label} · 污水厂`}
                                  title={`污水厂 · ${entry.label}`}
                                  onDragStart={(event) => {
                                    if (isDisabled) {
                                      event.preventDefault()
                                      return
                                    }
                                    event.dataTransfer.setData("application/x-dt-kit", entry.id)
                                    event.dataTransfer.setData("text/plain", entry.id)
                                    event.dataTransfer.effectAllowed = "copy"
                                    onDragKitStart?.(entry.id)
                                    beginCardDragHide()
                                  }}
                                  onDragEnd={finishPresetDrag}
                                  onClick={() => setSelectedCardId(`kit:${entry.id}`)}
                                  onDoubleClick={(event) => void handleKitAdd(entry, event)}
                                  className="mold group flex w-full min-w-0 flex-col items-center text-center disabled:pointer-events-none disabled:opacity-50"
                                >
                                  <div
                                    className={cn(
                                      "relative h-[90px] w-full overflow-hidden border bg-[#1e1e1e] transition-colors",
                                      isSelected
                                        ? "border-[#0089ff] ring-1 ring-[#0089ff]/45"
                                        : "border-[#545556] group-hover:border-[#0089ff]",
                                    )}
                                  >
                                    <img
                                      src={kitAssetUrl(entry.thumbnail)}
                                      alt=""
                                      loading="lazy"
                                      draggable={false}
                                      className="size-full object-contain p-0.5"
                                    />
                                    {isLoading && (
                                      <div className="absolute inset-0 flex items-center justify-center bg-background/70">
                                        <Loader2
                                          className="size-4 animate-spin text-primary"
                                          aria-hidden="true"
                                        />
                                      </div>
                                    )}
                                  </div>
                                  <span className="w-full truncate px-[5px] pt-[10px] pb-[5px] text-center text-[12px] leading-[16px] text-[#cccccc] group-hover:text-white">
                                    {entry.label}
                                  </span>
                                </button>
                              )
                            })}
                          </div>
                        )
                      ) : filteredPresets.length === 0 && filteredAllSearchKits.length === 0 ? (
                        <Empty className="py-16">
                          <EmptyHeader>
                            <EmptyDescription>没有匹配的预设组件</EmptyDescription>
                          </EmptyHeader>
                        </Empty>
                      ) : (
                        <div className="widgets-name-list grid grid-cols-3 gap-x-4 gap-y-4 px-4 py-3">
                          {filteredPresets.map((preset) => {
                            const isDisabled = disabled || atCapacity
                            const isSelected = selectedCardId === preset.id
                            return (
                              <button
                                key={preset.id}
                                type="button"
                                disabled={isDisabled}
                                draggable={!isDisabled}
                                aria-pressed={isSelected}
                                title={
                                  preset.category === "3d" || preset.subCategory === "3D地图"
                                    ? preset.name
                                    : preset.description
                                }
                                onDragStart={(event) => {
                                  if (isDisabled) {
                                    event.preventDefault()
                                    return
                                  }
                                  event.dataTransfer.setData("application/x-dt-preset", preset.id)
                                  event.dataTransfer.setData("text/plain", preset.id)
                                  event.dataTransfer.effectAllowed = "copy"
                                  onDragPresetStart?.(preset.id, themeTab)
                                  beginCardDragHide()
                                }}
                                onDragEnd={finishPresetDrag}
                                onClick={() => setSelectedCardId(preset.id)}
                                onDoubleClick={(event) => handlePresetAdd(preset, event)}
                                className="mold group flex w-full min-w-0 flex-col items-center text-center disabled:pointer-events-none disabled:opacity-50"
                              >
                                <div
                                  className={cn(
                                    "relative h-[90px] w-full overflow-hidden border transition-colors",
                                    isSelected
                                      ? "border-[#0089ff] ring-1 ring-[#0089ff]/45"
                                      : "group-hover:border-[#0089ff]",
                                    themeTab === "light"
                                      ? cn("bg-[#eef2f6]", !isSelected && "border-[var(--thumb-card-border)]")
                                      : cn("bg-[#1e1e1e]", !isSelected && "border-[#545556]"),
                                  )}
                                >
                                  <PresetThumbnail
                                    preset={preset}
                                    light={themeTab === "light"}
                                  />
                                  {((activeCategory === "map" &&
                                    WHALETWIN_MAP_CROSS_LIST_SET.has(preset.id)) ||
                                    (preset.category === "map" &&
                                      MAP_BASE_BADGE_IDS.has(preset.id))) && (
                                    <span
                                      aria-hidden="true"
                                      data-map-corner-ribbon={
                                        WHALETWIN_MAP_CROSS_LIST_SET.has(preset.id) ? "3D" : "基"
                                      }
                                      className="pointer-events-none absolute top-0 right-0 size-[28px] overflow-hidden select-none"
                                    >
                                      <svg
                                        viewBox="0 0 28 28"
                                        className="size-full"
                                        aria-hidden="true"
                                      >
                                        <polygon
                                          points="0,0 28,0 28,28"
                                          fill={
                                            WHALETWIN_MAP_CROSS_LIST_SET.has(preset.id)
                                              ? "#0ea5e9"
                                              : "#1677ff"
                                          }
                                        />
                                        <text
                                          x="19"
                                          y="9"
                                          transform="rotate(45 19 9)"
                                          textAnchor="middle"
                                          dominantBaseline="central"
                                          fill="#ffffff"
                                          fontSize="9"
                                          fontWeight="600"
                                        >
                                          {WHALETWIN_MAP_CROSS_LIST_SET.has(preset.id)
                                            ? "3D"
                                            : "基"}
                                        </text>
                                      </svg>
                                    </span>
                                  )}
                                </div>
                                <span className="w-full truncate px-[5px] pt-[10px] pb-[5px] text-center text-[12px] leading-[16px] text-[#cccccc] group-hover:text-white">
                                  {preset.name}
                                </span>
                              </button>
                            )
                          })}
                          {filteredAllSearchKits.map((entry) => {
                            const isLoading = loadingKitId === entry.id
                            const isDisabled = disabled || atCapacity || loadingKitId !== null
                            const isSelected = selectedCardId === `kit:${entry.id}`
                            const badgeLabel =
                              entry.familyId === "wastewater" ? "污水厂" : entry.familyLabel
                            return (
                              <button
                                key={`all-kit:${entry.id}`}
                                type="button"
                                disabled={isDisabled}
                                draggable={!isDisabled}
                                aria-pressed={isSelected}
                                aria-label={`${entry.label} · ${badgeLabel}`}
                                title={`${badgeLabel} · ${entry.label}`}
                                onDragStart={(event) => {
                                  if (isDisabled) {
                                    event.preventDefault()
                                    return
                                  }
                                  event.dataTransfer.setData("application/x-dt-kit", entry.id)
                                  event.dataTransfer.setData("text/plain", entry.id)
                                  event.dataTransfer.effectAllowed = "copy"
                                  onDragKitStart?.(entry.id)
                                  beginCardDragHide()
                                }}
                                onDragEnd={finishPresetDrag}
                                onClick={() => setSelectedCardId(`kit:${entry.id}`)}
                                onDoubleClick={(event) => void handleKitAdd(entry, event)}
                                className="mold group flex w-full min-w-0 flex-col items-center text-center disabled:pointer-events-none disabled:opacity-50"
                              >
                                <div
                                  className={cn(
                                    "relative h-[90px] w-full overflow-hidden border bg-[#1e1e1e] transition-colors",
                                    isSelected
                                      ? "border-[#0089ff] ring-1 ring-[#0089ff]/45"
                                      : "border-[#545556] group-hover:border-[#0089ff]",
                                  )}
                                >
                                  <img
                                    src={kitAssetUrl(entry.thumbnail)}
                                    alt=""
                                    loading="lazy"
                                    draggable={false}
                                    className="size-full object-contain p-0.5"
                                  />
                                  {isLoading && (
                                    <div className="absolute inset-0 flex items-center justify-center bg-background/70">
                                      <Loader2
                                        className="size-4 animate-spin text-primary"
                                        aria-hidden="true"
                                      />
                                    </div>
                                  )}
                                </div>
                                <span className="w-full truncate px-[5px] pt-[10px] pb-[5px] text-center text-[12px] leading-[16px] text-[#cccccc] group-hover:text-white">
                                  {entry.label}
                                </span>
                              </button>
                            )
                          })}
                        </div>
                      )}
                    </ScrollArea>
                  </div>
                )}
              </div>
            )}
          </section>
        )}
      </aside>
      <AlertDialog
        open={assetConfirm !== null}
        onOpenChange={(open) => {
          if (!open) setAssetConfirm(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {assetConfirm?.kind === "delete-folder"
                ? "确认删除文件夹及其子项？"
                : assetConfirm?.kind === "empty-trash"
                  ? "确认清空资产回收站？"
                  : assetConfirm?.kind === "purge-asset" || assetConfirm?.kind === "purge-folder"
                    ? "确认彻底删除？"
                    : "确认删除资产？"}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="grid gap-2 text-sm text-muted-foreground">
                <p>
                  {assetConfirm?.kind === "delete-folder"
                    ? `将文件夹「${assetConfirm.folder.name}」及其所有子文件夹与 ${assetConfirm.descendantCount} 项资产移入回收站。`
                    : assetConfirm?.kind === "batch-delete"
                      ? `将选中的 ${assetConfirm.ids.length} 项资产移入回收站，可在回收站恢复。`
                      : assetConfirm?.kind === "delete-asset"
                        ? `将资产「${assetConfirm.asset.name}」移入回收站，可在回收站恢复。`
                        : assetConfirm?.kind === "purge-folder"
                          ? `彻底删除文件夹「${assetConfirm.name}」及其下属资产后无法恢复。`
                          : assetConfirm?.kind === "purge-asset"
                            ? `彻底删除资产「${assetConfirm.name}」后无法恢复。`
                            : "清空后回收站内全部文件夹与资产将永久删除，无法恢复。"}
                </p>
                {assetConfirm &&
                  (assetConfirm.kind === "delete-asset" ||
                    assetConfirm.kind === "purge-asset" ||
                    assetConfirm.kind === "delete-folder" ||
                    assetConfirm.kind === "purge-folder") && (() => {
                    const targetId =
                      assetConfirm.kind === "delete-asset"
                        ? assetConfirm.asset.id
                        : assetConfirm.kind === "delete-folder"
                          ? assetConfirm.folder.id
                          : assetConfirm.id
                    const activeKey = `${assetConfirm.kind}:${targetId}`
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
                      <div className="grid gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-xs text-amber-700 dark:text-amber-300">
                        <div className="flex items-center gap-1 font-medium">
                          <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                          <span>正被 {refs.length} 个项目引用：</span>
                        </div>
                        <ul className="grid gap-0.5">
                          {refs.map((r) => (
                            <li key={r.projectId} className="flex flex-wrap items-center gap-1">
                              <span>{r.projectName}</span>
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
            <AlertDialogAction onClick={() => void executeAssetConfirm()}>
              确认
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={versionDialog !== null}
        onOpenChange={(open) => {
          if (!open) setVersionDialog(null)
        }}
      >
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>版本历史：{versionDialog?.asset.name}</DialogTitle>
            <DialogDescription>可查看历次变更快照并一键回滚为新版本。</DialogDescription>
          </DialogHeader>
          {versionDialog?.loading ? (
            <p className="py-4 text-xs text-muted-foreground">正在加载版本记录...</p>
          ) : versionDialog?.error ? (
            <p className="py-4 text-xs text-destructive">{versionDialog.error}</p>
          ) : (versionDialog?.items.length ?? 0) === 0 ? (
            <p className="py-4 text-xs text-muted-foreground">暂无历史版本记录。</p>
          ) : (
            <ScrollArea className="max-h-72 pr-2">
              <div className="grid gap-2">
                {versionDialog?.items.map((ver, idx) => (
                  <div
                    key={ver.id}
                    className="flex items-start justify-between gap-2 rounded-md border border-border bg-card p-2.5 text-xs"
                  >
                    <div className="grid gap-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={idx === 0 ? "default" : "secondary"} className="h-4 px-1 text-[10px]">
                          v{ver.versionNumber}
                        </Badge>
                        <span className="font-medium">{ver.name}</span>
                      </div>
                      <span className="text-[11px] text-muted-foreground">
                        {ver.changeNote || "无说明"} · {ver.createdBy || "本地用户"} ·{" "}
                        {formatAssetByteSize(ver.payloadByteLen)}
                      </span>
                    </div>
                    {idx > 0 && versionDialog && (
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        onClick={() => void handleRestoreAssetVersion(versionDialog.asset, ver)}
                      >
                        恢复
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
    </TooltipProvider>
  )
}
