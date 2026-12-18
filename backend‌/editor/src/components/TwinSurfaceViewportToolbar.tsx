import { useRef, useState, type ChangeEvent, type DragEvent } from "react"
import { Trash2 } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  ShbBrushCarveIcon,
  ShbBrushCircleIcon,
  ShbBrushFlattenIcon,
  ShbBrushHoleIcon,
  ShbBrushLowerIcon,
  ShbBrushSmoothIcon,
  ShbBrushSquareIcon,
  ShbCancelIcon,
  ShbCaptureTerrainIcon,
  ShbEditIcon,
  ShbEraseIcon,
  ShbFinishIcon,
  ShbMinusIcon,
  ShbPlusIcon,
  ShbPositionIcon,
  ShbScalingIcon,
  ShbTerrainMountainIcon,
  ShbTerrainResetIcon,
} from "@/components/TwinShanhaibiToolbarIcons"
import type { EditableScene, TwinSelectedTarget } from "@/lib/editorTypes"
import { uploadJsonAssetFile } from "@/lib/projectAssets"
import type { TwinSceneDocument, TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"
import {
  adjustRiverAuthoringWidth,
  buildTerrainMountainPresetPatch,
  buildTerrainResetFlatPatch,
  computeSurfaceAuthoringStats,
  defaultRibbonWidthForKind,
  isOpenPathAuthoringKind,
  isRibbonAuthoringKind,
  popSurfaceAuthoringPoint,
  resolveTerrainSculptMode,
  type SurfaceAuthoringState,
  type SurfaceCenterMode,
  type TerrainSculptMode,
} from "@/lib/twinSurfaceAuthoring"
import { cn } from "@/lib/utils"

export interface TwinSurfaceViewportToolbarProps {
  scene: EditableScene | TwinSceneDocument
  selectedTwinTarget?: TwinSelectedTarget
  surfaceAuthoring?: SurfaceAuthoringState | null
  onUpdateSurfaceAuthoring?: (next: SurfaceAuthoringState | null) => void
  onCancelSurfaceAuthoring?: () => void
  onCommitSurfaceAuthoring?: () => void
  onStartSurfaceAuthoring?: (nodeId: string) => void
  onAddShallowWaterProducer?: (targetId: string) => void
  onPatchSelectedSurfaceProps?: (patch: Record<string, unknown>, label?: string) => void
  onPatchNodePropsById?: (
    nodeId: string,
    patch: Record<string, unknown>,
    label?: string,
  ) => void
  disabled?: boolean
}

interface SurfaceToolbarContext {
  selectedNode?: TwinSceneNode
  isEditablePointWater: boolean
  isPolygonPlane: boolean
  isCurvedPatch: boolean
  isParametricLine: boolean
  isShallowWater: boolean
  isMaterialBrush: boolean
  isBrushWaterMaterial: boolean
  isBrushMaterialLayer: boolean
  brushParentNode?: TwinSceneNode
  isTerrain: boolean
  isTerrainLayer: boolean
}

const SHB_DARK_GRADIENT_CAPSULE =
  "inline-flex h-[32px] items-center rounded-[2px] bg-[linear-gradient(180deg,rgb(38,45,51)_0%,rgb(19,20,21)_100%)] px-[10px] py-[4px] text-[12px] text-white box-border"

const SHB_SLATE_PILL_BTN =
  "inline-flex h-[26px] min-w-[50px] items-center justify-center rounded-none border border-[rgba(58,70,95,0.7)] bg-[rgba(58,70,95,0.7)] px-[8px] text-[12px] font-medium text-[#e5eaf2] transition-colors hover:bg-[rgba(74,90,122,0.85)] disabled:pointer-events-none disabled:opacity-50"

const SHB_SLATE_OPTION_ITEM =
  "option-item inline-flex h-[26px] items-center justify-center rounded-[4px] bg-[rgba(58,70,95,0.7)] p-[3px] text-[12px] text-[#e5eaf2]"

const SHB_SLATE_NUMBER_INPUT =
  "h-[20px] w-[60px] rounded-none border border-white/20 bg-transparent pl-[5px] pr-[1px] text-[12px] text-[#cccccc] outline-none transition-colors focus:border-[#0089ff] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"

function ShbSlateDraftNumberInput({
  id,
  ariaLabel,
  value,
  min,
  max,
  disabled = false,
  className = SHB_SLATE_NUMBER_INPUT,
  onCommit,
}: {
  id: string
  ariaLabel: string
  value: number
  min?: number
  max?: number
  disabled?: boolean
  className?: string
  onCommit: (next: number) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)

  const commitDraft = () => {
    if (draft === null) return
    const trimmed = draft.trim()
    setDraft(null)
    if (!trimmed || trimmed === "-" || trimmed === "." || trimmed === "-.") return
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) return
    let clamped = parsed
    if (min !== undefined && clamped < min) clamped = min
    if (max !== undefined && clamped > max) clamped = max
    const normalized = Object.is(clamped, -0) ? 0 : clamped
    if (!Object.is(normalized, value)) {
      onCommit(normalized)
    }
  }

  return (
    <input
      id={id}
      type="text"
      inputMode="decimal"
      step="any"
      min={min}
      max={max}
      disabled={disabled}
      aria-label={ariaLabel}
      value={draft ?? String(value)}
      onChange={(e) => {
        const raw = e.target.value
        setDraft(raw)
        const trimmed = raw.trim()
        if (!trimmed || trimmed === "-" || trimmed === "." || trimmed === "-.") return
        const parsed = Number(trimmed)
        if (!Number.isFinite(parsed)) return
        if (min !== undefined && parsed < min) return
        if (max !== undefined && parsed > max) return
        const normalized = Object.is(parsed, -0) ? 0 : parsed
        if (!Object.is(normalized, value)) {
          onCommit(normalized)
        }
      }}
      onBlur={commitDraft}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commitDraft()
          ;(e.currentTarget as HTMLInputElement).blur()
        } else if (e.key === "Escape") {
          e.preventDefault()
          setDraft(null)
          ;(e.currentTarget as HTMLInputElement).blur()
        }
      }}
      className={className}
    />
  )
}

interface ShbTerrainNumberInputProps {
  id: string
  ariaLabel: string
  value: number
  min: number
  max: number
  step: number
  precision?: number
  disabled?: boolean
  onChange: (next: number) => void
}

/** Exact replica of Shanhaibi `.terrain-brush-input` (`95x24px` `-` / black `w-12` centered input / `+`). */
function ShbTerrainNumberInput({
  id,
  ariaLabel,
  value,
  min,
  max,
  step,
  precision = 1,
  disabled = false,
  onChange,
}: ShbTerrainNumberInputProps) {
  const [draft, setDraft] = useState<string | null>(null)
  const clampRound = (raw: number) => {
    const clamped = Math.min(max, Math.max(min, raw))
    const factor = 10 ** precision
    return Math.round(clamped * factor) / factor
  }
  const displayVal = Number.isFinite(value) ? value.toFixed(precision) : min.toFixed(precision)
  const atMin = disabled || value <= min + 1e-6
  const atMax = disabled || value >= max - 1e-6

  const commitDraft = () => {
    if (draft === null) return
    const trimmed = draft.trim()
    setDraft(null)
    if (!trimmed) return
    const parsed = Number(trimmed)
    if (Number.isFinite(parsed)) {
      onChange(clampRound(parsed))
    }
  }

  return (
    <span className="terrain-brush-input inline-flex h-[24px] w-[95px] items-center justify-center rounded-[4px] bg-[#131415]">
      <button
        type="button"
        disabled={atMin}
        aria-label={`减少${ariaLabel}`}
        onClick={() => {
          setDraft(null)
          onChange(clampRound(value - step))
        }}
        className="flex h-[20px] w-[23px] shrink-0 items-center justify-center text-[#cccccc] transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
      >
        <ShbMinusIcon />
      </button>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        min={min}
        max={max}
        step="any"
        disabled={disabled}
        aria-label={ariaLabel}
        value={draft ?? displayVal}
        onChange={(e) => {
          const raw = e.target.value
          setDraft(raw)
          const trimmed = raw.trim()
          if (!trimmed || trimmed === "-" || trimmed === "." || trimmed === "-.") return
          const parsed = Number(trimmed)
          if (Number.isFinite(parsed) && parsed >= min && parsed <= max) {
            onChange(clampRound(parsed))
          }
        }}
        onBlur={commitDraft}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault()
            commitDraft()
            ;(e.currentTarget as HTMLInputElement).blur()
          } else if (e.key === "Escape") {
            e.preventDefault()
            setDraft(null)
            ;(e.currentTarget as HTMLInputElement).blur()
          }
        }}
        className="h-[22px] w-12 shrink-0 border-[3px] border-[#131415] bg-black px-0 text-center text-[12px] md:text-[11px] text-[#cccccc] outline-none focus:text-white [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <button
        type="button"
        disabled={atMax}
        aria-label={`增加${ariaLabel}`}
        onClick={() => {
          setDraft(null)
          onChange(clampRound(value + step))
        }}
        className="flex h-[20px] w-[24px] shrink-0 items-center justify-center text-[#cccccc] transition-colors hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
      >
        <ShbPlusIcon />
      </button>
    </span>
  )
}

function resolveSurfaceToolbarContext(
  scene: EditableScene | TwinSceneDocument,
  selectedTwinTarget: TwinSelectedTarget | undefined,
): SurfaceToolbarContext {
  const nodes = scene.nodes ?? []
  if (selectedTwinTarget?.kind === "material") {
    const brushOwner = nodes.find(
      (n) => n.kind === "materialBrush" && n.materialId === selectedTwinTarget.id,
    )
    return {
      isEditablePointWater: false,
      isPolygonPlane: false,
      isCurvedPatch: false,
      isParametricLine: false,
      isShallowWater: false,
      isMaterialBrush: false,
      isBrushWaterMaterial: Boolean(brushOwner),
      isBrushMaterialLayer: false,
      brushParentNode: brushOwner,
      isTerrain: false,
      isTerrainLayer: false,
    }
  }

  let selectedNode: TwinSceneNode | undefined
  if (selectedTwinTarget?.kind === "node") {
    selectedNode = nodes.find((n) => n.id === selectedTwinTarget.id)
  } else if (selectedTwinTarget?.kind === "cuboid") {
    selectedNode = nodes.find(
      (n) => n.id === selectedTwinTarget.id || n.props?.sourceLayerId === selectedTwinTarget.id,
    )
  }

  const isEditablePointWater = Boolean(
    selectedNode?.kind === "water" &&
      (selectedNode.props?.waterKind === "lake" ||
        selectedNode.props?.waterKind === "pool" ||
        selectedNode.props?.waterKind === "river"),
  )
  const isPolygonPlane = Boolean(
    selectedNode?.kind === "primitive" && selectedNode.props?.shape === "polygonPlane",
  )
  const isCurvedPatch = Boolean(
    selectedNode?.kind === "primitive" && selectedNode.props?.shape === "curvedPatch",
  )
  const isParametricLine =
    selectedNode?.kind === "parametricLine" && selectedNode.props?.kitPieceType !== "model-path"
  const isShallowWater = selectedNode?.kind === "shallowWater"
  const isMaterialBrush = selectedNode?.kind === "materialBrush"
  const isTerrain = selectedNode?.kind === "terrain"

  let isBrushMaterialLayer = false
  let isTerrainLayer = false
  let brushParentNode: TwinSceneNode | undefined = isMaterialBrush ? selectedNode : undefined

  if (selectedNode?.props?.kitPieceType === "terrain-material-layer") {
    const byId = new Map(nodes.map((n) => [n.id, n]))
    let cur = selectedNode.parentId ? byId.get(selectedNode.parentId) : undefined
    const seen = new Set<string>([selectedNode.id])
    let ownerFound = false
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      if (cur.kind === "materialBrush") {
        isBrushMaterialLayer = true
        brushParentNode = cur
        ownerFound = true
        break
      }
      if (cur.kind === "terrain") {
        isTerrainLayer = true
        ownerFound = true
        break
      }
      cur = cur.parentId ? byId.get(cur.parentId) : undefined
    }
    if (!ownerFound) {
      isTerrainLayer = true
    }
  }

  return {
    selectedNode,
    isEditablePointWater,
    isPolygonPlane,
    isCurvedPatch,
    isParametricLine,
    isShallowWater,
    isMaterialBrush,
    isBrushWaterMaterial: false,
    isBrushMaterialLayer,
    brushParentNode,
    isTerrain,
    isTerrainLayer,
  }
}

/** Floating top-left contextual toolbars replicating Shanhaibi v4.7.14 3D viewport `.city-control` controls for `地表` & `多边形平面`/`曲线面片`/`参数化线条` nodes. */
export function TwinSurfaceViewportToolbar({
  scene,
  selectedTwinTarget,
  surfaceAuthoring,
  onUpdateSurfaceAuthoring,
  onCancelSurfaceAuthoring,
  onCommitSurfaceAuthoring,
  onStartSurfaceAuthoring,
  onAddShallowWaterProducer,
  onPatchSelectedSurfaceProps,
  onPatchNodePropsById,
  disabled = false,
}: TwinSurfaceViewportToolbarProps) {
  const heightmapInputRef = useRef<HTMLInputElement | null>(null)
  const [heightmapDialogOpen, setHeightmapDialogOpen] = useState(false)
  const [heightmapMaxHeightDraft, setHeightmapMaxHeightDraft] = useState("100")
  const [pendingHeightmapFile, setPendingHeightmapFile] = useState<File | null>(null)
  const [heightmapError, setHeightmapError] = useState<string | null>(null)
  const ctx = resolveSurfaceToolbarContext(scene, selectedTwinTarget)
  const {
    selectedNode,
    isEditablePointWater,
    isPolygonPlane,
    isCurvedPatch,
    isParametricLine,
    isShallowWater,
    isMaterialBrush,
    isBrushWaterMaterial,
    isBrushMaterialLayer,
    brushParentNode,
    isTerrain,
    isTerrainLayer,
  } = ctx

  const showBrushBar = isMaterialBrush || isBrushWaterMaterial || isBrushMaterialLayer

  if (
    !surfaceAuthoring &&
    !isEditablePointWater &&
    !isPolygonPlane &&
    !isCurvedPatch &&
    !isParametricLine &&
    !isShallowWater &&
    !showBrushBar &&
    !isTerrain &&
    !isTerrainLayer
  ) {
    return null
  }

  const patchTargetProps = (
    targetNode: TwinSceneNode | undefined,
    patch: Record<string, unknown>,
    label?: string,
  ) => {
    if (targetNode && onPatchNodePropsById) {
      onPatchNodePropsById(targetNode.id, patch, label)
      return
    }
    onPatchSelectedSurfaceProps?.(patch, label)
  }

  const openHeightmapDialog = () => {
    const curMax = Number(selectedNode?.props?.heightmapMaxHeight ?? 100)
    setHeightmapMaxHeightDraft(String(Number.isFinite(curMax) && curMax > 0 ? curMax : 100))
    setPendingHeightmapFile(null)
    setHeightmapError(null)
    setHeightmapDialogOpen(true)
  }

  const handleHeightmapFileSelect = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null
    e.target.value = ""
    setPendingHeightmapFile(file)
    if (file) setHeightmapError(null)
  }

  const handleHeightmapDrop = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault()
    const file = e.dataTransfer.files?.[0] ?? null
    if (file) {
      setPendingHeightmapFile(file)
      setHeightmapError(null)
    }
  }

  const confirmHeightmapImport = async () => {
    if (!pendingHeightmapFile) {
      setHeightmapError("请先选择需要导入的图片文件")
      return
    }
    const parsedMaxH = Number(heightmapMaxHeightDraft.trim())
    const maxH = Math.max(0.1, Number.isFinite(parsedMaxH) && parsedMaxH > 0 ? parsedMaxH : 100)
    const fileName = pendingHeightmapFile.name
    const isJsonFile =
      /\.json$/i.test(fileName) ||
      pendingHeightmapFile.type.toLowerCase().includes("json")
    if (isJsonFile) {
      try {
        const jsonUrl = await uploadJsonAssetFile(pendingHeightmapFile, {
          validateTerrainHeightfield: true,
          wrapTopLevelArrayKey: "heights",
        })
        onPatchSelectedSurfaceProps?.(
          {
            heightmapUrl: "",
            "terrain-json-path": jsonUrl,
            heightmapMaxHeight: maxH,
            heightScale: maxH,
            maxHeight: maxH,
            heightmapScaleOverride: true,
            heightmapFileName: fileName,
          },
          "导入地形高度图",
        )
        setHeightmapDialogOpen(false)
        setPendingHeightmapFile(null)
        setHeightmapError(null)
      } catch (err) {
        setHeightmapError(err instanceof Error ? err.message : "JSON 高度文件导入失败")
      }
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === "string") {
        onPatchSelectedSurfaceProps?.(
          {
            heightmapUrl: reader.result,
            "terrain-json-path": "",
            heightmapMaxHeight: maxH,
            heightScale: maxH,
            maxHeight: maxH,
            heightmapScaleOverride: true,
            heightmapFileName: fileName,
          },
          "导入地形高度图",
        )
        setHeightmapDialogOpen(false)
        setPendingHeightmapFile(null)
        setHeightmapError(null)
      }
    }
    reader.readAsDataURL(pendingHeightmapFile)
  }

  return (
    <div
      className="city-control pointer-events-none flex flex-wrap items-center gap-[8px]"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {surfaceAuthoring ? (
        <div
          role="toolbar"
          aria-label={
            surfaceAuthoring.waterKind === "polygonPlane"
              ? "多边形平面点位绘制控制"
              : surfaceAuthoring.waterKind === "curvedPatch"
                ? "曲线面片点位绘制控制"
                : surfaceAuthoring.waterKind === "parametricLine"
                  ? "参数化线条点位绘制控制"
                  : "水体点位绘制控制"
          }
          className="editor-control pointer-events-auto flex flex-wrap items-center gap-[8px]"
        >
          {isRibbonAuthoringKind(surfaceAuthoring.waterKind) && (
            <>
              <fieldset
                aria-label={
                  surfaceAuthoring.waterKind === "curvedPatch"
                    ? "曲线面片控制点模式"
                    : "河流控制点模式"
                }
                className="m-0 inline-flex h-[26px] items-center overflow-hidden rounded-[4px] border-0 p-0 opacity-80"
              >
                {(
                  [
                    { id: "position", label: "位置" },
                    { id: "scaling", label: "缩放" },
                  ] as const
                ).map((mode, idx) => {
                  const activeMode = surfaceAuthoring.riverToolMode ?? "position"
                  const active = activeMode === mode.id
                  return (
                    <button
                      key={mode.id}
                      type="button"
                      disabled={disabled}
                      data-river-mode={mode.id}
                      aria-pressed={active}
                      aria-label={
                        surfaceAuthoring.waterKind === "curvedPatch"
                          ? `曲线面片控制模式 ${mode.id}`
                          : `河流控制模式 ${mode.id}`
                      }
                      title={mode.label}
                      onClick={() =>
                        onUpdateSurfaceAuthoring?.({
                          ...surfaceAuthoring,
                          riverToolMode: mode.id,
                        })
                      }
                      className={cn(
                        "flex h-[26px] w-[38px] items-center justify-center px-[12px] py-[7px] transition-colors disabled:opacity-50",
                        idx === 0 ? "rounded-l-[4px]" : "rounded-r-[4px]",
                        active
                          ? "bg-[#3b5aaf] text-white"
                          : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:bg-[rgba(74,90,122,0.85)] hover:text-white",
                      )}
                    >
                      {mode.id === "position" ? (
                        <ShbPositionIcon className="size-[12px]" />
                      ) : (
                        <ShbScalingIcon className="size-[12px]" />
                      )}
                      <span className="sr-only">{mode.label}</span>
                    </button>
                  )
                })}
              </fieldset>
              {surfaceAuthoring.riverToolMode === "scaling" &&
                surfaceAuthoring.draftPoints.length > 0 && (() => {
                  const activeIdx = Math.max(
                    0,
                    Math.min(
                      surfaceAuthoring.selectedPointIndex ?? surfaceAuthoring.draftPoints.length - 1,
                      surfaceAuthoring.draftPoints.length - 1,
                    ),
                  )
                  const activeWidth =
                    surfaceAuthoring.draftWidths?.[activeIdx] ??
                    defaultRibbonWidthForKind(surfaceAuthoring.waterKind)
                  return (
                    <label
                      htmlFor="river-point-width"
                      className={SHB_SLATE_OPTION_ITEM}
                    >
                      <span className="px-[5px] text-[12px] text-[#e5eaf2]">
                        点位#{activeIdx + 1}宽度
                      </span>
                      <ShbSlateDraftNumberInput
                        id="river-point-width"
                        min={0.5}
                        max={200}
                        disabled={disabled}
                        ariaLabel="点位宽度"
                        value={activeWidth}
                        onCommit={(w) => {
                          if (Number.isFinite(w) && w > 0) {
                            onUpdateSurfaceAuthoring?.(
                              adjustRiverAuthoringWidth(surfaceAuthoring, activeIdx, w),
                            )
                          }
                        }}
                      />
                    </label>
                  )
                })()}
            </>
          )}

          <div className={SHB_SLATE_OPTION_ITEM}>
            <span className="button-text px-[5px] text-[12px] text-[#e5eaf2]">偏移</span>
            <div className="flex items-center gap-[3px]">
              {(["X", "Y", "Z"] as const).map((axis, idx) => {
                const offsetInputId = `surface-authoring-offset-${axis.toLowerCase()}`
                return (
                  <label key={axis} htmlFor={offsetInputId} className="flex items-center">
                    <span className="sr-only">{axis}</span>
                    <ShbSlateDraftNumberInput
                      id={offsetInputId}
                      disabled={disabled}
                      ariaLabel={`偏移 ${axis}`}
                      value={surfaceAuthoring.offset[idx]!}
                      onCommit={(numVal) => {
                        const nextOffset: TwinVector3 = [...surfaceAuthoring.offset] as TwinVector3
                        nextOffset[idx] = numVal
                        onUpdateSurfaceAuthoring?.({
                          ...surfaceAuthoring,
                          offset: nextOffset,
                        })
                      }}
                    />
                  </label>
                )
              })}
            </div>
          </div>

          <div className={SHB_SLATE_OPTION_ITEM}>
            <span className="button-text px-[5px] text-[12px] text-[#e5eaf2]">物体中心</span>
            <Select
              value={surfaceAuthoring.centerMode}
              disabled={disabled}
              onValueChange={(nextMode) =>
                onUpdateSurfaceAuthoring?.({
                  ...surfaceAuthoring,
                  centerMode: nextMode as SurfaceCenterMode,
                })
              }
            >
              <SelectTrigger
                size="sm"
                aria-label="物体中心"
                className="h-[20px] w-[90px] rounded-none border border-white/20 bg-transparent px-[8px] text-[12px] text-[#cccccc] shadow-none data-[size=sm]:h-[20px]"
              >
                <SelectValue>
                  {surfaceAuthoring.centerMode === "self"
                    ? "自身"
                    : surfaceAuthoring.centerMode === "world"
                      ? "世界中心"
                      : "保持不变"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="keep" className="text-xs">保持不变</SelectItem>
                <SelectItem value="world" className="text-xs">世界中心</SelectItem>
                <SelectItem value="self" className="text-xs">自身</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {(() => {
            const stats = computeSurfaceAuthoringStats(surfaceAuthoring)
            const metricText = isOpenPathAuthoringKind(surfaceAuthoring.waterKind)
              ? stats.pathLengthM > 0
                ? `${stats.pointCount}点 · ${stats.pathLengthM}m`
                : `${stats.pointCount}/${surfaceAuthoring.minPoints}点`
              : stats.polygonAreaM2 > 0
                ? `${stats.pointCount}点 · ${stats.polygonAreaM2}m²`
                : `${stats.pointCount}/${surfaceAuthoring.minPoints}点`
            return (
              <>
                <span
                  data-testid="surface-authoring-stats"
                  className={cn(SHB_SLATE_OPTION_ITEM, "px-[8px] font-mono text-[11px] text-[#cbd5e1]")}
                >
                  {metricText}
                </span>
                {stats.pointCount > 0 && (
                  <button
                    type="button"
                    disabled={disabled}
                    aria-label="撤销上一个点位"
                    title="撤销上一个点位 (Backspace / 右键)"
                    onClick={() =>
                      onUpdateSurfaceAuthoring?.(popSurfaceAuthoringPoint(surfaceAuthoring))
                    }
                    className={SHB_SLATE_PILL_BTN}
                  >
                    <span className="button-text px-[4px] text-[12px] text-[#e5eaf2]">撤销</span>
                  </button>
                )}
              </>
            )
          })()}

          <button
            type="button"
            disabled={disabled}
            onClick={() =>
              onCancelSurfaceAuthoring
                ? onCancelSurfaceAuthoring()
                : onUpdateSurfaceAuthoring?.(null)
            }
            className={SHB_SLATE_PILL_BTN}
          >
            <ShbCancelIcon className="mr-[2px] size-[12px]" />
            <span className="button-text px-[5px] text-[12px] text-[#e5eaf2]">取消</span>
          </button>

          <button
            type="button"
            disabled={disabled}
            onClick={() => onCommitSurfaceAuthoring?.()}
            className={cn(SHB_SLATE_PILL_BTN, "hover:bg-[rgba(59,90,175,0.9)]")}
          >
            <ShbFinishIcon className="mr-[2px] size-[12px]" />
            <span className="button-text px-[5px] text-[12px] text-[#e5eaf2]">完成</span>
          </button>
        </div>
      ) : (
        (isEditablePointWater || isPolygonPlane || isCurvedPatch || isParametricLine) &&
        selectedNode && (
          <div className="editor-control pointer-events-auto flex items-center">
            <button
              type="button"
              disabled={disabled}
              aria-label="编辑"
              onClick={() => onStartSurfaceAuthoring?.(selectedNode.id)}
              className={SHB_SLATE_PILL_BTN}
            >
              <ShbEditIcon className="mr-[2px] size-[12px]" />
              <span className="button-text px-[5px] text-[12px] text-[#e5eaf2]">编辑</span>
            </button>
          </div>
        )
      )}

      {isShallowWater && selectedNode && (() => {
        const swRunning = selectedNode.props?.running !== false
        return (
          <div
            role="toolbar"
            aria-label="浅水模拟出水点控制"
            className="water-producer-controll-container pointer-events-auto flex items-center gap-[6px]"
          >
            <button
              type="button"
              disabled={disabled}
              onClick={() => onAddShallowWaterProducer?.(selectedNode.id)}
              className={SHB_SLATE_PILL_BTN}
            >
              <span className="button-text px-[5px] text-[12px] text-[#e5eaf2]">添加出水点</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-label={swRunning ? "暂停模拟" : "开始模拟"}
              onClick={() =>
                patchTargetProps(
                  selectedNode,
                  { running: !swRunning },
                  swRunning ? "暂停浅水模拟" : "开始浅水模拟",
                )
              }
              className={cn(
                SHB_SLATE_PILL_BTN,
                swRunning ? "bg-[#3b5aaf] text-white" : undefined,
              )}
            >
              <span className="button-text px-[4px] text-[12px] text-[#e5eaf2]">
                {swRunning ? "暂停" : "开始"}
              </span>
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-label="重置模拟"
              onClick={() => {
                patchTargetProps(
                  selectedNode,
                  {
                    running: false,
                    resetTick: (Number(selectedNode.props?.resetTick ?? 0) || 0) + 1,
                    updateCount: 0,
                  },
                  "重置浅水模拟",
                )
                if (typeof window !== "undefined") {
                  window.dispatchEvent(
                    new CustomEvent("dt:shallow-water-update", {
                      detail: { nodeId: selectedNode.id, updateCount: 0 },
                    }),
                  )
                }
              }}
              className={SHB_SLATE_PILL_BTN}
            >
              <span className="button-text px-[4px] text-[12px] text-[#e5eaf2]">重置</span>
            </button>
            <button
              type="button"
              disabled={disabled}
              aria-label="截取GIS深度"
              onClick={() =>
                patchTargetProps(
                  selectedNode,
                  {
                    gisDepthCaptured: true,
                    gisDepthCapturedTick:
                      (Number(selectedNode.props?.gisDepthCapturedTick ?? 0) || 0) + 1,
                  },
                  "截取GIS深度",
                )
              }
              className={SHB_SLATE_PILL_BTN}
            >
              <span className="button-text px-[4px] text-[12px] text-[#e5eaf2]">截取GIS深度</span>
            </button>
          </div>
        )
      })()}

      {showBrushBar && (() => {
        const brushOwner = brushParentNode ?? selectedNode
        if (!brushOwner) return null
        const brushActive = Boolean(brushOwner.props?.brushActive)
        const terrainCaptured = Boolean(brushOwner.props?.terrainCaptured)
        const eraseMode =
          Boolean(brushOwner.props?.eraseMode) ||
          brushOwner.props?.materialToolMode === "erase"
        const rawRadius = Number(
          brushOwner.props?.brushRadius ?? brushOwner.props?.["brush-radius"],
        )
        const brushRadius = Number.isFinite(rawRadius) && rawRadius > 0 ? rawRadius : 2
        const rawStrength = Number(
          brushOwner.props?.brushStrength ?? brushOwner.props?.strength,
        )
        const brushStrength =
          Number.isFinite(rawStrength) && rawStrength > 0
            ? Math.min(1, Math.max(0.05, rawStrength))
            : 1
        const strokeCount = Array.isArray(brushOwner.props?.strokes)
          ? brushOwner.props.strokes.length
          : 0
        const showPaintControls = brushActive || terrainCaptured
        const brushShape = brushOwner.props?.brushShape === "square" ? "square" : "circle"
        const brushSoftness = Number(brushOwner.props?.brushSoftness ?? 0.1)
        const waterChannelMatId = brushOwner.materialId
        const layerChannelMatId = (() => {
          if (typeof selectedNode?.props?.proxyMaterialId === "string" && selectedNode.props.proxyMaterialId) {
            return selectedNode.props.proxyMaterialId
          }
          const byId = new Map((scene.nodes ?? []).map((n) => [n.id, n]))
          let cur = selectedNode?.parentId ? byId.get(selectedNode.parentId) : undefined
          const seen = new Set<string>(selectedNode ? [selectedNode.id] : [])
          while (cur && !seen.has(cur.id)) {
            seen.add(cur.id)
            if (
              cur.props?.kitPieceType === "pbr-material-proxy" &&
              typeof cur.props.proxyMaterialId === "string" &&
              cur.props.proxyMaterialId
            ) {
              return cur.props.proxyMaterialId
            }
            if (cur.id === brushOwner.id) break
            cur = cur.parentId ? byId.get(cur.parentId) : undefined
          }
          const parentProxy = (scene.nodes ?? []).find(
            (n) => n.parentId === brushOwner.id && n.props?.kitPieceType === "pbr-material-proxy",
          )
          if (typeof parentProxy?.props?.proxyMaterialId === "string" && parentProxy.props.proxyMaterialId) {
            return parentProxy.props.proxyMaterialId
          }
          return typeof brushOwner.props?.targetMaterialId === "string" &&
            brushOwner.props.targetMaterialId &&
            brushOwner.props.targetMaterialId !== waterChannelMatId
            ? brushOwner.props.targetMaterialId
            : undefined
        })()
        const waterChannelPatch = {
          activeBrushChannel: "water" as const,
          ...(waterChannelMatId ? { targetMaterialId: waterChannelMatId } : {}),
        }
        const layerChannelPatch = {
          activeBrushChannel: "layer" as const,
          ...(layerChannelMatId ? { targetMaterialId: layerChannelMatId } : {}),
        }
        const handleCaptureTerrain = () =>
          patchTargetProps(
            brushOwner,
            {
              terrainCaptured: true,
              terrainCapturedTick: (Number(brushOwner.props?.terrainCapturedTick) || 0) + 1,
              "water-capture-mesh": `captured-terrain-${(Number(brushOwner.props?.terrainCapturedTick) || 0) + 1}`,
              ...(isBrushWaterMaterial
                ? {
                    brushActive: true,
                    eraseMode: false,
                    materialToolMode: "paint",
                    ...waterChannelPatch,
                  }
                : isBrushMaterialLayer
                  ? {
                      brushActive: true,
                      eraseMode: false,
                      materialToolMode: "paint",
                      ...layerChannelPatch,
                    }
                  : {}),
            },
            "截取地形",
          )

        return (
          <div
            role="toolbar"
            aria-label={
              isBrushWaterMaterial
                ? "水体材质笔刷工具栏"
                : isBrushMaterialLayer
                  ? "非水体材质层笔刷工具栏"
                  : "材质笔刷视口工具"
            }
            className={cn(
              "pointer-events-auto flex flex-wrap items-center gap-[8px]",
              isBrushWaterMaterial && showPaintControls && "water-brush-toolbar",
              isBrushMaterialLayer && showPaintControls && "terrain-brush-toolbar",
            )}
          >
            <button
              type="button"
              disabled={disabled}
              onClick={handleCaptureTerrain}
              className="capture-button inline-flex h-[32px] items-center rounded-[2px] border border-[rgba(58,70,95,0.7)] bg-[linear-gradient(180deg,rgb(38,45,51)_0%,rgb(19,20,21)_100%)] px-[15px] text-[14px] font-medium text-white transition-colors hover:border-[#0089ff] disabled:opacity-50"
            >
              <ShbCaptureTerrainIcon className="size-[18px]" />
              <span className="button-text ml-[3px] leading-none">截取地形</span>
            </button>

            {showPaintControls && isBrushWaterMaterial && (
              <>
                <div className={cn("terrain-brush-type", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷类型</span>
                  <div className="terrain-brush-type-group inline-flex overflow-hidden rounded-[4px] opacity-85">
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={brushActive && !eraseMode}
                      title="涂抹"
                      onClick={() =>
                        patchTargetProps(
                          brushOwner,
                          {
                            brushActive: true,
                            eraseMode: false,
                            materialToolMode: "paint",
                            ...waterChannelPatch,
                          },
                          "切换到水体涂抹",
                        )
                      }
                      className={cn(
                        "flex h-[24px] w-[30px] items-center justify-center rounded-l-[4px] transition-colors",
                        brushActive && !eraseMode
                          ? "bg-[#0089ff] text-white"
                          : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                      )}
                    >
                      <ShbEditIcon className="size-[16px]" />
                      <span className="sr-only">涂抹</span>
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={brushActive && eraseMode}
                      title="擦除"
                      onClick={() =>
                        patchTargetProps(
                          brushOwner,
                          {
                            brushActive: true,
                            eraseMode: true,
                            materialToolMode: "erase",
                            ...waterChannelPatch,
                          },
                          "切换到水体擦除",
                        )
                      }
                      className={cn(
                        "flex h-[24px] w-[30px] items-center justify-center rounded-r-[4px] transition-colors",
                        brushActive && eraseMode
                          ? "bg-[#0089ff] text-white"
                          : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                      )}
                    >
                      <ShbEraseIcon className="size-[16px]" />
                      <span className="sr-only">擦除</span>
                    </button>
                  </div>
                </div>

                <div className={cn("terrain-brush-size", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷大小</span>
                  <ShbTerrainNumberInput
                    id="material-brush-radius"
                    ariaLabel="材质笔刷大小"
                    value={brushRadius}
                    min={0.5}
                    max={100}
                    step={0.5}
                    precision={1}
                    disabled={disabled}
                    onChange={(v) =>
                      patchTargetProps(
                        brushOwner,
                        { brushRadius: v, "brush-radius": v, ...waterChannelPatch },
                        "调整材质笔刷大小",
                      )
                    }
                  />
                </div>

                <div className={cn("terrain-brush-density", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">强度</span>
                  <ShbTerrainNumberInput
                    id="material-brush-strength"
                    ariaLabel="材质笔刷强度"
                    value={brushStrength}
                    min={0.05}
                    max={1}
                    step={0.05}
                    precision={2}
                    disabled={disabled}
                    onChange={(v) =>
                      patchTargetProps(
                        brushOwner,
                        { brushStrength: v, strength: v, ...waterChannelPatch },
                        "调整材质笔刷强度",
                      )
                    }
                  />
                </div>

                {strokeCount > 0 && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      patchTargetProps(
                        brushOwner,
                        { strokes: [], strokeChannels: [], strokeMaterialIds: [], ...waterChannelPatch },
                        "清空材质笔刷笔触",
                      )
                    }
                    className={cn(SHB_DARK_GRADIENT_CAPSULE, "gap-1 hover:text-rose-300")}
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                    <span>清空</span>
                  </button>
                )}
              </>
            )}

            {showPaintControls && isBrushMaterialLayer && (
              <>
                <div className={cn("terrain-brush-type", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷类型</span>
                  <div className="terrain-brush-type-group inline-flex overflow-hidden rounded-[4px] opacity-85">
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={brushActive && !eraseMode}
                      title="绘制"
                      onClick={() =>
                        patchTargetProps(
                          brushOwner,
                          {
                            brushActive: true,
                            eraseMode: false,
                            materialToolMode: "paint",
                            ...layerChannelPatch,
                          },
                          "切换到非水体材质绘制",
                        )
                      }
                      className={cn(
                        "flex h-[24px] w-[30px] items-center justify-center rounded-l-[4px] transition-colors",
                        brushActive && !eraseMode
                          ? "bg-[#0089ff] text-white"
                          : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                      )}
                    >
                      <ShbEditIcon className="size-[16px]" />
                      <span className="sr-only">绘制</span>
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={brushActive && eraseMode}
                      title="橡皮"
                      onClick={() =>
                        patchTargetProps(
                          brushOwner,
                          {
                            brushActive: true,
                            eraseMode: true,
                            materialToolMode: "erase",
                            ...layerChannelPatch,
                          },
                          "切换到非水体材质橡皮",
                        )
                      }
                      className={cn(
                        "flex h-[24px] w-[30px] items-center justify-center rounded-r-[4px] transition-colors",
                        brushActive && eraseMode
                          ? "bg-[#0089ff] text-white"
                          : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                      )}
                    >
                      <ShbEraseIcon className="size-[16px]" />
                      <span className="sr-only">橡皮</span>
                    </button>
                  </div>
                </div>

                <div className={cn("terrain-brush-shape", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷形状</span>
                  <div className="terrain-brush-shape-group inline-flex overflow-hidden rounded-[4px] opacity-85">
                    {(
                      [
                        { id: "circle", label: "圆形" },
                        { id: "square", label: "方形" },
                      ] as const
                    ).map((shape, idx) => (
                      <button
                        key={shape.id}
                        type="button"
                        disabled={disabled}
                        aria-pressed={brushShape === shape.id}
                        title={shape.label}
                        onClick={() =>
                          patchTargetProps(
                            brushOwner,
                            { brushShape: shape.id, ...layerChannelPatch },
                            "调整材质笔刷形状",
                          )
                        }
                        className={cn(
                          "flex h-[24px] w-[30px] items-center justify-center transition-colors",
                          idx === 0 ? "rounded-l-[4px]" : "rounded-r-[4px]",
                          brushShape === shape.id
                            ? "bg-[#0089ff] text-white"
                            : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                        )}
                      >
                        {shape.id === "circle" ? (
                          <ShbBrushCircleIcon className="size-[16px]" />
                        ) : (
                          <ShbBrushSquareIcon className="size-[16px]" />
                        )}
                        <span className="sr-only">{shape.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className={cn("terrain-brush-density", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷强度</span>
                  <ShbTerrainNumberInput
                    id="material-brush-strength"
                    ariaLabel="笔刷强度"
                    value={brushStrength}
                    min={0.05}
                    max={1}
                    step={0.05}
                    precision={2}
                    disabled={disabled}
                    onChange={(v) =>
                      patchTargetProps(
                        brushOwner,
                        { brushStrength: v, strength: v, ...layerChannelPatch },
                        "调整材质笔刷强度",
                      )
                    }
                  />
                </div>

                <div className={cn("terrain-brush-size", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷大小</span>
                  <ShbTerrainNumberInput
                    id="material-brush-radius"
                    ariaLabel="笔刷大小"
                    value={brushRadius}
                    min={0.5}
                    max={100}
                    step={0.5}
                    precision={1}
                    disabled={disabled}
                    onChange={(v) =>
                      patchTargetProps(
                        brushOwner,
                        { brushRadius: v, "brush-radius": v, ...layerChannelPatch },
                        "调整材质笔刷大小",
                      )
                    }
                  />
                </div>

                <div className={cn("terrain-brush-soft", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷柔和度</span>
                  <ShbTerrainNumberInput
                    id="material-brush-softness"
                    ariaLabel="笔刷柔和度"
                    value={brushSoftness}
                    min={0}
                    max={1}
                    step={0.1}
                    precision={1}
                    disabled={disabled}
                    onChange={(v) =>
                      patchTargetProps(
                        brushOwner,
                        { brushSoftness: v, ...layerChannelPatch },
                        "调整材质笔刷柔和度",
                      )
                    }
                  />
                </div>

                {strokeCount > 0 && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      patchTargetProps(
                        brushOwner,
                        { strokes: [], strokeChannels: [], strokeMaterialIds: [], ...layerChannelPatch },
                        "清空材质笔刷笔触",
                      )
                    }
                    className={cn(SHB_DARK_GRADIENT_CAPSULE, "gap-1 hover:text-rose-300")}
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                    <span>清空</span>
                  </button>
                )}
              </>
            )}

            {showPaintControls && isMaterialBrush && (
              <>
                <div className={cn("terrain-brush-type", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">模式</span>
                  <div className="terrain-brush-type-group inline-flex overflow-hidden rounded-[4px] opacity-85">
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={!brushActive}
                      title="移动"
                      onClick={() =>
                        patchTargetProps(
                          brushOwner,
                          { brushActive: false, eraseMode: false, materialToolMode: "move" },
                          "切换到移动模式",
                        )
                      }
                      className={cn(
                        "flex h-[24px] w-[30px] items-center justify-center rounded-l-[4px] transition-colors",
                        !brushActive
                          ? "bg-[#0089ff] text-white"
                          : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                      )}
                    >
                      <ShbPositionIcon className="size-[14px]" />
                      <span className="sr-only">移动</span>
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={brushActive && !eraseMode}
                      title="绘制"
                      onClick={() =>
                        patchTargetProps(
                          brushOwner,
                          { brushActive: true, eraseMode: false, materialToolMode: "paint" },
                          "切换到材质绘制",
                        )
                      }
                      className={cn(
                        "flex h-[24px] w-[30px] items-center justify-center transition-colors",
                        brushActive && !eraseMode
                          ? "bg-[#0089ff] text-white"
                          : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                      )}
                    >
                      <ShbEditIcon className="size-[15px]" />
                      <span className="sr-only">绘制</span>
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      aria-pressed={brushActive && eraseMode}
                      title="擦除"
                      onClick={() =>
                        patchTargetProps(
                          brushOwner,
                          { brushActive: true, eraseMode: true, materialToolMode: "erase" },
                          "切换到材质橡皮擦",
                        )
                      }
                      className={cn(
                        "flex h-[24px] w-[30px] items-center justify-center rounded-r-[4px] transition-colors",
                        brushActive && eraseMode
                          ? "bg-[#0089ff] text-white"
                          : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                      )}
                    >
                      <ShbEraseIcon className="size-[15px]" />
                      <span className="sr-only">擦除</span>
                    </button>
                  </div>
                </div>

                <div className={cn("terrain-brush-size", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">半径</span>
                  <ShbTerrainNumberInput
                    id="material-brush-radius"
                    ariaLabel="材质笔刷半径"
                    value={brushRadius}
                    min={0.5}
                    max={100}
                    step={0.5}
                    precision={1}
                    disabled={disabled}
                    onChange={(v) =>
                      patchTargetProps(
                        brushOwner,
                        { brushRadius: v, "brush-radius": v },
                        "调整材质笔刷半径",
                      )
                    }
                  />
                </div>

                <div className={cn("terrain-brush-density", SHB_DARK_GRADIENT_CAPSULE)}>
                  <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">强度</span>
                  <ShbTerrainNumberInput
                    id="material-brush-strength"
                    ariaLabel="材质笔刷强度"
                    value={brushStrength}
                    min={0.05}
                    max={1}
                    step={0.05}
                    precision={2}
                    disabled={disabled}
                    onChange={(v) =>
                      patchTargetProps(
                        brushOwner,
                        { brushStrength: v, strength: v },
                        "调整材质笔刷强度",
                      )
                    }
                  />
                </div>

                {strokeCount > 0 && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() =>
                      patchTargetProps(
                        brushOwner,
                        { strokes: [], strokeChannels: [], strokeMaterialIds: [] },
                        "清空材质笔刷笔触",
                      )
                    }
                    className={cn(SHB_DARK_GRADIENT_CAPSULE, "gap-1 hover:text-rose-300")}
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                    <span>清空</span>
                  </button>
                )}
              </>
            )}
          </div>
        )
      })()}

      {(isTerrain || isTerrainLayer) && selectedNode && (
        <div
          role="toolbar"
          aria-label="地形笔刷工具栏"
          className="terrain-brush-toolbar pointer-events-auto flex flex-wrap items-center gap-[8px]"
        >
          {isTerrain && (
            <>
              <input
                ref={heightmapInputRef}
                type="file"
                accept="image/*,.json"
                className="hidden"
                aria-label="上传地形高度图"
                onChange={handleHeightmapFileSelect}
              />
              <button
                type="button"
                disabled={disabled}
                onClick={openHeightmapDialog}
                className="inline-flex h-[32px] items-center rounded-none border border-[rgba(58,70,95,0.7)] bg-[rgba(58,70,95,0.7)] px-[15px] text-[14px] font-medium text-white transition-colors hover:bg-[rgba(74,90,122,0.85)] disabled:opacity-50"
              >
                <ShbEditIcon className="mr-[4px] size-[20px]" />
                <span className="button-text leading-none">导入地形高度图</span>
              </button>
            </>
          )}

          {(() => {
            const terrainBrushActive = Boolean(selectedNode.props?.brushActive)
            const activeSculptMode = resolveTerrainSculptMode(selectedNode.props)
            const toggleTerrainSculptMode = (mode: TerrainSculptMode, enableLabel: string) => {
              const currentlyActive = terrainBrushActive && activeSculptMode === mode
              const nextActive = !currentlyActive
              onPatchSelectedSurfaceProps?.(
                {
                  brushType: "sculpt",
                  brushActive: nextActive,
                  sculptDirection: mode,
                  sculptMode: mode,
                },
                nextActive ? enableLabel : "关闭地形笔刷",
              )
            }
            return (
              <div className={cn("terrain-brush-type", SHB_DARK_GRADIENT_CAPSULE)}>
                <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷类型</span>
                <div className="terrain-brush-type-group inline-flex overflow-hidden rounded-[4px] opacity-85">
                  <button
                    type="button"
                    disabled={disabled}
                    data-sculpt-mode={isTerrain ? "raise" : undefined}
                    aria-pressed={
                      terrainBrushActive && (isTerrainLayer || activeSculptMode === "raise")
                    }
                    title={
                      isTerrain
                        ? "地形雕塑 [1]：左键向上隆起，按住 Ctrl 反向压凹，按住 Shift 临时平滑（再次点击关闭笔刷）"
                        : "材质绘制：绘制当前地形材质层（再次点击关闭笔刷）"
                    }
                    onClick={() => {
                      if (isTerrainLayer) {
                        const nextActive = !terrainBrushActive
                        onPatchSelectedSurfaceProps?.(
                          {
                            brushType: "materialPaint",
                            brushActive: nextActive,
                          },
                          nextActive ? "启用地形材质绘制笔刷" : "关闭地形笔刷",
                        )
                        return
                      }
                      toggleTerrainSculptMode("raise", "启用地形雕塑笔刷")
                    }}
                    className={cn(
                      "flex h-[24px] w-[30px] items-center justify-center transition-colors",
                      isTerrain ? "rounded-l-[4px]" : "rounded-[4px]",
                      terrainBrushActive && (isTerrainLayer || activeSculptMode === "raise")
                        ? "bg-[#0089ff] text-white"
                        : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                    )}
                  >
                    {isTerrainLayer ? (
                      <ShbEditIcon className="size-[16px]" />
                    ) : (
                      <ShbBrushCarveIcon className="size-[16px]" />
                    )}
                    <span className="sr-only">{isTerrainLayer ? "材质绘制" : "地形雕塑"}</span>
                  </button>

                  {isTerrain && (
                    <>
                      <button
                        type="button"
                        disabled={disabled}
                        data-sculpt-mode="lower"
                        aria-pressed={terrainBrushActive && activeSculptMode === "lower"}
                        title="下凹雕刻 [2]：向下挖掘坑洼，按住 Ctrl 向上隆起，按住 Shift 临时平滑（再次点击关闭笔刷）"
                        onClick={() => toggleTerrainSculptMode("lower", "启用地形下凹雕刻")}
                        className={cn(
                          "flex h-[24px] w-[30px] items-center justify-center transition-colors",
                          terrainBrushActive && activeSculptMode === "lower"
                            ? "bg-[#0089ff] text-white"
                            : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                        )}
                      >
                        <ShbBrushLowerIcon className="size-[16px]" />
                        <span className="sr-only">下凹雕刻</span>
                      </button>

                      <button
                        type="button"
                        disabled={disabled}
                        data-sculpt-mode="smooth"
                        aria-pressed={terrainBrushActive && activeSculptMode === "smooth"}
                        title="平滑 [3]：柔和过渡陡坡与尖峰（任意模式按住 Shift + 左键也可临时平滑；再次点击关闭笔刷）"
                        onClick={() => toggleTerrainSculptMode("smooth", "启用地形平滑笔刷")}
                        className={cn(
                          "flex h-[24px] w-[30px] items-center justify-center transition-colors",
                          terrainBrushActive && activeSculptMode === "smooth"
                            ? "bg-[#0089ff] text-white"
                            : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                        )}
                      >
                        <ShbBrushSmoothIcon className="size-[16px]" />
                        <span className="sr-only">平滑</span>
                      </button>

                      <button
                        type="button"
                        disabled={disabled}
                        data-sculpt-mode="flatten"
                        aria-pressed={terrainBrushActive && activeSculptMode === "flatten"}
                        title="压平 [4]：沿起始点击高度推平周围地形，按住 Ctrl + 左键直接铲平回 0m（再次点击关闭笔刷）"
                        onClick={() => toggleTerrainSculptMode("flatten", "启用地形压平笔刷")}
                        className={cn(
                          "flex h-[24px] w-[30px] items-center justify-center transition-colors",
                          terrainBrushActive && activeSculptMode === "flatten"
                            ? "bg-[#0089ff] text-white"
                            : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                        )}
                      >
                        <ShbBrushFlattenIcon className="size-[16px]" />
                        <span className="sr-only">压平</span>
                      </button>

                      <button
                        type="button"
                        disabled={disabled}
                        data-sculpt-mode="hole"
                        aria-pressed={terrainBrushActive && activeSculptMode === "hole"}
                        title="挖洞透空 [5]：真实镂空地形网格以透视内部/地下空间，按住 Ctrl + 左键填补洞口（再次点击关闭笔刷）"
                        onClick={() => toggleTerrainSculptMode("hole", "启用地形挖洞笔刷")}
                        className={cn(
                          "flex h-[24px] w-[30px] items-center justify-center rounded-r-[4px] transition-colors",
                          terrainBrushActive && activeSculptMode === "hole"
                            ? "bg-[#0089ff] text-white"
                            : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                        )}
                      >
                        <ShbBrushHoleIcon className="size-[16px]" />
                        <span className="sr-only">挖洞透空</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
            )
          })()}

          <div className={cn("terrain-brush-shape", SHB_DARK_GRADIENT_CAPSULE)}>
            <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷形状</span>
            <div className="terrain-brush-shape-group inline-flex overflow-hidden rounded-[4px] opacity-85">
              {(
                [
                  { id: "circle", label: "圆形" },
                  { id: "square", label: "方形" },
                ] as const
              ).map((shape, idx) => {
                const currentShape =
                  selectedNode.props?.brushShape === "square" ? "square" : "circle"
                const active = currentShape === shape.id
                return (
                  <button
                    key={shape.id}
                    type="button"
                    disabled={disabled}
                    aria-pressed={active}
                    title={shape.label}
                    onClick={() =>
                      onPatchSelectedSurfaceProps?.({ brushShape: shape.id }, "调整地形笔刷形状")
                    }
                    className={cn(
                      "flex h-[24px] w-[30px] items-center justify-center transition-colors",
                      idx === 0 ? "rounded-l-[4px]" : "rounded-r-[4px]",
                      active
                        ? "bg-[#0089ff] text-white"
                        : "bg-[rgba(58,70,95,0.7)] text-[#cccccc] hover:text-white",
                    )}
                  >
                    {shape.id === "circle" ? (
                      <ShbBrushCircleIcon className="size-[16px]" />
                    ) : (
                      <ShbBrushSquareIcon className="size-[16px]" />
                    )}
                    <span className="sr-only">{shape.label}</span>
                  </button>
                )
              })}
            </div>
          </div>

          <div className={cn("terrain-brush-density", SHB_DARK_GRADIENT_CAPSULE)}>
            <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷强度</span>
            <ShbTerrainNumberInput
              id="terrain-brush-strength"
              ariaLabel="笔刷强度"
              value={Number(selectedNode.props?.brushStrength ?? 1.0)}
              min={0}
              max={20}
              step={0.1}
              precision={1}
              disabled={disabled}
              onChange={(val) =>
                onPatchSelectedSurfaceProps?.({ brushStrength: val }, "调整地形笔刷强度")
              }
            />
          </div>

          <div className={cn("terrain-brush-size", SHB_DARK_GRADIENT_CAPSULE)}>
            <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷大小</span>
            <ShbTerrainNumberInput
              id="terrain-brush-size"
              ariaLabel="笔刷大小"
              value={Number(selectedNode.props?.brushSize ?? 100.0)}
              min={0.5}
              max={1000}
              step={1}
              precision={1}
              disabled={disabled}
              onChange={(val) =>
                onPatchSelectedSurfaceProps?.({ brushSize: val }, "调整地形笔刷大小")
              }
            />
          </div>

          <div className={cn("terrain-brush-soft", SHB_DARK_GRADIENT_CAPSULE)}>
            <span className="button-text mr-[10px] text-[12px] text-[#e5eaf2]">笔刷柔和度</span>
            <ShbTerrainNumberInput
              id="terrain-brush-softness"
              ariaLabel="笔刷柔和度"
              value={Number(selectedNode.props?.brushSoftness ?? 0.1)}
              min={0}
              max={1}
              step={0.1}
              precision={1}
              disabled={disabled}
              onChange={(val) =>
                onPatchSelectedSurfaceProps?.({ brushSoftness: val }, "调整地形笔刷柔和度")
              }
            />
          </div>

          {isTerrain && (
            <div className={cn("terrain-quick-actions gap-[6px]", SHB_DARK_GRADIENT_CAPSULE)}>
              <button
                type="button"
                disabled={disabled}
                data-terrain-action="generate-mountain"
                title="一键生成阿尔卑斯程序化山脉（再次点击切换随机山脉形态，支持 Ctrl+Z 撤销）"
                onClick={() =>
                  onPatchSelectedSurfaceProps?.(
                    buildTerrainMountainPresetPatch(selectedNode.props),
                    "一键生成山脉",
                  )
                }
                className="inline-flex h-[24px] items-center gap-[4px] rounded-[4px] bg-[rgba(58,70,95,0.75)] px-[8px] text-[12px] text-[#e5eaf2] transition-colors hover:bg-[#0089ff] hover:text-white disabled:opacity-50"
              >
                <ShbTerrainMountainIcon className="size-[14px]" />
                <span>生成山脉</span>
              </button>
              <button
                type="button"
                disabled={disabled}
                data-terrain-action="reset-flat"
                title="一键重置为平坦地面（清空雕刻、挖洞与高度图，支持 Ctrl+Z 撤销）"
                onClick={() =>
                  onPatchSelectedSurfaceProps?.(buildTerrainResetFlatPatch(), "重置地形为平地")
                }
                className="inline-flex h-[24px] items-center gap-[4px] rounded-[4px] bg-[rgba(58,70,95,0.75)] px-[8px] text-[12px] text-[#e5eaf2] transition-colors hover:bg-rose-600/85 hover:text-white disabled:opacity-50"
              >
                <ShbTerrainResetIcon className="size-[14px]" />
                <span>重置平地</span>
              </button>
            </div>
          )}
        </div>
      )}

      {isTerrain && (
        <Dialog open={heightmapDialogOpen} onOpenChange={setHeightmapDialogOpen}>
          <DialogContent
            aria-label="导入地形高度图"
            className="w-[350px] gap-0 rounded-none border-0 bg-[#1e1e1e] p-[16px] text-white shadow-[0_12px_32px_4px_rgba(0,0,0,0.36),0_8px_20px_0_rgba(0,0,0,0.72)] sm:max-w-[350px]"
          >
            <DialogHeader className="pb-[16px] text-left">
              <DialogTitle className="text-[14px] font-normal leading-[20px] text-white">
                导入地形高度图
              </DialogTitle>
            </DialogHeader>

            <form
              noValidate
              onSubmit={(e) => {
                e.preventDefault()
                void confirmHeightmapImport()
              }}
            >
              <div className="content-wrapper text-[14px] text-[#cccccc]">
                <div className="input-item mb-[15px]">
                  <label
                    htmlFor="terrain-import-max-height"
                    className="item-title block leading-[30px] text-[#cccccc]"
                  >
                    最大高度
                  </label>
                  <input
                    id="terrain-import-max-height"
                    type="number"
                    min={0.1}
                    max={2000}
                    step="any"
                    aria-label="最大高度"
                    placeholder="最大高度"
                    value={heightmapMaxHeightDraft}
                    onChange={(e) => {
                      setHeightmapMaxHeightDraft(e.target.value)
                      if (heightmapError) setHeightmapError(null)
                    }}
                    className="h-[32px] w-full rounded-none border-0 bg-transparent px-[11px] text-[14px] text-[#cccccc] shadow-[inset_0_0_0_1px_rgb(84,85,86)] outline-none transition-shadow focus:shadow-[inset_0_0_0_1px_rgb(0,137,255)] [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                </div>

                <div className="input-item mb-[15px]">
                  <div className="item-title leading-[30px] text-[#cccccc]">
                    选择需要导入的高度图
                  </div>
                  <button
                    type="button"
                    onClick={() => heightmapInputRef.current?.click()}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={handleHeightmapDrop}
                    className="flex h-[82px] w-full cursor-pointer items-center justify-center rounded-[6px] border border-dashed border-[#545556] bg-transparent px-[10px] text-[13px] text-[#cccccc] transition-colors hover:border-[#0089ff] hover:text-white"
                  >
                    <span className="truncate">
                      {pendingHeightmapFile ? pendingHeightmapFile.name : "选择高度图片"}
                    </span>
                  </button>
                </div>

                {heightmapError && (
                  <p role="alert" className="mb-2 text-[12px] text-rose-400">
                    {heightmapError}
                  </p>
                )}
              </div>

              <DialogFooter className="pt-[16px] sm:justify-end">
                <button
                  type="submit"
                  className="inline-flex h-[32px] min-w-[60px] items-center justify-center rounded-none border border-[#0089ff] bg-[#0089ff] px-[15px] text-[14px] font-medium text-white transition-colors hover:bg-[#1a96ff]"
                >
                  导入
                </button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}
