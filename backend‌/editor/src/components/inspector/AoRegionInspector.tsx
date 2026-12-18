import { useState } from "react"
import { Eye, EyeOff, Scan, Trash2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  FieldGroup,
  InspectorSection,
  PropertyRow,
  SHANHAIBI_TOOLTIPS,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import type { EditableLayer, TwinSelectedTarget } from "@/lib/editorTypes"
import { defaultTwinPresetName } from "@/lib/presetDefaults"
import type { TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"

export interface AoRegionInspectorProps {
  node: TwinSceneNode
  selectedLayer?: EditableLayer
  activeStateId?: string
  disabled?: boolean
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode, label?: string) => void
  onPatchLayer?: (patch: Partial<Omit<EditableLayer, "id">>) => void
  onDelete?: (target: TwinSelectedTarget) => void
}

function asVec3(val: unknown, fallback: TwinVector3): TwinVector3 {
  if (Array.isArray(val) && val.length >= 3) {
    return [
      typeof val[0] === "number" && Number.isFinite(val[0]) ? val[0] : fallback[0],
      typeof val[1] === "number" && Number.isFinite(val[1]) ? val[1] : fallback[1],
      typeof val[2] === "number" && Number.isFinite(val[2]) ? val[2] : fallback[2],
    ]
  }
  return [...fallback]
}

function asNum(val: unknown, fallback: number): number {
  return typeof val === "number" && Number.isFinite(val) ? val : fallback
}

function asBool(val: unknown, fallback: boolean): boolean {
  return typeof val === "boolean" ? val : fallback
}

/** Computes square baked heightfield AO resolution matching `ao_bake::bake_resolution`. */
export function aoBakeResolution(limit: string | number, precision: number): number {
  const parsed = Number(limit)
  const validLimit = parsed === 2048 || parsed === 4096 || parsed === 8192 ? parsed : 4096
  const safePrecision = Number.isFinite(precision) ? Math.max(0.01, Math.min(1, precision)) : 0.1
  return Math.max(16, Math.min(256, Math.round((validLimit * safePrecision) / 4)))
}

export function AoRegionInspector({
  node,
  selectedLayer,
  activeStateId = "default",
  disabled = false,
  onPatchNode,
  onPatchLayer,
  onDelete,
}: AoRegionInspectorProps) {
  const [basicOpen, setBasicOpen] = useState(true)
  const props = node.props ?? {}
  const isStateOverride = activeStateId !== "default"

  const readVal = (key: string) =>
    isStateOverride && Object.prototype.hasOwnProperty.call(props, `state:${activeStateId}:${key}`)
      ? props[`state:${activeStateId}:${key}`]
      : props[key]

  const patchProps = (patch: Record<string, unknown>, label = "更新AO区域") => {
    const stamped = isStateOverride
      ? Object.fromEntries(
          Object.entries(patch).map(([k, v]) => [`state:${activeStateId}:${k}`, v]),
        )
      : patch
    onPatchNode(
      (prev) => ({
        ...prev,
        props: {
          ...prev.props,
          ...stamped,
        },
      }),
      label,
    )
  }

  const center = asVec3(readVal("center") ?? node.position, [0, 0, 0])
  const size = asVec3(readVal("size") ?? selectedLayer?.size, [100, 100, 100])
  const enabled = asBool(readVal("enabled") ?? readVal("enable"), true)
  const intensity = Math.max(0, Math.min(1, asNum(readVal("intensity"), 1)))
  const maxTextureLimit = String(readVal("maxTextureLimit") ?? "4096")
  const precision = Math.max(0.01, Math.min(1, asNum(readVal("precision"), 0.1)))
  const baked = Boolean(props.baked || props.lastBakedAt)
  const bakeRes = aoBakeResolution(maxTextureLimit, precision)
  const visible = node.visible !== false

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-testid="ao-region-inspector">
      <div className="flex items-center justify-between gap-1.5 border-b border-border bg-card px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Scan className="size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
          <span className="truncate text-xs font-medium text-foreground">{node.name || "AO区域"}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Badge variant="outline" className="h-4 px-1 font-mono text-[9px]">
            AO区域 | v4.7.14
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label={visible ? "隐藏AO区域" : "显示AO区域"}
            onClick={() =>
              onPatchNode((prev) => ({ ...prev, visible: prev.visible === false }))
            }
          >
            {visible ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5 text-muted-foreground" />}
          </Button>
          {onDelete && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label="删除AO区域"
              onClick={() => onDelete({ kind: "node", id: node.id })}
            >
              <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      <InspectorSection
        title="基础设置"
        open={basicOpen}
        onOpenChange={setBasicOpen}
        onReset={() => {
          const defaultName = defaultTwinPresetName(selectedLayer?.presetId) ?? "AO区域"
          patchProps(
            {
              center: [0, 0, 0],
              size: [100, 100, 100],
              enabled: true,
              enable: true,
              intensity: 1,
              maxTextureLimit: "4096",
              precision: 0.1,
              baked: false,
              lastBakedAt: undefined,
            },
            "重置AO区域基础设置",
          )
          onPatchNode((prev) => ({ ...prev, name: defaultName, position: [0, 0, 0], visible: true }))
          onPatchLayer?.({ name: defaultName, center: [0, 0, 0], size: [100, 100, 100], hidden: false })
        }}
      >
        <FieldGroup className="gap-2 px-2.5 py-2">
          <PropertyRow label="名称" htmlFor={`ao-name-${node.id}`} disabled={disabled}>
            <Input
              id={`ao-name-${node.id}`}
              value={node.name}
              disabled={disabled}
              className="h-6 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => {
                const name = e.target.value
                onPatchNode((prev) => ({ ...prev, name }), "重命名AO区域")
                onPatchLayer?.({ name })
              }}
            />
          </PropertyRow>

          <PropertyRow label="区域中心" disabled={disabled}>
            <div className="grid w-full grid-cols-3 gap-1">
              {(["X", "Y", "Z"] as const).map((axis, idx) => (
                <ValidatedNumberInput
                  key={axis}
                  id={`ao-center-${node.id}-${axis}`}
                  value={Number(center[idx].toFixed(2))}
                  min={-10000}
                  max={10000}
                  step={0.5}
                  prefix={axis}
                  ariaLabel={`区域中心 ${axis}`}
                  disabled={disabled}
                  onCommit={(v) => {
                    const nextCenter: TwinVector3 = [...center]
                    nextCenter[idx] = v
                    onPatchNode(
                      (prev) => ({
                        ...prev,
                        position: isStateOverride ? prev.position : nextCenter,
                        props: {
                          ...prev.props,
                          [isStateOverride ? `state:${activeStateId}:center` : "center"]:
                            nextCenter,
                        },
                      }),
                      "更新AO区域中心",
                    )
                    if (!isStateOverride) onPatchLayer?.({ center: nextCenter })
                  }}
                />
              ))}
            </div>
          </PropertyRow>

          <PropertyRow label="区域大小" disabled={disabled}>
            <div className="grid w-full grid-cols-3 gap-1">
              {(["X", "Y", "Z"] as const).map((axis, idx) => (
                <ValidatedNumberInput
                  key={axis}
                  id={`ao-size-${node.id}-${axis}`}
                  value={Number(size[idx].toFixed(2))}
                  min={0.1}
                  max={5000}
                  step={0.5}
                  prefix={axis}
                  ariaLabel={`区域大小 ${axis}`}
                  disabled={disabled}
                  onCommit={(v) => {
                    const nextSize: TwinVector3 = [...size]
                    nextSize[idx] = Math.max(0.1, v)
                    onPatchNode(
                      (prev) => ({
                        ...prev,
                        scale: [1, 1, 1],
                        props: {
                          ...prev.props,
                          [isStateOverride ? `state:${activeStateId}:size` : "size"]: nextSize,
                        },
                      }),
                      "更新AO区域大小",
                    )
                    if (!isStateOverride) onPatchLayer?.({ size: nextSize })
                  }}
                />
              ))}
            </div>
          </PropertyRow>

          <PropertyRow label="开启AO区域" htmlFor={`ao-enable-${node.id}`} disabled={disabled}>
            <Switch
              id={`ao-enable-${node.id}`}
              size="sm"
              checked={enabled}
              disabled={disabled}
              aria-label="开启AO区域"
              onCheckedChange={(checked) =>
                patchProps({ enabled: checked, enable: checked }, "切换AO区域开关")
              }
            />
          </PropertyRow>

          <PropertyRow label="AO强度" disabled={disabled}>
            <div className="flex w-full items-center gap-2">
              <Slider
                value={[intensity]}
                min={0}
                max={1}
                step={0.05}
                disabled={disabled}
                aria-label="AO强度"
                className="flex-1"
                onValueChange={([v]) => patchProps({ intensity: v })}
              />
              <div className="w-16 shrink-0">
                <ValidatedNumberInput
                  id={`ao-intensity-${node.id}`}
                  value={Number(intensity.toFixed(2))}
                  min={0}
                  max={1}
                  step={0.05}
                  disabled={disabled}
                  onCommit={(v) => patchProps({ intensity: v })}
                />
              </div>
            </div>
          </PropertyRow>

          <PropertyRow label="最大贴图限制" disabled={disabled}>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={maxTextureLimit}
              disabled={disabled}
              aria-label="最大贴图限制"
              onValueChange={(val) => {
                if (val) patchProps({ maxTextureLimit: val })
              }}
            >
              {(["2048", "4096", "8192"] as const).map((limit) => (
                <ToggleGroupItem key={limit} value={limit} className="h-6 px-2 text-[11px]">
                  {limit}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </PropertyRow>

          <PropertyRow label="精度" tooltip={SHANHAIBI_TOOLTIPS.aoPrecision} disabled={disabled}>
            <div className="flex w-full items-center gap-2">
              <Slider
                value={[precision]}
                min={0.01}
                max={1}
                step={0.01}
                disabled={disabled}
                aria-label="精度"
                className="flex-1"
                onValueChange={([v]) => patchProps({ precision: v })}
              />
              <div className="w-16 shrink-0">
                <ValidatedNumberInput
                  id={`ao-precision-${node.id}`}
                  value={Number(precision.toFixed(2))}
                  min={0.01}
                  max={1}
                  step={0.01}
                  disabled={disabled}
                  onCommit={(v) => patchProps({ precision: v })}
                />
              </div>
            </div>
          </PropertyRow>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-muted-foreground">
              {baked ? `已烘焙 (${bakeRes}×${bakeRes})` : "调整范围后点击烘焙生成 AO 贴图"}
            </span>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={disabled}
              onClick={() =>
                patchProps({ baked: true, lastBakedAt: Date.now() }, "烘焙AO区域")
              }
            >
              烘焙AO区域
            </Button>
          </div>
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}
