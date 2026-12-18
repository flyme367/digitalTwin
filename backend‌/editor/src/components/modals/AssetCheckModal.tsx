import { useMemo, useState } from "react"
import { AlertTriangle, CheckCircle2, Crosshair, RefreshCw, XCircle } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { ScrollArea } from "@/components/ui/scroll-area"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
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
}

export function AssetCheckModal({
  open,
  onOpenChange,
  boards,
  foreboard = null,
  backboard = null,
  dataSources = [],
  onJumpToLayer,
}: AssetCheckModalProps) {
  const [filter, setFilter] = useState<"all" | "error" | "warn">("all")
  const [scanTick, setScanTick] = useState(0)

  const issues = useMemo(() => {
    void scanTick
    return scanProjectAssets(boards, foreboard, backboard, dataSources)
  }, [boards, foreboard, backboard, dataSources, scanTick])

  const errorCount = issues.filter((i) => i.severity === "error").length
  const warnCount = issues.filter((i) => i.severity === "warn").length
  const visibleIssues = issues.filter((i) => filter === "all" || i.severity === filter)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[82dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[600px]">
        <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
          <DialogTitle className="text-sm font-semibold">项目素材检查</DialogTitle>
          <DialogDescription className="text-xs">
            检查所有看板中的媒体链接、图表数据集、3D场景完整性及内联资源体积。
          </DialogDescription>
        </DialogHeader>

        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-background/50 px-4 py-2.5">
          <div className="flex items-center gap-2 text-xs">
            <Badge variant={errorCount > 0 ? "destructive" : "secondary"} className="tabular-nums">
              异常 {errorCount}
            </Badge>
            <Badge variant="secondary" className="tabular-nums">
              警告 {warnCount}
            </Badge>
          </div>
          <div className="flex items-center gap-2">
            <ToggleGroup
              type="single"
              size="sm"
              value={filter}
              onValueChange={(v) => {
                if (v === "all" || v === "error" || v === "warn") setFilter(v)
              }}
            >
              <ToggleGroupItem value="all" className="h-6 px-2 text-[11px]">
                全部 ({issues.length})
              </ToggleGroupItem>
              <ToggleGroupItem value="error" className="h-6 px-2 text-[11px]">
                异常 ({errorCount})
              </ToggleGroupItem>
              <ToggleGroupItem value="warn" className="h-6 px-2 text-[11px]">
                警告 ({warnCount})
              </ToggleGroupItem>
            </ToggleGroup>
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setScanTick((t) => t + 1)}
            >
              <RefreshCw className="size-3" />
              重新检查
            </Button>
          </div>
        </div>

        <ScrollArea className="max-h-[400px] min-h-[220px] flex-1 [&_[data-slot=scroll-area-viewport]>div]:!block [&_[data-slot=scroll-area-viewport]>div]:w-full">
          {visibleIssues.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-14 text-xs text-muted-foreground">
              <CheckCircle2 className="size-8 text-emerald-500" aria-hidden="true" />
              <span>
                {issues.length === 0 ? "所有看板与组件素材检查通过，未发现异常。" : "当前筛选条件下无匹配条目。"}
              </span>
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-border/60 p-2">
              {visibleIssues.map((issue) => (
                <div
                  key={issue.id}
                  className="flex items-center justify-between gap-3 rounded-[3px] px-2.5 py-2 text-xs hover:bg-secondary/40"
                >
                  <div className="flex min-w-0 items-start gap-2.5">
                    {issue.severity === "error" ? (
                      <XCircle className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden="true" />
                    ) : (
                      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-400" aria-hidden="true" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" className="h-4 px-1 text-[10px]">
                          {issue.category}
                        </Badge>
                        <span className="font-medium text-foreground">{issue.boardName}</span>
                        {issue.layerName && (
                          <span className="truncate text-muted-foreground">· {issue.layerName}</span>
                        )}
                      </div>
                      <p className={cn("mt-0.5 text-[11px]", issue.severity === "error" ? "text-destructive" : "text-muted-foreground")}>
                        {issue.message}
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="shrink-0 text-primary hover:text-primary"
                    onClick={() => {
                      onJumpToLayer(issue.boardId, issue.role, issue.layerId)
                      onOpenChange(false)
                    }}
                  >
                    <Crosshair className="size-3.5" />
                    定位
                  </Button>
                </div>
              ))}
            </div>
          )}
        </ScrollArea>

        <DialogFooter className="m-0 mx-0 mb-0 shrink-0 rounded-none border-t border-border bg-muted/50 px-5 py-3">
          <DialogClose asChild>
            <Button type="button" variant="outline" size="sm">
              关闭
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
