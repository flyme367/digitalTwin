import type { EditableLayer, WidgetConfig } from "@/lib/editorTypes"
import {
  computeWhaleMapGeoArea,
  computeWhaleMapGeoDistance,
  formatWhaleMapDistanceText,
  formatWhaleMapLonLat,
  projectWhaleMapLonLatToUv,
  readWhaleMap2dConfig,
  unprojectWhaleMapUvToLonLat,
  writeWhaleMap2dConfigPatch,
} from "@/lib/whaleMap2dRuntime"
import { cn } from "@/lib/utils"

export type WhaleMap2dLayerRect = {
  layer: EditableLayer
  vpX: number
  vpY: number
  vpW: number
  vpH: number
}

export type WhaleMap2dViewportOverlayProps = {
  mapLayerRects: readonly WhaleMap2dLayerRect[]
  onPatchMapWidgetConfig?: (layerId: string, widgetConfig: WidgetConfig) => void
}

export function WhaleMap2dViewportOverlay({
  mapLayerRects,
  onPatchMapWidgetConfig,
}: WhaleMap2dViewportOverlayProps) {
  if (mapLayerRects.length === 0) return null

  return (
    <>
      {mapLayerRects.map(({ layer, vpX, vpY, vpW, vpH }) => {
        if (layer.hidden || vpW < 24 || vpH < 24) return null
        const cfg = readWhaleMap2dConfig(layer)
        const measureActive = cfg.measure.mode !== "none"
        const showMeasure = cfg.measure.visible && cfg.measure.points.length > 0
        const distStats = computeWhaleMapGeoDistance(cfg.measure.points)
        const areaStats = computeWhaleMapGeoArea(cfg.measure.points)
        const measureScreenPts = cfg.measure.points.map(([lon, lat]) => {
          const [u, v] = projectWhaleMapLonLatToUv(lon, lat, cfg.regionScope)
          return { x: u * vpW, y: v * vpH, lon, lat }
        })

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
            className={cn(
              "absolute z-15 overflow-hidden",
              measureActive ? "pointer-events-auto cursor-crosshair" : "pointer-events-none",
            )}
            onPointerDown={(e) => {
              if (!measureActive || !onPatchMapWidgetConfig) return
              e.stopPropagation()
              const rect = e.currentTarget.getBoundingClientRect()
              if (rect.width <= 1 || rect.height <= 1) return
              const u = (e.clientX - rect.left) / rect.width
              const v = (e.clientY - rect.top) / rect.height
              const [lon, lat] = unprojectWhaleMapUvToLonLat(u, v, cfg.regionScope)
              const nextPts: Array<[number, number]> =
                cfg.measure.mode === "coordinate"
                  ? [[lon, lat]]
                  : [...cfg.measure.points, [lon, lat]]
              const nextCfg = {
                ...cfg,
                measure: {
                  ...cfg.measure,
                  points: nextPts,
                },
              }
              onPatchMapWidgetConfig(
                layer.id,
                writeWhaleMap2dConfigPatch(layer.widgetConfig, nextCfg),
              )
            }}
          >
            <svg className="h-full w-full" aria-hidden="true">
              {cfg.windFieldEnabled && (
                <g stroke={cfg.windFieldColor} strokeOpacity="0.45" strokeWidth="1.2" fill="none">
                  {[0.24, 0.42, 0.6, 0.78].map((rowFrac, idx) => (
                    <path
                      key={idx}
                      d={`M ${vpW * 0.1} ${vpH * rowFrac} Q ${vpW * 0.42} ${vpH * (rowFrac - 0.08)}, ${vpW * 0.88} ${vpH * (rowFrac + 0.03)}`}
                      strokeDasharray="8 6"
                    />
                  ))}
                </g>
              )}

              {showMeasure && cfg.measure.mode === "area" && measureScreenPts.length >= 3 && (
                <polygon
                  points={measureScreenPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                  fill={cfg.measure.areaFillColor}
                  stroke={cfg.measure.lineColor}
                  strokeWidth={cfg.measure.lineWidth}
                />
              )}

              {showMeasure &&
                (cfg.measure.mode === "distance" ||
                  (cfg.measure.mode === "area" && measureScreenPts.length === 2)) &&
                measureScreenPts.length >= 2 && (
                  <polyline
                    points={measureScreenPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")}
                    fill="none"
                    stroke={cfg.measure.lineColor}
                    strokeWidth={cfg.measure.lineWidth}
                  />
                )}

              {showMeasure &&
                cfg.measure.showPoints &&
                measureScreenPts.map((pt, idx) => (
                  <circle
                    key={idx}
                    cx={pt.x}
                    cy={pt.y}
                    r={cfg.measure.pointSize}
                    fill={cfg.measure.pointColor}
                    stroke="#0f172a"
                    strokeWidth="1.2"
                  />
                ))}
            </svg>

            {cfg.markers.map((mk) => {
              const [u, v] = projectWhaleMapLonLatToUv(mk.lon, mk.lat, cfg.regionScope)
              const isFocused = cfg.focusedMarkerId === mk.id
              return (
                <div
                  key={mk.id}
                  style={{
                    left: `${(u * 100).toFixed(2)}%`,
                    top: `${(v * 100).toFixed(2)}%`,
                  }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2"
                >
                  {isFocused && (
                    <span className="absolute -inset-2.5 animate-ping rounded-full bg-sky-400/50" />
                  )}
                  <span
                    style={{ backgroundColor: mk.color || "#38bdf8" }}
                    className={cn(
                      "block rounded-full border border-white/80 shadow",
                      isFocused ? "size-3 ring-2 ring-sky-300" : "size-2",
                    )}
                  />
                  {isFocused && (
                    <span className="absolute left-1/2 bottom-full mb-1 -translate-x-1/2 whitespace-nowrap rounded-[2px] border border-sky-400/60 bg-slate-950/90 px-1.5 py-0.5 text-[10px] font-medium text-sky-200 shadow">
                      {mk.name}
                    </span>
                  )}
                </div>
              )
            })}

            {showMeasure &&
              cfg.measure.mode === "distance" &&
              measureScreenPts.map((pt, idx) => {
                if (idx === 0) return null
                const fromOriginText = formatWhaleMapDistanceText(distStats.fromOriginMeters[idx] ?? 0)
                return (
                  <div
                    key={`dist-lbl-${idx}`}
                    style={{
                      left: `${pt.x + cfg.measure.offset[0]}px`,
                      top: `${pt.y + cfg.measure.offset[1]}px`,
                      backgroundColor: cfg.measure.bgColor,
                      color: cfg.measure.textColor,
                    }}
                    className="pointer-events-none absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-[2px] border border-sky-400/40 px-1.5 py-0.5 font-mono text-[10px] shadow"
                  >
                    {idx === measureScreenPts.length - 1
                      ? `总长 ${distStats.formattedTotal} (距起点 ${fromOriginText})`
                      : `距起点 ${fromOriginText}`}
                  </div>
                )
              })}

            {showMeasure && cfg.measure.mode === "area" && measureScreenPts.length >= 3 && (() => {
              const cx = measureScreenPts.reduce((acc, p) => acc + p.x, 0) / measureScreenPts.length
              const cy = measureScreenPts.reduce((acc, p) => acc + p.y, 0) / measureScreenPts.length
              return (
                <div
                  style={{
                    left: `${cx}px`,
                    top: `${cy}px`,
                    backgroundColor: cfg.measure.bgColor,
                    color: cfg.measure.textColor,
                  }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-[2px] border border-sky-400/50 px-1.5 py-0.5 font-mono text-[10px] shadow"
                >
                  {areaStats.formattedArea}
                </div>
              )
            })()}

            {showMeasure && cfg.measure.mode === "coordinate" && measureScreenPts.length > 0 && (() => {
              const last = measureScreenPts[measureScreenPts.length - 1]!
              return (
                <div
                  style={{
                    left: `${last.x + cfg.measure.offset[0]}px`,
                    top: `${last.y + cfg.measure.offset[1]}px`,
                    backgroundColor: cfg.measure.bgColor,
                    color: cfg.measure.textColor,
                  }}
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-full whitespace-nowrap rounded-[2px] border border-amber-400/50 px-1.5 py-0.5 font-mono text-[10px] shadow"
                >
                  {formatWhaleMapLonLat(last.lon, last.lat)}
                </div>
              )
            })()}
          </div>
        )
      })}
    </>
  )
}
