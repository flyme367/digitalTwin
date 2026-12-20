import { useMemo, useState } from "react"
import { Play } from "lucide-react"
import {
  ShbCancelIcon,
  ShbEditIcon,
  ShbFinishIcon,
  ShbLoopIcon,
  ShbPlaceByPointIcon,
  ShbPlayAnimIcon,
  ShbPlaySpeedIcon,
  ShbSwitchControl,
} from "@/components/TwinShanhaibiToolbarIcons"
import type { EditableScene, TwinSelectedTarget } from "@/lib/editorTypes"
import {
  capturePathAnimationFrameBaseline,
  isParticleManagerNode,
  restorePathAuthoringBaseline,
  type ParticleAuthoringState,
  type PathAuthoringState,
} from "@/lib/twinFxSceneAuthoring"
import type { TwinSceneDocument, TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"

/** Exact ShanHaiBi v4.7.14 `.city-control .editor-control` button (`h: 26px, min-w: 66px, #3A465FB3`). */
const SHB_FX_BTN =
  "el-button inline-flex h-[26px] min-w-[66px] cursor-pointer items-center justify-center gap-[4px] rounded-none border border-[rgba(58,70,95,0.7)] bg-[rgba(58,70,95,0.7)] px-[8px] text-[12px] leading-none font-normal text-[#e5eaf2] transition-colors hover:border-[rgba(117,126,143,0.79)] hover:bg-[rgba(117,126,143,0.79)] disabled:pointer-events-none disabled:opacity-45"

/** Exact ShanHaiBi v4.7.14 `.city-control .piece-control .option-item` glass pill (`h: 26px, r: 4px`). */
const SHB_FX_OPTION_PILL =
  "option-item inline-flex h-[26px] items-center gap-[5px] rounded-[4px] bg-[rgba(58,70,95,0.7)] px-[6px] py-[3px] text-[12px] leading-none text-[#e5eaf2]"

/** Exact ShanHaiBi v4.7.14 `.option-item` inline numeric input (`w: 60px, h: 20px`). */
const SHB_FX_NUM_INPUT =
  "h-[20px] w-[60px] rounded-[2px] border border-white/20 bg-transparent px-[6px] text-[12px] text-[#cccccc] outline-none transition-colors focus:border-[#0089ff] focus:text-white"

const STOP_POINTER = {
  onPointerDown: (e: React.PointerEvent) => e.stopPropagation(),
  onPointerUp: (e: React.PointerEvent) => e.stopPropagation(),
  onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
}

export interface TwinFxViewportToolbarProps {
  scene: EditableScene
  selectedTwinTarget: TwinSelectedTarget
  pathAuthoring: PathAuthoringState | null
  onChangePathAuthoring: (next: PathAuthoringState | null) => void
  onCancelPathAuthoring?: () => void
  onCommitPathAuthoring?: () => void
  onDraftUpdatePathOffset?: (nodeId: string, nextOffset: TwinVector3) => void
  particleAuthoring?: ParticleAuthoringState | null
  onChangeParticleAuthoring?: (next: ParticleAuthoringState | null) => void
  onUpdateTwinScene?: (updater: (prev: TwinSceneDocument) => TwinSceneDocument, label?: string) => void
  onStartWalkPatrol?: (cameraId: string, loopPatrol: boolean) => void
}

function patchNodeProps(
  doc: TwinSceneDocument,
  nodeId: string,
  patch: Record<string, unknown>,
): TwinSceneDocument {
  return {
    ...doc,
    nodes: (doc.nodes ?? []).map((n) =>
      n.id === nodeId ? { ...n, props: { ...n.props, ...patch } } : n,
    ),
  }
}

function readVec3Prop(raw: unknown, fallback: TwinVector3 = [0, 0, 0]): TwinVector3 {
  if (Array.isArray(raw) && raw.length >= 3) {
    const x = Number(raw[0])
    const y = Number(raw[1])
    const z = Number(raw[2])
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      return [x, y, z]
    }
  }
  return fallback
}

function ShbInlineNumberInput({
  id,
  ariaLabel,
  value,
  step = 1,
  min,
  onCommit,
}: {
  id?: string
  ariaLabel?: string
  value: number
  step?: number
  min?: number
  onCommit: (next: number) => void
}) {
  const [draft, setDraft] = useState<string>(() => String(value))
  const [focused, setFocused] = useState(false)

  return (
    <input
      id={id}
      type="number"
      step={step}
      min={min}
      aria-label={ariaLabel}
      value={focused ? draft : String(value)}
      onFocus={() => {
        setFocused(true)
        setDraft(String(value))
      }}
      onBlur={() => {
        setFocused(false)
        const parsed = Number(draft)
        if (draft.trim() !== "" && Number.isFinite(parsed)) {
          const clamped = min !== undefined ? Math.max(min, parsed) : parsed
          onCommit(clamped)
          setDraft(String(clamped))
        } else {
          setDraft(String(value))
        }
      }}
      onChange={(e) => {
        const raw = e.target.value
        setDraft(raw)
        if (raw.trim() === "" || raw === "-" || raw === "." || raw === "-.") return
        const parsed = Number(raw)
        if (Number.isFinite(parsed)) {
          onCommit(min !== undefined ? Math.max(min, parsed) : parsed)
        }
      }}
      className={SHB_FX_NUM_INPUT}
    />
  )
}

export function TwinFxViewportToolbar({
  scene,
  selectedTwinTarget,
  pathAuthoring,
  onChangePathAuthoring,
  onCancelPathAuthoring,
  onCommitPathAuthoring,
  onDraftUpdatePathOffset,
  particleAuthoring = null,
  onChangeParticleAuthoring,
  onUpdateTwinScene,
  onStartWalkPatrol,
}: TwinFxViewportToolbarProps) {
  const activeNode: TwinSceneNode | undefined = useMemo(() => {
    if (selectedTwinTarget?.kind !== "node") return undefined
    return (scene.nodes ?? []).find((n) => n.id === selectedTwinTarget.id)
  }, [scene.nodes, selectedTwinTarget])

  const activeWalkCamera = useMemo(() => {
    if (selectedTwinTarget?.kind !== "camera") return undefined
    const cam = (scene.cameras ?? []).find((c) => c.id === selectedTwinTarget.id)
    return cam?.kind === "walk" ? cam : undefined
  }, [scene.cameras, selectedTwinTarget])

  // 1. Live ShanHaiBi v4.7.14 `粒子组` `.scene-edit-mode-control`:
  //    Single 40x32px `place-by-point` radio button (`title="添加"`), active `#3b5aaf` when placing.
  const activeParticleManager =
    particleAuthoring
      ? { id: particleAuthoring.managerId, name: particleAuthoring.managerName }
      : activeNode && isParticleManagerNode(activeNode)
        ? { id: activeNode.id, name: activeNode.name }
        : null

  if (activeParticleManager && !pathAuthoring) {
    const isPlacing = particleAuthoring?.managerId === activeParticleManager.id
    return (
      <div
        role="radiogroup"
        aria-label="粒子放置模式"
        data-testid="twin-fx-viewport-toolbar"
        data-scene-edit-mode-control="particle"
        className="el-radio-group scene-edit-mode-control pointer-events-auto inline-flex items-center"
        {...STOP_POINTER}
      >
        <button
          type="button"
          title="添加"
          aria-label="添加"
          aria-pressed={isPlacing}
          data-testid="fx-particle-place-btn"
          onClick={() => {
            if (isPlacing) {
              onChangeParticleAuthoring?.(null)
            } else {
              onChangeParticleAuthoring?.({
                managerId: activeParticleManager.id,
                managerName: activeParticleManager.name,
              })
            }
          }}
          className={
            isPlacing
              ? "el-radio-button is-active flex h-[32px] w-[40px] cursor-pointer items-center justify-center rounded-none border-0 bg-[#3b5aaf] px-[12px] py-[7px] text-white transition-colors hover:bg-[#496bc8]"
              : "el-radio-button flex h-[32px] w-[40px] cursor-pointer items-center justify-center rounded-none border-0 bg-[linear-gradient(180deg,rgb(38,45,51)_0%,rgb(19,20,21)_100%)] px-[12px] py-[7px] text-[#cccccc] transition-colors hover:bg-[#2f3947] hover:text-white"
          }
        >
          <ShbPlaceByPointIcon className="size-[16px]" />
        </button>
      </div>
    )
  }

  // 2. Live ShanHaiBi v4.7.14 `路径动画` / `漫游相机` edit mode (`.editor-control`):
  //    [偏移 X Y Z] + [取消] + [完成]
  if (pathAuthoring) {
    const pathNode =
      pathAuthoring.kind === "node"
        ? (scene.nodes ?? []).find((n) => n.id === pathAuthoring.id)
        : undefined
    const offset = readVec3Prop(pathNode?.props?.offset, [0, 0, 0])

    const updateOffsetAxis = (axisIdx: 0 | 1 | 2, value: number) => {
      if (!Number.isFinite(value) || pathAuthoring.kind !== "node") return
      const nextOffset: TwinVector3 = [offset[0], offset[1], offset[2]]
      nextOffset[axisIdx] = value
      if (onDraftUpdatePathOffset) {
        onDraftUpdatePathOffset(pathAuthoring.id, nextOffset)
      } else {
        onUpdateTwinScene?.(
          (prev) => patchNodeProps(prev, pathAuthoring.id, { offset: nextOffset }),
          "调整路径偏移",
        )
      }
    }

    const handleCancel = () => {
      if (onCancelPathAuthoring) {
        onCancelPathAuthoring()
        return
      }
      if (pathAuthoring.initialWaypoints || pathAuthoring.initialOffset) {
        onUpdateTwinScene?.(
          (prev) => restorePathAuthoringBaseline(prev, pathAuthoring),
          "取消路径编辑",
        )
      }
      onChangePathAuthoring(null)
    }

    const handleFinish = () => {
      if (onCommitPathAuthoring) {
        onCommitPathAuthoring()
        return
      }
      onChangePathAuthoring(null)
    }

    return (
      <div
        data-testid="twin-fx-viewport-toolbar"
        data-fx-path-editing="true"
        className="editor-control pointer-events-auto flex flex-wrap items-center gap-[8px]"
        {...STOP_POINTER}
      >
        {pathAuthoring.kind === "node" && (
          <div className={SHB_FX_OPTION_PILL}>
            <span className="shrink-0 text-[12px] text-[#e5eaf2]">偏移</span>
            {(["X", "Y", "Z"] as const).map((axis, idx) => (
              <ShbInlineNumberInput
                key={axis}
                step={1}
                ariaLabel={`偏移 ${axis}`}
                value={offset[idx]}
                onCommit={(v) => updateOffsetAxis(idx as 0 | 1 | 2, v)}
              />
            ))}
          </div>
        )}
        <button
          type="button"
          data-testid="fx-path-edit-cancel"
          onClick={handleCancel}
          className={SHB_FX_BTN}
        >
          <ShbCancelIcon className="size-[12px]" />
          <span>取消</span>
        </button>
        <button
          type="button"
          data-testid="fx-path-edit-finish"
          title="完成绘制 (右键)"
          aria-label="完成绘制 (右键)"
          onClick={handleFinish}
          className={SHB_FX_BTN}
        >
          <ShbFinishIcon className="size-[12px]" />
          <span>完成</span>
        </button>
      </div>
    )
  }

  // 3. Walk camera path editing button
  if (activeWalkCamera) {
    const walkPts = (activeWalkCamera.walkPath ?? []) as TwinVector3[]
    return (
      <div
        data-testid="twin-fx-viewport-toolbar"
        className="editor-control pointer-events-auto flex items-center gap-[8px]"
        {...STOP_POINTER}
      >
        <button
          type="button"
          onClick={() =>
            onChangePathAuthoring({
              kind: "walk-camera",
              id: activeWalkCamera.id,
              waypoints: walkPts,
              initialWaypoints: walkPts.map((p) => [...p] as TwinVector3),
            })
          }
          className={SHB_FX_BTN}
        >
          <ShbEditIcon className="size-[12px]" />
          <span>绘制巡视路径 ({walkPts.length}点)</span>
        </button>
      </div>
    )
  }

  if (!activeNode) return null

  // 4. Live ShanHaiBi v4.7.14 `路径动画` normal selected state:
  //    `.editor-control` [编辑] + `.piece-control` [播放速度 input] [循环播放 switch] [播放动画 switch]
  if (activeNode.kind === "pathAnimation") {
    const isWalkPatrol = activeNode.props?.kitPieceType === "walk-patrol"
    const patrolCamId =
      typeof activeNode.props?.cameraId === "string" ? activeNode.props.cameraId : ""
    const playing = Boolean(
      activeNode.props?.playing ??
        activeNode.props?.playAnimation ??
        activeNode.props?.["play-animation"] ??
        !isWalkPatrol,
    )
    const loopAnim = Boolean(
      activeNode.props?.loopAnim ??
        activeNode.props?.animationLoop ??
        activeNode.props?.["animation-loop"] ??
        !isWalkPatrol,
    )
    const speed =
      typeof activeNode.props?.speed === "number"
        ? activeNode.props.speed
        : typeof activeNode.props?.animationSpeed === "number"
          ? activeNode.props.animationSpeed
          : typeof activeNode.props?.["animation-speed"] === "number"
            ? activeNode.props["animation-speed"]
            : 1
    const hasExplicitProgress = typeof activeNode.props?.previewProgress === "number"
    const previewPct = hasExplicitProgress
      ? Math.round(Math.max(0, Math.min(1, activeNode.props!.previewProgress as number)) * 100)
      : 0
    const waypoints = Array.isArray(activeNode.props?.waypoints)
      ? (activeNode.props.waypoints as TwinVector3[])
      : []
    const offset = readVec3Prop(activeNode.props?.offset, [0, 0, 0])
    const closed = Boolean(
      activeNode.props?.closed ??
        activeNode.props?.closedLoop ??
        activeNode.props?.["closed-loop"] ??
        false,
    )

    return (
      <div
        data-testid="twin-fx-viewport-toolbar"
        className="pointer-events-auto flex flex-wrap items-center gap-[8px]"
        {...STOP_POINTER}
      >
        <div className="editor-control inline-flex items-center gap-[8px]">
          <button
            type="button"
            data-testid="fx-path-edit-btn"
            onClick={() =>
              onChangePathAuthoring({
                kind: "node",
                id: activeNode.id,
                waypoints,
                closed,
                initialWaypoints: waypoints.map((p) => [...p] as TwinVector3),
                initialOffset: [...offset] as TwinVector3,
                ...capturePathAnimationFrameBaseline(activeNode.props),
              })
            }
            className={SHB_FX_BTN}
          >
            <ShbEditIcon className="size-[12px]" />
            <span>编辑</span>
          </button>
        </div>

        <div className="piece-control inline-flex flex-wrap items-center gap-[8px]">
          <label htmlFor={`fx-path-speed-${activeNode.id}`} className={SHB_FX_OPTION_PILL}>
            <ShbPlaySpeedIcon className="size-[12px] shrink-0 text-[#cbd5e1]" />
            <span>播放速度</span>
            <input
              id={`fx-path-speed-${activeNode.id}`}
              type="number"
              step={0.5}
              min={0}
              value={speed}
              onChange={(e) => {
                const v = Number(e.target.value)
                if (Number.isFinite(v)) {
                  onUpdateTwinScene?.((prev) =>
                    patchNodeProps(prev, activeNode.id, {
                      speed: v,
                      animationSpeed: v,
                      "animation-speed": v,
                    }),
                  )
                }
              }}
              className={SHB_FX_NUM_INPUT}
            />
          </label>

          <div className={SHB_FX_OPTION_PILL}>
            <ShbLoopIcon className="size-[12px] shrink-0 text-[#cbd5e1]" />
            <label htmlFor={`fx-path-loop-${activeNode.id}`} className="cursor-pointer">
              循环播放
            </label>
            <ShbSwitchControl
              id={`fx-path-loop-${activeNode.id}`}
              ariaLabel="循环播放"
              checked={loopAnim}
              onCheckedChange={(checked) =>
                onUpdateTwinScene?.((prev) =>
                  patchNodeProps(prev, activeNode.id, {
                    loopAnim: checked,
                    animationLoop: checked,
                    "animation-loop": checked,
                  }),
                )
              }
            />
          </div>

          <div className={SHB_FX_OPTION_PILL}>
            <ShbPlayAnimIcon className="size-[12px] shrink-0 text-[#cbd5e1]" />
            <label htmlFor={`fx-path-play-${activeNode.id}`} className="cursor-pointer">
              播放动画
            </label>
            <ShbSwitchControl
              id={`fx-path-play-${activeNode.id}`}
              ariaLabel="播放动画"
              testId="fx-path-trial-play"
              checked={playing}
              onCheckedChange={(checked) => {
                onUpdateTwinScene?.((prev) =>
                  patchNodeProps(prev, activeNode.id, {
                    playing: checked,
                    playAnimation: checked,
                    "play-animation": checked,
                    ...(checked
                      ? { previewRunSeq: (Number(activeNode.props?.previewRunSeq) || 0) + 1 }
                      : {}),
                  }),
                )
                if (isWalkPatrol && patrolCamId && checked) {
                  onStartWalkPatrol?.(patrolCamId, loopAnim)
                }
              }}
            />
          </div>

          {hasExplicitProgress && (
            <label htmlFor={`fx-path-progress-${activeNode.id}`} className={SHB_FX_OPTION_PILL}>
              <span>进度</span>
              <input
                id={`fx-path-progress-${activeNode.id}`}
                data-testid="fx-path-progress-slider"
                type="range"
                min={0}
                max={100}
                step={1}
                value={previewPct}
                className="h-1.5 w-20 accent-[#0089ff]"
                onChange={(e) => {
                  const pct = Number(e.target.value)
                  if (Number.isFinite(pct)) {
                    onUpdateTwinScene?.((prev) =>
                      patchNodeProps(prev, activeNode.id, {
                        playing: false,
                        previewProgress: Math.max(0, Math.min(1, pct / 100)),
                      }),
                    )
                  }
                }}
              />
              <span className="w-8 text-right font-mono text-[11px] text-[#cbd5e1]">
                {previewPct}%
              </span>
            </label>
          )}
        </div>
      </div>
    )
  }

  // 5. Live ShanHaiBi v4.7.14 `分层动画`: hidden in normal state (`.city-control` empty).
  //    Only renders compact scrubber when an explicit numeric `previewProgress` override is active.
  if (activeNode.kind === "layerAnimation") {
    if (typeof activeNode.props?.previewProgress !== "number") return null
    const layerPct = Math.round(Math.max(0, Math.min(1, activeNode.props.previewProgress)) * 100)
    return (
      <div
        data-testid="twin-fx-viewport-toolbar"
        className="piece-control pointer-events-auto flex flex-wrap items-center gap-[8px]"
        {...STOP_POINTER}
      >
        <button
          type="button"
          data-testid="fx-layer-trial-play"
          onClick={() =>
            onUpdateTwinScene?.(
              (prev) =>
                patchNodeProps(prev, activeNode.id, {
                  fxTriggerAction: "enable-layer-animation",
                  previewRunSeq: (Number(activeNode.props?.previewRunSeq) || 0) + 1,
                }),
              "试播分层展开动画",
            )
          }
          className={SHB_FX_BTN}
        >
          <Play className="size-3" />
          <span>试播</span>
        </button>
        <label htmlFor={`fx-layer-progress-${activeNode.id}`} className={SHB_FX_OPTION_PILL}>
          <span>展开进度</span>
          <input
            id={`fx-layer-progress-${activeNode.id}`}
            data-testid="fx-layer-progress-slider"
            type="range"
            min={0}
            max={100}
            step={1}
            value={layerPct}
            className="h-1.5 w-20 accent-[#0089ff]"
            onChange={(e) => {
              const pct = Number(e.target.value)
              if (Number.isFinite(pct)) {
                const frac = Math.max(0, Math.min(1, pct / 100))
                onUpdateTwinScene?.((prev) =>
                  patchNodeProps(prev, activeNode.id, {
                    previewProgress: frac,
                    initialExpand: pct >= 50,
                    fxTriggerAction: "",
                  }),
                )
              }
            }}
          />
          <span className="w-8 text-right font-mono text-[11px] text-[#cbd5e1]">{layerPct}%</span>
        </label>
      </div>
    )
  }

  // 6. Live ShanHaiBi v4.7.14 `爆炸动画`: hidden in normal state (`.city-control` empty).
  //    Only renders compact scrubber when an explicit numeric `previewProgress` override is active.
  if (activeNode.kind === "explodeAnimation") {
    if (typeof activeNode.props?.previewProgress !== "number") return null
    const explodePct = Math.round(Math.max(0, Math.min(1, activeNode.props.previewProgress)) * 100)
    return (
      <div
        data-testid="twin-fx-viewport-toolbar"
        className="piece-control pointer-events-auto flex flex-wrap items-center gap-[8px]"
        {...STOP_POINTER}
      >
        <button
          type="button"
          data-testid="fx-explode-trial-play"
          onClick={() =>
            onUpdateTwinScene?.(
              (prev) =>
                patchNodeProps(prev, activeNode.id, {
                  fxTriggerAction: "enable-boom-animation",
                  previewRunSeq: (Number(activeNode.props?.previewRunSeq) || 0) + 1,
                }),
              "试播爆炸拆解动画",
            )
          }
          className={SHB_FX_BTN}
        >
          <Play className="size-3" />
          <span>试播</span>
        </button>
        <label htmlFor={`fx-explode-progress-${activeNode.id}`} className={SHB_FX_OPTION_PILL}>
          <span>拆解进度</span>
          <input
            id={`fx-explode-progress-${activeNode.id}`}
            data-testid="fx-explode-progress-slider"
            type="range"
            min={0}
            max={100}
            step={1}
            value={explodePct}
            className="h-1.5 w-20 accent-[#0089ff]"
            onChange={(e) => {
              const pct = Number(e.target.value)
              if (Number.isFinite(pct)) {
                const frac = Math.max(0, Math.min(1, pct / 100))
                onUpdateTwinScene?.((prev) =>
                  patchNodeProps(prev, activeNode.id, {
                    previewProgress: frac,
                    exploded: pct >= 50,
                    fxTriggerAction: "",
                  }),
                )
              }
            }}
          />
          <span className="w-8 text-right font-mono text-[11px] text-[#cbd5e1]">
            {explodePct}%
          </span>
        </label>
      </div>
    )
  }

  // 7. Live ShanHaiBi v4.7.14 `轮播动画`: hidden in `.city-control`.
  if (activeNode.kind === "carouselAnimation") {
    return null
  }

  // 8. `AO区域` top-left bake button
  if (activeNode.props?.kitPieceType === "ao-region") {
    const limit = String(activeNode.props?.maxTextureLimit ?? "4096")
    const baked = Boolean(activeNode.props?.lastBakedAt)
    return (
      <div
        data-testid="twin-fx-viewport-toolbar"
        className="editor-control pointer-events-auto flex items-center gap-[8px]"
        {...STOP_POINTER}
      >
        <div className={SHB_FX_OPTION_PILL}>
          <span>AO区域 ({limit}px)</span>
          <span className="ml-1 text-[11px] text-[#cbd5e1]">{baked ? "已烘焙" : "待烘焙"}</span>
        </div>
        <button
          type="button"
          onClick={() =>
            onUpdateTwinScene?.(
              (prev) =>
                patchNodeProps(prev, activeNode.id, {
                  lastBakedAt: Date.now(),
                  baked: true,
                }),
              "烘焙AO区域",
            )
          }
          className={SHB_FX_BTN}
        >
          烘焙AO区域
        </button>
      </div>
    )
  }

  return null
}
