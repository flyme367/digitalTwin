import { useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import type { OptionRoleDescriptor } from "@/components/inspector/OptionRoleMenu"
import { InspectorSection, PanelOptionRow, SHANHAIBI_TOOLTIPS, ValidatedNumberInput } from "./primitives"
import {
  SHANHAIBI_RESPONSIVE_X_OPTIONS,
  SHANHAIBI_RESPONSIVE_Y_OPTIONS,
  normalizeResponsiveX,
  normalizeResponsiveY,
  useIsInsideFluidContainer,
} from "@/lib/boardResponsiveLayout"
import { controlForLayer, type ControlState, type ControlStyle } from "@/controls/catalog"
import { boardPixelsPerUnit } from "@/lib/boardGeometry"
import { defaultBoardLayerSize } from "@/lib/presetDefaults"
import type { EditableLayer } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"

/**
 * 山海鲸式控件配置面板：分区/字段结构按 kit 实测复刻
 * （下拉菜单/按钮/开关/数值滑动条；其余控件走通用回退）。
 * 全局复用类：panel-body / panel-row / panel-label / panel-subgroup（index.css token）。
 */

type Props = {
  layer: EditableLayer
  disabled: boolean
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
}

function FontRow({
  label,
  style,
  disabled,
  onChange,
}: {
  label: string
  style: ControlStyle | undefined
  disabled: boolean
  onChange: (patch: Partial<ControlStyle>) => void
}) {
  const fontFamily = typeof style?.fontFamily === "string" ? style.fontFamily : ""
  const fontSize = typeof style?.fontSize === "number" ? style.fontSize : 12
  return (
    <PanelOptionRow
      label={label}
      disabled={disabled}
      roleDescriptor={{
        optionKey: "font-family",
        valueKind: "string",
        currentValue: fontFamily,
        defaultValue: "",
        onApplyValue: (val) => onChange({ fontFamily: String(val ?? "") }),
      }}
      onReset={() => onChange({ fontFamily: "", fontSize: 12, bold: false })}
    >
      <input
        value={fontFamily}
        placeholder="系统默认字体"
        disabled={disabled}
        aria-label={`${label}字体`}
        className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
        onChange={(event) => onChange({ fontFamily: event.target.value })}
      />
      <ValidatedNumberInput
        id={`ctl-${label}-size`}
        value={fontSize}
        min={6}
        max={120}
        step={1}
        integer
        suffix="px"
        disabled={disabled}
        ariaLabel={`${label}大小`}
        onCommit={(next) => onChange({ fontSize: next })}
      />
      {([
        ["bold", "B", "font-bold", "加粗"],
        ["align", "I", "italic", "倾斜"],
      ] as const).map(([key, glyph, cls, name]) => (
        <button
          key={key}
          type="button"
          aria-label={`${label}${name}`}
          disabled={disabled}
          className={cnToggle(style?.[key] === true || (key === "align" && style?.align === "center"), cls)}
          onClick={() => onChange({ [key]: !style?.[key] } as Partial<ControlStyle>)}
        >
          {glyph}
        </button>
      ))}
    </PanelOptionRow>
  )
}

function cnToggle(active: boolean, extra: string) {
  return [
    "flex size-6 items-center justify-center rounded-[2px] border text-xs transition-colors",
    active ? "border-primary bg-primary/10 text-primary" : "border-input text-muted-foreground hover:text-foreground",
    extra,
    disabledCls,
  ].join(" ")
}

const disabledCls = "disabled:opacity-50"

function Row({
  label,
  tooltip,
  disabled,
  roleDescriptor,
  children,
}: {
  label: string
  tooltip?: string
  disabled?: boolean
  roleDescriptor?: Partial<OptionRoleDescriptor>
  children: React.ReactNode
}) {
  return (
    <PanelOptionRow
      label={label}
      tooltip={tooltip}
      disabled={disabled}
      roleDescriptor={roleDescriptor}
    >
      {children}
    </PanelOptionRow>
  )
}

function ToggleRow({
  label,
  tooltip,
  checked,
  disabled,
  onChange,
}: {
  label: string
  tooltip?: string
  checked: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <PanelOptionRow
      label={label}
      tooltip={tooltip}
      disabled={disabled}
      controlClassName="justify-end"
      roleDescriptor={{
        valueKind: "boolean",
        currentValue: checked,
        defaultValue: false,
        onApplyValue: (val) => onChange(Boolean(val)),
      }}
      onReset={() => onChange(false)}
    >
      <Switch size="sm" checked={checked} disabled={disabled} aria-label={label} onCheckedChange={onChange} />
    </PanelOptionRow>
  )
}

function StyleFields({
  style,
  disabled,
  withAlign,
  onChange,
}: {
  style: ControlStyle | undefined
  disabled: boolean
  withAlign?: boolean
  onChange: (patch: Partial<ControlStyle>) => void
}) {
  return (
    <>
      <FontRow label="字体" style={style} disabled={disabled} onChange={onChange} />
      <Row label="文字间隔" disabled={disabled}>
        <ValidatedNumberInput
          id={`ctl-${label2(style)}-spacing`}
          value={typeof style?.padding === "number" ? style.padding : 0}
          min={0}
          max={100}
          step={1}
          suffix="px"
          disabled={disabled}
          ariaLabel="文字间隔"
          onCommit={(next) => onChange({ padding: next })}
        />
      </Row>
      {withAlign && (
        <Row label="水平对齐方式" disabled={disabled}>
          <ToggleRowInline
            options={[["left", "左对齐"], ["center", "水平居中"], ["right", "右对齐"]] as const}
            value={typeof style?.align === "string" ? style.align : "left"}
            disabled={disabled}
            onChange={(value) => onChange({ align: value as ControlStyle["align"] })}
          />
        </Row>
      )}
    </>
  )
}

function label2(_style: ControlStyle | undefined) {
  return "style"
}

function ToggleRowInline({
  options,
  value,
  disabled,
  onChange,
}: {
  options: readonly (readonly [string, string])[]
  value: string
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      {options.map(([optionValue, optionLabel]) => (
        <button
          key={optionValue}
          type="button"
          disabled={disabled}
          className={[
            "h-6 flex-1 rounded-none border border-input text-[11px] transition-colors",
            value === optionValue
              ? "!border-primary !bg-primary !text-primary-foreground"
              : "bg-background text-muted-foreground hover:text-foreground",
            disabledCls,
          ].join(" ")}
          onClick={() => onChange(optionValue)}
        >
          {optionLabel}
        </button>
      ))}
    </div>
  )
}

/* 分区顺序（对照山海鲸各控件实测） */
function sectionsFor(kind: ControlState["kind"]): string[] {
  if (kind === "dropdown") return ["basic", "select-styles", "fonts", "size-position", "responsive", "border", "background", "cover"]
  if (kind === "button" || kind === "switch") return ["basic", "style", "size-position", "responsive", "cover"]
  if (kind === "slider") return ["basic", "style", "size-position", "responsive", "cover"]
  return ["basic", "style", "size-position", "responsive", "border", "background", "cover"]
}

export function ControlConfigPanel({ layer, disabled, onUpdateLayer }: Props) {
  const isInsideFluid = useIsInsideFluidContainer()
  const control = controlForLayer(layer)!
  const defaults = controlForLayer({ presetId: layer.presetId }) ?? control
  const controlSyncKey = `${layer.id}:${JSON.stringify(control)}`
  const [syncedKey, setSyncedKey] = useState(controlSyncKey)
  const [draft, setDraft] = useState<ControlState>(() => structuredClone(control))
  const [openSections, setOpenSections] = useState<Record<string, number | boolean>>({ basic: true, style: false })
  if (syncedKey !== controlSyncKey) {
    setSyncedKey(controlSyncKey)
    setDraft(structuredClone(control))
  }

  const isOpen = (id: string) => openSections[id] !== 0 && openSections[id] !== false
  const setOpen = (id: string, open: boolean) =>
    setOpenSections((previous) => ({ ...previous, [id]: open }))

  const update = (patch: Partial<ControlState>) => {
    const next = { ...draft, ...patch }
    setDraft(next)
    try {
      if (/^#[\da-f]{6}([\da-f]{2})?$/i.test(next.background)) {
        onUpdateLayer(layer.id, { control: { ...next, active: Math.max(0, next.active) } })
      }
    } catch {
      // 忽略瞬时无效状态
    }
  }

  const updateStyle = (field: "selectStyle" | "dropdownStyle" | "activeStyle" | "boxStyle" | "clickStyle", patch: Partial<ControlStyle>) =>
    update({ [field]: { ...draft[field], ...patch } } as Partial<ControlState>)

  const sizeDisabled = disabled

  const renderSection = (id: string) => {
    if (id === "basic") {
      return (
        <InspectorSection
          key="basic"
          title="基本设置"
          open={isOpen("basic")}
          onOpenChange={(open) => setOpen("basic", open)}
          onReset={() => {
            const next: ControlState = {
              ...draft,
              mouseThrough: defaults.mouseThrough,
              multiple: defaults.multiple,
              active: defaults.active,
              searchable: defaults.searchable,
              placeholder: defaults.placeholder,
              emptyTip: defaults.emptyTip,
              number: defaults.number,
              min: defaults.min,
              max: defaults.max,
              step: defaults.step,
            }
            setDraft(next)
            onUpdateLayer(layer.id, { opacity: 1, control: next })
          }}
        >
          <div className="panel-body">
            <Row
              label="不透明度"
              disabled={disabled}
              roleDescriptor={{
                optionPaths: ["opacity"],
                valueKind: "number",
                currentValue: Math.round((layer.opacity ?? 1) * 100),
                defaultValue: 100,
                unitSuffix: "%",
                onApplyValue: (val) => {
                  const n = Number(val)
                  if (Number.isFinite(n)) {
                    onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, n / 100)) })
                  }
                },
              }}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span className="text-[11px] text-muted-foreground">
                  {Math.round((layer.opacity ?? 1) * 100)}%
                </span>
              </div>
            </Row>
            <ToggleRow
              label="鼠标穿透"
              tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
              checked={draft.mouseThrough === true}
              disabled={disabled}
              onChange={(value) => update({ mouseThrough: value })}
            />
            {draft.kind === "dropdown" && (
              <>
                <ToggleRow
                  label="启用多选"
                  checked={draft.multiple === true}
                  disabled={disabled}
                  onChange={(value) => update({ multiple: value })}
                />
                <Row label="默认选中项" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-dropdown-active"
                    value={draft.active}
                    min={0}
                    max={Math.max(0, draft.items.length - 1)}
                    step={1}
                    integer
                    disabled={disabled}
                    ariaLabel="默认选中项"
                    onCommit={(next) => update({ active: next })}
                  />
                </Row>
                <ToggleRow
                  label="启用搜索"
                  checked={draft.searchable === true}
                  disabled={disabled}
                  onChange={(value) => update({ searchable: value })}
                />
                <Row label="提示选择" disabled={disabled}>
                  <input
                    value={typeof draft.placeholder === "string" ? draft.placeholder : ""}
                    placeholder="请选择…"
                    disabled={disabled}
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ placeholder: event.target.value })}
                  />
                </Row>
                <Row label="空数据提示" disabled={disabled}>
                  <input
                    value={typeof draft.emptyTip === "string" ? draft.emptyTip : ""}
                    placeholder="暂无数据"
                    disabled={disabled}
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ emptyTip: event.target.value })}
                  />
                </Row>
              </>
            )}
            {(draft.kind === "slider") && (
              <>
                <Row label="默认值" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-slider-number"
                    value={draft.number}
                    min={draft.min}
                    max={draft.max}
                    step={draft.step}
                    disabled={disabled}
                    ariaLabel="默认值"
                    onCommit={(next) => update({ number: next })}
                  />
                </Row>
                <Row label="最小值" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-slider-min"
                    value={draft.min}
                    min={-100000}
                    max={draft.max}
                    step={1}
                    disabled={disabled}
                    ariaLabel="最小值"
                    onCommit={(next) => update({ min: next })}
                  />
                </Row>
                <Row label="最大值" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-slider-max"
                    value={draft.max}
                    min={-100000}
                    max={100000}
                    step={1}
                    disabled={disabled}
                    ariaLabel="最大值"
                    onCommit={(next) => update({ max: next })}
                  />
                </Row>
                <Row label="步长" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-slider-step"
                    value={draft.step}
                    min={0.01}
                    max={1000}
                    step="any"
                    disabled={disabled}
                    ariaLabel="步长"
                    onCommit={(next) => update({ step: next })}
                  />
                </Row>
              </>
            )}
          </div>
        </InspectorSection>
      )
    }

    if (id === "options" && draft.kind === "dropdown") {
      return (
        <InspectorSection
          key="options"
          title="选项设置"
          open={isOpen("options")}
          onOpenChange={(open) => setOpen("options", open)}
          onReset={() => update({ items: structuredClone(defaults.items) })}
        >
          <div className="panel-body">
            <Row label="选项值" disabled={disabled}>
              <Textarea
                rows={4}
                value={draft.items.map((item) => item.label).join("\n")}
                disabled={disabled}
                className="min-h-16 text-xs"
                onChange={(event) =>
                  update({
                    items: event.target.value.split(/\r?\n/).filter((line) => line.trim()).slice(0, 128)
                      .map((line) => ({ label: line.trim() })),
                  })
                }
              />
            </Row>
          </div>
        </InspectorSection>
      )
    }

    if (id === "basic-text") {
      return (
        <InspectorSection
          key="basic-text"
          title="基本设置"
          open={isOpen("basic")}
          onOpenChange={(open) => setOpen("basic", open)}
          onReset={() =>
            update({
              label: defaults.label,
              align: defaults.align,
              padding: defaults.padding,
              checked: defaults.checked,
            })
          }
        >
          <div className="panel-body">
            <Row label="文本" disabled={disabled}>
              <input
                value={draft.label}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                onChange={(event) => update({ label: event.target.value })}
              />
            </Row>
            <Row label="文本排列" disabled={disabled}>
              <ToggleRowInline
                options={[["left", "左对齐"], ["center", "水平居中"], ["right", "右对齐"]] as const}
                value={typeof draft.align === "string" ? draft.align : "center"}
                disabled={disabled}
                onChange={(value) => update({ align: value as ControlState["align"] })}
              />
            </Row>
            <Row label="内边距" disabled={disabled}>
              <ValidatedNumberInput
                id="ctl-padding"
                value={typeof draft.padding === "number" ? draft.padding : 0}
                min={0}
                max={100}
                step={1}
                suffix="px"
                disabled={disabled}
                ariaLabel="内边距"
                onCommit={(next) => update({ padding: next })}
              />
            </Row>
            <ToggleRow
              label="默认选中"
              checked={draft.checked === true}
              disabled={disabled}
              onChange={(value) => update({ checked: value })}
            />
          </div>
        </InspectorSection>
      )
    }

    if (id === "style") {
      const styleField = draft.kind === "dropdown" ? "selectStyle" as const : "boxStyle" as const
      const style = draft[styleField]
      return (
        <InspectorSection
          key="style"
          title="样式设置"
          open={isOpen("style")}
          onOpenChange={(open) => setOpen("style", open)}
          onReset={() => {
            const next: ControlState = {
              ...draft,
              [styleField]: structuredClone(defaults[styleField]),
              background: defaults.background,
            }
            setDraft(next)
            onUpdateLayer(layer.id, {
              borderColor: null,
              borderWidth: 0,
              borderRadius: 0,
              control: next,
            })
          }}
        >
          <div className="panel-body">
            <StyleFields style={style} disabled={disabled} withAlign onChange={(patch) => updateStyle(styleField, patch)} />
            <Row label="外发光颜色" disabled={disabled}>
              <input
                value={typeof style?.glowColor === "string" ? style.glowColor : ""}
                placeholder="transparent"
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                onChange={(event) => updateStyle(styleField, { glowColor: event.target.value })}
              />
            </Row>
            <Row label="边框颜色" disabled={disabled}>
              <input
                value={layer.borderColor ?? ""}
                placeholder="#2e3a4b"
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                onChange={(event) =>
                  onUpdateLayer(layer.id, { borderColor: event.target.value || null, borderWidth: layer.borderWidth && layer.borderWidth > 0 ? layer.borderWidth : 1 })
                }
              />
            </Row>
            <Row label="边框宽度" disabled={disabled}>
              <ValidatedNumberInput
                id="ctl-border-width"
                value={layer.borderWidth ?? 0}
                min={0}
                max={24}
                step={0.5}
                suffix="px"
                disabled={disabled}
                ariaLabel="边框宽度"
                onCommit={(borderWidth) => onUpdateLayer(layer.id, { borderWidth })}
              />
            </Row>
            <Row label="圆角半径" disabled={disabled}>
              <ValidatedNumberInput
                id="ctl-border-radius"
                value={layer.borderRadius ?? 0}
                min={0}
                max={200}
                step={1}
                integer
                suffix="px"
                disabled={disabled}
                ariaLabel="圆角半径"
                onCommit={(borderRadius) => onUpdateLayer(layer.id, { borderRadius })}
              />
            </Row>
            <Row label="边框样式" disabled>
              <div className="flex min-w-0 flex-1 items-center gap-1 opacity-50">
                {(["solid", "dashed", "dotted", "none"] as const).map((style, index) => (
                  <span
                    key={style}
                    className={[
                      "h-6 flex-1 text-center text-[11px] leading-6",
                      index === 0 ? "border border-input text-foreground" : "text-muted-foreground",
                    ].join(" ")}
                  >
                    {{ solid: "实线", dashed: "虚线", dotted: "点状线", none: "无边框" }[style]}
                  </span>
                ))}
              </div>
            </Row>
            <Row label="背景颜色" disabled={disabled}>
              <input
                value={draft.background}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                onChange={(event) => update({ background: event.target.value })}
              />
            </Row>
          </div>
        </InspectorSection>
      )
    }

    if (id === "fonts" && draft.kind === "dropdown") {
      return (
        <InspectorSection
          key="fonts"
          title="字体设置"
          open={isOpen("fonts")}
          onOpenChange={(open) => setOpen("fonts", open)}
          onReset={() =>
            update({
              selectStyle: structuredClone(defaults.selectStyle),
              dropdownStyle: structuredClone(defaults.dropdownStyle),
              activeStyle: structuredClone(defaults.activeStyle),
            })
          }
        >
          <div className="panel-body">
            <FontRow label="选择框字体" style={draft.selectStyle} disabled={disabled} onChange={(patch) => updateStyle("selectStyle", patch)} />
            <FontRow label="下拉框字体" style={draft.dropdownStyle} disabled={disabled} onChange={(patch) => updateStyle("dropdownStyle", patch)} />
            <FontRow label="下拉框选中字体" style={draft.activeStyle} disabled={disabled} onChange={(patch) => updateStyle("activeStyle", patch)} />
            <Row label="文字间隔" disabled={disabled}>
              <ValidatedNumberInput
                id="ctl-font-spacing"
                value={typeof draft.selectStyle?.padding === "number" ? draft.selectStyle.padding : 0}
                min={0}
                max={100}
                step={1}
                suffix="px"
                disabled={disabled}
                ariaLabel="文字间隔"
                onCommit={(next) => updateStyle("selectStyle", { padding: next })}
              />
            </Row>
          </div>
        </InspectorSection>
      )
    }

    if (id === "select-styles" && draft.kind === "dropdown") {
      const tabs = ["基础设置", "选择框样式", "下拉框样式"] as const
      const tab = typeof openSections.selectTab === "number" ? openSections.selectTab : 0
      const setTab = (next: number) => setOpenSections((p) => ({ ...p, selectTab: next }))
      const styleOf = tab === 1 ? draft.selectStyle : tab === 2 ? draft.dropdownStyle : draft.selectStyle
      const styleField = tab === 2 ? "dropdownStyle" as const : "selectStyle" as const
      return (
        <InspectorSection
          key="select-styles"
          title="选项设置"
          open={isOpen("select-styles")}
          onOpenChange={(open) => setOpen("select-styles", open)}
          onReset={() =>
            update({
              selectStyle: structuredClone(defaults.selectStyle),
              dropdownStyle: structuredClone(defaults.dropdownStyle),
            })
          }
        >
          <div className="panel-body">
            <div className="flex items-center gap-1">
              {tabs.map((item, index) => (
                <button
                  key={item}
                  type="button"
                  className={[
                    "px-2 py-1 text-xs transition-colors",
                    index === tab
                      ? "font-medium text-primary after:block after:h-0.5 after:rounded-full after:bg-primary"
                      : "text-muted-foreground hover:text-foreground",
                  ].join(" ")}
                  onClick={() => setTab(index)}
                >
                  {item}
                </button>
              ))}
            </div>
            <Row label="选择框背景颜色" disabled={disabled}>
              <input
                value={typeof styleOf?.bgColor === "string" ? styleOf.bgColor : draft.background}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                onChange={(event) => updateStyle(styleField, { bgColor: event.target.value })}
              />
            </Row>
            <Row label="选择框线条颜色" disabled={disabled}>
              <input
                value={typeof styleOf?.lineColor === "string" ? styleOf.lineColor : "#545556"}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                onChange={(event) => updateStyle(styleField, { lineColor: event.target.value })}
              />
            </Row>
            <Row label="选择框线条宽度" disabled={disabled}>
              <ValidatedNumberInput
                id="ctl-select-line-width"
                value={typeof styleOf?.lineWidth === "number" ? styleOf.lineWidth : 1}
                min={0}
                max={20}
                step={0.5}
                suffix="px"
                disabled={disabled}
                ariaLabel="选择框线条宽度"
                onCommit={(next) => updateStyle(styleField, { lineWidth: next })}
              />
            </Row>
            <Row label="选择框圆角半径" disabled={disabled}>
              <ValidatedNumberInput
                id="ctl-select-radius"
                value={typeof styleOf?.radius === "number" ? styleOf.radius : 0}
                min={0}
                max={100}
                step={1}
                integer
                suffix="px"
                disabled={disabled}
                ariaLabel="选择框圆角半径"
                onCommit={(next) => updateStyle(styleField, { radius: next })}
              />
            </Row>
            <Row label="选择框显示高度" disabled={disabled}>
              <ValidatedNumberInput
                id="ctl-select-height"
                value={typeof styleOf?.height === "number" ? styleOf.height : 46}
                min={20}
                max={400}
                step={1}
                suffix="px"
                disabled={disabled}
                ariaLabel="选择框显示高度"
                onCommit={(next) => updateStyle(styleField, { height: next })}
              />
            </Row>
          </div>
        </InspectorSection>
      )
    }

    if (id === "size-position") {
      if (isInsideFluid) return null
      return (
        <InspectorSection
          key="size-position"
          title="大小&位置"
          open={isOpen("size-position")}
          onOpenChange={(open) => setOpen("size-position", open)}
          onReset={() => {
            const defaultSize = defaultBoardLayerSize(layer)
            onUpdateLayer(layer.id, {
              center: [0, 0, 0],
              rotation: 0,
              ...(defaultSize ? { size: defaultSize } : {}),
            })
          }}
        >
          <div className="panel-body">
            <Row label="组件大小" disabled={sizeDisabled}>
              <span className="text-[11px] text-muted-foreground">
                {Math.round(layer.size[0] * boardPixelsPerUnit)} × {Math.round(layer.size[2] * boardPixelsPerUnit)} px
              </span>
            </Row>
            <Row label="宽度" disabled={sizeDisabled}>
              <ValidatedNumberInput
                id="ctl-size-w"
                value={Math.round(layer.size[0] * boardPixelsPerUnit)}
                min={1}
                max={1920}
                step={1}
                integer
                suffix="px"
                disabled={sizeDisabled}
                ariaLabel="组件宽度"
                onCommit={(px) => {
                  const size: Vector = [...layer.size]
                  size[0] = Math.max(0.01, px / boardPixelsPerUnit)
                  onUpdateLayer(layer.id, { size })
                }}
              />
            </Row>
            <Row label="高度" disabled={sizeDisabled}>
              <ValidatedNumberInput
                id="ctl-size-h"
                value={Math.round(layer.size[2] * boardPixelsPerUnit)}
                min={1}
                max={1080}
                step={1}
                integer
                suffix="px"
                disabled={sizeDisabled}
                ariaLabel="组件高度"
                onCommit={(px) => {
                  const size: Vector = [...layer.size]
                  size[2] = Math.max(0.01, px / boardPixelsPerUnit)
                  onUpdateLayer(layer.id, { size })
                }}
              />
            </Row>
            <Row label="组件位置" disabled={sizeDisabled}>
              <span className="text-[11px] text-muted-foreground">
                X {Math.round(layer.center[0] * boardPixelsPerUnit)} · Y {Math.round(layer.center[2] * boardPixelsPerUnit)} px
              </span>
            </Row>
            <Row label="组件旋转" disabled={sizeDisabled}>
              <ValidatedNumberInput
                id="ctl-rotation"
                value={layer.rotation ?? 0}
                min={-360}
                max={360}
                step={1}
                suffix="°"
                disabled={sizeDisabled}
                ariaLabel="组件旋转"
                onCommit={(rotation) => onUpdateLayer(layer.id, { rotation })}
              />
            </Row>
          </div>
        </InspectorSection>
      )
    }

    if (id === "responsive") {
      if (isInsideFluid) return null
      const respX = normalizeResponsiveX(layer.widgetConfig?.fluidWidthType)
      const respY = normalizeResponsiveY(layer.widgetConfig?.fluidHeightType)
      return (
        <InspectorSection
          key="responsive"
          title="响应式布局"
          open={isOpen("responsive")}
          onOpenChange={(open) => setOpen("responsive", open)}
          onReset={() =>
            onUpdateLayer(layer.id, {
              widgetConfig: { ...layer.widgetConfig, fluidWidthType: "left", fluidHeightType: "top" },
            })
          }
        >
          <div className="panel-body">
            <Row label="横向布局" disabled={disabled}>
              <Select
                value={respX}
                disabled={disabled}
                onValueChange={(val) =>
                  onUpdateLayer(layer.id, {
                    widgetConfig: {
                      ...layer.widgetConfig,
                      fluidWidthType: val as NonNullable<EditableLayer["widgetConfig"]>["fluidWidthType"],
                    },
                  })
                }
              >
                <SelectTrigger size="sm" aria-label="横向布局" className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectGroup>
                    {SHANHAIBI_RESPONSIVE_X_OPTIONS.map(([value, label]) => (
                      <SelectItem key={value} value={value} className="text-xs">{label}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Row>
            <Row label="纵向布局" disabled={disabled}>
              <Select
                value={respY}
                disabled={disabled}
                onValueChange={(val) =>
                  onUpdateLayer(layer.id, {
                    widgetConfig: {
                      ...layer.widgetConfig,
                      fluidHeightType: val as NonNullable<EditableLayer["widgetConfig"]>["fluidHeightType"],
                    },
                  })
                }
              >
                <SelectTrigger size="sm" aria-label="纵向布局" className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectGroup>
                    {SHANHAIBI_RESPONSIVE_Y_OPTIONS.map(([value, label]) => (
                      <SelectItem key={value} value={value} className="text-xs">{label}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </Row>
          </div>
        </InspectorSection>
      )
    }

    if (id === "cover") {
      return (
        <InspectorSection
          key="cover"
          title="组件封面"
          open={isOpen("cover")}
          onOpenChange={(open) => setOpen("cover", open)}
        >
          <div className="panel-body">
            <Row label="截图" tooltip={SHANHAIBI_TOOLTIPS.widgetCover} disabled={disabled}>
              <Button
                type="button"
                variant="outline"
                size="xs"
                disabled={disabled}
                className="h-6 rounded-[2px] px-2 text-xs"
                onClick={() => {
                  const canvas = document.querySelector("canvas")
                  if (canvas instanceof HTMLCanvasElement && canvas.width > 0) {
                    try {
                      void canvas.toDataURL("image/png")
                    } catch {
                      // 忽略跨域污染
                    }
                  }
                }}
              >
                截屏
              </Button>
            </Row>
          </div>
        </InspectorSection>
      )
    }

    return null
  }

  const sectionIds = sectionsFor(draft.kind)
  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      <div className="flex flex-col gap-0.5 border-b border-border bg-card px-2.5 py-2">
        <span className="truncate text-[13px] font-medium text-foreground">{draft.label}</span>
        <span className="truncate text-[11px] leading-4 text-muted-foreground">控件</span>
      </div>
      {sectionIds.map((id) => renderSection(id))}
    </div>
  )
}
