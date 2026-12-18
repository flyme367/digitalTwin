import { useEffect, useState } from "react"
import {
  Check,
  Eraser,
  Grid3x3,
  Maximize2,
  Move,
  Paintbrush,
  Pencil,
  Plus,
  RotateCcw,
  RotateCw,
  Route,
  Undo2,
  X,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { EditableScene, TwinSelectedTarget } from "@/lib/editorTypes"
import {
  countModelNodeInstances,
  DEFAULT_LIBRARY_PLACEMENT_OPTIONS,
  isEnclosureNode,
  normalizePlacementYawDeg,
  readModelPathConfig,
  readVegetationBrushToolParams,
  type LibraryPlacementOptions,
  type ModelTransformGizmoMode,
  type ModelViewportToolMode,
} from "@/lib/twinModelAuthoring"
import { resolveNodeModelRoleDefinition } from "@/lib/twinModelRoleRegistry"
import type { TwinSceneDocument, TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"
import { cn } from "@/lib/utils"

export interface TwinModelViewportToolbarProps {
  scene: EditableScene | TwinSceneDocument
  selectedTwinTarget?: TwinSelectedTarget
  transformGizmoMode: ModelTransformGizmoMode
  onTransformGizmoModeChange: (mode: ModelTransformGizmoMode) => void
  toolMode: ModelViewportToolMode
  onToolModeChange: (mode: ModelViewportToolMode) => void
  activeModelPathId: string | null
  onCreateModelPath: (parentId: string) => void
  onStartEditModelPath?: (pathNodeId: string) => void
  onPatchModelNodeProps: (
    nodeId: string,
    patch: Record<string, unknown>,
    label?: string,
    syncPath?: boolean,
  ) => void
  onFinishModelPath: (cancel: boolean) => void
  libraryPlacementOptions?: LibraryPlacementOptions
  onLibraryPlacementOptionsChange?: (next: LibraryPlacementOptions) => void
  onUndoLastLibraryPiece?: (managerId: string) => void
  /** Set false when host viewport already renders its native Move/Rotate/Scale gizmo toolbar. */
  showTransformGizmoBar?: boolean
  disabled?: boolean
}

function ToolbarDraftNumberInput({
  id,
  ariaLabel,
  value,
  min,
  max,
  disabled,
  className,
  onCommit,
}: {
  id?: string
  ariaLabel: string
  value: number
  min?: number
  max?: number
  disabled?: boolean
  className?: string
  onCommit: (next: number) => void
}) {
  const [draft, setDraft] = useState(() => String(value))
  const [focused, setFocused] = useState(false)

  const commitDraft = () => {
    const trimmed = draft.trim()
    if (!trimmed) {
      setDraft(String(value))
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) {
      setDraft(String(value))
      return
    }
    let clamped = parsed
    if (min !== undefined && clamped < min) clamped = min
    if (max !== undefined && clamped > max) clamped = max
    setDraft(String(clamped))
    if (clamped !== value) {
      onCommit(clamped)
    }
  }

  return (
    <Input
      id={id}
      type="text"
      inputMode="decimal"
      step="any"
      disabled={disabled}
      aria-label={ariaLabel}
      value={focused ? draft : String(value)}
      onFocus={() => {
        setFocused(true)
        setDraft(String(value))
      }}
      onChange={(e) => {
        const raw = e.target.value
        setDraft(raw)
        const trimmed = raw.trim()
        if (!trimmed || trimmed === "-" || trimmed === "." || trimmed === "-.") return
        const parsed = Number(trimmed)
        if (!Number.isFinite(parsed)) return
        if (min !== undefined && parsed < min) return
        if (max !== undefined && parsed > max) return
        if (parsed !== value) {
          onCommit(parsed)
        }
      }}
      onBlur={() => {
        setFocused(false)
        commitDraft()
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commitDraft()
          ;(e.currentTarget as HTMLInputElement).blur()
        } else if (e.key === "Escape") {
          e.preventDefault()
          setDraft(String(value))
          setFocused(false)
          ;(e.currentTarget as HTMLInputElement).blur()
        }
      }}
      className={className}
    />
  )
}

function resolveSelectedModelNode(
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

/**
 * 1:1 Shanhaibi v4.7.14 floating 3D viewport toolbars for Model (`模型`) nodes:
 * - Top-left Move / Rotate / Scale gizmo bar for transformable models
 * - `库模型` (`model-manager-v2`) `添加` / `路径` placement bar
 * - `植被笔刷` (`tree-manager`) 4-mode `添加` / `笔刷` / `路径` / `橡皮` bar with inline controls
 * - `模型路径` (`model-path`) `直线` / `曲线`, `偏移 [X,Y,Z]`, `取消`, `完成` bar
 */
export function TwinModelViewportToolbar({
  scene,
  selectedTwinTarget,
  transformGizmoMode,
  onTransformGizmoModeChange,
  toolMode,
  onToolModeChange,
  activeModelPathId,
  onCreateModelPath,
  onStartEditModelPath,
  onPatchModelNodeProps,
  onFinishModelPath,
  libraryPlacementOptions,
  onLibraryPlacementOptionsChange,
  onUndoLastLibraryPiece,
  showTransformGizmoBar = true,
  disabled = false,
}: TwinModelViewportToolbarProps) {
  const selectedNode = resolveSelectedModelNode(scene, selectedTwinTarget)
  const roleDef = resolveNodeModelRoleDefinition(selectedNode)
  const nodes = scene.nodes ?? []
  const isSelectedModelPath = roleDef?.viewportToolbarKind === "model-path" && Boolean(selectedNode)
  const activePathNode =
    (activeModelPathId ? nodes.find((n) => n.id === activeModelPathId) : undefined) ??
    (isSelectedModelPath ? selectedNode : undefined)
  const isEditingModelPath = Boolean(
    activeModelPathId && activePathNode && activeModelPathId === activePathNode.id,
  )

  const showTransformGizmo =
    showTransformGizmoBar && roleDef?.viewportToolbarKind === "transform-gizmo"

  const showLibraryBar = roleDef?.viewportToolbarKind === "library-placement" && !isEditingModelPath
  const showVegetationBar = roleDef?.viewportToolbarKind === "vegetation-brush" && !isEditingModelPath
  const showPathIdleBar = isSelectedModelPath && !isEditingModelPath
  const showPathBar = isEditingModelPath && Boolean(activePathNode)
  const libPlacementOpts = libraryPlacementOptions ?? DEFAULT_LIBRARY_PLACEMENT_OPTIONS

  useEffect(() => {
    if (!showLibraryBar || toolMode !== "library-add" || disabled || !onLibraryPlacementOptionsChange) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return
      }
      const key = event.key.toLowerCase()
      const step = event.shiftKey ? 15 : 45
      if (key === "q" || key === "[") {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation?.()
        onLibraryPlacementOptionsChange({
          ...libPlacementOpts,
          randomRotation: false,
          rotationDeg: normalizePlacementYawDeg(libPlacementOpts.rotationDeg - step),
        })
      } else if (key === "e" || key === "]") {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation?.()
        onLibraryPlacementOptionsChange({
          ...libPlacementOpts,
          randomRotation: false,
          rotationDeg: normalizePlacementYawDeg(libPlacementOpts.rotationDeg + step),
        })
      } else if (key === "r") {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation?.()
        onLibraryPlacementOptionsChange({
          ...libPlacementOpts,
          randomRotation: false,
          rotationDeg: normalizePlacementYawDeg(libPlacementOpts.rotationDeg + 90),
        })
      } else if (key === "g") {
        event.preventDefault()
        event.stopPropagation()
        event.stopImmediatePropagation?.()
        onLibraryPlacementOptionsChange({
          ...libPlacementOpts,
          gridSnap: !libPlacementOpts.gridSnap,
        })
      }
    }
    window.addEventListener("keydown", handleKeyDown, true)
    return () => window.removeEventListener("keydown", handleKeyDown, true)
  }, [disabled, libPlacementOpts, onLibraryPlacementOptionsChange, showLibraryBar, toolMode])

  if (
    !showTransformGizmo &&
    !showLibraryBar &&
    !showVegetationBar &&
    !showPathIdleBar &&
    !showPathBar
  ) {
    return null
  }

  return (
    <div
      className="city-control pointer-events-none flex flex-wrap items-center gap-2"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {/* Top-left Move / Rotate / Scale gizmo selector */}
      {showTransformGizmo && (
        <div
          role="toolbar"
          aria-label="模型变换工具"
          className="editor-control pointer-events-auto flex items-center gap-0.5 rounded-[4px] border border-border bg-popover/95 p-1 shadow-lg backdrop-blur-sm"
        >
          <ToggleGroup
            type="single"
            value={transformGizmoMode}
            disabled={disabled}
            onValueChange={(val) => {
              if (val === "translate" || val === "rotate" || val === "scale") {
                onTransformGizmoModeChange(val)
              }
            }}
            className="gap-0.5"
          >
            <ToggleGroupItem
              value="translate"
              aria-label="移动工具"
              title="移动 (W)"
              className="h-6 gap-1 rounded-[2px] px-2 text-[11px] data-[state=on]:bg-primary/20 data-[state=on]:text-primary"
            >
              <Move className="size-3.5" aria-hidden="true" />
              移动
            </ToggleGroupItem>
            <ToggleGroupItem
              value="rotate"
              aria-label="旋转工具"
              title="旋转 (E)"
              className="h-6 gap-1 rounded-[2px] px-2 text-[11px] data-[state=on]:bg-primary/20 data-[state=on]:text-primary"
            >
              <RotateCw className="size-3.5" aria-hidden="true" />
              旋转
            </ToggleGroupItem>
            <ToggleGroupItem
              value="scale"
              aria-label="缩放工具"
              title="缩放 (R)"
              className="h-6 gap-1 rounded-[2px] px-2 text-[11px] data-[state=on]:bg-primary/20 data-[state=on]:text-primary"
            >
              <Maximize2 className="size-3.5" aria-hidden="true" />
              缩放
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      )}

      {/* Contextual toolbars (`库模型`, `植被笔刷`, `模型路径` idle `[编辑]` & active draw) */}
      {(showLibraryBar || showVegetationBar || showPathIdleBar || showPathBar) && (
        <div className="pointer-events-none flex flex-wrap items-center gap-2">
          {/* 库模型 (`model-manager-v2`) floating toolbar */}
          {showLibraryBar && selectedNode && (() => {
            const instanceCount = countModelNodeInstances(selectedNode, nodes)
            const patchLibOpts = (patch: Partial<LibraryPlacementOptions>) => {
              onLibraryPlacementOptionsChange?.({ ...libPlacementOpts, ...patch })
            }
            return (
              <div
                role="toolbar"
                aria-label="库模型放置控制"
                className="editor-control pointer-events-auto flex max-w-[96%] flex-wrap items-center gap-2 rounded-[4px] border border-border bg-popover/95 px-2.5 py-1.5 text-xs text-foreground shadow-lg backdrop-blur-sm"
              >
                <div className="flex items-center gap-1.5">
                  <span className="max-w-[120px] truncate font-medium text-foreground">
                    {selectedNode.name}
                  </span>
                  <Badge
                    variant="secondary"
                    className="h-4 rounded-[2px] px-1.5 font-mono text-[10px] text-sky-300"
                  >
                    {instanceCount} 实例
                  </Badge>
                </div>

                <ToggleGroup
                  type="single"
                  value={toolMode === "library-add" ? "add" : ""}
                  disabled={disabled}
                  onValueChange={(val) => {
                    if (val === "add") {
                      onToolModeChange("library-add")
                    } else if (val === "path") {
                      onCreateModelPath(selectedNode.id)
                    } else {
                      onToolModeChange("none")
                    }
                  }}
                  className="gap-1"
                >
                  <ToggleGroupItem
                    value="add"
                    aria-label="添加库模型实例"
                    className="h-6 gap-1 rounded-[2px] px-2.5 text-xs data-[state=on]:bg-primary/20 data-[state=on]:text-primary"
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    添加
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="path"
                    aria-label="沿路径放置库模型"
                    className="h-6 gap-1 rounded-[2px] px-2.5 text-xs data-[state=on]:bg-primary/20 data-[state=on]:text-primary"
                  >
                    <Route className="size-3.5" aria-hidden="true" />
                    路径
                  </ToggleGroupItem>
                </ToggleGroup>

                {toolMode === "library-add" ? (
                  <>
                    <span className="h-3.5 w-px bg-border" aria-hidden="true" />

                    <div className="flex items-center gap-1 text-[11px]">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="outline"
                        disabled={disabled}
                        aria-label="逆时针旋转90度"
                        title="逆时针旋转 90° (Q/E ±45°)"
                        onClick={() =>
                          patchLibOpts({
                            randomRotation: false,
                            rotationDeg: normalizePlacementYawDeg(libPlacementOpts.rotationDeg - 90),
                          })
                        }
                        className="h-6 w-6 rounded-[2px]"
                      >
                        <RotateCcw className="size-3" aria-hidden="true" />
                      </Button>
                      <ToolbarDraftNumberInput
                        min={0}
                        max={359.9}
                        disabled={disabled || libPlacementOpts.randomRotation}
                        ariaLabel="放置旋转角度"
                        value={libPlacementOpts.rotationDeg}
                        onCommit={(v) => patchLibOpts({ rotationDeg: normalizePlacementYawDeg(v) })}
                        className="h-6 w-14 rounded-[2px] px-1 font-mono text-[11px]"
                      />
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="outline"
                        disabled={disabled}
                        aria-label="顺时针旋转90度"
                        title="顺时针旋转 90° (R)"
                        onClick={() =>
                          patchLibOpts({
                            randomRotation: false,
                            rotationDeg: normalizePlacementYawDeg(libPlacementOpts.rotationDeg + 90),
                          })
                        }
                        className="h-6 w-6 rounded-[2px]"
                      >
                        <RotateCw className="size-3" aria-hidden="true" />
                      </Button>
                      <div className="ml-0.5 flex items-center gap-1">
                        <label htmlFor="lib-place-rand-rot" className="text-muted-foreground">
                          随机
                        </label>
                        <Switch
                          id="lib-place-rand-rot"
                          checked={libPlacementOpts.randomRotation}
                          disabled={disabled}
                          aria-label="放置随机旋转"
                          onCheckedChange={(checked) =>
                            patchLibOpts({ randomRotation: checked })
                          }
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-1 text-[11px]">
                      <label htmlFor="lib-place-scale" className="text-muted-foreground">
                        缩放
                      </label>
                      <ToolbarDraftNumberInput
                        id="lib-place-scale"
                        min={0.1}
                        max={20}
                        disabled={disabled}
                        ariaLabel="放置缩放倍率"
                        value={libPlacementOpts.scale}
                        onCommit={(v) => patchLibOpts({ scale: Math.round(v * 100) / 100 })}
                        className="h-6 w-13 rounded-[2px] px-1 font-mono text-[11px]"
                      />
                    </div>

                    <Button
                      type="button"
                      size="sm"
                      variant={libPlacementOpts.gridSnap ? "default" : "outline"}
                      disabled={disabled}
                      aria-label="网格吸附"
                      aria-pressed={libPlacementOpts.gridSnap}
                      title="切换 1m 网格吸附 (G)"
                      onClick={() => patchLibOpts({ gridSnap: !libPlacementOpts.gridSnap })}
                      className="h-6 gap-1 rounded-[2px] px-2 text-[11px]"
                    >
                      <Grid3x3 className="size-3" aria-hidden="true" />
                      {libPlacementOpts.gridSnap ? "吸附 1m" : "吸附"}
                    </Button>

                    {onUndoLastLibraryPiece && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={disabled || instanceCount === 0}
                        aria-label="撤销上一放置"
                        title="撤销最近放置的实例"
                        onClick={() => onUndoLastLibraryPiece(selectedNode.id)}
                        className="h-6 gap-1 rounded-[2px] px-2 text-[11px]"
                      >
                        <Undo2 className="size-3" aria-hidden="true" />
                        撤销
                      </Button>
                    )}

                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={disabled}
                      aria-label="完成库模型放置"
                      onClick={() => onToolModeChange("none")}
                      className="h-6 gap-1 rounded-[2px] px-2 text-[11px]"
                    >
                      <Check className="size-3" aria-hidden="true" />
                      完成 (Esc)
                    </Button>
                  </>
                ) : (
                  <span className="text-[11px] text-muted-foreground">
                    选择「添加」或「路径」开始放置库模型
                  </span>
                )}
              </div>
            )
          })()}

          {/* 植被笔刷 (`tree-manager`) 4-mode floating toolbar */}
          {showVegetationBar && selectedNode && (() => {
            const vegParams = readVegetationBrushToolParams(selectedNode.props)
            const paintActive = Boolean(selectedNode.props?.paintActive)
            const currentVegMode = paintActive ? vegParams.mode : ""
            const patchVeg = (patch: Record<string, unknown>, label = "调整植被笔刷参数") =>
              onPatchModelNodeProps(selectedNode.id, patch, label)
            const setVegMode = (next: "add" | "brush" | "erase" | "") => {
              if (!next) {
                patchVeg({ paintActive: false }, "关闭植被笔刷")
                onToolModeChange("none")
                return
              }
              patchVeg({ paintActive: true, vegetationToolMode: next }, `切换植被模式：${next}`)
              onToolModeChange(
                next === "add"
                  ? "vegetation-add"
                  : next === "brush"
                    ? "vegetation-brush"
                    : "vegetation-erase",
              )
            }

            return (
              <div
                role="toolbar"
                aria-label="植被笔刷控制"
                className="editor-control pointer-events-auto flex max-w-[96%] flex-wrap items-center gap-2 rounded-[4px] border border-border bg-popover/95 px-2.5 py-1.5 text-xs text-foreground shadow-lg backdrop-blur-sm"
              >
                <ToggleGroup
                  type="single"
                  value={currentVegMode}
                  disabled={disabled}
                  onValueChange={(val) => {
                    if (val === "path") {
                      onCreateModelPath(selectedNode.id)
                    } else if (val === "add" || val === "brush" || val === "erase") {
                      setVegMode(val)
                    } else {
                      setVegMode("")
                    }
                  }}
                  className="gap-1"
                >
                  <ToggleGroupItem
                    value="add"
                    aria-label="植被添加模式"
                    className="h-6 gap-1 rounded-[2px] px-2 text-xs data-[state=on]:bg-emerald-500/25 data-[state=on]:text-emerald-300"
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    添加
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="brush"
                    aria-label="植被笔刷模式"
                    className="h-6 gap-1 rounded-[2px] px-2 text-xs data-[state=on]:bg-emerald-500/25 data-[state=on]:text-emerald-300"
                  >
                    <Paintbrush className="size-3.5" aria-hidden="true" />
                    笔刷
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="path"
                    aria-label="植被路径模式"
                    className="h-6 gap-1 rounded-[2px] px-2 text-xs data-[state=on]:bg-emerald-500/25 data-[state=on]:text-emerald-300"
                  >
                    <Route className="size-3.5" aria-hidden="true" />
                    路径
                  </ToggleGroupItem>
                  <ToggleGroupItem
                    value="erase"
                    aria-label="植被橡皮模式"
                    className="h-6 gap-1 rounded-[2px] px-2 text-xs data-[state=on]:bg-rose-500/25 data-[state=on]:text-rose-300"
                  >
                    <Eraser className="size-3.5" aria-hidden="true" />
                    橡皮
                  </ToggleGroupItem>
                </ToggleGroup>

                {currentVegMode && (
                  <>
                    <span className="h-3.5 w-px bg-border" aria-hidden="true" />

                    {/* 半径 (笔刷 & 橡皮) */}
                    {(currentVegMode === "brush" || currentVegMode === "erase") && (
                      <div className="flex items-center gap-1 text-[11px]">
                        <label htmlFor="veg-tb-radius" className="text-muted-foreground">
                          半径
                        </label>
                        <ToolbarDraftNumberInput
                          id="veg-tb-radius"
                          min={0.5}
                          max={500}
                          disabled={disabled}
                          ariaLabel="笔刷半径"
                          value={vegParams.brushRadius}
                          onCommit={(v) => patchVeg({ brushRadius: v, "brush-radius": v })}
                          className="h-6 w-14 rounded-[2px] px-1 font-mono text-[11px]"
                        />
                      </div>
                    )}

                    {/* 密度系数 & 形状 (笔刷) */}
                    {currentVegMode === "brush" && (
                      <>
                        <div className="flex items-center gap-1 text-[11px]">
                          <label htmlFor="veg-tb-density" className="text-muted-foreground">
                            密度系数
                          </label>
                          <ToolbarDraftNumberInput
                            id="veg-tb-density"
                            min={1}
                            max={100}
                            disabled={disabled}
                            ariaLabel="密度系数"
                            value={vegParams.paintDensity}
                            onCommit={(v) => patchVeg({ density: v, "paint-density": v })}
                            className="h-6 w-14 rounded-[2px] px-1 font-mono text-[11px]"
                          />
                        </div>
                        <div className="flex items-center gap-0.5 rounded-[2px] border border-border/70 p-0.5">
                          {(["circle", "square"] as const).map((shape) => (
                            <button
                              key={shape}
                              type="button"
                              disabled={disabled}
                              onClick={() => patchVeg({ "brush-shape": shape })}
                              className={cn(
                                "rounded-[2px] px-1.5 py-0.5 text-[10px]",
                                vegParams.brushShape === shape
                                  ? "bg-emerald-500/25 text-emerald-300"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {shape === "circle" ? "圆形" : "方形"}
                            </button>
                          ))}
                        </div>
                      </>
                    )}

                    {/* 尺寸倍率 / 随机尺寸 / 尺寸波动 / 旋转角度 / 随机旋转 (添加 & 笔刷) */}
                    {(currentVegMode === "add" || currentVegMode === "brush") && (
                      <>
                        <div className="flex items-center gap-1 text-[11px]">
                          <label htmlFor="veg-tb-size" className="text-muted-foreground">
                            尺寸倍率
                          </label>
                          <ToolbarDraftNumberInput
                            id="veg-tb-size"
                            min={0.1}
                            max={20}
                            disabled={disabled}
                            ariaLabel="尺寸倍率"
                            value={vegParams.baseSize}
                            onCommit={(v) => patchVeg({ "paint-base-size": v })}
                            className="h-6 w-13 rounded-[2px] px-1 font-mono text-[11px]"
                          />
                        </div>
                        <div className="flex items-center gap-1 text-[11px]">
                          <label htmlFor="veg-tb-rand-size" className="text-muted-foreground">
                            随机尺寸
                          </label>
                          <Switch
                            id="veg-tb-rand-size"
                            checked={vegParams.randomSize}
                            disabled={disabled}
                            aria-label="随机尺寸"
                            onCheckedChange={(checked) =>
                              patchVeg({ "enable-random-paint-size": checked })
                            }
                          />
                        </div>
                        {vegParams.randomSize && (
                          <div className="flex items-center gap-1 text-[11px]">
                            <label htmlFor="veg-tb-bias" className="text-muted-foreground">
                              尺寸波动
                            </label>
                            <ToolbarDraftNumberInput
                              id="veg-tb-bias"
                              min={0}
                              max={0.5}
                              disabled={disabled}
                              ariaLabel="尺寸波动"
                              value={vegParams.sizeBias}
                              onCommit={(v) => patchVeg({ "paint-size-bias": v })}
                              className="h-6 w-13 rounded-[2px] px-1 font-mono text-[11px]"
                            />
                          </div>
                        )}
                        <div className="flex items-center gap-1 text-[11px]">
                          <label htmlFor="veg-tb-rot" className="text-muted-foreground">
                            旋转角度
                          </label>
                          <ToolbarDraftNumberInput
                            id="veg-tb-rot"
                            min={-360}
                            max={360}
                            disabled={disabled || vegParams.randomRotation}
                            ariaLabel="旋转角度"
                            value={vegParams.rotationDeg}
                            onCommit={(v) => patchVeg({ "paint-rotation": v })}
                            className="h-6 w-13 rounded-[2px] px-1 font-mono text-[11px]"
                          />
                        </div>
                        <div className="flex items-center gap-1 text-[11px]">
                          <label htmlFor="veg-tb-rand-rot" className="text-muted-foreground">
                            随机旋转
                          </label>
                          <Switch
                            id="veg-tb-rand-rot"
                            checked={vegParams.randomRotation}
                            disabled={disabled}
                            aria-label="随机旋转"
                            onCheckedChange={(checked) =>
                              patchVeg({ "enable-random-paint-rotation": checked })
                            }
                          />
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>
            )
          })()}

          {/* 模型路径 (`model-path`) idle `[编辑]` button */}
          {showPathIdleBar && selectedNode && (
            <div className="pointer-events-auto flex items-center">
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={disabled}
                aria-label="编辑模型路径"
                onClick={() => onStartEditModelPath?.(selectedNode.id)}
                className="h-8 rounded-[2px] border border-white/10 bg-[linear-gradient(180deg,rgb(38,45,51)_0%,rgb(19,20,21)_100%)] px-2.5 text-xs text-[#e5e7eb] shadow-md hover:bg-white/10"
              >
                <Pencil className="mr-1 size-3.5" aria-hidden="true" />
                编辑
              </Button>
            </div>
          )}

          {/* 模型路径 (`model-path`) floating toolbar */}
          {showPathBar && activePathNode && (() => {
            const pathCfg = readModelPathConfig(activePathNode)
            return (
              <div
                role="toolbar"
                aria-label="模型路径绘制控制"
                className="editor-control pointer-events-auto flex flex-wrap items-center gap-2 rounded-[4px] border border-border bg-popover/95 px-2.5 py-1.5 text-xs text-foreground shadow-lg backdrop-blur-sm"
              >
                <span className="flex items-center gap-1 font-medium text-primary">
                  <Route className="size-3.5" aria-hidden="true" />
                  {isEnclosureNode(activePathNode) ? "圈地" : "模型路径"} ({pathCfg.waypoints.length} 点)
                </span>
                <ToggleGroup
                  type="single"
                  value={pathCfg.lineType}
                  disabled={disabled}
                  onValueChange={(val) => {
                    if (val === "straight" || val === "curve") {
                      onPatchModelNodeProps(
                        activePathNode.id,
                        { pathLineType: val },
                        "切换路径类型",
                        true,
                      )
                    }
                  }}
                  className="gap-0.5"
                >
                  <ToggleGroupItem value="straight" className="h-6 rounded-[2px] px-2 text-[11px]">
                    直线
                  </ToggleGroupItem>
                  <ToggleGroupItem value="curve" className="h-6 rounded-[2px] px-2 text-[11px]">
                    曲线
                  </ToggleGroupItem>
                </ToggleGroup>
                <div className="flex items-center gap-1 text-[11px]">
                  <label htmlFor="model-path-closed" className="text-muted-foreground">
                    闭合
                  </label>
                  <Switch
                    id="model-path-closed"
                    checked={pathCfg.closed}
                    disabled={disabled}
                    aria-label="闭合模型路径"
                    onCheckedChange={(checked) =>
                      onPatchModelNodeProps(
                        activePathNode.id,
                        { closed: checked, pathClosed: checked },
                        checked ? "闭合模型路径" : "断开模型路径",
                        true,
                      )
                    }
                  />
                </div>
                <span className="h-3.5 w-px bg-border" aria-hidden="true" />
                <span className="text-[11px] text-muted-foreground">偏移</span>
                <div className="flex items-center gap-1">
                  {(["X", "Y", "Z"] as const).map((axis, idx) => {
                    const inputId = `model-path-off-${axis.toLowerCase()}`
                    return (
                      <div key={axis} className="flex items-center gap-0.5 text-[11px]">
                        <label htmlFor={inputId} className="text-muted-foreground">
                          {axis}
                        </label>
                        <ToolbarDraftNumberInput
                          id={inputId}
                          disabled={disabled}
                          ariaLabel={`模型路径偏移 ${axis}`}
                          value={pathCfg.offset[idx]!}
                          onCommit={(v) => {
                            const next: TwinVector3 = [...pathCfg.offset] as TwinVector3
                            next[idx] = v
                            onPatchModelNodeProps(
                              activePathNode.id,
                              { pathOffset: next, offset: next },
                              "修改模型路径偏移",
                              true,
                            )
                          }}
                          className="h-6 w-13 rounded-[2px] px-1 font-mono text-[11px]"
                        />
                      </div>
                    )
                  })}
                </div>
                <span className="h-3.5 w-px bg-border" aria-hidden="true" />
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disabled || pathCfg.waypoints.length === 0}
                  title="撤销最后一个路径控制点"
                  onClick={() => {
                    const trimmed = pathCfg.waypoints.slice(0, -1)
                    onPatchModelNodeProps(
                      activePathNode.id,
                      { points: trimmed, waypoints: trimmed },
                      "撤销模型路径点",
                      true,
                    )
                  }}
                  className="h-6 rounded-[2px] px-2 text-[11px]"
                >
                  <Undo2 className="mr-0.5 size-3" aria-hidden="true" />
                  撤销点
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => onFinishModelPath(true)}
                  className="h-6 rounded-[2px] px-2 text-[11px]"
                >
                  <X className="mr-0.5 size-3" aria-hidden="true" />
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={disabled}
                  onClick={() => onFinishModelPath(false)}
                  className="h-6 rounded-[2px] px-2.5 text-[11px]"
                >
                  <Check className="mr-0.5 size-3" aria-hidden="true" />
                  完成
                </Button>
              </div>
            )
          })()}
        </div>
      )}
    </div>
  )
}
