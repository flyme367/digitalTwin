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
  onCaptureCover?: (layerId: string) => void | Promise<unknown>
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
      onReset={() => onChange({ fontFamily: "", fontSize: 12, bold: false, italic: false })}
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
        ["italic", "I", "italic", "倾斜"],
      ] as const).map(([key, glyph, cls, name]) => (
        <button
          key={key}
          type="button"
          aria-label={`${label}${name}`}
          disabled={disabled}
          className={cnToggle(style?.[key] === true, cls)}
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
  idPrefix = "style",
  style,
  disabled,
  withAlign,
  onChange,
}: {
  idPrefix?: string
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
          id={`ctl-${idPrefix}-spacing`}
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
  if (kind === "dropdown") {
    return ["basic", "options", "select-styles", "fonts", "size-position", "responsive", "border", "background", "cover"]
  }
  if (kind === "button" || kind === "switch" || kind === "checkbox") {
    return ["basic", "basic-text", "style", "size-position", "responsive", "border", "background", "cover"]
  }
  if (
    kind === "list" ||
    kind === "tabs" ||
    kind === "menuHorizontal" ||
    kind === "menuVertical" ||
    kind === "timeline" ||
    kind === "tree" ||
    kind === "groupPanel"
  ) {
    return ["basic", "options", "style", "size-position", "responsive", "border", "background", "cover"]
  }
  return ["basic", "style", "size-position", "responsive", "border", "background", "cover"]
}

const VALID_CSS_COLOR_RE =
  /^(?:transparent|#[\da-f]{3,4}|#[\da-f]{6}(?:[\da-f]{2})?|rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+(?:\s*,\s*[\d.]+)?\s*\))$/i

export function ControlConfigPanel({ layer, disabled, onUpdateLayer, onCaptureCover }: Props) {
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
    if (patch.background !== undefined) {
      const trimmed = patch.background.trim()
      if (trimmed !== "" && !VALID_CSS_COLOR_RE.test(trimmed)) return
    }
    try {
      onUpdateLayer(layer.id, { control: { ...next, active: Math.max(0, next.active) } })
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
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={1}
                  disabled={disabled}
                  aria-label="不透明度滑块"
                  value={Math.round((layer.opacity ?? 1) * 100)}
                  onChange={(event) =>
                    onUpdateLayer(layer.id, {
                      opacity: Math.max(0, Math.min(1, Number(event.target.value) / 100)),
                    })
                  }
                  className="h-1.5 min-w-0 flex-1 accent-primary"
                />
                <ValidatedNumberInput
                  id="ctl-layer-opacity"
                  value={Math.round((layer.opacity ?? 1) * 100)}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  suffix="%"
                  disabled={disabled}
                  ariaLabel="不透明度"
                  onCommit={(next) =>
                    onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, next / 100)) })
                  }
                />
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
            {(draft.kind === "slider" || draft.kind === "progress" || draft.kind === "timeProgress") && (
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
                    onCommit={(next) =>
                      update({
                        min: next,
                        max: Math.max(next, draft.max),
                        number: Math.max(next, draft.number),
                      })
                    }
                  />
                </Row>
                <Row label="最大值" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-slider-max"
                    value={draft.max}
                    min={draft.min}
                    max={1000000}
                    step={1}
                    disabled={disabled}
                    ariaLabel="最大值"
                    onCommit={(next) => {
                      const safeMax = Math.max(draft.min, next)
                      update({ max: safeMax, number: Math.min(safeMax, draft.number) })
                    }}
                  />
                </Row>
                <Row label="步长" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-slider-step"
                    value={draft.step}
                    min={0.01}
                    max={10000}
                    step="any"
                    disabled={disabled}
                    ariaLabel="步长"
                    onCommit={(next) => update({ step: next })}
                  />
                </Row>
                {draft.kind === "timeProgress" && (
                  <ToggleRow
                    label="自动播放"
                    checked={draft.checked === true}
                    disabled={disabled}
                    onChange={(value) => update({ checked: value })}
                  />
                )}
              </>
            )}
            {draft.kind === "colorPicker" && (
              <Row label="默认色值" disabled={disabled}>
                <input
                  value={draft.value}
                  placeholder="#4b9eff"
                  disabled={disabled}
                  aria-label="默认色值"
                  className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                  onChange={(event) => update({ value: event.target.value })}
                />
              </Row>
            )}
            {draft.kind === "shape" && (
              <Row label="图形类型" disabled={disabled}>
                <ToggleRowInline
                  options={[["circle", "圆"], ["rect", "矩形"], ["diamond", "菱形"], ["triangle", "三角"], ["line", "线"]] as const}
                  value={draft.value || "circle"}
                  disabled={disabled}
                  onChange={(value) => update({ value })}
                />
              </Row>
            )}
            {(draft.kind === "input" || draft.kind === "search") && (
              <>
                <Row label="默认内容" disabled={disabled}>
                  <input
                    value={draft.value}
                    disabled={disabled}
                    aria-label="默认内容"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ value: event.target.value })}
                  />
                </Row>
                <Row label="占位提示" disabled={disabled}>
                  <input
                    value={draft.label}
                    disabled={disabled}
                    aria-label="占位提示"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ label: event.target.value })}
                  />
                </Row>
              </>
            )}
            {draft.kind === "clock" && (
              <>
                <Row label="时间格式" disabled={disabled}>
                  <input
                    value={draft.timeFormat ?? "HH:mm:ss"}
                    placeholder="YYYY-MM-DD HH:mm:ss"
                    disabled={disabled}
                    aria-label="时间格式"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ timeFormat: event.target.value })}
                  />
                </Row>
                <Row label="时区" disabled={disabled}>
                  <input
                    value={draft.timezone ?? ""}
                    placeholder="如 Asia/Shanghai"
                    disabled={disabled}
                    aria-label="时区"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ timezone: event.target.value })}
                  />
                </Row>
              </>
            )}
            {draft.kind === "timer" && (
              <>
                <ToggleRow
                  label="倒计时模式"
                  checked={draft.countdown === true}
                  disabled={disabled}
                  onChange={(value) => update({ countdown: value, startAt: Date.now() })}
                />
                {draft.countdown && (
                  <Row label="倒计时秒数" disabled={disabled}>
                    <ValidatedNumberInput
                      id="ctl-timer-duration"
                      value={draft.durationSec ?? 60}
                      min={1}
                      max={86400}
                      step={1}
                      integer
                      suffix="s"
                      disabled={disabled}
                      ariaLabel="倒计时秒数"
                      onCommit={(next) => update({ durationSec: next, startAt: Date.now() })}
                    />
                  </Row>
                )}
                <Row label="显示单位" disabled={disabled}>
                  <ToggleRowInline
                    options={[["hms", "时分秒"], ["minutes", "分秒"], ["seconds", "秒"]] as const}
                    value={draft.timerUnit ?? "hms"}
                    disabled={disabled}
                    onChange={(value) => update({ timerUnit: value as ControlState["timerUnit"] })}
                  />
                </Row>
              </>
            )}
            {draft.kind === "calendar" && (
              <>
                <Row label="年份" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-cal-year"
                    value={draft.calendarYear ?? new Date().getFullYear()}
                    min={1970}
                    max={2100}
                    step={1}
                    integer
                    disabled={disabled}
                    ariaLabel="日历年份"
                    onCommit={(next) => update({ calendarYear: next })}
                  />
                </Row>
                <Row label="月份" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-cal-month"
                    value={draft.calendarMonth ?? new Date().getMonth() + 1}
                    min={1}
                    max={12}
                    step={1}
                    integer
                    disabled={disabled}
                    ariaLabel="日历月份"
                    onCommit={(next) => update({ calendarMonth: next })}
                  />
                </Row>
              </>
            )}
            {(draft.kind === "timePicker" || draft.kind === "timeRange") && (
              <Row label="选择模式" disabled={disabled}>
                <ToggleRowInline
                  options={[["time", "时间"], ["date", "日期"], ["datetime", "日期时间"], ["month", "月份"]] as const}
                  value={draft.timePickerMode ?? "time"}
                  disabled={disabled}
                  onChange={(value) => update({ timePickerMode: value as ControlState["timePickerMode"] })}
                />
              </Row>
            )}
            {draft.kind === "upload" && (
              <>
                <Row label="上传地址" disabled={disabled}>
                  <input
                    value={draft.url}
                    placeholder="https://..."
                    disabled={disabled}
                    aria-label="上传地址"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ url: event.target.value })}
                  />
                </Row>
                <Row label="允许格式" disabled={disabled}>
                  <input
                    value={draft.accept}
                    placeholder=".png,.jpg,.pdf"
                    disabled={disabled}
                    aria-label="允许格式"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ accept: event.target.value })}
                  />
                </Row>
                <Row label="字段名" disabled={disabled}>
                  <input
                    value={draft.uploadFieldName ?? "files"}
                    disabled={disabled}
                    aria-label="上传字段名"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ uploadFieldName: event.target.value })}
                  />
                </Row>
                <Row label="单文件上限" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-upload-maxsize"
                    value={draft.maxSizeMb ?? 0}
                    min={0}
                    max={2048}
                    step={1}
                    suffix="MB"
                    disabled={disabled}
                    ariaLabel="单文件上限"
                    onCommit={(next) => update({ maxSizeMb: next })}
                  />
                </Row>
                <ToggleRow
                  label="支持多选"
                  checked={draft.multiple === true}
                  disabled={disabled}
                  onChange={(value) => update({ multiple: value })}
                />
              </>
            )}
            {draft.kind === "dialog" && (
              <>
                <Row label="弹窗标题" disabled={disabled}>
                  <input
                    value={draft.label}
                    disabled={disabled}
                    aria-label="弹窗标题"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ label: event.target.value })}
                  />
                </Row>
                <Row label="弹窗内容" disabled={disabled}>
                  <input
                    value={draft.value}
                    disabled={disabled}
                    aria-label="弹窗内容"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ value: event.target.value })}
                  />
                </Row>
                <ToggleRow
                  label="显示弹窗"
                  checked={draft.visible !== false}
                  disabled={disabled}
                  onChange={(value) => update({ visible: value })}
                />
              </>
            )}
            {draft.kind === "iframe" && (
              <Row label="网页链接" disabled={disabled}>
                <input
                  value={draft.url}
                  placeholder="https://..."
                  disabled={disabled}
                  aria-label="网页链接"
                  className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                  onChange={(event) => update({ url: event.target.value })}
                />
              </Row>
            )}
            {draft.kind === "weather" && (
              <>
                <Row label="城市/标题" disabled={disabled}>
                  <input
                    value={draft.label}
                    disabled={disabled}
                    aria-label="天气城市"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ label: event.target.value })}
                  />
                </Row>
                <Row label="温度值" disabled={disabled}>
                  <input
                    value={draft.value}
                    disabled={disabled}
                    aria-label="温度值"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ value: event.target.value })}
                  />
                </Row>
                <Row label="单位" disabled={disabled}>
                  <input
                    value={draft.unit}
                    disabled={disabled}
                    aria-label="温度单位"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ unit: event.target.value })}
                  />
                </Row>
              </>
            )}
          </div>
        </InspectorSection>
      )
    }

    if (id === "options") {
      return (
        <InspectorSection
          key="options"
          title={draft.kind === "tree" ? "树节点设置" : "选项设置"}
          open={isOpen("options")}
          onOpenChange={(open) => setOpen("options", open)}
          onReset={() => update({ items: structuredClone(defaults.items) })}
        >
          <div className="panel-body">
            <Row label={draft.kind === "tree" ? "节点列表" : "选项值"} disabled={disabled}>
              <Textarea
                rows={4}
                aria-label={draft.kind === "tree" ? "节点列表" : "选项值"}
                value={draft.items
                  .map((item) =>
                    draft.kind === "tree" && (item.depth ?? 0) > 0
                      ? `${">".repeat(item.depth ?? 0)} ${item.label}`
                      : item.label,
                  )
                  .join("\n")}
                disabled={disabled}
                className="min-h-16 text-xs"
                onChange={(event) =>
                  update({
                    items: event.target.value
                      .split(/\r?\n/)
                      .filter((line) => line.trim())
                      .slice(0, 128)
                      .map((raw) => {
                        if (draft.kind === "tree") {
                          const match = /^(>+)\s*(.*)$/.exec(raw.trim())
                          if (match) {
                            return { label: match[2]!.trim() || raw.trim(), depth: Math.min(8, match[1]!.length) }
                          }
                          return { label: raw.trim(), depth: 0 }
                        }
                        return { label: raw.trim() }
                      }),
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
          title="文本与状态"
          open={isOpen("basic-text")}
          onOpenChange={(open) => setOpen("basic-text", open)}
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
            <StyleFields idPrefix={styleField} style={style} disabled={disabled} withAlign onChange={(patch) => updateStyle(styleField, patch)} />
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
            <Row label="边框样式" disabled={disabled}>
              <ToggleRowInline
                options={[["solid", "实线"], ["dashed", "虚线"], ["dotted", "点状线"], ["none", "无边框"]] as const}
                value={typeof style?.lineStyle === "string" ? style.lineStyle : (draft.borderStyle ?? "solid")}
                disabled={disabled}
                onChange={(val) => {
                  const nextStyle = val as NonNullable<ControlState["borderStyle"]>
                  update({
                    borderStyle: nextStyle,
                    [styleField]: { ...draft[styleField], lineStyle: nextStyle },
                  } as Partial<ControlState>)
                }}
              />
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
      const styleField = tab === 2 ? ("dropdownStyle" as const) : ("selectStyle" as const)
      const styleOf = tab === 2 ? draft.dropdownStyle : draft.selectStyle
      const prefixLabel = tab === 2 ? "下拉框" : "选择框"
      return (
        <InspectorSection
          key="select-styles"
          title="选择框样式"
          open={isOpen("select-styles")}
          onOpenChange={(open) => setOpen("select-styles", open)}
          onReset={() =>
            update({
              selectStyle: structuredClone(defaults.selectStyle),
              dropdownStyle: structuredClone(defaults.dropdownStyle),
              collapseOnSelect: defaults.collapseOnSelect,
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
            {tab === 0 ? (
              <>
                <ToggleRow
                  label="选中后收起"
                  checked={draft.collapseOnSelect !== false}
                  disabled={disabled}
                  onChange={(value) => update({ collapseOnSelect: value })}
                />
                <Row label="显示条数" disabled={disabled}>
                  <ValidatedNumberInput
                    id="ctl-dropdown-visible-count"
                    value={typeof draft.dropdownStyle?.count === "number" ? draft.dropdownStyle.count : 5}
                    min={1}
                    max={50}
                    step={1}
                    integer
                    disabled={disabled}
                    ariaLabel="显示条数"
                    onCommit={(next) => updateStyle("dropdownStyle", { count: next })}
                  />
                </Row>
                <Row label="固定显示值" disabled={disabled}>
                  <input
                    value={typeof draft.fixedValue === "string" ? draft.fixedValue : ""}
                    placeholder="留空则显示选中项"
                    disabled={disabled}
                    aria-label="固定显示值"
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => update({ fixedValue: event.target.value })}
                  />
                </Row>
              </>
            ) : (
              <>
                <Row label={`${prefixLabel}背景颜色`} disabled={disabled}>
                  <input
                    value={typeof styleOf?.bgColor === "string" ? styleOf.bgColor : draft.background}
                    disabled={disabled}
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => updateStyle(styleField, { bgColor: event.target.value })}
                  />
                </Row>
                <Row label={`${prefixLabel}线条颜色`} disabled={disabled}>
                  <input
                    value={typeof styleOf?.lineColor === "string" ? styleOf.lineColor : "#545556"}
                    disabled={disabled}
                    className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                    onChange={(event) => updateStyle(styleField, { lineColor: event.target.value })}
                  />
                </Row>
                <Row label={`${prefixLabel}线条宽度`} disabled={disabled}>
                  <ValidatedNumberInput
                    id={`ctl-${styleField}-line-width`}
                    value={typeof styleOf?.lineWidth === "number" ? styleOf.lineWidth : 1}
                    min={0}
                    max={20}
                    step={0.5}
                    suffix="px"
                    disabled={disabled}
                    ariaLabel={`${prefixLabel}线条宽度`}
                    onCommit={(next) => updateStyle(styleField, { lineWidth: next })}
                  />
                </Row>
                <Row label={`${prefixLabel}圆角半径`} disabled={disabled}>
                  <ValidatedNumberInput
                    id={`ctl-${styleField}-radius`}
                    value={typeof styleOf?.radius === "number" ? styleOf.radius : 0}
                    min={0}
                    max={100}
                    step={1}
                    integer
                    suffix="px"
                    disabled={disabled}
                    ariaLabel={`${prefixLabel}圆角半径`}
                    onCommit={(next) => updateStyle(styleField, { radius: next })}
                  />
                </Row>
                <Row label={`${prefixLabel}显示高度`} disabled={disabled}>
                  <ValidatedNumberInput
                    id={`ctl-${styleField}-height`}
                    value={typeof styleOf?.height === "number" ? styleOf.height : 46}
                    min={20}
                    max={400}
                    step={1}
                    suffix="px"
                    disabled={disabled}
                    ariaLabel={`${prefixLabel}显示高度`}
                    onCommit={(next) => updateStyle(styleField, { height: next })}
                  />
                </Row>
              </>
            )}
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
            <Row label="位置 X / Y" disabled={sizeDisabled}>
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <ValidatedNumberInput
                  id="ctl-pos-x"
                  value={Math.round(layer.center[0] * boardPixelsPerUnit)}
                  min={-4000}
                  max={4000}
                  step={1}
                  integer
                  suffix="X"
                  disabled={sizeDisabled}
                  ariaLabel="组件水平位置"
                  onCommit={(px) => {
                    const center: Vector = [...layer.center]
                    center[0] = px / boardPixelsPerUnit
                    onUpdateLayer(layer.id, { center })
                  }}
                />
                <ValidatedNumberInput
                  id="ctl-pos-y"
                  value={Math.round(layer.center[2] * boardPixelsPerUnit)}
                  min={-4000}
                  max={4000}
                  step={1}
                  integer
                  suffix="Y"
                  disabled={sizeDisabled}
                  ariaLabel="组件垂直位置"
                  onCommit={(px) => {
                    const center: Vector = [...layer.center]
                    center[2] = px / boardPixelsPerUnit
                    onUpdateLayer(layer.id, { center })
                  }}
                />
              </div>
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

    if (id === "border") {
      return (
        <InspectorSection
          key="border"
          title="边框设置"
          open={isOpen("border")}
          onOpenChange={(open) => setOpen("border", open)}
          onReset={() =>
            onUpdateLayer(layer.id, {
              borderColor: null,
              borderWidth: 0,
              borderRadius: 0,
              control: { ...draft, borderStyle: "solid" },
            })
          }
        >
          <div className="panel-body">
            <Row label="边框颜色" disabled={disabled}>
              <input
                value={layer.borderColor ?? ""}
                placeholder="#2e3a4b"
                disabled={disabled}
                aria-label="外边框颜色"
                className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                onChange={(event) =>
                  onUpdateLayer(layer.id, {
                    borderColor: event.target.value || null,
                    borderWidth: layer.borderWidth && layer.borderWidth > 0 ? layer.borderWidth : 1,
                  })
                }
              />
            </Row>
            <Row label="边框宽度" disabled={disabled}>
              <ValidatedNumberInput
                id="ctl-sec-border-width"
                value={layer.borderWidth ?? 0}
                min={0}
                max={24}
                step={0.5}
                suffix="px"
                disabled={disabled}
                ariaLabel="外边框宽度"
                onCommit={(borderWidth) => onUpdateLayer(layer.id, { borderWidth })}
              />
            </Row>
            <Row label="圆角半径" disabled={disabled}>
              <ValidatedNumberInput
                id="ctl-sec-border-radius"
                value={layer.borderRadius ?? 0}
                min={0}
                max={200}
                step={1}
                integer
                suffix="px"
                disabled={disabled}
                ariaLabel="外边框圆角"
                onCommit={(borderRadius) => onUpdateLayer(layer.id, { borderRadius })}
              />
            </Row>
            <Row label="边框样式" disabled={disabled}>
              <ToggleRowInline
                options={[["solid", "实线"], ["dashed", "虚线"], ["dotted", "点状线"], ["none", "无边框"]] as const}
                value={draft.borderStyle ?? "solid"}
                disabled={disabled}
                onChange={(val) => update({ borderStyle: val as ControlState["borderStyle"] })}
              />
            </Row>
          </div>
        </InspectorSection>
      )
    }

    if (id === "background") {
      return (
        <InspectorSection
          key="background"
          title="背景设置"
          open={isOpen("background")}
          onOpenChange={(open) => setOpen("background", open)}
          onReset={() => {
            update({ background: defaults.background })
            onUpdateLayer(layer.id, { panelBackground: undefined })
          }}
        >
          <div className="panel-body">
            <Row label="背景颜色" disabled={disabled}>
              <input
                value={draft.background}
                placeholder="#14283de6"
                disabled={disabled}
                aria-label="组件背景颜色"
                className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                onChange={(event) => update({ background: event.target.value })}
              />
            </Row>
            <Row label="背景模糊" disabled={disabled}>
              <ValidatedNumberInput
                id="ctl-bg-blur"
                value={layer.widgetConfig?.backdropBlurPx ?? 0}
                min={0}
                max={64}
                step={1}
                integer
                suffix="px"
                disabled={disabled}
                ariaLabel="背景模糊"
                onCommit={(backdropBlurPx) =>
                  onUpdateLayer(layer.id, {
                    widgetConfig: { ...layer.widgetConfig, backdropBlurPx },
                  })
                }
              />
            </Row>
          </div>
        </InspectorSection>
      )
    }

    if (id === "cover") {
      const coverUrl = layer.widgetConfig?.coverDataUrl ?? layer.coverDataUrl ?? ""
      return (
        <InspectorSection
          key="cover"
          title="组件封面"
          open={isOpen("cover")}
          onOpenChange={(open) => setOpen("cover", open)}
        >
          <div className="panel-body">
            <Row label="截图" tooltip={SHANHAIBI_TOOLTIPS.widgetCover} disabled={disabled}>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={disabled}
                  className="h-6 rounded-[2px] px-2 text-xs"
                  onClick={() => {
                    if (onCaptureCover) {
                      void onCaptureCover(layer.id)
                      return
                    }
                    const canvas = document.querySelector("canvas")
                    if (canvas instanceof HTMLCanvasElement && canvas.width > 0) {
                      try {
                        const dataUrl = canvas.toDataURL("image/png")
                        if (dataUrl) {
                          onUpdateLayer(layer.id, {
                            coverDataUrl: dataUrl,
                            widgetConfig: { ...layer.widgetConfig, coverDataUrl: dataUrl },
                          })
                        }
                      } catch {
                        // 忽略跨域污染
                      }
                    }
                  }}
                >
                  截屏
                </Button>
                {coverUrl && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={disabled}
                    className="h-6 rounded-[2px] px-1.5 text-[11px] text-muted-foreground"
                    onClick={() =>
                      onUpdateLayer(layer.id, {
                        coverDataUrl: undefined,
                        widgetConfig: { ...layer.widgetConfig, coverDataUrl: undefined },
                      })
                    }
                  >
                    清除
                  </Button>
                )}
              </div>
            </Row>
            {coverUrl && (
              <div className="mt-1 overflow-hidden rounded-[2px] border border-border/60 bg-muted/20">
                <img src={coverUrl} alt="组件封面预览" className="h-20 w-full object-contain" />
              </div>
            )}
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
