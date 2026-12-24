import { useEffect, useMemo, useRef, useState } from "react"
import { Box } from "lucide-react"
import { boardHeight, boardWidth } from "@/lib/boardGeometry"
import { DEFAULT_BOARD_SETTINGS } from "@/lib/boardRuntimeDefaults"
import type { BoardSettings } from "@/lib/editorTypes"
import type { Scene } from "@/lib/projects"
import type { TwinAssetProgress, TwinBoardInput, TwinCanvasHost, TwinHostStatus } from "@/lib/twinRenderer"
import { CanvasLoadingOverlay } from "@/components/CanvasLoadingOverlay"
import { cn } from "@/lib/utils"
import {
  normalizeViewportWheelDeltas,
  safariGestureScaleToWheelDelta,
  type SafariGestureEvent,
} from "@/lib/viewportWheel"
import type { KitConditionContext } from "@/vendor/data-wind/data/dataConditions"
import { encodeWorkspaceScene } from "@/lib/workspaceSceneWire"

type Renderer = {
  default: (options: { module_or_path: URL }) => Promise<unknown>
  render_scene: (
    canvas: HTMLCanvasElement,
    scene: Uint8Array,
    selectedIndex?: number,
    fillBoard?: boolean,
    grid?: boolean
  ) => void
}

let rendererPromise: Promise<Renderer> | undefined
function loadThumbnailRenderer() {
  if (!rendererPromise) {
    const path = "/publish/pkg/twin_renderer.js?wire=3"
    const binary = new URL("/publish/pkg/twin_renderer_bg.wasm?wire=3", window.location.origin)
    rendererPromise = import(/* @vite-ignore */ path)
      .then(async (module: Renderer) => {
        await module.default({ module_or_path: binary })
        return module
      })
      .catch((error: unknown) => {
        rendererPromise = undefined
        throw error
      })
  }
  return rendererPromise
}

type Props = {
  scene: Scene
  boardName?: string
  settings?: BoardSettings
  foreboard?: TwinBoardInput | null
  backboard?: TwinBoardInput | null
  selectedIndex?: number
  className?: string
  decorative?: boolean
  fillBoard?: boolean
  grid?: boolean
  renderBoardContent?: boolean
  interactive?: boolean
  conditionContext?: KitConditionContext
  linkedByLayer?: ReadonlyMap<string, unknown>
}

export function SceneCanvas({
  scene,
  boardName = "子看板",
  settings,
  foreboard,
  backboard,
  selectedIndex,
  className,
  decorative,
  fillBoard,
  grid,
  interactive = false,
  conditionContext,
  linkedByLayer,
}: Props) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const hostRef = useRef<TwinCanvasHost | null>(null)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [assetProgress, setAssetProgress] = useState<TwinAssetProgress | null>(null)
  const isBoard = scene.view === "board"

  const docInput = useMemo(
    () => ({
      mode: (interactive ? "published" : "preview") as "published" | "preview",
      activeRole: "board" as const,
      activeBoard: {
        id: "canvas-preview",
        name: boardName,
        scene,
        settings: settings ?? scene.settings ?? DEFAULT_BOARD_SETTINGS,
      },
      foreboard: foreboard ?? (scene.foreboard ? { id: "fore", name: "前景看板", scene: scene.foreboard } : null),
      backboard: backboard ?? (scene.backboard ? { id: "back", name: "背景看板", scene: scene.backboard } : null),
      selectedIds: [],
      showGrid: grid ?? false,
      showRulers: false,
      zoom: "fit" as const,
      conditionContext,
      linkedByLayer,
    }),
    [backboard, boardName, conditionContext, foreboard, grid, interactive, linkedByLayer, scene, settings]
  )

  const initialDocRef = useRef(docInput)
  useEffect(() => {
    initialDocRef.current = docInput
  }, [docInput])

  // Lightweight path for thumbnail cards in Workspace / CreateProjectDialog.
  useEffect(() => {
    if (!decorative) return
    const element = canvas.current
    if (!element) return
    let active = true
    let frame = 0
    let observer: ResizeObserver | undefined
    loadThumbnailRenderer()
      .then((renderer) => {
        if (!active) return
        const twinLayer = (scene.cuboids ?? []).find((item) => !item.hidden && item.twinScene)
        const thumbnailScene =
          isBoard && twinLayer?.twinScene && ((twinLayer.twinScene.cuboids?.length ?? 0) > 0 || (twinLayer.twinScene.nodes?.length ?? 0) > 0)
            ? { ...twinLayer.twinScene, view: "scene" as const }
            : scene
        const data = encodeWorkspaceScene(thumbnailScene, true)
        const render = () => {
          try {
            renderer.render_scene(element, data, isBoard ? undefined : selectedIndex, fillBoard, grid)
            setFailed(false)
          } catch {
            setFailed(true)
          }
        }
        const schedule = () => {
          cancelAnimationFrame(frame)
          frame = requestAnimationFrame(render)
        }
        observer = new ResizeObserver(schedule)
        observer.observe(element)
        schedule()
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [decorative, fillBoard, grid, isBoard, scene, selectedIndex])

  // Full Bevy unified canvas for interactive / full preview mounts.
  useEffect(() => {
    if (decorative) return
    const element = canvas.current
    if (!element) return

    let disposed = false
    let host: TwinCanvasHost | null = null
    let activeElement = element
    let lastGestureScale = 1
    const onWheel = (event: WheelEvent) => {
      if (!interactive || !host) return
      event.preventDefault()
      const rect = activeElement.getBoundingClientRect()
      const { dx, dy } = normalizeViewportWheelDeltas({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        viewportHeight: rect.height || window.innerHeight,
      })
      const isTrackpadPinch =
        event.ctrlKey && !event.metaKey && event.deltaMode === 0 && Math.abs(event.deltaY) < 60
      if (isTrackpadPinch) {
        const clampedDy = Math.max(-320, Math.min(320, dy * 5))
        host.wheel(event.clientX - rect.left, event.clientY - rect.top, 0, clampedDy, false, false)
        return
      }
      host.wheel(
        event.clientX - rect.left,
        event.clientY - rect.top,
        dx,
        dy,
        event.ctrlKey || event.metaKey,
        event.shiftKey
      )
    }
    const onGestureStart = (rawEvent: Event) => {
      if (!interactive) return
      rawEvent.preventDefault()
      const event = rawEvent as SafariGestureEvent
      lastGestureScale =
        typeof event.scale === "number" && Number.isFinite(event.scale) && event.scale > 0
          ? event.scale
          : 1
    }
    const onGestureChange = (rawEvent: Event) => {
      if (!interactive || !host) return
      rawEvent.preventDefault()
      const event = rawEvent as SafariGestureEvent
      const nextScale =
        typeof event.scale === "number" && Number.isFinite(event.scale) && event.scale > 0
          ? event.scale
          : 1
      const dy = safariGestureScaleToWheelDelta(nextScale, lastGestureScale)
      lastGestureScale = nextScale
      if (Math.abs(dy) < 1e-4) return
      const rect = activeElement.getBoundingClientRect()
      const localX =
        typeof event.clientX === "number" && Number.isFinite(event.clientX)
          ? event.clientX - rect.left
          : rect.width * 0.5
      const localY =
        typeof event.clientY === "number" && Number.isFinite(event.clientY)
          ? event.clientY - rect.top
          : rect.height * 0.5
      host.wheel(localX, localY, 0, dy, false, false)
    }
    const onGestureEnd = (rawEvent: Event) => {
      if (!interactive) return
      rawEvent.preventDefault()
      lastGestureScale = 1
    }
    const onNativeDragStart = (event: DragEvent) => {
      event.preventDefault()
    }
    const onNativeMouseDown = (event: MouseEvent) => {
      if (!interactive) return
      const active = document.activeElement
      if (
        active instanceof HTMLElement &&
        active !== document.body &&
        active !== document.documentElement &&
        active !== activeElement
      ) {
        active.blur()
      }
      const selection = window.getSelection?.()
      if (selection && selection.rangeCount > 0) {
        selection.removeAllRanges()
      }
      event.preventDefault()
    }
    const onNativePointerDown = (event: PointerEvent) => {
      if (!interactive || !host) return
      const selection = window.getSelection?.()
      if (selection && selection.rangeCount > 0) {
        selection.removeAllRanges()
      }
      const r = activeElement.getBoundingClientRect()
      host.pointerDown(
        event.clientX - r.left,
        event.clientY - r.top,
        event.button,
        event.shiftKey,
        event.ctrlKey || event.metaKey,
        false,
      )
    }
    const onNativePointerMove = (event: PointerEvent) => {
      if (!interactive || !host) return
      if (typeof document !== "undefined" && document.pointerLockElement === activeElement) {
        if (event.movementX !== 0 || event.movementY !== 0) {
          host.pointerMoveDelta(event.movementX, event.movementY)
        }
        return
      }
      const r = activeElement.getBoundingClientRect()
      host.pointerMove(event.clientX - r.left, event.clientY - r.top, event.shiftKey, false)
    }
    const onNativePointerUp = (event: PointerEvent) => {
      if (!interactive || !host) return
      const r = activeElement.getBoundingClientRect()
      host.pointerUp(event.clientX - r.left, event.clientY - r.top, true)
    }
    const onNativePointerLeave = () => {
      if (interactive && host) host.pointerLeave()
    }
    const unbindReplacedListeners = (target: HTMLCanvasElement) => {
      if (interactive) {
        target.removeEventListener("wheel", onWheel)
        target.removeEventListener("gesturestart", onGestureStart as EventListener)
        target.removeEventListener("gesturechange", onGestureChange as EventListener)
        target.removeEventListener("gestureend", onGestureEnd as EventListener)
      }
      if (target !== element && interactive) {
        target.removeEventListener("dragstart", onNativeDragStart)
        target.removeEventListener("mousedown", onNativeMouseDown)
        target.removeEventListener("pointerdown", onNativePointerDown)
        target.removeEventListener("pointermove", onNativePointerMove)
        target.removeEventListener("pointerup", onNativePointerUp)
        target.removeEventListener("pointerleave", onNativePointerLeave)
      }
    }

    if (interactive) {
      element.addEventListener("wheel", onWheel, { passive: false })
      element.addEventListener("gesturestart", onGestureStart as EventListener, { passive: false })
      element.addEventListener("gesturechange", onGestureChange as EventListener, { passive: false })
      element.addEventListener("gestureend", onGestureEnd as EventListener, { passive: false })
    }

    import("@/lib/twinRenderer")
      .then(({ TwinCanvasHost: LoadedHost }) => {
        if (disposed) return
        host = new LoadedHost(
          element,
          initialDocRef.current,
          () => {},
          (status: TwinHostStatus) => {
            if (disposed) return
            setReady(Boolean(status.ready))
            setFailed(Boolean(status.error))
            if (status.assetProgress) {
              setAssetProgress(status.assetProgress)
            }
          },
          undefined,
          undefined,
          undefined,
          (nextCanvas, prevCanvas) => {
            unbindReplacedListeners(prevCanvas)
            activeElement = nextCanvas
            canvas.current = nextCanvas
            if (interactive) {
              nextCanvas.addEventListener("wheel", onWheel, { passive: false })
              nextCanvas.addEventListener("gesturestart", onGestureStart as EventListener, {
                passive: false,
              })
              nextCanvas.addEventListener("gesturechange", onGestureChange as EventListener, {
                passive: false,
              })
              nextCanvas.addEventListener("gestureend", onGestureEnd as EventListener, {
                passive: false,
              })
              nextCanvas.addEventListener("dragstart", onNativeDragStart)
              nextCanvas.addEventListener("mousedown", onNativeMouseDown)
              nextCanvas.addEventListener("pointerdown", onNativePointerDown)
              nextCanvas.addEventListener("pointermove", onNativePointerMove)
              nextCanvas.addEventListener("pointerup", onNativePointerUp)
              nextCanvas.addEventListener("pointerleave", onNativePointerLeave)
            }
          },
        )
        hostRef.current = host
        host.update(initialDocRef.current)
      })
      .catch(() => {
        if (!disposed) setFailed(true)
      })

    return () => {
      disposed = true
      unbindReplacedListeners(activeElement)
      host?.dispose()
      host = null
      hostRef.current = null
    }
  }, [decorative, interactive])

  useEffect(() => {
    if (!decorative) {
      hostRef.current?.update(docInput)
    }
  }, [decorative, docInput])

  return (
    <div
      className={cn("scene-canvas relative overflow-hidden select-none", className)}
      style={
        decorative && isBoard
          ? { aspectRatio: `${boardWidth} / ${boardHeight}` }
          : undefined
      }
    >
      <canvas
        ref={canvas}
        draggable={false}
        className="block h-full w-full touch-none outline-none select-none"
        aria-hidden={decorative || undefined}
        aria-label={decorative ? undefined : isBoard ? "看板预览" : "三维场景预览"}
        onDragStart={(e) => e.preventDefault()}
        onMouseDown={(e) => {
          if (!interactive || decorative) return
          const active = document.activeElement
          if (
            active instanceof HTMLElement &&
            active !== document.body &&
            active !== document.documentElement &&
            active !== e.currentTarget
          ) {
            active.blur()
          }
          const selection = window.getSelection?.()
          if (selection && selection.rangeCount > 0) {
            selection.removeAllRanges()
          }
          e.preventDefault()
        }}
        onPointerDown={(e) => {
          if (!interactive || decorative) return
          const selection = window.getSelection?.()
          if (selection && selection.rangeCount > 0) {
            selection.removeAllRanges()
          }
          const r = e.currentTarget.getBoundingClientRect()
          hostRef.current?.pointerDown(
            e.clientX - r.left,
            e.clientY - r.top,
            e.button,
            e.shiftKey,
            e.ctrlKey || e.metaKey,
            false
          )
        }}
        onPointerMove={(e) => {
          if (!interactive || decorative) return
          if (typeof document !== "undefined" && document.pointerLockElement === e.currentTarget) {
            if (e.movementX !== 0 || e.movementY !== 0) {
              hostRef.current?.pointerMoveDelta(e.movementX, e.movementY)
            }
            return
          }
          const r = e.currentTarget.getBoundingClientRect()
          hostRef.current?.pointerMove(e.clientX - r.left, e.clientY - r.top, e.shiftKey, false)
        }}
        onPointerUp={(e) => {
          if (!interactive || decorative) return
          const r = e.currentTarget.getBoundingClientRect()
          hostRef.current?.pointerUp(e.clientX - r.left, e.clientY - r.top, true)
        }}
        onPointerLeave={() => {
          if (interactive && !decorative) hostRef.current?.pointerLeave()
        }}
      />
      {!decorative && !ready && !failed && (
        <CanvasLoadingOverlay isBoard={isBoard} assetProgress={assetProgress} compact />
      )}
      {failed && (
        <div
          className="scene-canvas-error"
          role={decorative ? undefined : "status"}
          aria-hidden={decorative || undefined}
        >
          <Box aria-hidden="true" />
          {!decorative && "无法加载场景渲染引擎"}
        </div>
      )}
    </div>
  )
}
