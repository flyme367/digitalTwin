import { createContext, useContext, type ReactNode } from "react"
import { boardHeight, boardWidth } from "@/lib/boardGeometry"
import { isBoardGroupPanel, resolveLayerParents } from "@/lib/layerHierarchy"
import { isWhaleTwinLayer } from "@/lib/boardRuntimeDefaults"
import type {
  BoardDisplayMode,
  BoardLayoutMode,
  BoardSettings,
  EditableLayer,
} from "@/lib/editorTypes"
import type { Cuboid, Scene } from "@/lib/projects"

/* ------------------------------------------------------------------ */
/* 山海鲸 1:1 静态布局下五态响应式布局与容器流式布局算法                     */
/* ------------------------------------------------------------------ */

export type ShanhaibiResponsiveX = "left" | "right" | "center" | "both" | "scale"
export type ShanhaibiResponsiveY = "top" | "bottom" | "middle" | "both" | "scale"

export const SHANHAIBI_RESPONSIVE_X_OPTIONS: readonly (readonly [ShanhaibiResponsiveX, string])[] = [
  ["left", "左间距固定"],
  ["right", "右间距固定"],
  ["center", "水平居中"],
  ["both", "左右间距固定"],
  ["scale", "水平缩放"],
] as const

export const SHANHAIBI_RESPONSIVE_Y_OPTIONS: readonly (readonly [ShanhaibiResponsiveY, string])[] = [
  ["top", "上间距固定"],
  ["bottom", "下间距固定"],
  ["middle", "垂直居中"],
  ["both", "上下间距固定"],
  ["scale", "垂直缩放"],
] as const

export const SHANHAIBI_RESPONSIVE_X_SELECT_OPTIONS: readonly {
  value: ShanhaibiResponsiveX
  label: string
}[] = SHANHAIBI_RESPONSIVE_X_OPTIONS.map(([value, label]) => ({ value, label }))

export const SHANHAIBI_RESPONSIVE_Y_SELECT_OPTIONS: readonly {
  value: ShanhaibiResponsiveY
  label: string
}[] = SHANHAIBI_RESPONSIVE_Y_OPTIONS.map(([value, label]) => ({ value, label }))

/** 响应式布局可视化约束小窗预览（类似 Figma Constraints 示意图，直观展示当前 X/Y 锚定边与缩放方向） */
export function ResponsiveConstraintsPreview({
  modeX,
  modeY,
}: {
  modeX: unknown
  modeY: unknown
}) {
  const x = normalizeResponsiveX(modeX)
  const y = normalizeResponsiveY(modeY)
  const pinLeft = x === "left" || x === "both"
  const pinRight = x === "right" || x === "both"
  const pinTop = y === "top" || y === "both"
  const pinBottom = y === "bottom" || y === "both"
  return (
    <div
      aria-label={`响应式约束预览 ${x}/${y}`}
      className="flex items-center gap-2.5 rounded-[2px] border border-border/60 bg-background/60 px-2 py-1.5"
    >
      <svg
        width="48"
        height="34"
        viewBox="0 0 48 34"
        className="shrink-0 rounded-[2px] border border-border bg-[#131416]"
        aria-hidden="true"
      >
        {/* Inner component box */}
        <rect
          x="15"
          y="10"
          width="18"
          height="14"
          rx="1.5"
          fill={x === "scale" || y === "scale" ? "rgba(56,189,248,0.22)" : "rgba(56,189,248,0.12)"}
          stroke="#38bdf8"
          strokeWidth="1.2"
        />
        {/* X constraints */}
        {pinLeft && <line x1="2" y1="17" x2="15" y2="17" stroke="#38bdf8" strokeWidth="1.4" />}
        {pinRight && <line x1="33" y1="17" x2="46" y2="17" stroke="#38bdf8" strokeWidth="1.4" />}
        {x === "center" && (
          <line x1="24" y1="2" x2="24" y2="32" stroke="#94a3b8" strokeDasharray="2 2" strokeWidth="1" />
        )}
        {x === "scale" && (
          <line x1="17" y1="17" x2="31" y2="17" stroke="#f59e0b" strokeDasharray="2 1.5" strokeWidth="1.4" />
        )}
        {/* Y constraints */}
        {pinTop && <line x1="24" y1="2" x2="24" y2="10" stroke="#38bdf8" strokeWidth="1.4" />}
        {pinBottom && <line x1="24" y1="24" x2="24" y2="32" stroke="#38bdf8" strokeWidth="1.4" />}
        {y === "middle" && (
          <line x1="2" y1="17" x2="46" y2="17" stroke="#94a3b8" strokeDasharray="2 2" strokeWidth="1" />
        )}
        {y === "scale" && (
          <line x1="24" y1="12" x2="24" y2="22" stroke="#f59e0b" strokeDasharray="2 1.5" strokeWidth="1.4" />
        )}
      </svg>
      <div className="min-w-0 flex-1 text-[10px] leading-tight text-muted-foreground">
        <div>
          横向：{SHANHAIBI_RESPONSIVE_X_OPTIONS.find(([v]) => v === x)?.[1] ?? "左间距固定"}
        </div>
        <div className="mt-0.5">
          纵向：{SHANHAIBI_RESPONSIVE_Y_OPTIONS.find(([v]) => v === y)?.[1] ?? "上间距固定"}
        </div>
      </div>
    </div>
  )
}

export function normalizeResponsiveX(raw: unknown): ShanhaibiResponsiveX {
  switch (String(raw ?? "").trim()) {
    case "right":
    case "right-fixed":
      return "right"
    case "center":
    case "center-fixed":
      return "center"
    case "both":
    case "left-right":
    case "stretch":
      return "both"
    case "scale":
    case "ratio":
      return "scale"
    case "left":
    case "left-fixed":
    default:
      return "left"
  }
}

export function normalizeResponsiveY(raw: unknown): ShanhaibiResponsiveY {
  switch (String(raw ?? "").trim()) {
    case "bottom":
    case "bottom-fixed":
      return "bottom"
    case "middle":
    case "center":
    case "center-fixed":
      return "middle"
    case "both":
    case "top-bottom":
    case "stretch":
      return "both"
    case "scale":
    case "ratio":
      return "scale"
    case "top":
    case "top-fixed":
    default:
      return "top"
  }
}

function readExplicitResponsiveModes(
  layer: Pick<Cuboid, "chart" | "kit" | "media" | "widgetConfig">,
): {
  x?: ShanhaibiResponsiveX
  y?: ShanhaibiResponsiveY
} {
  const kitOpts = layer.kit?.source?.options as Record<string, unknown> | undefined
  const chartRec = layer.chart?.data?.chart as Record<string, unknown> | undefined
  const mediaRec = layer.media as Record<string, unknown> | undefined
  const rawX =
    kitOpts?.["responsive-x"] ??
    chartRec?.responsiveLayoutX ??
    mediaRec?.responsiveX ??
    layer.widgetConfig?.fluidWidthType
  const rawY =
    kitOpts?.["responsive-y"] ??
    chartRec?.responsiveLayoutY ??
    mediaRec?.responsiveY ??
    layer.widgetConfig?.fluidHeightType
  return {
    x:
      rawX !== undefined && rawX !== null && String(rawX).trim() !== ""
        ? normalizeResponsiveX(rawX)
        : undefined,
    y:
      rawY !== undefined && rawY !== null && String(rawY).trim() !== ""
        ? normalizeResponsiveY(rawY)
        : undefined,
  }
}

export function readLayerResponsiveModes(layer: Pick<Cuboid, "chart" | "kit" | "media" | "widgetConfig">): {
  x: ShanhaibiResponsiveX
  y: ShanhaibiResponsiveY
} {
  const explicit = readExplicitResponsiveModes(layer)
  return {
    x: explicit.x ?? "left",
    y: explicit.y ?? "top",
  }
}

export type LayerPixelRect = {
  leftPx: number
  topPx: number
  widthPx: number
  heightPx: number
}

export function layerToPixelRect(
  layer: Pick<Cuboid, "center" | "size">,
  boardWidthPx: number,
  boardHeightPx: number,
): LayerPixelRect {
  // 与 engine-rs::geometry::layer_rect_on_board 保持一致：将 16×9 世界坐标按看板当前像素宽高线性映射
  const sx = Math.max(1e-4, boardWidthPx / boardWidth)
  const sy = Math.max(1e-4, boardHeightPx / boardHeight)
  const widthPx = Math.max(1, layer.size[0] * sx)
  const heightPx = Math.max(1, layer.size[2] * sy)
  const leftPx = boardWidthPx / 2 + layer.center[0] * sx - widthPx / 2
  const topPx = boardHeightPx / 2 + layer.center[2] * sy - heightPx / 2
  return { leftPx, topPx, widthPx, heightPx }
}

export function pixelRectToLayerGeometry(
  rect: LayerPixelRect,
  original: Pick<Cuboid, "center" | "size">,
  boardWidthPx: number,
  boardHeightPx: number,
): Pick<Cuboid, "center" | "size"> {
  const sx = Math.max(1e-4, boardWidthPx / boardWidth)
  const sy = Math.max(1e-4, boardHeightPx / boardHeight)
  const safeW = Math.max(1, rect.widthPx)
  const safeH = Math.max(1, rect.heightPx)
  return {
    center: [
      (rect.leftPx + safeW / 2 - boardWidthPx / 2) / sx,
      original.center[1],
      (rect.topPx + safeH / 2 - boardHeightPx / 2) / sy,
    ],
    size: [safeW / sx, original.size[1], safeH / sy],
  }
}

/** 计算单个组件在「响应式自适应」下从设计尺寸 `(designW, designH)` 到容器尺寸 `(containerW, containerH)` 的像素矩形 */
export function computeResponsiveLayerRect(
  rect: LayerPixelRect,
  modeX: ShanhaibiResponsiveX,
  modeY: ShanhaibiResponsiveY,
  designW: number,
  designH: number,
  containerW: number,
  containerH: number,
): LayerPixelRect {
  const safeDesignW = Math.max(1, designW)
  const safeDesignH = Math.max(1, designH)
  const safeContW = Math.max(1, containerW)
  const safeContH = Math.max(1, containerH)

  let leftPx = rect.leftPx
  let widthPx = rect.widthPx
  switch (modeX) {
    case "left":
      leftPx = rect.leftPx
      widthPx = rect.widthPx
      break
    case "right": {
      const rightMargin = safeDesignW - (rect.leftPx + rect.widthPx)
      widthPx = rect.widthPx
      leftPx = safeContW - rightMargin - widthPx
      break
    }
    case "center": {
      const offsetFromCenter = rect.leftPx + rect.widthPx / 2 - safeDesignW / 2
      widthPx = rect.widthPx
      leftPx = safeContW / 2 + offsetFromCenter - widthPx / 2
      break
    }
    case "both": {
      const rightMargin = safeDesignW - (rect.leftPx + rect.widthPx)
      leftPx = rect.leftPx
      widthPx = Math.max(1, safeContW - rect.leftPx - rightMargin)
      break
    }
    case "scale": {
      const sx = safeContW / safeDesignW
      leftPx = rect.leftPx * sx
      widthPx = Math.max(1, rect.widthPx * sx)
      break
    }
  }

  let topPx = rect.topPx
  let heightPx = rect.heightPx
  switch (modeY) {
    case "top":
      topPx = rect.topPx
      heightPx = rect.heightPx
      break
    case "bottom": {
      const bottomMargin = safeDesignH - (rect.topPx + rect.heightPx)
      heightPx = rect.heightPx
      topPx = safeContH - bottomMargin - heightPx
      break
    }
    case "middle": {
      const offsetFromMiddle = rect.topPx + rect.heightPx / 2 - safeDesignH / 2
      heightPx = rect.heightPx
      topPx = safeContH / 2 + offsetFromMiddle - heightPx / 2
      break
    }
    case "both": {
      const bottomMargin = safeDesignH - (rect.topPx + rect.heightPx)
      topPx = rect.topPx
      heightPx = Math.max(1, safeContH - rect.topPx - bottomMargin)
      break
    }
    case "scale": {
      const sy = safeContH / safeDesignH
      topPx = rect.topPx * sy
      heightPx = Math.max(1, rect.heightPx * sy)
      break
    }
  }

  return { leftPx, topPx, widthPx, heightPx }
}

/** 计算「流式布局」看板/分组容器下顶层可见子组件的流式排布位置，并递归平移分组面板子孙（DEF-LAYOUT-02 / DEF-BOARD-47） */
export function applyFluidBoardLayout<T extends Cuboid>(
  layers: readonly T[],
  settings: Pick<
    BoardSettings,
    | "widthPx"
    | "heightPx"
    | "layoutMode"
    | "fluidDirection"
    | "fluidGapMode"
    | "fluidGapPx"
    | "fluidAlignX"
    | "fluidAlignY"
    | "fluidPadding"
  >,
  viewportSize?: { widthPx: number; heightPx: number },
): T[] {
  if (settings.layoutMode !== "fluid" || layers.length === 0) {
    return layers as T[]
  }
  const designW = Math.max(1, settings.widthPx)
  const designH = Math.max(1, settings.heightPx)
  const targetW = Math.max(1, viewportSize?.widthPx ?? designW)
  const targetH = Math.max(1, viewportSize?.heightPx ?? designH)
  const [padTop, padBottom, padLeft, padRight] = settings.fluidPadding ?? [2, 2, 2, 2]
  const innerW = Math.max(1, targetW - padLeft - padRight)
  const innerH = Math.max(1, targetH - padTop - padBottom)
  const direction = settings.fluidDirection ?? "vertical"
  const gapMode = settings.fluidGapMode ?? "fixed"
  const fixedGap = Math.max(0, settings.fluidGapPx ?? 10)
  const alignX = settings.fluidAlignX ?? "left"
  const alignY = settings.fluidAlignY ?? "top"

  const parents = resolveLayerParents(layers as readonly EditableLayer[])
  const flowIndices: number[] = []
  const rects: LayerPixelRect[] = layers.map((layer, idx) => {
    const r = layerToPixelRect(layer, designW, designH)
    const id = layer.id
    const hasParent = Boolean(layer.parentId || (id && parents.has(id)))
    if (!layer.hidden && !layer.groupId && !hasParent) {
      flowIndices.push(idx)
    }
    return r
  })

  if (flowIndices.length === 0) return layers as T[]

  const result = [...layers]
  // Track pixel delta `(dxPx, dyPx)` per moved top-level container id so descendants follow accurately.
  const containerDeltaPx = new Map<string, { dxPx: number; dyPx: number }>()

  if (direction === "horizontal") {
    const totalItemW = flowIndices.reduce((acc, i) => acc + rects[i]!.widthPx, 0)
    const gap =
      gapMode === "auto" && flowIndices.length > 1
        ? Math.max(0, (innerW - totalItemW) / (flowIndices.length - 1))
        : fixedGap
    const totalSpanW = totalItemW + gap * Math.max(0, flowIndices.length - 1)
    let cursorX =
      alignX === "center"
        ? padLeft + (innerW - totalSpanW) / 2
        : alignX === "right"
          ? padLeft + innerW - totalSpanW
          : padLeft

    for (const idx of flowIndices) {
      const layer = layers[idx]!
      const r = rects[idx]!
      const topPx =
        alignY === "middle"
          ? padTop + (innerH - r.heightPx) / 2
          : alignY === "bottom"
            ? padTop + innerH - r.heightPx
            : padTop
      const nextRect: LayerPixelRect = {
        leftPx: cursorX,
        topPx,
        widthPx: r.widthPx,
        heightPx: r.heightPx,
      }
      const nextGeom = pixelRectToLayerGeometry(nextRect, layer, targetW, targetH)
      result[idx] = { ...layer, ...nextGeom }
      if (layer.id) {
        containerDeltaPx.set(layer.id, {
          dxPx: nextRect.leftPx - r.leftPx,
          dyPx: nextRect.topPx - r.topPx,
        })
      }
      cursorX += r.widthPx + gap
    }
  } else {
    // vertical
    const totalItemH = flowIndices.reduce((acc, i) => acc + rects[i]!.heightPx, 0)
    const gap =
      gapMode === "auto" && flowIndices.length > 1
        ? Math.max(0, (innerH - totalItemH) / (flowIndices.length - 1))
        : fixedGap
    const totalSpanH = totalItemH + gap * Math.max(0, flowIndices.length - 1)
    let cursorY =
      alignY === "middle"
        ? padTop + (innerH - totalSpanH) / 2
        : alignY === "bottom"
          ? padTop + innerH - totalSpanH
          : padTop

    for (const idx of flowIndices) {
      const layer = layers[idx]!
      const r = rects[idx]!
      const leftPx =
        alignX === "center"
          ? padLeft + (innerW - r.widthPx) / 2
          : alignX === "right"
            ? padLeft + innerW - r.widthPx
            : padLeft
      const nextRect: LayerPixelRect = {
        leftPx,
        topPx: cursorY,
        widthPx: r.widthPx,
        heightPx: r.heightPx,
      }
      const nextGeom = pixelRectToLayerGeometry(nextRect, layer, targetW, targetH)
      result[idx] = { ...layer, ...nextGeom }
      if (layer.id) {
        containerDeltaPx.set(layer.id, {
          dxPx: nextRect.leftPx - r.leftPx,
          dyPx: nextRect.topPx - r.topPx,
        })
      }
      cursorY += r.heightPx + gap
    }
  }

  // Translate every descendant of a moved top-level container (including nested group panels)
  // AND re-project non-flow layers cleanly when viewportSize differs from design size.
  const flowSet = new Set(flowIndices)
  const findTopAncestorDelta = (layer: T): { dxPx: number; dyPx: number } | undefined => {
    const id = layer.id
    let cur = id ? (parents.get(id) ?? layer.parentId) : layer.parentId
    const seen = new Set<string>(id ? [id] : [])
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      const hit = containerDeltaPx.get(cur)
      if (hit) return hit
      cur = parents.get(cur)
    }
    return undefined
  }

  const viewportChanged =
    Math.abs(targetW - designW) >= 0.5 || Math.abs(targetH - designH) >= 0.5

  for (let i = 0; i < result.length; i += 1) {
    if (flowSet.has(i)) continue
    const layer = result[i]!
    const delta = findTopAncestorDelta(layer)
    if (!delta && !viewportChanged) continue
    const origRect = rects[i]!
    const nextRect: LayerPixelRect = {
      leftPx: origRect.leftPx + (delta?.dxPx ?? 0),
      topPx: origRect.topPx + (delta?.dyPx ?? 0),
      widthPx: origRect.widthPx,
      heightPx: origRect.heightPx,
    }
    const nextGeom = pixelRectToLayerGeometry(nextRect, layer, targetW, targetH)
    result[i] = { ...layer, ...nextGeom }
  }

  return result
}

/** Whether a saved board contains a physical group whose children need reflow. */
export function hasFluidGroupLayouts(layers: readonly Cuboid[]): boolean {
  return layers.some((layer) =>
    isBoardGroupPanel(layer as EditableLayer) && layer.kit?.source?.options?.["container-layout"] === "fluid")
}

/** Lay out the real children of flow-layout group panels in board pixel space. */
export function applyFluidGroupLayouts<T extends Cuboid>(
  layers: readonly T[],
  boardWidthPx: number,
  boardHeightPx: number,
): T[] {
  if (!layers.some((layer) => isBoardGroupPanel(layer as EditableLayer))) return layers as T[]
  const result = [...layers]
  const parents = resolveLayerParents(layers as readonly EditableLayer[])
  const byId = new Map(result.map((layer, index) => [layer.id, index]))
  const groups = result.filter((layer): layer is T & { id: string } =>
    typeof layer.id === "string" && isBoardGroupPanel(layer as EditableLayer))
  const depth = (id: string) => {
    let value = 0
    let parent = parents.get(id)
    while (parent) { value += 1; parent = parents.get(parent) }
    return value
  }
  groups.sort((a, b) => depth(a.id) - depth(b.id))
  const number = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) ? Math.max(0, value) : fallback

  for (const originalPanel of groups) {
    const panelIndex = byId.get(originalPanel.id)!
    const panel = result[panelIndex]!
    const options = panel.kit?.source?.options as Record<string, unknown> | undefined
    if (options?.["container-layout"] !== "fluid") continue
    const panelRect = layerToPixelRect(panel, boardWidthPx, boardHeightPx)
    const padding = ["top", "bottom", "left", "right"].map((side) => number(options[`flow-padding-${side}`], 0))
    const [top, bottom, left, right] = padding as [number, number, number, number]
    const innerW = Math.max(1, panelRect.widthPx - left - right)
    const innerH = Math.max(1, panelRect.heightPx - top - bottom)
    const horizontal = options["flow-direction"] !== "vertical"
    const fixedGap = number(options["flow-gap"], 10)
    const gapMode = options["flow-gap-mode"] === "auto" ? "auto" : "fixed"
    const alignX = options["flow-align-x"] === "center" || options["flow-align-x"] === "right" ? options["flow-align-x"] : "left"
    const alignY = options["flow-align-y"] === "middle" || options["flow-align-y"] === "bottom" ? options["flow-align-y"] : "top"
    // Layer storage is back-to-front; the reference flows in tree order.
    const children = result.map((layer, index) => ({ layer, index }))
      .filter(({ layer }) => typeof layer.id === "string" && parents.get(layer.id) === originalPanel.id && !layer.hidden)
      .reverse()
    if (children.length === 0) continue

    const limits = children.map(({ layer }) => {
      const config = (layer as EditableLayer).widgetConfig
      const widthAuto = config?.groupFlowWidthMode !== "fixed"
      const heightAuto = config?.groupFlowHeightMode === "auto"
      const minW = number(config?.groupFlowMinWidth, 0)
      const maxW = number(config?.groupFlowMaxWidth, 0) || Infinity
      const minH = number(config?.groupFlowMinHeight, 0)
      const maxH = number(config?.groupFlowMaxHeight, 0) || Infinity
      return {
        widthAuto, heightAuto, minW, maxW, minH, maxH,
        width: number(config?.groupFlowWidth, 100),
        height: number(config?.groupFlowHeight, 100),
      }
    })
    const mainSpace = horizontal ? innerW : innerH
    const main = limits.map((item) => horizontal
      ? item.widthAuto ? null : item.width
      : item.heightAuto ? null : item.height)
    const mainMin = limits.map((item) => horizontal ? item.minW : item.minH)
    const mainMax = limits.map((item) => horizontal ? item.maxW : item.maxH)
    let remaining = Math.max(0, mainSpace - (gapMode === "fixed" ? fixedGap * (children.length - 1) : 0))
    for (const value of main) if (value !== null) remaining -= value
    let flexible = main.flatMap((value, index) => value === null ? [index] : [])
    while (flexible.length > 0) {
      const share = Math.max(0, remaining / flexible.length)
      const constrained = flexible.filter((index) => share < mainMin[index]! || share > mainMax[index]!)
      if (constrained.length === 0) {
        for (const index of flexible) main[index] = share
        break
      }
      for (const index of constrained) {
        const value = Math.max(mainMin[index]!, Math.min(mainMax[index]!, share))
        main[index] = value
        remaining -= value
      }
      flexible = flexible.filter((index) => !constrained.includes(index))
    }
    const sizes = limits.map((item, index) => ({
      width: Math.max(1, horizontal ? main[index]! : item.widthAuto ? Math.max(item.minW, Math.min(item.maxW, innerW)) : item.width),
      height: Math.max(1, horizontal ? item.heightAuto ? Math.max(item.minH, Math.min(item.maxH, innerH)) : item.height : main[index]!),
    }))
    const used = sizes.reduce((sum, item) => sum + (horizontal ? item.width : item.height), 0)
    const gap = gapMode === "auto" && children.length > 1 ? Math.max(0, (mainSpace - used) / (children.length - 1)) : fixedGap
    const span = used + gap * (children.length - 1)
    const mainAlign = gapMode === "auto" ? "start" : horizontal ? alignX : alignY
    let cursor = mainAlign === "center" || mainAlign === "middle" ? (mainSpace - span) / 2 : mainAlign === "right" || mainAlign === "bottom" ? mainSpace - span : 0

    children.forEach(({ layer, index }, childIndex) => {
      const size = sizes[childIndex]!
      const childLeft = horizontal ? cursor : alignX === "center" ? (innerW - size.width) / 2 : alignX === "right" ? innerW - size.width : 0
      const childTop = horizontal ? alignY === "middle" ? (innerH - size.height) / 2 : alignY === "bottom" ? innerH - size.height : 0 : cursor
      const oldRect = layerToPixelRect(layer, boardWidthPx, boardHeightPx)
      const nextRect = { leftPx: panelRect.leftPx + left + childLeft, topPx: panelRect.topPx + top + childTop, widthPx: size.width, heightPx: size.height }
      const next = pixelRectToLayerGeometry(nextRect, layer, boardWidthPx, boardHeightPx)
      result[index] = { ...layer, ...next }
      const dx = (nextRect.leftPx - oldRect.leftPx) / (boardWidthPx / boardWidth)
      const dz = (nextRect.topPx - oldRect.topPx) / (boardHeightPx / boardHeight)
      for (let i = 0; i < result.length; i += 1) {
        const descendantId = result[i]!.id
        let ancestor = descendantId ? parents.get(descendantId) : undefined
        while (ancestor && ancestor !== layer.id) ancestor = parents.get(ancestor)
        if (ancestor === layer.id) {
          const descendant = result[i]!
          result[i] = { ...descendant, center: [descendant.center[0] + dx, descendant.center[1], descendant.center[2] + dz] }
        }
      }
      cursor += (horizontal ? size.width : size.height) + gap
    })
  }
  return result
}

/** 判断单个图层是否为铺满主画布（>= 90% 宽高）的 3D 鲸孪生视口图层 */
export function isFullBleedWhaleTwinLayer(
  layer: Pick<Cuboid, "center" | "size" | "presetId" | "twinScene" | "hidden"> & {
    kit?: { widgetType?: string }
  },
  boardWidthPx: number,
  boardHeightPx: number,
): boolean {
  if (layer.hidden || !isWhaleTwinLayer(layer)) return false
  const safeW = Math.max(1, boardWidthPx)
  const safeH = Math.max(1, boardHeightPx)
  const rect = layerToPixelRect(layer, safeW, safeH)
  return rect.widthPx >= safeW * 0.9 && rect.heightPx >= safeH * 0.9
}

/** 判断看板是否包含铺满主画布的 3D 鲸孪生视口图层 */
export function isFullBleedWhaleTwinBoard(
  scene: Pick<Scene, "view" | "cuboids"> | null | undefined,
  boardWidthPx: number,
  boardHeightPx: number,
): boolean {
  if (!scene || scene.view === "scene") return false
  return (scene.cuboids ?? []).some((layer) =>
    isFullBleedWhaleTwinLayer(layer, boardWidthPx, boardHeightPx),
  )
}

/**
 * 解析预览/发布页实际生效的全屏显示模式：
 * - 用户在预览/发布栏主动切换时，严格以 `displayModeOverride` 为准；
 * - 旧版整屏三维看板默认保存为 contain，延续铺满视口的兼容行为。
 * - 共享视图和测点看板已支持设计比例。按保存的模式显示，避免拉伸叠加面板。
 */
export function resolvePreviewDisplayMode(
  scene: Pick<Scene, "view" | "cuboids"> | null | undefined,
  settings: Pick<BoardSettings, "displayMode" | "widthPx" | "heightPx">,
  displayModeOverride: BoardDisplayMode | null,
): BoardDisplayMode {
  if (displayModeOverride) return displayModeOverride
  if (
    settings.displayMode === "contain" &&
    isFullBleedWhaleTwinBoard(scene, settings.widthPx, settings.heightPx) &&
    !scene?.cuboids?.some(layer =>
      !layer.hidden && (layer.widgetConfig?.sceneViews?.length ||
        layer.twinScene?.dataBindings?.some(binding => {
          const mode = binding.fieldMap?.readingMode
          return mode === "source" || mode === "sample"
        })))
  ) {
    return "stretch"
  }
  return settings.displayMode
}

/** 计算「全屏显示模式: 响应式自适应」下所有子组件（含嵌套分组面板内部子组件）在目标视口尺寸下的几何位置 */
export function applyResponsiveBoardLayout<T extends Cuboid>(
  layers: readonly T[],
  designW: number,
  designH: number,
  containerW: number,
  containerH: number,
): T[] {
  if (
    layers.length === 0 ||
    (Math.abs(designW - containerW) < 0.5 && Math.abs(designH - containerH) < 0.5)
  ) {
    return layers as T[]
  }
  const parents = resolveLayerParents(layers as readonly EditableLayer[])
  const oldRects = new Map<string, LayerPixelRect>()
  const newRects = new Map<string, LayerPixelRect>()
  const layerIds = layers.map((layer, idx) => layer.id ?? `__idx_${idx}`)
  layers.forEach((layer, idx) => {
    oldRects.set(layerIds[idx]!, layerToPixelRect(layer, designW, designH))
  })
  const depthOf = (id: string): number => {
    let depth = 0
    let cur = parents.get(id)
    const seen = new Set<string>([id])
    while (cur && !seen.has(cur)) {
      seen.add(cur)
      depth += 1
      cur = parents.get(cur)
    }
    return depth
  }
  const order = layers
    .map((_, idx) => idx)
    .sort((a, b) => depthOf(layerIds[a]!) - depthOf(layerIds[b]!))

  const result = [...layers]
  for (const idx of order) {
    const layer = layers[idx]!
    const id = layerIds[idx]!
    const rect = oldRects.get(id)!
    const explicit = readExplicitResponsiveModes(layer)
    const fullBleed3d = isFullBleedWhaleTwinLayer(layer, designW, designH)
    const modeX: ShanhaibiResponsiveX = explicit.x ?? (fullBleed3d ? "both" : "left")
    const modeY: ShanhaibiResponsiveY = explicit.y ?? (fullBleed3d ? "both" : "top")
    const parentId = parents.get(id)
    const parentOld = parentId ? oldRects.get(parentId) : undefined
    const parentNew = parentId ? newRects.get(parentId) : undefined

    let nextRect: LayerPixelRect
    if (parentOld && parentNew) {
      const localRect: LayerPixelRect = {
        leftPx: rect.leftPx - parentOld.leftPx,
        topPx: rect.topPx - parentOld.topPx,
        widthPx: rect.widthPx,
        heightPx: rect.heightPx,
      }
      const nextLocal = computeResponsiveLayerRect(
        localRect,
        modeX,
        modeY,
        parentOld.widthPx,
        parentOld.heightPx,
        parentNew.widthPx,
        parentNew.heightPx,
      )
      nextRect = {
        leftPx: parentNew.leftPx + nextLocal.leftPx,
        topPx: parentNew.topPx + nextLocal.topPx,
        widthPx: nextLocal.widthPx,
        heightPx: nextLocal.heightPx,
      }
    } else {
      nextRect = computeResponsiveLayerRect(
        rect,
        modeX,
        modeY,
        designW,
        designH,
        containerW,
        containerH,
      )
    }
    newRects.set(id, nextRect)
    const nextGeom = pixelRectToLayerGeometry(nextRect, layer, containerW, containerH)
    result[idx] = { ...layer, ...nextGeom }
  }
  return result
}

/* ------------------------------------------------------------------ */
/* 父级容器布局模式上下文（供子组件配置面板自动隐藏「大小&位置」「响应式布局」） */
/* ------------------------------------------------------------------ */

const ParentBoardLayoutModeContext = createContext<BoardLayoutMode>("static")

export function BoardLayoutModeProvider({
  layoutMode,
  children,
}: {
  layoutMode: BoardLayoutMode
  children?: ReactNode
}) {
  return (
    <ParentBoardLayoutModeContext.Provider value={layoutMode}>
      {children}
    </ParentBoardLayoutModeContext.Provider>
  )
}

export function useIsInsideFluidContainer(): boolean {
  return useContext(ParentBoardLayoutModeContext) === "fluid"
}

export function resolveLayerParentLayoutMode(
  boardLayoutMode: BoardLayoutMode,
  selectedLayer: EditableLayer | null | undefined,
  allLayers: readonly EditableLayer[],
): BoardLayoutMode {
  if (!selectedLayer) return boardLayoutMode
  const parentId = selectedLayer.parentId ?? selectedLayer.groupId
  if (parentId) {
    const parent = allLayers.find((l) => l.id === parentId)
    if (parent) {
      const options = parent.kit?.source?.options as Record<string, unknown> | undefined
      const parentKitLayout = options?.["container-layout"] ?? options?.["layout-type"]
      if (parentKitLayout === "fluid" || parentKitLayout === "flow") return "fluid"
      if (parentKitLayout === "static" || isBoardGroupPanel(parent)) return "static"
    }
  }
  return boardLayoutMode
}
