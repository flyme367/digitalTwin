import { useRef, useState } from "react"
import { Eye, EyeOff, Lock, LockOpen, Palette, Trash2, Upload, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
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
  FieldGroup,
  InspectorSection,
  MAX_COORDINATE,
  MIN_POSITIVE_F32,
  PropertyRow,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import type { EditableLayer, TwinSelectedTarget } from "@/lib/editorTypes"
import { IMAGE_UPLOAD_ACCEPT, uploadImageAsDataUrl } from "@/lib/imageUpload"
import { defaultTwinPresetName } from "@/lib/presetDefaults"
import { isPlottingNode } from "@/lib/twinPlottingAuthoring"
import {
  isInternalTwinMetaNodeId,
  type TwinMaterialDef,
  type TwinSceneDocument,
  type TwinSceneNode,
  type TwinVector3,
} from "@/lib/twinSceneTypes"

export interface DecalInspectorProps {
  scene: TwinSceneDocument
  node: TwinSceneNode
  linkedMaterial?: TwinMaterialDef
  selectedLayer?: EditableLayer
  activeStateId?: string
  disabled?: boolean
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode, label?: string) => void
  onPatchMaterial?: (updater: (prev: TwinMaterialDef) => TwinMaterialDef) => void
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

function isEligibleDecalFollowTarget(candidate: TwinSceneNode, selfId: string): boolean {
  if (candidate.id === selfId || isInternalTwinMetaNodeId(candidate.id)) return false
  if (candidate.props?.isBuiltinGroup === true || typeof candidate.props?.folderRole === "string") {
    return false
  }
  const pieceType = candidate.props?.kitPieceType
  if (
    pieceType === "decal" ||
    pieceType === "ao-region" ||
    pieceType === "walk-patrol" ||
    pieceType === "physics-constraint" ||
    pieceType === "pbr-material-proxy" ||
    pieceType === "terrain-material-layer" ||
    pieceType === "water-producer"
  ) {
    return false
  }
  if (isPlottingNode(candidate)) return false
  return (
    candidate.kind === "gltfModel" ||
    candidate.kind === "primitive" ||
    candidate.kind === "instancedMesh" ||
    candidate.kind === "terrain" ||
    candidate.kind === "gisTerrain" ||
    candidate.kind === "tiles3d"
  )
}

export function DecalInspector({
  scene,
  node,
  linkedMaterial,
  selectedLayer,
  activeStateId = "default",
  disabled = false,
  onPatchNode,
  onPatchMaterial,
  onPatchLayer,
  onDelete,
}: DecalInspectorProps) {
  const [transformOpen, setTransformOpen] = useState(true)
  const [basicOpen, setBasicOpen] = useState(true)
  const [lockScaleRatio, setLockScaleRatio] = useState(false)
  const albedoFileRef = useRef<HTMLInputElement | null>(null)
  const normalFileRef = useRef<HTMLInputElement | null>(null)

  const props = node.props ?? {}
  const isStateOverride = activeStateId !== "default"

  const readVal = (key: string) =>
    isStateOverride && Object.prototype.hasOwnProperty.call(props, `state:${activeStateId}:${key}`)
      ? props[`state:${activeStateId}:${key}`]
      : props[key]

  const patchProps = (patch: Record<string, unknown>, label = "更新贴花") => {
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

  const position = asVec3(node.position ?? selectedLayer?.center, [0, 0.03, 0])
  const rotationDeg = asVec3(node.rotationDeg, [0, 0, 0])
  const scale = asVec3(node.scale, [1, 1, 1])
  const visible = node.visible !== false
  const targetMeshId =
    typeof readVal("targetMeshId") === "string" ? (readVal("targetMeshId") as string) : ""
  const decalTextureUrl =
    typeof readVal("decalTextureUrl") === "string"
      ? (readVal("decalTextureUrl") as string)
      : (linkedMaterial?.pbr?.albedoTextureUrl ?? "")
  const decalNormalTextureUrl =
    typeof readVal("decalNormalTextureUrl") === "string"
      ? (readVal("decalNormalTextureUrl") as string)
      : (linkedMaterial?.pbr?.normalTextureUrl ?? "")
  const decalOpacity = Math.max(
    0,
    Math.min(
      100,
      Math.round(
        asNum(
          readVal("decalOpacity"),
          (node.opacity ?? linkedMaterial?.pbr?.alpha ?? 1) * 100,
        ),
      ),
    ),
  )
  const showSideStretch = asBool(readVal("showSideStretch"), true)
  const helperColor =
    typeof readVal("helperColor") === "string" && (readVal("helperColor") as string).trim()
      ? (readVal("helperColor") as string)
      : "#ffee00"

  const followCandidates = (scene.nodes ?? []).filter((candidate) =>
    isEligibleDecalFollowTarget(candidate, node.id),
  )

  const updatePositionAxis = (axis: 0 | 1 | 2, nextVal: number) => {
    const nextPos: TwinVector3 = [...position]
    nextPos[axis] = nextVal
    onPatchNode((prev) => ({ ...prev, position: nextPos }), "更新贴花位置")
    onPatchLayer?.({ center: nextPos })
  }

  const updateRotationAxis = (axis: 0 | 1 | 2, nextVal: number) => {
    const nextRot: TwinVector3 = [...rotationDeg]
    nextRot[axis] = nextVal
    onPatchNode((prev) => ({ ...prev, rotationDeg: nextRot }), "更新贴花旋转")
    if (axis === 1) {
      onPatchLayer?.({ rotation: nextVal })
    }
  }

  const updateScaleAxis = (axis: 0 | 1 | 2, nextVal: number) => {
    const clamped = Math.max(0.01, nextVal)
    let nextScale: TwinVector3 = [...scale]
    if (lockScaleRatio) {
      const base = Math.max(0.0001, Math.abs(scale[axis]))
      const ratio = clamped / base
      nextScale = [
        Number(Math.max(0.01, scale[0] * ratio).toFixed(3)),
        Number(Math.max(0.01, scale[1] * ratio).toFixed(3)),
        Number(Math.max(0.01, scale[2] * ratio).toFixed(3)),
      ]
      nextScale[axis] = clamped
    } else {
      nextScale[axis] = clamped
    }
    onPatchNode((prev) => ({ ...prev, scale: nextScale }), "更新贴花缩放")
    onPatchLayer?.({
      size: [
        Math.max(MIN_POSITIVE_F32, 3 * nextScale[0]),
        Math.max(MIN_POSITIVE_F32, 0.05 * nextScale[1]),
        Math.max(MIN_POSITIVE_F32, 3 * nextScale[2]),
      ],
    })
  }

  const updateDecalTexture = (nextUrl: string) => {
    patchProps({ decalTextureUrl: nextUrl }, "更新贴花贴图")
    onPatchMaterial?.((mat) => ({
      ...mat,
      pbr: {
        ...mat.pbr,
        albedoTextureUrl: nextUrl,
        albedoAlphaChannel: true,
        transparencyMode: "alphaBlend",
      },
    }))
  }

  const updateDecalNormalTexture = (nextUrl: string) => {
    patchProps({ decalNormalTextureUrl: nextUrl }, "更新贴花法线贴图")
    onPatchMaterial?.((mat) => ({
      ...mat,
      pbr: {
        ...mat.pbr,
        normalTextureUrl: nextUrl,
      },
    }))
  }

  const updateDecalOpacity = (nextPct: number) => {
    const clampedPct = Math.max(0, Math.min(100, Math.round(nextPct)))
    const alpha = Number((clampedPct / 100).toFixed(4))
    onPatchNode(
      (prev) => ({
        ...prev,
        opacity: alpha,
        props: {
          ...prev.props,
          ...(isStateOverride
            ? { [`state:${activeStateId}:decalOpacity`]: clampedPct }
            : { decalOpacity: clampedPct }),
        },
      }),
      "更新贴花不透明度",
    )
    onPatchLayer?.({ opacity: alpha })
    onPatchMaterial?.((mat) => ({
      ...mat,
      pbr: {
        ...mat.pbr,
        alpha,
        transparencyMode: "alphaBlend",
      },
    }))
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-testid="decal-inspector">
      <div className="flex items-center justify-between gap-1.5 border-b border-border bg-card px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <Palette className="size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
          <span className="truncate text-xs font-medium text-foreground">{node.name || "贴花"}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Badge variant="outline" className="h-4 px-1 font-mono text-[9px]">
            贴花 | v4.7.14
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label={visible ? "隐藏贴花" : "显示贴花"}
            onClick={() => {
              const nextVis = !visible
              onPatchNode((prev) => ({ ...prev, visible: nextVis }), "切换贴花显示")
              onPatchLayer?.({ hidden: !nextVis })
            }}
          >
            {visible ? (
              <Eye className="size-3.5 text-muted-foreground" aria-hidden="true" />
            ) : (
              <EyeOff className="size-3.5 text-muted-foreground" aria-hidden="true" />
            )}
          </Button>
          {onDelete && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label="删除贴花"
              onClick={() => onDelete({ kind: "node", id: node.id })}
            >
              <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      <InspectorSection
        title="变换"
        open={transformOpen}
        onOpenChange={setTransformOpen}
        onReset={() => {
          onPatchNode(
            (prev) => ({
              ...prev,
              position: [0, 0, 0],
              rotationDeg: [0, 0, 0],
              scale: [1, 1, 1],
            }),
            "重置贴花变换",
          )
          onPatchLayer?.({ center: [0, 0, 0], rotation: 0, size: [3, 0.05, 3] })
        }}
      >
        <FieldGroup className="gap-1.5">
          <PropertyRow label="位置">
            <div className="grid grid-cols-3 gap-1">
              {(["X", "Y", "Z"] as const).map((axisLabel, idx) => (
                <ValidatedNumberInput
                  key={axisLabel}
                  id={`decal-pos-${axisLabel}-${node.id}`}
                  ariaLabel={`贴花位置 ${axisLabel}`}
                  prefix={axisLabel}
                  value={position[idx as 0 | 1 | 2]}
                  min={-MAX_COORDINATE}
                  max={MAX_COORDINATE}
                  step={0.1}
                  disabled={disabled}
                  onCommit={(v) => updatePositionAxis(idx as 0 | 1 | 2, v)}
                />
              ))}
            </div>
          </PropertyRow>

          <PropertyRow label="旋转">
            <div className="grid grid-cols-3 gap-1">
              {(["X", "Y", "Z"] as const).map((axisLabel, idx) => (
                <ValidatedNumberInput
                  key={axisLabel}
                  id={`decal-rot-${axisLabel}-${node.id}`}
                  ariaLabel={`贴花旋转 ${axisLabel}`}
                  prefix={axisLabel}
                  value={rotationDeg[idx as 0 | 1 | 2]}
                  min={-360}
                  max={360}
                  step={1}
                  disabled={disabled}
                  onCommit={(v) => updateRotationAxis(idx as 0 | 1 | 2, v)}
                />
              ))}
            </div>
          </PropertyRow>

          <PropertyRow label="缩放">
            <div className="flex items-center gap-1">
              <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
                {(["X", "Y", "Z"] as const).map((axisLabel, idx) => (
                  <ValidatedNumberInput
                    key={axisLabel}
                    id={`decal-scale-${axisLabel}-${node.id}`}
                    ariaLabel={`贴花缩放 ${axisLabel}`}
                    prefix={axisLabel}
                    value={scale[idx as 0 | 1 | 2]}
                    min={0.01}
                    max={MAX_COORDINATE}
                    step={0.1}
                    disabled={disabled}
                    onCommit={(v) => updateScaleAxis(idx as 0 | 1 | 2, v)}
                  />
                ))}
              </div>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label={lockScaleRatio ? "解除等比缩放" : "锁定等比缩放"}
                aria-pressed={lockScaleRatio}
                title={lockScaleRatio ? "已锁定等比缩放" : "点击锁定等比缩放"}
                onClick={() => setLockScaleRatio((v) => !v)}
                className="size-5 shrink-0"
              >
                {lockScaleRatio ? (
                  <Lock className="size-3 text-amber-400" aria-hidden="true" />
                ) : (
                  <LockOpen className="size-3 text-muted-foreground" aria-hidden="true" />
                )}
              </Button>
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <InspectorSection
        title="基础设置"
        open={basicOpen}
        onOpenChange={setBasicOpen}
        onReset={() => {
          const defaultName = defaultTwinPresetName(selectedLayer?.presetId)
          onPatchNode(
            (prev) => ({
              ...prev,
              ...(defaultName ? { name: defaultName } : {}),
              visible: true,
              opacity: 1,
              props: {
                ...prev.props,
                decalOpacity: 100,
                targetMeshId: "",
                decalTextureUrl: "",
                decalNormalTextureUrl: "",
                showSideStretch: true,
                helperColor: "#ffee00",
              },
            }),
            "重置贴花基础设置",
          )
          onPatchLayer?.({
            hidden: false,
            opacity: 1,
            ...(defaultName ? { name: defaultName } : {}),
          })
          onPatchMaterial?.((mat) => ({
            ...mat,
            pbr: {
              ...mat.pbr,
              alpha: 1,
            },
          }))
        }}
      >
        <FieldGroup className="gap-1.5">
          <PropertyRow label="组件名称">
            <Input
              aria-label="贴花组件名称"
              value={node.name}
              disabled={disabled}
              className="h-6 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => {
                const nextName = e.target.value
                onPatchNode((prev) => ({ ...prev, name: nextName }), "重命名贴花")
                onPatchLayer?.({ name: nextName })
              }}
            />
          </PropertyRow>

          <PropertyRow label="是否显示">
            <div className="flex justify-end">
              <Switch
                aria-label="是否显示贴花"
                checked={visible}
                disabled={disabled}
                onCheckedChange={(checked) => {
                  onPatchNode((prev) => ({ ...prev, visible: checked }), "切换贴花显示")
                  onPatchLayer?.({ hidden: !checked })
                }}
              />
            </div>
          </PropertyRow>

          <PropertyRow label="跟随物体">
            <Select
              value={targetMeshId || "__none__"}
              disabled={disabled}
              onValueChange={(val) => {
                const nextTargetId = val === "__none__" ? "" : val
                if (nextTargetId === targetMeshId) return
                onPatchNode(
                  (prev) => ({
                    ...prev,
                    position: [0, 0, 0],
                    rotationDeg: [0, 0, 0],
                    scale: [1, 1, 1],
                    props: {
                      ...prev.props,
                      targetMeshId: nextTargetId,
                    },
                  }),
                  "切换贴花跟随物体",
                )
                onPatchLayer?.({
                  center: [0, 0, 0],
                  rotation: 0,
                  size: [3, 0.05, 3],
                })
              }}
            >
              <SelectTrigger
                size="sm"
                aria-label="跟随物体"
                className="h-6 w-full rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue placeholder="无" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__" className="text-xs">
                  无
                </SelectItem>
                {followCandidates.map((cand) => (
                  <SelectItem key={cand.id} value={cand.id} className="text-xs">
                    {cand.name || cand.id}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </PropertyRow>

          <PropertyRow label="贴花贴图">
            <div className="flex items-center gap-1">
              <Input
                aria-label="贴花贴图"
                value={decalTextureUrl}
                placeholder="输入或上传贴花贴图"
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateDecalTexture(e.target.value)}
              />
              <input
                ref={albedoFileRef}
                type="file"
                accept={IMAGE_UPLOAD_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ""
                  if (!file) return
                  void uploadImageAsDataUrl(file).then((uploaded) => {
                    if (uploaded?.dataUrl) updateDecalTexture(uploaded.dataUrl)
                  })
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                disabled={disabled}
                aria-label="上传贴花贴图"
                title="上传贴花贴图"
                onClick={() => albedoFileRef.current?.click()}
                className="size-6 shrink-0 rounded-[2px]"
              >
                <Upload className="size-3" aria-hidden="true" />
              </Button>
              {decalTextureUrl && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={disabled}
                  aria-label="清空贴花贴图"
                  onClick={() => updateDecalTexture("")}
                  className="size-6 shrink-0 rounded-[2px]"
                >
                  <X className="size-3" aria-hidden="true" />
                </Button>
              )}
            </div>
          </PropertyRow>

          <PropertyRow label="法线贴图">
            <div className="flex items-center gap-1">
              <Input
                aria-label="法线贴图"
                value={decalNormalTextureUrl}
                placeholder="输入或上传法线贴图"
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => updateDecalNormalTexture(e.target.value)}
              />
              <input
                ref={normalFileRef}
                type="file"
                accept={IMAGE_UPLOAD_ACCEPT}
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ""
                  if (!file) return
                  void uploadImageAsDataUrl(file).then((uploaded) => {
                    if (uploaded?.dataUrl) updateDecalNormalTexture(uploaded.dataUrl)
                  })
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                disabled={disabled}
                aria-label="上传法线贴图"
                title="上传法线贴图"
                onClick={() => normalFileRef.current?.click()}
                className="size-6 shrink-0 rounded-[2px]"
              >
                <Upload className="size-3" aria-hidden="true" />
              </Button>
              {decalNormalTextureUrl && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={disabled}
                  aria-label="清空法线贴图"
                  onClick={() => updateDecalNormalTexture("")}
                  className="size-6 shrink-0 rounded-[2px]"
                >
                  <X className="size-3" aria-hidden="true" />
                </Button>
              )}
            </div>
          </PropertyRow>

          <PropertyRow label="贴花不透明度">
            <div className="flex items-center gap-2">
              <Slider
                aria-label="贴花不透明度滑块"
                min={0}
                max={100}
                step={1}
                disabled={disabled}
                value={[decalOpacity]}
                onValueChange={([v]) => {
                  if (typeof v === "number") updateDecalOpacity(v)
                }}
                className="flex-1"
              />
              <ValidatedNumberInput
                id={`decal-opacity-${node.id}`}
                ariaLabel="贴花不透明度"
                value={decalOpacity}
                min={0}
                max={100}
                step={1}
                disabled={disabled}
                className="w-16"
                onCommit={(v) => updateDecalOpacity(v)}
              />
            </div>
          </PropertyRow>

          <PropertyRow label="显示侧边拉伸">
            <div className="flex justify-end">
              <Switch
                aria-label="显示侧边拉伸"
                checked={showSideStretch}
                disabled={disabled}
                onCheckedChange={(checked) =>
                  patchProps({ showSideStretch: checked }, "切换侧边拉伸")
                }
              />
            </div>
          </PropertyRow>

          <ColorPickerRow
            id={`decal-helper-color-${node.id}`}
            label="辅助线颜色"
            value={helperColor}
            fallbackHex="#ffee00"
            disabled={disabled}
            onChange={(hex) => patchProps({ helperColor: hex }, "更新贴花辅助线颜色")}
          />
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}
