import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react"
import { ArrowDown, ArrowUp, Loader2, X } from "lucide-react"
import {
  OpResourceLocateIcon,
  OpResourceReplaceIcon,
} from "@/components/OperationMenuIcons"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  IMAGE_REPLACE_ACCEPT,
  VIDEO_REPLACE_ACCEPT,
  collectProjectResources,
  extractResourceDisplayName,
  formatResourceBytes,
  formatResourceResolution,
  formatVideoBitRate,
  probeProjectResourceMetadata,
  sortProjectResources,
  type ProjectResourceEntry,
  type ProjectResourceSortOrder,
  type ProjectResourceSortProp,
  type ProjectResourceTab,
} from "@/lib/projectResourceCheck"
import { collectKitTextureUrls } from "@/kits/runtime"
import type { DataSourceDef } from "@/lib/api"
import { isWhaleTwinPreset, type EditableBoard, type EditableLayer } from "@/lib/editorTypes"
import type { ReferenceKitPiece, ReferenceKitWidget } from "@/kits/types"
import type { Cuboid } from "@/lib/projects"
import {
  ENU_ORIGIN_WARN_DISTANCE_M,
  clampWebMercatorLat,
  enuOriginDistanceM,
  localOriginDistanceM,
} from "@/lib/gisGuards"
import { isBlockedTestImageryUrl } from "@/lib/testImageryPolicy"
import type { TwinSceneDocumentFields } from "@/lib/twinSceneTypes"
import { cn } from "@/lib/utils"

export type AssetCheckSeverity = "error" | "warn"
export type AssetBoardRole = "board" | "fore" | "back"
export type AssetScanOptions = {
  mode?: "draft" | "production"
}

const GIS_IMAGERY_PIECE_TYPES = new Set(["gis-imagery", "gisImagery", "map", "bottomImaLayer"])

const TEST_IMAGERY_URL_KEYS = [
  "urlTemplate",
  "url_template",
  "url",
  "imageAddress",
  "image-address",
  "baseMapUrl",
] as const

function isTruthyTestFlag(val: unknown): boolean {
  if (val === true || val === 1) return true
  if (typeof val === "string") {
    const normalized = val.trim().toLowerCase()
    return normalized === "true" || normalized === "1"
  }
  return false
}

function hasTestImageryProps(props: Record<string, unknown> | undefined | null): boolean {
  if (!props || typeof props !== "object") return false
  if (isTruthyTestFlag(props.isTestImagery) || isTruthyTestFlag(props["is-test-imagery"])) {
    return true
  }
  return TEST_IMAGERY_URL_KEYS.some((key) => isBlockedTestImageryUrl(props[key]))
}

export type AssetCheckIssue = {
  id: string
  severity: AssetCheckSeverity
  boardId: string
  boardName: string
  role: AssetBoardRole
  layerId?: string
  layerName?: string
  category: string
  message: string
}

const DATA_URL_LARGE_BYTES = 500 * 1024
const LAYER_JSON_LARGE_BYTES = 512 * 1024

function isBuiltinKitAssetUrl(url: string): boolean {
  const lower = url.trim().toLowerCase()
  return lower.startsWith("/kits/") || lower.startsWith("./kits/") || lower.startsWith("kits/")
}

function readPanelBackgroundImage(obj: unknown): string | undefined {
  if (!obj || typeof obj !== "object") return undefined
  const val = (obj as { panelBackgroundImage?: unknown }).panelBackgroundImage
  return typeof val === "string" && val.trim() ? val : undefined
}

function isTemporaryAssetUrl(url: string): boolean {
  const lower = url.trim().toLowerCase()
  if (isBuiltinKitAssetUrl(lower)) return false
  return lower.startsWith("blob:") || lower.startsWith("dt-media://")
}

function isDataAssetUrl(url: string): boolean {
  return url.trim().toLowerCase().startsWith("data:")
}

export function scanProjectAssets(
  boards: EditableBoard[],
  foreboard?: EditableBoard | null,
  backboard?: EditableBoard | null,
  dataSources: DataSourceDef[] = [],
  options?: AssetScanOptions,
): AssetCheckIssue[] {
  const mode = options?.mode ?? "draft"
  const issues: AssetCheckIssue[] = []
  const seenBoardIds = new Set<string>()
  let issueSeq = 0
  const nextId = () => `asset-issue-${++issueSeq}`

  const boardEntries: { board: EditableBoard; role: AssetBoardRole }[] = [
    ...boards.map((board) => ({ board, role: "board" as const })),
    ...(foreboard ? [{ board: foreboard, role: "fore" as const }] : []),
    ...(backboard ? [{ board: backboard, role: "back" as const }] : []),
  ]

  for (const { board, role } of boardEntries) {
    if (seenBoardIds.has(board.id)) {
      issues.push({
        id: nextId(),
        severity: "error",
        boardId: board.id,
        boardName: board.name,
        role,
        category: "看板结构",
        message: `存在重复的看板 ID「${board.id}」`,
      })
    }
    seenBoardIds.add(board.id)

    const bgUrl = board.settings?.backgroundMediaUrl?.trim() ?? ""
    if (bgUrl) {
      if (isTemporaryAssetUrl(bgUrl)) {
        issues.push({
          id: nextId(),
          severity: "warn",
          boardId: board.id,
          boardName: board.name,
          role,
          category: "看板背景",
          message: `背景资源「${bgUrl.slice(0, 48)}」为临时本地引用，保存后请确认是否持久化`,
        })
      } else if (isDataAssetUrl(bgUrl) && bgUrl.length > DATA_URL_LARGE_BYTES) {
        issues.push({
          id: nextId(),
          severity: "warn",
          boardId: board.id,
          boardName: board.name,
          role,
          category: "资源体积",
          message: `看板背景内联 dataURL 过大（${Math.round(bgUrl.length / 1024)} KB > 500 KB）`,
        })
      }
    }

    const coverUrl = board.settings?.coverDataUrl?.trim() ?? ""
    if (isDataAssetUrl(coverUrl) && coverUrl.length > DATA_URL_LARGE_BYTES) {
      issues.push({
        id: nextId(),
        severity: "warn",
        boardId: board.id,
        boardName: board.name,
        role,
        category: "资源体积",
        message: `看板封面截图过大（${Math.round(coverUrl.length / 1024)} KB > 500 KB）`,
      })
    }

    const pushTestImageryIssue = (
      label: string,
      layerId?: string,
      layerName?: string,
    ) => {
      issues.push({
        id: nextId(),
        severity: mode === "production" ? "error" : "warn",
        boardId: board.id,
        boardName: board.name,
        role,
        ...(layerId ? { layerId } : {}),
        ...(layerName ? { layerName } : {}),
        category: "GIS底图",
        message:
          mode === "production"
            ? `影像图层「${label}」使用了测试影像，测试影像禁止用于生产发布或部署导出`
            : `影像图层「${label}」使用了测试底图，正式发布前建议更换为正式影像服务`,
      })
    }

    const inspectKitPiecesForTestImagery = (
      pieces: ReferenceKitPiece[] | undefined,
      ownerLayerId?: string,
      ownerLayerName?: string,
    ) => {
      if (!Array.isArray(pieces)) return
      for (const piece of pieces) {
        if (!piece || typeof piece !== "object") continue
        const kind = piece.type ?? piece.widgetType ?? ""
        if (
          GIS_IMAGERY_PIECE_TYPES.has(kind) &&
          (hasTestImageryProps(piece.options) || hasTestImageryProps(piece.privateData))
        ) {
          pushTestImageryIssue(
            piece.name?.trim() || piece.uid || ownerLayerName || ownerLayerId || "GIS影像",
            ownerLayerId,
            ownerLayerName,
          )
        }
        if (Array.isArray(piece.pieces) && piece.pieces.length > 0) {
          inspectKitPiecesForTestImagery(piece.pieces, ownerLayerId, ownerLayerName)
        }
      }
    }

    const inspectKitWidgetForTestImagery = (
      widget: ReferenceKitWidget | undefined,
      ownerLayerId?: string,
      ownerLayerName?: string,
    ) => {
      if (!widget || typeof widget !== "object") return
      const kind = widget.type ?? widget.widgetType ?? ""
      if (
        GIS_IMAGERY_PIECE_TYPES.has(kind) &&
        (hasTestImageryProps(widget.options) || hasTestImageryProps(widget.privateData))
      ) {
        pushTestImageryIssue(
          widget.name?.trim() || widget.uid || ownerLayerName || ownerLayerId || "GIS影像",
          ownerLayerId,
          ownerLayerName,
        )
      }
      inspectKitPiecesForTestImagery(widget.pieces, ownerLayerId, ownerLayerName)
      inspectKitPiecesForTestImagery(widget.pieceData, ownerLayerId, ownerLayerName)
      if (Array.isArray(widget.widgets)) {
        for (const child of widget.widgets) {
          inspectKitWidgetForTestImagery(child, ownerLayerId, ownerLayerName)
        }
      }
    }

    const inspectLayerGisImagery = (
      layer: EditableLayer | Cuboid,
      fallbackLayerId?: string,
      fallbackLayerName?: string,
    ) => {
      const targetLayerId = layer.id ?? fallbackLayerId
      const targetLayerName = layer.name?.trim() || layer.id || fallbackLayerName
      const extKind =
        layer.nodeExt && typeof layer.nodeExt === "object"
          ? ((layer.nodeExt.nodeKind as string | undefined) ??
            (layer.nodeExt.kind as string | undefined))
          : undefined
      if (
        (layer.nodeKind === "gisImagery" || extKind === "gisImagery") &&
        hasTestImageryProps(layer.nodeExt)
      ) {
        pushTestImageryIssue(targetLayerName || "GIS影像", targetLayerId, targetLayerName)
      }
      if (layer.kit?.source) {
        inspectKitWidgetForTestImagery(layer.kit.source, targetLayerId, targetLayerName)
      }
      if (layer.twinScene?.cuboids) {
        for (const nested of layer.twinScene.cuboids) {
          if (nested.twinScene) {
            inspectTwinDoc(nested.twinScene, targetLayerId, targetLayerName)
          }
          inspectLayerGisImagery(nested, targetLayerId, targetLayerName)
        }
      }
    }

    const inspectTwinDoc = (
      twinDoc: TwinSceneDocumentFields | null | undefined,
      layerId?: string,
      layerName?: string,
    ) => {
      if (!twinDoc) return
      const worldOrigin = twinDoc.sceneSettings?.worldOrigin
      if (worldOrigin) {
        const baseLon = typeof worldOrigin.lon === "number" ? worldOrigin.lon : 120.0
        const baseLat = typeof worldOrigin.lat === "number" ? worldOrigin.lat : 30.28
        const baseAlt = typeof worldOrigin.alt === "number" ? worldOrigin.alt : 0
        for (const preset of worldOrigin.presets ?? []) {
          const presetDist = enuOriginDistanceM(
            preset.lon,
            preset.lat,
            preset.alt ?? 0,
            baseLon,
            baseLat,
            baseAlt,
          )
          if (presetDist > ENU_ORIGIN_WARN_DISTANCE_M) {
            issues.push({
              id: nextId(),
              severity: "warn",
              boardId: board.id,
              boardName: board.name,
              role,
              ...(layerId ? { layerId } : {}),
              ...(layerName ? { layerName } : {}),
              category: "站心坐标",
              message: `站心预设「${preset.name || `${preset.lon.toFixed(4)},${preset.lat.toFixed(4)}`}」距 ENU 原点 ${presetDist.toFixed(0)}m > ${ENU_ORIGIN_WARN_DISTANCE_M}m，可能出现浮点精度抖动`,
            })
          }
        }
      }
      for (const node of twinDoc.nodes ?? []) {
        const props = node.props ?? {}
        if (node.kind === "tiles3d") {
          const url = typeof props.tilesetUrl === "string" ? props.tilesetUrl.trim() : ""
          if (/\.osgb(\?.*)?$/i.test(url)) {
            issues.push({
              id: nextId(),
              severity: "error",
              boardId: board.id,
              boardName: board.name,
              role,
              ...(layerId ? { layerId } : {}),
              ...(layerName ? { layerName } : {}),
              category: "3D格式",
              message: `3D Tiles 节点「${node.name || node.id}」引用了原始 .osgb 文件，需先使用 GISBox 转换为 tileset.json`,
            })
          }
        }
        if (node.kind === "gisImagery") {
          if (hasTestImageryProps(props)) {
            pushTestImageryIssue(node.name || node.id, layerId, layerName)
          }
          const proj = props.projection
          if (!proj || proj === "webMercator") {
            const south = typeof props.southDeg === "number" ? props.southDeg : -85
            const north = typeof props.northDeg === "number" ? props.northDeg : 85
            if (clampWebMercatorLat(south).clamped || clampWebMercatorLat(north).clamped) {
              issues.push({
                id: nextId(),
                severity: "warn",
                boardId: board.id,
                boardName: board.name,
                role,
                ...(layerId ? { layerId } : {}),
                ...(layerName ? { layerName } : {}),
                category: "GIS坐标",
                message: `影像图层「${node.name || node.id}」的 Web Mercator 纬度超出 ±85° 安全范围，运行时将自动钳位`,
              })
            }
          }
        }
        const localDist = localOriginDistanceM(node.position ?? [0, 0, 0])
        const enuDist =
          node.independentOrigin?.enabled &&
          worldOrigin &&
          typeof worldOrigin.lon === "number" &&
          typeof worldOrigin.lat === "number"
            ? enuOriginDistanceM(
                node.independentOrigin.lon ?? worldOrigin.lon,
                node.independentOrigin.lat ?? worldOrigin.lat,
                node.independentOrigin.alt ?? (worldOrigin.alt ?? 0),
                worldOrigin.lon,
                worldOrigin.lat,
                worldOrigin.alt ?? 0,
              )
            : 0
        if (Math.max(localDist, enuDist) > ENU_ORIGIN_WARN_DISTANCE_M) {
          issues.push({
            id: nextId(),
            severity: "warn",
            boardId: board.id,
            boardName: board.name,
            role,
            ...(layerId ? { layerId } : {}),
            ...(layerName ? { layerName } : {}),
            category: "站心坐标",
            message: `3D 节点「${node.name || node.id}」距 ENU 原点超过 ${ENU_ORIGIN_WARN_DISTANCE_M}m，可能出现浮点精度抖动`,
          })
        }
      }
    }

    if (board.scene.view === "scene") {
      inspectTwinDoc(board.scene)
    }

    const seenLayerIds = new Set<string>()
    for (const layer of board.scene.cuboids) {
      const layerName = layer.name?.trim() || layer.id
      if (seenLayerIds.has(layer.id)) {
        issues.push({
          id: nextId(),
          severity: "error",
          boardId: board.id,
          boardName: board.name,
          role,
          layerId: layer.id,
          layerName,
          category: "图层结构",
          message: `存在重复的图层 ID「${layer.id}」`,
        })
      }
      seenLayerIds.add(layer.id)

      if (layer.media) {
        const srcs = Array.isArray(layer.media.srcs) ? layer.media.srcs.filter((s) => typeof s === "string" && s.trim()) : []
        const extraKitMediaUrls = [
          layer.media.selectedSrc,
          layer.media.backgroundSrc,
          layer.kit?.bgImage,
          readPanelBackgroundImage(layer.kit),
          readPanelBackgroundImage(layer),
        ].filter((u): u is string => typeof u === "string" && Boolean(u.trim()))
        const hasBuiltinKitMedia =
          Boolean(layer.kit) &&
          (layer.media.kind === "monitor" ||
            extraKitMediaUrls.some(isBuiltinKitAssetUrl) ||
            collectKitTextureUrls(layer).some(isBuiltinKitAssetUrl))
        if (srcs.length === 0 && !hasBuiltinKitMedia) {
          issues.push({
            id: nextId(),
            severity: "error",
            boardId: board.id,
            boardName: board.name,
            role,
            layerId: layer.id,
            layerName,
            category: "媒体资源",
            message: "媒体组件未配置有效的资源地址",
          })
        } else {
          for (const src of srcs) {
            if (isBuiltinKitAssetUrl(src)) continue
            if (isTemporaryAssetUrl(src)) {
              issues.push({
                id: nextId(),
                severity: "warn",
                boardId: board.id,
                boardName: board.name,
                role,
                layerId: layer.id,
                layerName,
                category: "媒体资源",
                message: `媒体地址「${src.slice(0, 48)}」为临时引用`,
              })
            } else if (isDataAssetUrl(src) && src.length > DATA_URL_LARGE_BYTES) {
              issues.push({
                id: nextId(),
                severity: "warn",
                boardId: board.id,
                boardName: board.name,
                role,
                layerId: layer.id,
                layerName,
                category: "资源体积",
                message: `内联媒体数据过大（${Math.round(src.length / 1024)} KB > 500 KB）`,
              })
            }
          }
        }
      }

      if (layer.kit) {
        const kitPanelBg = readPanelBackgroundImage(layer.kit)
        const layerPanelBg = readPanelBackgroundImage(layer)
        const kitUrls = new Set<string>([
          ...collectKitTextureUrls(layer),
          ...(typeof layer.kit.bgImage === "string" ? [layer.kit.bgImage] : []),
          ...(kitPanelBg ? [kitPanelBg] : []),
          ...(layerPanelBg ? [layerPanelBg] : []),
        ])
        for (const rawUrl of kitUrls) {
          const url = rawUrl.trim()
          if (!url || isBuiltinKitAssetUrl(url)) continue
          if (isTemporaryAssetUrl(url)) {
            issues.push({
              id: nextId(),
              severity: "warn",
              boardId: board.id,
              boardName: board.name,
              role,
              layerId: layer.id,
              layerName,
              category: "媒体资源",
              message: `套件资源「${url.slice(0, 48)}」为临时引用`,
            })
          } else if (isDataAssetUrl(url) && url.length > DATA_URL_LARGE_BYTES) {
            issues.push({
              id: nextId(),
              severity: "warn",
              boardId: board.id,
              boardName: board.name,
              role,
              layerId: layer.id,
              layerName,
              category: "资源体积",
              message: `套件内联资源过大（${Math.round(url.length / 1024)} KB > 500 KB）`,
            })
          }
        }
      }

      if (layer.chart) {
        const data = layer.chart.data && typeof layer.chart.data === "object"
          ? (layer.chart.data as Record<string, unknown>)
          : {}
        const rows = Array.isArray(data.rows) ? data.rows : []
        const sourceMode = data.sourceMode
        const publicSourceId =
          sourceMode === "local"
            ? ""
            : typeof data.publicSourceId === "string"
              ? data.publicSourceId.trim()
              : ""
        if (rows.length === 0 && !publicSourceId) {
          issues.push({
            id: nextId(),
            severity: "warn",
            boardId: board.id,
            boardName: board.name,
            role,
            layerId: layer.id,
            layerName,
            category: "图表数据",
            message: "图表组件数据集为空且未绑定公共数据源",
          })
        } else if (publicSourceId && !dataSources.some((ds) => ds.id === publicSourceId)) {
          issues.push({
            id: nextId(),
            severity: "error",
            boardId: board.id,
            boardName: board.name,
            role,
            layerId: layer.id,
            layerName,
            category: "图表数据",
            message: `图表引用的公共数据源「${publicSourceId}」不存在`,
          })
        }
      }

      if (isWhaleTwinPreset(layer.presetId) && !layer.twinScene) {
        issues.push({
          id: nextId(),
          severity: "error",
          boardId: board.id,
          boardName: board.name,
          role,
          layerId: layer.id,
          layerName,
          category: "3D场景",
          message: "鲸孪生组件缺少有效的 3D 场景数据 (twinScene)",
        })
      }

      if (layer.twinScene) {
        inspectTwinDoc(layer.twinScene, layer.id, layerName)
      }
      inspectLayerGisImagery(layer)
      if (board.scene.view === "scene") {
        const layerDist = localOriginDistanceM(layer.center)
        if (layerDist > ENU_ORIGIN_WARN_DISTANCE_M) {
          issues.push({
            id: nextId(),
            severity: "warn",
            boardId: board.id,
            boardName: board.name,
            role,
            layerId: layer.id,
            layerName,
            category: "站心坐标",
            message: `3D 图层「${layerName}」距场景原点 ${layerDist.toFixed(0)}m > ${ENU_ORIGIN_WARN_DISTANCE_M}m`,
          })
        }
      }

      try {
        const payloadBytes = JSON.stringify(layer).length
        if (payloadBytes > LAYER_JSON_LARGE_BYTES) {
          issues.push({
            id: nextId(),
            severity: "warn",
            boardId: board.id,
            boardName: board.name,
            role,
            layerId: layer.id,
            layerName,
            category: "资源体积",
            message: `组件配置体积过大（${Math.round(payloadBytes / 1024)} KB > 512 KB），可能影响加载速度`,
          })
        }
      } catch {
        // ignore unserializable check
      }
    }
  }

  return issues
}

export type AssetCheckModalProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
  boards: EditableBoard[]
  foreboard?: EditableBoard | null
  backboard?: EditableBoard | null
  dataSources?: DataSourceDef[]
  onJumpToLayer: (boardId: string, role: AssetBoardRole, layerId?: string) => void
  onReplaceAsset?: (
    entry: ProjectResourceEntry,
    file: File,
  ) => Promise<string | null | undefined> | string | null | undefined
}

function nextSortState(
  currentProp: ProjectResourceSortProp,
  currentOrder: ProjectResourceSortOrder,
  clickedProp: ProjectResourceSortProp,
): { prop: ProjectResourceSortProp; order: ProjectResourceSortOrder } {
  if (currentProp !== clickedProp) {
    return { prop: clickedProp, order: "descending" }
  }
  if (currentOrder === "descending") return { prop: clickedProp, order: "ascending" }
  if (currentOrder === "ascending") return { prop: clickedProp, order: null }
  return { prop: clickedProp, order: "descending" }
}

function SortCaret({ active, order }: { active: boolean; order: ProjectResourceSortOrder }) {
  return (
    <span className="ml-1 inline-flex flex-col leading-none">
      <ArrowUp
        aria-hidden="true"
        className={cn(
          "size-2.5 -mb-0.5",
          active && order === "ascending" ? "text-foreground" : "text-muted-foreground/45",
        )}
      />
      <ArrowDown
        aria-hidden="true"
        className={cn(
          "size-2.5 -mt-0.5",
          active && order === "descending" ? "text-foreground" : "text-muted-foreground/45",
        )}
      />
    </span>
  )
}

export function AssetCheckModal(props: AssetCheckModalProps) {
  const { open, onOpenChange } = props
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex h-[408px] max-h-[82dvh] w-[764px] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[764px]"
      >
        <DialogHeader className="relative flex shrink-0 flex-row items-center justify-between border-b border-border px-5 py-3 pr-11">
          <DialogTitle className="text-sm font-medium">项目素材</DialogTitle>
          <DialogDescription className="sr-only">
            项目素材检查：查看、定位并替换项目中的图片、视频和鲸孪生素材。
          </DialogDescription>
          <DialogClose asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="关闭"
              className="absolute top-2 right-3 text-muted-foreground hover:text-foreground"
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </DialogHeader>
        {open ? <AssetCheckModalBody {...props} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function AssetCheckModalBody({
  onOpenChange,
  boards,
  foreboard = null,
  backboard = null,
  onJumpToLayer,
  onReplaceAsset,
}: AssetCheckModalProps) {
  const baseEntries = useMemo(
    () => collectProjectResources(boards, foreboard, backboard),
    [boards, foreboard, backboard],
  )
  const [activeTab, setActiveTab] = useState<ProjectResourceTab>("image")
  const [loading, setLoading] = useState(() => baseEntries.length > 0)
  const [resources, setResources] = useState<ProjectResourceEntry[]>(() => baseEntries)
  const [sortState, setSortState] = useState<{
    prop: ProjectResourceSortProp
    order: ProjectResourceSortOrder
  }>({ prop: "resolution", order: "descending" })
  const [replaceTarget, setReplaceTarget] = useState<ProjectResourceEntry | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (baseEntries.length === 0) return
    const controller = new AbortController()
    void Promise.all(
      baseEntries.map(async (entry) => {
        const meta = await probeProjectResourceMetadata(entry, controller.signal)
        return { ...entry, ...meta }
      }),
    ).then((enriched) => {
      if (controller.signal.aborted) return
      setResources(enriched)
      setLoading(false)
    })

    return () => {
      controller.abort()
    }
  }, [baseEntries])

  const tabRows = useMemo(() => {
    const filtered = resources.filter((item) => item.tab === activeTab)
    return sortProjectResources(filtered, sortState.prop, sortState.order)
  }, [resources, activeTab, sortState])

  const handleSortClick = (prop: ProjectResourceSortProp) => {
    setSortState((prev) => nextSortState(prev.prop, prev.order, prop))
  }

  const handleReplaceClick = (entry: ProjectResourceEntry) => {
    setReplaceTarget(entry)
    const input = fileInputRef.current
    if (input) {
      input.accept = entry.tab === "video" ? VIDEO_REPLACE_ACCEPT : IMAGE_REPLACE_ACCEPT
      input.value = ""
      input.click()
    }
  }

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ""
    const target = replaceTarget
    setReplaceTarget(null)
    if (!file || !target || !onReplaceAsset) return
    setLoading(true)
    try {
      const nextUrl = await onReplaceAsset(target, file)
      if (!nextUrl) return
      const nextEntry: ProjectResourceEntry = {
        ...target,
        resourceUrl: nextUrl,
        resourceName: extractResourceDisplayName(file.name, target.resourceName),
      }
      const meta = await probeProjectResourceMetadata(nextEntry)
      setResources((prev) =>
        prev.map((row) => (row.id === target.id ? { ...nextEntry, ...meta } : row)),
      )
    } finally {
      setLoading(false)
    }
  }

  const renderTable = (tab: ProjectResourceTab) => {
    const showBitRate = tab === "video"
    const showOperations = tab !== "twin"
    const rows = tab === activeTab ? tabRows : resources.filter((item) => item.tab === tab)
    return (
      <div className="relative h-[284px] overflow-auto rounded-[2px] bg-background/60 p-2">
        <table className="w-full table-fixed border-separate border-spacing-y-1.5 text-left text-xs select-none">
          <colgroup>
            <col className="w-[18%]" />
            <col className="w-[18%]" />
            <col className={showBitRate ? "w-[18%]" : showOperations ? "w-[22%]" : "w-[28%]"} />
            <col className={showBitRate ? "w-[13%]" : showOperations ? "w-[16%]" : "w-[18%]"} />
            <col className={showBitRate ? "w-[12%]" : showOperations ? "w-[16%]" : "w-[18%]"} />
            {showBitRate && <col className="w-[12%]" />}
            {showOperations && <col className="w-[64px]" />}
          </colgroup>
          <thead className="sticky top-0 z-10 bg-background/95 text-foreground">
            <tr>
              <th className="border-b border-border/80 pr-4 pb-2 font-normal">看板</th>
              <th className="border-b border-border/80 pr-4 pb-2 font-normal">组件</th>
              <th className="border-b border-border/80 pr-4 pb-2 font-normal">素材</th>
              <th className="border-b border-border/80 pr-4 pb-2 font-normal">
                <button
                  type="button"
                  onClick={() => handleSortClick("resolution")}
                  className="inline-flex cursor-pointer items-center hover:text-foreground"
                >
                  分辨率
                  <SortCaret active={sortState.prop === "resolution"} order={sortState.order} />
                </button>
              </th>
              <th className="border-b border-border/80 pr-4 pb-2 font-normal">
                <button
                  type="button"
                  onClick={() => handleSortClick("resourceSize")}
                  className="inline-flex cursor-pointer items-center hover:text-foreground"
                >
                  大小
                  <SortCaret active={sortState.prop === "resourceSize"} order={sortState.order} />
                </button>
              </th>
              {showBitRate && (
                <th className="border-b border-border/80 pr-4 pb-2 font-normal">
                  <button
                    type="button"
                    onClick={() => handleSortClick("bitRate")}
                    className="inline-flex cursor-pointer items-center hover:text-foreground"
                  >
                    码率
                    <SortCaret active={sortState.prop === "bitRate"} order={sortState.order} />
                  </button>
                </th>
              )}
              {showOperations && (
                <th className="border-b border-border/80 pb-2 font-normal">操作</th>
              )}
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td
                  colSpan={showBitRate ? 7 : showOperations ? 6 : 5}
                  className="py-20 text-center text-xs text-muted-foreground"
                >
                  暂无数据
                </td>
              </tr>
            ) : (
              rows.map((row) => (
                <tr key={row.id} className="text-muted-foreground hover:bg-secondary/60">
                  <td className="truncate pr-4 leading-6" title={row.boardName}>
                    {row.boardName}
                  </td>
                  <td className="truncate pr-4 leading-6" title={row.widgetName}>
                    {row.widgetName}
                  </td>
                  <td className="truncate pr-4 leading-6" title={row.resourceName}>
                    {row.resourceName}
                  </td>
                  <td
                    className="truncate pr-4 leading-6 tabular-nums"
                    title={formatResourceResolution(row.resolution)}
                  >
                    {formatResourceResolution(row.resolution)}
                  </td>
                  <td
                    className="truncate pr-4 leading-6 tabular-nums"
                    title={formatResourceBytes(row.resourceSize)}
                  >
                    {formatResourceBytes(row.resourceSize)}
                  </td>
                  {showBitRate && (
                    <td
                      className="truncate pr-4 leading-6 tabular-nums"
                      title={formatVideoBitRate(row.bitRate)}
                    >
                      {formatVideoBitRate(row.bitRate)}
                    </td>
                  )}
                  {showOperations && (
                    <td className="leading-6">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          title="定位"
                          aria-label={`定位 ${row.resourceName}`}
                          className="cursor-pointer text-muted-foreground hover:text-foreground"
                          onClick={() => {
                            onJumpToLayer(row.boardId, row.role, row.layerId)
                            onOpenChange(false)
                          }}
                        >
                          <OpResourceLocateIcon />
                        </button>
                        <button
                          type="button"
                          title="替换"
                          aria-label={`替换 ${row.resourceName}`}
                          disabled={!onReplaceAsset}
                          className="cursor-pointer text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
                          onClick={() => handleReplaceClick(row)}
                        >
                          <OpResourceReplaceIcon />
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
        {loading && (
          <div
            aria-label="加载中"
            className="absolute inset-0 flex items-center justify-center bg-background/60"
          >
            <Loader2 className="size-6 animate-spin text-primary" aria-hidden="true" />
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-2 p-4">
        <Tabs
          value={activeTab}
          onValueChange={(value) => {
            if (value === "image" || value === "video" || value === "twin") {
              setActiveTab(value)
            }
          }}
          className="flex min-h-0 flex-1 flex-col gap-2"
        >
          <TabsList className="h-[26px] w-fit rounded-[2px] border border-border bg-transparent p-0">
            <TabsTrigger value="image" className="h-[24px] rounded-[2px] px-3 text-xs font-normal">
              图片
            </TabsTrigger>
            <TabsTrigger value="video" className="h-[24px] rounded-[2px] px-3 text-xs font-normal">
              视频
            </TabsTrigger>
            <TabsTrigger value="twin" className="h-[24px] rounded-[2px] px-3 text-xs font-normal">
              鲸孪生
            </TabsTrigger>
          </TabsList>

          <TabsContent value="image" className="mt-0 min-h-0 flex-1">
            {renderTable("image")}
          </TabsContent>
          <TabsContent value="video" className="mt-0 min-h-0 flex-1">
            {renderTable("video")}
          </TabsContent>
          <TabsContent value="twin" className="mt-0 min-h-0 flex-1">
            {renderTable("twin")}
          </TabsContent>
        </Tabs>
      </div>

      <input
        ref={fileInputRef}
        type="file"
        tabIndex={-1}
        className="hidden"
        onChange={(e) => void handleFileChange(e)}
      />
    </>
  )
}
