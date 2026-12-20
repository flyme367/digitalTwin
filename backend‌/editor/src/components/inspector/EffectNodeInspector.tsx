import { useRef, useState } from "react"
import {
  Camera,
  Copy,
  Crosshair,
  Eraser,
  Flame,
  ImagePlus,
  Layers,
  LayoutGrid,
  LayoutList,
  Link,
  Link2,
  Plus,
  Repeat,
  Sparkles,
  Trash2,
} from "lucide-react"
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
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import {
  ColorPickerRow,
  FieldGroup,
  InspectorSection,
  PropertyRow,
  SHANHAIBI_TOOLTIPS,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import type { EditableLayer, TwinSelectedTarget } from "@/lib/editorTypes"
import { IMAGE_UPLOAD_ACCEPT, uploadImageAsDataUrl } from "@/lib/imageUpload"
import {
  applyConstraintBodyAChange,
  createDefaultParticleBody,
  detectWalkAnimationClips,
  formatColorStep,
  formatRangeStep,
  getPhysicsCandidateNodes,
  isMeshTreeChoice,
  isNodeKc,
  parseColorStep,
  parseRangeStep,
  readCarouselGroupsFromProps,
  readParticleBodiesFromProps,
  resolveDirectT8Children,
  syncPathAnimationFramesOnWaypointsChange,
  writeCarouselGroupsToProps,
  writeParticleBodiesToProps,
  type ParticleBodyConfig,
} from "@/lib/twinFxSceneAuthoring"
import type {
  TwinCameraDef,
  TwinCameraPose,
  TwinSceneDocument,
  TwinSceneNode,
  TwinVector2,
  TwinVector3,
} from "@/lib/twinSceneTypes"

export interface EffectNodeInspectorProps {
  node: TwinSceneNode
  allNodes: TwinSceneNode[]
  originPresets?: { name: string }[]
  cameras?: TwinCameraDef[]
  activeCameraPose?: TwinCameraPose
  selectedLayer?: EditableLayer
  activeStateId?: string
  disabled?: boolean
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode, label?: string) => void
  onPatchLayer?: (patch: Partial<Omit<EditableLayer, "id">>) => void
  onDelete?: (target: TwinSelectedTarget) => void
  onSelectTarget?: (target: TwinSelectedTarget) => void
  onUpdateScene?: (updater: (prev: TwinSceneDocument) => TwinSceneDocument, label?: string) => void
  onStartParticleAuthoring?: (managerId: string, managerName: string) => void
  onStartPathAuthoring?: (node: TwinSceneNode) => void
}

const EASING_OPTIONS = [
  { value: "none", label: "无" },
  { value: "expIn", label: "指数进入" },
  { value: "expOut", label: "指数离开" },
  { value: "expInOut", label: "指数进入并离开" },
  { value: "Cubic.easeIn", label: "三次进入 (Cubic.easeIn)" },
  { value: "Cubic.easeOut", label: "三次离开 (Cubic.easeOut)" },
  { value: "Cubic.easeInOut", label: "三次进入并离开 (Cubic.easeInOut)" },
  { value: "Linear.easeNone", label: "线性" },
] as const

const BLEND_MODE_OPTIONS = [
  { value: "add", label: "相加" },
  { value: "multiply", label: "相乘" },
  { value: "multiplyAdd", label: "相乘并相加" },
  { value: "combine", label: "叠加" },
  { value: "standard", label: "标准" },
] as const

/** Exact live ShanHaiBi v4.7.14 `路径动画 > 轨迹透明度 > 叠加模式` options. */
const PATH_BLEND_MODE_OPTIONS = [
  { value: "add", label: "相加" },
  { value: "combine", label: "混合" },
  { value: "subtract", label: "差值" },
  { value: "multiply", label: "相乘" },
  { value: "maximized", label: "变亮" },
  { value: "oneOne", label: "叠加" },
  { value: "premultiplied", label: "预乘" },
  { value: "premultipliedPorterduff", label: "预乘-Porterduff" },
  { value: "interpolate", label: "插入" },
  { value: "screenMode", label: "屏幕模式" },
] as const

const DEFAULT_UNPASSED_TRAIL_TEX = "/kits/effects/textures/unpass-travel.webp"
const DEFAULT_PASSED_TRAIL_TEX = "/kits/effects/textures/pass-travel.webp"

const BUILTIN_FX_TRAIL_TEXTURES = [
  { label: "默认未通过轨迹", value: DEFAULT_UNPASSED_TRAIL_TEX },
  { label: "默认通过轨迹", value: DEFAULT_PASSED_TRAIL_TEX },
] as const

const BUILTIN_PARTICLE_TEXTURES = [
  { label: "火焰粒子 (Flare)", value: "/kits/effects/textures/ptex-016556038ca3.webp" },
  { label: "柔光火花", value: "/kits/effects/textures/ptex-1bda8199b47f.webp" },
  { label: "烟雾云团", value: "/kits/effects/textures/ptex-22ec5814bd99.webp" },
  { label: "浓烟贴图", value: "/kits/effects/textures/ptex-26ff15a938b4.webp" },
  { label: "火星飞溅", value: "/kits/effects/textures/ptex-4e1469684109.webp" },
  { label: "水花飞沫", value: "/kits/effects/textures/ptex-5200f3af8800.webp" },
  { label: "光芒星点", value: "/kits/effects/textures/ptex-8fdca4ab1bf9.webp" },
  { label: "音爆光环", value: "/kits/effects/textures/ptex-c7eaa9d8bed1.webp" },
] as const

function resolveFxTexturePreviewSrc(url: string, fallback: string): string {
  const trimmed = url.trim()
  if (!trimmed) return fallback
  if (trimmed.includes("unpassTravelAlbedo")) return DEFAULT_UNPASSED_TRAIL_TEX
  if (trimmed.includes("passTravelAlbedo")) return DEFAULT_PASSED_TRAIL_TEX
  if (
    trimmed.endsWith(".di") ||
    trimmed.startsWith("resources/") ||
    trimmed.startsWith("2e402660/")
  ) {
    return fallback
  }
  return trimmed
}

function FxTexturePreviewField({
  label,
  value,
  fallbackUrl,
  presets,
  ariaLabel,
  disabled,
  onChange,
}: {
  label: string
  value: string
  fallbackUrl: string
  presets: readonly { label: string; value: string }[]
  ariaLabel?: string
  disabled?: boolean
  onChange: (nextUrl: string) => void
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const previewSrc = resolveFxTexturePreviewSrc(value, fallbackUrl)
  const isPreset = presets.some((p) => p.value === value)

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ""
    if (!file) return
    try {
      const uploaded = await uploadImageAsDataUrl(file)
      onChange(uploaded.dataUrl)
    } catch {
      /* ignore invalid image file */
    }
  }

  return (
    <div className="flex flex-col gap-1.5">
      <PropertyRow label={label} disabled={disabled}>
        <div className="flex w-full min-w-0 items-center gap-1">
          <Select
            value={isPreset ? value : "__custom__"}
            disabled={disabled}
            onValueChange={(v) => {
              if (v !== "__custom__") onChange(v)
            }}
          >
            <SelectTrigger
              size="sm"
              aria-label={ariaLabel ?? label}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
            >
              <SelectValue placeholder="选择贴图" />
            </SelectTrigger>
            <SelectContent>
              {!isPreset && (
                <SelectItem value="__custom__" className="text-xs">
                  {value ? value.split("/").pop() || "自定义贴图" : "自定义贴图"}
                </SelectItem>
              )}
              {presets.map((p) => (
                <SelectItem key={p.value} value={p.value} className="text-xs">
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            type="button"
            size="icon-xs"
            variant="outline"
            disabled={disabled}
            title={`上传${label}`}
            aria-label={`上传${label}`}
            className="size-6 shrink-0 rounded-[2px]"
            onClick={() => fileInputRef.current?.click()}
          >
            <ImagePlus className="size-3" />
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept={IMAGE_UPLOAD_ACCEPT}
            className="hidden"
            onChange={handleFileChange}
          />
        </div>
      </PropertyRow>
      <div className="flex items-start gap-2 pt-0.5">
        <div
          data-testid="fx-texture-preview"
          className="relative flex h-[64px] w-[64px] shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-border/80 bg-[#181c24]"
          style={{
            backgroundImage:
              "linear-gradient(45deg, rgba(255,255,255,0.06) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.06) 75%), linear-gradient(45deg, rgba(255,255,255,0.06) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.06) 75%)",
            backgroundSize: "12px 12px",
            backgroundPosition: "0 0, 6px 6px",
          }}
        >
          <img
            src={previewSrc}
            alt={label}
            className="h-full w-full object-contain"
            onError={(e) => {
              if (!e.currentTarget.dataset.fallbackApplied) {
                e.currentTarget.dataset.fallbackApplied = "1"
                e.currentTarget.src = fallbackUrl
              }
            }}
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Input
            value={value}
            aria-label={`${ariaLabel ?? label}路径`}
            disabled={disabled}
            placeholder="/kits/effects/textures/..."
            className="h-6 min-w-0 rounded-[2px] px-1.5 font-mono text-[10px]"
            onChange={(e) => onChange(e.target.value)}
          />
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled}
            className="h-5 justify-start px-1 text-[10px] text-muted-foreground"
            onClick={() => onChange(fallbackUrl)}
          >
            恢复默认贴图
          </Button>
        </div>
      </div>
    </div>
  )
}

const TRANSPARENCY_MODE_OPTIONS = [
  { value: "opaque", label: "不透明" },
  { value: "alphaTest", label: "裁切" },
  { value: "alphaBlend", label: "混合" },
  { value: "alphaTestAndBlend", label: "混合裁切" },
] as const

const EMITTER_SHAPE_OPTIONS = [
  { value: "box", label: "箱形发射器" },
  { value: "cone", label: "锥形发射器" },
  { value: "cylinder", label: "柱状发射器" },
  { value: "hemisphere", label: "半球形发射器" },
  { value: "point", label: "点状发射器" },
  { value: "sphere", label: "球形发射器" },
] as const

const CONSTRAINT_TITLE_MAP: Record<string, string> = {
  hinge: "铰链约束",
  ballAndSocket: "球和套接约束",
  distance: "距离约束",
  prismatic: "棱柱约束",
  slider: "滑动约束",
}

function asNum(val: unknown, fallback: number): number {
  return typeof val === "number" && Number.isFinite(val) ? val : fallback
}

function asBool(val: unknown, fallback: boolean): boolean {
  return typeof val === "boolean" ? val : fallback
}

function asStr(val: unknown, fallback = ""): string {
  return typeof val === "string" ? val : fallback
}

function asVec2(val: unknown, fallback: TwinVector2): TwinVector2 {
  if (typeof val === "number" && Number.isFinite(val)) {
    return [val, val]
  }
  if (Array.isArray(val) && val.length >= 2) {
    return [asNum(val[0], fallback[0]), asNum(val[1], fallback[1])]
  }
  return [...fallback]
}

function normalizePathTransparencyMode(val: unknown): string {
  if (typeof val === "number" && Number.isFinite(val)) {
    const idx = Math.trunc(val)
    if (idx === 0) return "opaque"
    if (idx === 1) return "alphaTest"
    if (idx === 3) return "alphaTestAndBlend"
    return "alphaBlend"
  }
  if (typeof val === "string") {
    const norm = val.trim().toLowerCase()
    if (norm === "opaque") return "opaque"
    if (norm === "alphatest") return "alphaTest"
    if (norm === "alphatestandblend") return "alphaTestAndBlend"
    if (norm === "alphablend") return "alphaBlend"
  }
  return "opaque"
}

function asVec3(val: unknown, fallback: TwinVector3): TwinVector3 {
  if (Array.isArray(val) && val.length >= 3) {
    return [asNum(val[0], fallback[0]), asNum(val[1], fallback[1]), asNum(val[2], fallback[2])]
  }
  return [...fallback]
}

function Vec3FieldRow({
  idPrefix,
  label,
  value,
  min = -10000,
  max = 10000,
  step = 0.5,
  disabled,
  onCommit,
}: {
  idPrefix: string
  label: string
  value: TwinVector3
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  onCommit: (next: TwinVector3) => void
}) {
  return (
    <PropertyRow label={label} disabled={disabled}>
      <div className="grid w-full grid-cols-3 gap-1">
        {(["X", "Y", "Z"] as const).map((axis, idx) => (
          <ValidatedNumberInput
            key={axis}
            id={`${idPrefix}-${axis}`}
            value={Number(value[idx].toFixed(2))}
            min={min}
            max={max}
            step={step}
            prefix={axis}
            ariaLabel={`${label} ${axis}`}
            disabled={disabled}
            onCommit={(v) => {
              const next: TwinVector3 = [...value]
              next[idx] = v
              onCommit(next)
            }}
          />
        ))}
      </div>
    </PropertyRow>
  )
}

function SliderNumberRow({
  id,
  label,
  tooltip,
  value,
  min,
  max,
  step,
  suffix,
  inputAriaLabel,
  disabled,
  onCommit,
}: {
  id: string
  label: string
  tooltip?: string
  value: number
  min: number
  max: number
  step: number
  suffix?: string
  inputAriaLabel?: string
  disabled?: boolean
  onCommit: (next: number) => void
}) {
  return (
    <PropertyRow label={label} tooltip={tooltip} htmlFor={id} disabled={disabled}>
      <div className="flex w-full items-center gap-2">
        <Slider
          value={[Math.max(min, Math.min(max, value))]}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          aria-label={label}
          className="flex-1"
          onValueChange={([v]) => onCommit(v)}
        />
        <div className="w-20 shrink-0">
          <ValidatedNumberInput
            id={id}
            value={Number(value.toFixed(2))}
            min={min}
            max={max}
            step={step}
            suffix={suffix}
            ariaLabel={inputAriaLabel ?? label}
            disabled={disabled}
            onCommit={onCommit}
          />
        </div>
      </div>
    </PropertyRow>
  )
}

function ClusterToolbar({
  layout,
  onLayoutChange,
  onAdd,
  onDuplicate,
  onClear,
  addLabel = "添加",
  disabled,
}: {
  layout: "tab" | "list"
  onLayoutChange: (next: "tab" | "list") => void
  onAdd: () => void
  onDuplicate?: () => void
  onClear: () => void
  addLabel?: string
  disabled?: boolean
}) {
  return (
    <div className="flex items-center justify-between gap-1 pb-1">
      <ToggleGroup
        type="single"
        size="sm"
        variant="outline"
        value={layout}
        onValueChange={(v) => {
          if (v === "tab" || v === "list") onLayoutChange(v)
        }}
      >
        <ToggleGroupItem value="tab" aria-label="选项卡布局" className="h-5 px-1.5">
          <LayoutGrid className="size-3" />
        </ToggleGroupItem>
        <ToggleGroupItem value="list" aria-label="列表布局" className="h-5 px-1.5">
          <LayoutList className="size-3" />
        </ToggleGroupItem>
      </ToggleGroup>
      <div className="flex items-center gap-1">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={onAdd}
          aria-label={addLabel}
          className="h-5 px-1.5 text-[10px]"
        >
          <Plus className="mr-0.5 size-3" />
          {addLabel}
        </Button>
        {onDuplicate && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={onDuplicate}
            aria-label="复制"
            title="复制"
            className="h-5 px-1.5 text-[10px]"
          >
            <Copy className="size-3" />
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={disabled}
          onClick={onClear}
          aria-label="清理"
          className="h-5 px-1.5 text-[10px]"
        >
          <Eraser className="size-3" />
        </Button>
      </div>
    </div>
  )
}

interface GradientStepListProps {
  idPrefix: string
  label: string
  mode: "color" | "range"
  steps: string[]
  minLabel?: string
  maxLabel?: string
  defaultNewStep?: string
  disabled?: boolean
  onCommit: (next: string[]) => void
}

function GradientStepList({
  idPrefix,
  label,
  mode,
  steps,
  minLabel = "最小",
  maxLabel = "最大",
  defaultNewStep,
  disabled = false,
  onCommit,
}: GradientStepListProps) {
  if (mode === "color") {
    const rows = steps
      .map((raw) => parseColorStep(raw))
      .filter((entry): entry is { pos: number; color: string } => entry !== null)
    const commitColorRows = (nextRows: { pos: number; color: string }[]) => {
      const sorted = [...nextRows].sort((a, b) => a.pos - b.pos)
      onCommit(sorted.map((r) => formatColorStep(r.pos, r.color)))
    }
    return (
      <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/70 p-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            aria-label={`添加${label}`}
            className="h-5 px-1.5 text-[10px]"
            onClick={() => {
              const seed = defaultNewStep ? parseColorStep(defaultNewStep) : null
              commitColorRows([...rows, seed ?? { pos: rows.length === 0 ? 0 : 1, color: "#ffffff" }])
            }}
          >
            <Plus className="mr-0.5 size-3" />
            添加
          </Button>
        </div>
        {rows.length === 0 && (
          <div className="text-[10px] text-muted-foreground">暂无停靠点</div>
        )}
        {rows.map((row, idx) => (
          <div key={`${idPrefix}-c-${idx}`} className="flex items-center gap-1">
            <div className="w-20 shrink-0">
              <ValidatedNumberInput
                id={`${idPrefix}-cpos-${idx}`}
                value={row.pos}
                min={0}
                max={1}
                step={0.01}
                prefix="位置"
                ariaLabel={`${label}位置 ${idx + 1}`}
                disabled={disabled}
                onCommit={(v) =>
                  commitColorRows(rows.map((item, i) => (i === idx ? { ...item, pos: v } : item)))
                }
              />
            </div>
            <div className="flex-1">
              <ColorPickerRow
                id={`${idPrefix}-ccol-${idx}`}
                label={`${label}颜色 ${idx + 1}`}
                compact
                value={row.color}
                fallbackHex="#ffffff"
                disabled={disabled}
                onChange={(c) =>
                  commitColorRows(rows.map((item, i) => (i === idx ? { ...item, color: c } : item)))
                }
              />
            </div>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={disabled}
              aria-label={`删除${label}第${idx + 1}项`}
              onClick={() => commitColorRows(rows.filter((_, i) => i !== idx))}
            >
              <Trash2 className="size-3 text-muted-foreground" />
            </Button>
          </div>
        ))}
      </div>
    )
  }

  const rows = steps
    .map((raw) => parseRangeStep(raw))
    .filter((entry): entry is { pos: number; min: number; max: number } => entry !== null)
  const commitRangeRows = (nextRows: { pos: number; min: number; max: number }[]) => {
    const sorted = [...nextRows].sort((a, b) => a.pos - b.pos)
    onCommit(sorted.map((r) => formatRangeStep(r.pos, r.min, r.max)))
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/70 p-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled}
          aria-label={`添加${label}`}
          className="h-5 px-1.5 text-[10px]"
          onClick={() => {
            const seed = defaultNewStep ? parseRangeStep(defaultNewStep) : null
            commitRangeRows([...rows, seed ?? { pos: rows.length === 0 ? 0 : 1, min: 1, max: 1 }])
          }}
        >
          <Plus className="mr-0.5 size-3" />
          添加
        </Button>
      </div>
      {rows.length === 0 && (
        <div className="text-[10px] text-muted-foreground">暂无停靠点</div>
      )}
      {rows.map((row, idx) => (
        <div key={`${idPrefix}-r-${idx}`} className="flex items-center gap-1">
          <div className="grid flex-1 grid-cols-3 gap-1">
            <ValidatedNumberInput
              id={`${idPrefix}-rpos-${idx}`}
              value={row.pos}
              min={0}
              max={1}
              step={0.01}
              prefix="位置"
              ariaLabel={`${label}位置 ${idx + 1}`}
              disabled={disabled}
              onCommit={(v) =>
                commitRangeRows(rows.map((item, i) => (i === idx ? { ...item, pos: v } : item)))
              }
            />
            <ValidatedNumberInput
              id={`${idPrefix}-rmin-${idx}`}
              value={row.min}
              min={-10000}
              max={10000}
              step={0.1}
              prefix={minLabel}
              ariaLabel={`${label}${minLabel} ${idx + 1}`}
              disabled={disabled}
              onCommit={(v) =>
                commitRangeRows(rows.map((item, i) => (i === idx ? { ...item, min: v } : item)))
              }
            />
            <ValidatedNumberInput
              id={`${idPrefix}-rmax-${idx}`}
              value={row.max}
              min={-10000}
              max={10000}
              step={0.1}
              prefix={maxLabel}
              ariaLabel={`${label}${maxLabel} ${idx + 1}`}
              disabled={disabled}
              onCommit={(v) =>
                commitRangeRows(rows.map((item, i) => (i === idx ? { ...item, max: v } : item)))
              }
            />
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={disabled}
            aria-label={`删除${label}第${idx + 1}项`}
            onClick={() => commitRangeRows(rows.filter((_, i) => i !== idx))}
          >
            <Trash2 className="size-3 text-muted-foreground" />
          </Button>
        </div>
      ))}
    </div>
  )
}

export function EffectNodeInspector({
  node,
  allNodes,
  originPresets,
  cameras = [],
  activeCameraPose,
  selectedLayer: _selectedLayer,
  activeStateId = "default",
  disabled = false,
  onPatchNode,
  onPatchLayer,
  onDelete,
  onSelectTarget,
  onUpdateScene,
  onStartParticleAuthoring,
  onStartPathAuthoring,
}: EffectNodeInspectorProps) {
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({})
  const [clusterLayout, setClusterLayout] = useState<"tab" | "list">(
    node.props?.clusterLayout === "list" ? "list" : "tab",
  )
  const [activeClusterIdx, setActiveClusterIdx] = useState(0)

  const props = node.props ?? {}
  const isStateOverride = activeStateId !== "default"

  const isOpen = (key: string, defaultVal = true) => openMap[key] ?? defaultVal
  const setOpen = (key: string, val: boolean) => setOpenMap((prev) => ({ ...prev, [key]: val }))

  const readVal = (key: string) =>
    isStateOverride && Object.prototype.hasOwnProperty.call(props, `state:${activeStateId}:${key}`)
      ? props[`state:${activeStateId}:${key}`]
      : props[key]

  const patchProps = (patch: Record<string, unknown>, label = "更新动效配置") => {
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

  const selectableSceneObjects = allNodes.filter(
    (n) =>
      n.id !== node.id &&
      n.id !== "group-scene" &&
      n.id !== "group-sky" &&
      !n.props?.isBuiltinGroup &&
      !n.props?.folderRole,
  )

  const isConstraint = props.kitPieceType === "physics-constraint"
  const constraintType = asStr(props.constraintType, "hinge")
  const headerBadge =
    node.kind === "pathAnimation"
      ? "动画 | v4.7.14"
      : node.kind === "layerAnimation"
        ? "分层动画 | v4.7.14"
        : node.kind === "explodeAnimation"
          ? "爆炸动画 | v4.7.14"
          : node.kind === "carouselAnimation"
            ? "轮播动画 | v4.7.14"
            : node.kind === "particleSystem"
              ? props.particleRole === "particle" || props.particleRole === "particle-data"
                ? "子组件 | v4.7.14"
                : "粒子组 | v4.7.14"
              : isConstraint
                ? `${CONSTRAINT_TITLE_MAP[constraintType] ?? "约束"} | v4.7.14`
                : "动效 | v4.7.14"

  const HeaderIcon =
    node.kind === "pathAnimation"
      ? Link2
      : node.kind === "layerAnimation"
        ? Layers
        : node.kind === "explodeAnimation"
          ? Sparkles
          : node.kind === "carouselAnimation"
            ? Repeat
            : node.kind === "particleSystem"
              ? Flame
              : Link

  const renderPieceRelationHeader = () => {
    const boundTargetId =
      node.kind === "pathAnimation"
        ? asStr(readVal("targetNodeId") ?? readVal("target-id") ?? node.parentId)
        : node.parentId
    const parentNode = boundTargetId ? allNodes.find((n) => n.id === boundTargetId) : undefined
    const cameraId = typeof props.cameraId === "string" ? props.cameraId : ""
    const parentCam = cameraId ? cameras.find((c) => c.id === cameraId) : undefined
    const isParticleChild =
      node.kind === "particleSystem" &&
      (props.particleRole === "particle" || props.particleRole === "particle-data")
    const isParticleManager = node.kind === "particleSystem" && !isParticleChild
    const childParticles = isParticleManager
      ? allNodes.filter((n) => n.parentId === node.id && n.kind === "particleSystem")
      : []

    if (!parentNode && !parentCam && childParticles.length === 0) return null

    return (
      <div
        data-testid="piece-relation-header"
        className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/20 px-2.5 py-1.5 text-[11px]"
      >
        {(parentNode || parentCam) && (
          <div className="flex items-center gap-1">
            <span className="text-muted-foreground">
              {isParticleChild ? "所属粒子组：" : "关联物体："}
            </span>
            {parentCam ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="h-5 px-1.5 text-[10px]"
                onClick={() => onSelectTarget?.({ kind: "camera", id: parentCam.id })}
              >
                <Camera className="mr-1 size-2.5 text-sky-400" />
                {parentCam.name}
              </Button>
            ) : parentNode ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                className="h-5 px-1.5 text-[10px]"
                onClick={() => onSelectTarget?.({ kind: "node", id: parentNode.id })}
              >
                {parentNode.name}
              </Button>
            ) : null}
          </div>
        )}
        {childParticles.length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-muted-foreground">自由粒子：</span>
            {childParticles.slice(0, 4).map((cp) => (
              <Button
                key={cp.id}
                type="button"
                size="xs"
                variant="outline"
                className="h-5 px-1.5 text-[10px]"
                onClick={() => onSelectTarget?.({ kind: "node", id: cp.id })}
              >
                {cp.name}
              </Button>
            ))}
            {childParticles.length > 4 && (
              <Badge variant="outline" className="h-4 px-1 text-[10px]">
                +{childParticles.length - 4}
              </Badge>
            )}
          </div>
        )}
      </div>
    )
  }

  const renderCommonHeader = () => (
    <>
      <div className="flex items-center justify-between gap-1.5 border-b border-border bg-card px-2.5 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <HeaderIcon className="size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
          <span className="truncate text-xs font-medium text-foreground">{node.name}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Badge variant="outline" className="h-4 px-1 font-mono text-[9px]">
            {headerBadge}
          </Badge>
          {onDelete && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              aria-label="删除动效组件"
              onClick={() => onDelete({ kind: "node", id: node.id })}
            >
              <Trash2 className="size-3.5 text-muted-foreground" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>
      {renderPieceRelationHeader()}
    </>
  )

  if (node.kind === "pathAnimation") {
    const enable = asBool(readVal("enable"), true)
    const targetNodeId = asStr(readVal("targetNodeId") ?? readVal("target-id") ?? node.parentId)
    const upDownAngle = asNum(readVal("upDownAngle") ?? readVal("up-down-angle"), 0)
    const showTrail = asBool(readVal("showTrail") ?? readVal("show-trail"), false)
    const trailSize = asNum(readVal("trailSize") ?? readVal("trail-size"), 1)
    const trailKind = asStr(readVal("trailKind") ?? readVal("trail-kind"), "pipe")
    const hideUnpassed = asBool(readVal("hideUnpassed") ?? readVal("hide-unpassed"), false)
    const unpassedTex = asStr(
      readVal("unpassedTextureUrl") ?? readVal("unpassed-texture"),
      DEFAULT_UNPASSED_TRAIL_TEX,
    )
    const unpassedUv = asVec2(readVal("unpassedUvScale"), [1, 1])
    const hidePassed = asBool(readVal("hidePassed") ?? readVal("hide-passed"), false)
    const passedTex = asStr(
      readVal("passedTextureUrl") ?? readVal("passed-texture"),
      DEFAULT_PASSED_TRAIL_TEX,
    )
    const passedUv = asVec2(readVal("passedUvScale"), [1, 1])
    const trailAlpha = asNum(readVal("trailAlpha"), 1)
    const transparencyMode = normalizePathTransparencyMode(
      readVal("transparencyMode") ?? readVal("transparency-mode"),
    )
    const blendMode = asStr(
      readVal("blendMode") ?? readVal("alphaModeName") ?? readVal("opacity-texture-alpha-mode"),
      "combine",
    )
    const playing = asBool(
      readVal("playing") ?? readVal("playAnimation") ?? readVal("play-animation"),
      true,
    )
    const loopAnim = asBool(
      readVal("loopAnim") ?? readVal("animationLoop") ?? readVal("animation-loop"),
      true,
    )
    const speed = asNum(
      readVal("speed") ?? readVal("animationSpeed") ?? readVal("animation-speed"),
      1,
    )
    const subframes = asBool(readVal("subframes"), true)
    const animFps = asNum(readVal("animFps"), 30)
    const totalFrames = asNum(readVal("totalFrames"), 5305)
    const startFrame = asNum(readVal("startFrame") ?? readVal("start-frame"), 0)
    const endFrame = asNum(readVal("endFrame") ?? readVal("end-frame"), 5305)
    const curveSmooth = asNum(readVal("curveSmooth") ?? readVal("curve-smooth"), 1)
    const closedLoop = asBool(
      readVal("closed") ??
        readVal("closedLoop") ??
        readVal("closed-loop") ??
        readVal("path-close-data") ??
        readVal("close"),
      false,
    )
    const pathOffset = asVec3(readVal("offset"), [0, 0, 0])
    const useNodeRotation = asBool(readVal("useNodeRotation") ?? readVal("use-node-rotation"), false)
    const boundTargetNode = targetNodeId
      ? allNodes.find((n) => n.id === targetNodeId)
      : node.parentId
        ? allNodes.find((n) => n.id === node.parentId)
        : undefined
    const siblingClipAnimations = boundTargetNode
      ? allNodes.filter(
          (n) => n.parentId === boundTargetNode.id && n.props?.kitPieceType === "animation",
        )
      : []
    const normalizeClipChoice = (rawVal: unknown): string => {
      const s = asStr(rawVal, "").trim()
      if (!s || s === "none") return "none"
      const byId = siblingClipAnimations.find((c) => c.id === s)
      if (byId) return byId.id
      const lower = s.toLowerCase()
      const byName = siblingClipAnimations.find(
        (c) =>
          c.name.trim().toLowerCase() === lower ||
          asStr(c.props?.["animation-name"], "").trim().toLowerCase() === lower ||
          asStr(c.props?.activeClip, "").trim().toLowerCase() === lower,
      )
      return byName ? byName.id : s
    }
    const isWalkAnim =
      props.kitPieceType === "walk-animation" ||
      Boolean(readVal("isWalkAnimation")) ||
      (boundTargetNode ? detectWalkAnimationClips(boundTargetNode, allNodes).isWalkCapable : false)
    const enableAnimationBlending = asBool(
      readVal("enableAnimationBlending") ?? readVal("enable-animation-blending"),
      false,
    )
    const idleAnimationId = normalizeClipChoice(
      readVal("idleAnimationId") ?? readVal("idleAnimation") ?? readVal("idle-animation"),
    )
    const walkAnimationId = normalizeClipChoice(
      readVal("walkAnimationId") ?? readVal("walkAnimation") ?? readVal("walk-animation"),
    )
    const runAnimationId = normalizeClipChoice(
      readVal("runAnimationId") ?? readVal("runAnimation") ?? readVal("run-animation"),
    )
    const walkSwitchSpeed = asNum(
      readVal("walkSwitchSpeed") ??
        readVal("walkSpeedThreshold") ??
        readVal("animation-speed-to-switch-walk"),
      1,
    )
    const runSwitchSpeed = asNum(
      readVal("runSwitchSpeed") ??
        readVal("runSpeedThreshold") ??
        readVal("animation-speed-to-switch-run"),
      3,
    )
    const selectablePathTargets = selectableSceneObjects.filter(
      (obj) => obj.id === targetNodeId || isNodeKc(obj, allNodes),
    )
    const waypoints = Array.isArray(props.waypoints)
      ? (props.waypoints as unknown[]).map((p) => asVec3(p, [0, 0, 0]))
      : []

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-testid="path-anim-inspector">
        {renderCommonHeader()}
        <InspectorSection
          title="基础设置"
          open={isOpen("basic")}
          onOpenChange={(o) => setOpen("basic", o)}
          onReset={() => {
            const parentId = node.parentId ?? ""
            const parentTarget = parentId ? allNodes.find((n) => n.id === parentId) : undefined
            const parentWalk = parentTarget
              ? detectWalkAnimationClips(parentTarget, allNodes)
              : { isWalkCapable: false }
            const resetIdle = parentWalk.idleNode?.id ?? "none"
            const resetWalk = parentWalk.walkNode?.id ?? "none"
            const resetRun = parentWalk.runNode?.id ?? "none"
            const resetAutoBlend =
              parentWalk.isWalkCapable &&
              Boolean(parentWalk.idleNode || parentWalk.walkNode || parentWalk.runNode)
            patchProps({
              enable: true,
              useNodeRotation: false,
              "use-node-rotation": false,
              upDownAngle: 0,
              "up-down-angle": 0,
              targetNodeId: parentId,
              "target-id": parentId,
              kitPieceType: parentWalk.isWalkCapable ? "walk-animation" : "path-animation-v2",
              isWalkAnimation: parentWalk.isWalkCapable,
              enableAnimationBlending: resetAutoBlend,
              "enable-animation-blending": resetAutoBlend,
              ...(parentWalk.isWalkCapable
                ? {
                    idleAnimationId: resetIdle,
                    idleAnimation: resetIdle,
                    "idle-animation": resetIdle,
                    walkAnimationId: resetWalk,
                    walkAnimation: resetWalk,
                    "walk-animation": resetWalk,
                    runAnimationId: resetRun,
                    runAnimation: resetRun,
                    "run-animation": resetRun,
                  }
                : {}),
            })
          }}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="组件名称" htmlFor={`fx-name-${node.id}`} disabled={disabled}>
              <Input
                id={`fx-name-${node.id}`}
                value={node.name}
                disabled={disabled}
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => {
                  const name = e.target.value
                  onPatchNode((prev) => ({ ...prev, name }))
                  onPatchLayer?.({ name })
                }}
              />
            </PropertyRow>
            <PropertyRow label="是否生效" htmlFor={`path-enable-${node.id}`} disabled={disabled}>
              <Switch
                id={`path-enable-${node.id}`}
                size="sm"
                checked={enable}
                disabled={disabled}
                onCheckedChange={(v) => patchProps({ enable: v })}
              />
            </PropertyRow>
            <PropertyRow label="叠加节点旋转" disabled={disabled}>
              <Switch
                size="sm"
                checked={useNodeRotation}
                disabled={disabled}
                onCheckedChange={(v) =>
                  patchProps({ useNodeRotation: v, "use-node-rotation": v })
                }
              />
            </PropertyRow>
            <SliderNumberRow
              id={`path-pitch-${node.id}`}
              label="俯仰角"
              value={upDownAngle}
              min={-180}
              max={180}
              step={1}
              disabled={disabled}
              onCommit={(v) => patchProps({ upDownAngle: v, "up-down-angle": v })}
            />
            <div title="目标节点 ID">
              <PropertyRow label="绑定目标" disabled={disabled}>
                <Select
                  value={targetNodeId || "__none__"}
                  disabled={disabled}
                  onValueChange={(v) => {
                    const nextId = v === "__none__" ? "" : v
                    const nextTarget = nextId ? allNodes.find((n) => n.id === nextId) : undefined
                    const nextWalk = nextTarget
                      ? detectWalkAnimationClips(nextTarget, allNodes)
                      : { isWalkCapable: false }
                    if (nextWalk.isWalkCapable) {
                      const nextIdle = nextWalk.idleNode?.id ?? "none"
                      const nextWalkId = nextWalk.walkNode?.id ?? "none"
                      const nextRun = nextWalk.runNode?.id ?? "none"
                      const autoEnable = Boolean(
                        nextWalk.idleNode || nextWalk.walkNode || nextWalk.runNode,
                      )
                      patchProps({
                        targetNodeId: nextId,
                        "target-id": nextId,
                        kitPieceType: "walk-animation",
                        isWalkAnimation: true,
                        enableAnimationBlending: autoEnable,
                        "enable-animation-blending": autoEnable,
                        idleAnimationId: nextIdle,
                        idleAnimation: nextIdle,
                        "idle-animation": nextIdle,
                        walkAnimationId: nextWalkId,
                        walkAnimation: nextWalkId,
                        "walk-animation": nextWalkId,
                        runAnimationId: nextRun,
                        runAnimation: nextRun,
                        "run-animation": nextRun,
                        walkSwitchSpeed: walkSwitchSpeed,
                        walkSpeedThreshold: walkSwitchSpeed,
                        "animation-speed-to-switch-walk": walkSwitchSpeed,
                        runSwitchSpeed: runSwitchSpeed,
                        runSpeedThreshold: runSwitchSpeed,
                        "animation-speed-to-switch-run": runSwitchSpeed,
                      })
                    } else {
                      patchProps({
                        targetNodeId: nextId,
                        "target-id": nextId,
                        kitPieceType: "path-animation-v2",
                        isWalkAnimation: false,
                        enableAnimationBlending: false,
                        "enable-animation-blending": false,
                      })
                    }
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="绑定节点ID"
                    className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                  >
                    <SelectValue placeholder="请选择目标物体" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__" className="text-xs">无</SelectItem>
                    {selectablePathTargets.map((obj) => (
                      <SelectItem key={obj.id} value={obj.id} className="text-xs">
                        {obj.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>
            </div>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="路径设置"
          open={isOpen("pathSettings")}
          onOpenChange={(o) => setOpen("pathSettings", o)}
          onReset={() =>
            patchProps({
              offset: [0, 0, 0],
              curveSmooth: 1,
              "curve-smooth": 1,
              closed: false,
              closedLoop: false,
              "closed-loop": false,
              "path-close-data": false,
              ...syncPathAnimationFramesOnWaypointsChange({ ...props, closed: false }, waypoints),
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <Vec3FieldRow
              idPrefix={`path-offset-${node.id}`}
              label="位置偏移"
              value={pathOffset}
              step={0.1}
              disabled={disabled}
              onCommit={(v) => patchProps({ offset: v })}
            />
            <SliderNumberRow
              id={`path-curve-smooth-${node.id}`}
              label="曲线平滑度"
              value={curveSmooth}
              min={0}
              max={1}
              step={0.05}
              disabled={disabled}
              onCommit={(v) => patchProps({ curveSmooth: v, "curve-smooth": v })}
            />
            <PropertyRow label="闭合路径" disabled={disabled}>
              <Switch
                size="sm"
                checked={closedLoop}
                disabled={disabled}
                onCheckedChange={(v) =>
                  patchProps({
                    closed: v,
                    closedLoop: v,
                    "closed-loop": v,
                    "path-close-data": v,
                    ...syncPathAnimationFramesOnWaypointsChange({ ...props, closed: v }, waypoints),
                  })
                }
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="轨迹"
          open={isOpen("trail")}
          onOpenChange={(o) => setOpen("trail", o)}
          dimmed={!showTrail}
          switchControl={{
            checked: showTrail,
            disabled,
            ariaLabel: "显示轨迹",
            onCheckedChange: (v) => {
              patchProps({ showTrail: v, "show-trail": v })
              if (v) setOpen("trail", true)
            },
          }}
          onReset={() =>
            patchProps({
              showTrail: false,
              "show-trail": false,
              trailSize: 1,
              "trail-size": 1,
              trailKind: "pipe",
              "trail-kind": "pipe",
              hideUnpassed: false,
              "hide-unpassed": false,
              unpassedTextureUrl: DEFAULT_UNPASSED_TRAIL_TEX,
              "unpassed-texture": DEFAULT_UNPASSED_TRAIL_TEX,
              unpassedUvScale: [1, 1],
              hidePassed: false,
              "hide-passed": false,
              passedTextureUrl: DEFAULT_PASSED_TRAIL_TEX,
              "passed-texture": DEFAULT_PASSED_TRAIL_TEX,
              passedUvScale: [1, 1],
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SliderNumberRow
              id={`path-trail-size-${node.id}`}
              label="轨迹大小"
              value={trailSize}
              min={0.1}
              max={20}
              step={0.1}
              disabled={disabled || !showTrail}
              onCommit={(v) => patchProps({ trailSize: v, "trail-size": v })}
            />
            <PropertyRow label="轨迹形状" disabled={disabled}>
              <fieldset
                aria-label="轨迹形状"
                className="m-0 grid h-6 w-full grid-cols-2 overflow-hidden rounded-[2px] border border-border/80 p-0"
              >
                {(
                  [
                    { value: "pipe", label: "管道" },
                    { value: "plane", label: "平面" },
                  ] as const
                ).map((opt) => {
                  const active = trailKind === opt.value
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      aria-pressed={active}
                      disabled={disabled}
                      onClick={() =>
                        patchProps({
                          showTrail: true,
                          "show-trail": true,
                          trailKind: opt.value,
                          "trail-kind": opt.value,
                        })
                      }
                      className={
                        active
                          ? "h-full bg-[#1a88ff] text-xs font-medium text-white transition-colors"
                          : "h-full bg-background/60 text-xs text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground"
                      }
                    >
                      {opt.label}
                    </button>
                  )
                })}
              </fieldset>
            </PropertyRow>
            <PropertyRow label="隐藏未通过轨迹" disabled={disabled || !showTrail}>
              <Switch
                size="sm"
                checked={hideUnpassed}
                disabled={disabled || !showTrail}
                onCheckedChange={(v) => patchProps({ hideUnpassed: v, "hide-unpassed": v })}
              />
            </PropertyRow>
            <FxTexturePreviewField
              label="未通过轨迹贴图"
              value={unpassedTex}
              fallbackUrl={DEFAULT_UNPASSED_TRAIL_TEX}
              presets={BUILTIN_FX_TRAIL_TEXTURES}
              disabled={disabled || !showTrail}
              onChange={(url) =>
                patchProps({ unpassedTextureUrl: url, "unpassed-texture": url })
              }
            />
            <PropertyRow label="未通过轨迹UV缩放" disabled={disabled || !showTrail}>
              <div className="grid w-full grid-cols-2 gap-1">
                <ValidatedNumberInput
                  id={`path-unpassed-u-${node.id}`}
                  value={unpassedUv[0]}
                  min={0.01}
                  max={100}
                  step={0.1}
                  prefix="U"
                  disabled={disabled || !showTrail}
                  onCommit={(v) => patchProps({ unpassedUvScale: [v, unpassedUv[1]] })}
                />
                <ValidatedNumberInput
                  id={`path-unpassed-v-${node.id}`}
                  value={unpassedUv[1]}
                  min={0.01}
                  max={100}
                  step={0.1}
                  prefix="V"
                  disabled={disabled || !showTrail}
                  onCommit={(v) => patchProps({ unpassedUvScale: [unpassedUv[0], v] })}
                />
              </div>
            </PropertyRow>
            <PropertyRow label="隐藏通过轨迹" disabled={disabled || !showTrail}>
              <Switch
                size="sm"
                checked={hidePassed}
                disabled={disabled || !showTrail}
                onCheckedChange={(v) => patchProps({ hidePassed: v, "hide-passed": v })}
              />
            </PropertyRow>
            <FxTexturePreviewField
              label="通过轨迹贴图"
              value={passedTex}
              fallbackUrl={DEFAULT_PASSED_TRAIL_TEX}
              presets={BUILTIN_FX_TRAIL_TEXTURES}
              disabled={disabled || !showTrail}
              onChange={(url) =>
                patchProps({ passedTextureUrl: url, "passed-texture": url })
              }
            />
            <PropertyRow label="通过轨迹UV缩放" disabled={disabled || !showTrail}>
              <div className="grid w-full grid-cols-2 gap-1">
                <ValidatedNumberInput
                  id={`path-passed-u-${node.id}`}
                  value={passedUv[0]}
                  min={0.01}
                  max={100}
                  step={0.1}
                  prefix="U"
                  disabled={disabled || !showTrail}
                  onCommit={(v) => patchProps({ passedUvScale: [v, passedUv[1]] })}
                />
                <ValidatedNumberInput
                  id={`path-passed-v-${node.id}`}
                  value={passedUv[1]}
                  min={0.01}
                  max={100}
                  step={0.1}
                  prefix="V"
                  disabled={disabled || !showTrail}
                  onCommit={(v) => patchProps({ passedUvScale: [passedUv[0], v] })}
                />
              </div>
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="轨迹透明度"
          open={isOpen("alpha")}
          onOpenChange={(o) => setOpen("alpha", o)}
          onReset={() =>
            patchProps({
              trailAlpha: 1,
              transparencyMode: "opaque",
              "transparency-mode": "opaque",
              blendMode: "combine",
              alphaModeName: "combine",
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SliderNumberRow
              id={`path-alpha-${node.id}`}
              label="alpha"
              value={trailAlpha}
              min={0}
              max={1}
              step={0.01}
              disabled={disabled}
              onCommit={(v) => patchProps({ trailAlpha: v })}
            />
            <PropertyRow label="透明模式" disabled={disabled}>
              <Select
                value={transparencyMode}
                onValueChange={(v) =>
                  patchProps({ transparencyMode: v, "transparency-mode": v })
                }
              >
                <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TRANSPARENCY_MODE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value} className="text-xs">
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PropertyRow>
            <PropertyRow label="叠加模式" disabled={disabled}>
              <Select
                value={blendMode}
                onValueChange={(v) => patchProps({ blendMode: v, alphaModeName: v })}
              >
                <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PATH_BLEND_MODE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value} className="text-xs">
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="历史轨迹动画"
          open={isOpen("history")}
          onOpenChange={(o) => setOpen("history", o)}
          onReset={() =>
            patchProps({
              playing: true,
              playAnimation: true,
              "play-animation": true,
              loopAnim: true,
              animationLoop: true,
              "animation-loop": true,
              speed: 1,
              animationSpeed: 1,
              "animation-speed": 1,
              subframes: true,
              animFps: 30,
              ...syncPathAnimationFramesOnWaypointsChange(
                { ...props, animFps: 30, startFrame: 0, totalFrames: 5305, endFrame: 5305 },
                waypoints,
              ),
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="播放动画" disabled={disabled}>
              <Switch
                size="sm"
                aria-label="自动播放"
                checked={playing}
                disabled={disabled}
                onCheckedChange={(v) =>
                  patchProps({ playing: v, playAnimation: v, "play-animation": v })
                }
              />
            </PropertyRow>
            <PropertyRow label="循环播放" disabled={disabled}>
              <Switch
                size="sm"
                checked={loopAnim}
                disabled={disabled}
                onCheckedChange={(v) =>
                  patchProps({ loopAnim: v, animationLoop: v, "animation-loop": v })
                }
              />
            </PropertyRow>
            <SliderNumberRow
              id={`path-speed-${node.id}`}
              label="播放速度"
              value={speed}
              min={0}
              max={100}
              step={0.1}
              disabled={disabled}
              onCommit={(v) =>
                patchProps({ speed: v, animationSpeed: v, "animation-speed": v })
              }
            />
            <PropertyRow label="子帧" disabled={disabled}>
              <Switch size="sm" checked={subframes} disabled={disabled} onCheckedChange={(v) => patchProps({ subframes: v })} />
            </PropertyRow>
            <div className={subframes ? "flex flex-col gap-1.5" : "flex flex-col gap-1.5 opacity-55"}>
              <PropertyRow label="动画帧数" disabled={disabled}>
                <ValidatedNumberInput
                  id={`path-fps-${node.id}`}
                  value={animFps}
                  min={1}
                  max={240}
                  step={1}
                  disabled={disabled}
                  onCommit={(v) =>
                    patchProps({
                      animFps: v,
                      ...syncPathAnimationFramesOnWaypointsChange(
                        { ...props, animFps: v },
                        waypoints,
                      ),
                    })
                  }
                />
              </PropertyRow>
              <PropertyRow label="总帧数" disabled={disabled || !subframes}>
                <ValidatedNumberInput
                  id={`path-total-${node.id}`}
                  value={totalFrames}
                  min={1}
                  max={1000000}
                  step={1}
                  disabled={disabled || !subframes}
                  onCommit={(v) => patchProps({ totalFrames: v })}
                />
              </PropertyRow>
              <PropertyRow label="起始帧数" disabled={disabled || !subframes}>
                <ValidatedNumberInput
                  id={`path-start-${node.id}`}
                  value={startFrame}
                  min={0}
                  max={totalFrames}
                  step={1}
                  disabled={disabled || !subframes}
                  onCommit={(v) => patchProps({ startFrame: v, "start-frame": v })}
                />
              </PropertyRow>
              <PropertyRow label="结束帧数" disabled={disabled || !subframes}>
                <ValidatedNumberInput
                  id={`path-end-${node.id}`}
                  value={endFrame}
                  min={startFrame}
                  max={1000000}
                  step={1}
                  disabled={disabled || !subframes}
                  onCommit={(v) => patchProps({ endFrame: v, "end-frame": v })}
                />
              </PropertyRow>
            </div>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="路径点"
          open={isOpen("waypoints", true)}
          onOpenChange={(o) => setOpen("waypoints", o)}
          onReset={() => patchProps(syncPathAnimationFramesOnWaypointsChange(props, []))}
        >
          <div className="flex flex-col gap-1.5 px-2.5 py-2">
            <div className="flex items-center justify-between gap-1">
              <Badge variant="outline" className="h-4 px-1 text-[10px]">{waypoints.length} 点</Badge>
              <div className="flex items-center gap-1">
                {onStartPathAuthoring && (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={disabled}
                    onClick={() => onStartPathAuthoring(node)}
                  >
                    <Crosshair className="mr-1 size-3" />
                    场景画点
                  </Button>
                )}
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => {
                    const last = waypoints[waypoints.length - 1] ?? [0, 0, 0]
                    const nextWps: TwinVector3[] = [...waypoints, [last[0] + 4, last[1], last[2]]]
                    patchProps(syncPathAnimationFramesOnWaypointsChange(props, nextWps))
                  }}
                >
                  添加路径点
                </Button>
              </div>
            </div>
            {waypoints.map((pt, wi) => (
              <div key={wi} className="flex items-center gap-1">
                <span className="w-5 shrink-0 font-mono text-[10px] text-muted-foreground">#{wi + 1}</span>
                {(["X", "Y", "Z"] as const).map((axis, ai) => (
                  <ValidatedNumberInput
                    key={axis}
                    id={`path-wp-${node.id}-${wi}-${axis}`}
                    value={pt[ai]}
                    min={-10000}
                    max={10000}
                    step={0.5}
                    ariaLabel={`路径点 ${wi + 1} ${axis}`}
                    disabled={disabled}
                    onCommit={(v) => {
                      const next = waypoints.map((item, idx) =>
                        idx === wi
                          ? (item.map((coord, cIdx) => (cIdx === ai ? v : coord)) as TwinVector3)
                          : item,
                      )
                      patchProps(syncPathAnimationFramesOnWaypointsChange(props, next))
                    }}
                  />
                ))}
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() =>
                    patchProps(
                      syncPathAnimationFramesOnWaypointsChange(
                        props,
                        waypoints.filter((_, idx) => idx !== wi),
                      ),
                    )
                  }
                >
                  <Trash2 className="size-3 text-muted-foreground" />
                </Button>
              </div>
            ))}
          </div>
        </InspectorSection>

        {isWalkAnim && (
          <InspectorSection
            title="动画融合"
            tooltip={SHANHAIBI_TOOLTIPS.walkAnimEnableBlending}
            open={isOpen("blending", true)}
            onOpenChange={(o) => setOpen("blending", o)}
            switchControl={{
              checked: enableAnimationBlending,
              disabled,
              ariaLabel: "动画融合",
              onCheckedChange: (v) =>
                patchProps({ enableAnimationBlending: v, "enable-animation-blending": v }),
            }}
            onReset={() =>
              patchProps({
                enableAnimationBlending: false,
                "enable-animation-blending": false,
                idleAnimationId: "none",
                idleAnimation: "none",
                "idle-animation": "none",
                walkAnimationId: "none",
                walkAnimation: "none",
                "walk-animation": "none",
                runAnimationId: "none",
                runAnimation: "none",
                "run-animation": "none",
                walkSwitchSpeed: 1,
                walkSpeedThreshold: 1,
                "animation-speed-to-switch-walk": 1,
                runSwitchSpeed: 3,
                runSpeedThreshold: 3,
                "animation-speed-to-switch-run": 3,
              })
            }
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              {(
                [
                  ["idleAnimationId", "idleAnimation", "idle-animation", "空闲动画", idleAnimationId, [walkAnimationId, runAnimationId]],
                  ["walkAnimationId", "walkAnimation", "walk-animation", "行走动画", walkAnimationId, [idleAnimationId, runAnimationId]],
                  ["runAnimationId", "runAnimation", "run-animation", "奔跑动画", runAnimationId, [idleAnimationId, walkAnimationId]],
                ] as const
              ).map(([propKey, wireKey, dashKey, label, currentVal, excluded]) => {
                const choices = siblingClipAnimations.filter(
                  (c) => c.id === currentVal || !excluded.includes(c.id),
                )
                return (
                  <PropertyRow key={propKey} label={label} disabled={disabled || !enableAnimationBlending}>
                    <Select
                      value={currentVal || "none"}
                      disabled={disabled || !enableAnimationBlending}
                      onValueChange={(v) =>
                        patchProps({
                          [propKey]: v,
                          [wireKey]: v,
                          [dashKey]: v,
                        })
                      }
                    >
                      <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="none" className="text-xs">无</SelectItem>
                        {choices.map((c) => (
                          <SelectItem key={c.id} value={c.id} className="text-xs">
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </PropertyRow>
                )
              })}
              <PropertyRow
                label="切换行走时动画速度"
                tooltip={SHANHAIBI_TOOLTIPS.walkAnimSwitchWalkSpeed}
                disabled={disabled || !enableAnimationBlending}
              >
                <ValidatedNumberInput
                  id={`walk-sw-spd-${node.id}`}
                  value={walkSwitchSpeed}
                  min={0}
                  max={100}
                  step={0.1}
                  disabled={disabled || !enableAnimationBlending}
                  onCommit={(v) =>
                    patchProps({
                      walkSwitchSpeed: v,
                      walkSpeedThreshold: v,
                      "animation-speed-to-switch-walk": v,
                    })
                  }
                />
              </PropertyRow>
              <PropertyRow
                label="切换奔跑时动画速度"
                tooltip={SHANHAIBI_TOOLTIPS.walkAnimSwitchRunSpeed}
                disabled={disabled || !enableAnimationBlending}
              >
                <ValidatedNumberInput
                  id={`run-sw-spd-${node.id}`}
                  value={runSwitchSpeed}
                  min={0}
                  max={100}
                  step={0.1}
                  disabled={disabled || !enableAnimationBlending}
                  onCommit={(v) =>
                    patchProps({
                      runSwitchSpeed: v,
                      runSpeedThreshold: v,
                      "animation-speed-to-switch-run": v,
                    })
                  }
                />
              </PropertyRow>
            </FieldGroup>
          </InspectorSection>
        )}
      </div>
    )
  }

  if (node.kind === "layerAnimation") {
    const enable = asBool(readVal("enable"), true)
    const allowClick = asBool(
      readVal("allowClick") ??
        readVal("allow-click") ??
        readVal("clickTrigger") ??
        readVal("click-trigger"),
      true,
    )
    const clickAnimEnabled = asBool(
      readVal("clickAnimEnabled") ?? readVal("click-anim-enabled"),
      true,
    )
    const targetBuildingId = asStr(
      readVal("targetBuildingId") ?? readVal("target-building") ?? node.parentId,
    )
    const initialExpand = asBool(readVal("initialExpand") ?? readVal("initial-expand"), false)
    const targetBuildingNode = targetBuildingId
      ? allNodes.find((n) => n.id === targetBuildingId)
      : undefined
    const directT8Children = targetBuildingNode
      ? resolveDirectT8Children(targetBuildingNode, allNodes)
      : []
    const hasBuildingChildren = directT8Children.length > 0
    const rawBindings = props.layerBindings ?? props.floorBindings ?? props["floor-bindings"]
    const bindings: string[] = Array.isArray(rawBindings)
      ? (rawBindings as unknown[]).map((x) => String(x ?? ""))
      : [""]
    const expandSpeed = asNum(readVal("expandSpeed"), 5)
    const collapseSpeed = asNum(readVal("collapseSpeed"), 5)
    const expandDistance = asNum(readVal("expandDistance"), 2)
    const selectMode =
      asStr(readVal("selectMode"), "verticalLift") === "drawerPull" ? "drawerPull" : "verticalLift"
    const selectSpeed = asNum(readVal("selectSpeed"), 5)
    const resetSpeed = asNum(readVal("resetSpeed"), 5)
    const easing = asStr(readVal("liftEasingName") ?? readVal("easing"), "Cubic.easeIn")
    const drawerOutEasing = asStr(readVal("pullEasingName") ?? readVal("drawerOutEasing"), "Cubic.easeOut")
    const drawerInEasing = asStr(readVal("pushEasingName") ?? readVal("drawerInEasing"), "Cubic.easeOut")
    const selectDistance = asNum(readVal("selectDistance"), 20)
    const pullDistanceXz = asVec2(
      readVal("pullDistanceXz") ?? readVal("pull-distance-xz") ?? readVal("pullDistance"),
      [0, 6],
    )
    const safeIdx = Math.min(activeClusterIdx, Math.max(0, bindings.length - 1))

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-testid="layer-anim-inspector">
        {renderCommonHeader()}
        <InspectorSection
          title="基础设置"
          open={isOpen("basic")}
          onOpenChange={(o) => setOpen("basic", o)}
          onReset={() =>
            patchProps({
              enable: true,
              allowClick: true,
              "allow-click": true,
              clickTrigger: true,
              "click-trigger": true,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="是否生效" disabled={disabled}>
              <Switch size="sm" checked={enable} disabled={disabled} onCheckedChange={(v) => patchProps({ enable: v })} />
            </PropertyRow>
            {enable && (
              <PropertyRow label="点击触发" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={allowClick}
                  disabled={disabled}
                  onCheckedChange={(v) =>
                    patchProps({ allowClick: v, "allow-click": v, clickTrigger: v, "click-trigger": v })
                  }
                />
              </PropertyRow>
            )}
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="分层设置"
          open={isOpen("layers")}
          onOpenChange={(o) => setOpen("layers", o)}
          onReset={() =>
            patchProps({
              targetBuildingId: node.parentId ?? "",
              "target-building": node.parentId ?? "",
              initialExpand: false,
              "initial-expand": false,
              layerBindings: [""],
              floorBindings: [],
            })
          }
        >
          <div className="flex flex-col gap-1.5 px-2.5 py-2">
            <div title="目标建筑 ID">
              <PropertyRow label="目标建筑" disabled={disabled}>
                <Select
                  value={targetBuildingId || "__none__"}
                  disabled={disabled}
                  onValueChange={(v) => {
                    const nextId = v === "__none__" ? "" : v
                    patchProps({ targetBuildingId: nextId, "target-building": nextId })
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label="目标建筑节点ID"
                    className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                  >
                    <SelectValue placeholder="请选择目标建筑" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__" className="text-xs">无</SelectItem>
                    {selectableSceneObjects.map((obj) => (
                      <SelectItem key={obj.id} value={obj.id} className="text-xs">
                        {obj.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>
            </div>
            {targetBuildingNode && !hasBuildingChildren && (
              <div
                role="alert"
                className="rounded-[2px] border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300"
              >
                目标建筑需满足 楼栋 &gt; 楼层 &gt; 物体 层级结构
              </div>
            )}
            <PropertyRow label="初始展开" disabled={disabled}>
              <Switch
                size="sm"
                aria-label="初始展开"
                checked={initialExpand}
                disabled={disabled}
                onCheckedChange={(v) => patchProps({ initialExpand: v, "initial-expand": v })}
              />
            </PropertyRow>
            <ClusterToolbar
              layout={clusterLayout}
              onLayoutChange={setClusterLayout}
              addLabel="添加"
              disabled={disabled}
              onAdd={() => {
                const next = [...bindings, ""]
                patchProps({ layerBindings: next, floorBindings: next })
                setActiveClusterIdx(next.length - 1)
              }}
              onClear={() => {
                patchProps({ layerBindings: [""], floorBindings: [] })
                setActiveClusterIdx(0)
              }}
            />
            {clusterLayout === "tab" && bindings.length > 0 && (
              <div className="flex flex-wrap gap-1 pb-1">
                {bindings.map((_, idx) => (
                  <Button
                    key={idx}
                    type="button"
                    size="xs"
                    variant={idx === safeIdx ? "secondary" : "ghost"}
                    className="h-5 px-1.5 text-[10px]"
                    onClick={() => setActiveClusterIdx(idx)}
                  >
                    分层{idx + 1}
                  </Button>
                ))}
              </div>
            )}
            {(clusterLayout === "list" ? bindings.map((v, i) => [v, i] as const) : [[bindings[safeIdx] ?? "", safeIdx] as const]).map(
              ([val, idx]) => {
                const legacyBound =
                  val && !directT8Children.some((c) => c.id === val)
                    ? allNodes.find((n) => n.id === val)
                    : undefined
                return (
                  <div key={idx} className="flex items-center gap-1 rounded-[2px] border border-border/70 p-1.5">
                    <span className="w-12 shrink-0 text-[11px] text-muted-foreground">绑定元素</span>
                    <Select
                      value={val || "__none__"}
                      disabled={disabled}
                      onValueChange={(nextId) => {
                        const resolved = nextId === "__none__" ? "" : nextId
                        const next = bindings.map((item, i) => (i === idx ? resolved : item))
                        patchProps({ layerBindings: next, floorBindings: next })
                      }}
                    >
                      <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                        <SelectValue placeholder="请选择..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__" className="text-xs">请选择...</SelectItem>
                        {legacyBound && (
                          <SelectItem value={legacyBound.id} className="text-xs">
                            {legacyBound.name}
                          </SelectItem>
                        )}
                        {directT8Children.map((obj) => (
                          <SelectItem key={obj.id} value={obj.id} className="text-xs">
                            {obj.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {bindings.length > 1 && (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() => {
                          const next = bindings.filter((_, i) => i !== idx)
                          patchProps({ layerBindings: next, floorBindings: next })
                        }}
                      >
                        <Trash2 className="size-3 text-muted-foreground" />
                      </Button>
                    )}
                  </div>
                )
              },
            )}
          </div>
        </InspectorSection>

        <InspectorSection
          title="初始展开动画"
          open={isOpen("expand")}
          onOpenChange={(o) => setOpen("expand", o)}
          onReset={() =>
            patchProps({
              expandSpeed: 5,
              collapseSpeed: 5,
              expandDistance: 2,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SliderNumberRow
              id={`layer-exp-speed-${node.id}`}
              label="展开速度"
              value={expandSpeed}
              min={0.1}
              max={20}
              step={0.1}
              disabled={disabled}
              onCommit={(v) => patchProps({ expandSpeed: v })}
            />
            <SliderNumberRow
              id={`layer-col-speed-${node.id}`}
              label="收缩速度"
              value={collapseSpeed}
              min={0.1}
              max={20}
              step={0.1}
              disabled={disabled}
              onCommit={(v) => patchProps({ collapseSpeed: v })}
            />
            <SliderNumberRow
              id={`layer-exp-dist-${node.id}`}
              label="展开距离"
              value={expandDistance}
              min={0}
              max={100}
              step={0.2}
              disabled={disabled}
              onCommit={(v) => patchProps({ expandDistance: v })}
            />
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="选中动画"
          open={isOpen("select")}
          onOpenChange={(o) => setOpen("select", o)}
          dimmed={!clickAnimEnabled}
          switchControl={{
            checked: clickAnimEnabled,
            disabled,
            ariaLabel: "选中动画",
            onCheckedChange: (v) =>
              patchProps({ clickAnimEnabled: v, "click-anim-enabled": v }),
          }}
          onReset={() =>
            patchProps({
              clickAnimEnabled: true,
              "click-anim-enabled": true,
              selectMode: "verticalLift",
              selectSpeed: 5,
              resetSpeed: 5,
              easing: "Cubic.easeIn",
              liftEasingName: "Cubic.easeIn",
              drawerOutEasing: "Cubic.easeOut",
              pullEasingName: "Cubic.easeOut",
              drawerInEasing: "Cubic.easeOut",
              pushEasingName: "Cubic.easeOut",
              selectDistance: 20,
              pullDistanceXz: [0, 6],
              "pull-distance-xz": [0, 6],
              pullDistance: [0, 6],
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="动画类型" disabled={disabled || !clickAnimEnabled}>
              <Select
                value={selectMode}
                disabled={disabled || !clickAnimEnabled}
                onValueChange={(v) => patchProps({ selectMode: v })}
              >
                <SelectTrigger size="sm" aria-label="单层选中方式" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="verticalLift" className="text-xs">垂直抬起</SelectItem>
                  <SelectItem value="drawerPull" className="text-xs">抽屉拉出</SelectItem>
                </SelectContent>
              </Select>
            </PropertyRow>
            {selectMode === "verticalLift" ? (
              <>
                <SliderNumberRow
                  id={`layer-lift-speed-${node.id}`}
                  label="抬起速度"
                  value={selectSpeed}
                  min={0.1}
                  max={20}
                  step={0.1}
                  disabled={disabled || !clickAnimEnabled}
                  onCommit={(v) => patchProps({ selectSpeed: v })}
                />
                <PropertyRow label="抬起缓动动画" disabled={disabled || !clickAnimEnabled}>
                  <Select
                    value={easing}
                    disabled={disabled || !clickAnimEnabled}
                    onValueChange={(v) => patchProps({ easing: v, liftEasingName: v })}
                  >
                    <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EASING_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value} className="text-xs">{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </PropertyRow>
                <SliderNumberRow
                  id={`layer-lift-dist-${node.id}`}
                  label="楼层抬升距离"
                  value={selectDistance}
                  min={0.1}
                  max={200}
                  step={0.2}
                  disabled={disabled || !clickAnimEnabled}
                  onCommit={(v) => patchProps({ selectDistance: v })}
                />
              </>
            ) : (
              <>
                <SliderNumberRow
                  id={`layer-pull-speed-${node.id}`}
                  label="拉出速度"
                  value={selectSpeed}
                  min={0.1}
                  max={20}
                  step={0.1}
                  disabled={disabled || !clickAnimEnabled}
                  onCommit={(v) => patchProps({ selectSpeed: v })}
                />
                <SliderNumberRow
                  id={`layer-push-speed-${node.id}`}
                  label="推回速度"
                  value={resetSpeed}
                  min={0.1}
                  max={20}
                  step={0.1}
                  disabled={disabled || !clickAnimEnabled}
                  onCommit={(v) => patchProps({ resetSpeed: v })}
                />
                <PropertyRow label="拉出缓动动画" disabled={disabled || !clickAnimEnabled}>
                  <Select
                    value={drawerOutEasing}
                    disabled={disabled || !clickAnimEnabled}
                    onValueChange={(v) => patchProps({ drawerOutEasing: v, pullEasingName: v })}
                  >
                    <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EASING_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value} className="text-xs">{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </PropertyRow>
                <PropertyRow label="推回缓动动画" disabled={disabled || !clickAnimEnabled}>
                  <Select
                    value={drawerInEasing}
                    disabled={disabled || !clickAnimEnabled}
                    onValueChange={(v) => patchProps({ drawerInEasing: v, pushEasingName: v })}
                  >
                    <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EASING_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value} className="text-xs">{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </PropertyRow>
                <PropertyRow label="楼层拉出距离" disabled={disabled || !clickAnimEnabled}>
                  <div className="grid w-full grid-cols-2 gap-1">
                    <ValidatedNumberInput
                      id={`layer-pull-x-${node.id}`}
                      value={pullDistanceXz[0]}
                      min={-200}
                      max={200}
                      step={0.5}
                      prefix="X"
                      disabled={disabled || !clickAnimEnabled}
                      onCommit={(v) =>
                        patchProps({
                          pullDistanceXz: [v, pullDistanceXz[1]],
                          "pull-distance-xz": [v, pullDistanceXz[1]],
                        })
                      }
                    />
                    <ValidatedNumberInput
                      id={`layer-pull-z-${node.id}`}
                      value={pullDistanceXz[1]}
                      min={-200}
                      max={200}
                      step={0.5}
                      prefix="Z"
                      disabled={disabled || !clickAnimEnabled}
                      onCommit={(v) =>
                        patchProps({
                          pullDistanceXz: [pullDistanceXz[0], v],
                          "pull-distance-xz": [pullDistanceXz[0], v],
                        })
                      }
                    />
                  </div>
                </PropertyRow>
              </>
            )}
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  if (node.kind === "explodeAnimation") {
    const enable = asBool(readVal("enable"), true)
    const rawBindings = props.fragmentBindings ?? props["boom-bindings"]
    const bindings: string[] = Array.isArray(rawBindings)
      ? (rawBindings as unknown[]).map((x) => String(x ?? ""))
      : [""]
    const targetGroupId = asStr(readVal("targetGroupId") ?? readVal("target-group") ?? node.parentId)
    const targetGroupNode = targetGroupId ? allNodes.find((n) => n.id === targetGroupId) : undefined
    const directT8Fragments = targetGroupNode
      ? resolveDirectT8Children(targetGroupNode, allNodes)
      : []
    const explodeSpeed = asNum(readVal("explodeSpeed"), 5)
    const explodeEasing = asStr(readVal("explodeEasingName") ?? readVal("explodeEasing"), "none")
    const gatherSpeed = asNum(readVal("gatherSpeed"), 5)
    const gatherEasing = asStr(readVal("gatherEasingName") ?? readVal("gatherEasing"), "none")
    const distanceFactor = asNum(readVal("distanceFactor"), 1)
    const exploded = asBool(readVal("exploded"), false)
    const safeIdx = Math.min(activeClusterIdx, Math.max(0, bindings.length - 1))

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-testid="explode-anim-inspector">
        {renderCommonHeader()}
        <InspectorSection
          title="基础设置"
          open={isOpen("basic")}
          onOpenChange={(o) => setOpen("basic", o)}
          onReset={() =>
            patchProps({
              enable: true,
              targetGroupId: node.parentId ?? "",
              "target-group": node.parentId ?? "",
              fragmentBindings: [""],
              exploded: false,
            })
          }
        >
          <div className="flex flex-col gap-1.5 px-2.5 py-2">
            <PropertyRow label="是否生效" disabled={disabled}>
              <Switch size="sm" checked={enable} disabled={disabled} onCheckedChange={(v) => patchProps({ enable: v })} />
            </PropertyRow>
            <PropertyRow label="目标模型组" disabled={disabled}>
              <Select
                value={targetGroupId || "__none__"}
                disabled={disabled}
                onValueChange={(v) => {
                  const nextId = v === "__none__" ? "" : v
                  patchProps({ targetGroupId: nextId, "target-group": nextId })
                }}
              >
                <SelectTrigger size="sm" aria-label="目标模型组ID" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue placeholder="请选择目标模型组" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__" className="text-xs">无</SelectItem>
                  {selectableSceneObjects.map((obj) => (
                    <SelectItem key={obj.id} value={obj.id} className="text-xs">
                      {obj.name} ({obj.kind})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PropertyRow>
            <div className="text-[11px] font-medium text-muted-foreground">碎片</div>
            <ClusterToolbar
              layout={clusterLayout}
              onLayoutChange={setClusterLayout}
              addLabel="添加"
              disabled={disabled}
              onAdd={() => {
                const next = [...bindings, ""]
                patchProps({ fragmentBindings: next })
                setActiveClusterIdx(next.length - 1)
              }}
              onClear={() => {
                patchProps({ fragmentBindings: [""] })
                setActiveClusterIdx(0)
              }}
            />
            {clusterLayout === "tab" && bindings.length > 0 && (
              <div className="flex flex-wrap gap-1 pb-1">
                {bindings.map((_, idx) => (
                  <Button
                    key={idx}
                    type="button"
                    size="xs"
                    variant={idx === safeIdx ? "secondary" : "ghost"}
                    className="h-5 px-1.5 text-[10px]"
                    onClick={() => setActiveClusterIdx(idx)}
                  >
                    碎片{idx + 1}
                  </Button>
                ))}
              </div>
            )}
            {(clusterLayout === "list" ? bindings.map((v, i) => [v, i] as const) : [[bindings[safeIdx] ?? "", safeIdx] as const]).map(
              ([val, idx]) => {
                const legacyFrag =
                  val && !directT8Fragments.some((c) => c.id === val)
                    ? allNodes.find((n) => n.id === val)
                    : undefined
                return (
                  <div key={idx} className="flex items-center gap-1 rounded-[2px] border border-border/70 p-1.5">
                    <span className="w-12 shrink-0 text-[11px] text-muted-foreground">绑定元素</span>
                    <Select
                      value={val || "__none__"}
                      disabled={disabled}
                      onValueChange={(nextId) => {
                        const next = bindings.map((item, i) => (i === idx ? (nextId === "__none__" ? "" : nextId) : item))
                        patchProps({ fragmentBindings: next })
                      }}
                    >
                      <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                        <SelectValue placeholder="请选择..." />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__" className="text-xs">请选择...</SelectItem>
                        {legacyFrag && (
                          <SelectItem value={legacyFrag.id} className="text-xs">
                            {legacyFrag.name}
                          </SelectItem>
                        )}
                        {directT8Fragments.map((obj) => (
                          <SelectItem key={obj.id} value={obj.id} className="text-xs">
                            {obj.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {bindings.length > 1 && (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() => patchProps({ fragmentBindings: bindings.filter((_, i) => i !== idx) })}
                      >
                        <Trash2 className="size-3 text-muted-foreground" />
                      </Button>
                    )}
                  </div>
                )
              },
            )}
            <div className="flex items-center gap-1.5 pt-1">
              <Button
                type="button"
                size="xs"
                variant={exploded ? "secondary" : "outline"}
                disabled={disabled}
                onClick={() => patchProps({ exploded: true }, "触发爆炸")}
              >
                开启爆炸
              </Button>
              <Button
                type="button"
                size="xs"
                variant={!exploded ? "secondary" : "outline"}
                disabled={disabled}
                onClick={() => patchProps({ exploded: false }, "关闭爆炸")}
              >
                聚集复原
              </Button>
            </div>
          </div>
        </InspectorSection>

        <InspectorSection
          title="动画"
          open={isOpen("explodeAnim")}
          onOpenChange={(o) => setOpen("explodeAnim", o)}
          onReset={() =>
            patchProps({
              explodeSpeed: 5,
              explodeEasing: "none",
              explodeEasingName: "none",
              gatherSpeed: 5,
              gatherEasing: "none",
              gatherEasingName: "none",
              distanceFactor: 1,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SliderNumberRow
              id={`exp-speed-${node.id}`}
              label="爆炸速度"
              value={explodeSpeed}
              min={0}
              max={10}
              step={0.1}
              disabled={disabled}
              onCommit={(v) => patchProps({ explodeSpeed: v })}
            />
            <PropertyRow label="缓动方式" disabled={disabled}>
              <Select
                value={explodeEasing}
                onValueChange={(v) => patchProps({ explodeEasing: v, explodeEasingName: v })}
              >
                <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EASING_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value} className="text-xs">{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PropertyRow>
            <SliderNumberRow
              id={`gather-speed-${node.id}`}
              label="聚集速度"
              value={gatherSpeed}
              min={0}
              max={10}
              step={0.1}
              disabled={disabled}
              onCommit={(v) => patchProps({ gatherSpeed: v })}
            />
            <PropertyRow label="缓动方式" disabled={disabled}>
              <Select
                value={gatherEasing}
                onValueChange={(v) => patchProps({ gatherEasing: v, gatherEasingName: v })}
              >
                <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {EASING_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value} className="text-xs">{opt.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PropertyRow>
            <SliderNumberRow
              id={`dist-factor-${node.id}`}
              label="爆炸距离系数"
              tooltip={SHANHAIBI_TOOLTIPS.boomDistanceFactor}
              inputAriaLabel="拆解距离倍率"
              value={distanceFactor}
              min={0.1}
              max={20}
              step={0.1}
              disabled={disabled}
              onCommit={(v) => patchProps({ distanceFactor: v })}
            />
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  if (node.kind === "carouselAnimation") {
    const switchPerspective = asBool(
      readVal("switchPerspective") ?? readVal("switch-perspective"),
      false,
    )
    const selectCameraId = asStr(readVal("selectCameraId") ?? readVal("select-camera"), "")
    const carouselCameras = cameras.filter((c) => c.kind !== "follow")
    const meshTreeChoices = selectableSceneObjects.filter((obj) => isMeshTreeChoice(obj))
    const playing = asBool(readVal("playing") ?? readVal("play-animation"), false)
    const loopAnim = asBool(readVal("loopAnim") ?? readVal("animation-loop"), true)
    const intervalSec = asNum(readVal("intervalSec") ?? readVal("interval-sec"), 3)
    const groups = readCarouselGroupsFromProps(props)
    const safeIdx = Math.min(activeClusterIdx, Math.max(0, groups.length - 1))

    const commitGroups = (next: typeof groups) => {
      onPatchNode(
        (prev) => ({ ...prev, props: writeCarouselGroupsToProps(prev.props, next) }),
        "更新轮播物体组",
      )
    }

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-testid="carousel-anim-inspector">
        {renderCommonHeader()}
        <InspectorSection
          title="基础设置"
          open={isOpen("basic")}
          onOpenChange={(o) => setOpen("basic", o)}
          onReset={() =>
            patchProps({
              switchPerspective: false,
              "switch-perspective": false,
              selectCameraId: "",
              "select-camera": "",
              playing: false,
              "play-animation": false,
              loopAnim: true,
              "animation-loop": true,
              intervalSec: 3,
              "interval-sec": 3,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="切换视角" disabled={disabled}>
              <Switch
                size="sm"
                checked={switchPerspective}
                disabled={disabled}
                onCheckedChange={(v) =>
                  patchProps({ switchPerspective: v, "switch-perspective": v })
                }
              />
            </PropertyRow>
            {switchPerspective && (
              <PropertyRow label="选择相机" disabled={disabled}>
                <Select
                  value={selectCameraId || "__main__"}
                  disabled={disabled}
                  onValueChange={(v) => {
                    const camId = v === "__main__" ? "" : v
                    patchProps({ selectCameraId: camId, "select-camera": camId })
                  }}
                >
                  <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                    <SelectValue placeholder="默认主相机" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__main__" className="text-xs">默认主相机</SelectItem>
                    {carouselCameras.map((c) => (
                      <SelectItem key={c.id} value={c.id} className="text-xs">
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>
            )}
            <PropertyRow label="播放动画" disabled={disabled}>
              <Switch
                size="sm"
                checked={playing}
                disabled={disabled}
                onCheckedChange={(v) => patchProps({ playing: v, "play-animation": v })}
              />
            </PropertyRow>
            <PropertyRow label="循环播放" disabled={disabled}>
              <Switch
                size="sm"
                checked={loopAnim}
                disabled={disabled}
                onCheckedChange={(v) => patchProps({ loopAnim: v, "animation-loop": v })}
              />
            </PropertyRow>
            <PropertyRow label="轮播间隔" disabled={disabled}>
              <ValidatedNumberInput
                id={`carousel-interval-${node.id}`}
                value={intervalSec}
                min={0.1}
                max={300}
                step={0.5}
                suffix="秒"
                disabled={disabled}
                onCommit={(v) => patchProps({ intervalSec: v, "interval-sec": v })}
              />
            </PropertyRow>

            <div className="mt-1 border-t border-border/60 pt-2">
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">选择物体</div>
              <ClusterToolbar
                layout={clusterLayout}
                onLayoutChange={setClusterLayout}
                addLabel="添加"
                disabled={disabled}
                onAdd={() => {
                  const next = [
                    ...groups,
                    {
                      id: `group-${groups.length + 1}`,
                      name: `物体组${groups.length + 1}`,
                      targetIds: [],
                      perspectiveKind: 0 as const,
                      perspectiveValues: [],
                    },
                  ]
                  commitGroups(next)
                  setActiveClusterIdx(next.length - 1)
                }}
                onClear={() => {
                  commitGroups([
                    {
                      id: "group-1",
                      name: "物体组1",
                      targetIds: [],
                      perspectiveKind: 0,
                      perspectiveValues: [],
                    },
                  ])
                  setActiveClusterIdx(0)
                }}
              />
              {clusterLayout === "tab" && (
                <div className="flex flex-wrap gap-1 pb-1.5">
                  {groups.map((grp, idx) => (
                    <Button
                      key={grp.id}
                      type="button"
                      size="xs"
                      variant={idx === safeIdx ? "secondary" : "ghost"}
                      className="h-5 px-1.5 text-[10px]"
                      onClick={() => setActiveClusterIdx(idx)}
                    >
                      {grp.name}
                    </Button>
                  ))}
                </div>
              )}
              {(clusterLayout === "list" ? groups.map((g, i) => [g, i] as const) : [[groups[safeIdx], safeIdx] as const]).map(
                ([grp, idx]) => {
                  const hasPersp = (grp.perspectiveKind ?? 0) > 0 && (grp.perspectiveValues?.length ?? 0) >= 6
                  return (
                    <div key={grp.id} className="flex flex-col gap-1.5 rounded-[2px] border border-border/70 p-1.5">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] font-medium">{grp.name}</span>
                        <div className="flex items-center gap-0.5">
                          <Button
                            type="button"
                            size="icon-xs"
                            variant="ghost"
                            disabled={disabled}
                            aria-label={`复制 ${grp.name}`}
                            onClick={() =>
                              commitGroups([
                                ...groups,
                                {
                                  id: `group-${groups.length + 1}`,
                                  name: `物体组${groups.length + 1}`,
                                  targetIds: [...grp.targetIds],
                                  perspectiveKind: grp.perspectiveKind ?? 0,
                                  perspectiveValues: [...(grp.perspectiveValues ?? [])],
                                },
                              ])
                            }
                          >
                            <Copy className="size-3" />
                          </Button>
                          {groups.length > 1 && (
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost"
                              disabled={disabled}
                              aria-label={`删除 ${grp.name}`}
                              onClick={() => commitGroups(groups.filter((_, i) => i !== idx))}
                            >
                              <Trash2 className="size-3" />
                            </Button>
                          )}
                        </div>
                      </div>
                      <PropertyRow label="物体" disabled={disabled}>
                        <div className="flex flex-wrap gap-1">
                          {meshTreeChoices.length === 0 ? (
                            <span className="text-[11px] text-muted-foreground">请选择...（暂无场景物体）</span>
                          ) : (
                            meshTreeChoices.map((obj) => {
                              const selected = grp.targetIds.includes(obj.id)
                              return (
                                <Button
                                  key={obj.id}
                                  type="button"
                                  size="xs"
                                  variant={selected ? "secondary" : "outline"}
                                  disabled={disabled}
                                  className="h-5 px-1.5 text-[10px]"
                                  onClick={() => {
                                    const nextTargets = selected
                                      ? grp.targetIds.filter((tid) => tid !== obj.id)
                                      : [...grp.targetIds, obj.id]
                                    commitGroups(
                                      groups.map((item, i) =>
                                        i === idx ? { ...item, targetIds: nextTargets } : item,
                                      ),
                                    )
                                  }}
                                >
                                  {obj.name}
                                </Button>
                              )
                            })
                          )}
                        </div>
                      </PropertyRow>
                      <PropertyRow label="预设视角" disabled={disabled}>
                        <div className="flex flex-wrap items-center gap-1">
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={disabled}
                            className="h-5 px-1.5 text-[10px]"
                            onClick={() => {
                              const targetCam =
                                carouselCameras.find((c) => c.id === selectCameraId) ?? cameras[0]
                              const pose = activeCameraPose ??
                                targetCam?.pose ?? {
                                  position: [11, 8.5, 13] as TwinVector3,
                                  target: [0, 0.7, 0] as TwinVector3,
                                }
                              const vals = [...pose.position, ...pose.target]
                              commitGroups(
                                groups.map((item, i) =>
                                  i === idx
                                    ? { ...item, perspectiveKind: 1 as const, perspectiveValues: vals }
                                    : item,
                                ),
                              )
                            }}
                          >
                            获取当前视角
                          </Button>
                          {hasPersp && (
                            <>
                              <Button
                                type="button"
                                size="xs"
                                variant="secondary"
                                disabled={disabled || !onUpdateScene}
                                className="h-5 px-1.5 text-[10px]"
                                onClick={() => {
                                  const vals = grp.perspectiveValues ?? []
                                  if (vals.length < 6) return
                                  const pose: TwinCameraPose = {
                                    position: [vals[0]!, vals[1]!, vals[2]!],
                                    target: [vals[3]!, vals[4]!, vals[5]!],
                                  }
                                  onUpdateScene?.((prev) => {
                                    const targetCamId =
                                      selectCameraId ||
                                      prev.sceneSettings?.mainCameraId ||
                                      prev.cameras?.[0]?.id
                                    return {
                                      ...prev,
                                      camera: pose,
                                      ...(prev.cameras
                                        ? {
                                            cameras: prev.cameras.map((c) =>
                                              c.id === targetCamId ? { ...c, pose } : c,
                                            ),
                                          }
                                        : {}),
                                    }
                                  }, `切换轮播预设视角：${grp.name}`)
                                }}
                              >
                                切换到该视角
                              </Button>
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                disabled={disabled}
                                className="h-5 px-1 text-[10px]"
                                onClick={() =>
                                  commitGroups(
                                    groups.map((item, i) =>
                                      i === idx
                                        ? { ...item, perspectiveKind: 0 as const, perspectiveValues: [] }
                                        : item,
                                    ),
                                  )
                                }
                              >
                                清除
                              </Button>
                            </>
                          )}
                        </div>
                      </PropertyRow>
                    </div>
                  )
                },
              )}
            </div>
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  if (node.kind === "particleSystem") {
    const isParticleChild =
      props.particleRole === "particle" || props.particleRole === "particle-data"
    const isDataParticle = props.particleRole === "particle-data"
    if (isParticleChild) {
      const enable = asBool(readVal("enable"), true)
      const emitting = asBool(readVal("emitting"), true)
      const followMeshId = asStr(readVal("followMeshId") ?? readVal("follow-mesh"), "")
      const followCandidates = selectableSceneObjects.filter((obj) => isMeshTreeChoice(obj))
      const pos = node.position ?? [0, 0, 0]
      const rot = node.rotationDeg ?? [0, 0, 0]
      return (
        <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-testid="particle-child-inspector">
          {renderCommonHeader()}
          <InspectorSection
            title="基础设置"
            open={isOpen("basic")}
            onOpenChange={(o) => setOpen("basic", o)}
            onReset={() => {
              onPatchNode((prev) => ({
                ...prev,
                visible: true,
                props: {
                  ...prev.props,
                  enable: true,
                  emitting: true,
                  followMeshId: "",
                  "follow-mesh": "",
                },
              }))
              onPatchLayer?.({ hidden: false })
            }}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <PropertyRow label="是否显示" disabled={disabled}>
                <Switch
                  size="sm"
                  checked={enable && node.visible !== false}
                  disabled={disabled}
                  onCheckedChange={(v) =>
                    onPatchNode((prev) => ({
                      ...prev,
                      visible: v,
                      props: { ...prev.props, enable: v },
                    }))
                  }
                />
              </PropertyRow>
              <PropertyRow label="是否发射" disabled={disabled}>
                <Switch
                  size="sm"
                  aria-label="是否发射"
                  checked={emitting}
                  disabled={disabled}
                  onCheckedChange={(v) => patchProps({ emitting: v })}
                />
              </PropertyRow>
              <PropertyRow label="跟随物体" disabled={disabled}>
                <Select
                  value={followMeshId || "__none__"}
                  disabled={disabled}
                  onValueChange={(v) => {
                    const nextId = v === "__none__" ? "" : v
                    patchProps({ followMeshId: nextId, "follow-mesh": nextId })
                  }}
                >
                  <SelectTrigger size="sm" aria-label="跟随物体" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                    <SelectValue placeholder="不跟随" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__" className="text-xs">不跟随</SelectItem>
                    {followCandidates.map((obj) => (
                      <SelectItem key={obj.id} value={obj.id} className="text-xs">
                        {obj.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>
            </FieldGroup>
          </InspectorSection>
          <InspectorSection
            title="变换"
            open={isOpen("transform")}
            onOpenChange={(o) => setOpen("transform", o)}
            onReset={() =>
              onPatchNode(
                (prev) => ({
                  ...prev,
                  position: [0, 0, 0],
                  rotationDeg: [0, 0, 0],
                }),
                "重置自由粒子变换",
              )
            }
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              <Vec3FieldRow
                idPrefix={`pt-pos-${node.id}`}
                label="位置"
                value={pos}
                disabled={disabled || isDataParticle}
                onCommit={(v) => {
                  onPatchNode((prev) => ({ ...prev, position: v }), "移动自由粒子")
                  onPatchLayer?.({ center: v })
                }}
              />
              <Vec3FieldRow
                idPrefix={`pt-rot-${node.id}`}
                label="旋转"
                value={rot}
                min={-360}
                max={360}
                step={1}
                disabled={disabled}
                onCommit={(v) => onPatchNode((prev) => ({ ...prev, rotationDeg: v }), "旋转自由粒子")}
              />
            </FieldGroup>
          </InspectorSection>
        </div>
      )
    }

    const bodies = readParticleBodiesFromProps(props)
    const safeIdx = Math.min(activeClusterIdx, Math.max(0, bodies.length - 1))
    const useIndependentOrigin = asBool(
      readVal("useIndependentOrigin") ?? node.independentOrigin?.enabled,
      false,
    )
    const indepLonLatAlt = asVec3(
      readVal("independentOriginPoint") ?? [
        node.independentOrigin?.lon ?? 120,
        node.independentOrigin?.lat ?? 30.28,
        node.independentOrigin?.alt ?? 0,
      ],
      [120, 30.28, 0],
    )
    const originOptions =
      originPresets && originPresets.length > 0
        ? originPresets.map((p) => p.name).filter((name) => name.trim().length > 0)
        : ["位置1"]
    const safeOriginOptions = originOptions.length > 0 ? originOptions : ["位置1"]
    const rawOriginName = asStr(readVal("originPresetName"), "")
    const originPresetName =
      rawOriginName && safeOriginOptions.includes(rawOriginName)
        ? rawOriginName
        : (safeOriginOptions[0] ?? "位置1")
    const enable = asBool(readVal("enable"), true)
    const childParticles = allNodes.filter(
      (n) => n.parentId === node.id && n.kind === "particleSystem",
    )

    const commitBodies = (next: ParticleBodyConfig[]) => {
      onPatchNode(
        (prev) => ({
          ...prev,
          props: writeParticleBodiesToProps(prev.props, next),
        }),
        "更新粒子主体列表",
      )
    }

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-testid="particle-group-inspector">
        {renderCommonHeader()}
        <InspectorSection
          title="基础设置"
          open={isOpen("basic")}
          onOpenChange={(o) => setOpen("basic", o)}
          onReset={() =>
            onPatchNode((prev) => ({
              ...prev,
              visible: true,
              independentOrigin: {
                lon: prev.independentOrigin?.lon ?? 120,
                lat: prev.independentOrigin?.lat ?? 30.28,
                alt: prev.independentOrigin?.alt ?? 0,
                enabled: false,
              },
              props: {
                ...prev.props,
                enable: true,
                useIndependentOrigin: false,
                originPresetName: safeOriginOptions[0] ?? "位置1",
              },
            }))
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="使用独立原点" disabled={disabled}>
              <Switch
                size="sm"
                checked={useIndependentOrigin}
                disabled={disabled}
                onCheckedChange={(v) =>
                  onPatchNode((prev) => ({
                    ...prev,
                    independentOrigin: {
                      lon: prev.independentOrigin?.lon ?? indepLonLatAlt[0],
                      lat: prev.independentOrigin?.lat ?? indepLonLatAlt[1],
                      alt: prev.independentOrigin?.alt ?? indepLonLatAlt[2],
                      enabled: v,
                    },
                    props: { ...prev.props, useIndependentOrigin: v },
                  }))
                }
              />
            </PropertyRow>
            {!useIndependentOrigin ? (
              <PropertyRow label="选择原点" disabled={disabled}>
                <Select value={originPresetName} onValueChange={(v) => patchProps({ originPresetName: v })}>
                  <SelectTrigger size="sm" aria-label="选择原点" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                    <SelectValue placeholder={originPresetName}>{originPresetName}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {safeOriginOptions.map((name) => (
                      <SelectItem key={name} value={name} className="text-xs">
                        {name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>
            ) : (
              <PropertyRow label="经纬海拔" disabled={disabled}>
                <div className="grid w-full grid-cols-3 gap-1">
                  {(["经", "纬", "高"] as const).map((prefix, idx) => (
                    <ValidatedNumberInput
                      key={prefix}
                      id={`ps-indep-orig-${node.id}-${idx}`}
                      value={indepLonLatAlt[idx]!}
                      min={idx === 2 ? -10000 : -180}
                      max={idx === 2 ? 100000 : 180}
                      step={idx === 2 ? 1 : 0.001}
                      prefix={prefix}
                      disabled={disabled}
                      onCommit={(v) => {
                        const nextPt: TwinVector3 = [...indepLonLatAlt] as TwinVector3
                        nextPt[idx] = v
                        onPatchNode((prev) => ({
                          ...prev,
                          independentOrigin: {
                            enabled: true,
                            lon: nextPt[0],
                            lat: nextPt[1],
                            alt: nextPt[2],
                          },
                          props: { ...prev.props, independentOriginPoint: nextPt },
                        }))
                      }}
                    />
                  ))}
                </div>
              </PropertyRow>
            )}
            <PropertyRow label="是否显示" disabled={disabled}>
              <Switch
                size="sm"
                checked={enable && node.visible !== false}
                disabled={disabled}
                onCheckedChange={(v) => {
                  onPatchNode((prev) => ({ ...prev, visible: v, props: { ...prev.props, enable: v } }))
                }}
              />
            </PropertyRow>
            <div className="flex flex-wrap items-center justify-between gap-1 pt-1">
              <span className="text-[11px] text-muted-foreground">
                自由粒子：{childParticles.length} 个
              </span>
              {onStartParticleAuthoring && (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => onStartParticleAuthoring(node.id, node.name)}
                >
                  <Crosshair className="mr-1 size-3" />
                  放置自由粒子
                </Button>
              )}
            </div>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="粒子主体"
          open={isOpen("bodies")}
          onOpenChange={(o) => setOpen("bodies", o)}
          onReset={() => commitBodies([createDefaultParticleBody(0)])}
        >
          <div className="flex flex-col gap-2 px-2.5 py-2">
            <ClusterToolbar
              layout={clusterLayout}
              onLayoutChange={setClusterLayout}
              addLabel="添加"
              disabled={disabled}
              onDuplicate={() => {
                const cur = bodies[safeIdx] ?? bodies[0]
                if (!cur) return
                const cloned = {
                  ...structuredClone(cur),
                  id: `body-${Date.now().toString(36)}-${bodies.length + 1}`,
                  name: `主体 ${bodies.length + 1}`,
                }
                const next = [...bodies, cloned]
                setActiveClusterIdx(next.length - 1)
                commitBodies(next)
              }}
              onAdd={() => {
                const next = [
                  ...bodies,
                  createDefaultParticleBody(bodies.length, { name: `主体 ${bodies.length + 1}` }),
                ]
                commitBodies(next)
                setActiveClusterIdx(next.length - 1)
              }}
              onClear={() => {
                commitBodies([bodies[0]!])
                setActiveClusterIdx(0)
              }}
            />
            {clusterLayout === "tab" && (
              <div className="flex flex-wrap items-center gap-1">
                {bodies.map((b, idx) => (
                  <div key={b.id} className="flex items-center gap-0.5">
                    <Button
                      type="button"
                      size="xs"
                      variant={idx === safeIdx ? "secondary" : "ghost"}
                      className="h-5 px-2 text-[10px]"
                      onClick={() => setActiveClusterIdx(idx)}
                    >
                      {b.name}
                    </Button>
                    {idx === safeIdx && bodies.length > 1 && (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={disabled}
                        aria-label={`删除 ${b.name}`}
                        onClick={() => {
                          commitBodies(bodies.filter((_, i) => i !== idx))
                          setActiveClusterIdx(0)
                        }}
                      >
                        <Trash2 className="size-2.5 text-muted-foreground" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {(clusterLayout === "list"
              ? bodies.map((b, i) => [b, i] as const)
              : [[bodies[safeIdx]!, safeIdx] as const]
            ).map(([bItem, bIdx]) => {
              const body = bItem
              const patchBody = (patch: Partial<ParticleBodyConfig>, label = "更新粒子参数") => {
                const next = bodies.map((item, i) => (i === bIdx ? { ...item, ...patch } : item))
                onPatchNode(
                  (prev) => ({
                    ...prev,
                    props: writeParticleBodiesToProps(prev.props, next),
                  }),
                  label,
                )
              }
              const noiseVec3 = body.noiseStrengthVec3 ?? [
                body.noiseStrength,
                body.noiseStrength,
                body.noiseStrength,
              ]
              const minScaleVec2 = body.minScaleVec2 ?? [body.minScale, body.minScale]
              const maxScaleVec2 = body.maxScaleVec2 ?? [body.maxScale, body.maxScale]
              const spriteCellVec2 = body.spriteCell ?? [body.spriteCellSize, body.spriteCellSize]
              const isBillboardBased = body.isBillboardBased ?? true
              return (
              <div
                key={body.id}
                className={
                  clusterLayout === "list"
                    ? "flex flex-col gap-1.5 rounded-[2px] border border-border/70 p-1.5"
                    : "contents"
                }
              >
                {clusterLayout === "list" && (
                  <div className="flex items-center justify-between gap-1 border-b border-border/50 pb-1">
                    <span className="text-[11px] font-medium">{body.name}</span>
                    <div className="flex items-center gap-0.5">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        disabled={disabled}
                        aria-label={`复制 ${body.name}`}
                        onClick={() => {
                          const cloned = {
                            ...structuredClone(body),
                            id: `body-${Date.now().toString(36)}-${bodies.length + 1}`,
                            name: `主体 ${bodies.length + 1}`,
                          }
                          commitBodies([...bodies, cloned])
                        }}
                      >
                        <Copy className="size-3" />
                      </Button>
                      {bodies.length > 1 && (
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          disabled={disabled}
                          aria-label={`删除 ${body.name}`}
                          onClick={() => {
                            commitBodies(bodies.filter((_, i) => i !== bIdx))
                            setActiveClusterIdx(0)
                          }}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                      )}
                    </div>
                  </div>
                )}

            <FieldGroup className="gap-1.5">
              <PropertyRow label="是否使用GPU" disabled={disabled}>
                <Switch size="sm" aria-label="是否使用GPU" checked={body.useGpu} disabled={disabled} onCheckedChange={(v) => patchBody({ useGpu: v })} />
              </PropertyRow>
              <PropertyRow label="容量" disabled={disabled}>
                <ValidatedNumberInput
                  id={`ps-cap-${node.id}`}
                  value={body.capacity}
                  min={1}
                  max={20000}
                  step={50}
                  integer
                  ariaLabel="容量"
                  disabled={disabled}
                  onCommit={(v) => patchBody({ capacity: v })}
                />
              </PropertyRow>
              <FxTexturePreviewField
                label="粒子贴图"
                ariaLabel="粒子贴图"
                value={body.textureUrl}
                fallbackUrl="/kits/effects/textures/ptex-016556038ca3.webp"
                presets={BUILTIN_PARTICLE_TEXTURES}
                disabled={disabled}
                onChange={(url) => patchBody({ textureUrl: url })}
              />
              <PropertyRow label="Y轴反向" disabled={disabled}>
                <Switch size="sm" aria-label="Y轴反向" checked={body.yInvert} disabled={disabled} onCheckedChange={(v) => patchBody({ yInvert: v })} />
              </PropertyRow>
              <PropertyRow label="开启朝向" disabled={disabled}>
                <Switch
                  size="sm"
                  aria-label="开启朝向"
                  checked={isBillboardBased}
                  disabled={disabled}
                  onCheckedChange={(v) =>
                    patchBody({ isBillboardBased: v, enableOrientation: v })
                  }
                />
              </PropertyRow>
              {isBillboardBased && (
                <PropertyRow label="面向模式" disabled={disabled}>
                  <Select
                    value={body.billboardMode}
                    onValueChange={(v) =>
                      patchBody({ billboardMode: v as ParticleBodyConfig["billboardMode"] })
                    }
                  >
                    <SelectTrigger size="sm" aria-label="面向模式" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="stretch" className="text-xs">拉伸</SelectItem>
                      <SelectItem value="always" className="text-xs">永远面向相机</SelectItem>
                      <SelectItem value="vertical" className="text-xs">垂直转向相机</SelectItem>
                    </SelectContent>
                  </Select>
                </PropertyRow>
              )}
              <PropertyRow label="预热周期" disabled={disabled}>
                <ValidatedNumberInput id={`ps-prewarm-c-${node.id}`} value={body.preWarmCycles} min={0} max={1000} step={1} disabled={disabled} onCommit={(v) => patchBody({ preWarmCycles: v })} />
              </PropertyRow>
              <PropertyRow label="预热步进" disabled={disabled}>
                <ValidatedNumberInput id={`ps-prewarm-s-${node.id}`} value={body.preWarmStepOffset} min={0.01} max={60} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ preWarmStepOffset: v })} />
              </PropertyRow>
              <PropertyRow label="初始最小旋转角度" disabled={disabled}>
                <ValidatedNumberInput id={`ps-minang-${node.id}`} value={body.minAngle} min={-360} max={360} step={5} disabled={disabled} onCommit={(v) => patchBody({ minAngle: v })} />
              </PropertyRow>
              <PropertyRow label="初始最大旋转角度" disabled={disabled}>
                <ValidatedNumberInput id={`ps-maxang-${node.id}`} value={body.maxAngle} min={-360} max={360} step={5} disabled={disabled} onCommit={(v) => patchBody({ maxAngle: v })} />
              </PropertyRow>
              <SliderNumberRow id={`ps-speed-${node.id}`} label="更新速度" value={body.updateSpeed} min={0.001} max={0.2} step={0.001} disabled={disabled} onCommit={(v) => patchBody({ updateSpeed: v })} />
              <Vec3FieldRow idPrefix={`ps-grav-${node.id}`} label="重力" value={body.gravity} min={-100} max={100} step={0.2} disabled={disabled} onCommit={(v) => patchBody({ gravity: v })} />
              <Vec3FieldRow
                idPrefix={`ps-noise-str-${node.id}`}
                label="噪点强度"
                value={noiseVec3}
                min={0}
                max={100}
                step={0.5}
                disabled={disabled}
                onCommit={(v) => patchBody({ noiseStrengthVec3: v, noiseStrength: v[0] })}
              />
              <PropertyRow label="混合模式" disabled={disabled}>
                <Select
                  value={body.blendMode}
                  onValueChange={(v) => patchBody({ blendMode: v as ParticleBodyConfig["blendMode"] })}
                >
                  <SelectTrigger size="sm" aria-label="混合模式" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {BLEND_MODE_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value} className="text-xs">{opt.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>
            </FieldGroup>

            {/* 发射器 */}
            <div className="mt-1 border-t border-border/60 pt-2">
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">发射器</div>
              <FieldGroup className="gap-1.5">
                <Vec3FieldRow idPrefix={`ps-epos-${node.id}`} label="位置" value={body.emitterPosition} disabled={disabled} onCommit={(v) => patchBody({ emitterPosition: v })} />
                <PropertyRow label="发射器类型" disabled={disabled}>
                  <Select
                    value={body.emitterShape}
                    onValueChange={(v) =>
                      patchBody({ emitterShape: v as ParticleBodyConfig["emitterShape"] })
                    }
                  >
                    <SelectTrigger size="sm" aria-label="发射器类型" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EMITTER_SHAPE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value} className="text-xs">{opt.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </PropertyRow>
                {body.emitterShape === "box" && (
                  <>
                    <Vec3FieldRow idPrefix={`ps-mdir-${node.id}`} label="最小方向" value={body.minDirection} min={-50} max={50} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ minDirection: v })} />
                    <Vec3FieldRow idPrefix={`ps-xdir-${node.id}`} label="最大方向" value={body.maxDirection} min={-50} max={50} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ maxDirection: v })} />
                    <Vec3FieldRow idPrefix={`ps-mpos-${node.id}`} label="最小发射位置" value={body.minEmitBox} min={-100} max={100} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ minEmitBox: v })} />
                    <Vec3FieldRow idPrefix={`ps-xpos-${node.id}`} label="最大发射位置" value={body.maxEmitBox} min={-100} max={100} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ maxEmitBox: v })} />
                  </>
                )}
                {body.emitterShape === "point" && (
                  <>
                    <Vec3FieldRow idPrefix={`ps-pt-mdir-${node.id}`} label="最小方向" value={body.minDirection} min={-50} max={50} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ minDirection: v })} />
                    <Vec3FieldRow idPrefix={`ps-pt-xdir-${node.id}`} label="最大方向" value={body.maxDirection} min={-50} max={50} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ maxDirection: v })} />
                  </>
                )}
                {body.emitterShape === "cone" && (
                  <>
                    <PropertyRow label="锥形半径" disabled={disabled}><ValidatedNumberInput id={`ps-cr-${node.id}`} value={body.coneRadius} min={0.05} max={200} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ coneRadius: v })} /></PropertyRow>
                    <PropertyRow label="锥形角度" disabled={disabled}><ValidatedNumberInput id={`ps-ca-${node.id}`} value={body.coneAngle} min={0} max={360} step={1} disabled={disabled} onCommit={(v) => patchBody({ coneAngle: v })} /></PropertyRow>
                    <PropertyRow label="锥形区域覆盖率" disabled={disabled}><ValidatedNumberInput id={`ps-crr-${node.id}`} value={body.coneRadiusRange} min={0} max={1} step={0.05} disabled={disabled} onCommit={(v) => patchBody({ coneRadiusRange: v })} /></PropertyRow>
                    <PropertyRow label="锥形高度覆盖率" disabled={disabled}><ValidatedNumberInput id={`ps-chr-${node.id}`} value={body.coneHeightRange} min={0} max={1} step={0.05} disabled={disabled} onCommit={(v) => patchBody({ coneHeightRange: v })} /></PropertyRow>
                    <PropertyRow label="仅出生点发射" disabled={disabled}><Switch size="sm" aria-label="仅出生点发射" checked={body.emitFromSpawnPointOnly} disabled={disabled} onCheckedChange={(v) => patchBody({ emitFromSpawnPointOnly: v })} /></PropertyRow>
                    <PropertyRow label="发射方向扰动" disabled={disabled}><ValidatedNumberInput id={`ps-cdr-${node.id}`} value={body.directionRandomizer} min={0} max={10} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ directionRandomizer: v })} /></PropertyRow>
                  </>
                )}
                {body.emitterShape === "cylinder" && (
                  <>
                    <PropertyRow label="圆柱半径" disabled={disabled}><ValidatedNumberInput id={`ps-cyr-${node.id}`} value={body.cylinderRadius} min={0.05} max={200} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ cylinderRadius: v })} /></PropertyRow>
                    <PropertyRow label="圆柱高度" disabled={disabled}><ValidatedNumberInput id={`ps-cyh-${node.id}`} value={body.cylinderHeight} min={0.05} max={200} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ cylinderHeight: v })} /></PropertyRow>
                    <PropertyRow label="柱状区域覆盖率" disabled={disabled}><ValidatedNumberInput id={`ps-cyrr-${node.id}`} value={body.cylinderRadiusRange} min={0} max={1} step={0.05} disabled={disabled} onCommit={(v) => patchBody({ cylinderRadiusRange: v })} /></PropertyRow>
                    <PropertyRow label="发射方向扰动" disabled={disabled}><ValidatedNumberInput id={`ps-cydr-${node.id}`} value={body.directionRandomizer} min={0} max={10} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ directionRandomizer: v })} /></PropertyRow>
                  </>
                )}
                {body.emitterShape === "hemisphere" && (
                  <>
                    <PropertyRow label="球半径" disabled={disabled}><ValidatedNumberInput id={`ps-hr-${node.id}`} value={body.hemisphericRadius} min={0.05} max={200} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ hemisphericRadius: v })} /></PropertyRow>
                    <PropertyRow label="半球区域覆盖率" disabled={disabled}><ValidatedNumberInput id={`ps-hrr-${node.id}`} value={body.hemisphericRadiusRange} min={0} max={1} step={0.05} disabled={disabled} onCommit={(v) => patchBody({ hemisphericRadiusRange: v })} /></PropertyRow>
                    <PropertyRow label="发射方向扰动" disabled={disabled}><ValidatedNumberInput id={`ps-hdr-${node.id}`} value={body.directionRandomizer} min={0} max={10} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ directionRandomizer: v })} /></PropertyRow>
                  </>
                )}
                {body.emitterShape === "sphere" && (
                  <>
                    <PropertyRow label="球半径" disabled={disabled}><ValidatedNumberInput id={`ps-sr-${node.id}`} value={body.sphereRadius} min={0.05} max={200} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ sphereRadius: v })} /></PropertyRow>
                    <PropertyRow label="球形区域覆盖率" disabled={disabled}><ValidatedNumberInput id={`ps-srr-${node.id}`} value={body.sphereRadiusRange} min={0} max={1} step={0.05} disabled={disabled} onCommit={(v) => patchBody({ sphereRadiusRange: v })} /></PropertyRow>
                    <PropertyRow label="发射方向扰动" disabled={disabled}><ValidatedNumberInput id={`ps-sdr-${node.id}`} value={body.directionRandomizer} min={0} max={10} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ directionRandomizer: v })} /></PropertyRow>
                  </>
                )}
              </FieldGroup>
            </div>

            {/* 发射 */}
            <div className="mt-1 border-t border-border/60 pt-2">
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">发射</div>
              <FieldGroup className="gap-1.5">
                {!body.useGpu && (
                  <>
                    <PropertyRow label="发射模式" disabled={disabled}>
                      <Select value={body.emitMode} onValueChange={(v) => patchBody({ emitMode: v as "continuous" | "once" })}>
                        <SelectTrigger size="sm" aria-label="发射模式" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="once" className="text-xs">发射一次</SelectItem>
                          <SelectItem value="continuous" className="text-xs">持续发射</SelectItem>
                        </SelectContent>
                      </Select>
                    </PropertyRow>
                    {body.emitMode === "once" && (
                      <PropertyRow label="单次发射数量" disabled={disabled}>
                        <ValidatedNumberInput
                          id={`ps-manual-cnt-${node.id}`}
                          ariaLabel="单次发射数量"
                          value={body.manualEmitCount ?? 100}
                          min={0}
                          max={20000}
                          step={10}
                          integer
                          disabled={disabled}
                          onCommit={(v) => patchBody({ manualEmitCount: v })}
                        />
                      </PropertyRow>
                    )}
                  </>
                )}
                <PropertyRow label="每帧最大发射数" disabled={disabled}><ValidatedNumberInput id={`ps-rate-${node.id}`} ariaLabel="每帧最大发射数" value={body.emitRate} min={0} max={5000} step={5} disabled={disabled} onCommit={(v) => patchBody({ emitRate: v })} /></PropertyRow>
                <PropertyRow label="最小发射力度" disabled={disabled}><ValidatedNumberInput id={`ps-pmin-${node.id}`} value={body.minPower} min={0} max={200} step={0.2} disabled={disabled} onCommit={(v) => patchBody({ minPower: v })} /></PropertyRow>
                <PropertyRow label="最大发射力度" disabled={disabled}><ValidatedNumberInput id={`ps-pmax-${node.id}`} value={body.maxPower} min={0} max={200} step={0.2} disabled={disabled} onCommit={(v) => patchBody({ maxPower: v })} /></PropertyRow>
              </FieldGroup>
            </div>

            {/* 粒子大小 */}
            <div className="mt-1 border-t border-border/60 pt-2">
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">粒子大小</div>
              <FieldGroup className="gap-1.5">
                <PropertyRow label="最小尺寸" disabled={disabled}><ValidatedNumberInput id={`ps-smin-${node.id}`} value={body.minSize} min={0.01} max={100} step={0.05} disabled={disabled} onCommit={(v) => patchBody({ minSize: v })} /></PropertyRow>
                <PropertyRow label="最大尺寸" disabled={disabled}><ValidatedNumberInput id={`ps-smax-${node.id}`} value={body.maxSize} min={0.01} max={100} step={0.05} disabled={disabled} onCommit={(v) => patchBody({ maxSize: v })} /></PropertyRow>
                <PropertyRow label="最小缩放" disabled={disabled}>
                  <div className="grid w-full grid-cols-2 gap-1">
                    <ValidatedNumberInput id={`ps-scmin-x-${node.id}`} value={minScaleVec2[0]} min={0.01} max={50} step={0.1} prefix="X" disabled={disabled} onCommit={(v) => patchBody({ minScaleVec2: [v, minScaleVec2[1]], minScale: v })} />
                    <ValidatedNumberInput id={`ps-scmin-y-${node.id}`} value={minScaleVec2[1]} min={0.01} max={50} step={0.1} prefix="Y" disabled={disabled} onCommit={(v) => patchBody({ minScaleVec2: [minScaleVec2[0], v] })} />
                  </div>
                </PropertyRow>
                <PropertyRow label="最大缩放" disabled={disabled}>
                  <div className="grid w-full grid-cols-2 gap-1">
                    <ValidatedNumberInput id={`ps-scmax-x-${node.id}`} value={maxScaleVec2[0]} min={0.01} max={50} step={0.1} prefix="X" disabled={disabled} onCommit={(v) => patchBody({ maxScaleVec2: [v, maxScaleVec2[1]], maxScale: v })} />
                    <ValidatedNumberInput id={`ps-scmax-y-${node.id}`} value={maxScaleVec2[1]} min={0.01} max={50} step={0.1} prefix="Y" disabled={disabled} onCommit={(v) => patchBody({ maxScaleVec2: [maxScaleVec2[0], v] })} />
                  </div>
                </PropertyRow>
              </FieldGroup>
            </div>

            {/* 生命周期 */}
            <div className="mt-1 border-t border-border/60 pt-2">
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">生命周期</div>
              <FieldGroup className="gap-1.5">
                <PropertyRow label="最小生命周期" disabled={disabled}><ValidatedNumberInput id={`ps-lmin-${node.id}`} value={body.minLife} min={0.05} max={60} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ minLife: v })} /></PropertyRow>
                <PropertyRow label="最大生命周期" disabled={disabled}><ValidatedNumberInput id={`ps-lmax-${node.id}`} value={body.maxLife} min={0.05} max={60} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ maxLife: v })} /></PropertyRow>
              </FieldGroup>
            </div>

            {/* 颜色 */}
            <div className="mt-1 border-t border-border/60 pt-2">
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">颜色</div>
              <FieldGroup className="gap-1.5">
                <ColorPickerRow id={`ps-c1-${node.id}`} label="颜色1" value={body.color1} fallbackHex="#fef08a" disabled={disabled} onChange={(c) => patchBody({ color1: c })} />
                <ColorPickerRow id={`ps-c2-${node.id}`} label="颜色2" value={body.color2} fallbackHex="#fb923c" disabled={disabled} onChange={(c) => patchBody({ color2: c })} />
                <ColorPickerRow id={`ps-cdead-${node.id}`} label="终止颜色" value={body.colorDead} fallbackHex="#450a0a" disabled={disabled} onChange={(c) => patchBody({ colorDead: c })} />
                <PropertyRow label="使用颜色渐变" disabled={disabled}>
                  <Switch
                    size="sm"
                    aria-label="使用颜色渐变"
                    checked={body.useColorGradient}
                    disabled={disabled}
                    onCheckedChange={(v) =>
                      patchBody({
                        useColorGradient: v,
                        multiColor: v || body.useRampGradient,
                        ...(v && body.colorGradientSteps.length === 0
                          ? {
                              colorGradientSteps: [
                                formatColorStep(0, body.color1),
                                formatColorStep(1, body.colorDead),
                              ],
                            }
                          : {}),
                      })
                    }
                  />
                </PropertyRow>
                {body.useColorGradient && (
                  <GradientStepList
                    idPrefix={`ps-cg-${node.id}-${bIdx}`}
                    label="颜色渐变"
                    mode="color"
                    steps={body.colorGradientSteps}
                    defaultNewStep={formatColorStep(0.5, body.color2)}
                    disabled={disabled}
                    onCommit={(next) => patchBody({ colorGradientSteps: next })}
                  />
                )}
                <PropertyRow label="使用梯度渐变" disabled={disabled}>
                  <Switch
                    size="sm"
                    aria-label="使用梯度渐变"
                    checked={body.useRampGradient}
                    disabled={disabled}
                    onCheckedChange={(v) =>
                      patchBody({
                        useRampGradient: v,
                        multiColor: v || body.useColorGradient,
                        ...(v && (!body.rampColorSteps || body.rampColorSteps.length === 0)
                          ? {
                              rampColorSteps: [
                                formatColorStep(0, "#ffffff"),
                                formatColorStep(1, "#000000"),
                              ],
                            }
                          : {}),
                        ...(v && body.rampGradientSteps.length === 0
                          ? { rampGradientSteps: [formatRangeStep(0, 1, 1)] }
                          : {}),
                      })
                    }
                  />
                </PropertyRow>
                {body.useRampGradient && (
                  <>
                    <GradientStepList
                      idPrefix={`ps-rcs-${node.id}-${bIdx}`}
                      label="梯度渐变"
                      mode="color"
                      steps={body.rampColorSteps ?? []}
                      defaultNewStep={formatColorStep(0.5, body.rampColor || "#ffffff")}
                      disabled={disabled}
                      onCommit={(next) => patchBody({ rampColorSteps: next })}
                    />
                    <ColorPickerRow
                      id={`ps-rampcol-${node.id}-${bIdx}`}
                      label="梯度颜色"
                      value={body.rampColor}
                      fallbackHex="#ffffff"
                      disabled={disabled}
                      onChange={(c) => patchBody({ rampColor: c })}
                    />
                    <GradientStepList
                      idPrefix={`ps-rg-${node.id}-${bIdx}`}
                      label="梯度系数渐变"
                      mode="range"
                      minLabel="最小系数"
                      maxLabel="最大系数"
                      steps={body.rampGradientSteps}
                      defaultNewStep={formatRangeStep(0, 1, 1)}
                      disabled={disabled}
                      onCommit={(next) => patchBody({ rampGradientSteps: next })}
                    />
                    <GradientStepList
                      idPrefix={`ps-crm-${node.id}-${bIdx}`}
                      label="颜色重映射"
                      mode="range"
                      minLabel="最小"
                      maxLabel="最大"
                      steps={body.colorRemapGradients ?? []}
                      defaultNewStep={formatRangeStep(0, 0, 1)}
                      disabled={disabled}
                      onCommit={(next) => patchBody({ colorRemapGradients: next })}
                    />
                  </>
                )}
                <PropertyRow label="速度限制" disabled={disabled}>
                  <Switch
                    size="sm"
                    aria-label="速度限制"
                    checked={body.speedLimitEnabled}
                    disabled={disabled}
                    onCheckedChange={(v) =>
                      patchBody({
                        speedLimitEnabled: v,
                        ...(v && body.speedLimitSteps.length === 0
                          ? { speedLimitSteps: [formatRangeStep(0, 10, 10)] }
                          : {}),
                      })
                    }
                  />
                </PropertyRow>
                {body.speedLimitEnabled && (
                  <>
                    <SliderNumberRow id={`ps-damp-${node.id}`} label="速度限制阻尼" value={body.speedLimitDamping} min={0} max={0.99} step={0.05} disabled={disabled} onCommit={(v) => patchBody({ speedLimitDamping: v })} />
                    <GradientStepList
                      idPrefix={`ps-spg-${node.id}-${bIdx}`}
                      label="速度限制渐变"
                      mode="range"
                      minLabel="最小速度"
                      maxLabel="最大速度"
                      steps={body.speedLimitSteps}
                      defaultNewStep={formatRangeStep(0, 10, 10)}
                      disabled={disabled}
                      onCommit={(next) => patchBody({ speedLimitSteps: next })}
                    />
                  </>
                )}
                <GradientStepList
                  idPrefix={`ps-szg-${node.id}-${bIdx}`}
                  label="大小渐变"
                  mode="range"
                  minLabel="最小尺寸"
                  maxLabel="最大尺寸"
                  steps={body.sizeGradientSteps}
                  defaultNewStep={formatRangeStep(0, 1, 1)}
                  disabled={disabled}
                  onCommit={(next) => patchBody({ sizeGradientSteps: next })}
                />
                <PropertyRow label="使用精灵图动画" disabled={disabled}><Switch size="sm" aria-label="使用精灵图动画" checked={body.useSpriteAnimation} disabled={disabled} onCheckedChange={(v) => patchBody({ useSpriteAnimation: v })} /></PropertyRow>
                {body.useSpriteAnimation && (
                  <>
                    <PropertyRow label="起始图像序号" disabled={disabled}><ValidatedNumberInput id={`ps-sp-s-${node.id}`} ariaLabel="起始图像序号" value={body.spriteStartCell} min={0} max={256} step={1} integer disabled={disabled} onCommit={(v) => patchBody({ spriteStartCell: v })} /></PropertyRow>
                    <PropertyRow label="结束图像序号" disabled={disabled}><ValidatedNumberInput id={`ps-sp-e-${node.id}`} ariaLabel="结束图像序号" value={body.spriteEndCell} min={0} max={256} step={1} integer disabled={disabled} onCommit={(v) => patchBody({ spriteEndCell: v })} /></PropertyRow>
                    <PropertyRow label="大小" disabled={disabled}>
                      <div className="grid w-full grid-cols-2 gap-1">
                        <ValidatedNumberInput id={`ps-sp-sz-w-${node.id}`} ariaLabel="精灵图宽" value={spriteCellVec2[0]} min={4} max={2048} step={4} integer prefix="宽" disabled={disabled} onCommit={(v) => patchBody({ spriteCell: [v, spriteCellVec2[1]], spriteCellSize: v })} />
                        <ValidatedNumberInput id={`ps-sp-sz-h-${node.id}`} ariaLabel="精灵图高" value={spriteCellVec2[1]} min={4} max={2048} step={4} integer prefix="高" disabled={disabled} onCommit={(v) => patchBody({ spriteCell: [spriteCellVec2[0], v] })} />
                      </div>
                    </PropertyRow>
                    <PropertyRow label="切换速度" disabled={disabled}><ValidatedNumberInput id={`ps-sp-spd-${node.id}`} ariaLabel="切换速度" value={body.spriteCellSpeed} min={0.1} max={60} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ spriteCellSpeed: v })} /></PropertyRow>
                    <PropertyRow label="随机起始图像" disabled={disabled}><Switch size="sm" aria-label="随机起始图像" checked={body.spriteRandomStart} disabled={disabled} onCheckedChange={(v) => patchBody({ spriteRandomStart: v })} /></PropertyRow>
                  </>
                )}
                <PropertyRow label="噪点贴图类型" disabled={disabled}>
                  <Select value={body.noiseType} onValueChange={(v) => patchBody({ noiseType: v as "none" | "procedural" })}>
                    <SelectTrigger size="sm" aria-label="噪点贴图类型" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none" className="text-xs">无</SelectItem>
                      <SelectItem value="procedural" className="text-xs">程序噪点</SelectItem>
                    </SelectContent>
                  </Select>
                </PropertyRow>
                {body.noiseType === "procedural" && (
                  <>
                    <PropertyRow label="亮度" disabled={disabled}><ValidatedNumberInput id={`ps-nb-${node.id}`} ariaLabel="亮度" value={body.noiseBrightness} min={0} max={2} step={0.05} disabled={disabled} onCommit={(v) => patchBody({ noiseBrightness: v })} /></PropertyRow>
                    <PropertyRow label="八度" disabled={disabled}><ValidatedNumberInput id={`ps-no-${node.id}`} ariaLabel="八度" value={body.noiseOctaves} min={1} max={8} step={1} integer disabled={disabled} onCommit={(v) => patchBody({ noiseOctaves: v })} /></PropertyRow>
                    <PropertyRow label="持续度" disabled={disabled}><ValidatedNumberInput id={`ps-np-${node.id}`} ariaLabel="持续度" value={body.noisePersistence} min={0} max={1} step={0.05} disabled={disabled} onCommit={(v) => patchBody({ noisePersistence: v })} /></PropertyRow>
                    <PropertyRow label="动画速度" disabled={disabled}><ValidatedNumberInput id={`ps-na-${node.id}`} ariaLabel="动画速度" value={body.noiseAnimationSpeed} min={0} max={20} step={0.1} disabled={disabled} onCommit={(v) => patchBody({ noiseAnimationSpeed: v })} /></PropertyRow>
                  </>
                )}
                <PropertyRow label="开启流体渲染" disabled={disabled}><Switch size="sm" aria-label="开启流体渲染" checked={body.fluidRender} disabled={disabled} onCheckedChange={(v) => patchBody({ fluidRender: v })} /></PropertyRow>
                {body.fluidRender && (
                  <ColorPickerRow id={`ps-fc-${node.id}`} label="流体颜色" value={body.fluidColor} fallbackHex="#38bdf8" disabled={disabled} onChange={(c) => patchBody({ fluidColor: c })} />
                )}
              </FieldGroup>
            </div>
              </div>
              )
            })}
          </div>
        </InspectorSection>
      </div>
    )
  }

  if (isConstraint) {
    const bodyBNodeId = asStr(
      node.constraint?.bodyBNodeId ?? readVal("bodyBNodeId") ?? readVal("body-b-id") ?? node.parentId,
    )
    const bodyBNode = bodyBNodeId ? allNodes.find((n) => n.id === bodyBNodeId) : undefined
    const bodyANodeId = asStr(
      node.constraint?.bodyANodeId ?? readVal("bodyANodeId") ?? readVal("body-a-id") ?? "",
    )
    const physicsCandidates = getPhysicsCandidateNodes(allNodes, bodyBNodeId)
    const anchorPos = asVec3(readVal("anchor") ?? node.position, [0, 0, 0])
    const jointRot = asVec3(readVal("jointRotation") ?? node.rotationDeg, [0, 0, 0])
    const jointScale = asVec3(node.scale, [1, 1, 1])
    const minAngle = asNum(readVal("minAngle") ?? node.constraint?.minAngleDeg, 0)
    const maxAngle = asNum(readVal("maxAngle") ?? node.constraint?.maxAngleDeg, 0)
    const distance = asNum(readVal("distance") ?? node.constraint?.distance, 0)

    const patchConstraintField = (cPatch: Partial<NonNullable<TwinSceneNode["constraint"]>>, pPatch: Record<string, unknown>) => {
      onPatchNode((prev) => ({
        ...prev,
        constraint: {
          constraintType: prev.constraint?.constraintType ?? constraintType,
          bodyANodeId: prev.constraint?.bodyANodeId ?? bodyANodeId,
          bodyBNodeId: prev.constraint?.bodyBNodeId ?? bodyBNodeId,
          minAngleDeg: prev.constraint?.minAngleDeg ?? minAngle,
          maxAngleDeg: prev.constraint?.maxAngleDeg ?? maxAngle,
          distance: prev.constraint?.distance ?? distance,
          enabled: prev.constraint?.enabled ?? true,
          ...cPatch,
        },
        props: { ...prev.props, ...pPatch },
      }))
    }

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-testid="constraint-inspector">
        {renderCommonHeader()}
        <InspectorSection
          title="约束"
          open={isOpen("constraint")}
          onOpenChange={(o) => setOpen("constraint", o)}
          onReset={() => {
            onPatchNode(
              (prev) => ({
                ...prev,
                position: [0, 0, 0],
                rotationDeg: [0, 0, 0],
                scale: [1, 1, 1],
                constraint: {
                  constraintType: prev.constraint?.constraintType ?? constraintType,
                  bodyANodeId: "",
                  bodyBNodeId,
                  minAngleDeg: 0,
                  maxAngleDeg: 0,
                  distance: 0,
                  enabled: true,
                },
                props: {
                  ...prev.props,
                  anchor: [0, 0, 0],
                  jointRotation: [0, 0, 0],
                  bodyANodeId: "",
                  "body-a-id": "",
                  minAngle: 0,
                  maxAngle: 0,
                  distance: 0,
                  minDistance: -20,
                  maxDistance: 20,
                },
              }),
              "重置物理约束",
            )
          }}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="目标物体" disabled={disabled}>
              <Select
                value={bodyANodeId || "__none__"}
                disabled={disabled}
                onValueChange={(v) => {
                  const nextId = v === "__none__" ? "" : v
                  if (onUpdateScene) {
                    onUpdateScene(
                      (prev) => ({
                        ...prev,
                        nodes: applyConstraintBodyAChange(prev.nodes ?? [], node.id, nextId),
                      }),
                      "绑定约束目标物体",
                    )
                  } else {
                    patchConstraintField(
                      { bodyANodeId: nextId },
                      { bodyANodeId: nextId, "body-a-id": nextId },
                    )
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label="目标物体" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue placeholder="无" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__" className="text-xs">无</SelectItem>
                  {physicsCandidates.map((obj) => (
                    <SelectItem key={obj.id} value={obj.id} className="text-xs">
                      {obj.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </PropertyRow>
            <Vec3FieldRow
              idPrefix={`cst-pos-${node.id}`}
              label="位置"
              value={anchorPos}
              disabled={disabled}
              onCommit={(v) =>
                onPatchNode((prev) => ({
                  ...prev,
                  position: isStateOverride ? prev.position : v,
                  props: { ...prev.props, anchor: v },
                }))
              }
            />
            <Vec3FieldRow
              idPrefix={`cst-rot-${node.id}`}
              label="旋转"
              value={jointRot}
              min={-360}
              max={360}
              step={1}
              disabled={disabled}
              onCommit={(v) =>
                onPatchNode((prev) => ({
                  ...prev,
                  rotationDeg: isStateOverride ? prev.rotationDeg : v,
                  props: { ...prev.props, jointRotation: v },
                }))
              }
            />
            <Vec3FieldRow
              idPrefix={`cst-scl-${node.id}`}
              label="缩放"
              value={jointScale}
              min={0.01}
              max={100}
              step={0.1}
              disabled={disabled}
              onCommit={(v) => onPatchNode((prev) => ({ ...prev, scale: v }))}
            />
            {constraintType === "hinge" && (
              <PropertyRow label="角度限制" disabled={disabled}>
                <div className="grid w-full grid-cols-2 gap-1">
                  <ValidatedNumberInput
                    id={`cst-min-ang-${node.id}`}
                    ariaLabel="最小值"
                    value={minAngle}
                    min={-180}
                    max={180}
                    step={5}
                    prefix="小"
                    disabled={disabled}
                    onCommit={(v) =>
                      patchConstraintField({ minAngleDeg: v }, { minAngle: v })
                    }
                  />
                  <ValidatedNumberInput
                    id={`cst-max-ang-${node.id}`}
                    ariaLabel="最大值"
                    value={maxAngle}
                    min={-180}
                    max={180}
                    step={5}
                    prefix="大"
                    disabled={disabled}
                    onCommit={(v) =>
                      patchConstraintField({ maxAngleDeg: v }, { maxAngle: v })
                    }
                  />
                </div>
              </PropertyRow>
            )}
            {constraintType === "distance" && (
              <PropertyRow label="距离" disabled={disabled}>
                <ValidatedNumberInput
                  id={`cst-dist-${node.id}`}
                  value={distance}
                  min={0}
                  max={1000}
                  step={0.5}
                  disabled={disabled}
                  onCommit={(v) => patchConstraintField({ distance: v }, { distance: v })}
                />
              </PropertyRow>
            )}
            {bodyBNode && onUpdateScene && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                className="mt-1 h-6 w-full rounded-[2px] text-[11px]"
                onClick={() =>
                  onUpdateScene(
                    (prev) => ({
                      ...prev,
                      nodes: (prev.nodes ?? []).map((n) => {
                        if (n.id !== bodyBNode.id && n.id !== bodyANodeId && n.id !== node.id) {
                          return n
                        }
                        const nextRev =
                          (typeof n.props?.physicsResetRevision === "number"
                            ? n.props.physicsResetRevision
                            : 0) + 1
                        return {
                          ...n,
                          props: {
                            ...n.props,
                            physicsResetRevision: nextRev,
                            fxResetRevision: nextRev,
                          },
                        }
                      }),
                    }),
                    "重置约束刚体物理状态",
                  )
                }
              >
                重置物理模拟
              </Button>
            )}
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  return null
}
