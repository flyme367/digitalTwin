import { useId } from "react"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { PropertyRow, ValidatedNumberInput } from "@/components/inspector/primitives"
import type { EditableLayer, WidgetConfig } from "@/lib/editorTypes"

const selectedStyle = "h-6 flex-1 rounded-none px-1 text-xs data-[state=on]:!bg-primary data-[state=on]:!text-primary-foreground"

function Choice({ label, ariaLabel, value, options, disabled, onChange }: {
  label: string
  ariaLabel?: string
  value: string
  options: readonly (readonly [string, string])[]
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <PropertyRow label={label} disabled={disabled}>
      <ToggleGroup type="single" aria-label={ariaLabel ?? label} value={value} disabled={disabled}
        onValueChange={(next) => { if (next) onChange(next) }} className="flex min-w-0 flex-1 gap-0">
        {options.map(([id, text]) => <ToggleGroupItem key={id} value={id} className={selectedStyle}>{text}</ToggleGroupItem>)}
      </ToggleGroup>
    </PropertyRow>
  )
}

export function GroupFlowControls({ options, disabled, onChange }: {
  options: Record<string, unknown>
  disabled: boolean
  onChange: (key: string, value: unknown) => void
}) {
  const id = useId()
  const value = (key: string, fallback: string) => typeof options[key] === "string" ? options[key] as string : fallback
  const number = (key: string, fallback: number) => typeof options[key] === "number" ? options[key] as number : fallback
  const gapMode = value("flow-gap-mode", "fixed")
  const horizontal = value("flow-direction", "horizontal") !== "vertical"
  const alignX = <Choice label={horizontal ? "" : "内部组件对齐"} ariaLabel="水平对齐" value={value("flow-align-x", "left")} disabled={disabled}
    options={[["left", "靠左"], ["center", "居中"], ["right", "靠右"]]} onChange={(next) => onChange("flow-align-x", next)} />
  const alignY = <Choice label={horizontal ? "内部组件对齐" : ""} ariaLabel="垂直对齐" value={value("flow-align-y", "top")} disabled={disabled}
    options={[["top", "靠上"], ["middle", "居中"], ["bottom", "靠下"]]} onChange={(next) => onChange("flow-align-y", next)} />
  return (
    <div className="mt-1 flex flex-col gap-1 border border-border/70 p-1.5">
      <div className="text-xs text-muted-foreground">流式布局</div>
      <Choice label="排列方向" value={value("flow-direction", "horizontal")} disabled={disabled}
        options={[["horizontal", "横向"], ["vertical", "纵向"]]} onChange={(next) => onChange("flow-direction", next)} />
      <Choice label="间隔" value={gapMode} disabled={disabled}
        options={[["fixed", "固定"], ["auto", "自适应"]]} onChange={(next) => onChange("flow-gap-mode", next)} />
      {gapMode === "fixed" && <ValidatedNumberInput id={`${id}-gap`} value={number("flow-gap", 10)} min={0} max={16384}
        step={1} integer suffix="px" disabled={disabled} ariaLabel="流式间隔" onCommit={(next) => onChange("flow-gap", next)} />}
      {gapMode === "auto"
        ? (horizontal ? alignY : alignX)
        : (horizontal ? <>{alignY}{alignX}</> : <>{alignX}{alignY}</>)}
      <div className="text-xs text-muted-foreground">内边距</div>
      <div className="grid grid-cols-2 gap-1">
        {([["top", "上"], ["bottom", "下"], ["left", "左"], ["right", "右"]] as const).map(([side, text]) => (
          <div key={side} className="flex min-w-0 items-center gap-1 text-xs">
            <span>{text}</span><ValidatedNumberInput id={`${id}-padding-${side}`} value={number(`flow-padding-${side}`, 0)} min={0} max={16384}
              step={1} integer suffix="px" disabled={disabled} ariaLabel={`内边距${text}`}
              onCommit={(next) => onChange(`flow-padding-${side}`, next)} />
          </div>
        ))}
      </div>
    </div>
  )
}

export function GroupFlowChildSize({ layer, disabled, onUpdate }: {
  layer: EditableLayer
  disabled: boolean
  onUpdate: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
}) {
  const config = layer.widgetConfig ?? {}
  const patch = (value: Partial<WidgetConfig>) => onUpdate(layer.id, { widgetConfig: { ...config, ...value } })
  const axes = [
    { label: "宽度", mode: config.groupFlowWidthMode ?? "auto", modeKey: "groupFlowWidthMode", sizeKey: "groupFlowWidth", minKey: "groupFlowMinWidth", maxKey: "groupFlowMaxWidth" },
    { label: "高度", mode: config.groupFlowHeightMode ?? "fixed", modeKey: "groupFlowHeightMode", sizeKey: "groupFlowHeight", minKey: "groupFlowMinHeight", maxKey: "groupFlowMaxHeight" },
  ] as const
  return (
    <div className="my-1 flex flex-col gap-1 border border-border/70 p-1.5">
      <div className="text-xs text-muted-foreground">大小</div>
      {axes.map((axis) => (
        <div key={axis.label} className="flex flex-col gap-1">
          <Choice label={axis.label} value={axis.mode} disabled={disabled} options={[["auto", "自适应"], ["fixed", "固定"]]}
            onChange={(next) => patch({ [axis.modeKey]: next })} />
          {axis.mode === "fixed" ? (
            <ValidatedNumberInput id={`${layer.id}-${axis.sizeKey}`} value={config[axis.sizeKey] ?? 100} min={1} max={16384} step={1} integer suffix="px"
              disabled={disabled} ariaLabel={`流式${axis.label}`} onCommit={(next) => patch({ [axis.sizeKey]: next })} />
          ) : (
            <div className="grid grid-cols-2 gap-1">
              {([[axis.minKey, "最小"], [axis.maxKey, "最大"]] as const).map(([key, label]) => (
                <div key={key} className="flex min-w-0 items-center gap-1 text-xs">
                  <span>{label}</span><ValidatedNumberInput id={`${layer.id}-${key}`} value={config[key] ?? 0} min={0} max={16384} step={1} integer suffix="px"
                    disabled={disabled} ariaLabel={`${axis.label}${label}`} onCommit={(next) => patch({ [key]: next })} />
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
