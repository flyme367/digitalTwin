import {
  boardHeight,
  boardHeightPx,
  boardWidth,
  boardWidthPx,
} from "@/lib/boardGeometry"
import type { Vector } from "@/lib/projects"

/**
 * 山海鲸式画布拖动辅助线（参考实测：拖动时显示与其它组件
 * 边缘/中心对齐的辅助线并吸附）。坐标为看板像素（120/单位），
 * 与标尺同一坐标系，屏幕位置 = origin + px * scale。
 */

export type GuideLines = { vertical: number[]; horizontal: number[] }

export const EMPTY_GUIDE_LINES: GuideLines = { vertical: [], horizontal: [] }

export type SnapResult = {
  guides: GuideLines
  /** 吸附后的中心（看板单位），未吸附时等于原中心 */
  snappedCenter: Vector
  snappedX: boolean
  snappedY: boolean
}

const AXIS_EDGES = [0, 0.5, 1] as const

function edgesOf(originPx: number, sizePx: number): number[] {
  return AXIS_EDGES.map((t) => originPx + sizePx * t)
}

/** 差值最小的吸附候选（同轴只保留一条线，多线重叠时合并） */
function bestSnap(
  draggedEdges: number[],
  candidates: number[],
  threshold: number
): { delta: number; lines: Set<number> } | null {
  let best: { delta: number; line: number } | null = null
  for (const edge of draggedEdges) {
    for (const candidate of candidates) {
      const delta = candidate - edge
      if (Math.abs(delta) > threshold) continue
      if (!best || Math.abs(delta) < Math.abs(best.delta)) {
        best = { delta, line: candidate }
      }
    }
  }
  if (!best) return null
  return { delta: best.delta, lines: new Set([best.line]) }
}

export function computeSnap(
  draggedCenter: Vector,
  draggedSize: Vector,
  others: { center: Vector; size: Vector }[],
  thresholdPx: number,
  extraGuides?: GuideLines,
  boardSizePx: { widthPx?: number; heightPx?: number } = {}
): SnapResult {
  const widthPx = Math.max(1, boardSizePx.widthPx ?? boardWidthPx)
  const heightPx = Math.max(1, boardSizePx.heightPx ?? boardHeightPx)
  const ppuX = widthPx / boardWidth
  const ppuY = heightPx / boardHeight
  const dragged = {
    x: edgesOf(
      (draggedCenter[0] + boardWidth / 2 - draggedSize[0] / 2) * ppuX,
      draggedSize[0] * ppuX
    ),
    y: edgesOf(
      (draggedCenter[2] + boardHeight / 2 - draggedSize[2] / 2) * ppuY,
      draggedSize[2] * ppuY
    ),
  }
  const candidatesX: number[] = extraGuides ? [...extraGuides.vertical] : []
  const candidatesY: number[] = extraGuides ? [...extraGuides.horizontal] : []
  for (const other of others) {
    candidatesX.push(
      ...edgesOf(
        (other.center[0] + boardWidth / 2 - other.size[0] / 2) * ppuX,
        other.size[0] * ppuX
      )
    )
    candidatesY.push(
      ...edgesOf(
        (other.center[2] + boardHeight / 2 - other.size[2] / 2) * ppuY,
        other.size[2] * ppuY
      )
    )
  }

  const snapX = bestSnap(dragged.x, candidatesX, thresholdPx)
  const snapY = bestSnap(dragged.y, candidatesY, thresholdPx)

  const snappedCenter: Vector = [...draggedCenter]
  if (snapX) snappedCenter[0] += snapX.delta / ppuX
  if (snapY) snappedCenter[2] += snapY.delta / ppuY

  const guides: GuideLines = {
    vertical: snapX ? [...snapX.lines] : [],
    horizontal: snapY ? [...snapY.lines] : [],
  }
  return { guides, snappedCenter, snappedX: Boolean(snapX), snappedY: Boolean(snapY) }
}

/**
 * 山海鲸 v4.7.14 复刻：2D 看板拖动/缩放红色智能辅助线、灰色虚线距离线、
 * 珊瑚色距离胶囊与坐标/尺寸徽标（`#ff0000` / `#adadad` / `#fb7055`）。
 */

export type SmartGuideSegment = {
  axis: "vertical" | "horizontal"
  pos: number
  start: number
  end: number
}

export type SmartDistanceLine = {
  /** `vertical` 表示到垂直红线的水平距离线，`horizontal` 表示到水平红线的垂直距离线 */
  axis: "vertical" | "horizontal"
  perp: number
  start: number
  end: number
}

export type SmartResizeEdge = "left" | "right" | "top" | "bottom"

export type SmartGuideOptions = {
  extraGuides?: GuideLines
  boardSizePx?: { widthPx?: number; heightPx?: number }
  mode?: "move" | "resize"
  activeEdges?: readonly SmartResizeEdge[]
  draggedRotationDeg?: number
}

export type SmartGuideResult = {
  guides: SmartGuideSegment[]
  distanceLines: SmartDistanceLine[]
  snappedCenter: Vector
  snappedSize?: Vector
  snappedX: boolean
  snappedY: boolean
  label: string
  rectPx: { x: number; y: number; w: number; h: number }
}

function rotatedAabbPx(
  center: Vector,
  size: Vector,
  rotationDeg: number | undefined,
  ppuX: number,
  ppuY: number,
): { x: number; y: number; w: number; h: number } {
  const rawW = Math.max(1, size[0] * ppuX)
  const rawH = Math.max(1, size[2] * ppuY)
  const rad = ((rotationDeg ?? 0) * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  const w = Math.max(1, rawW * cos + rawH * sin)
  const h = Math.max(1, rawW * sin + rawH * cos)
  const cx = (center[0] + boardWidth / 2) * ppuX
  const cy = (center[2] + boardHeight / 2) * ppuY
  return { x: cx - w * 0.5, y: cy - h * 0.5, w, h }
}

type TargetSegment = { pos: number; start: number; end: number }

const GUIDE_MATCH_EPS_PX = 0.5
const DIST_MIN_VISIBLE_PX = 1.0

function closestTargetSnap(
  anchors: readonly number[],
  targets: readonly TargetSegment[],
  threshold: number
): number | null {
  let best: number | null = null
  for (const anchor of anchors) {
    for (const target of targets) {
      const diff = target.pos - anchor
      if (Math.abs(diff) <= threshold && (best === null || Math.abs(diff) < Math.abs(best))) {
        best = diff
      }
    }
  }
  return best
}

function equalSpacingSnapAxis(
  rawStart: number,
  rawLen: number,
  rawPerpMid: number,
  siblings: readonly { x: number; y: number; w: number; h: number }[],
  thresholdPx: number,
  horizontal: boolean
): number | null {
  const intervals: { start: number; end: number; dragged: boolean }[] = []
  for (const s of siblings) {
    if (horizontal) {
      if (s.y < rawPerpMid && s.y + s.h > rawPerpMid) {
        intervals.push({ start: s.x, end: s.x + s.w, dragged: false })
      }
    } else if (s.x < rawPerpMid && s.x + s.w > rawPerpMid) {
      intervals.push({ start: s.y, end: s.y + s.h, dragged: false })
    }
  }
  if (intervals.length < 2) return null
  intervals.push({ start: rawStart, end: rawStart + rawLen, dragged: true })
  intervals.sort((a, b) => a.start - b.start || a.end - b.end)
  const dIdx = intervals.findIndex((item) => item.dragged)
  if (dIdx < 0) return null

  let best: number | null = null
  const consider = (targetStart: number) => {
    const delta = targetStart - rawStart
    if (Math.abs(delta) <= thresholdPx && (best === null || Math.abs(delta) < Math.abs(best))) {
      best = delta
    }
  }

  if (dIdx >= 2) {
    const prevGap = intervals[dIdx - 1]!.start - intervals[dIdx - 2]!.end
    if (prevGap > 0 && intervals[dIdx - 1]!.end <= rawStart + thresholdPx) {
      consider(intervals[dIdx - 1]!.end + prevGap)
    }
  }
  if (dIdx + 2 < intervals.length) {
    const nextGap = intervals[dIdx + 2]!.start - intervals[dIdx + 1]!.end
    if (nextGap > 0 && rawStart + rawLen <= intervals[dIdx + 1]!.start + thresholdPx) {
      consider(intervals[dIdx + 1]!.start - nextGap - rawLen)
    }
  }
  if (dIdx >= 1 && dIdx + 1 < intervals.length) {
    const leftEnd = intervals[dIdx - 1]!.end
    const rightStart = intervals[dIdx + 1]!.start
    if (rightStart - leftEnd >= rawLen) {
      consider((leftEnd + rightStart - rawLen) * 0.5)
    }
  }
  return best
}

function solveAxisSmartGuides(
  axis: "vertical" | "horizontal",
  activeEdges: readonly TargetSegment[],
  targets: readonly TargetSegment[],
  perp: number
): { guides: SmartGuideSegment[]; distanceLine: SmartDistanceLine | null } {
  if (activeEdges.length === 0 || targets.length === 0) {
    return { guides: [], distanceLine: null }
  }
  const matches: {
    diffAbs: number
    edgePos: number
    edgeStart: number
    edgeEnd: number
    targetPos: number
    targetStart: number
    targetEnd: number
  }[] = []

  for (const edge of activeEdges) {
    let bestTarget = targets[0]!
    let bestDiff = Math.abs(bestTarget.pos - edge.pos)
    for (let i = 1; i < targets.length; i += 1) {
      const candidate = targets[i]!
      const diff = Math.abs(candidate.pos - edge.pos)
      if (diff < bestDiff) {
        bestDiff = diff
        bestTarget = candidate
      }
    }
    let unionStart = bestTarget.start
    let unionEnd = bestTarget.end
    for (const t of targets) {
      if (Math.abs(t.pos - bestTarget.pos) < GUIDE_MATCH_EPS_PX) {
        unionStart = Math.min(unionStart, t.start)
        unionEnd = Math.max(unionEnd, t.end)
      }
    }
    matches.push({
      diffAbs: bestDiff,
      edgePos: edge.pos,
      edgeStart: edge.start,
      edgeEnd: edge.end,
      targetPos: bestTarget.pos,
      targetStart: unionStart,
      targetEnd: unionEnd,
    })
  }

  matches.sort((a, b) => a.diffAbs - b.diffAbs)
  const primary = matches[0]!
  const distanceLine: SmartDistanceLine | null =
    primary.diffAbs >= DIST_MIN_VISIBLE_PX
      ? {
          axis,
          perp,
          start: Math.min(primary.edgePos, primary.targetPos),
          end: Math.max(primary.edgePos, primary.targetPos),
        }
      : null

  const guides: SmartGuideSegment[] = []
  for (let i = 0; i < matches.length; i += 1) {
    const m = matches[i]!
    if (i > 0 && m.diffAbs >= GUIDE_MATCH_EPS_PX) continue
    const segStart = Math.min(m.edgeStart, m.targetStart)
    const segEnd = Math.max(m.edgeEnd, m.targetEnd)
    const existing = guides.find((g) => Math.abs(g.pos - m.targetPos) < GUIDE_MATCH_EPS_PX)
    if (existing) {
      existing.start = Math.min(existing.start, segStart)
      existing.end = Math.max(existing.end, segEnd)
    } else {
      guides.push({ axis, pos: m.targetPos, start: segStart, end: segEnd })
    }
  }
  return { guides, distanceLine }
}

export function computeSmartAlignmentGuides(
  draggedCenter: Vector,
  draggedSize: Vector,
  others: readonly { center: Vector; size: Vector; rotation?: number }[],
  thresholdPx: number,
  options: SmartGuideOptions = {}
): SmartGuideResult {
  const widthPx = Math.max(1, options.boardSizePx?.widthPx ?? boardWidthPx)
  const heightPx = Math.max(1, options.boardSizePx?.heightPx ?? boardHeightPx)
  const ppuX = widthPx / boardWidth
  const ppuY = heightPx / boardHeight
  const mode = options.mode ?? "move"

  const draggedRect = rotatedAabbPx(
    draggedCenter,
    draggedSize,
    mode === "move" ? options.draggedRotationDeg : 0,
    ppuX,
    ppuY,
  )
  const rawW = draggedRect.w
  const rawH = draggedRect.h
  const rawX = draggedRect.x
  const rawY = draggedRect.y

  const siblingRects = others.map((other) =>
    rotatedAabbPx(other.center, other.size, other.rotation, ppuX, ppuY),
  )

  const xTargets: TargetSegment[] = [
    { pos: 0, start: 0, end: heightPx },
    { pos: widthPx * 0.5, start: 0, end: heightPx },
    { pos: widthPx, start: 0, end: heightPx },
  ]
  const yTargets: TargetSegment[] = [
    { pos: 0, start: 0, end: widthPx },
    { pos: heightPx * 0.5, start: 0, end: widthPx },
    { pos: heightPx, start: 0, end: widthPx },
  ]
  if (options.extraGuides) {
    for (const px of options.extraGuides.vertical) {
      if (Number.isFinite(px)) xTargets.push({ pos: px, start: 0, end: heightPx })
    }
    for (const px of options.extraGuides.horizontal) {
      if (Number.isFinite(px)) yTargets.push({ pos: px, start: 0, end: widthPx })
    }
  }
  for (const s of siblingRects) {
    xTargets.push(
      { pos: s.x, start: s.y, end: s.y + s.h },
      { pos: s.x + s.w * 0.5, start: s.y, end: s.y + s.h },
      { pos: s.x + s.w, start: s.y, end: s.y + s.h }
    )
    yTargets.push(
      { pos: s.y, start: s.x, end: s.x + s.w },
      { pos: s.y + s.h * 0.5, start: s.x, end: s.x + s.w },
      { pos: s.y + s.h, start: s.x, end: s.x + s.w }
    )
  }

  let nextX = rawX
  let nextY = rawY
  let nextW = Math.max(1, Math.round(rawW))
  let nextH = Math.max(1, Math.round(rawH))
  let snappedX = false
  let snappedY = false
  const activeEdges = options.activeEdges

  if (mode === "move") {
    // Evaluate equal-spacing and edge alignment independently against raw coordinates so total
    // snap delta never exceeds a single `thresholdPx` (`DEF-BOARD-03`).
    const eqDx = equalSpacingSnapAxis(rawX, rawW, rawY + rawH * 0.5, siblingRects, thresholdPx, true)
    const eqDy = equalSpacingSnapAxis(rawY, rawH, rawX + rawW * 0.5, siblingRects, thresholdPx, false)
    const alignDx = closestTargetSnap([rawX, rawX + rawW * 0.5, rawX + rawW], xTargets, thresholdPx)
    const alignDy = closestTargetSnap([rawY, rawY + rawH * 0.5, rawY + rawH], yTargets, thresholdPx)
    const pickBest = (a: number | null, b: number | null): number | null => {
      if (a === null) return b
      if (b === null) return a
      return Math.abs(b) <= Math.abs(a) ? b : a
    }
    const chosenDx = pickBest(eqDx, alignDx)
    const chosenDy = pickBest(eqDy, alignDy)
    snappedX = chosenDx !== null
    snappedY = chosenDy !== null
    // Preserve true off-canvas coordinates without distorting HUD values (`DEF-BOARD-03`).
    nextX = Math.round(rawX + (chosenDx ?? 0))
    nextY = Math.round(rawY + (chosenDy ?? 0))
  } else {
    // Resize snapping on active edges (`DEF-BOARD-03`)
    let left = rawX
    let right = rawX + rawW
    let top = rawY
    let bottom = rawY + rawH
    if (activeEdges?.includes("left")) {
      const dx = closestTargetSnap([left], xTargets, thresholdPx)
      if (dx !== null && right - (left + dx) >= 1) {
        left += dx
        snappedX = true
      }
    }
    if (activeEdges?.includes("right")) {
      const dx = closestTargetSnap([right], xTargets, thresholdPx)
      if (dx !== null && right + dx - left >= 1) {
        right += dx
        snappedX = true
      }
    }
    if (activeEdges?.includes("top")) {
      const dy = closestTargetSnap([top], yTargets, thresholdPx)
      if (dy !== null && bottom - (top + dy) >= 1) {
        top += dy
        snappedY = true
      }
    }
    if (activeEdges?.includes("bottom")) {
      const dy = closestTargetSnap([bottom], yTargets, thresholdPx)
      if (dy !== null && bottom + dy - top >= 1) {
        bottom += dy
        snappedY = true
      }
    }
    nextX = Math.round(left)
    nextY = Math.round(top)
    nextW = Math.max(1, Math.round(right - left))
    nextH = Math.max(1, Math.round(bottom - top))
  }

  const activeXEdges: TargetSegment[] =
    mode === "resize" && activeEdges
      ? [
          ...(activeEdges.includes("left") ? [{ pos: nextX, start: nextY, end: nextY + nextH }] : []),
          ...(activeEdges.includes("right") ? [{ pos: nextX + nextW, start: nextY, end: nextY + nextH }] : []),
        ]
      : [
          { pos: nextX, start: nextY, end: nextY + nextH },
          { pos: nextX + nextW * 0.5, start: nextY, end: nextY + nextH },
          { pos: nextX + nextW, start: nextY, end: nextY + nextH },
        ]
  const activeYEdges: TargetSegment[] =
    mode === "resize" && activeEdges
      ? [
          ...(activeEdges.includes("top") ? [{ pos: nextY, start: nextX, end: nextX + nextW }] : []),
          ...(activeEdges.includes("bottom") ? [{ pos: nextY + nextH, start: nextX, end: nextX + nextW }] : []),
        ]
      : [
          { pos: nextY, start: nextX, end: nextX + nextW },
          { pos: nextY + nextH * 0.5, start: nextX, end: nextX + nextW },
          { pos: nextY + nextH, start: nextX, end: nextX + nextW },
        ]

  const xSolved = solveAxisSmartGuides("vertical", activeXEdges, xTargets, nextY + nextH * 0.5)
  const ySolved = solveAxisSmartGuides("horizontal", activeYEdges, yTargets, nextX + nextW * 0.5)
  const distanceLines: SmartDistanceLine[] = []
  if (xSolved.distanceLine) distanceLines.push(xSolved.distanceLine)
  if (ySolved.distanceLine) distanceLines.push(ySolved.distanceLine)

  const snappedCenter: Vector = [
    snappedX ? (nextX + nextW * 0.5) / ppuX - boardWidth / 2 : draggedCenter[0],
    draggedCenter[1],
    snappedY ? (nextY + nextH * 0.5) / ppuY - boardHeight / 2 : draggedCenter[2],
  ]
  const snappedSize: Vector | undefined =
    mode === "resize" && (snappedX || snappedY)
      ? [
          snappedX ? Math.max(1e-3, nextW / ppuX) : draggedSize[0],
          draggedSize[1],
          snappedY ? Math.max(1e-3, nextH / ppuY) : draggedSize[2],
        ]
      : undefined

  return {
    guides: [...xSolved.guides, ...ySolved.guides],
    distanceLines,
    snappedCenter,
    ...(snappedSize ? { snappedSize } : {}),
    snappedX,
    snappedY,
    label: mode === "resize" ? `W:${nextW},H:${nextH}` : `X:${nextX},Y:${nextY}`,
    rectPx: { x: nextX, y: nextY, w: nextW, h: nextH },
  }
}
