import { useState } from "react"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { InspectorSection, PanelOptionRow, SHANHAIBI_TOOLTIPS, ValidatedNumberInput } from "./primitives"
import {
  SHANHAIBI_RESPONSIVE_X_OPTIONS,
  SHANHAIBI_RESPONSIVE_Y_OPTIONS,
  normalizeResponsiveX,
  normalizeResponsiveY,
  useIsInsideFluidContainer,
} from "@/lib/boardResponsiveLayout"
import { textDefaults, textPresetForLayer, type TextWord } from "@/text/catalog"
import { boardPixelsPerUnit } from "@/lib/boardGeometry"
import { defaultBoardLayerSize } from "@/lib/presetDefaults"
import type { EditableLayer, WidgetConfig } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"

/**
 * 山海鲸式文本组件配置面板（基础单行文本实测，2026-11-28）：
 * 基本设置（文本/文本排列/文字过长策略）→ 字体设置（样式|发光|投影 三页签）→
 * 展示设置（播放动画/动画类型/缓动方式/动画延迟时长/单个动画持续时长/循环播放动画）→ 标准尾部。
 * 全局复用类：panel-body / panel-row / panel-label / panel-subgroup（index.css token）。
 */

type Props = {
  layer: EditableLayer
  disabled: boolean
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  defaultOpenSections?: Record<string, boolean>
}

function cells(line: string) {
  return line.split(line.includes("\t") ? "\t" : ",").map((cell) => cell.trim())
}

const ALIGN_OPTIONS = [
  ["left", "左对齐"],
  ["center", "水平居中"],
  ["right", "右对齐"],
] as const

const OVERFLOW_OPTIONS = [
  ["truncate", "截断"],
  ["break", "换行"],
  ["ellipsis", "省略号"],
] as const

function ToggleInline({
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
            disabled ? "opacity-50" : "",
          ].join(" ")}
          onClick={() => onChange(optionValue)}
        >
          {optionLabel}
        </button>
      ))}
    </div>
  )
}

export function TextConfigPanel({ layer, disabled, onUpdateLayer, defaultOpenSections }: Props) {
  const isInsideFluid = useIsInsideFluidContainer()
  const preset = textPresetForLayer(layer)!
  const defaults = textDefaults(preset)
  const initial = { ...defaults, ...layer.widgetConfig }
  const configSyncKey = `${layer.id}:${JSON.stringify(layer.widgetConfig ?? null)}`
  const [syncedKey, setSyncedKey] = useState(configSyncKey)
  const [draft, setDraft] = useState<WidgetConfig>(() => structuredClone(initial))
  const [columns, setColumns] = useState(() => (initial.textColumns ?? []).join("\t"))
  const [rows, setRows] = useState(() => (initial.textRows ?? []).map((row) => row.join("\t")).join("\n"))
  const [words, setWords] = useState(() => (initial.textWords ?? []).map((word) => `${word.label}\t${word.weight}`).join("\n"))
  const [error, setError] = useState("")
  if (syncedKey !== configSyncKey) {
    setSyncedKey(configSyncKey)
    setDraft(structuredClone(initial))
    setColumns((initial.textColumns ?? []).join("\t"))
    setRows((initial.textRows ?? []).map((row) => row.join("\t")).join("\n"))
    setWords((initial.textWords ?? []).map((word) => `${word.label}\t${word.weight}`).join("\n"))
    setError("")
  }
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(
    () =>
      defaultOpenSections ?? {
        basic: true,
        fonts: true,
        animation: false,
        "size-position": false,
      },
  )
  const [fontsTab, setFontsTab] = useState(0)
  const table = ["table", "tableIndex", "report"].includes(preset.kind)
  const single = preset.kind === "single" || preset.kind === "multiline"

  const isOpen = (id: string) => openSections[id] ?? false
  const setOpen = (id: string, open: boolean) =>
    setOpenSections((previous) => ({ ...previous, [id]: open }))

  const commit = (patch: WidgetConfig) => {
    setDraft((current) => ({ ...current, ...patch }))
    onUpdateLayer(layer.id, { widgetConfig: { ...initial, ...draft, ...patch } })
  }

  const commitTable = () => {
    try {
      const headings = cells(columns)
      const data = rows.split(/\r?\n/).map(cells)
      if (!headings.length || headings.every((heading) => !heading)) throw new Error("请至少填写一个表头。")
      if (headings.length > 32 || data.length > 128 || data.some((row) => row.length > 32)) throw new Error("表格最多支持 32 列、128 行。")
      commit({ textColumns: headings, textRows: data })
      setError("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "表格配置无效。")
    }
  }

  const commitWords = () => {
    try {
      const parsed: TextWord[] = words.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
        const separator = Math.max(line.lastIndexOf("\t"), line.lastIndexOf(","))
        const label = line.slice(0, separator).trim()
        const weight = Number(line.slice(separator + 1).trim())
        if (separator < 1 || !label || !Number.isFinite(weight)) throw new Error("词云每行请填写：词条, 非负权重。")
        return { label, weight }
      })
      commit({ textWords: parsed })
      setError("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "词云配置无效。")
    }
  }

  const disabledStyle = disabled
  const font = draft
  const fontPatch = (patch: Partial<WidgetConfig>) => commit(patch)

  const renderSection = (id: string) => {
    if (id === "basic") {
      return (
        <InspectorSection
          key="basic"
          title="基本设置"
          open={isOpen("basic")}
          onOpenChange={(open) => setOpen("basic", open)}
          onReset={() => {
            const patch: WidgetConfig = {
              mouseThrough: defaults.mouseThrough,
              content: defaults.content,
              title: defaults.title,
              value: defaults.value,
              unit: defaults.unit,
              textColumns: defaults.textColumns,
              textRows: defaults.textRows,
              textWords: defaults.textWords,
              textAlign: defaults.textAlign,
              textOverflow: defaults.textOverflow,
            }
            const nextConfig = { ...initial, ...draft, ...patch }
            setDraft(nextConfig)
            setColumns((defaults.textColumns ?? []).join("\t"))
            setRows((defaults.textRows ?? []).map((row) => row.join("\t")).join("\n"))
            setWords((defaults.textWords ?? []).map((word) => `${word.label}\t${word.weight}`).join("\n"))
            setError("")
            onUpdateLayer(layer.id, { opacity: 1, widgetConfig: nextConfig })
          }}
        >
          <div className="panel-body">
            <PanelOptionRow
              label="不透明度"
              disabled={disabledStyle}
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
              <span className="text-[11px] text-muted-foreground">
                {Math.round((layer.opacity ?? 1) * 100)}%
              </span>
            </PanelOptionRow>
            <PanelOptionRow
              label="鼠标穿透"
              tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
              disabled={disabledStyle}
              controlClassName="justify-end"
            >
              <button
                type="button"
                role="switch"
                aria-checked={draft.mouseThrough === true}
                disabled={disabledStyle}
                aria-label="鼠标穿透"
                className={[
                  "relative inline-flex h-4 w-6 shrink-0 items-center",
                  disabledStyle ? "opacity-50" : "",
                ].join(" ")}
                onClick={() => commit({ mouseThrough: draft.mouseThrough !== true })}
              >
                <span className="pointer-events-none absolute inset-x-0.5 top-1/2 h-[7px] -translate-y-1/2 rounded-full bg-[#414242] group-data-[state=checked]/switch:bg-primary" />
                <span
                  className={[
                    "pointer-events-none absolute left-0 top-[1px] block size-3.5 rounded-full border border-input bg-card transition-transform duration-200",
                    draft.mouseThrough === true ? "translate-x-3" : "",
                  ].join(" ")}
                />
              </button>
            </PanelOptionRow>
            {single && (
              <PanelOptionRow
                label="文本"
                disabled={disabledStyle}
                roleDescriptor={{
                  optionPaths: ["text"],
                  valueKind: "string",
                  currentValue: draft.content ?? "",
                  defaultValue: defaults.content ?? "",
                  onApplyValue: (val) => commit({ content: String(val ?? "") }),
                }}
              >
                <Textarea
                  rows={preset.kind === "multiline" ? 4 : 2}
                  value={draft.content ?? ""}
                  disabled={disabledStyle}
                  className="min-h-10 text-xs"
                  onChange={(event) => commit({ content: event.target.value })}
                />
              </PanelOptionRow>
            )}
            {(["metric", "flip", "change"].includes(preset.kind)) && (
              <>
                <PanelOptionRow
                  label="标题"
                  disabled={disabledStyle}
                  roleDescriptor={{
                    optionPaths: ["title"],
                    valueKind: "string",
                    currentValue: draft.title ?? "",
                    defaultValue: defaults.title ?? "",
                    onApplyValue: (val) => commit({ title: String(val ?? "") }),
                  }}
                >
                  <Input
                    value={draft.title ?? ""}
                    disabled={disabledStyle}
                    className="h-6 rounded-[2px] text-xs"
                    onChange={(event) => commit({ title: event.target.value })}
                  />
                </PanelOptionRow>
                <PanelOptionRow
                  label="数值"
                  disabled={disabledStyle}
                  roleDescriptor={{
                    optionPaths: ["value"],
                    valueKind: "string",
                    currentValue: draft.value ?? "",
                    defaultValue: defaults.value ?? "",
                    onApplyValue: (val) => commit({ value: String(val ?? "") }),
                  }}
                >
                  <Input
                    value={draft.value ?? ""}
                    disabled={disabledStyle}
                    className="h-6 rounded-[2px] text-xs"
                    onChange={(event) => commit({ value: event.target.value })}
                  />
                </PanelOptionRow>
                <PanelOptionRow
                  label="单位"
                  disabled={disabledStyle}
                  roleDescriptor={{
                    optionPaths: ["unit"],
                    valueKind: "string",
                    currentValue: draft.unit ?? "",
                    defaultValue: defaults.unit ?? "",
                    onApplyValue: (val) => commit({ unit: String(val ?? "") }),
                  }}
                >
                  <Input
                    value={draft.unit ?? ""}
                    disabled={disabledStyle}
                    className="h-6 rounded-[2px] text-xs"
                    onChange={(event) => commit({ unit: event.target.value })}
                  />
                </PanelOptionRow>
              </>
            )}
            {table && (
              <>
                <PanelOptionRow label="标题" disabled={disabledStyle}>
                  <Input
                    value={draft.title ?? ""}
                    disabled={disabledStyle}
                    className="h-6 rounded-[2px] text-xs"
                    onChange={(event) => commit({ title: event.target.value })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="表头" disabled={disabledStyle}>
                  <Textarea
                    rows={2}
                    value={columns}
                    disabled={disabledStyle}
                    className="min-h-8 text-xs"
                    onChange={(event) => setColumns(event.target.value)}
                    onBlur={commitTable}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="表格数据" disabled={disabledStyle}>
                  <Textarea
                    rows={5}
                    value={rows}
                    disabled={disabledStyle}
                    className="min-h-20 text-xs"
                    onChange={(event) => setRows(event.target.value)}
                    onBlur={commitTable}
                  />
                </PanelOptionRow>
              </>
            )}
            {preset.kind === "wordCloud" && (
              <PanelOptionRow label="词条" disabled={disabledStyle}>
                <Textarea
                  rows={6}
                  value={words}
                  disabled={disabledStyle}
                  className="min-h-20 text-xs"
                  onChange={(event) => setWords(event.target.value)}
                  onBlur={commitWords}
                />
              </PanelOptionRow>
            )}
            <PanelOptionRow
              label="文本排列"
              disabled={disabledStyle}
              roleDescriptor={{
                optionPaths: ["textAlign"],
                valueKind: "string",
                currentValue: draft.textAlign ?? "left",
                defaultValue: "left",
                onApplyValue: (val) => commit({ textAlign: String(val ?? "left") as WidgetConfig["textAlign"] }),
              }}
            >
              <ToggleInline
                options={ALIGN_OPTIONS}
                value={draft.textAlign ?? "left"}
                disabled={disabledStyle}
                onChange={(value) => commit({ textAlign: value as WidgetConfig["textAlign"] })}
              />
            </PanelOptionRow>
            <PanelOptionRow
              label="文字过长策略"
              disabled={disabledStyle}
              roleDescriptor={{
                optionPaths: ["textOverflow"],
                valueKind: "string",
                currentValue: typeof draft.textOverflow === "string" ? draft.textOverflow : "truncate",
                defaultValue: "truncate",
                onApplyValue: (val) => commit({ textOverflow: String(val ?? "truncate") }),
              }}
            >
              <ToggleInline
                options={OVERFLOW_OPTIONS}
                value={typeof draft.textOverflow === "string" ? draft.textOverflow : "truncate"}
                disabled={disabledStyle}
                onChange={(value) => commit({ textOverflow: value })}
              />
            </PanelOptionRow>
          </div>
        </InspectorSection>
      )
    }

    if (id === "fonts") {
      const tab = fontsTab
      const glowPatch = (patch: Partial<WidgetConfig>) => commit(patch)
      return (
        <InspectorSection
          key="fonts"
          title="字体设置"
          open={isOpen("fonts")}
          onOpenChange={(open) => setOpen("fonts", open)}
          onReset={() =>
            commit({
              fontFamily: defaults.fontFamily,
              fontSize: defaults.fontSize,
              fontSpacing: defaults.fontSpacing,
              fontIndent: defaults.fontIndent,
              italic: defaults.italic,
              textAlign: defaults.textAlign,
              vAlign: defaults.vAlign,
              glowColor: defaults.glowColor,
              glowBlur: defaults.glowBlur,
              glowOffsetX: defaults.glowOffsetX,
              glowOffsetY: defaults.glowOffsetY,
              shadowColor: defaults.shadowColor,
              shadowBlur: defaults.shadowBlur,
              shadowOffsetX: defaults.shadowOffsetX,
              shadowOffsetY: defaults.shadowOffsetY,
            })
          }
        >
          <div className="panel-body">
            <div className="flex items-center gap-1">
              {(["样式", "发光", "投影"] as const).map((item, index) => (
                <button
                  key={item}
                  type="button"
                  className={[
                    "px-2 py-1 text-xs transition-colors",
                    fontsTab === index
                      ? "font-medium text-primary after:block after:h-0.5 after:rounded-full after:bg-primary"
                      : "text-muted-foreground hover:text-foreground",
                  ].join(" ")}
                  onClick={() => setFontsTab(index)}
                >
                  {item}
                </button>
              ))}
            </div>
            {tab === 0 && (
              <>
                <PanelOptionRow label="字体" disabled={disabledStyle}>
                  <Input
                    value={typeof font.fontFamily === "string" ? font.fontFamily : ""}
                    placeholder="系统默认字体"
                    disabled={disabledStyle}
                    className="h-6 min-w-0 flex-1 rounded-[2px] text-xs"
                    onChange={(event) => fontPatch({ fontFamily: event.target.value })}
                  />
                  <ValidatedNumberInput
                    id="text-font-size"
                    value={typeof font.fontSize === "number" ? font.fontSize : 12}
                    min={6}
                    max={120}
                    step={1}
                    integer
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="字体大小"
                    onCommit={(next) => fontPatch({ fontSize: next })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="字体间隔" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-font-spacing"
                    value={typeof font.fontSpacing === "number" ? font.fontSpacing : 0}
                    min={0}
                    max={40}
                    step={1}
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="字体间隔"
                    onCommit={(next) => fontPatch({ fontSpacing: next })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="文字缩进" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-font-indent"
                    value={typeof font.fontIndent === "number" ? font.fontIndent : 0}
                    min={0}
                    max={200}
                    step={1}
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="文字缩进"
                    onCommit={(next) => fontPatch({ fontIndent: next })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="文字倾斜" disabled={disabledStyle} controlClassName="justify-end">
                  <button
                    type="button"
                    aria-label="文字倾斜"
                    disabled={disabledStyle}
                    className={[
                      "flex size-6 items-center justify-center rounded-[2px] border text-xs italic transition-colors",
                      font.italic === true
                        ? "border-primary bg-primary/10 text-primary"
                        : "border-input text-muted-foreground hover:text-foreground",
                      disabledStyle ? "opacity-50" : "",
                    ].join(" ")}
                    onClick={() => fontPatch({ italic: font.italic !== true })}
                  >
                    I
                  </button>
                </PanelOptionRow>
                <PanelOptionRow label="水平对齐方式" disabled={disabledStyle}>
                  <ToggleInline
                    options={ALIGN_OPTIONS}
                    value={draft.textAlign ?? "left"}
                    disabled={disabledStyle}
                    onChange={(value) => commit({ textAlign: value as WidgetConfig["textAlign"] })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="竖直对齐方式" disabled={disabledStyle}>
                  <ToggleInline
                    options={[["top", "顶部"], ["middle", "居中"], ["bottom", "底部"]] as const}
                    value={typeof draft.vAlign === "string" ? draft.vAlign : "middle"}
                    disabled={disabledStyle}
                    onChange={(value) => commit({ vAlign: value })}
                  />
                </PanelOptionRow>
              </>
            )}
            {tab === 1 && (
              <>
                <PanelOptionRow label="外发光颜色" disabled={disabledStyle}>
                  <Input
                    value={typeof font.glowColor === "string" ? font.glowColor : ""}
                    placeholder="transparent"
                    disabled={disabledStyle}
                    className="h-6 min-w-0 flex-1 rounded-[2px] text-xs"
                    onChange={(event) => glowPatch({ glowColor: event.target.value })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="外发光模糊程度" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-glow-blur"
                    value={typeof font.glowBlur === "number" ? font.glowBlur : 0}
                    min={0}
                    max={60}
                    step={1}
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="外发光模糊程度"
                    onCommit={(next) => glowPatch({ glowBlur: next })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="水平发光偏移" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-glow-x"
                    value={typeof font.glowOffsetX === "number" ? font.glowOffsetX : 0}
                    min={-100}
                    max={100}
                    step={1}
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="水平发光偏移"
                    onCommit={(next) => glowPatch({ glowOffsetX: next })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="垂直发光偏移" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-glow-y"
                    value={typeof font.glowOffsetY === "number" ? font.glowOffsetY : 0}
                    min={-100}
                    max={100}
                    step={1}
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="垂直发光偏移"
                    onCommit={(next) => glowPatch({ glowOffsetY: next })}
                  />
                </PanelOptionRow>
              </>
            )}
            {tab === 2 && (
              <>
                <PanelOptionRow label="投影颜色" disabled={disabledStyle}>
                  <Input
                    value={typeof font.shadowColor === "string" ? font.shadowColor : ""}
                    placeholder="transparent"
                    disabled={disabledStyle}
                    className="h-6 min-w-0 flex-1 rounded-[2px] text-xs"
                    onChange={(event) => glowPatch({ shadowColor: event.target.value })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="投影模糊程度" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-shadow-blur"
                    value={typeof font.shadowBlur === "number" ? font.shadowBlur : 0}
                    min={0}
                    max={60}
                    step={1}
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="投影模糊程度"
                    onCommit={(next) => glowPatch({ shadowBlur: next })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="水平投影偏移" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-shadow-x"
                    value={typeof font.shadowOffsetX === "number" ? font.shadowOffsetX : 0}
                    min={-100}
                    max={100}
                    step={1}
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="水平投影偏移"
                    onCommit={(next) => glowPatch({ shadowOffsetX: next })}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="垂直投影偏移" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-shadow-y"
                    value={typeof font.shadowOffsetY === "number" ? font.shadowOffsetY : 0}
                    min={-100}
                    max={100}
                    step={1}
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="垂直投影偏移"
                    onCommit={(next) => glowPatch({ shadowOffsetY: next })}
                  />
                </PanelOptionRow>
              </>
            )}
          </div>
        </InspectorSection>
      )
    }

    if (id === "animation") {
      return (
        <InspectorSection
          key="animation"
          title="展示设置"
          open={isOpen("animation")}
          onOpenChange={(open) => setOpen("animation", open)}
          onReset={() =>
            commit({
              playAnimation: defaults.playAnimation,
              animationType: defaults.animationType,
              animationEasing: defaults.animationEasing,
              animationDelaySec: defaults.animationDelaySec,
              animationDurationSec: defaults.animationDurationSec,
              animationLoop: defaults.animationLoop,
            })
          }
        >
          <div className="panel-body">
            <PanelOptionRow label="播放动画" disabled={disabledStyle} controlClassName="justify-end">
              <button
                type="button"
                role="switch"
                aria-checked={draft.playAnimation !== false}
                disabled={disabledStyle}
                aria-label="播放动画"
                className={disabledStyle ? "opacity-50" : ""}
                onClick={() => commit({ playAnimation: draft.playAnimation === false })}
              >
                <span
                  className={[
                    "relative inline-flex h-4 w-6 items-center",
                    draft.playAnimation !== false ? "" : "opacity-100",
                  ].join(" ")}
                >
                  <span className="pointer-events-none absolute inset-x-0.5 top-1/2 h-[7px] -translate-y-1/2 rounded-full bg-[#414242] data-[on=true]:bg-primary" data-on={draft.playAnimation !== false} />
                  <span
                    className={[
                      "pointer-events-none absolute left-0 top-[1px] block size-3.5 rounded-full border border-input bg-card transition-transform duration-200",
                      draft.playAnimation !== false ? "translate-x-3" : "",
                    ].join(" ")}
                  />
                </span>
              </button>
            </PanelOptionRow>
            <PanelOptionRow label="动画类型" disabled={disabledStyle}>
              <ToggleInline
                options={[["scroll", "滚动"], ["carousel", "轮播"]] as const}
                value={typeof draft.animationType === "string" ? draft.animationType : "scroll"}
                disabled={disabledStyle}
                onChange={(value) => commit({ animationType: value })}
              />
            </PanelOptionRow>
            <PanelOptionRow label="缓动方式" disabled={disabledStyle}>
              <Input
                value={typeof draft.animationEasing === "string" ? draft.animationEasing : "linear"}
                disabled={disabledStyle}
                className="h-6 min-w-0 flex-1 rounded-[2px] text-xs"
                onChange={(event) => commit({ animationEasing: event.target.value })}
              />
            </PanelOptionRow>
            <PanelOptionRow label="动画延迟时长" disabled={disabledStyle}>
              <ValidatedNumberInput
                id="text-anim-delay"
                value={typeof draft.animationDelaySec === "number" ? draft.animationDelaySec : 1}
                min={0}
                max={60}
                step={0.5}
                suffix="秒"
                disabled={disabledStyle}
                ariaLabel="动画延迟时长"
                onCommit={(next) => commit({ animationDelaySec: next })}
              />
            </PanelOptionRow>
            <PanelOptionRow label="单个动画持续时长" disabled={disabledStyle}>
              <ValidatedNumberInput
                id="text-anim-duration"
                value={typeof draft.animationDurationSec === "number" ? draft.animationDurationSec : 0.5}
                min={0}
                max={60}
                step={0.5}
                suffix="秒"
                disabled={disabledStyle}
                ariaLabel="单个动画持续时长"
                onCommit={(next) => commit({ animationDurationSec: next })}
              />
            </PanelOptionRow>
            <PanelOptionRow label="循环播放动画" disabled={disabledStyle} controlClassName="justify-end">
              <button
                type="button"
                role="switch"
                aria-checked={draft.animationLoop !== false}
                disabled={disabledStyle}
                aria-label="循环播放动画"
                className={disabledStyle ? "opacity-50" : ""}
                onClick={() => commit({ animationLoop: draft.animationLoop === false })}
              >
                <span className="relative inline-flex h-4 w-6 items-center">
                  <span className="pointer-events-none absolute inset-x-0.5 top-1/2 h-[7px] -translate-y-1/2 rounded-full bg-[#414242] data-[on=true]:bg-primary" data-on={draft.animationLoop !== false} />
                  <span
                    className={[
                      "pointer-events-none absolute left-0 top-[1px] block size-3.5 rounded-full border border-input bg-card transition-transform duration-200",
                      draft.animationLoop !== false ? "translate-x-3" : "",
                    ].join(" ")}
                  />
                </span>
              </button>
            </PanelOptionRow>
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
            <PanelOptionRow label="组件大小" disabled={disabledStyle}>
              <span className="text-[11px] text-muted-foreground">
                {Math.round(layer.size[0] * boardPixelsPerUnit)} × {Math.round(layer.size[2] * boardPixelsPerUnit)} px
              </span>
            </PanelOptionRow>
            <PanelOptionRow label="宽度" disabled={disabledStyle}>
              <ValidatedNumberInput
                id="text-size-w"
                value={Math.round(layer.size[0] * boardPixelsPerUnit)}
                min={1}
                max={1920}
                step={1}
                integer
                suffix="px"
                disabled={disabledStyle}
                ariaLabel="组件宽度"
                onCommit={(px) => {
                  const size: Vector = [...layer.size]
                  size[0] = Math.max(0.01, px / boardPixelsPerUnit)
                  onUpdateLayer(layer.id, { size })
                }}
              />
            </PanelOptionRow>
            <PanelOptionRow label="高度" disabled={disabledStyle}>
              <ValidatedNumberInput
                id="text-size-h"
                value={Math.round(layer.size[2] * boardPixelsPerUnit)}
                min={1}
                max={1080}
                step={1}
                integer
                suffix="px"
                disabled={disabledStyle}
                ariaLabel="组件高度"
                onCommit={(px) => {
                  const size: Vector = [...layer.size]
                  size[2] = Math.max(0.01, px / boardPixelsPerUnit)
                  onUpdateLayer(layer.id, { size })
                }}
              />
            </PanelOptionRow>
            <PanelOptionRow label="组件位置" disabled={disabledStyle}>
              <span className="text-[11px] text-muted-foreground">
                X {Math.round(layer.center[0] * boardPixelsPerUnit)} · Y {Math.round(layer.center[2] * boardPixelsPerUnit)} px
              </span>
            </PanelOptionRow>
            <PanelOptionRow label="组件旋转" disabled={disabledStyle}>
              <ValidatedNumberInput
                id="text-rotation"
                value={layer.rotation ?? 0}
                min={-360}
                max={360}
                step={1}
                suffix="°"
                disabled={disabledStyle}
                ariaLabel="组件旋转"
                onCommit={(rotation) => onUpdateLayer(layer.id, { rotation })}
              />
            </PanelOptionRow>
          </div>
        </InspectorSection>
      )
    }

    if (id === "responsive") {
      if (isInsideFluid) return null
      const respX = normalizeResponsiveX(draft.fluidWidthType)
      const respY = normalizeResponsiveY(draft.fluidHeightType)
      return (
        <InspectorSection
          key="responsive"
          title="响应式布局"
          open={isOpen("responsive")}
          onOpenChange={(open) => setOpen("responsive", open)}
          onReset={() => commit({ fluidWidthType: "left", fluidHeightType: "top" })}
        >
          <div className="panel-body">
            <PanelOptionRow label="横向布局" disabled={disabledStyle}>
              <Select
                value={respX}
                disabled={disabledStyle}
                onValueChange={(val) =>
                  commit({ fluidWidthType: val as WidgetConfig["fluidWidthType"] })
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
            </PanelOptionRow>
            <PanelOptionRow label="纵向布局" disabled={disabledStyle}>
              <Select
                value={respY}
                disabled={disabledStyle}
                onValueChange={(val) =>
                  commit({ fluidHeightType: val as WidgetConfig["fluidHeightType"] })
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
            </PanelOptionRow>
          </div>
        </InspectorSection>
      )
    }

    if (id === "border") {
      return (
        <InspectorSection
          key="border"
          title="边框设置"
          open={isOpen("border") ?? false}
          onOpenChange={(open) => setOpen("border", open)}
          onReset={() => onUpdateLayer(layer.id, { borderColor: null, borderWidth: 0, borderRadius: 0 })}
        >
          <div className="panel-body">
            <PanelOptionRow label="边框颜色" disabled={disabledStyle}>
              <input
                value={layer.borderColor ?? ""}
                placeholder="#2e3a4b"
                disabled={disabledStyle}
                className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                onChange={(event) =>
                  onUpdateLayer(layer.id, {
                    borderColor: event.target.value || null,
                    borderWidth: layer.borderWidth && layer.borderWidth > 0 ? layer.borderWidth : 1,
                  })
                }
              />
            </PanelOptionRow>
            <PanelOptionRow label="边框宽度" disabled={disabledStyle}>
              <ValidatedNumberInput
                id="text-border-width"
                value={layer.borderWidth ?? 0}
                min={0}
                max={24}
                step={0.5}
                suffix="px"
                disabled={disabledStyle}
                ariaLabel="边框宽度"
                onCommit={(borderWidth) => onUpdateLayer(layer.id, { borderWidth })}
              />
            </PanelOptionRow>
            <PanelOptionRow label="圆角半径" disabled={disabledStyle}>
              <ValidatedNumberInput
                id="text-border-radius"
                value={layer.borderRadius ?? 0}
                min={0}
                max={200}
                step={1}
                integer
                suffix="px"
                disabled={disabledStyle}
                ariaLabel="圆角半径"
                onCommit={(borderRadius) => onUpdateLayer(layer.id, { borderRadius })}
              />
            </PanelOptionRow>
          </div>
        </InspectorSection>
      )
    }
    if (id === "background") {
      return (
        <InspectorSection
          key="background"
          title="背景设置"
          open={isOpen("background") ?? false}
          onOpenChange={(open) => setOpen("background", open)}
          onReset={() => onUpdateLayer(layer.id, { panelBackground: null })}
        >
          <div className="panel-body">
            <PanelOptionRow label="背景颜色" disabled={disabledStyle}>
              <input
                value={layer.panelBackground ?? ""}
                placeholder="#141923"
                disabled={disabledStyle}
                className="h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs"
                onChange={(event) => onUpdateLayer(layer.id, { panelBackground: event.target.value || null })}
              />
            </PanelOptionRow>
          </div>
        </InspectorSection>
      )
    }
    if (id === "cover") {
      return (
        <InspectorSection
          key="cover"
          title="组件封面"
          open={isOpen("cover") ?? false}
          onOpenChange={(open) => setOpen("cover", open)}
        >
          <div className="panel-body">
            <PanelOptionRow label="截图" tooltip={SHANHAIBI_TOOLTIPS.widgetCover} disabled={disabledStyle}>
              <button
                type="button"
                disabled={disabledStyle}
                className="h-6 rounded-[2px] border border-input bg-background px-2 text-xs transition-colors hover:border-ring"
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
              </button>
            </PanelOptionRow>
          </div>
        </InspectorSection>
      )
    }
    return null
  }

  const sectionIds = ["basic", "fonts", "animation", "size-position", "responsive", "border", "background", "cover"]

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      <div className="flex flex-col gap-0.5 border-b border-border bg-card px-2.5 py-2">
        <span className="truncate text-[13px] font-medium text-foreground">{draft.title || layer.name || "文本"}</span>
        <span className="truncate text-[11px] leading-4 text-muted-foreground">文本组件</span>
      </div>
      {sectionIds.map((id) => renderSection(id))}
      {error && <div className="px-2.5 py-1.5 text-[11px] text-destructive">{error}</div>}
    </div>
  )
}
