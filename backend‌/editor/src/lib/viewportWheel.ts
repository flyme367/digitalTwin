/**
 * Pure wheel/trackpad/Safari-gesture normalization helpers shared by EditorViewport and SceneCanvas.
 */

export type SafariGestureEvent = Event & {
  scale?: number
  clientX?: number
  clientY?: number
}

function clampWheelDelta(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

/** Normalizes browser `WheelEvent` deltas from pixel/line/page units into logical pixel deltas. */
export function normalizeViewportWheelDeltas(params: {
  deltaX: number
  deltaY: number
  deltaMode: number
  viewportHeight?: number
}): { dx: number; dy: number } {
  const rawX = Number.isFinite(params.deltaX) ? params.deltaX : 0
  const rawY = Number.isFinite(params.deltaY) ? params.deltaY : 0
  let factor = 1
  if (params.deltaMode === 1) {
    // DOM_DELTA_LINE: convert 3 lines (~1 mouse wheel notch) to ~120px.
    factor = 40
  } else if (params.deltaMode === 2) {
    // DOM_DELTA_PAGE
    const h = Number.isFinite(params.viewportHeight) ? Number(params.viewportHeight) : 720
    factor = Math.max(400, h * 0.85)
  }
  return {
    dx: rawX * factor,
    dy: rawY * factor,
  }
}

/**
 * Resolves final `(dx, dy, ctrl, shift)` wheel arguments for the WASM canvas host, routing macOS
 * trackpad pinch (`ctrlKey: true` without physical Ctrl/Cmd held) over interactive 3D models
 * or inside 3D scenes to 3D camera dolly while preserving `Ctrl+Wheel` 2D artboard zoom.
 */
export function resolveViewportWheelDispatch(params: {
  board: boolean
  previewActive: boolean
  deltaX: number
  deltaY: number
  deltaMode: number
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
  physicalModKeyPressed: boolean
  overInteractiveWhaleTwin: boolean
  viewportHeight?: number
}): { dx: number; dy: number; ctrl: boolean; shift: boolean; isTrackpadPinch: boolean } {
  const { dx, dy } = normalizeViewportWheelDeltas({
    deltaX: params.deltaX,
    deltaY: params.deltaY,
    deltaMode: params.deltaMode,
    viewportHeight: params.viewportHeight,
  })
  const isTrackpadPinch =
    params.ctrlKey && !params.metaKey && !params.physicalModKeyPressed && params.deltaMode === 0
  if (isTrackpadPinch) {
    const scaledDy = clampWheelDelta(dy * 5, -320, 320)
    const shouldDolly3d = !params.board || params.previewActive || params.overInteractiveWhaleTwin
    return {
      dx: 0,
      dy: scaledDy,
      ctrl: !shouldDolly3d,
      shift: false,
      isTrackpadPinch: true,
    }
  }
  return {
    dx,
    dy,
    ctrl: params.ctrlKey || params.metaKey,
    shift: params.shiftKey,
    isTrackpadPinch: false,
  }
}

/** Converts Safari WebKit `gesturechange` scale ratio into an equivalent 3D/2D wheel `deltaY`. */
export function safariGestureScaleToWheelDelta(scale: number, lastScale: number): number {
  if (!Number.isFinite(scale) || !Number.isFinite(lastScale) || scale <= 0 || lastScale <= 0) {
    return 0
  }
  const ratio = scale / lastScale
  if (!Number.isFinite(ratio) || ratio <= 0) {
    return 0
  }
  return clampWheelDelta(-Math.log(ratio) * 420, -320, 320)
}
