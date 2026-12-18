import { useEffect } from "react"
import { Check, Crosshair, GitBranch, Shield, Undo2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import type { EditableScene, TwinSelectedTarget } from "@/lib/editorTypes"
import {
  MILITARY_PLOT_SPECS,
  PLOTTING_MANAGER_CHILD_MAP,
  getKitPieceType,
  isMilitaryPlotSymbolNode,
  isPlottingChildNode,
  isPlottingManagerNode,
  type PlottingAuthoringState,
} from "@/lib/twinPlottingAuthoring"
import type { TwinSceneDocument, TwinSceneNode } from "@/lib/twinSceneTypes"
import { cn } from "@/lib/utils"

export interface TwinPlottingViewportToolbarProps {
  scene: EditableScene | TwinSceneDocument
  selectedTwinTarget?: TwinSelectedTarget
  plottingAuthoring?: PlottingAuthoringState | null
  onUpdatePlottingAuthoring?: (next: PlottingAuthoringState | null) => void
  onCommitPlottingAuthoring?: () => void
  onStartPlottingAuthoring?: (nodeId: string) => void
  disabled?: boolean
}

function resolveSelectedPlottingNode(
  scene: EditableScene | TwinSceneDocument,
  selectedTwinTarget: TwinSelectedTarget | undefined,
): TwinSceneNode | undefined {
  const nodes = scene.nodes ?? []
  if (!selectedTwinTarget) return undefined
  if (selectedTwinTarget.kind === "node") {
    return nodes.find((n) => n.id === selectedTwinTarget.id)
  }
  if (selectedTwinTarget.kind === "cuboid") {
    return nodes.find(
      (n) => n.id === selectedTwinTarget.id || n.props?.sourceLayerId === selectedTwinTarget.id,
    )
  }
  return undefined
}

/** Floating viewport placement & drawing toolbar replicating ShanHaiBi SceneEditModeControl for 标绘. */
export function TwinPlottingViewportToolbar({
  scene,
  selectedTwinTarget,
  plottingAuthoring,
  onUpdatePlottingAuthoring,
  onCommitPlottingAuthoring,
  onStartPlottingAuthoring,
  disabled = false,
}: TwinPlottingViewportToolbarProps) {
  const selectedNode = resolveSelectedPlottingNode(scene, selectedTwinTarget)
  const nodes = scene.nodes ?? []

  useEffect(() => {
    if (!plottingAuthoring || disabled) return
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return
      }
      if (e.key === "Escape") {
        e.preventDefault()
        onUpdatePlottingAuthoring?.(null)
      } else if (e.key === "Tab" && plottingAuthoring.placementKind !== "military") {
        e.preventDefault()
        if (plottingAuthoring.placementKind === "point") {
          onUpdatePlottingAuthoring?.({
            ...plottingAuthoring,
            continuousPointMode: !plottingAuthoring.continuousPointMode,
          })
        } else {
          const nextMode =
            plottingAuthoring.completionMode === "double-click" ? "single-click" : "double-click"
          onUpdatePlottingAuthoring?.({
            ...plottingAuthoring,
            completionMode: nextMode,
          })
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [disabled, onUpdatePlottingAuthoring, plottingAuthoring])

  const targetNode = plottingAuthoring
    ? nodes.find((n) => n.id === plottingAuthoring.targetNodeId)
    : selectedNode

  const selectedPiece = getKitPieceType(selectedNode)
  const canStartForSelected = Boolean(
    selectedNode &&
      !plottingAuthoring &&
      (isMilitaryPlotSymbolNode(selectedNode) ||
        isPlottingManagerNode(selectedNode) ||
        (isPlottingChildNode(selectedNode) &&
          selectedNode.parentId &&
          PLOTTING_MANAGER_CHILD_MAP[
            getKitPieceType(nodes.find((n) => n.id === selectedNode.parentId))
          ])),
  )

  if (!plottingAuthoring && !canStartForSelected) {
    return null
  }

  if (!plottingAuthoring && selectedNode) {
    const isMil = isMilitaryPlotSymbolNode(selectedNode)
    const specLabel = isMil
      ? MILITARY_PLOT_SPECS[selectedPiece]?.label ?? selectedNode.name
      : selectedNode.name
    const isPointType =
      selectedPiece === "marker-manager-v2" ||
      selectedPiece === "marker-v2" ||
      selectedPiece === "fusion-manager-v2" ||
      selectedPiece === "fusion-v2"

    if (isPointType && !isMil) {
      return (
        <div
          data-testid="twin-plotting-viewport-toolbar"
          className="pointer-events-auto absolute top-12 left-3 z-20 flex items-center"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                disabled={disabled}
                aria-label="添加"
                onClick={() => onStartPlottingAuthoring?.(selectedNode.id)}
                className="flex h-9 w-11 items-center justify-center rounded-[4px] border border-white/10 bg-[#272f3f]/90 text-foreground/90 shadow-md backdrop-blur-sm transition-colors hover:border-primary/60 hover:bg-[#313b4f] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                <svg
                  viewBox="0 0 24 24"
                  className="size-5"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M12 4.5v9.5" />
                  <path d="M9.2 11.2 12 14l2.8-2.8" />
                  <ellipse cx="12" cy="15.5" rx="5.5" ry="3.2" />
                </svg>
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={6} className="px-2 py-1 text-xs">
              添加
            </TooltipContent>
          </Tooltip>
        </div>
      )
    }

    return (
      <div
        data-testid="twin-plotting-viewport-toolbar"
        className="pointer-events-auto absolute top-11 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-[4px] border border-border/80 bg-card/95 px-2.5 py-1 text-xs shadow-lg backdrop-blur"
      >
        {isMil ? (
          <Shield className="size-3.5 text-red-400" aria-hidden="true" />
        ) : (
          <GitBranch className="size-3.5 text-amber-400" aria-hidden="true" />
        )}
        <span className="max-w-[160px] truncate font-medium text-foreground">{specLabel}</span>
        <Button
          type="button"
          size="xs"
          variant="secondary"
          disabled={disabled}
          onClick={() => onStartPlottingAuthoring?.(selectedNode.id)}
          className="h-5 rounded-[2px] px-2 text-[11px]"
        >
          {isMil ? "重绘军事标绘" : "路径绘制"}
        </Button>
      </div>
    )
  }

  if (!plottingAuthoring) return null

  const isMil = plottingAuthoring.placementKind === "military"
  const isPoint = plottingAuthoring.placementKind === "point"
  const count = plottingAuthoring.draftPoints.length
  const minPts = plottingAuthoring.minPoints
  const maxPts = plottingAuthoring.maxPoints
  const boundedMax = Number.isSafeInteger(maxPts) && maxPts < 100
  const countLabel = boundedMax ? `${count} / ${minPts}..${maxPts}` : `${count} / ${minPts}+`
  const canCommit = !isPoint && count >= minPts && count <= maxPts
  const modeLabel = isMil
    ? "军事标绘绘制"
    : isPoint
      ? "点位放置"
      : plottingAuthoring.placementKind === "polygon"
        ? "多边形绘制"
        : "路径绘制"

  return (
    <div
      data-testid="twin-plotting-viewport-toolbar"
      className="pointer-events-auto absolute top-11 left-1/2 z-20 flex max-w-[92%] -translate-x-1/2 flex-wrap items-center gap-2 rounded-[4px] border border-border/80 bg-card/95 px-3 py-1.5 text-xs shadow-lg backdrop-blur"
    >
      <div className="flex items-center gap-1.5 font-medium text-foreground">
        <Crosshair className="size-3.5 text-sky-400" aria-hidden="true" />
        <span>
          {modeLabel}
          {targetNode ? ` · ${targetNode.name}` : ""}
        </span>
      </div>

      {!isPoint && (
        <span
          data-testid="plotting-point-counter"
          className={cn(
            "rounded-[2px] px-1.5 py-0.5 text-[11px]",
            count >= minPts ? "bg-emerald-500/20 text-emerald-300" : "bg-amber-500/20 text-amber-300",
          )}
        >
          控制点 {countLabel}
        </span>
      )}

      {isPoint && (
        <Button
          type="button"
          size="xs"
          variant={plottingAuthoring.continuousPointMode ? "default" : "outline"}
          disabled={disabled}
          onClick={() =>
            onUpdatePlottingAuthoring?.({
              ...plottingAuthoring,
              continuousPointMode: !plottingAuthoring.continuousPointMode,
            })
          }
          className="h-5 rounded-[2px] px-2 text-[11px]"
        >
          {plottingAuthoring.continuousPointMode ? "连续放置 (Tab)" : "单次放置 (Tab)"}
        </Button>
      )}

      {!isPoint && (
        <>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled || count === 0}
            onClick={() =>
              onUpdatePlottingAuthoring?.({
                ...plottingAuthoring,
                draftPoints: plottingAuthoring.draftPoints.slice(0, -1),
              })
            }
            className="h-5 rounded-[2px] px-1.5 text-[11px]"
          >
            <Undo2 className="mr-1 size-3" aria-hidden="true" />
            撤销上一点
          </Button>
          <Button
            type="button"
            size="xs"
            disabled={disabled || !canCommit}
            onClick={() => onCommitPlottingAuthoring?.()}
            className="h-5 rounded-[2px] px-2 text-[11px]"
          >
            <Check className="mr-1 size-3" aria-hidden="true" />
            完成绘制
          </Button>
        </>
      )}

      <Button
        type="button"
        size="xs"
        variant="ghost"
        disabled={disabled}
        onClick={() => onUpdatePlottingAuthoring?.(null)}
        className="h-5 rounded-[2px] px-1.5 text-[11px]"
      >
        <X className="mr-0.5 size-3" aria-hidden="true" />
        退出绘制 (Esc)
      </Button>
    </div>
  )
}
