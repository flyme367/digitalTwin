import { useState } from "react"
import { FieldGroup } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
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
  getModelLibConfigSchemaForNode,
  type ModelLibConfigField,
  type ModelLibConfigSchema,
  type ModelLibFieldOption,
} from "@/lib/twin3dModelLibCatalog"
import type { TwinSceneNode } from "@/lib/twinSceneTypes"

const STANDARD_MODEL_FIELD_KEYS = new Set<string>([
  "independent-origin-enable",
  "independent-origin-point",
  "origin-current",
  "group-enable",
  "ssr-enabled",
  "ssr-depth",
  "receive-ao-area",
  "child-selection-exclusive",
  "enable",
  "show-at-night",
  "sync-rotation",
  "pickable",
  "highlight-on-pick",
  "allow-unhighlight-on-pick",
  "highlight-color",
  "receive-decal",
  "follow-mesh",
  "castShadows",
  "receiveShadows",
  "position",
  "rotation",
  "scaling",
  "panel",
  "panel-uid",
  "panel-detail-view",
  "panel-way",
  "panel-size-2D",
  "panel-size-3D",
  "panel-offset-2D",
  "panel-offset-3D",
  "panel-face-mode",
  "panel-show-mode",
  "panel-click-enabled",
  "enable-physics",
  "dynamic",
  "disable-sync",
  "mass",
  "shape",
  "camera-distance-check",
  "check-camera",
  "use-vertex-color",
  "vertex-color",
])

const SCENE_LEVEL_VISUAL_EFFECT_KEYS = new Set<string>([
  "vertex-color",
  "ssr-reflection",
  "ao-area",
  "shadows",
  "decal-projection",
  "night-only",
  "scene-bloom",
  "scene-glow",
  "scene-ssr",
  "scene-ao",
  "scene-motion-blur",
  "scene-dof",
  "scene-heat-distortion",
  "rotor-animation",
  "idle-animation",
])

const SCENE_LEVEL_FIELD_KEYS = new Set<string>([
  "bloom",
  "bloom-weight",
  "bloom-texture-ratio",
  "glow",
  "glow-intensity",
  "glow-main-texture-ratio",
  "SSR",
  "SSR-strength",
  "SSR-reflection-energy-attenuation",
  "SSR-blur-strength",
  "SSR-high-precision-edge",
  "ao",
  "ao-mode",
  "ssao-strength",
  "ssao-radius",
  "motionBlur",
  "motion-blur-strength",
  "motion-blur-samples",
  "depthOfField",
  "depth-of-field-factor",
  "depth-of-field-focus-distance",
  "depth-of-field-blur-level",
  "heatDistortion",
  "heat-distortion-strength",
  "heat-distortion-density",
  "heat-distortion-frequency",
  "animation-target",
  "play-animation",
  "animation-loop",
  "animation-speed",
  "animation-subframes",
  "animation-count-frame",
  "animation-from",
  "animation-to",
])

type NormalizedOption = {
  key: string
  label: string
  value: string | number | boolean
}

function normalizeOptions(rawOptions?: readonly ModelLibFieldOption[]): NormalizedOption[] {
  if (!rawOptions) return []
  return rawOptions.map((opt) => {
    if (opt && typeof opt === "object") {
      const value = opt.value
      return {
        key: String(value),
        label: opt.label || String(value),
        value,
      }
    }
    return {
      key: String(opt),
      label: String(opt),
      value: opt,
    }
  })
}

function readNum(val: unknown, fallback: number): number {
  const n = Number(val)
  return Number.isFinite(n) ? n : fallback
}

function readTuple(val: unknown, length: number, fallback: number[]): number[] {
  if (Array.isArray(val) && val.length >= length) {
    return Array.from({ length }, (_, idx) => readNum(val[idx], fallback[idx] ?? 0))
  }
  return Array.from({ length }, (_, idx) => fallback[idx] ?? 0)
}

/** Evaluates a schema field `dependsOn` clause against flat node props. */
export function evaluateSchemaFieldDependency(
  dependsOn: ModelLibConfigField["dependsOn"] | undefined,
  props: Readonly<Record<string, unknown>>,
): boolean {
  if (!dependsOn || typeof dependsOn !== "object") return true
  const rec = dependsOn as Record<string, unknown>
  const targetKey =
    typeof rec.key === "string"
      ? rec.key
      : typeof rec.field === "string"
        ? rec.field
        : ""
  if (!targetKey) return true
  const current = props[targetKey]
  if ("equals" in rec) {
    return current === rec.equals
  }
  if ("value" in rec) {
    return current === rec.value
  }
  if ("notEquals" in rec) {
    return current !== rec.notEquals
  }
  return true
}

function isCustomExtraField(field: ModelLibConfigField): boolean {
  return (
    !STANDARD_MODEL_FIELD_KEYS.has(field.key) &&
    !SCENE_LEVEL_FIELD_KEYS.has(field.key)
  )
}

/**
 * Resolves custom non-standard inspector sections & visual effect blocks declared in a model's
 * `config/<schemaId>.json` (e.g. animations, LED/billboard states, door controls) so categories
 * automatically render schema-defined UI controls with zero JSON serialization.
 */
export function collectExtraSchemaSections(schema?: ModelLibConfigSchema): {
  extraSections: { title: string; fields: ModelLibConfigField[] }[]
  extraVisualEffects: { key: string; label: string; fields: ModelLibConfigField[] }[]
} {
  if (!schema) return { extraSections: [], extraVisualEffects: [] }
  const seenKeys = new Set<string>()
  const extraSections = schema.sections
    .map((sec) => {
      const fields = sec.fields.filter((f) => {
        if (!isCustomExtraField(f) || seenKeys.has(f.key)) return false
        seenKeys.add(f.key)
        return true
      })
      return {
        title: sec.title,
        fields,
      }
    })
    .filter((sec) => sec.fields.length > 0)

  const extraVisualEffects = schema.visualEffects
    .filter((fx) => !SCENE_LEVEL_VISUAL_EFFECT_KEYS.has(fx.key))
    .map((fx) => {
      const fields = fx.fields.filter((f) => {
        if (!isCustomExtraField(f) || seenKeys.has(f.key)) return false
        seenKeys.add(f.key)
        return true
      })
      return {
        key: fx.key,
        label: fx.label,
        fields,
      }
    })
    .filter((fx) => fx.fields.length > 0)

  return { extraSections, extraVisualEffects }
}

function SchemaFieldControl({
  nodeId,
  field,
  props,
  disabled,
  onPatchProps,
}: {
  nodeId: string
  field: ModelLibConfigField
  props: Readonly<Record<string, unknown>>
  disabled: boolean
  onPatchProps: (patch: Record<string, unknown>) => void
}) {
  const rawValue = field.key in props ? props[field.key] : field.default

  if (field.control === "switch") {
    return (
      <PropertyRow label={field.label} tooltip={field.description} switchRow>
        <Switch
          checked={Boolean(rawValue)}
          disabled={disabled}
          aria-label={field.label}
          onCheckedChange={(checked) => onPatchProps({ [field.key]: checked })}
        />
      </PropertyRow>
    )
  }

  if (field.control === "color") {
    const fallback = typeof field.default === "string" ? field.default : "#FFFFFF"
    return (
      <ColorPickerRow
        id={`${nodeId}-schema-${field.key}`}
        label={field.label}
        value={typeof rawValue === "string" ? rawValue : fallback}
        fallbackHex={fallback}
        disabled={disabled}
        onChange={(hex) => onPatchProps({ [field.key]: hex })}
      />
    )
  }

  if (field.control === "select" || field.control === "radio") {
    const options = normalizeOptions(field.options)
    const selectedOpt =
      options.find((opt) => opt.value === rawValue || opt.key === String(rawValue ?? "")) ??
      options[0]
    const currentKey = selectedOpt?.key ?? String(rawValue ?? "")
    return (
      <PropertyRow label={field.label} tooltip={field.description}>
        <Select
          value={currentKey}
          disabled={disabled}
          onValueChange={(nextKey) => {
            const matched = options.find((opt) => opt.key === nextKey)
            onPatchProps({ [field.key]: matched ? matched.value : nextKey })
          }}
        >
          <SelectTrigger size="sm" aria-label={field.label} className="h-6 rounded-[2px] text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {options.map((opt) => (
                <SelectItem key={opt.key} value={opt.key} className="text-xs">
                  {opt.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </PropertyRow>
    )
  }

  if (field.control === "slider") {
    const min = field.min ?? 0
    const max = field.max ?? 100
    const step = field.step ?? 0.01
    const fallback = typeof field.default === "number" ? field.default : min
    const val = readNum(rawValue, fallback)
    return (
      <PropertyRow label={field.label} tooltip={field.description}>
        <div className="flex items-center gap-1.5">
          <Slider
            value={[val]}
            min={min}
            max={max}
            step={step}
            disabled={disabled}
            aria-label={field.label}
            className="flex-1"
            onValueChange={(vals) => {
              if (typeof vals[0] === "number" && Number.isFinite(vals[0])) {
                onPatchProps({ [field.key]: vals[0] })
              }
            }}
          />
          <ValidatedNumberInput
            id={`${nodeId}-schema-${field.key}`}
            ariaLabel={`${field.label} 数值`}
            value={val}
            min={min}
            max={max}
            step={step}
            {...(field.unit ? { suffix: field.unit } : {})}
            disabled={disabled}
            className="w-16"
            onCommit={(nextVal) => onPatchProps({ [field.key]: nextVal })}
          />
        </div>
      </PropertyRow>
    )
  }

  if (field.control === "number") {
    const fallback = typeof field.default === "number" ? field.default : 0
    return (
      <PropertyRow label={field.label} tooltip={field.description}>
        <ValidatedNumberInput
          id={`${nodeId}-schema-${field.key}`}
          ariaLabel={field.label}
          value={readNum(rawValue, fallback)}
          min={field.min ?? -100_000}
          max={field.max ?? 100_000}
          step={field.step ?? 0.1}
          {...(field.unit ? { suffix: field.unit } : {})}
          disabled={disabled}
          onCommit={(nextVal) => onPatchProps({ [field.key]: nextVal })}
        />
      </PropertyRow>
    )
  }

  if (field.control === "vec2" || field.control === "vec3") {
    const dims = field.control === "vec2" ? 2 : 3
    const prefixes = dims === 2 ? (["X", "Y"] as const) : (["X", "Y", "Z"] as const)
    const fallback = readTuple(field.default, dims, [0, 0, 0])
    const current = readTuple(rawValue, dims, fallback)
    return (
      <PropertyRow label={field.label} tooltip={field.description}>
        <div className={dims === 2 ? "grid grid-cols-2 gap-1" : "grid grid-cols-3 gap-1"}>
          {prefixes.map((axis, idx) => (
            <ValidatedNumberInput
              key={axis}
              id={`${nodeId}-schema-${field.key}-${axis}`}
              ariaLabel={`${field.label} ${axis}`}
              prefix={axis}
              value={current[idx] ?? 0}
              min={field.min ?? -100_000}
              max={field.max ?? 100_000}
              step={field.step ?? 0.01}
              disabled={disabled}
              onCommit={(nextVal) => {
                const updated = [...current]
                updated[idx] = nextVal
                onPatchProps({ [field.key]: updated })
              }}
            />
          ))}
        </div>
      </PropertyRow>
    )
  }

  return (
    <PropertyRow label={field.label} tooltip={field.description}>
      <Input
        aria-label={field.label}
        value={typeof rawValue === "string" || typeof rawValue === "number" ? String(rawValue) : ""}
        disabled={disabled}
        className="h-6 rounded-[2px] px-1.5 text-xs"
        onChange={(e) => onPatchProps({ [field.key]: e.target.value })}
      />
    </PropertyRow>
  )
}

/**
 * Renders any category-specific schema sections & visual effect controls declared in
 * `reference/config/<schemaId>.json` beyond the built-in standard model inspector panels.
 */
export function ModelSchemaExtraSections({
  node,
  props,
  disabled = false,
  onPatchProps,
}: {
  node: TwinSceneNode
  props: Readonly<Record<string, unknown>>
  disabled?: boolean
  onPatchProps: (patch: Record<string, unknown>) => void
}) {
  const [openMap, setOpenMap] = useState<Record<string, boolean>>({})
  const presetId = typeof props.presetId === "string" ? props.presetId : undefined
  const schema = getModelLibConfigSchemaForNode(props, presetId)
  const { extraSections, extraVisualEffects } = collectExtraSchemaSections(schema)

  if (extraSections.length === 0 && extraVisualEffects.length === 0) {
    return null
  }

  return (
    <>
      {extraSections.map((sec) => {
        const visibleFields = sec.fields.filter((f) =>
          evaluateSchemaFieldDependency(f.dependsOn, props),
        )
        const secKey = `sec:${sec.title}`
        const isOpen = openMap[secKey] ?? true
        return (
          <InspectorSection
            key={secKey}
            title={sec.title}
            open={isOpen}
            onOpenChange={(next) => setOpenMap((prev) => ({ ...prev, [secKey]: next }))}
            menuDisabled={disabled}
            onReset={() => {
              const patch: Record<string, unknown> = {}
              for (const f of sec.fields) {
                if ("default" in f) {
                  patch[f.key] = Array.isArray(f.default) ? [...f.default] : f.default
                }
              }
              onPatchProps(patch)
            }}
          >
            <FieldGroup className="gap-1.5 px-2.5 py-2">
              {visibleFields.map((field) => (
                <SchemaFieldControl
                  key={field.key}
                  nodeId={node.id}
                  field={field}
                  props={props}
                  disabled={disabled}
                  onPatchProps={onPatchProps}
                />
              ))}
            </FieldGroup>
          </InspectorSection>
        )
      })}
      {extraVisualEffects.length > 0 && (
        <InspectorSection
          title="模型视觉效果"
          open={openMap["fx:root"] ?? true}
          onOpenChange={(next) => setOpenMap((prev) => ({ ...prev, "fx:root": next }))}
          menuDisabled={disabled}
          onReset={() => {
            const patch: Record<string, unknown> = {}
            for (const fx of extraVisualEffects) {
              for (const f of fx.fields) {
                if ("default" in f) {
                  patch[f.key] = Array.isArray(f.default) ? [...f.default] : f.default
                }
              }
            }
            onPatchProps(patch)
          }}
        >
          <FieldGroup className="gap-2 px-2.5 py-2">
            {extraVisualEffects.map((fx) => {
              const visibleFields = fx.fields.filter((f) =>
                evaluateSchemaFieldDependency(f.dependsOn, props),
              )
              return (
                <div
                  key={fx.key}
                  className="flex flex-col gap-1.5 rounded-[2px] border border-border/60 bg-background/35 p-2"
                >
                  <span className="text-[11px] font-medium text-muted-foreground">
                    {fx.label}
                  </span>
                  {visibleFields.map((field) => (
                    <SchemaFieldControl
                      key={field.key}
                      nodeId={node.id}
                      field={field}
                      props={props}
                      disabled={disabled}
                      onPatchProps={onPatchProps}
                    />
                  ))}
                </div>
              )
            })}
          </FieldGroup>
        </InspectorSection>
      )}
    </>
  )
}
