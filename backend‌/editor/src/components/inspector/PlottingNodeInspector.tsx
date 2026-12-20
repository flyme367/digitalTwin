import { useRef, useState, type ReactNode } from "react"
import {
  AlertTriangle,
  ChevronDown,
  Crosshair,
  Eye,
  Lock,
  MapPin,
  Plus,
  Shield,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { uploadImageAsDataUrl, uploadImageAsObjectUrl } from "@/lib/imageUpload"
import { cn } from "@/lib/utils"
import {
  ColorPickerRow,
  InspectorSection,
  MAX_COORDINATE,
  PropertyRow,
  SHANHAIBI_TOOLTIPS,
  ValidatedNumberInput,
} from "@/components/inspector/primitives"
import type { EditableLayer, TwinSelectedTarget } from "@/lib/editorTypes"
import {
  MILITARY_PLOT_SPECS,
  comparePlottingOrigin,
  getFollowMeshChoices,
  getKitPieceType,
  getVideoFusionReceiverSummary,
  isDataPlottingChildNode,
  type TwinPlottingSceneLike,
} from "@/lib/twinPlottingAuthoring"
import type { TwinSceneNode, TwinVector2, TwinVector3 } from "@/lib/twinSceneTypes"

export interface PopupPanelCandidate {
  id: string
  name: string
  boardName?: string
  widthPx: number
  heightPx: number
}

export interface PlottingNodeInspectorProps {
  scene: TwinPlottingSceneLike
  node: TwinSceneNode
  selectedLayer?: EditableLayer
  boards?: readonly {
    id: string
    name: string
    scene?: {
      cuboids?: readonly {
        id?: string
        name?: string
        size?: readonly number[]
        category?: string
      }[]
    }
  }[]
  activeStateId?: string
  disabled?: boolean
  onPatchNode: (updater: (prev: TwinSceneNode) => TwinSceneNode, label?: string) => void
  onPatchLayer?: (patch: Partial<Omit<EditableLayer, "id">>) => void
  onApplyMarkerSchemaPatch?: (key: string, value: unknown) => void
  onAddChildInstance?: (managerNodeId: string) => void
  onDelete?: (target: TwinSelectedTarget) => void
}

type PlottingPanelMode =
  | "marker-manager-v2"
  | "marker-child"
  | "flyline-manager"
  | "flyline-child"
  | "fence-manager"
  | "fence-child"
  | "tube-marker-manager"
  | "tube-child"
  | "light-trail-manager"
  | "light-trail-child"
  | "polygon-manager"
  | "polygon-child"
  | "heatmap"
  | "fusion-manager-v2"
  | "fusion-child"
  | "military-plot-layer"
  | "military-symbol"

function resolvePlottingPanelMode(node: TwinSceneNode): PlottingPanelMode {
  const kit = getKitPieceType(node)
  switch (kit) {
    case "marker-manager-v2":
      return "marker-manager-v2"
    case "marker-v2":
    case "data-marker-v2":
      return "marker-child"
    case "flyline-manager":
      return "flyline-manager"
    case "flyline":
      return "flyline-child"
    case "fence-manager":
    case "electronic-fence-manager":
      return "fence-manager"
    case "fence":
    case "electronic-fence":
      return "fence-child"
    case "tube-marker-manager":
      return "tube-marker-manager"
    case "tube-marker":
    case "data-tube-marker":
      return "tube-child"
    case "light-trail-manager":
      return "light-trail-manager"
    case "light-trail":
      return "light-trail-child"
    case "polygon-manager":
      return "polygon-manager"
    case "polygon":
      return "polygon-child"
    case "heatmap":
      return "heatmap"
    case "fusion-manager-v2":
      return "fusion-manager-v2"
    case "fusion-v2":
    case "data-fusion-v2":
    case "plane-video-fusion":
      return "fusion-child"
    case "military-plot-layer":
      return "military-plot-layer"
    default:
      break
  }
  if (kit.startsWith("military-") || node.kind === "militaryPlot") return "military-symbol"
  switch (node.kind) {
    case "flyline":
      return "flyline-manager"
    case "fence":
      return "fence-manager"
    case "pipeline":
      return "tube-marker-manager"
    case "streamer":
      return "light-trail-manager"
    case "polygon":
      return "polygon-manager"
    case "heatmap":
      return "heatmap"
    case "videoFusion":
      return "fusion-child"
    case "marker":
    default:
      return "marker-manager-v2"
  }
}

function readNum(v: unknown, fb: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fb
}

function readBool(v: unknown, fb: boolean): boolean {
  return typeof v === "boolean" ? v : fb
}

function readStr(v: unknown, fb = ""): string {
  return typeof v === "string" ? v : fb
}

function readVec2(v: unknown, fb: TwinVector2 = [1, 1]): TwinVector2 {
  if (Array.isArray(v) && v.length >= 2) {
    return [readNum(v[0], fb[0]), readNum(v[1], fb[1])]
  }
  return fb
}

function readVec3(v: unknown, fb: TwinVector3 = [0, 0, 0]): TwinVector3 {
  if (Array.isArray(v) && v.length >= 3) {
    return [readNum(v[0], fb[0]), readNum(v[1], fb[1]), readNum(v[2], fb[2])]
  }
  return fb
}

function formatMarkerCsv(rawItems: unknown): string {
  if (!Array.isArray(rawItems)) return ""
  return rawItems
    .map((raw, idx) => {
      const it = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
      const k = typeof it.key === "string" && it.key ? it.key : `m-${idx + 1}`
      const name = typeof it.name === "string" ? it.name : k
      const pos = readVec3(it.position, [0, 0, 0])
      return `${k},${name},${pos[0]},${pos[1]},${pos[2]}`
    })
    .join("\n")
}

function parseMarkerCsv(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const [idx, rawLine] of text.split(/\r?\n/).entries()) {
    const line = rawLine.trim()
    if (!line) continue
    const parts = line.split(",").map((s) => s.trim())
    if (parts.length >= 5) {
      const x = Number(parts[2])
      const y = Number(parts[3])
      const z = Number(parts[4])
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        out.push({
          key: parts[0] || `m-${idx + 1}`,
          name: parts[1] || parts[0] || `点位 ${idx + 1}`,
          position: [x, y, z],
          lonLatAlt: [0, 0, 0],
          useGeo: false,
          stateId: "default",
        })
      }
    } else if (parts.length >= 4) {
      const x = Number(parts[1])
      const y = Number(parts[2])
      const z = Number(parts[3])
      if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
        out.push({
          key: `m-${idx + 1}`,
          name: parts[0] || `点位 ${idx + 1}`,
          position: [x, y, z],
          lonLatAlt: [0, 0, 0],
          useGeo: false,
          stateId: "default",
        })
      }
    }
  }
  return out
}

function formatHeatmapCsv(rawPoints: unknown): string {
  if (!Array.isArray(rawPoints)) return ""
  return rawPoints
    .map((raw) => {
      const pt = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
      const pos = readVec3(pt.position, [0, 0, 0])
      const val = readNum(pt.value, 50)
      return `${pos[0]},${pos[1]},${pos[2]},${val}`
    })
    .join("\n")
}

function parseHeatmapCsv(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const parts = line.split(",").map((s) => s.trim())
    if (parts.length < 4) continue
    const x = Number(parts[0])
    const y = Number(parts[1])
    const z = Number(parts[2])
    const value = Number(parts[3])
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z) && Number.isFinite(value)) {
      out.push({
        position: [x, y, z],
        lonLatAlt: [0, 0, 0],
        useGeo: false,
        value,
      })
    }
  }
  return out
}

function Vec2Row({
  idPrefix,
  label,
  value,
  labels = ["W", "H"],
  min = -MAX_COORDINATE,
  max = MAX_COORDINATE,
  step = 0.1,
  disabled = false,
  onCommit,
}: {
  idPrefix: string
  label: string
  value: TwinVector2
  labels?: [string, string]
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  onCommit: (next: TwinVector2) => void
}) {
  return (
    <PropertyRow label={label}>
      <div className="grid flex-1 grid-cols-2 gap-1">
        <ValidatedNumberInput
          id={`${idPrefix}-0`}
          prefix={labels[0]}
          value={value[0]}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          ariaLabel={`${label} ${labels[0]}`}
          onCommit={(n) => onCommit([n, value[1]])}
        />
        <ValidatedNumberInput
          id={`${idPrefix}-1`}
          prefix={labels[1]}
          value={value[1]}
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          ariaLabel={`${label} ${labels[1]}`}
          onCommit={(n) => onCommit([value[0], n])}
        />
      </div>
    </PropertyRow>
  )
}

function Vec3Row({
  idPrefix,
  label,
  value,
  min = -MAX_COORDINATE,
  max = MAX_COORDINATE,
  step = 0.1,
  disabled = false,
  onCommit,
}: {
  idPrefix: string
  label: string
  value: TwinVector3 | undefined
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  onCommit: (next: TwinVector3) => void
}) {
  const safeValue = readVec3(value, [0, 0, 0])
  return (
    <PropertyRow label={label}>
      <div className="grid flex-1 grid-cols-3 gap-1">
        {(["X", "Y", "Z"] as const).map((axis, idx) => (
          <ValidatedNumberInput
            key={axis}
            id={`${idPrefix}-${idx}`}
            prefix={axis}
            value={safeValue[idx]}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            ariaLabel={`${label} ${axis}`}
            onCommit={(n) => {
              const next: TwinVector3 = [...safeValue] as TwinVector3
              next[idx] = n
              onCommit(next)
            }}
          />
        ))}
      </div>
    </PropertyRow>
  )
}

function SwitchRow({
  label,
  tooltip,
  checked,
  disabled = false,
  ariaLabel,
  onCheckedChange,
}: {
  label: string
  tooltip?: string
  checked: boolean
  disabled?: boolean
  ariaLabel?: string
  onCheckedChange: (checked: boolean) => void
}) {
  return (
    <PropertyRow label={label} tooltip={tooltip}>
      <div className="flex flex-1 items-center justify-end">
        <Switch
          size="sm"
          checked={checked}
          disabled={disabled}
          aria-label={ariaLabel ?? label}
          onCheckedChange={onCheckedChange}
        />
      </div>
    </PropertyRow>
  )
}

function SelectRow({
  label,
  value,
  options,
  disabled = false,
  onValueChange,
}: {
  label: string
  value: string
  options: readonly { value: string; label: string }[]
  disabled?: boolean
  onValueChange: (next: string) => void
}) {
  const activeLabel = options.find((opt) => opt.value === value)?.label ?? value
  return (
    <PropertyRow label={label}>
      <Select value={value} disabled={disabled} onValueChange={onValueChange}>
        <SelectTrigger size="sm" aria-label={label} className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
          <SelectValue placeholder={activeLabel}>{activeLabel}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {options.map((opt) => (
            <SelectItem key={opt.value} value={opt.value} className="text-xs">
              {opt.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </PropertyRow>
  )
}

function TextureChannelEditor({
  title,
  prefix,
  wireUrlKey,
  wireColorKey,
  wireIntensityKey,
  props,
  disabled,
  includeAnim = true,
  includeAlpha = false,
  includeNightToggle = false,
  includeMetallic = false,
  includeOpacityMode = false,
  includeGlowAutoAdapt = false,
  defaultOpen,
  onPatchProps,
}: {
  title: string
  prefix:
    | "albedo-texture"
    | "emissive-texture"
    | "opacity-texture"
    | "metallic-texture"
    | "bump-texture"
    | "tube-emissive-texture"
  wireUrlKey?: string
  wireColorKey?: string
  wireIntensityKey?: string
  props: Record<string, unknown>
  disabled: boolean
  includeAnim?: boolean
  includeAlpha?: boolean
  includeNightToggle?: boolean
  includeMetallic?: boolean
  includeOpacityMode?: boolean
  includeGlowAutoAdapt?: boolean
  defaultOpen?: boolean
  onPatchProps: (patch: Record<string, unknown>, label?: string) => void
}) {
  const [open, setOpen] = useState(defaultOpen ?? prefix === "albedo-texture")
  const suffix =
    prefix === "albedo-texture"
      ? ""
      : prefix === "emissive-texture"
        ? "emissiveTexture"
        : prefix === "tube-emissive-texture"
          ? "tubeEmissiveTexture"
          : prefix === "opacity-texture"
            ? "opacityTexture"
            : prefix === "metallic-texture"
              ? "metallicTexture"
              : "bumpTexture"
  const playKey = suffix ? `play-${suffix}-animation` : "play-animation"
  const dirKey = suffix ? `animation-${suffix}-direction` : "animation-direction"
  const loopKey = suffix ? `animation-${suffix}-loop` : "animation-loop"
  const speedKey = suffix ? `animation-${suffix}-speed` : "animation-speed"
  const isTubeEmissive = prefix === "tube-emissive-texture"
  const urlPropKey = prefix
  const colorGroupKey = isTubeEmissive ? "tube-emissive-texture-group" : `${prefix}-group`
  const uvScaleKey = `${prefix}-uvScale`
  const uvOffsetKey = `${prefix}-uvOffset`
  const levelKey = `${prefix}-level`
  const nightKey = isTubeEmissive ? "tube-emissive-at-night" : "emissive-at-night"
  const intensityKey = isTubeEmissive ? "tube-emissive-intensity" : "emissive-intensity"

  const texUrl = readStr(props[urlPropKey], wireUrlKey ? readStr(props[wireUrlKey]) : "")
  const colHex = readStr(
    props[colorGroupKey],
    wireColorKey ? readStr(props[wireColorKey], "#38bdf8") : "#38bdf8",
  )

  return (
    <InspectorSection
      title={title}
      open={open}
      onOpenChange={setOpen}
      onReset={() =>
        onPatchProps({
          [colorGroupKey]: "#38bdf8",
          [urlPropKey]: "",
          [`${prefix}-uv-normalize`]: true,
          [uvScaleKey]: [1, 1],
          [uvOffsetKey]: [0, 0],
          [levelKey]: 1,
          [`${prefix}-has-alpha`]: true,
          "material-alpha": 1,
          "opacity-texture-transparency-mode": "alphaBlend",
          "opacity-texture-alpha-mode": "combine",
          [nightKey]: false,
          ...(isTubeEmissive ? {} : { emissiveAtNight: false }),
          [intensityKey]: 1.5,
          ...(isTubeEmissive ? {} : { "glow-intensity": 1.5, emissiveIntensity: 1.5 }),
          ...(wireColorKey ? { [wireColorKey]: "#38bdf8" } : {}),
          ...(wireUrlKey ? { [wireUrlKey]: "" } : {}),
          ...(wireIntensityKey ? { [wireIntensityKey]: 1.5 } : {}),
          "glow-auto-adapt": false,
          metallic: 0.35,
          [playKey]: true,
          [dirKey]: "uoffset",
          uvDirection: "uoffset",
          [loopKey]: true,
          [speedKey]: 1,
          uvSpeed: 1,
        })
      }
    >
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        <ColorPickerRow
          id={`${prefix}-col`}
          label="贴图色调"
          value={colHex}
          fallbackHex="#38bdf8"
          disabled={disabled}
          onChange={(hex) =>
            onPatchProps({
              [colorGroupKey]: hex,
              ...(wireColorKey ? { [wireColorKey]: hex } : {}),
            })
          }
        />
        <PropertyRow label="贴图路径">
          <Input
            value={texUrl}
            disabled={disabled}
            placeholder="/kits/plotting/textures/..."
            className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
            onChange={(e) =>
              onPatchProps({
                [urlPropKey]: e.target.value,
                ...(wireUrlKey ? { [wireUrlKey]: e.target.value } : {}),
              })
            }
          />
        </PropertyRow>
        <SwitchRow
          label="UV归一化"
          checked={readBool(props[`${prefix}-uv-normalize`], true)}
          disabled={disabled}
          onCheckedChange={(v) => onPatchProps({ [`${prefix}-uv-normalize`]: v })}
        />
        <Vec2Row
          idPrefix={`${prefix}-uvscale`}
          label="UV缩放"
          labels={["U", "V"]}
          value={readVec2(props[uvScaleKey], [1, 1])}
          min={0.01}
          max={500}
          disabled={disabled}
          onCommit={(v) => onPatchProps({ [uvScaleKey]: v })}
        />
        <Vec2Row
          idPrefix={`${prefix}-uvoff`}
          label="UV偏移"
          labels={["U", "V"]}
          value={readVec2(props[uvOffsetKey], [0, 0])}
          disabled={disabled}
          onCommit={(v) => onPatchProps({ [uvOffsetKey]: v })}
        />
        <PropertyRow label="强度系数">
          <ValidatedNumberInput
            id={`${prefix}-level`}
            value={readNum(props[levelKey], 1)}
            min={0}
            max={10}
            step={0.1}
            disabled={disabled}
            onCommit={(v) => onPatchProps({ [levelKey]: v })}
          />
        </PropertyRow>
        {includeAlpha && (
          <SwitchRow
            label="含透明通道"
            checked={readBool(props[`${prefix}-has-alpha`], true)}
            disabled={disabled}
            onCheckedChange={(v) => onPatchProps({ [`${prefix}-has-alpha`]: v })}
          />
        )}
        {includeOpacityMode && (
          <>
            <PropertyRow label="整体透明度">
              <ValidatedNumberInput
                id={`${prefix}-malpha`}
                value={readNum(props["material-alpha"], 1)}
                min={0}
                max={1}
                step={0.05}
                disabled={disabled}
                onCommit={(v) => onPatchProps({ "material-alpha": v })}
              />
            </PropertyRow>
            <SelectRow
              label="透明模式"
              value={readStr(props["opacity-texture-transparency-mode"], "alphaBlend")}
              disabled={disabled}
              options={[
                { value: "alphaBlend", label: "透明混合" },
                { value: "alphaTest", label: "透明裁剪" },
                { value: "alphaTestAndBlend", label: "混合+裁剪" },
                { value: "opaque", label: "不透明" },
              ]}
              onValueChange={(v) => onPatchProps({ "opacity-texture-transparency-mode": v })}
            />
            <SelectRow
              label="透明混合模式"
              value={readStr(props["opacity-texture-alpha-mode"], "combine")}
              disabled={disabled}
              options={[
                { value: "combine", label: "合并 (Combine)" },
                { value: "add", label: "叠加 (Add)" },
                { value: "subtract", label: "相减 (Subtract)" },
                { value: "multiply", label: "正片叠底 (Multiply)" },
              ]}
              onValueChange={(v) => onPatchProps({ "opacity-texture-alpha-mode": v })}
            />
          </>
        )}
        {includeNightToggle && (
          <>
            <SwitchRow
              label="仅在夜晚发光"
              checked={readBool(props[nightKey], false)}
              disabled={disabled}
              onCheckedChange={(v) =>
                onPatchProps({
                  [nightKey]: v,
                  ...(isTubeEmissive ? {} : { emissiveAtNight: v }),
                })
              }
            />
            <PropertyRow label="发光强度">
              <ValidatedNumberInput
                id={`${prefix}-emint`}
                value={readNum(
                  props[intensityKey] ?? props["glow-intensity"] ?? props.emissiveIntensity,
                  1.5,
                )}
                min={0}
                max={50}
                step={0.1}
                disabled={disabled}
                onCommit={(v) =>
                  onPatchProps({
                    [intensityKey]: v,
                    ...(isTubeEmissive
                      ? {}
                      : {
                          "glow-intensity": v,
                          ...(wireIntensityKey ? { [wireIntensityKey]: v } : { emissiveIntensity: v }),
                        }),
                  })
                }
              />
            </PropertyRow>
            {includeGlowAutoAdapt && (
              <SwitchRow
                label="泛光自适应"
                checked={readBool(props["glow-auto-adapt"], false)}
                disabled={disabled}
                onCheckedChange={(v) => onPatchProps({ "glow-auto-adapt": v })}
              />
            )}
          </>
        )}
        {includeMetallic && (
          <PropertyRow label="金属度">
            <ValidatedNumberInput
              id={`${prefix}-metal`}
              value={readNum(props.metallic, 0.35)}
              min={0}
              max={1}
              step={0.05}
              disabled={disabled}
              onCommit={(v) => onPatchProps({ metallic: v })}
            />
          </PropertyRow>
        )}
        {includeAnim && (
          <>
            <SwitchRow
              label="贴图动画"
              checked={readBool(props[playKey], true)}
              disabled={disabled}
              onCheckedChange={(v) => onPatchProps({ [playKey]: v })}
            />
            <SelectRow
              label="动画方向"
              value={readStr(props[dirKey], readStr(props.uvDirection, "uoffset"))}
              disabled={disabled}
              options={[
                { value: "uoffset", label: "沿U正向" },
                { value: "reverse", label: "沿U反向" },
                { value: "voffset", label: "沿V正向" },
                { value: "down", label: "沿V反向" },
              ]}
              onValueChange={(v) => onPatchProps({ [dirKey]: v, uvDirection: v })}
            />
            <SwitchRow
              label="循环播放"
              checked={readBool(props[loopKey], true)}
              disabled={disabled}
              onCheckedChange={(v) => onPatchProps({ [loopKey]: v })}
            />
            <PropertyRow label="播放速度">
              <ValidatedNumberInput
                id={`${prefix}-animspd`}
                value={readNum(props[speedKey] ?? props.uvSpeed, 1)}
                min={0}
                max={100}
                step={0.1}
                disabled={disabled}
                onCommit={(v) => onPatchProps({ [speedKey]: v, uvSpeed: v })}
              />
            </PropertyRow>
          </>
        )}
      </FieldGroup>
    </InspectorSection>
  )
}

function GradientStopsEditor({
  label,
  stops,
  disabled,
  onChange,
}: {
  label: string
  stops: string[]
  disabled: boolean
  onChange: (next: string[]) => void
}) {
  const effective = stops.length > 0 ? stops : ["#0ea5e9", "#facc15", "#ef4444"]
  return (
    <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 p-2">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled || effective.length >= 8}
          className="h-5 px-1.5 text-[10px]"
          onClick={() => onChange([...effective, "#f97316"])}
        >
          <Plus className="mr-0.5 size-3" />
          色标
        </Button>
      </div>
      {effective.map((stop, idx) => {
        const parts = stop.includes("|") ? stop.split("|") : [String(idx), stop]
        const colorPart = parts[parts.length - 1] ?? "#38bdf8"
        return (
          <div key={`${idx}-${stop}`} className="flex items-center gap-1.5">
            <Input
              value={colorPart}
              disabled={disabled}
              className="h-5 flex-1 rounded-[2px] px-1.5 text-[11px]"
              onChange={(e) => {
                const next = [...effective]
                next[idx] = stop.includes("|") ? `${parts[0]}|${e.target.value}` : e.target.value
                onChange(next)
              }}
            />
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={disabled || effective.length <= 2}
              className="size-5"
              onClick={() => onChange(effective.filter((_, i) => i !== idx))}
            >
              <Trash2 className="size-3" />
            </Button>
          </div>
        )
      })}
    </div>
  )
}

function PointsListEditor({
  title,
  points,
  minPoints,
  maxPoints = Number.MAX_SAFE_INTEGER,
  disabled,
  onChange,
}: {
  title: string
  points: TwinVector3[]
  minPoints: number
  maxPoints?: number
  disabled: boolean
  onChange: (next: TwinVector3[]) => void
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-muted-foreground">
          {title} ({points.length}/{Number.isSafeInteger(maxPoints) && maxPoints < 100 ? maxPoints : `${minPoints}+`})
        </span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled || points.length >= maxPoints}
          className="h-5 px-1.5 text-[10px]"
          onClick={() => {
            const last = points[points.length - 1] ?? [0, 0, 0]
            onChange([...points, [last[0] + 2, last[1], last[2] + 2]])
          }}
        >
          <Plus className="mr-0.5 size-3" />
          加点
        </Button>
      </div>
      {points.map((pt, idx) => (
        <div key={idx} className="flex items-center gap-1">
          <div className="grid flex-1 grid-cols-3 gap-1">
            {(["X", "Y", "Z"] as const).map((ax, aIdx) => (
              <ValidatedNumberInput
                key={ax}
                id={`pt-${idx}-${ax}`}
                prefix={ax}
                value={readNum(pt[aIdx], 0)}
                min={-MAX_COORDINATE}
                max={MAX_COORDINATE}
                step={0.5}
                disabled={disabled}
                onCommit={(v) => {
                  const next = points.map((p) => [...p] as TwinVector3)
                  next[idx][aIdx] = v
                  onChange(next)
                }}
              />
            ))}
          </div>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={disabled || points.length <= minPoints}
            className="size-5 shrink-0"
            aria-label={`删除控制点 ${idx + 1}`}
            onClick={() => onChange(points.filter((_, i) => i !== idx))}
          >
            <Trash2 className="size-3" />
          </Button>
        </div>
      ))}
    </div>
  )
}

function SharedManagerBaseSection({
  props,
  disabled,
  onPatchProps,
}: {
  props: Record<string, unknown>
  disabled: boolean
  onPatchProps: (patch: Record<string, unknown>, label?: string) => void
}) {
  const [open, setOpen] = useState(false)
  const lodEnabled = readBool(props["enable-lod"] ?? props["mark-lod-check"], false)
  return (
    <InspectorSection
      title="LOD 与交互状态"
      open={open}
      onOpenChange={setOpen}
      onReset={() =>
        onPatchProps({
          "enable-lod": false,
          "mark-lod-check": false,
          "display-distance-range": [0, 5000],
          lodDistance: 5000,
          "base-state-way": "default",
          "base-default-state": "default",
          "base-click-state": "",
          "base-hover-state": "",
        })
      }
    >
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        <SwitchRow
          label="开启LOD"
          checked={lodEnabled}
          disabled={disabled}
          onCheckedChange={(v) => onPatchProps({ "enable-lod": v, "mark-lod-check": v })}
        />
        {lodEnabled && (
          <Vec2Row
            idPrefix="lod-base-range"
            label="可见距离"
            labels={["近", "远"]}
            value={readVec2(props["display-distance-range"], [0, 5000])}
            min={0}
            max={100000}
            step={10}
            disabled={disabled}
            onCommit={(v) =>
              onPatchProps({ "display-distance-range": v, lodDistance: v[1] })
            }
          />
        )}
        <SelectRow
          label="状态匹配"
          value={readStr(props["base-state-way"], "default")}
          disabled={disabled}
          options={[
            { value: "default", label: "名称匹配" },
            { value: "condition", label: "数据条件" },
            { value: "cluster", label: "分组状态" },
          ]}
          onValueChange={(v) => onPatchProps({ "base-state-way": v })}
        />
        <PropertyRow label="默认状态名">
          <Input
            value={readStr(props["base-default-state"], "default")}
            disabled={disabled}
            className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
            onChange={(e) => onPatchProps({ "base-default-state": e.target.value })}
          />
        </PropertyRow>
        <PropertyRow label="点击状态名">
          <Input
            value={readStr(props["base-click-state"])}
            disabled={disabled}
            placeholder="可选点击激活状态"
            className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
            onChange={(e) => onPatchProps({ "base-click-state": e.target.value })}
          />
        </PropertyRow>
        <PropertyRow label="悬停状态名">
          <Input
            value={readStr(props["base-hover-state"])}
            disabled={disabled}
            placeholder="可选悬停激活状态"
            className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
            onChange={(e) => onPatchProps({ "base-hover-state": e.target.value })}
          />
        </PropertyRow>
      </FieldGroup>
    </InspectorSection>
  )
}

function SharedManagerPopupSection({
  props,
  disabled,
  includeConnectionLine = false,
  includeLocation = false,
  panelCandidates = [],
  onPatchProps,
}: {
  props: Record<string, unknown>
  disabled: boolean
  includeConnectionLine?: boolean
  includeLocation?: boolean
  panelCandidates?: readonly PopupPanelCandidate[]
  onPatchProps: (patch: Record<string, unknown>, label?: string) => void
}) {
  const panelWay = readStr(props["mark-panel-way"] ?? props["mark-panel-mode"], "3d")
  const currentPanelUid = readStr(
    props["mark-panel-uid"] ?? props["mark-panel"] ?? props.popupPanelUid,
  ).trim()
  const [open, setOpen] = useState(() => Boolean(currentPanelUid))
  const matchedCandidate = panelCandidates.find((c) => c.id === currentPanelUid)
  return (
    <InspectorSection
      title="弹窗与交互状态联动"
      open={open}
      onOpenChange={setOpen}
      onReset={() =>
        onPatchProps({
          "enable-click": true,
          "cancel-click-enable": true,
          clickToDeselect: true,
          "mark-panel-uid": "",
          popupPanelUid: "",
          panelPreviewLabel: "",
          "mark-panel-way": "3d",
          "mark-panel-mode": "3d",
        })
      }
    >
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        <SwitchRow
          label="允许点击"
          checked={readBool(props["enable-click"], true)}
          disabled={disabled}
          onCheckedChange={(v) => onPatchProps({ "enable-click": v })}
        />
        <SwitchRow
          label="点击取消选中"
          checked={readBool(props["cancel-click-enable"], true)}
          disabled={disabled}
          onCheckedChange={(v) => onPatchProps({ "cancel-click-enable": v, clickToDeselect: v })}
        />
        <PropertyRow label="弹窗组件ID" tooltip={SHANHAIBI_TOOLTIPS.markerMarkPanelUid}>
          <Input
            value={currentPanelUid}
            disabled={disabled}
            placeholder="关联 popup widget ID"
            className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
            onChange={(e) =>
              onPatchProps({ "mark-panel-uid": e.target.value, popupPanelUid: e.target.value })
            }
          />
        </PropertyRow>
        {panelCandidates.length > 0 && (
          <SelectRow
            label="快捷选择面板"
            value={matchedCandidate ? matchedCandidate.id : "__custom__"}
            disabled={disabled}
            options={[
              { value: "__custom__", label: currentPanelUid ? "自定义组件ID" : "未绑定 2D 面板" },
              ...panelCandidates.map((c) => ({
                value: c.id,
                label: c.boardName
                  ? `${c.name} (${c.widthPx}×${c.heightPx} · ${c.boardName})`
                  : `${c.name} (${c.widthPx}×${c.heightPx})`,
              })),
            ]}
            onValueChange={(v) => {
              if (v === "__custom__") return
              const picked = panelCandidates.find((c) => c.id === v)
              if (!picked) return
              onPatchProps(
                {
                  "mark-panel-uid": picked.id,
                  popupPanelUid: picked.id,
                  panelPreviewLabel: picked.name,
                  "mark-panel-size-2D": [picked.widthPx, picked.heightPx],
                },
                "绑定2D弹窗面板",
              )
            }}
          />
        )}
        {currentPanelUid && (
          <div
            data-testid="plotting-bound-panel-preview-card"
            className="flex items-center justify-between gap-1.5 rounded-[2px] border border-cyan-500/35 bg-cyan-500/10 px-2 py-1 text-[11px]"
          >
            <div className="flex min-w-0 items-center gap-1 text-cyan-200">
              <Eye className="size-3 shrink-0 text-cyan-400" aria-hidden="true" />
              <span className="truncate">
                3D视口实时预览框：{matchedCandidate ? matchedCandidate.name : currentPanelUid}
              </span>
            </div>
            {matchedCandidate && (
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                className="h-5 shrink-0 rounded-[2px] px-1.5 text-[10px]"
                onClick={() =>
                  onPatchProps(
                    {
                      panelPreviewLabel: matchedCandidate.name,
                      "mark-panel-size-2D": [matchedCandidate.widthPx, matchedCandidate.heightPx],
                    },
                    "同步2D面板尺寸",
                  )
                }
              >
                同步尺寸
              </Button>
            )}
          </div>
        )}
        {includeLocation && (
          <SelectRow
            label="弹窗位置"
            value={readStr(props["mark-panel-location"], "center")}
            disabled={disabled}
            options={[
              { value: "center", label: "中心" },
              { value: "start", label: "起点" },
              { value: "end", label: "终点" },
            ]}
            onValueChange={(v) => onPatchProps({ "mark-panel-location": v })}
          />
        )}
        <SelectRow
          label="显示方式"
          value={panelWay}
          disabled={disabled}
          options={[
            { value: "2d", label: "2D 屏幕弹窗" },
            { value: "3d", label: "3D 空间弹窗" },
          ]}
          onValueChange={(v) => onPatchProps({ "mark-panel-way": v })}
        />
        {panelWay === "2d" ? (
          <>
            <Vec2Row
              idPrefix="panel-2d-size"
              label="二维尺寸"
              value={readVec2(props["mark-panel-size-2D"], [240, 140])}
              min={16}
              max={4096}
              step={2}
              disabled={disabled}
              onCommit={(v) => onPatchProps({ "mark-panel-size-2D": v })}
            />
            <Vec2Row
              idPrefix="panel-2d-off"
              label="二维偏移"
              labels={["X", "Y"]}
              value={readVec2(props["mark-panel-offset-2D"], [0, 0])}
              disabled={disabled}
              onCommit={(v) => onPatchProps({ "mark-panel-offset-2D": v })}
            />
            <PropertyRow label="弹窗层级">
              <ValidatedNumberInput
                id="panel-zidx"
                value={readNum(props["mark-panel-zIndex"], 10)}
                min={0}
                max={9999}
                step={1}
                integer={true}
                disabled={disabled}
                onCommit={(v) => onPatchProps({ "mark-panel-zIndex": v })}
              />
            </PropertyRow>
          </>
        ) : (
          <>
            <Vec2Row
              idPrefix="panel-3d-size"
              label="三维尺寸"
              value={readVec2(props["mark-panel-size-3D"], [4, 2.4])}
              min={0.1}
              max={500}
              disabled={disabled}
              onCommit={(v) => onPatchProps({ "mark-panel-size-3D": v })}
            />
            <Vec3Row
              idPrefix="panel-3d-off"
              label="三维偏移"
              value={readVec3(props["mark-panel-offset"], [0, 2, 0])}
              disabled={disabled}
              onCommit={(v) => onPatchProps({ "mark-panel-offset": v })}
            />
            <Vec3Row
              idPrefix="panel-3d-rot"
              label="三维旋转"
              value={readVec3(props["mark-panel-rotation-3D"], [0, 0, 0])}
              min={-360}
              max={360}
              step={1}
              disabled={disabled}
              onCommit={(v) => onPatchProps({ "mark-panel-rotation-3D": v })}
            />
            <SelectRow
              label="弹窗朝向"
              value={readStr(props["mark-panel-face-mode"], "face-camera-all")}
              disabled={disabled}
              options={[
                { value: "face-camera-all", label: "始终朝向相机" },
                { value: "face-camera-y", label: "仅Y轴朝向" },
                { value: "normal", label: "固定朝向" },
              ]}
              onValueChange={(v) => onPatchProps({ "mark-panel-face-mode": v })}
            />
          </>
        )}
        <SelectRow
          label="显示模式"
          value={readStr(props["mark-panel-show-mode"], "click")}
          disabled={disabled}
          options={[
            { value: "default-show", label: "默认常显" },
            { value: "click", label: "点击显示" },
            { value: "hover", label: "悬停显示" },
          ]}
          onValueChange={(v) => onPatchProps({ "mark-panel-show-mode": v })}
        />
        <SwitchRow
          label="鼠标穿透"
          tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
          checked={readBool(props["marker-panel-no-events"], false)}
          disabled={disabled}
          onCheckedChange={(v) => onPatchProps({ "marker-panel-no-events": v })}
        />
        <SwitchRow
          label="同步点击悬停"
          checked={readBool(props["marker-panel-click-enabled"], false)}
          disabled={disabled}
          onCheckedChange={(v) => onPatchProps({ "marker-panel-click-enabled": v })}
        />
        <PropertyRow label="选中激活状态">
          <Input
            value={readStr(props["marker-panel-select-state"])}
            disabled={disabled}
            placeholder="关联弹窗选中状态"
            className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
            onChange={(e) => onPatchProps({ "marker-panel-select-state": e.target.value })}
          />
        </PropertyRow>
        <PropertyRow label="悬停激活状态">
          <Input
            value={readStr(props["marker-panel-hover-state"])}
            disabled={disabled}
            placeholder="关联弹窗悬停状态"
            className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
            onChange={(e) => onPatchProps({ "marker-panel-hover-state": e.target.value })}
          />
        </PropertyRow>
        {includeConnectionLine && (
          <>
            <SwitchRow
              label="连接线段"
              checked={readBool(props["marker-panel-line"], false)}
              disabled={disabled}
              onCheckedChange={(v) => onPatchProps({ "marker-panel-line": v })}
            />
            <ColorPickerRow
              id="panel-line-col"
              label="线段颜色"
              value={readStr(props["marker-panel-line-color"], "#38bdf8")}
              fallbackHex="#38bdf8"
              disabled={disabled}
              onChange={(hex) => onPatchProps({ "marker-panel-line-color": hex })}
            />
            <SelectRow
              label="线段位置"
              value={readStr(props["marker-panel-line-position"], "bottom")}
              disabled={disabled}
              options={[
                { value: "bottom", label: "底部" },
                { value: "center", label: "中心" },
              ]}
              onValueChange={(v) => onPatchProps({ "marker-panel-line-position": v })}
            />
          </>
        )}
      </FieldGroup>
    </InspectorSection>
  )
}

function WorldOriginSection({
  scene,
  node,
  disabled,
  onPatchProps,
}: {
  scene: TwinPlottingSceneLike
  node: TwinSceneNode
  disabled: boolean
  onPatchProps: (patch: Record<string, unknown>, label?: string) => void
}) {
  const [open, setOpen] = useState(false)
  const presets = scene.sceneSettings?.worldOrigin?.presets ?? []
  const check = comparePlottingOrigin(scene, node)
  const props = node.props ?? {}

  return (
    <InspectorSection
      title="世界原点设置"
      open={open}
      onOpenChange={setOpen}
      onReset={() =>
        onPatchProps({
          "independent-origin-enable": false,
          "origin-current": check.sceneOrigin,
        })
      }
    >
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        <SwitchRow
          label="使用独立原点"
          checked={readBool(props["independent-origin-enable"], false)}
          disabled={disabled}
          onCheckedChange={(v) => onPatchProps({ "independent-origin-enable": v })}
        />
        <PropertyRow label="当前原点">
          <Select
            value={String(check.nodeOrigin)}
            disabled={disabled}
            onValueChange={(v) => onPatchProps({ "origin-current": Number(v) })}
          >
            <SelectTrigger size="sm" aria-label="当前原点" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(presets.length > 0 ? presets : [{ name: "默认世界原点 (0)" }]).map((p, idx) => (
                <SelectItem key={idx} value={String(idx)} className="text-xs">
                  {p.name || `原点 ${idx}`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </PropertyRow>
        {check.mismatch && (
          <Alert className="border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px]">
            <AlertTriangle className="size-3.5 text-amber-400" />
            <AlertDescription className="flex items-center justify-between gap-2 text-[11px] text-amber-200">
              <span>当前组件原点与场景原点不一致</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                className="h-5 px-1.5 text-[10px]"
                onClick={() => onPatchProps({ "origin-current": check.sceneOrigin })}
              >
                同步原点
              </Button>
            </AlertDescription>
          </Alert>
        )}
      </FieldGroup>
    </InspectorSection>
  )
}

export function PlottingNodeInspector({
  scene,
  node,
  boards,
  activeStateId = "default",
  disabled = false,
  onPatchNode,
  onPatchLayer,
  onApplyMarkerSchemaPatch,
  onAddChildInstance,
}: PlottingNodeInspectorProps) {
  const [basicOpen, setBasicOpen] = useState(true)
  const [stateStyleOpen, setStateStyleOpen] = useState(false)
  const [styleOpen, setStyleOpen] = useState(true)
  const [textOpen, setTextOpen] = useState(true)
  const [autoOpen, setAutoOpen] = useState(false)
  const [fusCamOpen, setFusCamOpen] = useState(false)
  const [csvOpen, setCsvOpen] = useState(true)
  const [csvDrafts, setCsvDrafts] = useState<Record<string, string>>({})

  const props = node.props ?? {}
  const mode = resolvePlottingPanelMode(node)
  const isDataChild = isDataPlottingChildNode(node)
  const pieceType = getKitPieceType(node)

  const panelCandidates: PopupPanelCandidate[] = (() => {
    const out: PopupPanelCandidate[] = []
    const seen = new Set<string>()
    const pushLayer = (
      raw: { id?: string; name?: string; size?: readonly number[]; category?: string },
      boardName?: string,
    ) => {
      const id = typeof raw.id === "string" ? raw.id.trim() : ""
      if (!id || seen.has(id) || raw.category === "3d") return
      seen.add(id)
      const w = Math.max(40, Math.round(Number(raw.size?.[0] ?? 280) || 280))
      const h = Math.max(24, Math.round(Number(raw.size?.[2] ?? raw.size?.[1] ?? 160) || 160))
      out.push({
        id,
        name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
        ...(boardName ? { boardName } : {}),
        widthPx: w,
        heightPx: h,
      })
    }
    const sceneWithCuboids = scene as TwinPlottingSceneLike & {
      cuboids?: readonly { id?: string; name?: string; size?: readonly number[]; category?: string }[]
    }
    for (const c of sceneWithCuboids.cuboids ?? []) pushLayer(c)
    for (const b of boards ?? []) {
      for (const c of b.scene?.cuboids ?? []) pushLayer(c, b.name)
    }
    return out
  })()

  const patchProps = (patch: Record<string, unknown>, label?: string) => {
    onPatchNode(
      (prev) => {
        const nextProps = { ...prev.props, ...patch }
        let nextPopup = prev.popup
        if (
          "mark-panel-uid" in patch ||
          "popupPanelUid" in patch ||
          "mark-panel-size-2D" in patch ||
          "mark-panel-way" in patch ||
          "mark-panel-show-mode" in patch
        ) {
          const rawUid = String(
            nextProps["mark-panel-uid"] ?? nextProps.popupPanelUid ?? prev.popup?.panelUid ?? "",
          ).trim()
          const way = readStr(nextProps["mark-panel-way"], prev.popup?.mode === "3dFollow" ? "3d" : "2d")
          const sz2 = readVec2(
            nextProps["mark-panel-size-2D"],
            (prev.popup?.size as TwinVector2 | undefined) ?? [240, 140],
          )
          const showRaw = readStr(nextProps["mark-panel-show-mode"], "click")
          nextPopup = {
            enabled: Boolean(rawUid) || prev.popup?.enabled === true,
            ...(rawUid ? { panelUid: rawUid } : {}),
            mode: way === "3d" ? "3dFollow" : "2dFollow",
            size: sz2,
            offset: prev.popup?.offset ?? [0, 1.5, 0],
            showMode:
              showRaw === "default-show" ? "all" : showRaw === "hover" ? "hover" : "click",
            syncHoverClick: prev.popup?.syncHoverClick ?? false,
          }
        }
        return {
          ...prev,
          ...(nextPopup ? { popup: nextPopup } : {}),
          props: nextProps,
        }
      },
      label,
    )
  }

  const patchRoot = (updater: (prev: TwinSceneNode) => TwinSceneNode, label?: string) => {
    onPatchNode(updater, label)
  }

  const renderHeader = (badgeLabel: string, icon: ReactNode) => (
    <div className="flex items-center justify-between gap-1.5 border-b border-border bg-card px-2.5 py-2">
      <div className="flex min-w-0 items-center gap-1.5">
        {icon}
        <span className="truncate text-xs font-medium text-foreground">{node.name}</span>
      </div>
      <Badge variant="outline" className="h-5 shrink-0 px-1.5 text-[10px]">
        {badgeLabel}
      </Badge>
    </div>
  )

  if (mode === "military-plot-layer") {
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
        {renderHeader("军事标绘层", <Shield className="size-3.5 shrink-0 text-red-400" />)}
        <InspectorSection
          title="基础设置"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          onReset={() =>
            patchRoot((p) => ({
              ...p,
              visible: true,
              props: { ...p.props, enable: true },
            }))
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SwitchRow
              label="显示"
              checked={node.visible !== false}
              disabled={disabled}
              onCheckedChange={(v) =>
                patchRoot((p) => ({
                  ...p,
                  visible: v,
                  props: { ...p.props, enable: v },
                }))
              }
            />
            <Alert className="border-amber-500/30 bg-amber-500/10 px-2 py-1.5">
              <Lock className="size-3.5 text-amber-400" />
              <AlertDescription className="text-[11px] text-muted-foreground">
                军事标绘层不可重命名、不可克隆、不可拖拽，仅用于管理军事标绘子图形。
              </AlertDescription>
            </Alert>
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  if (mode === "military-symbol") {
    const spec = MILITARY_PLOT_SPECS[pieceType] ?? {
      pieceType: pieceType || "military-attack-arrow",
      label: "军事标绘",
      minPoints: 2,
      maxPoints: Number.MAX_SAFE_INTEGER,
      completionMode: "double-click" as const,
    }
    const clampToGround = readBool(props.clampToGround ?? props["clamp-to-ground"], true)
    const solidHeight = readNum(props.solidHeight ?? props["solid-height"], 0)
    const fillHex = readStr(props.fillColor ?? props["fill-color"], "#ef444466")
    const outlineHex = readStr(props.color ?? props["outline-color"], "#ef4444")
    const activeHex = readStr(
      props.activeOutlineColor ?? props["active-outline-color"],
      "#facc15",
    )
    const outlineWidth = readNum(props.strokeWidth ?? props["outline-width"], 2)
    const points = Array.isArray(props.points ?? props["control-points"])
      ? ((props.points ?? props["control-points"]) as TwinVector3[])
      : [
          [-4, 0, 0] as TwinVector3,
          [4, 0, 0] as TwinVector3,
        ]

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
        {renderHeader(spec.label, <Crosshair className="size-3.5 shrink-0 text-red-400" />)}
        <InspectorSection
          title="基础设置"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          onReset={() =>
            patchRoot((p) => ({
              ...p,
              visible: true,
              props: {
                ...p.props,
                enable: true,
                clampToGround: true,
                "clamp-to-ground": true,
                solidHeight: 0,
                "solid-height": 0,
              },
            }))
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SwitchRow
              label="显示"
              checked={node.visible !== false}
              disabled={disabled}
              onCheckedChange={(v) =>
                patchRoot((p) => ({
                  ...p,
                  visible: v,
                  props: { ...p.props, enable: v },
                }))
              }
            />
            <SwitchRow
              label="是否贴地"
              checked={clampToGround}
              disabled={disabled}
              onCheckedChange={(v) =>
                patchProps({ clampToGround: v, "clamp-to-ground": v })
              }
            />
            {!clampToGround && (
              <PropertyRow label="立体高度">
                <ValidatedNumberInput
                  id="mil-solid-h"
                  ariaLabel="立体高度"
                  value={solidHeight}
                  min={0}
                  max={5000}
                  step={0.5}
                  disabled={disabled}
                  suffix="m"
                  onCommit={(v) => patchProps({ solidHeight: v, "solid-height": v })}
                />
              </PropertyRow>
            )}
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="样式设置"
          open={styleOpen}
          onOpenChange={setStyleOpen}
          onReset={() =>
            patchProps({
              fillColor: "#ef444466",
              "fill-color": "#ef444466",
              color: "#ef4444",
              "outline-color": "#ef4444",
              activeOutlineColor: "#facc15",
              "active-outline-color": "#facc15",
              strokeWidth: 2,
              "outline-width": 2,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <ColorPickerRow
              id="mil-fill"
              label="填充颜色"
              value={fillHex}
              fallbackHex="#ef4444"
              disabled={disabled}
              onChange={(hex) => patchProps({ fillColor: hex, "fill-color": hex })}
            />
            <ColorPickerRow
              id="mil-outline"
              label="描边颜色"
              value={outlineHex}
              fallbackHex="#ef4444"
              disabled={disabled}
              onChange={(hex) => patchProps({ color: hex, "outline-color": hex })}
            />
            <ColorPickerRow
              id="mil-active-outline"
              label="激活描边"
              value={activeHex}
              fallbackHex="#facc15"
              disabled={disabled}
              onChange={(hex) =>
                patchProps({ activeOutlineColor: hex, "active-outline-color": hex })
              }
            />
            <PropertyRow label="描边宽度">
              <ValidatedNumberInput
                id="mil-outline-w"
                value={outlineWidth}
                min={1}
                max={12}
                step={0.5}
                disabled={disabled}
                onCommit={(v) => patchProps({ strokeWidth: v, "outline-width": v })}
              />
            </PropertyRow>
            <PointsListEditor
              title="控制点"
              points={points}
              minPoints={spec.minPoints}
              maxPoints={spec.maxPoints}
              disabled={disabled}
              onChange={(nextPts) =>
                patchProps({ points: nextPts, "control-points": nextPts })
              }
            />
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  if (
    mode === "marker-child" ||
    mode === "flyline-child" ||
    mode === "fence-child" ||
    mode === "tube-child" ||
    mode === "light-trail-child" ||
    mode === "polygon-child"
  ) {
    const parentNode = node.parentId
      ? (scene.nodes ?? []).find((n) => n.id === node.parentId)
      : undefined
    const parentStates = Array.isArray(parentNode?.props?.states)
      ? (parentNode.props.states as Record<string, unknown>[])
      : []
    const followChoices = getFollowMeshChoices(scene, node.id)
    const childPoints = Array.isArray(props.points)
      ? (props.points as TwinVector3[])
      : [
          [0, 0, 0] as TwinVector3,
          [4, 0, 0] as TwinVector3,
          [4, 0, 4] as TwinVector3,
        ]

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
        {renderHeader(
          isDataChild ? "数据驱动子项" : pieceType || "标绘子项",
          <MapPin className="size-3.5 shrink-0 text-sky-400" />,
        )}
        <InspectorSection
          title="子项配置"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          onReset={() =>
            patchProps({
              "show-at-night": false,
              "mark-text": "",
              "follow-mesh": "",
              followMeshId: "",
              "mark-style": "",
              "style-state": "",
              "style-from": "",
              "animation-speed": 1,
              curvature: 0,
              close: false,
              closed: false,
              是否闭合: false,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            {isDataChild && (
              <Alert className="border-sky-500/30 bg-sky-500/10 px-2 py-1.5">
                <Lock className="size-3.5 text-sky-400" />
                <AlertDescription className="text-[11px] text-sky-200">
                  坐标由数据层自动维护，位置字段处于只读锁定状态。
                </AlertDescription>
              </Alert>
            )}
            <SwitchRow
              label="显示"
              checked={node.visible !== false}
              disabled={disabled}
              onCheckedChange={(v) =>
                patchRoot((p) => ({
                  ...p,
                  visible: v,
                  props: { ...p.props, enable: v },
                }))
              }
            />
            {mode === "marker-child" && (
              <>
                <SwitchRow
                  label="仅在夜晚显示"
                  checked={readBool(props["show-at-night"], false)}
                  disabled={disabled}
                  onCheckedChange={(v) => patchProps({ "show-at-night": v })}
                />
                <PropertyRow label="标记文本">
                  <Input
                    value={readStr(props["mark-text"], node.name)}
                    disabled={disabled}
                    className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchProps({ "mark-text": e.target.value })}
                  />
                </PropertyRow>
                <SelectRow
                  label="跟随物体"
                  value={readStr(props["follow-mesh"] ?? props.followMeshId, "__none__")}
                  disabled={disabled}
                  options={[
                    { value: "__none__", label: "不跟随" },
                    ...followChoices.map((c) => ({ value: c.id, label: c.name })),
                  ]}
                  onValueChange={(v) => {
                    const resolved = v === "__none__" ? "" : v
                    patchProps({ "follow-mesh": resolved, followMeshId: resolved })
                  }}
                />
                <PropertyRow label="独立样式覆盖">
                  <Input
                    value={readStr(props["mark-style"])}
                    disabled={disabled}
                    placeholder="可选状态或贴图样式覆盖"
                    className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchProps({ "mark-style": e.target.value })}
                  />
                </PropertyRow>
              </>
            )}
            {parentStates.length > 0 && (
              <SelectRow
                label="默认状态"
                value={readStr(props["style-state"], "default")}
                disabled={disabled}
                options={parentStates.map((st, idx) => ({
                  value: readStr(st.stateId, idx === 0 ? "default" : `state-${idx}`),
                  label: readStr(st.label, `状态 ${idx + 1}`),
                }))}
                onValueChange={(v) => patchProps({ "style-state": v })}
              />
            )}
            {mode === "flyline-child" && (
              <>
                <SelectRow
                  label="样式来源"
                  value={readStr(props["style-from"], "manager")}
                  disabled={disabled}
                  options={[
                    { value: "manager", label: "继承管理器" },
                    { value: "custom", label: "自定义状态" },
                  ]}
                  onValueChange={(v) => patchProps({ "style-from": v })}
                />
                <Vec3Row
                  idPrefix="fly-start"
                  label="起始位置"
                  value={readVec3(props["start-position"], [0, 0, 0])}
                  disabled={disabled || isDataChild}
                  onCommit={(v) => patchProps({ "start-position": v })}
                />
                <Vec3Row
                  idPrefix="fly-end"
                  label="结束位置"
                  value={readVec3(props["end-position"], [8, 0, 0])}
                  disabled={disabled || isDataChild}
                  onCommit={(v) => patchProps({ "end-position": v })}
                />
                <PropertyRow label="动画速度">
                  <ValidatedNumberInput
                    id="fly-child-spd"
                    value={readNum(props["animation-speed"], 1)}
                    min={0}
                    max={100}
                    step={0.1}
                    disabled={disabled}
                    onCommit={(v) => patchProps({ "animation-speed": v })}
                  />
                </PropertyRow>
                <PropertyRow label="飞线曲率">
                  <ValidatedNumberInput
                    id="fly-child-curv"
                    value={readNum(props.curvature, 0.35)}
                    min={0}
                    max={1}
                    step={0.01}
                    disabled={disabled}
                    onCommit={(v) => patchProps({ curvature: v })}
                  />
                </PropertyRow>
              </>
            )}
            {mode !== "flyline-child" && (
              <Vec3Row
                idPrefix="child-pos"
                label="位置"
                value={readVec3(node.position, [0, 0, 0])}
                disabled={disabled || isDataChild}
                onCommit={(v) => patchRoot((p) => ({ ...p, position: v }))}
              />
            )}
            {mode === "marker-child" && (
              <>
                <Vec3Row
                  idPrefix="child-rot"
                  label="旋转"
                  value={readVec3(node.rotationDeg, [0, 0, 0])}
                  min={-360}
                  max={360}
                  step={1}
                  disabled={disabled}
                  onCommit={(v) => patchRoot((p) => ({ ...p, rotationDeg: v }))}
                />
                <Vec3Row
                  idPrefix="child-scale"
                  label="缩放"
                  value={readVec3(node.scale, [1, 1, 1])}
                  min={0.01}
                  max={500}
                  disabled={disabled}
                  onCommit={(v) => patchRoot((p) => ({ ...p, scale: v }))}
                />
              </>
            )}
            {(mode === "fence-child" || mode === "light-trail-child") && (
              <SwitchRow
                label="是否闭合"
                checked={readBool(props.close ?? props["是否闭合"], mode === "fence-child")}
                disabled={disabled}
                onCheckedChange={(v) => patchProps({ close: v, closed: v, 是否闭合: v })}
              />
            )}
            {(mode === "fence-child" ||
              mode === "tube-child" ||
              mode === "light-trail-child" ||
              mode === "polygon-child") && (
              <PointsListEditor
                title="经过点"
                points={childPoints}
                minPoints={mode === "polygon-child" ? 3 : 2}
                disabled={disabled || isDataChild}
                onChange={(nextPts) => patchProps({ points: nextPts })}
              />
            )}
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  if (mode === "marker-manager-v2") {
    const states = Array.isArray(props.states)
      ? (props.states as Record<string, unknown>[])
      : [{ stateId: "default", label: "默认状态", bodyKind: 0, textColor: "#ffffff" }]
    const autoSelect = readStr(props.autoSelect ?? props["auto-select-way"], "none")
    const applyMarkerOpt = (key: string, val: unknown, directPatch?: Record<string, unknown>) => {
      if (onApplyMarkerSchemaPatch) {
        onApplyMarkerSchemaPatch(key, val)
        if (directPatch) patchProps(directPatch)
      } else {
        patchProps({ [key]: val, ...directPatch })
      }
    }

    const isShanhaibiMarkerGroup = Boolean(
      props.shanhaibiMarkerGroup || props.emptyMarkerCluster || props.bodyType === "model3d",
    )
    if (isShanhaibiMarkerGroup) {
      return (
        <ShanhaibiMarkerGroupInspector
          scene={scene}
          node={node}
          props={props}
          states={states}
          activeStateId={activeStateId}
          panelCandidates={panelCandidates}
          disabled={disabled}
          onPatchRoot={patchRoot}
          onPatchProps={patchProps}
          onPatchLayer={onPatchLayer}
          onApplyMarkerOpt={applyMarkerOpt}
          onAddChildInstance={onAddChildInstance}
        />
      )
    }

    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
        {renderHeader("标记管理器", <MapPin className="size-3.5 shrink-0 text-sky-400" />)}
        <InspectorSection
          title="基础设置"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          onReset={() => {
            patchRoot((p) => ({
              ...p,
              visible: true,
              props: {
                ...p.props,
                enable: true,
                disableClick: false,
                "disable-click": false,
                simultaneousSelect: false,
                "coexist-active": false,
                clickToDeselect: true,
                "cancel-click-enable": true,
                hideUnselectedOnSelect: false,
                "hide-others-when-select": false,
                positionTween: true,
                "position-tween": true,
                "towards-to-earth": false,
                towardsToEarth: false,
                "children-scaling": 1,
                "children-adaptive-scale": false,
                "children-adaptive-start-radius": 50,
              },
            }))
            onPatchLayer?.({ hidden: false })
          }}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SwitchRow
              label="显示"
              checked={node.visible !== false}
              disabled={disabled}
              onCheckedChange={(v) => {
                patchRoot((p) => ({
                  ...p,
                  visible: v,
                  props: { ...p.props, enable: v },
                }))
                onPatchLayer?.({ hidden: !v })
              }}
            />
            <SwitchRow
              label="禁止点击"
              checked={readBool(props.disableClick ?? props["disable-click"], false)}
              disabled={disabled}
              onCheckedChange={(v) => applyMarkerOpt("disable-click", v)}
            />
            <SwitchRow
              label="同时选中"
              checked={readBool(props.simultaneousSelect ?? props["coexist-active"], false)}
              disabled={disabled}
              onCheckedChange={(v) => applyMarkerOpt("coexist-active", v)}
            />
            <SwitchRow
              label="点击取消选中"
              checked={readBool(props.clickToDeselect ?? props["cancel-click-enable"], true)}
              disabled={disabled}
              onCheckedChange={(v) => applyMarkerOpt("cancel-click-enable", v)}
            />
            <SwitchRow
              label="仅显示选中"
              checked={readBool(
                props.hideUnselectedOnSelect ?? props["hide-others-when-select"],
                false,
              )}
              disabled={disabled}
              onCheckedChange={(v) => applyMarkerOpt("hide-others-when-select", v)}
            />
            <SwitchRow
              label="位置补间"
              tooltip={SHANHAIBI_TOOLTIPS.markerPositionTween}
              checked={readBool(props.positionTween ?? props["position-tween"], true)}
              disabled={disabled}
              onCheckedChange={(v) => applyMarkerOpt("position-tween", v)}
            />
            <SwitchRow
              label="朝向地球中心"
              checked={readBool(props["towards-to-earth"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "towards-to-earth": v, towardsToEarth: v })}
            />
            <PropertyRow label="全局缩放">
              <ValidatedNumberInput
                id="mk-cscale"
                value={readNum(props["children-scaling"], 1)}
                min={0.01}
                max={500}
                step={0.1}
                disabled={disabled}
                onCommit={(v) => patchProps({ "children-scaling": v })}
              />
            </PropertyRow>
            <SwitchRow
              label="缩放时不变"
              tooltip={SHANHAIBI_TOOLTIPS.markerAdaptiveScale}
              checked={readBool(props["children-adaptive-scale"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "children-adaptive-scale": v })}
            />
            {readBool(props["children-adaptive-scale"], false) && (
              <PropertyRow label="自适应起始半径">
                <ValidatedNumberInput
                  id="mk-adapt-r"
                  value={readNum(props["children-adaptive-start-radius"], 50)}
                  min={0}
                  max={100000}
                  step={5}
                  disabled={disabled}
                  suffix="m"
                  onCommit={(v) => patchProps({ "children-adaptive-start-radius": v })}
                />
              </PropertyRow>
            )}
            {onAddChildInstance && (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={disabled}
                className="mt-1 h-6 w-full rounded-[2px] text-[11px]"
                onClick={() => onAddChildInstance(node.id)}
              >
                <Plus className="mr-1 size-3" />
                添加自由标记点
              </Button>
            )}
          </FieldGroup>
        </InspectorSection>

        <WorldOriginSection
          scene={scene}
          node={node}
          disabled={disabled}
          onPatchProps={patchProps}
        />

        <InspectorSection
          title="状态样式配置"
          open={stateStyleOpen}
          onOpenChange={setStateStyleOpen}
          onReset={() =>
            patchProps({
              "mark-state-way": "default",
              "mark-default-state": "",
              "mark-click": false,
              "mark-click-state": "",
              "click-style-state": "",
              "mark-hover": false,
              "mark-hover-state": "",
              "hover-style-state": "",
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SelectRow
              label="状态匹配方式"
              value={readStr(props["mark-state-way"] ?? props["base-state-way"], "name")}
              disabled={disabled}
              options={[
                { value: "name", label: "名称匹配" },
                { value: "condition", label: "数据条件" },
                { value: "cluster", label: "聚合簇样式" },
              ]}
              onValueChange={(v) => patchProps({ "mark-state-way": v })}
            />
            <PropertyRow label="默认状态名">
              <Input
                value={readStr(props["mark-default-state"], "default")}
                disabled={disabled}
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchProps({ "mark-default-state": e.target.value })}
              />
            </PropertyRow>
            <SwitchRow
              label="点击切换状态"
              checked={readBool(props["mark-click"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-click": v })}
            />
            <PropertyRow label="点击激活状态">
              <Input
                value={readStr(props["mark-click-state"] ?? props["click-style-state"])}
                disabled={disabled}
                placeholder="点击切换目标状态名"
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchProps({ "mark-click-state": e.target.value, "click-style-state": e.target.value })
                }
              />
            </PropertyRow>
            <SwitchRow
              label="悬停切换状态"
              checked={readBool(props["mark-hover"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-hover": v })}
            />
            <PropertyRow label="悬停激活状态">
              <Input
                value={readStr(props["mark-hover-state"] ?? props["hover-style-state"])}
                disabled={disabled}
                placeholder="悬停切换目标状态名"
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchProps({ "mark-hover-state": e.target.value, "hover-style-state": e.target.value })
                }
              />
            </PropertyRow>
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="标记状态与样式"
          open={styleOpen}
          onOpenChange={setStyleOpen}
          onReset={() =>
            patchProps({
              "mark-texture": "",
              "mark-enable": true,
              "mark-follow-text": false,
              "mark-padding": [0, 0],
              markSize: [4, 4],
              "mark-size": [4, 4],
              "mark-scaling": [1, 1],
              markOffset: [0, 2, 0],
              "mark-offset": [0, 2, 0],
              "mark-rotation": [0, 0, 0],
              faceMode: "face-camera-all",
              "mark-face-mode": "face-camera-all",
              "mark-material-alpha": 1,
              "opacity-texture-alpha-mode": "combine",
              "mark-is-pickable": true,
              selfLit: true,
              "mark-material-unlit": true,
              disableLighting: false,
              "mark-material-disableLighting": false,
              "mark-material-fog": true,
              "mark-material-disable-depth-write": false,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <div className="flex items-center justify-between text-[11px] text-muted-foreground">
              <span>状态列表 ({states.length})</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                className="h-5 px-1.5 text-[10px]"
                onClick={() =>
                  patchProps({
                    states: [
                      ...states,
                      {
                        stateId: `state-${states.length + 1}`,
                        label: `状态${states.length + 1}`,
                        bodyKind: 0,
                        textColor: "#ffffff",
                      },
                    ],
                  })
                }
              >
                <Plus className="mr-0.5 size-3" />
                新增状态
              </Button>
            </div>
            <PropertyRow label="标记贴图">
              <Input
                value={readStr(props["mark-texture"] ?? readStr(states[0]?.bodyUrl))}
                disabled={disabled}
                placeholder="/kits/plotting/textures/..."
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchProps({ "mark-texture": e.target.value })}
              />
            </PropertyRow>
            <SwitchRow
              label="显示标记"
              checked={readBool(props["mark-enable"], true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-enable": v })}
            />
            <SwitchRow
              label="背景跟随文本"
              checked={readBool(props["mark-follow-text"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-follow-text": v })}
            />
            <Vec2Row
              idPrefix="mk-pad"
              label="内边距"
              labels={["W", "H"]}
              value={readVec2(props["mark-padding"], [0, 0])}
              min={0}
              max={200}
              disabled={disabled}
              onCommit={(v) => patchProps({ "mark-padding": v })}
            />
            <Vec2Row
              idPrefix="mk-size"
              label="三维尺寸"
              value={readVec2(props.markSize ?? props["mark-size"], [4, 4])}
              min={0.1}
              max={500}
              disabled={disabled}
              onCommit={(v) => patchProps({ markSize: v, "mark-size": v })}
            />
            <Vec2Row
              idPrefix="mk-scaling"
              label="标记缩放"
              labels={["X", "Y"]}
              value={readVec2(props["mark-scaling"], [1, 1])}
              min={0.01}
              max={500}
              disabled={disabled}
              onCommit={(v) => patchProps({ "mark-scaling": v })}
            />
            <Vec3Row
              idPrefix="mk-off"
              label="三维偏移"
              value={readVec3(props.markOffset ?? props["mark-offset"], [0, 2, 0])}
              disabled={disabled}
              onCommit={(v) => patchProps({ markOffset: v, "mark-offset": v })}
            />
            <Vec3Row
              idPrefix="mk-rot"
              label="旋转"
              value={readVec3(props["mark-rotation"], [0, 0, 0])}
              min={-360}
              max={360}
              disabled={disabled}
              onCommit={(v) => patchProps({ "mark-rotation": v })}
            />
            <SelectRow
              label="朝向"
              value={readStr(props.faceMode ?? props["mark-face-mode"], "face-camera-all")}
              disabled={disabled}
              options={[
                { value: "face-camera-all", label: "始终面向相机" },
                { value: "face-camera-y", label: "仅Y轴面向相机" },
                { value: "normal", label: "固定朝向" },
              ]}
              onValueChange={(v) => patchProps({ faceMode: v, "mark-face-mode": v })}
            />
            <PropertyRow label="标记透明度">
              <ValidatedNumberInput
                id="mk-mat-alpha"
                value={readNum(props["mark-material-alpha"], 1)}
                min={0}
                max={1}
                step={0.05}
                disabled={disabled}
                onCommit={(v) => patchProps({ "mark-material-alpha": v })}
              />
            </PropertyRow>
            <SelectRow
              label="透明混合模式"
              value={readStr(props["opacity-texture-alpha-mode"], "combine")}
              disabled={disabled}
              options={[
                { value: "combine", label: "合并 (Combine)" },
                { value: "add", label: "叠加 (Add)" },
                { value: "subtract", label: "相减 (Subtract)" },
                { value: "multiply", label: "正片叠底 (Multiply)" },
              ]}
              onValueChange={(v) => patchProps({ "opacity-texture-alpha-mode": v })}
            />
            <SwitchRow
              label="允许拾取"
              checked={readBool(props["mark-is-pickable"], true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-is-pickable": v })}
            />
            <SwitchRow
              label="自发光"
              checked={readBool(props.selfLit ?? props["mark-material-unlit"], true)}
              disabled={disabled}
              onCheckedChange={(v) => applyMarkerOpt("mark-material-unlit", v)}
            />
            <SwitchRow
              label="禁用光照"
              checked={readBool(props.disableLighting ?? props["mark-material-disableLighting"], false)}
              disabled={disabled}
              onCheckedChange={(v) => applyMarkerOpt("mark-material-disableLighting", v)}
            />
            <SwitchRow
              label="启用雾效"
              checked={readBool(props["mark-material-fog"], true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-material-fog": v })}
            />
            <SwitchRow
              label="关闭深度写入"
              checked={readBool(props["mark-material-disable-depth-write"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-material-disable-depth-write": v })}
            />
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="标记文本"
          open={textOpen}
          onOpenChange={setTextOpen}
          onReset={() =>
            patchProps({
              "mark-text-color": "#ffffff",
              "mark-text-font-size": 14,
              "mark-text-bold": false,
              "mark-text-offset": [0, 0.8, 0],
              "mark-text-rotation": [0, 0, 0],
              "mark-text-arrangement": "horizontal",
              "mark-text-face-mode": "face-camera-all",
              "mark-text-unlit": true,
              "mark-text-fog": true,
              "mark-text-lod-check": false,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <ColorPickerRow
              id="mk-txt-col"
              label="文字颜色"
              value={readStr(props["mark-text-color"], "#ffffff")}
              fallbackHex="#ffffff"
              disabled={disabled}
              onChange={(hex) => patchProps({ "mark-text-color": hex })}
            />
            <PropertyRow label="文字大小">
              <ValidatedNumberInput
                id="mk-txt-sz"
                ariaLabel="文字大小"
                value={readNum(props["mark-text-font-size"], 14)}
                min={8}
                max={96}
                step={1}
                disabled={disabled}
                suffix="px"
                onCommit={(v) => patchProps({ "mark-text-font-size": v })}
              />
            </PropertyRow>
            <SwitchRow
              label="加粗"
              checked={readBool(props["mark-text-bold"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-text-bold": v })}
            />
            <Vec3Row
              idPrefix="mk-txt-off"
              label="文本偏移"
              value={readVec3(props["mark-text-offset"], [0, 0.8, 0])}
              disabled={disabled}
              onCommit={(v) => patchProps({ "mark-text-offset": v })}
            />
            <Vec3Row
              idPrefix="mk-txt-rot"
              label="文本旋转"
              value={readVec3(props["mark-text-rotation"], [0, 0, 0])}
              min={-360}
              max={360}
              step={1}
              disabled={disabled}
              onCommit={(v) => patchProps({ "mark-text-rotation": v })}
            />
            <SelectRow
              label="文字排列"
              value={readStr(props["mark-text-arrangement"], "horizontal")}
              disabled={disabled}
              options={[
                { value: "horizontal", label: "横向排列" },
                { value: "vertical", label: "竖向排列" },
              ]}
              onValueChange={(v) => patchProps({ "mark-text-arrangement": v })}
            />
            <SelectRow
              label="文字朝向"
              value={readStr(props["mark-text-face-mode"], "face-camera-all")}
              disabled={disabled}
              options={[
                { value: "face-camera-all", label: "始终面向相机" },
                { value: "face-camera-y", label: "仅Y轴面向相机" },
                { value: "normal", label: "固定朝向" },
              ]}
              onValueChange={(v) => patchProps({ "mark-text-face-mode": v })}
            />
            <SwitchRow
              label="文字无光照"
              checked={readBool(props["mark-text-unlit"], true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-text-unlit": v })}
            />
            <SwitchRow
              label="文字受雾效影响"
              checked={readBool(props["mark-text-fog"], true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-text-fog": v })}
            />
            <SwitchRow
              label="文本LOD检测"
              checked={readBool(props["mark-text-lod-check"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "mark-text-lod-check": v })}
            />
          </FieldGroup>
        </InspectorSection>

        <SharedManagerPopupSection
          props={props}
          disabled={disabled}
          includeConnectionLine={true}
          panelCandidates={panelCandidates}
          onPatchProps={patchProps}
        />

        <InspectorSection
          title="自动选中与距离检测"
          open={autoOpen}
          onOpenChange={setAutoOpen}
          onReset={() =>
            patchProps({
              "carousel-display": "select",
              carouselLoop: true,
              "carousel-loop": true,
              carouselIntervalSec: 3,
              "carousel-duration": 3,
              "check-target": "",
              autoSelectDistanceM: 40,
              distance: 40,
              distanceRange: [0, 40],
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SelectRow
              label="选中方式"
              value={autoSelect}
              disabled={disabled}
              options={[
                { value: "none", label: "无" },
                { value: "carousel", label: "轮播选中" },
                { value: "distance", label: "距离检测" },
              ]}
              onValueChange={(v) => applyMarkerOpt("auto-select-way", v)}
            />
            {autoSelect === "carousel" && (
              <>
                <SelectRow
                  label="轮播显示模式"
                  value={readStr(props["carousel-display"], "select")}
                  disabled={disabled}
                  options={[
                    { value: "select", label: "仅显示选中" },
                    { value: "all", label: "展示全部并聚焦" },
                  ]}
                  onValueChange={(v) => patchProps({ "carousel-display": v })}
                />
                <SwitchRow
                  label="循环播放"
                  checked={readBool(props.carouselLoop ?? props["carousel-loop"], true)}
                  disabled={disabled}
                  onCheckedChange={(v) => applyMarkerOpt("carousel-loop", v)}
                />
                <PropertyRow label="轮播间隔">
                  <ValidatedNumberInput
                    id="mk-carousel-sec"
                    ariaLabel="轮播间隔"
                    value={readNum(props.carouselIntervalSec ?? props["carousel-duration"], 3)}
                    min={0.25}
                    max={3600}
                    step={0.5}
                    disabled={disabled}
                    suffix="s"
                    onCommit={(v) => applyMarkerOpt("carousel-duration", v)}
                  />
                </PropertyRow>
              </>
            )}
            {autoSelect === "distance" && (
              <>
                <PropertyRow label="检测目标节点">
                  <Input
                    value={readStr(props["check-target"])}
                    disabled={disabled}
                    placeholder="默认主相机，可指定节点ID"
                    className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                    onChange={(e) => patchProps({ "check-target": e.target.value })}
                  />
                </PropertyRow>
                <PropertyRow label="触发距离">
                  <ValidatedNumberInput
                    id="mk-dist-m"
                    value={readNum(props.autoSelectDistanceM ?? props.distance, 40)}
                    min={0.5}
                    max={10000}
                    step={1}
                    disabled={disabled}
                    suffix="m"
                    onCommit={(v) => applyMarkerOpt("distance", v)}
                  />
                </PropertyRow>
                <Vec2Row
                  idPrefix="mk-dist-range"
                  label="距离区间"
                  labels={["近", "远"]}
                  value={readVec2(props.distanceRange, [0, 40])}
                  min={0}
                  max={100000}
                  step={1}
                  disabled={disabled}
                  onCommit={(v) => patchProps({ distanceRange: v })}
                />
              </>
            )}
          </FieldGroup>
        </InspectorSection>

        <InspectorSection
          title="坐标数据"
          open={csvOpen}
          onOpenChange={setCsvOpen}
          onReset={() => {
            setCsvDrafts((prev) => ({ ...prev, [`${node.id}:marker`]: "" }))
            patchProps({ items: [] })
          }}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            {(() => {
              const markerCsvText = csvDrafts[`${node.id}:marker`] ?? formatMarkerCsv(props.items)
              const hasFullWidthComma = /[，、]/.test(markerCsvText)
              return (
                <>
                  <Textarea
                    aria-label="坐标数据"
                    rows={3}
                    disabled={disabled}
                    placeholder="m-1, 站点A, 10, 0, -5"
                    className="min-h-[60px] rounded-[2px] font-mono text-[11px]"
                    value={markerCsvText}
                    onChange={(e) =>
                      setCsvDrafts((prev) => ({ ...prev, [`${node.id}:marker`]: e.target.value }))
                    }
                  />
                  {hasFullWidthComma && (
                    <p role="alert" className="text-[11px] text-destructive">
                      请使用英文逗号分隔坐标数据（当前包含全角逗号）
                    </p>
                  )}
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={disabled || hasFullWidthComma}
                    className="h-6 w-full rounded-[2px] text-[11px]"
                    onClick={() => {
                      patchProps({ items: parseMarkerCsv(markerCsvText) })
                    }}
                  >
                    应用坐标数据
                  </Button>
                </>
              )
            })()}
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  if (mode === "flyline-manager") {
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
        {renderHeader("飞线管理器", <Sparkles className="size-3.5 shrink-0 text-sky-400" />)}
        <InspectorSection
          title="飞线基础参数"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          onReset={() =>
            patchProps({
              pickable: true,
              straight: false,
              "straight-flyline": false,
              thickness: 0.25,
              "flyline-size": 0.25,
              tessellation: 24,
              "flyline-tessellation": 24,
              yOffset: 0,
              "flyline-y": 0,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SwitchRow
              label="显示"
              checked={node.visible !== false}
              disabled={disabled}
              onCheckedChange={(v) => patchRoot((p) => ({ ...p, visible: v, props: { ...p.props, enable: v } }))}
            />
            <SwitchRow
              label="允许拾取"
              checked={readBool(props.pickable, true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ pickable: v })}
            />
            <SwitchRow
              label="直线飞线"
              checked={readBool(props.straight ?? props["straight-flyline"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ straight: v, "straight-flyline": v })}
            />
            <PropertyRow label="飞线粗细">
              <ValidatedNumberInput
                id="fly-size"
                ariaLabel="飞线粗细"
                value={readNum(props.thickness ?? props["flyline-size"], 0.25)}
                min={0.01}
                max={20}
                step={0.05}
                disabled={disabled}
                onCommit={(v) => patchProps({ thickness: v, "flyline-size": v })}
              />
            </PropertyRow>
            <PropertyRow label="飞线细分度">
              <ValidatedNumberInput
                id="fly-tess"
                value={readNum(props.tessellation ?? props["flyline-tessellation"], 24)}
                min={2}
                max={64}
                step={1}
                integer={true}
                disabled={disabled}
                onCommit={(v) => patchProps({ tessellation: v, "flyline-tessellation": v })}
              />
            </PropertyRow>
            <PropertyRow label="Y轴偏移">
              <ValidatedNumberInput
                id="fly-yoff"
                value={readNum(props.yOffset ?? props["flyline-y"], 0)}
                min={-1000}
                max={1000}
                step={0.1}
                disabled={disabled}
                onCommit={(v) => patchProps({ yOffset: v, "flyline-y": v })}
              />
            </PropertyRow>
            {onAddChildInstance && (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={disabled}
                className="mt-1 h-6 w-full rounded-[2px] text-[11px]"
                onClick={() => onAddChildInstance(node.id)}
              >
                <Plus className="mr-1 size-3" />
                添加飞线子项
              </Button>
            )}
          </FieldGroup>
        </InspectorSection>
        <WorldOriginSection scene={scene} node={node} disabled={disabled} onPatchProps={patchProps} />
        <TextureChannelEditor
          title="基础贴图"
          prefix="albedo-texture"
          wireUrlKey="baseTextureUrl"
          wireColorKey="albedoColor"
          props={props}
          disabled={disabled}
          includeAlpha={true}
          onPatchProps={patchProps}
        />
        <TextureChannelEditor
          title="发光贴图"
          prefix="emissive-texture"
          wireUrlKey="emissiveTextureUrl"
          wireColorKey="emissiveColor"
          props={props}
          disabled={disabled}
          includeNightToggle={true}
          onPatchProps={patchProps}
        />
        <SharedManagerBaseSection props={props} disabled={disabled} onPatchProps={patchProps} />
        <SharedManagerPopupSection
          props={props}
          disabled={disabled}
          panelCandidates={panelCandidates}
          onPatchProps={patchProps}
        />
      </div>
    )
  }

  if (mode === "fence-manager") {
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
        {renderHeader("电子围栏管理器", <Shield className="size-3.5 shrink-0 text-cyan-400" />)}
        <InspectorSection
          title="围栏基础参数"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          onReset={() =>
            patchProps({
              pickable: true,
              straight: false,
              "straight-fence": false,
              height: 4,
              "fence-height": 4,
              offset: [0, 0, 0],
              "fence-offset": [0, 0, 0],
              hasPipe: false,
              fenceTube: false,
              pipeRadius: 0.15,
              "tube-size": 0.15,
              pipeYOffset: 0,
              "tube-y": 0,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SwitchRow
              label="显示"
              checked={node.visible !== false}
              disabled={disabled}
              onCheckedChange={(v) => patchRoot((p) => ({ ...p, visible: v, props: { ...p.props, enable: v } }))}
            />
            <SwitchRow
              label="允许拾取"
              checked={readBool(props.pickable, true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ pickable: v })}
            />
            <SwitchRow
              label="直线围栏"
              checked={readBool(props.straight ?? props["straight-fence"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ straight: v, "straight-fence": v })}
            />
            <PropertyRow label="围栏高度">
              <ValidatedNumberInput
                id="fence-h"
                ariaLabel="围栏高度"
                value={readNum(props.height ?? props["fence-height"], 4)}
                min={0.1}
                max={500}
                step={0.5}
                disabled={disabled}
                suffix="m"
                onCommit={(v) => patchProps({ height: v, "fence-height": v })}
              />
            </PropertyRow>
            <Vec3Row
              idPrefix="fence-off"
              label="围栏偏移"
              value={readVec3(props.offset ?? props["fence-offset"], [0, 0, 0])}
              disabled={disabled}
              onCommit={(v) => patchProps({ offset: v, "fence-offset": v })}
            />
            <SwitchRow
              label="顶部管道"
              checked={readBool(props.hasPipe ?? props.fenceTube, false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ hasPipe: v, fenceTube: v })}
            />
            <PropertyRow label="管道粗细">
              <ValidatedNumberInput
                id="fence-prad"
                value={readNum(props.pipeRadius ?? props["tube-size"], 0.15)}
                min={0.01}
                max={5}
                step={0.05}
                disabled={disabled}
                onCommit={(v) => patchProps({ pipeRadius: v, "tube-size": v })}
              />
            </PropertyRow>
            <PropertyRow label="管道Y偏移">
              <ValidatedNumberInput
                id="fence-py"
                value={readNum(props.pipeYOffset ?? props["tube-y"], 0)}
                min={-100}
                max={500}
                step={0.1}
                disabled={disabled}
                onCommit={(v) => patchProps({ pipeYOffset: v, "tube-y": v })}
              />
            </PropertyRow>
            {onAddChildInstance && (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={disabled}
                className="mt-1 h-6 w-full rounded-[2px] text-[11px]"
                onClick={() => onAddChildInstance(node.id)}
              >
                <Plus className="mr-1 size-3" />
                添加围栏区域
              </Button>
            )}
          </FieldGroup>
        </InspectorSection>
        <WorldOriginSection scene={scene} node={node} disabled={disabled} onPatchProps={patchProps} />
        <TextureChannelEditor
          title="基础贴图"
          prefix="albedo-texture"
          wireUrlKey="baseTextureUrl"
          wireColorKey="albedoColor"
          props={props}
          disabled={disabled}
          includeAlpha={true}
          onPatchProps={patchProps}
        />
        <TextureChannelEditor
          title="发光贴图"
          prefix="emissive-texture"
          wireUrlKey="emissiveTextureUrl"
          wireColorKey="emissiveColor"
          props={props}
          disabled={disabled}
          includeNightToggle={true}
          onPatchProps={patchProps}
        />
        <TextureChannelEditor
          title="顶部光管发光贴图"
          prefix="tube-emissive-texture"
          wireColorKey="tubeEmissiveColor"
          props={props}
          disabled={disabled}
          includeNightToggle={true}
          includeAnim={false}
          onPatchProps={patchProps}
        />
        <SharedManagerBaseSection props={props} disabled={disabled} onPatchProps={patchProps} />
        <SharedManagerPopupSection
          props={props}
          disabled={disabled}
          panelCandidates={panelCandidates}
          onPatchProps={patchProps}
        />
      </div>
    )
  }

  if (mode === "tube-marker-manager") {
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
        {renderHeader("管道管理器", <Sparkles className="size-3.5 shrink-0 text-amber-400" />)}
        <InspectorSection
          title="管道基础参数"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          onReset={() =>
            patchProps({
              radius: 0.35,
              "tube-radius": 0.35,
              offset: [0, 0, 0],
              "tube-offset": [0, 0, 0],
              connectSegments: true,
              "connect-tube": true,
              disableLighting: false,
              unlit: false,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SwitchRow
              label="显示"
              checked={node.visible !== false}
              disabled={disabled}
              onCheckedChange={(v) => patchRoot((p) => ({ ...p, visible: v, props: { ...p.props, enable: v } }))}
            />
            <PropertyRow label="管道半径">
              <ValidatedNumberInput
                id="tube-rad"
                ariaLabel="管道半径"
                value={readNum(props.radius ?? props["tube-radius"], 0.35)}
                min={0.01}
                max={100}
                step={0.05}
                disabled={disabled}
                suffix="m"
                onCommit={(v) => patchProps({ radius: v, "tube-radius": v })}
              />
            </PropertyRow>
            <Vec3Row
              idPrefix="tube-off"
              label="管道偏移"
              value={readVec3(props.offset ?? props["tube-offset"], [0, 0, 0])}
              disabled={disabled}
              onCommit={(v) => patchProps({ offset: v, "tube-offset": v })}
            />
            <SwitchRow
              label="连接管道"
              tooltip={SHANHAIBI_TOOLTIPS.tubeConnect}
              checked={readBool(props.connectSegments ?? props["connect-tube"], true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ connectSegments: v, "connect-tube": v })}
            />
            <SwitchRow
              label="禁用光照"
              checked={readBool(props.disableLighting, false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ disableLighting: v })}
            />
            <SwitchRow
              label="自发光无光照"
              checked={readBool(props.unlit, false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ unlit: v })}
            />
          </FieldGroup>
        </InspectorSection>
        <WorldOriginSection scene={scene} node={node} disabled={disabled} onPatchProps={patchProps} />
        <TextureChannelEditor
          title="基础贴图"
          prefix="albedo-texture"
          wireUrlKey="baseTextureUrl"
          wireColorKey="albedoColor"
          props={props}
          disabled={disabled}
          includeAlpha={true}
          onPatchProps={patchProps}
        />
        <TextureChannelEditor
          title="透明贴图"
          prefix="opacity-texture"
          wireUrlKey="alphaTextureUrl"
          props={props}
          disabled={disabled}
          includeOpacityMode={true}
          onPatchProps={patchProps}
        />
        <TextureChannelEditor
          title="发光贴图"
          prefix="emissive-texture"
          wireUrlKey="emissiveTextureUrl"
          wireColorKey="emissiveColor"
          props={props}
          disabled={disabled}
          includeNightToggle={true}
          includeGlowAutoAdapt={true}
          defaultOpen={true}
          onPatchProps={patchProps}
        />
        <TextureChannelEditor
          title="粗糙/金属贴图"
          prefix="metallic-texture"
          wireUrlKey="roughMetalTextureUrl"
          props={props}
          disabled={disabled}
          includeMetallic={true}
          onPatchProps={patchProps}
        />
        <SharedManagerBaseSection props={props} disabled={disabled} onPatchProps={patchProps} />
        <SharedManagerPopupSection
          props={props}
          disabled={disabled}
          panelCandidates={panelCandidates}
          onPatchProps={patchProps}
        />
      </div>
    )
  }

  if (mode === "light-trail-manager") {
    const gradStops = Array.isArray(props.gradientColors ?? props["light-colors"])
      ? ((props.gradientColors ?? props["light-colors"]) as string[])
      : ["#0ea5e9", "#38bdf8"]
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
        {renderHeader("流光管理器", <Sparkles className="size-3.5 shrink-0 text-sky-400" />)}
        <InspectorSection
          title="流光基础参数"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          onReset={() =>
            patchProps({
              "light-stright-trail": false,
              width: 1.5,
              "light-width": 1.5,
              offset: [0, 0, 0],
              smoothness: 0.7,
              "light-smooth": 0.7,
              speed: 20,
              "light-speed": 20,
              direction: "forward",
              "light-direction": "forward",
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SwitchRow
              label="显示"
              checked={node.visible !== false}
              disabled={disabled}
              onCheckedChange={(v) => patchRoot((p) => ({ ...p, visible: v, props: { ...p.props, enable: v } }))}
            />
            <SwitchRow
              label="直线路径"
              checked={readBool(props["light-stright-trail"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "light-stright-trail": v })}
            />
            <PropertyRow label="宽度">
              <ValidatedNumberInput
                id="lt-w"
                value={readNum(props.width ?? props["light-width"], 1.5)}
                min={0.1}
                max={20}
                step={0.1}
                disabled={disabled}
                suffix="m"
                onCommit={(v) => patchProps({ width: v, "light-width": v })}
              />
            </PropertyRow>
            <Vec3Row
              idPrefix="lt-off"
              label="偏移"
              value={readVec3(props.offset, [0, 0, 0])}
              disabled={disabled}
              onCommit={(v) => patchProps({ offset: v })}
            />
            <PropertyRow label="平滑度">
              <ValidatedNumberInput
                id="lt-smooth"
                value={readNum(props.smoothness ?? props["light-smooth"], 0.7)}
                min={0}
                max={1}
                step={0.05}
                disabled={disabled}
                onCommit={(v) => patchProps({ smoothness: v, "light-smooth": v })}
              />
            </PropertyRow>
            <PropertyRow label="流光速度">
              <ValidatedNumberInput
                id="lt-spd"
                ariaLabel="流光速度"
                value={readNum(props.speed ?? props["light-speed"], 20)}
                min={0}
                max={200}
                step={0.5}
                disabled={disabled}
                suffix="m/s"
                onCommit={(v) => patchProps({ speed: v, "light-speed": v })}
              />
            </PropertyRow>
            <SelectRow
              label="流光方向"
              value={readStr(props.direction ?? props["light-direction"], "forward")}
              disabled={disabled}
              options={[
                { value: "forward", label: "正向" },
                { value: "reverse", label: "反向" },
              ]}
              onValueChange={(v) => patchProps({ direction: v, "light-direction": v })}
            />
            <GradientStopsEditor
              label="流光渐变色"
              stops={gradStops}
              disabled={disabled}
              onChange={(next) => patchProps({ gradientColors: next, "light-colors": next })}
            />
          </FieldGroup>
        </InspectorSection>
        <WorldOriginSection scene={scene} node={node} disabled={disabled} onPatchProps={patchProps} />
        <TextureChannelEditor
          title="基础与发光贴图"
          prefix="albedo-texture"
          wireUrlKey="textureUrl"
          props={props}
          disabled={disabled}
          includeNightToggle={true}
          onPatchProps={patchProps}
        />
        <SharedManagerBaseSection props={props} disabled={disabled} onPatchProps={patchProps} />
        <SharedManagerPopupSection
          props={props}
          disabled={disabled}
          includeLocation={true}
          panelCandidates={panelCandidates}
          onPatchProps={patchProps}
        />
      </div>
    )
  }

  if (mode === "polygon-manager") {
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
        {renderHeader("多边形管理器", <Sparkles className="size-3.5 shrink-0 text-sky-400" />)}
        <InspectorSection
          title="多边形参数"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          onReset={() =>
            patchProps({
              curved: false,
              "curve-polygon": false,
              thickness: 0.5,
              "polygon-thickness": 0.5,
              offset: [0, 0, 0],
              "polygon-offset": [0, 0, 0],
              pickable: true,
              multiSelect: false,
              "coexist-active": false,
              showOutline: false,
              "show-outline": false,
              outlineWidth: 1,
              "outline-width": 1,
              outlineGlowBlur: 0,
              "outline-glow-blur": 0,
              disableLighting: false,
              unlit: false,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SwitchRow
              label="显示"
              checked={node.visible !== false}
              disabled={disabled}
              onCheckedChange={(v) => patchRoot((p) => ({ ...p, visible: v, props: { ...p.props, enable: v } }))}
            />
            <SwitchRow
              label="曲线开关"
              checked={readBool(props.curved ?? props["curve-polygon"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ curved: v, "curve-polygon": v })}
            />
            <PropertyRow label="多边形厚度">
              <ValidatedNumberInput
                id="poly-thick"
                ariaLabel="多边形厚度"
                value={readNum(props.thickness ?? props["polygon-thickness"], 0.2)}
                min={0}
                max={500}
                step={0.1}
                disabled={disabled}
                onCommit={(v) => patchProps({ thickness: v, "polygon-thickness": v })}
              />
            </PropertyRow>
            <Vec3Row
              idPrefix="poly-off"
              label="偏移"
              value={readVec3(props.offset ?? props["polygon-offset"], [0, 0, 0])}
              disabled={disabled}
              onCommit={(v) => patchProps({ offset: v, "polygon-offset": v })}
            />
            <ColorPickerRow
              id="poly-col"
              label="填充颜色"
              value={readStr(props.color, "#38bdf8")}
              fallbackHex="#38bdf8"
              disabled={disabled}
              onChange={(hex) => patchProps({ color: hex })}
            />
            <SwitchRow
              label="区域可点击"
              checked={readBool(props.pickable, true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ pickable: v })}
            />
            <SwitchRow
              label="区域可同时选中"
              checked={readBool(props.multiSelect ?? props["coexist-active"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ multiSelect: v, "coexist-active": v })}
            />
            <SwitchRow
              label="显示外轮廓线"
              checked={readBool(props.showOutline ?? props["show-outline"], true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ showOutline: v, "show-outline": v })}
            />
            <ColorPickerRow
              id="poly-outline"
              label="轮廓颜色"
              value={readStr(props.outlineColor ?? props["outline-color"], "#bae6fd")}
              fallbackHex="#bae6fd"
              disabled={disabled}
              onChange={(hex) => patchProps({ outlineColor: hex, "outline-color": hex })}
            />
            <PropertyRow label="轮廓线宽">
              <ValidatedNumberInput
                id="poly-outw"
                value={readNum(props.outlineWidth ?? props["outline-width"], 1)}
                min={0.2}
                max={12}
                step={0.2}
                disabled={disabled}
                suffix="px"
                onCommit={(v) => patchProps({ outlineWidth: v, "outline-width": v })}
              />
            </PropertyRow>
            <ColorPickerRow
              id="poly-glowcol"
              label="外发光颜色"
              value={readStr(props.outlineGlowColor ?? props["outline-glow-color"], "#38bdf8")}
              fallbackHex="#38bdf8"
              disabled={disabled}
              onChange={(hex) => patchProps({ outlineGlowColor: hex, "outline-glow-color": hex })}
            />
            <PropertyRow label="外发光模糊程度">
              <ValidatedNumberInput
                id="poly-glowblur"
                value={readNum(props.outlineGlowBlur ?? props["outline-glow-blur"], 0)}
                min={0}
                max={50}
                step={1}
                disabled={disabled}
                suffix="px"
                onCommit={(v) => patchProps({ outlineGlowBlur: v, "outline-glow-blur": v })}
              />
            </PropertyRow>
            <SwitchRow
              label="禁用光照"
              checked={readBool(props.disableLighting, false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ disableLighting: v })}
            />
            <SwitchRow
              label="无光照"
              checked={readBool(props.unlit, false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ unlit: v })}
            />
          </FieldGroup>
        </InspectorSection>
        <InspectorSection
          title="数据样式"
          open={styleOpen}
          onOpenChange={setStyleOpen}
          onReset={() =>
            patchProps({
              dataStyleEnabled: false,
              showDataLabel: true,
              dataFontSize: 14,
              dataTextColor: "#ffffff",
              dataTextAlign: "center",
              dataTextOffset: [0, 0],
              dataFillColor: "#38bdf8",
              dataLineWidth: 1.5,
              dataLineColor: "#facc15",
              dataMaxMode: "infinite",
              dataMaxValue: 100,
              dataExtrudeByValue: false,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <SwitchRow
              label="启用数据样式"
              checked={readBool(props.dataStyleEnabled, false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ dataStyleEnabled: v })}
            />
            {readBool(props.dataStyleEnabled, false) && (
              <>
                <SwitchRow
                  label="显示数据文字"
                  checked={readBool(props.showDataLabel, true)}
                  disabled={disabled}
                  onCheckedChange={(v) => patchProps({ showDataLabel: v })}
                />
                <PropertyRow label="文字大小">
                  <ValidatedNumberInput
                    id="poly-dfont"
                    value={readNum(props.dataFontSize, 14)}
                    min={8}
                    max={72}
                    step={1}
                    disabled={disabled}
                    suffix="px"
                    onCommit={(v) => patchProps({ dataFontSize: v })}
                  />
                </PropertyRow>
                <ColorPickerRow
                  id="poly-dtcol"
                  label="文字颜色"
                  value={readStr(props.dataTextColor, "#ffffff")}
                  fallbackHex="#ffffff"
                  disabled={disabled}
                  onChange={(hex) => patchProps({ dataTextColor: hex })}
                />
                <SelectRow
                  label="水平对齐方式"
                  value={readStr(props.dataTextAlign, "center")}
                  disabled={disabled}
                  options={[
                    { value: "left", label: "左对齐" },
                    { value: "center", label: "居中" },
                    { value: "right", label: "右对齐" },
                  ]}
                  onValueChange={(v) => patchProps({ dataTextAlign: v })}
                />
                <Vec2Row
                  idPrefix="poly-dtoff"
                  label="文字偏移"
                  labels={["X", "Y"]}
                  value={readVec2(props.dataTextOffset, [0, 0])}
                  min={-500}
                  max={500}
                  step={1}
                  disabled={disabled}
                  onCommit={(v) => patchProps({ dataTextOffset: v })}
                />
                <ColorPickerRow
                  id="poly-dfill"
                  label="数据填充颜色"
                  value={readStr(props.dataFillColor, "#38bdf8")}
                  fallbackHex="#38bdf8"
                  disabled={disabled}
                  onChange={(hex) => patchProps({ dataFillColor: hex })}
                />
                <PropertyRow label="数据线条宽度">
                  <ValidatedNumberInput
                    id="poly-dlw"
                    value={readNum(props.dataLineWidth, 1.5)}
                    min={0.2}
                    max={12}
                    step={0.2}
                    disabled={disabled}
                    suffix="px"
                    onCommit={(v) => patchProps({ dataLineWidth: v })}
                  />
                </PropertyRow>
                <ColorPickerRow
                  id="poly-dlcol"
                  label="数据线条颜色"
                  value={readStr(props.dataLineColor, "#facc15")}
                  fallbackHex="#facc15"
                  disabled={disabled}
                  onChange={(hex) => patchProps({ dataLineColor: hex })}
                />
                <SelectRow
                  label="最大值模式"
                  value={readStr(props.dataMaxMode, "infinite")}
                  disabled={disabled}
                  options={[
                    { value: "infinite", label: "无穷大" },
                    { value: "custom", label: "自定义" },
                  ]}
                  onValueChange={(v) => patchProps({ dataMaxMode: v })}
                />
                {readStr(props.dataMaxMode, "infinite") === "custom" && (
                  <PropertyRow label="最大值数值">
                    <ValidatedNumberInput
                      id="poly-dmax"
                      value={readNum(props.dataMaxValue, 100)}
                      min={0.01}
                      max={100000000}
                      step={10}
                      disabled={disabled}
                      onCommit={(v) => patchProps({ dataMaxValue: v })}
                    />
                  </PropertyRow>
                )}
                <SwitchRow
                  label="按数值抬升厚度"
                  checked={readBool(props.dataExtrudeByValue, false)}
                  disabled={disabled}
                  onCheckedChange={(v) => patchProps({ dataExtrudeByValue: v })}
                />
              </>
            )}
          </FieldGroup>
        </InspectorSection>
        <WorldOriginSection scene={scene} node={node} disabled={disabled} onPatchProps={patchProps} />
        <TextureChannelEditor
          title="基础贴图"
          prefix="albedo-texture"
          wireUrlKey="textureUrl"
          props={props}
          disabled={disabled}
          includeAnim={false}
          includeAlpha={true}
          onPatchProps={patchProps}
        />
        <SharedManagerBaseSection props={props} disabled={disabled} onPatchProps={patchProps} />
        <SharedManagerPopupSection
          props={props}
          disabled={disabled}
          includeLocation={true}
          panelCandidates={panelCandidates}
          onPatchProps={patchProps}
        />
      </div>
    )
  }

  if (mode === "heatmap") {
    const renderMode = readStr(props.renderMode ?? props["render-mode"] ?? props.mode, "plane")
    const gradColors = Array.isArray(props.gradientColors ?? props["heatmap-circle-color"])
      ? ((props.gradientColors ?? props["heatmap-circle-color"]) as string[])
      : ["#22c55e", "#facc15", "#ef4444"]
    return (
      <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
        {renderHeader("热力图", <Sparkles className="size-3.5 shrink-0 text-orange-400" />)}
        <InspectorSection
          title="基础与渲染模式"
          open={basicOpen}
          onOpenChange={setBasicOpen}
          onReset={() =>
            patchProps({
              opacity: 100,
              positionOffset: [0, 0, 0],
              "position-offset": [0, 0, 0],
              rotationYOffset: 0,
              "rotation-y-offset": 0,
              alphaIndex: 0,
              renderMode: "plane",
              "render-mode": "plane",
              mode: "plane",
              radius: 10,
              "heatmap-circle-size": 10,
              intensity: 1,
              "heatmap-level": 1,
              precision: 1,
              "heatmap-scale": 1,
              blur: 0.85,
              "heatmap-circle-blur": 0.85,
              maxHeight: 10,
              "heatmap-max-height": 10,
              divisions: 48,
              "heatmap-divisions": 48,
              "is-pickable": true,
              maxThreshold: 100,
              maxValueMultiplier: 1,
              "max-value-multiplier": 1,
              alphaMode: "combine",
              "opacity-texture-alpha-mode": "combine",
              wireframe: false,
              "heatmap-wireframe": false,
              barSize: 1,
              "heatmap-bar-size": 1,
              barMinHeight: 0.2,
              "heatmap-bar-min-height": 0.2,
              "heatmap-bar-max-height": 10,
              barBloomWeight: 1,
              "heatmap-bar-bloom-weight": 1,
              barGradientWeight: 0.5,
              "heatmap-bar-gradient-weight": 0.5,
            })
          }
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <PropertyRow label="不透明度(%)">
              <ValidatedNumberInput
                id="hm-op"
                value={readNum(props.opacity, 100)}
                min={0}
                max={100}
                step={1}
                disabled={disabled}
                suffix="%"
                onCommit={(v) => {
                  patchProps({ opacity: v })
                  patchRoot((p) => ({ ...p, opacity: Math.max(0.05, Math.min(1, v / 100)) }))
                }}
              />
            </PropertyRow>
            <Vec3Row
              idPrefix="hm-pos-off"
              label="位置偏移"
              value={readVec3(props.positionOffset ?? props["position-offset"], [0, 0, 0])}
              disabled={disabled}
              onCommit={(v) => patchProps({ positionOffset: v, "position-offset": v })}
            />
            <PropertyRow label="Y轴旋转偏移">
              <ValidatedNumberInput
                id="hm-roty"
                value={readNum(props.rotationYOffset ?? props["rotation-y-offset"], 0)}
                min={-360}
                max={360}
                step={1}
                disabled={disabled}
                suffix="°"
                onCommit={(v) => patchProps({ rotationYOffset: v, "rotation-y-offset": v })}
              />
            </PropertyRow>
            <PropertyRow label="alphaIndex">
              <ValidatedNumberInput
                id="hm-alphaindex"
                value={readNum(props.alphaIndex, 0)}
                min={0}
                max={9999}
                step={1}
                integer={true}
                disabled={disabled}
                onCommit={(v) => patchProps({ alphaIndex: v })}
              />
            </PropertyRow>
            <SelectRow
              label="渲染模式"
              value={renderMode}
              disabled={disabled}
              options={[
                { value: "grid", label: "热力图-网格" },
                { value: "plane", label: "热力图-面性" },
                { value: "dot", label: "热力图-点阵" },
                { value: "bar3d", label: "热力图-立体柱" },
              ]}
              onValueChange={(v) =>
                patchProps({
                  renderMode: v,
                  "render-mode": v,
                  mode: v === "bar3d" ? "bar3d" : "heatmap",
                })
              }
            />
            <PropertyRow label="半径">
              <ValidatedNumberInput
                id="hm-rad"
                value={readNum(props.radius ?? props["heatmap-circle-size"], 10)}
                min={0.5}
                max={5000}
                step={0.5}
                disabled={disabled}
                onCommit={(v) => patchProps({ radius: v, "heatmap-circle-size": v })}
              />
            </PropertyRow>
            <PropertyRow label="强度">
              <ValidatedNumberInput
                id="hm-int"
                value={readNum(props.intensity ?? props["heatmap-level"], 1)}
                min={0.05}
                max={100}
                step={0.05}
                disabled={disabled}
                onCommit={(v) => patchProps({ intensity: v, "heatmap-level": v })}
              />
            </PropertyRow>
            <PropertyRow label="精确度">
              <ValidatedNumberInput
                id="hm-scale"
                value={readNum(props.precision ?? props["heatmap-scale"], 1)}
                min={0.2}
                max={4}
                step={0.05}
                disabled={disabled}
                onCommit={(v) => patchProps({ precision: v, "heatmap-scale": v })}
              />
            </PropertyRow>
            <PropertyRow label="模糊系数">
              <ValidatedNumberInput
                id="hm-blur"
                value={readNum(props.blur ?? props["heatmap-circle-blur"], 0.85)}
                min={0.05}
                max={2}
                step={0.05}
                disabled={disabled}
                onCommit={(v) => patchProps({ blur: v, "heatmap-circle-blur": v })}
              />
            </PropertyRow>
            <PropertyRow label="最大高度">
              <ValidatedNumberInput
                id="hm-maxh"
                ariaLabel="最大高度"
                value={readNum(props.maxHeight ?? props["heatmap-max-height"], 10)}
                min={0.1}
                max={500}
                step={0.5}
                disabled={disabled}
                onCommit={(v) => patchProps({ maxHeight: v, "heatmap-max-height": v })}
              />
            </PropertyRow>
            <PropertyRow label="细分度">
              <ValidatedNumberInput
                id="hm-div"
                value={readNum(props.divisions ?? props["heatmap-divisions"], 48)}
                min={8}
                max={128}
                step={2}
                integer={true}
                disabled={disabled}
                onCommit={(v) => patchProps({ divisions: v, "heatmap-divisions": v })}
              />
            </PropertyRow>
            <SwitchRow
              label="允许拾取"
              checked={readBool(props["is-pickable"], true)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ "is-pickable": v })}
            />
            <PropertyRow label="最大热度阈值">
              <ValidatedNumberInput
                id="hm-maxthresh"
                ariaLabel="最大热度阈值"
                value={readNum(props.maxThreshold, 100)}
                min={0.1}
                max={100000}
                step={5}
                disabled={disabled}
                onCommit={(v) => patchProps({ maxThreshold: v })}
              />
            </PropertyRow>
            <PropertyRow label="最大值倍率">
              <ValidatedNumberInput
                id="hm-maxmult"
                value={readNum(props.maxValueMultiplier ?? props["max-value-multiplier"], 1)}
                min={0.1}
                max={100}
                step={0.1}
                disabled={disabled}
                onCommit={(v) =>
                  patchProps({ maxValueMultiplier: v, "max-value-multiplier": v })
                }
              />
            </PropertyRow>
            <SelectRow
              label="透明模式"
              value={readStr(props.alphaMode ?? props["opacity-texture-alpha-mode"], "combine")}
              disabled={disabled}
              options={[
                { value: "combine", label: "混合 (Blend)" },
                { value: "opaque", label: "不透明 (Opaque)" },
                { value: "mask", label: "裁切 (Mask)" },
                { value: "add", label: "相加 (Additive)" },
                { value: "multiply", label: "相乘 (Multiply)" },
              ]}
              onValueChange={(v) => patchProps({ alphaMode: v, "opacity-texture-alpha-mode": v })}
            />
            <SwitchRow
              label="显示线框"
              checked={readBool(props.wireframe ?? props["heatmap-wireframe"], false)}
              disabled={disabled}
              onCheckedChange={(v) => patchProps({ wireframe: v, "heatmap-wireframe": v })}
            />
            {renderMode === "bar3d" && (
              <>
                <PropertyRow label="柱体粗细">
                  <ValidatedNumberInput
                    id="hm-barsize"
                    ariaLabel="柱体粗细"
                    value={readNum(props.barSize ?? props["heatmap-bar-size"], 1)}
                    min={0.1}
                    max={50}
                    step={0.1}
                    disabled={disabled}
                    onCommit={(v) => patchProps({ barSize: v, "heatmap-bar-size": v })}
                  />
                </PropertyRow>
                <PropertyRow label="最小高度">
                  <ValidatedNumberInput
                    id="hm-barmin"
                    value={readNum(props.barMinHeight ?? props["heatmap-bar-min-height"], 0.2)}
                    min={0.05}
                    max={100}
                    step={0.1}
                    disabled={disabled}
                    onCommit={(v) =>
                      patchProps({ barMinHeight: v, "heatmap-bar-min-height": v })
                    }
                  />
                </PropertyRow>
                <PropertyRow label="最大高度">
                  <ValidatedNumberInput
                    id="hm-barmax"
                    value={readNum(props["heatmap-bar-max-height"], 10)}
                    min={0.1}
                    max={500}
                    step={0.5}
                    disabled={disabled}
                    onCommit={(v) => patchProps({ "heatmap-bar-max-height": v })}
                  />
                </PropertyRow>
                <PropertyRow label="泛光强度">
                  <ValidatedNumberInput
                    id="hm-bloom"
                    value={readNum(props.barBloomWeight ?? props["heatmap-bar-bloom-weight"], 1)}
                    min={0}
                    max={50}
                    step={0.1}
                    disabled={disabled}
                    onCommit={(v) =>
                      patchProps({ barBloomWeight: v, "heatmap-bar-bloom-weight": v })
                    }
                  />
                </PropertyRow>
                <PropertyRow label="渐变权重">
                  <ValidatedNumberInput
                    id="hm-gradw"
                    value={readNum(props.barGradientWeight ?? props["heatmap-bar-gradient-weight"], 0.5)}
                    min={0}
                    max={10}
                    step={0.05}
                    disabled={disabled}
                    onCommit={(v) =>
                      patchProps({ barGradientWeight: v, "heatmap-bar-gradient-weight": v })
                    }
                  />
                </PropertyRow>
              </>
            )}
            <GradientStopsEditor
              label="热力圈颜色"
              stops={gradColors}
              disabled={disabled}
              onChange={(next) =>
                patchProps({ gradientColors: next, "heatmap-circle-color": next })
              }
            />
          </FieldGroup>
        </InspectorSection>
        <WorldOriginSection scene={scene} node={node} disabled={disabled} onPatchProps={patchProps} />
        <TextureChannelEditor
          title="凹凸贴图"
          prefix="bump-texture"
          wireUrlKey="bumpTextureUrl"
          props={props}
          disabled={disabled}
          includeAnim={false}
          onPatchProps={patchProps}
        />
        <TextureChannelEditor
          title="透明贴图"
          prefix="opacity-texture"
          wireUrlKey="opacityTextureUrl"
          props={props}
          disabled={disabled}
          includeAnim={false}
          includeOpacityMode={true}
          onPatchProps={patchProps}
        />
        <InspectorSection
          title="热力数据"
          open={csvOpen}
          onOpenChange={setCsvOpen}
          onReset={() => {
            setCsvDrafts((prev) => ({ ...prev, [`${node.id}:heatmap`]: "" }))
            patchProps({ points: [] })
          }}
        >
          <FieldGroup className="gap-1.5 px-2.5 py-2">
            <Textarea
              aria-label="热力数据"
              rows={3}
              disabled={disabled}
              placeholder="0, 0, 0, 80"
              className="min-h-[60px] rounded-[2px] font-mono text-[11px]"
              value={csvDrafts[`${node.id}:heatmap`] ?? formatHeatmapCsv(props.points)}
              onChange={(e) =>
                setCsvDrafts((prev) => ({ ...prev, [`${node.id}:heatmap`]: e.target.value }))
              }
            />
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              className="h-6 w-full rounded-[2px] text-[11px]"
              onClick={() => {
                const text = csvDrafts[`${node.id}:heatmap`] ?? formatHeatmapCsv(props.points)
                patchProps({ points: parseHeatmapCsv(text) })
              }}
            >
              应用热力数据
            </Button>
          </FieldGroup>
        </InspectorSection>
      </div>
    )
  }

  // Video Fusion (fusion-manager-v2 / fusion-v2 / data-fusion-v2 / plane-video-fusion)
  const protoType = readStr(props.protocolType ?? props["protocal-type"], "local")
  const fusionKind = readStr(props.kind ?? props.mode, "projection")
  const targetNodeIds = Array.isArray(props.targetNodeIds)
    ? (props.targetNodeIds as string[])
    : []
  const receiverSummary = getVideoFusionReceiverSummary(scene, targetNodeIds)
  const receiverCandidates = (scene.nodes ?? []).filter(
    (n) =>
      n.id !== node.id &&
      (n.kind === "gltfModel" ||
        n.kind === "primitive" ||
        n.kind === "instancedMesh" ||
        n.kind === "terrain"),
  )

  const computeTargetFromSpherical = (
    originPos: TwinVector3,
    alphaDeg: number,
    betaDeg: number,
    radiusM: number,
  ): TwinVector3 => {
    const aRad = (alphaDeg * Math.PI) / 180
    const bRad = (Math.max(1, Math.min(179, betaDeg)) * Math.PI) / 180
    const r = Math.max(0.5, radiusM)
    const dx = Math.sin(bRad) * Math.sin(aRad)
    const dy = -Math.cos(bRad)
    const dz = -Math.sin(bRad) * Math.cos(aRad)
    return [
      Number((originPos[0] + dx * r).toFixed(2)),
      Number((originPos[1] + dy * r).toFixed(2)),
      Number((originPos[2] + dz * r).toFixed(2)),
    ]
  }

  const syncFromMainCamera = () => {
    const sceneWithCam = scene as TwinPlottingSceneLike & {
      camera?: { position?: TwinVector3; target?: TwinVector3 }
    }
    const activeCam =
      sceneWithCam.camera?.position && sceneWithCam.camera?.target
        ? { position: sceneWithCam.camera.position, target: sceneWithCam.camera.target }
        : scene.cameras?.[0]?.pose
          ? { position: scene.cameras[0].pose.position, target: scene.cameras[0].pose.target }
          : null
    if (!activeCam) return
    const pos: TwinVector3 = [
      Number(activeCam.position[0].toFixed(2)),
      Number(activeCam.position[1].toFixed(2)),
      Number(activeCam.position[2].toFixed(2)),
    ]
    const tgt: TwinVector3 = [
      Number(activeCam.target[0].toFixed(2)),
      Number(activeCam.target[1].toFixed(2)),
      Number(activeCam.target[2].toFixed(2)),
    ]
    const dx = tgt[0] - pos[0]
    const dy = tgt[1] - pos[1]
    const dz = tgt[2] - pos[2]
    const radius = Math.max(0.5, Number(Math.hypot(dx, dy, dz).toFixed(2)))
    const betaDeg = Number(((Math.acos(Math.max(-1, Math.min(1, -dy / radius))) * 180) / Math.PI).toFixed(1))
    const alphaDeg = Number(((Math.atan2(dx, -dz) * 180) / Math.PI).toFixed(1))
    patchRoot((prev) => ({
      ...prev,
      position: pos,
      props: {
        ...prev.props,
        target: tgt,
        "camera-target": tgt,
        cameraPose: { position: pos, target: tgt },
        "camera-alpha": alphaDeg,
        "camera-beta": betaDeg,
        "camera-radius": radius,
      },
    }))
  }

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background" data-plotting-mode={mode}>
      {renderHeader("视频融合", <Eye className="size-3.5 shrink-0 text-sky-400" />)}
      <InspectorSection
        title="投影与视频流设置"
        open={basicOpen}
        onOpenChange={setBasicOpen}
        onReset={() =>
          patchProps({
            fusionEnabled: true,
            "enable-fusion": true,
            kind: "projection",
            mode: "projection",
            showFrustum: true,
            "show-frustum": true,
            fov: 45,
            size: [16, 9],
            "video-size": [16, 9],
            near: 0.5,
            far: 40,
            "z-distance": [0.5, 40],
            depthBias: 0.002,
            zBias: 0.002,
            alpha: 0.9,
            protocolType: "local",
            "protocal-type": "local",
            rtspTransport: "tcp",
            "rtsp-transport-protocol": "tcp",
            allowH265: false,
            "allow-h265": false,
            planeDistance: 10,
            "plane-distance": 10,
            backFaceCulling: true,
          })
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          {isDataChild && (
            <Alert className="border-sky-500/30 bg-sky-500/10 px-2 py-1.5">
              <Lock className="size-3.5 text-sky-400" />
              <AlertDescription className="text-[11px] text-sky-200">
                数据投影视频融合子项位置与地址由数据层驱动。
              </AlertDescription>
            </Alert>
          )}
          <SwitchRow
            label="显示"
            checked={node.visible !== false}
            disabled={disabled}
            onCheckedChange={(v) => patchRoot((p) => ({ ...p, visible: v, props: { ...p.props, enable: v } }))}
          />
          <SwitchRow
            label="开启视频融合"
            checked={readBool(props.fusionEnabled ?? props["enable-fusion"], true)}
            disabled={disabled}
            onCheckedChange={(v) => patchProps({ fusionEnabled: v, "enable-fusion": v })}
          />
          <SelectRow
            label="融合模式"
            value={fusionKind === "plane" ? "plane" : "projection"}
            disabled={disabled}
            options={[
              { value: "projection", label: "投影视频融合" },
              { value: "plane", label: "平面视频融合" },
            ]}
            onValueChange={(v) => patchProps({ kind: v, mode: v })}
          />
          <SwitchRow
            label="显示视锥辅助线"
            checked={readBool(props.showFrustum ?? props["show-frustum"], true)}
            disabled={disabled}
            onCheckedChange={(v) => patchProps({ showFrustum: v, "show-frustum": v })}
          />
          <PropertyRow label="视角 (FOV)">
            <ValidatedNumberInput
              id="vf-fov"
              ariaLabel="视角 (FOV)"
              value={readNum(props.fov, 45)}
              min={1}
              max={165}
              step={1}
              disabled={disabled}
              suffix="°"
              onCommit={(v) => patchProps({ fov: v })}
            />
          </PropertyRow>
          <Vec2Row
            idPrefix="vf-sz"
            label="视频宽高"
            value={readVec2(props.size ?? props["video-size"], [16, 9])}
            min={0.1}
            max={5000}
            disabled={disabled}
            onCommit={(v) => patchProps({ size: v, "video-size": v })}
          />
          <Vec2Row
            idPrefix="vf-zdist"
            label="Z轴可见距离"
            labels={["近", "远"]}
            value={[
              readNum(props.near, 0.5),
              readNum(props.far, 40),
            ]}
            min={0.05}
            max={50000}
            step={0.5}
            disabled={disabled}
            onCommit={(v) => {
              const near = Math.max(0.05, v[0])
              const far = Math.max(near + 0.5, v[1])
              patchProps({ near, far, "z-distance": [near, far] })
            }}
          />
          <PropertyRow label="深度偏差">
            <ValidatedNumberInput
              id="vf-bias"
              ariaLabel="深度偏差"
              value={readNum(props.depthBias ?? props.zBias, 0.002)}
              min={0}
              max={10}
              step={0.001}
              disabled={disabled}
              onCommit={(v) => patchProps({ depthBias: v, zBias: v })}
            />
          </PropertyRow>
          <PropertyRow label="透明度">
            <ValidatedNumberInput
              id="vf-alpha"
              value={readNum(props.alpha, 0.9)}
              min={0.01}
              max={1}
              step={0.01}
              disabled={disabled}
              onCommit={(v) => patchProps({ alpha: v })}
            />
          </PropertyRow>
          <SelectRow
            label="协议类型"
            value={protoType}
            disabled={disabled}
            options={[
              { value: "local", label: "本地/MP4" },
              { value: "hls", label: "HLS (m3u8)" },
              { value: "rtsp", label: "RTSP 监控流" },
            ]}
            onValueChange={(v) => patchProps({ protocolType: v, "protocal-type": v })}
          />
          {protoType === "hls" ? (
            <PropertyRow label="HLS视频地址">
              <Input
                value={readStr(props.hlsUrl ?? props["video-hls-address"])}
                disabled={disabled}
                placeholder="https://.../live.m3u8"
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchProps({ hlsUrl: e.target.value, "video-hls-address": e.target.value })
                }
              />
            </PropertyRow>
          ) : protoType === "rtsp" ? (
            <>
              <PropertyRow label="RTSP地址">
                <Input
                  value={readStr(props.rtspUrl ?? props["video-rtsp-address"])}
                  disabled={disabled}
                  placeholder="rtsp://..."
                  className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) =>
                    patchProps({ rtspUrl: e.target.value, "video-rtsp-address": e.target.value })
                  }
                />
              </PropertyRow>
              <SelectRow
                label="RTSP传输"
                value={readStr(props.rtspTransport ?? props["rtsp-transport-protocol"], "tcp")}
                disabled={disabled}
                options={[
                  { value: "tcp", label: "TCP" },
                  { value: "udp", label: "UDP" },
                ]}
                onValueChange={(v) =>
                  patchProps({ rtspTransport: v, "rtsp-transport-protocol": v })
                }
              />
              <SwitchRow
                label="支持H265"
                checked={readBool(props.allowH265 ?? props["allow-h265"], false)}
                disabled={disabled}
                onCheckedChange={(v) => patchProps({ allowH265: v, "allow-h265": v })}
              />
            </>
          ) : (
            <PropertyRow label="视频地址">
              <Input
                value={readStr(props.videoUrl ?? props["video-address"])}
                disabled={disabled}
                placeholder="/kits/assets/...mp4"
                className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchProps({ videoUrl: e.target.value, "video-address": e.target.value })
                }
              />
            </PropertyRow>
          )}
          <PropertyRow label="平面距离">
            <ValidatedNumberInput
              id="vf-pdist"
              value={readNum(props.planeDistance ?? props["plane-distance"], 10)}
              min={0}
              max={10000}
              step={0.5}
              disabled={disabled}
              suffix="m"
              onCommit={(v) => patchProps({ planeDistance: v, "plane-distance": v })}
            />
          </PropertyRow>
          <SwitchRow
            label="背面剔除"
            checked={readBool(props.backFaceCulling, true)}
            disabled={disabled}
            onCheckedChange={(v) => patchProps({ backFaceCulling: v })}
          />
        </FieldGroup>
      </InspectorSection>

      <InspectorSection
        title="投影接收目标与相机"
        open={styleOpen}
        onOpenChange={setStyleOpen}
        onReset={() => {
          patchRoot((p) => ({ ...p, position: [0, 0, 0] }))
          patchProps({
            targetNodeIds: [],
            "affect-targets": [],
            alphaMapUrl: "",
            "alpha-map": "",
          })
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">
              接收模型 ({receiverSummary.validIds.length})
              {receiverSummary.missingIds.length > 0 && (
                <span className="ml-1 text-amber-400">
                  · {receiverSummary.missingIds.length}个已失效
                </span>
              )}
            </span>
            <div className="flex max-h-24 flex-wrap gap-1 overflow-y-auto rounded-[2px] border border-border/60 p-1.5">
              {receiverCandidates.length === 0 ? (
                <span className="text-[11px] text-muted-foreground">场景暂无可选接收模型</span>
              ) : (
                receiverCandidates.map((cand) => {
                  const selected = targetNodeIds.includes(cand.id)
                  return (
                    <Button
                      key={cand.id}
                      type="button"
                      size="xs"
                      variant={selected ? "default" : "outline"}
                      disabled={disabled}
                      className="h-5 px-1.5 text-[10px]"
                      onClick={() => {
                        const next = selected
                          ? targetNodeIds.filter((id) => id !== cand.id)
                          : [...targetNodeIds, cand.id]
                        patchProps({ targetNodeIds: next, "affect-targets": next })
                      }}
                    >
                      {cand.name}
                    </Button>
                  )
                })
              )}
            </div>
          </div>
          <Vec3Row
            idPrefix="vf-pos"
            label="位置"
            value={readVec3(node.position, [0, 0, 0])}
            disabled={disabled || isDataChild}
            onCommit={(v) => patchRoot((p) => ({ ...p, position: v }))}
          />
          <PropertyRow label="透明度贴图">
            <Input
              value={readStr(props.alphaMapUrl ?? props["alpha-map"])}
              disabled={disabled}
              placeholder="可选遮罩贴图 URL"
              className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) =>
                patchProps({ alphaMapUrl: e.target.value, "alpha-map": e.target.value })
              }
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
      <WorldOriginSection scene={scene} node={node} disabled={disabled} onPatchProps={patchProps} />
      <InspectorSection
        title="透视相机与投影控制"
        open={fusCamOpen}
        onOpenChange={setFusCamOpen}
        onReset={() =>
          patchProps({
            "perspective-vector": [0, -0.4, -1],
            "camera-alpha": 0,
            "camera-beta": 60,
            "camera-radius": 30,
            "wheel-delta-percentage": 0.01,
            inertia: 0.9,
            "base-panning-sensibility": 1000,
            "panning-inertia": 0.9,
            "angular-sensibility": 1000,
          })
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={disabled || isDataChild}
            className="h-6 w-full rounded-[2px] text-[11px]"
            onClick={syncFromMainCamera}
          >
            <Crosshair className="mr-1 size-3" aria-hidden="true" />
            同步当前主相机视角
          </Button>
          <Vec3Row
            idPrefix="vf-cam-tgt"
            label="相机目标"
            value={readVec3(
              props.target ??
                props["camera-target"] ??
                (props.cameraPose && typeof props.cameraPose === "object"
                  ? (props.cameraPose as Record<string, unknown>).target
                  : undefined),
              [0, 0, 0],
            )}
            disabled={disabled}
            onCommit={(tgt) => {
              const pos = readVec3(node.position, [0, 0, 0])
              patchProps({
                target: tgt,
                "camera-target": tgt,
                cameraPose: { position: pos, target: tgt },
              })
            }}
          />
          <Vec3Row
            idPrefix="vf-pvec"
            label="视角方向向量"
            value={readVec3(props["perspective-vector"], [0, -0.4, -1])}
            disabled={disabled}
            onCommit={(v) => patchProps({ "perspective-vector": v })}
          />
          <PropertyRow label="水平旋转(α)">
            <ValidatedNumberInput
              id="vf-cam-a"
              value={readNum(props["camera-alpha"], 0)}
              min={-360}
              max={360}
              step={1}
              disabled={disabled}
              suffix="°"
              onCommit={(v) => {
                const pos = readVec3(node.position, [0, 0, 0])
                const tgt = computeTargetFromSpherical(
                  pos,
                  v,
                  readNum(props["camera-beta"], 60),
                  readNum(props["camera-radius"], 30),
                )
                patchProps({
                  "camera-alpha": v,
                  target: tgt,
                  "camera-target": tgt,
                  cameraPose: { position: pos, target: tgt },
                })
              }}
            />
          </PropertyRow>
          <PropertyRow label="垂直旋转(β)">
            <ValidatedNumberInput
              id="vf-cam-b"
              value={readNum(props["camera-beta"], 60)}
              min={-180}
              max={180}
              step={1}
              disabled={disabled}
              suffix="°"
              onCommit={(v) => {
                const pos = readVec3(node.position, [0, 0, 0])
                const tgt = computeTargetFromSpherical(
                  pos,
                  readNum(props["camera-alpha"], 0),
                  v,
                  readNum(props["camera-radius"], 30),
                )
                patchProps({
                  "camera-beta": v,
                  target: tgt,
                  "camera-target": tgt,
                  cameraPose: { position: pos, target: tgt },
                })
              }}
            />
          </PropertyRow>
          <PropertyRow label="目标距离">
            <ValidatedNumberInput
              id="vf-cam-r"
              value={readNum(props["camera-radius"], 30)}
              min={0.5}
              max={5000}
              step={0.5}
              disabled={disabled}
              suffix="m"
              onCommit={(v) => {
                const pos = readVec3(node.position, [0, 0, 0])
                const tgt = computeTargetFromSpherical(
                  pos,
                  readNum(props["camera-alpha"], 0),
                  readNum(props["camera-beta"], 60),
                  v,
                )
                patchProps({
                  "camera-radius": v,
                  target: tgt,
                  "camera-target": tgt,
                  cameraPose: { position: pos, target: tgt },
                })
              }}
            />
          </PropertyRow>
          <PropertyRow label="滚轮灵敏度">
            <ValidatedNumberInput
              id="vf-wdelta"
              value={readNum(props["wheel-delta-percentage"], 0.02)}
              min={0.001}
              max={1}
              step={0.005}
              disabled={disabled}
              onCommit={(v) => patchProps({ "wheel-delta-percentage": v })}
            />
          </PropertyRow>
          <PropertyRow label="阻尼惯性">
            <ValidatedNumberInput
              id="vf-inertia"
              value={readNum(props.inertia, 0.9)}
              min={0}
              max={0.99}
              step={0.05}
              disabled={disabled}
              onCommit={(v) => patchProps({ inertia: v })}
            />
          </PropertyRow>
          <PropertyRow label="基础平移灵敏">
            <ValidatedNumberInput
              id="vf-pan-sens"
              value={readNum(props["base-panning-sensibility"], 100)}
              min={1}
              max={10000}
              step={10}
              disabled={disabled}
              onCommit={(v) => patchProps({ "base-panning-sensibility": v })}
            />
          </PropertyRow>
          <PropertyRow label="平移阻尼">
            <ValidatedNumberInput
              id="vf-pan-iner"
              value={readNum(props["panning-inertia"], 0.9)}
              min={0}
              max={0.99}
              step={0.05}
              disabled={disabled}
              onCommit={(v) => patchProps({ "panning-inertia": v })}
            />
          </PropertyRow>
          <PropertyRow label="旋转灵敏度">
            <ValidatedNumberInput
              id="vf-ang-sens"
              value={readNum(props["angular-sensibility"], 1000)}
              min={10}
              max={50000}
              step={50}
              disabled={disabled}
              onCommit={(v) => patchProps({ "angular-sensibility": v })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}

const BUILTIN_MARKER_ASSET_PRESETS: readonly { value: string; label: string; isModel3d: boolean }[] = [
  {
    value: "/kits/whaletwin/assets/map-tech-pin-11.glb",
    label: "拾取坐标11.glb (科技风默认)",
    isModel3d: true,
  },
  {
    value: "/kits/whaletwin/assets/map-tech-pin-12.glb",
    label: "拾取坐标12.glb (科技风悬停)",
    isModel3d: true,
  },
  {
    value: "/kits/whaletwin/assets/mark-base-v1.glb",
    label: "基础标记底座.glb",
    isModel3d: true,
  },
  {
    value: "/kits/plotting/textures/pin-cyan.webp",
    label: "科技青色定位标.webp",
    isModel3d: false,
  },
  {
    value: "/kits/plotting/textures/pin-amber.webp",
    label: "告警琥珀定位标.webp",
    isModel3d: false,
  },
]

function ShanhaibiMarkerGroupInspector({
  scene,
  node,
  props,
  states,
  activeStateId,
  panelCandidates,
  disabled,
  onPatchRoot,
  onPatchProps,
  onPatchLayer,
  onApplyMarkerOpt,
  onAddChildInstance,
}: {
  scene: TwinPlottingSceneLike
  node: TwinSceneNode
  props: Record<string, unknown>
  states: Record<string, unknown>[]
  activeStateId: string
  panelCandidates: PopupPanelCandidate[]
  disabled: boolean
  onPatchRoot: (updater: (prev: TwinSceneNode) => TwinSceneNode, label?: string) => void
  onPatchProps: (patch: Record<string, unknown>, label?: string) => void
  onPatchLayer?: (patch: Partial<Omit<EditableLayer, "id">>) => void
  onApplyMarkerOpt: (key: string, val: unknown, directPatch?: Record<string, unknown>) => void
  onAddChildInstance?: (managerNodeId: string) => void
}) {
  const [basicOpen, setBasicOpen] = useState(true)
  const [originBoxOpen, setOriginBoxOpen] = useState(true)
  const [stateSecOpen, setStateSecOpen] = useState(true)
  const [bodySecOpen, setBodySecOpen] = useState(true)
  const [textSecOpen, setTextSecOpen] = useState(true)
  const [panelSecOpen, setPanelSecOpen] = useState(false)
  const [autoSecOpen, setAutoSecOpen] = useState(true)
  const [stateSubTab, setStateSubTab] = useState<"click" | "hover">("click")
  const [activeCfgIdx, setActiveCfgIdx] = useState(0)
  const assetUploadRef = useRef<HTMLInputElement>(null)

  const resolvedActiveStateId = activeStateId || "default"
  const activeStateEntry =
    states.find((st) => String(st.stateId ?? "default") === resolvedActiveStateId) ?? states[0] ?? {}
  const isDefaultState = resolvedActiveStateId === "default"

  const rawConfigs = Array.isArray(activeStateEntry.styleConfigs)
    ? (activeStateEntry.styleConfigs as Record<string, unknown>[])
    : [
        {
          enable: readBool(activeStateEntry["mark-enable"] ?? props["mark-enable"], true),
          texture: readStr(
            activeStateEntry.bodyUrl ?? activeStateEntry["mark-texture"] ?? props["mark-texture"],
            "/kits/whaletwin/assets/map-tech-pin-11.glb",
          ),
          disableLighting: readBool(
            activeStateEntry["mark-material-disableLighting"] ??
              props["mark-material-disableLighting"],
            false,
          ),
          unlit: readBool(
            activeStateEntry["mark-material-unlit"] ?? props["mark-material-unlit"],
            true,
          ),
          semiTransparent: readBool(
            activeStateEntry["mark-material-alpha-enable"] ?? props["mark-material-alpha-enable"],
            false,
          ),
          alpha: readNum(activeStateEntry["mark-material-alpha"] ?? props["mark-material-alpha"], 1),
          fog: readBool(activeStateEntry["mark-material-fog"] ?? props["mark-material-fog"], true),
          disableDepthWrite: readBool(
            activeStateEntry["mark-material-disable-depth-write"] ??
              props["mark-material-disable-depth-write"],
            false,
          ),
          followText: readBool(
            activeStateEntry["mark-follow-text"] ?? props["mark-follow-text"],
            false,
          ),
          size: readVec2(activeStateEntry["mark-size"] ?? props["mark-size"], [4, 5]),
          padding: readVec2(activeStateEntry["mark-padding"] ?? props["mark-padding"], [0, 0]),
          scaling: Array.isArray(activeStateEntry["mark-scaling"])
            ? readVec3(activeStateEntry["mark-scaling"], [1, 1, 1])
            : Array.isArray(props["mark-scaling"]) && props["mark-scaling"].length >= 3
              ? readVec3(props["mark-scaling"], [1, 1, 1])
              : [1, 1, 1],
          faceMode: readStr(
            activeStateEntry["mark-face-mode"] ?? props["mark-face-mode"],
            "face-camera",
          ),
          offset: readVec3(activeStateEntry["mark-offset"] ?? props["mark-offset"], [0, 0, 0]),
          rotation: readVec3(
            activeStateEntry["mark-rotation"] ?? props["mark-rotation"],
            [0, 0, 0],
          ),
          pickable: readBool(
            activeStateEntry["mark-is-pickable"] ?? props["mark-is-pickable"],
            true,
          ),
          lodCheck: readBool(activeStateEntry["mark-lod-check"] ?? props["mark-lod-check"], false),
          lodRange: readVec2(
            activeStateEntry["mark-display-diatance-range"] ??
              props["mark-display-diatance-range"],
            [0, 5000],
          ),
          alphaMode: readStr(
            activeStateEntry["opacity-texture-alpha-mode"] ?? props["opacity-texture-alpha-mode"],
            "combine",
          ),
        },
      ]
  const safeCfgIdx = Math.min(activeCfgIdx, Math.max(0, rawConfigs.length - 1))
  const curCfg = rawConfigs[safeCfgIdx] ?? rawConfigs[0]!

  const patchActiveState = (
    statePatch: Record<string, unknown>,
    topLevelPatch?: Record<string, unknown>,
  ) => {
    const exists = states.some((st) => String(st.stateId ?? "default") === resolvedActiveStateId)
    const nextStates = exists
      ? states.map((st) =>
          String(st.stateId ?? "default") === resolvedActiveStateId
            ? { ...st, ...statePatch }
            : st,
        )
      : [
          ...states,
          {
            stateId: resolvedActiveStateId,
            label:
              typeof props[`state:${resolvedActiveStateId}:label`] === "string"
                ? (props[`state:${resolvedActiveStateId}:label`] as string)
                : resolvedActiveStateId,
            ...statePatch,
          },
        ]
    onPatchProps({
      states: nextStates,
      ...(isDefaultState && topLevelPatch ? topLevelPatch : {}),
    })
  }

  const patchActiveStyleConfig = (
    cfgPatch: Record<string, unknown>,
    topLevelPatch?: Record<string, unknown>,
    stateExtra?: Record<string, unknown>,
  ) => {
    const nextConfigs = rawConfigs.map((item, idx) =>
      idx === safeCfgIdx ? { ...item, ...cfgPatch } : item,
    )
    patchActiveState(
      {
        styleConfigs: nextConfigs,
        ...stateExtra,
      },
      safeCfgIdx === 0 ? topLevelPatch : undefined,
    )
  }

  const originPresets = scene.sceneSettings?.worldOrigin?.presets ?? []
  const originCheck = comparePlottingOrigin(scene, node)
  const rawChildrenScaling = props["children-scaling"]
  const groupScaleVec: TwinVector3 =
    Array.isArray(rawChildrenScaling) && rawChildrenScaling.length >= 3
      ? readVec3(rawChildrenScaling, node.scale ?? [1, 1, 1])
      : typeof rawChildrenScaling === "number"
        ? [rawChildrenScaling, rawChildrenScaling, rawChildrenScaling]
        : readVec3(node.scale, [6, 6, 6])

  const stateWayRaw = readStr(props["mark-state-way"], "default")
  const stateWay =
    stateWayRaw === "none" || stateWayRaw === "disable"
      ? "none"
      : stateWayRaw === "custom" ||
          stateWayRaw === "name" ||
          stateWayRaw === "condition" ||
          stateWayRaw === "cluster"
        ? "custom"
        : "default"

  const clickTargetState = readStr(
    props["click-style-state"] ?? props["mark-click-state"],
    states.find((s) => s.stateId === "click")?.stateId
      ? "click"
      : String(states[0]?.stateId ?? "default"),
  )
  const hoverTargetState = readStr(
    props["hover-style-state"] ?? props["mark-hover-state"],
    states.find((s) => s.stateId === "hover")?.stateId
      ? "hover"
      : String(states[0]?.stateId ?? "default"),
  )

  const curTextureUrl = readStr(curCfg.texture, "/kits/whaletwin/assets/map-tech-pin-11.glb")
  const matchedPresetAsset = BUILTIN_MARKER_ASSET_PRESETS.find((p) => p.value === curTextureUrl)

  const textEnabled = readBool(
    activeStateEntry.markText ?? props.markText ?? props.textVisible,
    true,
  )
  const activeTextColor = readStr(
    activeStateEntry.textColor ?? props["mark-text-color"],
    "#dbdbdb",
  )
  const activeTextSize = readNum(
    activeStateEntry.textSize ?? props["mark-text-font-size"],
    48,
  )

  const panelEnabled = readBool(
    activeStateEntry.markPanel ?? props.markPanel ?? node.popup?.enabled,
    false,
  )
  const currentPanelUid = readStr(props["mark-panel-uid"] ?? props.popupPanelUid)
  const matchedPanelCandidate = panelCandidates.find((c) => c.id === currentPanelUid)
  const panelWay = readStr(props["mark-panel-way"], "3d")

  const autoSelect = readStr(props.autoSelect ?? props["auto-select-way"], "carousel")
  const carouselPlaying =
    typeof props["carousel-display"] === "boolean"
      ? props["carousel-display"]
      : readBool(props.carouselPlaying, true)

  const sceneCheckNodes = (scene.nodes ?? []).filter(
    (n) =>
      n.id !== node.id &&
      !n.id.startsWith("__cam_meta_") &&
      n.id !== "__scene_meta__" &&
      n.id !== "__sky_meta__" &&
      !n.props?.isBuiltinGroup,
  )

  return (
    <div
      className="flex w-full min-w-0 flex-col gap-px bg-background"
      data-plotting-mode="marker-manager-v2"
    >
      {/* Identity Header: 标记组 | v4.7.14 */}
      <div className="element-info flex flex-col gap-0.5 border-b border-border bg-background px-3 py-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <span
            className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground"
            title={node.name}
          >
            {node.name}
          </span>
          {!isDefaultState && (
            <Badge variant="secondary" className="h-4 shrink-0 px-1.5 text-[10px]">
              编辑状态: {readStr(activeStateEntry.label, resolvedActiveStateId)}
            </Badge>
          )}
        </div>
        <span className="text-[11px] leading-4 text-muted-foreground">标记组 | v4.7.14</span>
      </div>

      {/* 1. 基础设置 */}
      <InspectorSection
        title="基础设置"
        open={basicOpen}
        onOpenChange={setBasicOpen}
        onReset={() => {
          onPatchRoot((prev) => ({
            ...prev,
            visible: true,
            scale: [6, 6, 6],
            props: {
              ...prev.props,
              "independent-origin-enable": false,
              "origin-current": 0,
              "coexist-active": false,
              simultaneousSelect: false,
              "children-scaling": [6, 6, 6],
              "children-adaptive-scale": false,
              "disable-click": false,
              disableClick: false,
              "cancel-click-enable": true,
              clickToDeselect: true,
              "hide-others-when-select": false,
              hideUnselectedOnSelect: false,
              "position-tween": true,
              positionTween: true,
              "towards-to-earth": false,
              towardsToEarth: false,
            },
          }))
          onPatchLayer?.({ hidden: false })
        }}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <div className="rounded-[2px] border border-border/80 bg-background/40">
            <button
              type="button"
              onClick={() => setOriginBoxOpen((v) => !v)}
              className={cn(
                "flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-card/60",
                originBoxOpen && "border-b border-border/60",
              )}
            >
              <ChevronDown
                className={cn(
                  "size-3.5 shrink-0 text-muted-foreground transition-transform duration-150",
                  !originBoxOpen && "-rotate-90",
                )}
                aria-hidden="true"
              />
              <span>选择设置</span>
            </button>
            {originBoxOpen && (
              <div className="flex flex-col gap-1.5 px-2.5 py-2">
                <SwitchRow
                  label="使用独立原点"
                  checked={readBool(props["independent-origin-enable"], false)}
                  disabled={disabled}
                  onCheckedChange={(v) => onPatchProps({ "independent-origin-enable": v })}
                />
                <PropertyRow label="选择原点">
                  <Select
                    value={String(originCheck.nodeOrigin)}
                    disabled={disabled}
                    onValueChange={(v) => onPatchProps({ "origin-current": Number(v) })}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="选择原点"
                      className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(originPresets.length > 0 ? originPresets : [{ name: "位置1" }]).map(
                        (p, idx) => (
                          <SelectItem key={idx} value={String(idx)} className="text-xs">
                            {p.name || `位置${idx + 1}`}
                          </SelectItem>
                        ),
                      )}
                    </SelectContent>
                  </Select>
                </PropertyRow>
                {originCheck.mismatch && (
                  <Alert className="border-amber-500/40 bg-amber-500/10 px-2 py-1.5 text-[11px]">
                    <AlertTriangle className="size-3.5 text-amber-400" />
                    <AlertDescription className="flex items-center justify-between gap-2 text-[11px] text-amber-200">
                      <span>当前标记组原点与场景原点不一致</span>
                      <Button
                        type="button"
                        size="xs"
                        variant="outline"
                        disabled={disabled}
                        className="h-5 px-1.5 text-[10px]"
                        onClick={() => onPatchProps({ "origin-current": originCheck.sceneOrigin })}
                      >
                        同步原点
                      </Button>
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            )}
          </div>

          <SwitchRow
            label="同时选中"
            checked={readBool(props.simultaneousSelect ?? props["coexist-active"], false)}
            disabled={disabled}
            onCheckedChange={(v) => onApplyMarkerOpt("coexist-active", v)}
          />
          <SwitchRow
            label="是否显示"
            checked={node.visible !== false}
            disabled={disabled}
            onCheckedChange={(v) => {
              onPatchRoot((p) => ({
                ...p,
                visible: v,
                props: { ...p.props, enable: v },
              }))
              onPatchLayer?.({ hidden: !v })
            }}
          />
          <Vec3Row
            idPrefix="mk-grp-scale"
            label="缩放"
            value={groupScaleVec}
            min={0.01}
            max={500}
            step={0.5}
            disabled={disabled}
            onCommit={(v) =>
              onPatchRoot((prev) => ({
                ...prev,
                scale: v,
                props: { ...prev.props, "children-scaling": v },
              }))
            }
          />
          <SwitchRow
            label="缩放时不变"
            tooltip={SHANHAIBI_TOOLTIPS.markerAdaptiveScale}
            checked={readBool(props["children-adaptive-scale"], false)}
            disabled={disabled}
            onCheckedChange={(v) => onPatchProps({ "children-adaptive-scale": v })}
          />
          {readBool(props["children-adaptive-scale"], false) && (
            <PropertyRow label="自适应起始半径">
              <ValidatedNumberInput
                id="mk-adapt-r"
                value={readNum(props["children-adaptive-start-radius"], 50)}
                min={0}
                max={100000}
                step={5}
                disabled={disabled}
                suffix="m"
                onCommit={(v) => onPatchProps({ "children-adaptive-start-radius": v })}
              />
            </PropertyRow>
          )}
          <SwitchRow
            label="禁止点击"
            checked={readBool(props.disableClick ?? props["disable-click"], false)}
            disabled={disabled}
            onCheckedChange={(v) => onApplyMarkerOpt("disable-click", v)}
          />
          <SwitchRow
            label="点击取消选中"
            checked={readBool(props.clickToDeselect ?? props["cancel-click-enable"], true)}
            disabled={disabled}
            onCheckedChange={(v) => onApplyMarkerOpt("cancel-click-enable", v)}
          />
          <SwitchRow
            label="仅显示选中"
            checked={readBool(
              props.hideUnselectedOnSelect ?? props["hide-others-when-select"],
              false,
            )}
            disabled={disabled}
            onCheckedChange={(v) => onApplyMarkerOpt("hide-others-when-select", v)}
          />
          <SwitchRow
            label="位置补间"
            tooltip={SHANHAIBI_TOOLTIPS.markerPositionTween}
            checked={readBool(props.positionTween ?? props["position-tween"], true)}
            disabled={disabled}
            onCheckedChange={(v) => onApplyMarkerOpt("position-tween", v)}
          />
          <SwitchRow
            label="朝向地球中心"
            checked={readBool(props["towards-to-earth"], false)}
            disabled={disabled}
            onCheckedChange={(v) =>
              onPatchProps({ "towards-to-earth": v, towardsToEarth: v })
            }
          />
          {onAddChildInstance && (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={disabled}
              className="mt-1 h-6 w-full rounded-[2px] text-[11px]"
              onClick={() => onAddChildInstance(node.id)}
            >
              <Plus className="mr-1 size-3" />
              添加自由标记点
            </Button>
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 2. 标记状态 */}
      <InspectorSection
        title="标记状态"
        open={stateSecOpen}
        onOpenChange={setStateSecOpen}
        onReset={() =>
          onPatchProps({
            "mark-state-way": "default",
            useNameWay: true,
            "click-style-state": "",
            "mark-click-state": "",
            "hover-style-state": "",
            "mark-hover-state": "",
          })
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="切换方式">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={stateWay}
              disabled={disabled}
              className="flex-1"
              onValueChange={(v) => {
                if (v === "default" || v === "custom" || v === "none") {
                  onPatchProps({ "mark-state-way": v })
                }
              }}
            >
              <ToggleGroupItem value="default" className="h-6 flex-1 text-[11px]">
                默认
              </ToggleGroupItem>
              <ToggleGroupItem value="custom" className="h-6 flex-1 text-[11px]">
                自定义
              </ToggleGroupItem>
              <ToggleGroupItem value="none" className="h-6 flex-1 text-[11px]">
                不使用
              </ToggleGroupItem>
            </ToggleGroup>
          </PropertyRow>

          {stateWay === "custom" && (
            <SwitchRow
              label="按样式状态名称切换"
              checked={readBool(props.useNameWay, true)}
              disabled={disabled}
              onCheckedChange={(v) => onPatchProps({ useNameWay: v })}
            />
          )}

          {stateWay !== "none" && (
            <div className="flex flex-col gap-1.5 rounded-[2px] border border-border/70 bg-card/40 p-2">
              <div className="grid h-6 grid-cols-2 rounded-[2px] bg-secondary p-0.5">
                <button
                  type="button"
                  onClick={() => setStateSubTab("click")}
                  className={cn(
                    "rounded-[2px] text-[11px] transition-colors",
                    stateSubTab === "click"
                      ? "bg-background font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  选中
                </button>
                <button
                  type="button"
                  onClick={() => setStateSubTab("hover")}
                  className={cn(
                    "rounded-[2px] text-[11px] transition-colors",
                    stateSubTab === "hover"
                      ? "bg-background font-medium text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  悬停
                </button>
              </div>

              {stateSubTab === "click" ? (
                <SelectRow
                  label="选中状态"
                  value={clickTargetState}
                  disabled={disabled}
                  options={states.map((st, idx) => ({
                    value: String(st.stateId ?? `state-${idx}`),
                    label: readStr(st.label, String(st.stateId ?? `状态${idx + 1}`)),
                  }))}
                  onValueChange={(v) =>
                    onPatchProps({ "click-style-state": v, "mark-click-state": v })
                  }
                />
              ) : (
                <SelectRow
                  label="悬停状态"
                  value={hoverTargetState}
                  disabled={disabled}
                  options={states.map((st, idx) => ({
                    value: String(st.stateId ?? `state-${idx}`),
                    label: readStr(st.label, String(st.stateId ?? `状态${idx + 1}`)),
                  }))}
                  onValueChange={(v) =>
                    onPatchProps({ "hover-style-state": v, "mark-hover-state": v })
                  }
                />
              )}
            </div>
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 3. 标记主体 */}
      <InspectorSection
        title="标记主体"
        open={bodySecOpen}
        onOpenChange={setBodySecOpen}
        onReset={() =>
          patchActiveStyleConfig(
            {
              enable: true,
              disableLighting: false,
              unlit: true,
              semiTransparent: false,
              alpha: 1,
              fog: true,
              disableDepthWrite: false,
              followText: false,
              padding: [0, 0],
              size: [4, 5],
              scaling: [1, 1, 1],
              faceMode: "face-camera",
              offset: [0, 0, 0],
              rotation: [0, 0, 0],
              pickable: true,
              lodCheck: false,
              lodRange: [0, 5000],
              alphaMode: "combine",
            },
            { "mark-enable": true, "opacity-texture-alpha-mode": "combine" },
          )
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <div className="flex items-center justify-between gap-1 rounded-[2px] border border-border/70 bg-card/40 px-1.5 py-1">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              {rawConfigs.map((_, idx) => (
                <button
                  key={`style-cfg-${idx}`}
                  type="button"
                  onClick={() => setActiveCfgIdx(idx)}
                  className={cn(
                    "h-5 rounded-[2px] px-1.5 text-[11px] transition-colors",
                    safeCfgIdx === idx
                      ? "bg-primary/20 font-medium text-primary"
                      : "text-muted-foreground hover:bg-secondary hover:text-foreground",
                  )}
                >
                  {`配置${idx + 1}`}
                </button>
              ))}
            </div>
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={disabled}
                aria-label="新增样式配置"
                title="新增样式配置"
                onClick={() => {
                  const nextList = [...rawConfigs, { ...curCfg }]
                  patchActiveState({ styleConfigs: nextList })
                  setActiveCfgIdx(nextList.length - 1)
                }}
              >
                <Plus className="size-3" />
              </Button>
              {rawConfigs.length > 1 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={disabled}
                  aria-label="删除当前样式配置"
                  title="删除当前样式配置"
                  onClick={() => {
                    const nextList = rawConfigs.filter((_, idx) => idx !== safeCfgIdx)
                    patchActiveState({ styleConfigs: nextList })
                    setActiveCfgIdx(Math.max(0, safeCfgIdx - 1))
                  }}
                >
                  <Trash2 className="size-3 text-muted-foreground" />
                </Button>
              )}
            </div>
          </div>

          <SwitchRow
            label="是否显示"
            checked={readBool(curCfg.enable, true)}
            disabled={disabled}
            onCheckedChange={(v) =>
              patchActiveStyleConfig(
                { enable: v },
                { "mark-enable": v },
                safeCfgIdx === 0 ? { "mark-enable": v } : undefined,
              )
            }
          />

          <SelectRow
            label="材质预设"
            value={matchedPresetAsset ? matchedPresetAsset.value : "__custom__"}
            disabled={disabled}
            options={[
              ...BUILTIN_MARKER_ASSET_PRESETS.map((p) => ({ value: p.value, label: p.label })),
              { value: "__custom__", label: "自定义模型 / 贴图路径" },
            ]}
            onValueChange={(v) => {
              if (v === "__custom__") return
              const isGlb = /\.(glb|gltf)([?#].*)?$/i.test(v)
              patchActiveStyleConfig(
                { texture: v },
                {
                  "mark-texture": v,
                  ...(isGlb ? { bodyType: "model3d", modelUrl: v } : { bodyType: "sprite" }),
                },
                safeCfgIdx === 0
                  ? { bodyUrl: v, bodyKind: isGlb ? 1 : 0, "mark-texture": v }
                  : undefined,
              )
            }}
          />

          <PropertyRow label="材质">
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <Input
                value={curTextureUrl}
                disabled={disabled}
                aria-label="标记材质文件"
                placeholder="/kits/whaletwin/assets/map-tech-pin-11.glb"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => {
                  const nextUrl = e.target.value
                  const isGlb = /\.(glb|gltf)([?#].*)?$/i.test(nextUrl)
                  patchActiveStyleConfig(
                    { texture: nextUrl },
                    {
                      "mark-texture": nextUrl,
                      ...(isGlb ? { bodyType: "model3d", modelUrl: nextUrl } : {}),
                    },
                    safeCfgIdx === 0
                      ? { bodyUrl: nextUrl, bodyKind: isGlb ? 1 : 0, "mark-texture": nextUrl }
                      : undefined,
                  )
                }}
              />
              <input
                ref={assetUploadRef}
                type="file"
                accept=".glb,.gltf,image/*"
                className="hidden"
                onChange={async (event) => {
                  const file = event.target.files?.[0]
                  if (!file) return
                  try {
                    const isGlb = /\.(glb|gltf)$/i.test(file.name)
                    const uploadedUrl = isGlb
                      ? await uploadImageAsObjectUrl(file)
                      : await uploadImageAsDataUrl(file, { maxDim: 1024 })
                    patchActiveStyleConfig(
                      { texture: uploadedUrl },
                      {
                        "mark-texture": uploadedUrl,
                        ...(isGlb
                          ? { bodyType: "model3d", modelUrl: uploadedUrl }
                          : { bodyType: "sprite" }),
                      },
                      safeCfgIdx === 0
                        ? {
                            bodyUrl: uploadedUrl,
                            bodyKind: isGlb ? 1 : 0,
                            "mark-texture": uploadedUrl,
                          }
                        : undefined,
                    )
                  } finally {
                    event.target.value = ""
                  }
                }}
              />
              <Button
                type="button"
                variant="outline"
                size="icon-xs"
                disabled={disabled}
                aria-label="上传标记模型或贴图"
                title="上传 .glb 模型或图片贴图"
                onClick={() => assetUploadRef.current?.click()}
              >
                <Upload className="size-3" />
              </Button>
            </div>
          </PropertyRow>

          <SwitchRow
            label="禁用光照"
            checked={readBool(curCfg.disableLighting, false)}
            disabled={disabled}
            onCheckedChange={(v) =>
              patchActiveStyleConfig({ disableLighting: v }, { "mark-material-disableLighting": v })
            }
          />
          <SwitchRow
            label="无光自亮"
            checked={readBool(curCfg.unlit, true)}
            disabled={disabled}
            onCheckedChange={(v) =>
              patchActiveStyleConfig({ unlit: v }, { "mark-material-unlit": v, selfLit: v })
            }
          />
          <SwitchRow
            label="是否半透明"
            checked={readBool(curCfg.semiTransparent, false)}
            disabled={disabled}
            onCheckedChange={(v) =>
              patchActiveStyleConfig({ semiTransparent: v }, { "mark-material-alpha-enable": v })
            }
          />
          {readBool(curCfg.semiTransparent, false) && (
            <PropertyRow label="不透明度">
              <ValidatedNumberInput
                id="mk-body-alpha"
                value={readNum(curCfg.alpha, 1)}
                min={0}
                max={1}
                step={0.05}
                disabled={disabled}
                onCommit={(v) =>
                  patchActiveStyleConfig({ alpha: v }, { "mark-material-alpha": v })
                }
              />
            </PropertyRow>
          )}
          <SwitchRow
            label="是否受雾影响"
            checked={readBool(curCfg.fog, true)}
            disabled={disabled}
            onCheckedChange={(v) =>
              patchActiveStyleConfig({ fog: v }, { "mark-material-fog": v })
            }
          />
          <SwitchRow
            label="是否不写入深度"
            checked={readBool(curCfg.disableDepthWrite, false)}
            disabled={disabled}
            onCheckedChange={(v) =>
              patchActiveStyleConfig(
                { disableDepthWrite: v },
                { "mark-material-disable-depth-write": v },
              )
            }
          />
          <SwitchRow
            label="关联文本大小"
            checked={readBool(curCfg.followText, false)}
            disabled={disabled}
            onCheckedChange={(v) =>
              patchActiveStyleConfig({ followText: v }, { "mark-follow-text": v })
            }
          />
          {readBool(curCfg.followText, false) && (
            <Vec2Row
              idPrefix="mk-grp-pad"
              label="内边距"
              labels={["W", "H"]}
              value={readVec2(curCfg.padding, [0, 0])}
              min={0}
              max={200}
              disabled={disabled}
              onCommit={(v) => patchActiveStyleConfig({ padding: v }, { "mark-padding": v })}
            />
          )}
          <Vec2Row
            idPrefix="mk-grp-size"
            label="三维尺寸"
            value={readVec2(curCfg.size, [4, 5])}
            min={0.1}
            max={500}
            disabled={disabled}
            onCommit={(v) =>
              patchActiveStyleConfig({ size: v }, { markSize: v, "mark-size": v })
            }
          />
          <Vec3Row
            idPrefix="mk-grp-body-scale"
            label="缩放比例"
            value={readVec3(curCfg.scaling, [1, 1, 1])}
            min={0.01}
            max={500}
            step={0.1}
            disabled={disabled}
            onCommit={(v) =>
              patchActiveStyleConfig({ scaling: v }, { "mark-scaling": v })
            }
          />
          <SelectRow
            label="朝向"
            value={readStr(curCfg.faceMode, "face-camera")}
            disabled={disabled}
            options={[
              { value: "face-camera-all", label: "一直面向摄像机" },
              { value: "face-camera", label: "垂直转向摄像机" },
              { value: "face-up", label: "面朝上" },
              { value: "normal", label: "普通" },
            ]}
            onValueChange={(v) =>
              patchActiveStyleConfig({ faceMode: v }, { faceMode: v, "mark-face-mode": v })
            }
          />
          <Vec3Row
            idPrefix="mk-grp-off"
            label="三维偏移"
            value={readVec3(curCfg.offset, [0, 0, 0])}
            disabled={disabled}
            onCommit={(v) =>
              patchActiveStyleConfig({ offset: v }, { markOffset: v, "mark-offset": v })
            }
          />
          <Vec3Row
            idPrefix="mk-grp-rot"
            label="旋转"
            value={readVec3(curCfg.rotation, [0, 0, 0])}
            min={-360}
            max={360}
            disabled={disabled}
            onCommit={(v) =>
              patchActiveStyleConfig({ rotation: v }, { "mark-rotation": v })
            }
          />
          <SwitchRow
            label="可选中"
            checked={readBool(curCfg.pickable, true)}
            disabled={disabled}
            onCheckedChange={(v) =>
              patchActiveStyleConfig({ pickable: v }, { "mark-is-pickable": v })
            }
          />
          <SwitchRow
            label="开启LOD"
            checked={readBool(curCfg.lodCheck, false)}
            disabled={disabled}
            onCheckedChange={(v) =>
              patchActiveStyleConfig({ lodCheck: v }, { "mark-lod-check": v })
            }
          />
          {readBool(curCfg.lodCheck, false) && (
            <Vec2Row
              idPrefix="mk-grp-lod-range"
              label="可见距离"
              labels={["近", "远"]}
              value={readVec2(curCfg.lodRange, [0, 5000])}
              min={0}
              max={1000000}
              step={10}
              disabled={disabled}
              onCommit={(v) =>
                patchActiveStyleConfig(
                  { lodRange: v },
                  { "mark-display-diatance-range": v, lodDistance: v[1] },
                )
              }
            />
          )}
          <SelectRow
            label="叠加模式"
            value={readStr(curCfg.alphaMode, "combine")}
            disabled={disabled}
            options={[
              { value: "combine", label: "混合 (Combine)" },
              { value: "add", label: "叠加 (Add)" },
              { value: "subtract", label: "相减 (Subtract)" },
              { value: "multiply", label: "正片叠底 (Multiply)" },
              { value: "preMultiplied", label: "预乘 (PreMultiplied)" },
              { value: "screenMode", label: "滤色 (Screen)" },
            ]}
            onValueChange={(v) =>
              patchActiveStyleConfig({ alphaMode: v }, { "opacity-texture-alpha-mode": v })
            }
          />
        </FieldGroup>
      </InspectorSection>

      {/* 4. 标记文本 */}
      <InspectorSection
        title="标记文本"
        open={textSecOpen}
        onOpenChange={setTextSecOpen}
        dimmed={!textEnabled}
        switchControl={{
          checked: textEnabled,
          disabled,
          ariaLabel: "标记文本开关",
          onCheckedChange: (checked) =>
            patchActiveState({ markText: checked }, { markText: checked, textVisible: checked }),
        }}
        onReset={() => {
          patchActiveState(
            { markText: true, textColor: "#dbdbdb", textSize: 14 },
            {
              markText: true,
              textVisible: true,
              "mark-text-color": "#dbdbdb",
              "mark-text-font-size": 14,
            },
          )
          onPatchProps({
            "mark-text-unlit": true,
            "mark-text-fog": true,
            "mark-text-bold": false,
            "mark-text-arrangement": "horizontal",
            "mark-text-face-mode": "face-camera-all",
            "mark-text-offset": [0, 1.2, 0],
            "mark-text-rotation": [0, 0, 0],
            "mark-text-lod-check": false,
            "display-distance-range": [0, 5000],
          })
        }}
      >
        <FieldGroup
          className={cn(
            "gap-1.5 px-2.5 py-2",
            !textEnabled && "pointer-events-none opacity-50",
          )}
        >
          <ColorPickerRow
            id="mk-grp-txt-col"
            label="颜色"
            value={activeTextColor}
            fallbackHex="#dbdbdb"
            disabled={disabled || !textEnabled}
            onChange={(hex) =>
              patchActiveState({ textColor: hex }, { "mark-text-color": hex })
            }
          />
          <SwitchRow
            label="无光自亮"
            checked={readBool(props["mark-text-unlit"], true)}
            disabled={disabled || !textEnabled}
            onCheckedChange={(v) => onPatchProps({ "mark-text-unlit": v })}
          />
          <SwitchRow
            label="是否受雾影响"
            checked={readBool(props["mark-text-fog"], true)}
            disabled={disabled || !textEnabled}
            onCheckedChange={(v) => onPatchProps({ "mark-text-fog": v })}
          />
          <PropertyRow label="文字大小">
            <ValidatedNumberInput
              id="mk-grp-txt-sz"
              value={activeTextSize}
              min={8}
              max={128}
              step={1}
              disabled={disabled || !textEnabled}
              suffix="px"
              onCommit={(v) =>
                patchActiveState({ textSize: v }, { "mark-text-font-size": v })
              }
            />
          </PropertyRow>
          <SwitchRow
            label="加粗"
            checked={readBool(props["mark-text-bold"], false)}
            disabled={disabled || !textEnabled}
            onCheckedChange={(v) => onPatchProps({ "mark-text-bold": v })}
          />
          <PropertyRow label="文本排列">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={readStr(props["mark-text-arrangement"], "horizontal")}
              disabled={disabled || !textEnabled}
              className="flex-1"
              onValueChange={(v) => {
                if (v === "horizontal" || v === "vertical") {
                  onPatchProps({ "mark-text-arrangement": v })
                }
              }}
            >
              <ToggleGroupItem value="horizontal" className="h-6 flex-1 text-[11px]">
                水平排列
              </ToggleGroupItem>
              <ToggleGroupItem value="vertical" className="h-6 flex-1 text-[11px]">
                垂直排列
              </ToggleGroupItem>
            </ToggleGroup>
          </PropertyRow>
          <SelectRow
            label="朝向"
            value={readStr(props["mark-text-face-mode"], "face-camera-all")}
            disabled={disabled || !textEnabled}
            options={[
              { value: "normal", label: "普通" },
              { value: "face-up", label: "面朝上" },
              { value: "face-camera-y", label: "垂直转向摄像机" },
              { value: "face-camera-all", label: "一直面向摄像机" },
            ]}
            onValueChange={(v) => onPatchProps({ "mark-text-face-mode": v })}
          />
          <Vec3Row
            idPrefix="mk-grp-txt-off"
            label="三维偏移"
            value={readVec3(props["mark-text-offset"], [0, 1.2, 0])}
            disabled={disabled || !textEnabled}
            onCommit={(v) => onPatchProps({ "mark-text-offset": v })}
          />
          <Vec3Row
            idPrefix="mk-grp-txt-rot"
            label="旋转"
            value={readVec3(props["mark-text-rotation"], [0, 0, 0])}
            min={-360}
            max={360}
            step={1}
            disabled={disabled || !textEnabled}
            onCommit={(v) => onPatchProps({ "mark-text-rotation": v })}
          />
          <SwitchRow
            label="开启LOD"
            checked={readBool(props["mark-text-lod-check"], false)}
            disabled={disabled || !textEnabled}
            onCheckedChange={(v) => onPatchProps({ "mark-text-lod-check": v })}
          />
          {readBool(props["mark-text-lod-check"], false) && (
            <Vec2Row
              idPrefix="mk-grp-txt-lod"
              label="可见距离"
              labels={["近", "远"]}
              value={readVec2(props["display-distance-range"], [0, 5000])}
              min={0}
              max={1000000}
              step={10}
              disabled={disabled || !textEnabled}
              onCommit={(v) => onPatchProps({ "display-distance-range": v })}
            />
          )}
        </FieldGroup>
      </InspectorSection>

      {/* 5. 标记面板 (folded by default, header master Switch) */}
      <InspectorSection
        title="标记面板"
        open={panelSecOpen}
        onOpenChange={setPanelSecOpen}
        dimmed={!panelEnabled}
        switchControl={{
          checked: panelEnabled,
          disabled,
          ariaLabel: "标记面板开关",
          onCheckedChange: (checked) => {
            patchActiveState({ markPanel: checked }, { markPanel: checked })
            if (isDefaultState) {
              onPatchRoot((prev) => ({
                ...prev,
                popup: {
                  ...prev.popup,
                  enabled: checked,
                },
              }))
            }
          },
        }}
        onReset={() => {
          patchActiveState({ markPanel: false }, { markPanel: false })
          onPatchProps({
            "mark-panel-uid": "",
            popupPanelUid: "",
            "mark-panel-way": "3d",
            "mark-panel-size-3D": [4, 2.4],
            "mark-panel-offset": [0, 2, 0],
            "mark-panel-face-mode": "face-camera-all",
            "mark-panel-size-2D": [240, 140],
            "mark-panel-offset-2D": [0, 0],
            "mark-panel-zIndex": 10,
            "mark-panel-show-mode": "click",
            "marker-panel-line": false,
            "marker-panel-line-color": "#38bdf8",
            "marker-panel-line-position": "bottom",
            "marker-panel-no-events": false,
            "marker-panel-click-enabled": false,
          })
          if (isDefaultState) {
            onPatchRoot((prev) => ({
              ...prev,
              popup: {
                ...prev.popup,
                enabled: false,
              },
            }))
          }
        }}
      >
        <FieldGroup
          className={cn(
            "gap-1.5 px-2.5 py-2",
            !panelEnabled && "pointer-events-none opacity-50",
          )}
        >
          <PropertyRow label="选择弹窗" tooltip={SHANHAIBI_TOOLTIPS.markerMarkPanelUid}>
            <Input
              value={currentPanelUid}
              disabled={disabled || !panelEnabled}
              placeholder="关联二维弹窗组件 ID"
              className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) =>
                onPatchProps({ "mark-panel-uid": e.target.value, popupPanelUid: e.target.value })
              }
            />
          </PropertyRow>
          {panelCandidates.length > 0 && (
            <SelectRow
              label="快捷选择面板"
              value={matchedPanelCandidate ? matchedPanelCandidate.id : "__custom__"}
              disabled={disabled || !panelEnabled}
              options={[
                { value: "__custom__", label: currentPanelUid ? "自定义组件ID" : "未绑定 2D 面板" },
                ...panelCandidates.map((c) => ({
                  value: c.id,
                  label: c.boardName
                    ? `${c.name} (${c.widthPx}×${c.heightPx} · ${c.boardName})`
                    : `${c.name} (${c.widthPx}×${c.heightPx})`,
                })),
              ]}
              onValueChange={(v) => {
                if (v === "__custom__") return
                const picked = panelCandidates.find((c) => c.id === v)
                if (!picked) return
                onPatchProps({
                  "mark-panel-uid": picked.id,
                  popupPanelUid: picked.id,
                  panelPreviewLabel: picked.name,
                  "mark-panel-size-2D": [picked.widthPx, picked.heightPx],
                })
              }}
            />
          )}
          <SelectRow
            label="显示方式"
            value={panelWay}
            disabled={disabled || !panelEnabled}
            options={[
              { value: "3d", label: "三维跟随" },
              { value: "2d", label: "二维跟随" },
              { value: "2D_static", label: "二维固定" },
            ]}
            onValueChange={(v) => onPatchProps({ "mark-panel-way": v })}
          />
          {panelWay === "3d" ? (
            <>
              <Vec2Row
                idPrefix="mk-grp-p3d-sz"
                label="三维尺寸"
                value={readVec2(props["mark-panel-size-3D"], [4, 2.4])}
                min={0.1}
                max={500}
                disabled={disabled || !panelEnabled}
                onCommit={(v) => onPatchProps({ "mark-panel-size-3D": v })}
              />
              <Vec3Row
                idPrefix="mk-grp-p3d-off"
                label="三维偏移"
                value={readVec3(props["mark-panel-offset"], [0, 2, 0])}
                disabled={disabled || !panelEnabled}
                onCommit={(v) => onPatchProps({ "mark-panel-offset": v })}
              />
              <SelectRow
                label="朝向"
                value={readStr(props["mark-panel-face-mode"], "face-camera-all")}
                disabled={disabled || !panelEnabled}
                options={[
                  { value: "face-camera-all", label: "一直面向摄像机" },
                  { value: "face-camera-y", label: "垂直转向摄像机" },
                  { value: "normal", label: "固定朝向" },
                ]}
                onValueChange={(v) => onPatchProps({ "mark-panel-face-mode": v })}
              />
            </>
          ) : (
            <>
              <Vec2Row
                idPrefix="mk-grp-p2d-sz"
                label="二维尺寸"
                value={readVec2(props["mark-panel-size-2D"], [240, 140])}
                min={16}
                max={4096}
                step={2}
                disabled={disabled || !panelEnabled}
                onCommit={(v) => onPatchProps({ "mark-panel-size-2D": v })}
              />
              <Vec2Row
                idPrefix="mk-grp-p2d-off"
                label="二维偏移"
                labels={["X", "Y"]}
                value={readVec2(props["mark-panel-offset-2D"], [0, 0])}
                disabled={disabled || !panelEnabled}
                onCommit={(v) => onPatchProps({ "mark-panel-offset-2D": v })}
              />
            </>
          )}
          <PropertyRow label="优先级">
            <ValidatedNumberInput
              id="mk-grp-p-zidx"
              value={readNum(props["mark-panel-zIndex"], 10)}
              min={0}
              max={9999}
              step={1}
              integer={true}
              disabled={disabled || !panelEnabled}
              onCommit={(v) => onPatchProps({ "mark-panel-zIndex": v })}
            />
          </PropertyRow>
          <SelectRow
            label="显示模式"
            value={readStr(props["mark-panel-show-mode"], "click")}
            disabled={disabled || !panelEnabled}
            options={[
              { value: "click", label: "点击显示" },
              { value: "hover", label: "悬停显示" },
              { value: "default-show", label: "默认常显" },
              { value: "carousel", label: "跟随轮播" },
            ]}
            onValueChange={(v) => onPatchProps({ "mark-panel-show-mode": v })}
          />
          <SwitchRow
            label="连接线段"
            checked={readBool(props["marker-panel-line"], false)}
            disabled={disabled || !panelEnabled}
            onCheckedChange={(v) => onPatchProps({ "marker-panel-line": v })}
          />
          {readBool(props["marker-panel-line"], false) && (
            <>
              <ColorPickerRow
                id="mk-grp-pline-col"
                label="线段颜色"
                value={readStr(props["marker-panel-line-color"], "#38bdf8")}
                fallbackHex="#38bdf8"
                disabled={disabled || !panelEnabled}
                onChange={(hex) => onPatchProps({ "marker-panel-line-color": hex })}
              />
              <SelectRow
                label="线段位置"
                value={readStr(props["marker-panel-line-position"], "bottom")}
                disabled={disabled || !panelEnabled}
                options={[
                  { value: "bottom", label: "底部" },
                  { value: "center", label: "中心" },
                ]}
                onValueChange={(v) => onPatchProps({ "marker-panel-line-position": v })}
              />
            </>
          )}
          <SwitchRow
            label="鼠标穿透"
            tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
            checked={readBool(props["marker-panel-no-events"], false)}
            disabled={disabled || !panelEnabled}
            onCheckedChange={(v) => onPatchProps({ "marker-panel-no-events": v })}
          />
          <SwitchRow
            label="同步点击悬停"
            checked={readBool(props["marker-panel-click-enabled"], false)}
            disabled={disabled || !panelEnabled}
            onCheckedChange={(v) => onPatchProps({ "marker-panel-click-enabled": v })}
          />
        </FieldGroup>
      </InspectorSection>

      {/* 6. 自动选中 */}
      <InspectorSection
        title="自动选中"
        open={autoSecOpen}
        onOpenChange={setAutoSecOpen}
        onReset={() =>
          onPatchProps({
            "carousel-display": "select",
            carouselPlaying: false,
            carouselLoop: true,
            "carousel-loop": true,
            carouselIntervalSec: 3,
            "carousel-duration": 3,
            "distance-enable": false,
            distanceEnable: false,
            "check-target": "__main__",
            autoSelectDistanceM: 40,
            distance: 40,
          })
        }
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="选中方式">
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={autoSelect}
              disabled={disabled}
              className="flex-1"
              onValueChange={(v) => {
                if (v === "carousel" || v === "distance" || v === "none") {
                  onApplyMarkerOpt("auto-select-way", v, { autoSelect: v })
                }
              }}
            >
              <ToggleGroupItem value="carousel" className="h-6 flex-1 text-[11px]">
                轮播
              </ToggleGroupItem>
              <ToggleGroupItem value="distance" className="h-6 flex-1 text-[11px]">
                距离检测
              </ToggleGroupItem>
              <ToggleGroupItem value="none" className="h-6 flex-1 text-[11px]">
                无
              </ToggleGroupItem>
            </ToggleGroup>
          </PropertyRow>

          {autoSelect === "carousel" && (
            <>
              <SwitchRow
                label="播放动画"
                checked={carouselPlaying}
                disabled={disabled}
                onCheckedChange={(v) =>
                  onPatchProps({ "carousel-display": v, carouselPlaying: v })
                }
              />
              <SwitchRow
                label="循环播放"
                checked={readBool(props.carouselLoop ?? props["carousel-loop"], true)}
                disabled={disabled}
                onCheckedChange={(v) => onApplyMarkerOpt("carousel-loop", v)}
              />
              <PropertyRow label="轮播间隔">
                <ValidatedNumberInput
                  id="mk-grp-carousel-sec"
                  value={readNum(props.carouselIntervalSec ?? props["carousel-duration"], 3)}
                  min={0.25}
                  max={3600}
                  step={0.5}
                  disabled={disabled}
                  suffix="秒"
                  onCommit={(v) =>
                    onApplyMarkerOpt("carousel-duration", v, { carouselIntervalSec: v })
                  }
                />
              </PropertyRow>
            </>
          )}

          {autoSelect === "distance" && (
            <>
              <SwitchRow
                label="开启检测"
                checked={readBool(props["distance-enable"] ?? props.distanceEnable, true)}
                disabled={disabled}
                onCheckedChange={(v) =>
                  onPatchProps({ "distance-enable": v, distanceEnable: v })
                }
              />
              <SelectRow
                label="检测物体"
                value={readStr(props["check-target"], "__main__")}
                disabled={disabled}
                options={[
                  { value: "__main__", label: "主相机" },
                  ...sceneCheckNodes.slice(0, 60).map((n) => ({
                    value: n.id,
                    label: n.name || n.id,
                  })),
                ]}
                onValueChange={(v) => onPatchProps({ "check-target": v })}
              />
              <PropertyRow label="距离">
                <ValidatedNumberInput
                  id="mk-grp-dist-m"
                  value={readNum(props.autoSelectDistanceM ?? props.distance, 40)}
                  min={0.5}
                  max={100000}
                  step={1}
                  disabled={disabled}
                  suffix="m"
                  onCommit={(v) => onApplyMarkerOpt("distance", v)}
                />
              </PropertyRow>
            </>
          )}
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}
