import { Network, Plus, Sparkles, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import {
  ColorPickerRow,
  InspectorSection,
  PropertyRow,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import {
  buildLodRadiusPropsPatch,
  parseLodRadiusLevels,
  readModelPathConfig,
} from "@/lib/twinModelAuthoring"
import { resetModelNodeSectionDefaults } from "@/lib/twinModelRoleRegistry"
import type { TwinSceneNode, TwinVector3 } from "@/lib/twinSceneTypes"

function asNum(val: unknown, fallback: number): number {
  const n = Number(val)
  return Number.isFinite(n) ? n : fallback
}

function asBool(val: unknown, fallback: boolean): boolean {
  return typeof val === "boolean" ? val : fallback
}

function asStr(val: unknown, fallback = ""): string {
  return typeof val === "string" ? val : fallback
}

/**
 * Shared `模型路径` (`model-path`) authoring controls reused across both
 * `库模型 -> 模型路径` and `植被笔刷 -> 模型路径`.
 */
export function ModelPathBasicControls({
  node,
  onPatchProps,
  disabled = false,
}: {
  node: TwinSceneNode
  onPatchProps: (patch: Record<string, unknown>, syncPath?: boolean) => void
  disabled?: boolean
}) {
  const pathCfg = readModelPathConfig(node)

  return (
    <>
      <PropertyRow label="是否闭合">
        <Switch
          checked={pathCfg.closed}
          disabled={disabled}
          aria-label="是否闭合"
          onCheckedChange={(checked) =>
            onPatchProps({ pathClosed: checked, closed: checked }, true)
          }
        />
      </PropertyRow>
      <PropertyRow label="偏移">
        <div className="grid grid-cols-3 gap-1">
          {(["X", "Y", "Z"] as const).map((axis, idx) => (
            <ValidatedNumberInput
              key={axis}
              id={`${node.id}-path-off-${axis}`}
              ariaLabel={`路径偏移 ${axis}`}
              prefix={axis}
              value={pathCfg.offset[idx]!}
              min={-1000}
              max={1000}
              step={0.5}
              disabled={disabled}
              onCommit={(v) => {
                const nextOff: TwinVector3 = [...pathCfg.offset] as TwinVector3
                nextOff[idx] = v
                onPatchProps({ pathOffset: nextOff, offset: nextOff }, true)
              }}
            />
          ))}
        </div>
      </PropertyRow>
      <PropertyRow label="直线">
        <Switch
          checked={pathCfg.lineType === "straight"}
          disabled={disabled}
          aria-label="直线"
          onCheckedChange={(checked) =>
            onPatchProps({ pathLineType: checked ? "straight" : "curve" }, true)
          }
        />
      </PropertyRow>
      <PropertyRow label="排列">
        <Select
          value={pathCfg.arrangeMode}
          disabled={disabled}
          onValueChange={(val) => {
            if (val === "count" || val === "spacing") {
              onPatchProps({ pathArrangeMode: val }, true)
            }
          }}
        >
          <SelectTrigger
            size="sm"
            aria-label="排列方式（数量/距离）"
            className="h-6 rounded-[2px] text-xs"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="count" className="text-xs">
              数量
            </SelectItem>
            <SelectItem value="spacing" className="text-xs">
              距离
            </SelectItem>
          </SelectContent>
        </Select>
      </PropertyRow>
      {pathCfg.arrangeMode === "count" ? (
        <PropertyRow label="数量">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <Slider
              value={[pathCfg.count]}
              min={1}
              max={100}
              step={1}
              disabled={disabled}
              className="min-w-0 flex-1"
              onValueChange={(v) => onPatchProps({ pathCount: v[0] ?? 10 }, true)}
            />
            <ValidatedNumberInput
              id={`${node.id}-path-count`}
              ariaLabel="数量"
              value={pathCfg.count}
              min={1}
              max={100}
              step={1}
              integer
              disabled={disabled}
              className="w-14 shrink-0"
              onCommit={(val) => onPatchProps({ pathCount: val }, true)}
            />
          </div>
        </PropertyRow>
      ) : (
        <PropertyRow label="距离">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <Slider
              value={[pathCfg.spacing]}
              min={0.01}
              max={100}
              step={0.1}
              disabled={disabled}
              className="min-w-0 flex-1"
              onValueChange={(v) => onPatchProps({ pathSpacing: v[0] ?? 10 }, true)}
            />
            <ValidatedNumberInput
              id={`${node.id}-path-spacing`}
              ariaLabel="距离"
              value={pathCfg.spacing}
              min={0.01}
              max={100}
              step={0.1}
              disabled={disabled}
              className="w-16 shrink-0"
              onCommit={(val) => onPatchProps({ pathSpacing: val }, true)}
            />
          </div>
        </PropertyRow>
      )}
      <PropertyRow label="随机间距">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Slider
            value={[pathCfg.randomSpacing]}
            min={0}
            max={1}
            step={0.05}
            disabled={disabled}
            className="min-w-0 flex-1"
            onValueChange={(v) => onPatchProps({ pathRandomSpacing: v[0] ?? 0 }, true)}
          />
          <ValidatedNumberInput
            id={`${node.id}-path-rand-spacing`}
            ariaLabel="随机间距"
            value={pathCfg.randomSpacing}
            min={0}
            max={1}
            step={0.05}
            disabled={disabled}
            className="w-14 shrink-0"
            onCommit={(val) => onPatchProps({ pathRandomSpacing: val }, true)}
          />
        </div>
      </PropertyRow>
      <PropertyRow label="沿路径方向">
        <Switch
          checked={pathCfg.followDirection ?? true}
          disabled={disabled}
          aria-label="沿路径方向"
          onCheckedChange={(checked) => onPatchProps({ pathFollowDirection: checked }, true)}
        />
      </PropertyRow>
      <PropertyRow label="方向">
        {(() => {
          const dirVec: TwinVector3 = pathCfg.directionVec3 ?? [0, pathCfg.directionDeg, 0]
          const yawDeg = dirVec[1] ?? pathCfg.directionDeg ?? 0
          return (
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <Slider
                  value={[yawDeg]}
                  min={-180}
                  max={180}
                  step={1}
                  disabled={disabled}
                  className="min-w-0 flex-1"
                  onValueChange={(v) => {
                    const nextYaw = v[0] ?? 0
                    const nextDir: TwinVector3 = [dirVec[0]!, nextYaw, dirVec[2]!]
                    onPatchProps(
                      {
                        pathDirectionVec3: nextDir,
                        pathDirectionDeg: nextYaw,
                      },
                      true,
                    )
                  }}
                />
                <ValidatedNumberInput
                  id={`${node.id}-path-dir-yaw`}
                  ariaLabel="方向角度"
                  value={yawDeg}
                  min={-180}
                  max={180}
                  step={1}
                  disabled={disabled}
                  className="w-14 shrink-0"
                  onCommit={(val) => {
                    const nextDir: TwinVector3 = [dirVec[0]!, val, dirVec[2]!]
                    onPatchProps(
                      {
                        pathDirectionVec3: nextDir,
                        pathDirectionDeg: val,
                      },
                      true,
                    )
                  }}
                />
              </div>
              <div className="grid grid-cols-3 gap-1">
                {(["X", "Y", "Z"] as const).map((axis, idx) => (
                  <ValidatedNumberInput
                    key={axis}
                    id={`${node.id}-path-dir-${axis}`}
                    ariaLabel={`方向 ${axis}`}
                    prefix={axis}
                    value={dirVec[idx]!}
                    min={-180}
                    max={180}
                    step={1}
                    disabled={disabled}
                    className="[&>[data-slot=input-group-addon]]:px-1 [&>[data-slot=input-group-addon]]:text-[10px] [&>input]:px-1 [&>input]:text-[11px]"
                    onCommit={(val) => {
                      const nextDir: TwinVector3 = [...dirVec] as TwinVector3
                      nextDir[idx] = val
                      onPatchProps(
                        {
                          pathDirectionVec3: nextDir,
                          pathDirectionDeg: nextDir[1],
                        },
                        true,
                      )
                    }}
                  />
                ))}
              </div>
            </div>
          )
        })()}
      </PropertyRow>
      <PropertyRow label="随机方向">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Slider
            value={[pathCfg.randomDirection ?? 0]}
            min={0}
            max={1}
            step={0.05}
            disabled={disabled}
            className="min-w-0 flex-1"
            onValueChange={(v) => onPatchProps({ pathRandomDirection: v[0] ?? 0 }, true)}
          />
          <ValidatedNumberInput
            id={`${node.id}-path-rand-dir`}
            ariaLabel="随机方向"
            value={pathCfg.randomDirection ?? 0}
            min={0}
            max={1}
            step={0.05}
            disabled={disabled}
            className="w-14 shrink-0"
            onCommit={(val) => onPatchProps({ pathRandomDirection: val }, true)}
          />
        </div>
      </PropertyRow>
      <PropertyRow label="随机缩放">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Slider
            value={[pathCfg.randomScale]}
            min={0}
            max={1}
            step={0.05}
            disabled={disabled}
            className="min-w-0 flex-1"
            onValueChange={(v) => onPatchProps({ pathRandomScale: v[0] ?? 0 }, true)}
          />
          <ValidatedNumberInput
            id={`${node.id}-path-rand-scale`}
            ariaLabel="随机缩放"
            value={pathCfg.randomScale}
            min={0}
            max={1}
            step={0.05}
            disabled={disabled}
            className="w-14 shrink-0"
            onCommit={(val) => onPatchProps({ pathRandomScale: val }, true)}
          />
        </div>
      </PropertyRow>
      <div className="flex items-center justify-between rounded-[2px] border border-border/60 bg-background/40 px-2 py-1 text-[11px]">
        <span className="text-muted-foreground">
          路径点: <strong className="font-mono text-foreground">{pathCfg.waypoints.length}</strong>
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={disabled}
          className="h-5 px-1.5 text-[11px]"
          onClick={() => {
            const last = pathCfg.waypoints[pathCfg.waypoints.length - 1]
            const nextPt: TwinVector3 = last ? [last[0] + 5, last[1], last[2]] : [0, 0, 0]
            onPatchProps({ points: [...pathCfg.waypoints, nextPt] }, true)
          }}
        >
          <Plus className="mr-0.5 size-3" aria-hidden="true" />
          添加路径点
        </Button>
      </div>
    </>
  )
}

/**
 * Shared `植被笔刷` (`tree-manager`) multi-level LOD, wind field, and quick brush/path controls.
 */
export function ModelVegetationBasicControls({
  node,
  onPatchProps,
  onCreateModelPath,
  onSprayVegetationCluster,
  disabled = false,
}: {
  node: TwinSceneNode
  onPatchProps: (patch: Record<string, unknown>) => void
  onCreateModelPath?: (parentId: string) => void
  onSprayVegetationCluster?: (brushNodeId: string) => void
  disabled?: boolean
}) {
  const props = node.props ?? {}
  const lodLevels = parseLodRadiusLevels(props)
  const paintActive = Boolean(props.paintActive)
  const swayFreq = asNum(props["tree-sway-frequency"] ?? props.swayFrequency, 1)
  const standaloneWind = asBool(
    props["tree-standalone-wind-control"] ?? props.standaloneWind,
    false,
  )
  const windSpeed = asNum(props["tree-wind-speed"] ?? props.windSpeed, 25)
  const windDir = asNum(props["tree-wind-direction"] ?? props.windDirectionDeg, 0)
  const exceedCulled = asBool(props["exceed-culled"] ?? props.exceedCulled, false)

  return (
    <>
      <div className="grid grid-cols-2 gap-1.5 py-0.5">
        <Button
          type="button"
          size="sm"
          variant={paintActive ? "default" : "outline"}
          disabled={disabled}
          className="h-6 rounded-[2px] text-[11px]"
          onClick={() =>
            onPatchProps({
              paintActive: !paintActive,
              vegetationToolMode: props.vegetationToolMode ?? "brush",
            })
          }
        >
          <Sparkles className="mr-1 size-3" aria-hidden="true" />
          {paintActive ? "停止绘制植被" : "绘制植被"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled}
          className="h-6 rounded-[2px] text-[11px]"
          onClick={() => {
            if (onSprayVegetationCluster) {
              onSprayVegetationCluster(node.id)
            } else {
              const prevInst = Array.isArray(props.instances)
                ? (props.instances as Array<Record<string, unknown>>)
                : []
              const modelUrl = asStr(props.modelUrl ?? props.gltfUrl)
              const added = [0, 1, 2, 3, 4].map((k) => {
                const angle = (k / 5) * Math.PI * 2
                const rad = 2 + (k % 3) * 1.5
                return {
                  position: [
                    Number((Math.cos(angle) * rad).toFixed(2)),
                    0,
                    Number((Math.sin(angle) * rad).toFixed(2)),
                  ],
                  rotationYDeg: k * 72,
                  scale: Number((0.9 + (k % 3) * 0.15).toFixed(2)),
                  modelUrl,
                }
              })
              onPatchProps({ instances: [...prevInst, ...added] })
            }
          }}
        >
          喷洒植被簇
        </Button>
      </div>

      <div className="flex flex-col gap-1 rounded-[2px] border border-border/60 bg-background/40 p-2">
        <div className="flex items-center justify-between">
          <span className="text-xs text-muted-foreground">LOD距离</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled || lodLevels.length >= 4}
            title="增加 LOD 层级"
            aria-label="添加LOD层级"
            onClick={() => {
              const last = lodLevels[lodLevels.length - 1] ?? 5000
              const next = [...lodLevels, Math.round(last + 1)]
              onPatchProps(buildLodRadiusPropsPatch(next))
            }}
          >
            <Plus className="size-3" aria-hidden="true" />
          </Button>
        </div>
        {lodLevels.map((threshold, idx) => {
          const lowBound = idx === 0 ? 0 : lodLevels[idx - 1]!
          return (
            <div key={idx} className="flex items-center gap-1 text-[11px]">
              <span className="w-9 shrink-0 font-mono text-muted-foreground">Lod{idx}</span>
              <span className="w-11 shrink-0 rounded-[2px] bg-muted/40 px-1 py-0.5 text-center font-mono text-[10px] text-muted-foreground">
                {lowBound}
              </span>
              <span className="text-muted-foreground">~</span>
              <ValidatedNumberInput
                id={`${node.id}-lod-${idx}`}
                ariaLabel={`LOD距离 Lod${idx}`}
                value={threshold}
                min={lowBound + 1}
                max={100000}
                step={10}
                disabled={disabled}
                className="min-w-0 flex-1"
                onCommit={(val) => {
                  const next = [...lodLevels]
                  next[idx] = val
                  onPatchProps(buildLodRadiusPropsPatch(next))
                }}
              />
              {lodLevels.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={disabled}
                  aria-label={`删除 Lod${idx}`}
                  onClick={() => {
                    const next = lodLevels.filter((_, i) => i !== idx)
                    onPatchProps(buildLodRadiusPropsPatch(next))
                  }}
                >
                  <Trash2 className="size-3 text-muted-foreground" aria-hidden="true" />
                </Button>
              )}
            </div>
          )
        })}
        <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
          <span className="w-9 shrink-0 font-mono">Lod{lodLevels.length}</span>
          <span className="w-11 shrink-0 rounded-[2px] bg-muted/40 px-1 py-0.5 text-center font-mono text-[10px]">
            {lodLevels[lodLevels.length - 1] ?? 5000}
          </span>
          <span>~</span>
          <span className="flex-1 rounded-[2px] bg-muted/30 px-1.5 py-0.5 font-mono text-[10px]">
            ∞
          </span>
        </div>
      </div>

      <PropertyRow label="远离后剔除">
        <Switch
          checked={exceedCulled}
          disabled={disabled}
          aria-label="远离后剔除"
          onCheckedChange={(checked) =>
            onPatchProps({ "exceed-culled": checked, exceedCulled: checked })
          }
        />
      </PropertyRow>

      <PropertyRow label="摆动频率">
        <div className="flex w-full min-w-0 flex-1 items-center gap-2">
          <Slider
            value={[swayFreq]}
            min={0}
            max={10}
            step={0.1}
            disabled={disabled}
            className="min-w-0 flex-1"
            onValueChange={(v) =>
              onPatchProps({
                "tree-sway-frequency": v[0] ?? 1,
                swayFrequency: v[0] ?? 1,
              })
            }
          />
          <ValidatedNumberInput
            id={`${node.id}-sway-freq`}
            ariaLabel="摆动频率"
            value={swayFreq}
            min={0}
            max={10}
            step={0.1}
            disabled={disabled}
            className="w-14 shrink-0"
            onCommit={(val) =>
              onPatchProps({ "tree-sway-frequency": val, swayFrequency: val })
            }
          />
        </div>
      </PropertyRow>

      <PropertyRow label="使用独立风场">
        <Switch
          checked={standaloneWind}
          disabled={disabled}
          aria-label="使用独立风场"
          onCheckedChange={(checked) =>
            onPatchProps({
              "tree-standalone-wind-control": checked,
              standaloneWind: checked,
            })
          }
        />
      </PropertyRow>

      {standaloneWind && (
        <>
          <PropertyRow label="植被风速">
            <div className="flex w-full min-w-0 flex-1 items-center gap-2">
              <Slider
                value={[windSpeed]}
                min={0}
                max={500}
                step={1}
                disabled={disabled}
                className="min-w-0 flex-1"
                onValueChange={(v) =>
                  onPatchProps({
                    "tree-wind-speed": v[0] ?? 25,
                    windSpeed: v[0] ?? 25,
                  })
                }
              />
              <ValidatedNumberInput
                id={`${node.id}-wind-speed`}
                ariaLabel="植被风速"
                value={windSpeed}
                min={0}
                max={500}
                step={1}
                suffix="km/h"
                disabled={disabled}
                className="w-20 shrink-0"
                onCommit={(val) => onPatchProps({ "tree-wind-speed": val, windSpeed: val })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="植被风向">
            <div className="flex w-full min-w-0 flex-1 items-center gap-2">
              <Slider
                value={[windDir]}
                min={0}
                max={360}
                step={1}
                disabled={disabled}
                className="min-w-0 flex-1"
                onValueChange={(v) =>
                  onPatchProps({
                    "tree-wind-direction": v[0] ?? 0,
                    windDirectionDeg: v[0] ?? 0,
                  })
                }
              />
              <ValidatedNumberInput
                id={`${node.id}-wind-dir`}
                ariaLabel="植被风向"
                value={windDir}
                min={0}
                max={360}
                step={1}
                suffix="°"
                disabled={disabled}
                className="w-16 shrink-0"
                onCommit={(val) =>
                  onPatchProps({ "tree-wind-direction": val, windDirectionDeg: val })
                }
              />
            </div>
          </PropertyRow>
        </>
      )}

      {onCreateModelPath && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          className="mt-0.5 h-6 w-full rounded-[2px] text-[11px]"
          onClick={() => onCreateModelPath(node.id)}
        >
          <Network className="mr-1 size-3" aria-hidden="true" />
          添加植被路径
        </Button>
      )}
    </>
  )
}

/**
 * Shared 1:1 `差异化` (7 noise-driven foliage color differentiation fields) collapsible section
 * for `植被笔刷` (`tree-manager`).
 */
export function ModelVegetationDiffSection({
  node,
  open,
  onOpenChange,
  onPatchNode,
  disabled = false,
}: {
  node: TwinSceneNode
  open: boolean
  onOpenChange: (open: boolean) => void
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode) => void
  disabled?: boolean
}) {
  const props = node.props ?? {}
  const diffEnabled = asBool(props["tree-differentiation"], true)
  const mainFreq = asNum(props["main-freq"], 0.012)
  const moistureStrength = asNum(props["moisture-strength"], 0.15)
  const warmStrength = asNum(props["warm-strength"], 0.18)
  const elevationStrength = asNum(props["elevation-strength"], 0.07)
  const detailAmount = asNum(props["detail-amount"], 0.08)
  const patchProps = (patch: Record<string, unknown>) =>
    onPatchNode((prev) => ({ ...prev, props: { ...prev.props, ...patch } }))

  return (
    <InspectorSection
      title="差异化"
      open={open}
      onOpenChange={onOpenChange}
      menuDisabled={disabled}
      onReset={() => {
        onOpenChange(true)
        onPatchNode((prev) => resetModelNodeSectionDefaults(prev, "differentiation"))
      }}
      switchControl={{
        checked: diffEnabled,
        disabled,
        ariaLabel: "启用差异化",
        onCheckedChange: (checked) => {
          onOpenChange(checked)
          patchProps({ "tree-differentiation": checked })
        },
      }}
    >
      {diffEnabled && (
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="主噪声频率">
            <div className="flex w-full min-w-0 flex-1 items-center gap-2">
              <Slider
                value={[mainFreq]}
                min={0.001}
                max={0.1}
                step={0.001}
                disabled={disabled}
                className="min-w-0 flex-1"
                onValueChange={(v) => patchProps({ "main-freq": v[0] ?? 0.012 })}
              />
              <ValidatedNumberInput
                id={`${node.id}-diff-main-freq`}
                ariaLabel="主噪声频率"
                value={mainFreq}
                min={0.001}
                max={0.1}
                step={0.001}
                disabled={disabled}
                className="w-16 shrink-0"
                onCommit={(val) => patchProps({ "main-freq": val })}
              />
            </div>
          </PropertyRow>
          <ColorPickerRow
            id={`${node.id}-diff-color-a`}
            label="区间起始色"
            value={asStr(props["interval-color-A"], "#ffffff")}
            fallbackHex="#FFFFFF"
            disabled={disabled}
            onChange={(hex) => patchProps({ "interval-color-A": hex })}
          />
          <ColorPickerRow
            id={`${node.id}-diff-color-b`}
            label="区间结束色"
            value={asStr(props["interval-color-B"], "#ffffff")}
            fallbackHex="#FFFFFF"
            disabled={disabled}
            onChange={(hex) => patchProps({ "interval-color-B": hex })}
          />
          <PropertyRow label="湿润强度">
            <div className="flex w-full min-w-0 flex-1 items-center gap-2">
              <Slider
                value={[moistureStrength]}
                min={0}
                max={3}
                step={0.01}
                disabled={disabled}
                className="min-w-0 flex-1"
                onValueChange={(v) => patchProps({ "moisture-strength": v[0] ?? 0.15 })}
              />
              <ValidatedNumberInput
                id={`${node.id}-diff-moisture`}
                ariaLabel="湿润强度"
                value={moistureStrength}
                min={0}
                max={3}
                step={0.01}
                disabled={disabled}
                className="w-14 shrink-0"
                onCommit={(val) => patchProps({ "moisture-strength": val })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="暖向强度">
            <div className="flex w-full min-w-0 flex-1 items-center gap-2">
              <Slider
                value={[warmStrength]}
                min={0}
                max={3}
                step={0.01}
                disabled={disabled}
                className="min-w-0 flex-1"
                onValueChange={(v) => patchProps({ "warm-strength": v[0] ?? 0.18 })}
              />
              <ValidatedNumberInput
                id={`${node.id}-diff-warm`}
                ariaLabel="暖向强度"
                value={warmStrength}
                min={0}
                max={3}
                step={0.01}
                disabled={disabled}
                className="w-14 shrink-0"
                onCommit={(val) => patchProps({ "warm-strength": val })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="海拔冷调强度">
            <div className="flex w-full min-w-0 flex-1 items-center gap-2">
              <Slider
                value={[elevationStrength]}
                min={0}
                max={3}
                step={0.01}
                disabled={disabled}
                className="min-w-0 flex-1"
                onValueChange={(v) => patchProps({ "elevation-strength": v[0] ?? 0.07 })}
              />
              <ValidatedNumberInput
                id={`${node.id}-diff-elev`}
                ariaLabel="海拔冷调强度"
                value={elevationStrength}
                min={0}
                max={3}
                step={0.01}
                disabled={disabled}
                className="w-14 shrink-0"
                onCommit={(val) => patchProps({ "elevation-strength": val })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="局部噪声频率">
            <div className="flex w-full min-w-0 flex-1 items-center gap-2">
              <Slider
                value={[detailAmount]}
                min={0}
                max={1}
                step={0.01}
                disabled={disabled}
                className="min-w-0 flex-1"
                onValueChange={(v) => patchProps({ "detail-amount": v[0] ?? 0.08 })}
              />
              <ValidatedNumberInput
                id={`${node.id}-diff-detail`}
                ariaLabel="局部噪声频率"
                value={detailAmount}
                min={0}
                max={1}
                step={0.01}
                disabled={disabled}
                className="w-14 shrink-0"
                onCommit={(val) => patchProps({ "detail-amount": val })}
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      )}
    </InspectorSection>
  )
}
