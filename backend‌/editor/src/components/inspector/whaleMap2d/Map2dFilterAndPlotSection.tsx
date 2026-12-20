import { useState } from "react"
import { Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { InspectorSection, PropertyRow } from "@/components/inspector/primitives"
import {
  createDefaultWhaleMap2dFilter,
  type WhaleMap2dConfig,
  type WhaleMap2dFilter,
  type WhaleMapMilitaryPlotKind,
} from "@/lib/whaleMap2dRuntime"

export type Map2dFilterAndPlotSectionProps = {
  cfg: WhaleMap2dConfig
  disabled?: boolean
  onCommit: (updater: (prev: WhaleMap2dConfig) => WhaleMap2dConfig) => void
}

const FILTER_FIELDS: ReadonlyArray<{
  key: Exclude<keyof WhaleMap2dFilter, "enabled">
  label: string
  min: number
  max: number
}> = [
  { key: "grayscale", label: "灰度 (%)", min: 0, max: 100 },
  { key: "invert", label: "反转 (%)", min: 0, max: 100 },
  { key: "sepia", label: "深褐色 (%)", min: 0, max: 100 },
  { key: "hueRotate", label: "色相旋转 (°)", min: -180, max: 180 },
  { key: "saturate", label: "饱和度 (%)", min: 0, max: 300 },
  { key: "brightness", label: "亮度 (%)", min: 20, max: 250 },
  { key: "contrast", label: "对比度 (%)", min: 20, max: 250 },
]

const MILITARY_KINDS: ReadonlyArray<{ id: WhaleMapMilitaryPlotKind; label: string }> = [
  { id: "attack-arrow", label: "进攻箭头" },
  { id: "straight-arrow", label: "直箭头" },
  { id: "double-arrow", label: "钳击双箭头" },
  { id: "gathering-place", label: "集结地" },
  { id: "sector", label: "扇形" },
]

export function Map2dFilterAndPlotSection({
  cfg,
  disabled = false,
  onCommit,
}: Map2dFilterAndPlotSectionProps) {
  const [filterOpen, setFilterOpen] = useState(false)
  const [plotOpen, setPlotOpen] = useState(false)
  const filter = cfg.filter ?? createDefaultWhaleMap2dFilter()

  return (
    <div className="flex flex-col gap-px">
      <InspectorSection
        title="鲸地图 · 滤镜与聚合"
        open={filterOpen}
        onOpenChange={setFilterOpen}
        onReset={() =>
          onCommit((prev) => ({
            ...prev,
            filter: createDefaultWhaleMap2dFilter(),
            clusterEnabled: false,
          }))
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="使用滤镜" disabled={disabled}>
            <Switch
              checked={filter.enabled}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onCommit((prev) => ({
                  ...prev,
                  filter: {
                    ...(prev.filter ?? createDefaultWhaleMap2dFilter()),
                    enabled: checked,
                  },
                }))
              }
            />
          </PropertyRow>
          {filter.enabled &&
            FILTER_FIELDS.map((field) => (
              <PropertyRow key={field.key} label={field.label} disabled={disabled}>
                <div className="flex flex-1 items-center gap-2">
                  <Slider
                    min={field.min}
                    max={field.max}
                    step={1}
                    disabled={disabled}
                    value={[filter[field.key]]}
                    onValueChange={([val]) =>
                      onCommit((prev) => ({
                        ...prev,
                        filter: {
                          ...(prev.filter ?? createDefaultWhaleMap2dFilter()),
                          [field.key]: val ?? filter[field.key],
                        },
                      }))
                    }
                    className="flex-1"
                  />
                  <span className="w-8 text-right font-mono text-[10px] text-muted-foreground">
                    {Math.round(filter[field.key])}
                  </span>
                </div>
              </PropertyRow>
            ))}

          <PropertyRow label="点位聚合" disabled={disabled}>
            <Switch
              checked={Boolean(cfg.clusterEnabled)}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onCommit((prev) => ({ ...prev, clusterEnabled: checked }))
              }
            />
          </PropertyRow>

          <PropertyRow label="隐藏区域外标记" disabled={disabled}>
            <Switch
              checked={Boolean(cfg.hideMarkersOutsideRegion)}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onCommit((prev) => ({ ...prev, hideMarkersOutsideRegion: checked }))
              }
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <InspectorSection
        title="鲸地图 · 标绘与军事符号"
        open={plotOpen}
        onOpenChange={setPlotOpen}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <div className="flex flex-wrap gap-1">
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              onClick={() =>
                onCommit((prev) => ({
                  ...prev,
                  flylines: [
                    ...prev.flylines,
                    {
                      id: `fl-${Date.now()}`,
                      name: `飞线 ${prev.flylines.length + 1}`,
                      from: [116.3919, 39.9071],
                      to: [120.1551, 30.2741],
                      color: "#38bdf8",
                      curvature: 0.24,
                      speed: 1,
                    },
                  ],
                }))
              }
            >
              <Plus data-icon="inline-start" />
              飞线
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              onClick={() =>
                onCommit((prev) => ({
                  ...prev,
                  polylines: [
                    ...(prev.polylines ?? []),
                    {
                      id: `pl-${Date.now()}`,
                      name: `线段 ${(prev.polylines?.length ?? 0) + 1}`,
                      points: [
                        [114.0579, 22.5431],
                        [120.1551, 30.2741],
                        [121.4737, 31.2304],
                      ],
                      color: "#22d3ee",
                      width: 2.5,
                      pattern: "arrow",
                      speed: 1,
                    },
                  ],
                }))
              }
            >
              <Plus data-icon="inline-start" />
              流光线段
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              onClick={() =>
                onCommit((prev) => ({
                  ...prev,
                  heatPoints: [
                    ...(prev.heatPoints ?? []),
                    { lon: 120.15, lat: 30.27, value: 92 },
                    { lon: 121.47, lat: 31.23, value: 85 },
                    { lon: 116.39, lat: 39.91, value: 78 },
                  ],
                }))
              }
            >
              <Plus data-icon="inline-start" />
              热力点
            </Button>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              onClick={() =>
                onCommit((prev) => ({
                  ...prev,
                  pathAnimations: [
                    ...(prev.pathAnimations ?? []),
                    {
                      id: `pa-${Date.now()}`,
                      name: `轨迹 ${(prev.pathAnimations?.length ?? 0) + 1}`,
                      points: [
                        [116.3919, 39.9071],
                        [118.7969, 32.0603],
                        [120.1551, 30.2741],
                      ],
                      showTrack: true,
                      loopPlay: true,
                      speed: 1,
                      color: "#facc15",
                    },
                  ],
                }))
              }
            >
              <Plus data-icon="inline-start" />
              路径动画
            </Button>
          </div>

          <div className="flex flex-wrap gap-1">
            {MILITARY_KINDS.map((mk) => (
              <Button
                key={mk.id}
                type="button"
                variant="secondary"
                size="xs"
                disabled={disabled}
                onClick={() =>
                  onCommit((prev) => ({
                    ...prev,
                    militaryPlots: [
                      ...(prev.militaryPlots ?? []),
                      {
                        id: `mp-${Date.now()}`,
                        name: mk.label,
                        kind: mk.id,
                        points:
                          mk.id === "double-arrow"
                            ? [
                                [104.0, 28.0],
                                [114.0, 28.0],
                                [106.0, 36.0],
                                [113.0, 36.0],
                              ]
                            : mk.id === "gathering-place" || mk.id === "sector"
                              ? [
                                  [110.0, 31.0],
                                  [115.0, 33.0],
                                  [112.0, 37.0],
                                ]
                              : [
                                  [108.0, 29.0],
                                  [116.4, 39.9],
                                ],
                        fillColor: "#ef444455",
                        strokeColor: "#f87171",
                        animate: true,
                      },
                    ],
                  }))
                }
              >
                {mk.label}
              </Button>
            ))}
          </div>

          {(cfg.militaryPlots?.length ?? 0) > 0 && (
            <div className="flex flex-col gap-1">
              {cfg.militaryPlots?.map((mp) => (
                <div
                  key={mp.id}
                  className="flex items-center justify-between rounded-[2px] border border-border px-1.5 py-0.5 text-[11px]"
                >
                  <span className="truncate">{mp.name}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    disabled={disabled}
                    aria-label={`删除军标 ${mp.name}`}
                    onClick={() =>
                      onCommit((prev) => ({
                        ...prev,
                        militaryPlots: (prev.militaryPlots ?? []).filter((x) => x.id !== mp.id),
                      }))
                    }
                  >
                    <Trash2 />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}
