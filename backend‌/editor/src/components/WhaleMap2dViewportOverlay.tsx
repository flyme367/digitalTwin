import type { EditableLayer, WidgetConfig } from "@/lib/editorTypes"
import type { WhaleMap2dPlotTool } from "@/components/WhaleMap2dEditHud"
import {
  defaultWhaleMapMarkerColor,
  readWhaleMap2dConfig,
  unprojectWhaleMapCameraToLonLat,
  unprojectWhaleMapUvToLonLat,
  writeWhaleMap2dConfigPatch,
} from "@/lib/whaleMap2dRuntime"
import { cn } from "@/lib/utils"

export type WhaleMap2dDraftPoint = {
  lon: number
  lat: number
  localX: number
  localY: number
}

export type WhaleMap2dLayerRect = {
  layer: EditableLayer
  vpX: number
  vpY: number
  vpW: number
  vpH: number
}

export type WhaleMap2dViewportOverlayProps = {
  mapLayerRects: readonly WhaleMap2dLayerRect[]
  editingMap2dId?: string | null
  activePlotTool?: WhaleMap2dPlotTool
  draftPoints?: readonly WhaleMap2dDraftPoint[]
  onAddDraftPoint?: (pt: WhaleMap2dDraftPoint) => void
  onCommitMultiVertex?: (layerId: string, tool: WhaleMap2dPlotTool, points: Array<[number, number]>) => void
  unprojectScreen?: (
    layerId: string,
    localX: number,
    localY: number,
    width: number,
    height: number,
  ) => [number, number] | null
  getCameraJson?: (layerId: string) => string | undefined
  onPatchMapWidgetConfig?: (layerId: string, widgetConfig: WidgetConfig) => void
}

export function isMultiVertexPlotTool(tool: WhaleMap2dPlotTool): boolean {
  return (
    tool === "flyline" ||
    tool === "polyline" ||
    tool === "polygon" ||
    tool === "military" ||
    tool === "path-anim"
  )
}

function resolvePointerLonLat(params: {
  layerId: string
  localX: number
  localY: number
  width: number
  height: number
  regionScope: ReturnType<typeof readWhaleMap2dConfig>["regionScope"]
  projection: ReturnType<typeof readWhaleMap2dConfig>["projection"]
  unprojectScreen?: WhaleMap2dViewportOverlayProps["unprojectScreen"]
  getCameraJson?: WhaleMap2dViewportOverlayProps["getCameraJson"]
}): [number, number] {
  const fromWasm = params.unprojectScreen?.(
    params.layerId,
    params.localX,
    params.localY,
    params.width,
    params.height,
  )
  if (fromWasm) return fromWasm

  const rawCam = params.getCameraJson?.(params.layerId)
  if (rawCam && rawCam !== "{}") {
    try {
      const cam = JSON.parse(rawCam) as { lon?: unknown; lat?: unknown; zoom?: unknown }
      if (
        typeof cam.lon === "number" &&
        typeof cam.lat === "number" &&
        typeof cam.zoom === "number" &&
        Number.isFinite(cam.lon) &&
        Number.isFinite(cam.lat) &&
        Number.isFinite(cam.zoom)
      ) {
        return unprojectWhaleMapCameraToLonLat(
          params.localX,
          params.localY,
          params.width,
          params.height,
          { lon: cam.lon, lat: cam.lat, zoom: cam.zoom },
          params.projection ?? "web-mercator",
        )
      }
    } catch {
      // fall through to bounds fallback
    }
  }

  return unprojectWhaleMapUvToLonLat(
    params.localX / params.width,
    params.localY / params.height,
    params.regionScope,
  )
}

/**
 * Pure input-capture overlay active only when a spatial measurement or edit-mode placement tool is armed.
 * Supports single-click placement (`marker`, `heatmap`, `circle`, measure) AND multi-vertex drafting
 * (`flyline`, `polyline`, `polygon`, `military`, `path-anim`) with live SVG vertex preview.
 */
export function WhaleMap2dViewportOverlay({
  mapLayerRects,
  editingMap2dId,
  activePlotTool = "select",
  draftPoints = [],
  onAddDraftPoint,
  onCommitMultiVertex,
  unprojectScreen,
  getCameraJson,
  onPatchMapWidgetConfig,
}: WhaleMap2dViewportOverlayProps) {
  if (mapLayerRects.length === 0) return null

  return (
    <>
      {mapLayerRects.map(({ layer, vpX, vpY, vpW, vpH }) => {
        if (layer.hidden || vpW < 24 || vpH < 24) return null
        const cfg = readWhaleMap2dConfig(layer)
        const isEditingThis = editingMap2dId === layer.id
        const plotTool = isEditingThis ? activePlotTool : "select"
        const multiTool = isMultiVertexPlotTool(plotTool)
        const toolCaptures =
          multiTool ||
          plotTool === "marker" ||
          plotTool === "heatmap" ||
          plotTool === "circle" ||
          plotTool === "measure-distance" ||
          plotTool === "measure-area" ||
          plotTool === "measure-coordinate"
        // Capture pointer clicks ONLY while actively editing this map with an armed plot/measure tool.
        // Never block outer-mode board selection/double-click even when persisted measurements remain visible.
        if (!isEditingThis || !toolCaptures) return null

        return (
          <div
            key={layer.id}
            data-testid={`whalemap-2d-overlay-${layer.id}`}
            style={{
              left: `${vpX}px`,
              top: `${vpY}px`,
              width: `${vpW}px`,
              height: `${vpH}px`,
            }}
            className={cn("absolute z-15 overflow-hidden pointer-events-auto cursor-crosshair")}
            onPointerDown={(e) => {
              if (!onPatchMapWidgetConfig || e.button !== 0) return
              e.stopPropagation()
              const rect = e.currentTarget.getBoundingClientRect()
              if (rect.width <= 1 || rect.height <= 1) return
              const localX = e.clientX - rect.left
              const localY = e.clientY - rect.top
              const [lon, lat] = resolvePointerLonLat({
                layerId: layer.id,
                localX,
                localY,
                width: rect.width,
                height: rect.height,
                regionScope: cfg.regionScope,
                projection: cfg.projection,
                unprojectScreen,
                getCameraJson,
              })

              if (multiTool) {
                const nextPt: WhaleMap2dDraftPoint = { lon, lat, localX, localY }
                const nextList = [...draftPoints, nextPt]
                if (plotTool === "flyline" && nextList.length >= 2 && onCommitMultiVertex) {
                  onCommitMultiVertex(
                    layer.id,
                    plotTool,
                    nextList.slice(0, 2).map((p) => [p.lon, p.lat]),
                  )
                  return
                }
                if (onAddDraftPoint) {
                  onAddDraftPoint(nextPt)
                } else if (onCommitMultiVertex && nextList.length >= 2) {
                  onCommitMultiVertex(
                    layer.id,
                    plotTool,
                    nextList.map((p) => [p.lon, p.lat]),
                  )
                }
                return
              }

              if (plotTool === "marker") {
                const nextCfg = {
                  ...cfg,
                  markers: [
                    ...cfg.markers,
                    {
                      id: `mk-${Date.now()}`,
                      name: `标记 ${cfg.markers.length + 1}`,
                      lon,
                      lat,
                      color: defaultWhaleMapMarkerColor(cfg.theme),
                      shape: "pin" as const,
                      iconUrl: "/kits/map2d/icons/marker-default.webp",
                    },
                  ],
                }
                onPatchMapWidgetConfig(layer.id, writeWhaleMap2dConfigPatch(layer.widgetConfig, nextCfg))
                return
              }
              if (plotTool === "heatmap") {
                const nextCfg = {
                  ...cfg,
                  heatPoints: [...(cfg.heatPoints ?? []), { lon, lat, value: 85 }],
                }
                onPatchMapWidgetConfig(layer.id, writeWhaleMap2dConfigPatch(layer.widgetConfig, nextCfg))
                return
              }
              if (plotTool === "circle") {
                const nextCfg = {
                  ...cfg,
                  shapes: [
                    ...(cfg.shapes ?? []),
                    {
                      id: `sh-${Date.now()}`,
                      name: `区域 ${(cfg.shapes?.length ?? 0) + 1}`,
                      kind: "circle" as const,
                      center: [lon, lat] as [number, number],
                      radiusKm: 120,
                      fillColor: "#38bdf833",
                      strokeColor: "#38bdf8",
                      strokeWidth: 1.8,
                    },
                  ],
                }
                onPatchMapWidgetConfig(layer.id, writeWhaleMap2dConfigPatch(layer.widgetConfig, nextCfg))
                return
              }

              const activeMeasureMode =
                plotTool === "measure-distance"
                  ? "distance"
                  : plotTool === "measure-area"
                    ? "area"
                    : plotTool === "measure-coordinate"
                      ? "coordinate"
                      : cfg.measure.mode
              const nextPts: Array<[number, number]> =
                activeMeasureMode === "coordinate" || activeMeasureMode !== cfg.measure.mode
                  ? [[lon, lat]]
                  : [...cfg.measure.points, [lon, lat]]
              const nextCfg = {
                ...cfg,
                measure: {
                  ...cfg.measure,
                  mode: activeMeasureMode,
                  points: nextPts,
                },
              }
              onPatchMapWidgetConfig(
                layer.id,
                writeWhaleMap2dConfigPatch(layer.widgetConfig, nextCfg),
              )
            }}
          >
            {multiTool && draftPoints.length > 0 && (
              <svg className="pointer-events-none size-full" aria-hidden="true">
                {draftPoints.length >= 2 && (
                  <polyline
                    points={draftPoints.map((p) => `${p.localX},${p.localY}`).join(" ")}
                    fill={plotTool === "polygon" ? "rgba(56, 189, 248, 0.22)" : "none"}
                    stroke="#38bdf8"
                    strokeWidth={2}
                    strokeDasharray="6 4"
                  />
                )}
                {draftPoints.map((p, idx) => (
                  <circle
                    key={idx}
                    cx={p.localX}
                    cy={p.localY}
                    r={4.5}
                    fill="#facc15"
                    stroke="#0f172a"
                    strokeWidth={1.2}
                  />
                ))}
              </svg>
            )}
          </div>
        )
      })}
    </>
  )
}
