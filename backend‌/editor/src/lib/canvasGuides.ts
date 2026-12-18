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
