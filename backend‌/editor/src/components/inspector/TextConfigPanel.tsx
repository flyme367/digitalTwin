import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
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
import {
  ColorPickerRow,
  InspectorSection,
  PanelOptionRow,
  SHANHAIBI_TOOLTIPS,
  ValidatedNumberInput,
} from "./primitives"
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
import type { EditableLayer, WidgetConfig, WidgetReportMergedCell } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"

/**
 * 山海鲸式文本组件配置面板：
 * 基本设置（含各组件专属配置）→ 字体设置（样式|发光|投影）→ 展示设置 → 标准尾部。
 */

type Props = {
  layer: EditableLayer
  disabled: boolean
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  onCaptureCover?: (layerId: string) => Promise<string | undefined>
  defaultOpenSections?: Record<string, boolean>
}

/** RFC-4180 aware CSV / TSV single-line splitter (handles quoted commas and escaped quotes). */
export function parseDelimitedLine(line: string): string[] {
  if (line.includes("\t")) {
    return line.split("\t").map((cell) => cell.trim())
  }
  const out: string[] = []
  let current = ""
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        current += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ",") {
      out.push(current.trim())
      current = ""
    } else {
      current += ch
    }
  }
  out.push(current.trim())
  return out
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

const UNIT_POS_OPTIONS = [
  ["right", "右侧"],
  ["left", "左侧"],
  ["top", "上方"],
  ["bottom", "下方"],
] as const

const BORDER_STYLE_OPTIONS = [
  ["solid", "实线"],
  ["dashed", "虚线"],
  ["dotted", "点线"],
  ["none", "无边框"],
] as const

const BG_FIT_OPTIONS = [
  ["stretch", "拉伸"],
  ["tile", "平铺"],
  ["none", "居中"],
] as const

const CLOUD_SHAPE_OPTIONS = [
  ["ellipse", "椭圆"],
  ["circle", "圆形"],
  ["diamond", "菱形"],
  ["rect", "矩形"],
  ["triangle", "三角形"],
  ["star", "星形"],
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

function InlineSwitch({
  checked,
  disabled,
  ariaLabel,
  onChange,
}: {
  checked: boolean
  disabled: boolean
  ariaLabel: string
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      aria-label={ariaLabel}
      className={[
        "relative inline-flex h-4 w-6 shrink-0 items-center",
        disabled ? "opacity-50" : "",
      ].join(" ")}
      onClick={() => onChange(!checked)}
    >
      <span
        className="pointer-events-none absolute inset-x-0.5 top-1/2 h-[7px] -translate-y-1/2 rounded-full bg-[#414242] data-[on=true]:bg-primary"
        data-on={checked}
      />
      <span
        className={[
          "pointer-events-none absolute left-0 top-[1px] block size-3.5 rounded-full border border-input bg-card transition-transform duration-200",
          checked ? "translate-x-3" : "",
        ].join(" ")}
      />
    </button>
  )
}

export function TextConfigPanel({
  layer,
  disabled,
  onUpdateLayer,
  onCaptureCover,
  defaultOpenSections,
}: Props) {
  const isInsideFluid = useIsInsideFluidContainer()
  const preset = textPresetForLayer(layer)!
  const defaults = textDefaults(preset)
  const initial: WidgetConfig = {
    ...defaults,
    fontSize: layer.fontSize ?? preset.fontSize,
    ...layer.widgetConfig,
  }
  const configSyncKey = `${layer.id}:${layer.fontSize ?? ""}:${JSON.stringify(layer.widgetConfig ?? null)}`
  const [syncedKey, setSyncedKey] = useState(configSyncKey)
  const [draft, setDraft] = useState<WidgetConfig>(() => structuredClone(initial))
  const [columns, setColumns] = useState(() => (initial.textColumns ?? []).join("\t"))
  const [rows, setRows] = useState(() =>
    (initial.textRows ?? []).map((row) => row.join("\t")).join("\n"),
  )
  const [words, setWords] = useState(() =>
    (initial.textWords ?? []).map((word) => `${word.label}\t${word.weight}`).join("\n"),
  )
  const [cloudColorsText, setCloudColorsText] = useState(() =>
    (initial.wordCloudConfig?.colors ?? []).join(", "),
  )
  const [mergeDraft, setMergeDraft] = useState<WidgetReportMergedCell>({
    row: 0,
    col: 0,
    rowSpan: 1,
    colSpan: 2,
  })
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [capturingCover, setCapturingCover] = useState(false)
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  if (syncedKey !== configSyncKey) {
    setSyncedKey(configSyncKey)
    setDraft(structuredClone(initial))
    setColumns((initial.textColumns ?? []).join("\t"))
    setRows((initial.textRows ?? []).map((row) => row.join("\t")).join("\n"))
    setWords((initial.textWords ?? []).map((word) => `${word.label}\t${word.weight}`).join("\n"))
    setCloudColorsText((initial.wordCloudConfig?.colors ?? []).join(", "))
    setError("")
  }

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
    }
  }, [])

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

  const commit = (
    patch: WidgetConfig,
    layerExtras?: Partial<Omit<EditableLayer, "id" | "widgetConfig">>,
  ) => {
    const nextConfig = { ...initial, ...draft, ...patch }
    setDraft(nextConfig)
    onUpdateLayer(layer.id, {
      ...layerExtras,
      ...(typeof patch.fontSize === "number" && Number.isFinite(patch.fontSize)
        ? { fontSize: patch.fontSize }
        : {}),
      widgetConfig: nextConfig,
    })
  }

  const commitTableValues = (nextColumnsRaw: string, nextRowsRaw: string) => {
    try {
      const headings = parseDelimitedLine(nextColumnsRaw).filter(Boolean)
      const rawLines = nextRowsRaw.split(/\r?\n/).filter((line) => line.trim().length > 0)
      const data = rawLines.map(parseDelimitedLine)
      if (headings.length === 0) throw new Error("请至少填写一个表头。")
      if (headings.length > 32 || data.some((row) => row.length > 32)) {
        throw new Error("表格最多支持 32 列，请精简列数。")
      }
      if (data.length > 512) {
        setNotice(`表格数据超过 512 行上限，已截取前 512 行（原 ${data.length} 行）。`)
      } else {
        setNotice("")
      }
      commit({ textColumns: headings, textRows: data.slice(0, 512) })
      setError("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "表格配置无效。")
    }
  }

  const commitTable = () => commitTableValues(columns, rows)

  const commitWordsValues = (nextWordsRaw: string) => {
    try {
      const nonEmptyLines = nextWordsRaw.split(/\r?\n/).filter((line) => line.trim())
      const parsed: TextWord[] = nonEmptyLines.map((line) => {
        const parts = parseDelimitedLine(line)
        let label = ""
        let weightStr = ""
        if (parts.length >= 2) {
          weightStr = parts[parts.length - 1] ?? ""
          label = parts.slice(0, -1).join(", ").trim()
        } else {
          const separator = Math.max(line.lastIndexOf("\t"), line.lastIndexOf(","))
          if (separator >= 1) {
            label = line.slice(0, separator).trim()
            weightStr = line.slice(separator + 1).trim()
          }
        }
        const weight = Number(weightStr)
        if (!label || !Number.isFinite(weight) || weight < 0) {
          throw new Error("词云每行请填写：词条, 非负权重。")
        }
        return { label, weight }
      })
      if (parsed.length > 128) {
        setNotice(`词条数量超过 128 条上限，已截取前 128 条（原 ${parsed.length} 条）。`)
      } else {
        setNotice("")
      }
      commit({ textWords: parsed.slice(0, 128) })
      setError("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "词云配置无效。")
    }
  }

  const commitWords = () => commitWordsValues(words)

  const scheduleDebouncedCommit = (fn: () => void) => {
    if (debounceTimerRef.current) clearTimeout(debounceTimerRef.current)
    debounceTimerRef.current = setTimeout(fn, 350)
  }

  const disabledStyle = disabled
  const font = draft
  const fontPatch = (patch: Partial<WidgetConfig>) => commit(patch)
  const effectiveFontSize =
    typeof font.fontSize === "number" && Number.isFinite(font.fontSize)
      ? font.fontSize
      : (layer.fontSize ?? preset.fontSize)
  const opacityPct = Math.round((layer.opacity ?? 1) * 100)
  const tblCfg = draft.tableConfig ?? {}
  const numFmt = draft.numberFormat ?? {}
  const cloudCfg = draft.wordCloudConfig ?? {}
  const flipCfg = draft.flipConfig ?? {}
  const reportCfg = draft.reportConfig ?? {}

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
              trend: defaults.trend,
              textShowValue: defaults.textShowValue,
              textColumns: defaults.textColumns,
              textRows: defaults.textRows,
              textWords: defaults.textWords,
              textAlign: defaults.textAlign,
              textOverflow: defaults.textOverflow,
              numberFormat: undefined,
              unitPosition: undefined,
              tableConfig: undefined,
              reportConfig: undefined,
              wordCloudConfig: undefined,
              flipConfig: undefined,
            }
            const nextConfig = { ...initial, ...draft, ...patch }
            setDraft(nextConfig)
            setColumns((defaults.textColumns ?? []).join("\t"))
            setRows((defaults.textRows ?? []).map((row) => row.join("\t")).join("\n"))
            setWords(
              (defaults.textWords ?? []).map((word) => `${word.label}\t${word.weight}`).join("\n"),
            )
            setCloudColorsText("")
            setError("")
            setNotice("")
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
                currentValue: opacityPct,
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
                  value={opacityPct}
                  disabled={disabledStyle}
                  aria-label="不透明度滑块"
                  className="h-1.5 min-w-0 flex-1 accent-primary"
                  onChange={(e) => {
                    const pct = Number(e.target.value)
                    if (Number.isFinite(pct)) {
                      onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
                    }
                  }}
                />
                <ValidatedNumberInput
                  id="text-layer-opacity"
                  value={opacityPct}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  suffix="%"
                  disabled={disabledStyle}
                  ariaLabel="不透明度"
                  onCommit={(pct) =>
                    onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
                  }
                />
              </div>
            </PanelOptionRow>
            <PanelOptionRow
              label="鼠标穿透"
              tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
              disabled={disabledStyle}
              controlClassName="justify-end"
            >
              <InlineSwitch
                checked={draft.mouseThrough === true}
                disabled={disabledStyle}
                ariaLabel="鼠标穿透"
                onChange={(checked) => commit({ mouseThrough: checked })}
              />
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
                {preset.kind === "single" ? (
                  <Input
                    value={(draft.content ?? "").replace(/[\r\n]+/g, " ")}
                    disabled={disabledStyle}
                    aria-label="单行文本内容"
                    className="h-6 rounded-[2px] text-xs"
                    onPaste={(event) => {
                      const pasted = event.clipboardData.getData("text")
                      if (/[\r\n]/.test(pasted)) {
                        event.preventDefault()
                        const merged = pasted.replace(/[\r\n]+/g, " ").trim()
                        setNotice("单行文本不支持多行，已自动合并换行符。")
                        commit({ content: merged })
                      }
                    }}
                    onChange={(event) => {
                      const cleaned = event.target.value.replace(/[\r\n]+/g, " ")
                      if (cleaned !== event.target.value) {
                        setNotice("单行文本不支持多行，已自动合并换行符。")
                      } else if (notice) {
                        setNotice("")
                      }
                      commit({ content: cleaned })
                    }}
                  />
                ) : (
                  <Textarea
                    rows={4}
                    value={draft.content ?? ""}
                    disabled={disabledStyle}
                    aria-label="多行文本内容"
                    className="min-h-14 text-xs"
                    onChange={(event) => commit({ content: event.target.value })}
                  />
                )}
              </PanelOptionRow>
            )}
            {["metric", "flip", "change"].includes(preset.kind) && (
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
                {preset.kind === "change" && (
                  <>
                    <PanelOptionRow
                      label="变化幅度"
                      disabled={disabledStyle}
                      roleDescriptor={{
                        optionPaths: ["trend"],
                        valueKind: "string",
                        currentValue: draft.trend ?? "0%",
                        defaultValue: defaults.trend ?? "0%",
                        onApplyValue: (val) => commit({ trend: String(val ?? "") }),
                      }}
                    >
                      <Input
                        value={draft.trend ?? ""}
                        placeholder="+12.5% / -8.2% / 0%"
                        disabled={disabledStyle}
                        aria-label="变化幅度"
                        className="h-6 rounded-[2px] text-xs"
                        onChange={(event) => commit({ trend: event.target.value })}
                      />
                    </PanelOptionRow>
                    <PanelOptionRow
                      label="显示数值"
                      disabled={disabledStyle}
                      controlClassName="justify-end"
                    >
                      <InlineSwitch
                        checked={draft.textShowValue === true}
                        disabled={disabledStyle}
                        ariaLabel="显示数值"
                        onChange={(checked) => commit({ textShowValue: checked })}
                      />
                    </PanelOptionRow>
                    <PanelOptionRow label="增长图标" disabled={disabledStyle}>
                      <Input
                        value={draft.trendUpIcon ?? "↑"}
                        disabled={disabledStyle}
                        aria-label="增长图标"
                        className="h-6 w-14 rounded-[2px] text-xs"
                        onChange={(e) => commit({ trendUpIcon: e.target.value })}
                      />
                    </PanelOptionRow>
                    <ColorPickerRow
                      id="text-trend-up-color"
                      label="增长颜色"
                      value={draft.trendUpColor ?? "#34d399"}
                      fallbackHex="#34d399"
                      disabled={disabledStyle}
                      onChange={(hex) => commit({ trendUpColor: hex })}
                    />
                    <PanelOptionRow label="不变图标" disabled={disabledStyle}>
                      <Input
                        value={draft.trendFlatIcon ?? "—"}
                        disabled={disabledStyle}
                        aria-label="不变图标"
                        className="h-6 w-14 rounded-[2px] text-xs"
                        onChange={(e) => commit({ trendFlatIcon: e.target.value })}
                      />
                    </PanelOptionRow>
                    <ColorPickerRow
                      id="text-trend-flat-color"
                      label="不变颜色"
                      value={draft.trendFlatColor ?? "#b1c2d4"}
                      fallbackHex="#b1c2d4"
                      disabled={disabledStyle}
                      onChange={(hex) => commit({ trendFlatColor: hex })}
                    />
                    <PanelOptionRow label="下降图标" disabled={disabledStyle}>
                      <Input
                        value={draft.trendDownIcon ?? "↓"}
                        disabled={disabledStyle}
                        aria-label="下降图标"
                        className="h-6 w-14 rounded-[2px] text-xs"
                        onChange={(e) => commit({ trendDownIcon: e.target.value })}
                      />
                    </PanelOptionRow>
                    <ColorPickerRow
                      id="text-trend-down-color"
                      label="下降颜色"
                      value={draft.trendDownColor ?? "#f87171"}
                      fallbackHex="#f87171"
                      disabled={disabledStyle}
                      onChange={(hex) => commit({ trendDownColor: hex })}
                    />
                  </>
                )}

                {/* 数字格式与单位样式 */}
                <PanelOptionRow
                  label="千分位分隔"
                  disabled={disabledStyle}
                  controlClassName="justify-end"
                >
                  <InlineSwitch
                    checked={numFmt.useGrouping === true}
                    disabled={disabledStyle}
                    ariaLabel="千分位分隔"
                    onChange={(checked) =>
                      commit({ numberFormat: { ...numFmt, useGrouping: checked } })
                    }
                  />
                </PanelOptionRow>
                <PanelOptionRow label="小数位数" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-num-decimals"
                    value={typeof numFmt.decimals === "number" ? numFmt.decimals : -1}
                    min={-1}
                    max={8}
                    step={1}
                    integer
                    disabled={disabledStyle}
                    ariaLabel="小数位数"
                    onCommit={(next) =>
                      commit({ numberFormat: { ...numFmt, decimals: next } })
                    }
                  />
                </PanelOptionRow>
                <PanelOptionRow label="数字前缀/后缀" disabled={disabledStyle}>
                  <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                    <Input
                      value={numFmt.prefix ?? ""}
                      placeholder="前缀 (如 ¥)"
                      disabled={disabledStyle}
                      aria-label="数字前缀"
                      className="h-6 rounded-[2px] text-xs"
                      onChange={(e) =>
                        commit({ numberFormat: { ...numFmt, prefix: e.target.value } })
                      }
                    />
                    <Input
                      value={numFmt.suffix ?? ""}
                      placeholder="后缀 (如 %)"
                      disabled={disabledStyle}
                      aria-label="数字后缀"
                      className="h-6 rounded-[2px] text-xs"
                      onChange={(e) =>
                        commit({ numberFormat: { ...numFmt, suffix: e.target.value } })
                      }
                    />
                  </div>
                </PanelOptionRow>
                {preset.kind === "metric" && (
                  <PanelOptionRow label="单位位置" disabled={disabledStyle}>
                    <ToggleInline
                      options={UNIT_POS_OPTIONS}
                      value={draft.unitPosition ?? "right"}
                      disabled={disabledStyle}
                      onChange={(val) =>
                        commit({
                          unitPosition: val as NonNullable<WidgetConfig["unitPosition"]>,
                        })
                      }
                    />
                  </PanelOptionRow>
                )}
                <ColorPickerRow
                  id="text-unit-color"
                  label="单位颜色"
                  value={draft.unitColor ?? ""}
                  fallbackHex="#94a3b8"
                  disabled={disabledStyle}
                  onChange={(hex) => commit({ unitColor: hex })}
                  onReset={() => commit({ unitColor: undefined })}
                />
                <PanelOptionRow label="单位字号" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-unit-font-size"
                    value={typeof draft.unitFontSize === "number" ? draft.unitFontSize : 0}
                    min={0}
                    max={120}
                    step={1}
                    integer
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="单位字号"
                    onCommit={(next) => commit({ unitFontSize: next })}
                  />
                </PanelOptionRow>
                <ColorPickerRow
                  id="text-title-color"
                  label="标题颜色"
                  value={draft.titleColor ?? ""}
                  fallbackHex="#cbd5e1"
                  disabled={disabledStyle}
                  onChange={(hex) => commit({ titleColor: hex })}
                  onReset={() => commit({ titleColor: undefined })}
                />
                <PanelOptionRow label="标题字号" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-title-font-size"
                    value={typeof draft.titleFontSize === "number" ? draft.titleFontSize : 0}
                    min={0}
                    max={120}
                    step={1}
                    integer
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="标题字号"
                    onCommit={(next) => commit({ titleFontSize: next })}
                  />
                </PanelOptionRow>

                {preset.kind === "flip" && (
                  <>
                    <PanelOptionRow
                      label="翻牌动画"
                      disabled={disabledStyle}
                      controlClassName="justify-end"
                    >
                      <InlineSwitch
                        checked={draft.animate !== false}
                        disabled={disabledStyle}
                        ariaLabel="翻牌动画"
                        onChange={(checked) => commit({ animate: checked })}
                      />
                    </PanelOptionRow>
                    <PanelOptionRow label="翻牌时长" disabled={disabledStyle}>
                      <ValidatedNumberInput
                        id="text-flip-duration"
                        value={flipCfg.animDurationMs ?? 350}
                        min={0}
                        max={3000}
                        step={50}
                        integer
                        suffix="ms"
                        disabled={disabledStyle}
                        ariaLabel="翻牌时长"
                        onCommit={(next) =>
                          commit({ flipConfig: { ...flipCfg, animDurationMs: next } })
                        }
                      />
                    </PanelOptionRow>
                    <PanelOptionRow
                      label="显示底卡"
                      disabled={disabledStyle}
                      controlClassName="justify-end"
                    >
                      <InlineSwitch
                        checked={flipCfg.showCard !== false}
                        disabled={disabledStyle}
                        ariaLabel="显示底卡"
                        onChange={(checked) =>
                          commit({ flipConfig: { ...flipCfg, showCard: checked } })
                        }
                      />
                    </PanelOptionRow>
                    <ColorPickerRow
                      id="text-flip-card-bg"
                      label="底卡背景"
                      value={flipCfg.cardBg ?? "#1f3346"}
                      fallbackHex="#1f3346"
                      disabled={disabledStyle}
                      onChange={(hex) => commit({ flipConfig: { ...flipCfg, cardBg: hex } })}
                    />
                    <ColorPickerRow
                      id="text-flip-card-border"
                      label="底卡边框"
                      value={flipCfg.cardBorderColor ?? ""}
                      fallbackHex="#3b82f6"
                      disabled={disabledStyle}
                      onChange={(hex) =>
                        commit({ flipConfig: { ...flipCfg, cardBorderColor: hex } })
                      }
                    />
                    <PanelOptionRow label="底卡圆角/间距" disabled={disabledStyle}>
                      <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                        <ValidatedNumberInput
                          id="text-flip-radius"
                          value={flipCfg.cardRadius ?? 3}
                          min={0}
                          max={24}
                          step={1}
                          integer
                          suffix="px"
                          disabled={disabledStyle}
                          ariaLabel="底卡圆角"
                          onCommit={(next) =>
                            commit({ flipConfig: { ...flipCfg, cardRadius: next } })
                          }
                        />
                        <ValidatedNumberInput
                          id="text-flip-gap"
                          value={flipCfg.cardGap ?? 2}
                          min={0}
                          max={24}
                          step={1}
                          integer
                          suffix="px"
                          disabled={disabledStyle}
                          ariaLabel="底卡间距"
                          onCommit={(next) =>
                            commit({ flipConfig: { ...flipCfg, cardGap: next } })
                          }
                        />
                      </div>
                    </PanelOptionRow>
                  </>
                )}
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
                    aria-label="表格表头"
                    className="min-h-8 text-xs"
                    onChange={(event) => {
                      const next = event.target.value
                      setColumns(next)
                      scheduleDebouncedCommit(() => commitTableValues(next, rows))
                    }}
                    onBlur={commitTable}
                  />
                </PanelOptionRow>
                <PanelOptionRow label="表格数据" disabled={disabledStyle}>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <Textarea
                      rows={5}
                      value={rows}
                      disabled={disabledStyle}
                      aria-label="表格数据"
                      placeholder={
                        preset.kind === "report"
                          ? "支持 Tab/CSV，单元格支持公式如 =SUM(A1:A5)、=AVG(B1:B4)、=A1+B1"
                          : "每行一条记录，支持 Tab 或逗号分隔（含引号转义）"
                      }
                      className="min-h-20 text-xs"
                      onChange={(event) => {
                        const next = event.target.value
                        setRows(next)
                        scheduleDebouncedCommit(() => commitTableValues(columns, next))
                      }}
                      onBlur={commitTable}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={disabledStyle}
                      className="h-6 w-full rounded-[2px]"
                      onClick={commitTable}
                    >
                      应用表格数据
                    </Button>
                  </div>
                </PanelOptionRow>

                {preset.kind === "tableIndex" && (
                  <>
                    <PanelOptionRow label="序号列表头" disabled={disabledStyle}>
                      <Input
                        value={tblCfg.indexHeader ?? "序号"}
                        disabled={disabledStyle}
                        aria-label="序号列表头"
                        className="h-6 rounded-[2px] text-xs"
                        onChange={(e) =>
                          commit({ tableConfig: { ...tblCfg, indexHeader: e.target.value } })
                        }
                      />
                    </PanelOptionRow>
                    <PanelOptionRow label="起始序号/列宽" disabled={disabledStyle}>
                      <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                        <ValidatedNumberInput
                          id="text-tbl-idx-start"
                          value={tblCfg.indexStart ?? 1}
                          min={0}
                          max={9999}
                          step={1}
                          integer
                          disabled={disabledStyle}
                          ariaLabel="起始序号"
                          onCommit={(next) =>
                            commit({ tableConfig: { ...tblCfg, indexStart: next } })
                          }
                        />
                        <ValidatedNumberInput
                          id="text-tbl-idx-width"
                          value={tblCfg.indexWidth ?? 0}
                          min={0}
                          max={200}
                          step={4}
                          integer
                          suffix="px"
                          disabled={disabledStyle}
                          ariaLabel="序号列宽"
                          onCommit={(next) =>
                            commit({ tableConfig: { ...tblCfg, indexWidth: next } })
                          }
                        />
                      </div>
                    </PanelOptionRow>
                  </>
                )}

                {preset.kind !== "report" && (
                  <>
                    <PanelOptionRow
                      label="完整网格线"
                      disabled={disabledStyle}
                      controlClassName="justify-end"
                    >
                      <InlineSwitch
                        checked={tblCfg.showGrid === true}
                        disabled={disabledStyle}
                        ariaLabel="完整网格线"
                        onChange={(checked) =>
                          commit({ tableConfig: { ...tblCfg, showGrid: checked } })
                        }
                      />
                    </PanelOptionRow>
                    <PanelOptionRow
                      label="显示选框列"
                      disabled={disabledStyle}
                      controlClassName="justify-end"
                    >
                      <InlineSwitch
                        checked={tblCfg.showCheckbox === true}
                        disabled={disabledStyle}
                        ariaLabel="显示选框列"
                        onChange={(checked) =>
                          commit({ tableConfig: { ...tblCfg, showCheckbox: checked } })
                        }
                      />
                    </PanelOptionRow>
                    <PanelOptionRow
                      label="显示统计行"
                      disabled={disabledStyle}
                      controlClassName="justify-end"
                    >
                      <InlineSwitch
                        checked={tblCfg.showSummary === true}
                        disabled={disabledStyle}
                        ariaLabel="显示统计行"
                        onChange={(checked) =>
                          commit({ tableConfig: { ...tblCfg, showSummary: checked } })
                        }
                      />
                    </PanelOptionRow>
                    <PanelOptionRow label="操作列文案" disabled={disabledStyle}>
                      <Input
                        value={tblCfg.actionColumnLabel ?? ""}
                        placeholder="留空不显示（如 详情）"
                        disabled={disabledStyle}
                        aria-label="操作列文案"
                        className="h-6 rounded-[2px] text-xs"
                        onChange={(e) =>
                          commit({
                            tableConfig: { ...tblCfg, actionColumnLabel: e.target.value },
                          })
                        }
                      />
                    </PanelOptionRow>
                    <PanelOptionRow label="分页条数/页码" disabled={disabledStyle}>
                      <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                        <ValidatedNumberInput
                          id="text-tbl-page-size"
                          value={tblCfg.pageSize ?? 0}
                          min={0}
                          max={200}
                          step={5}
                          integer
                          disabled={disabledStyle}
                          ariaLabel="每页条数"
                          onCommit={(next) =>
                            commit({
                              tableConfig: { ...tblCfg, pageSize: next, currentPage: 0 },
                            })
                          }
                        />
                        <ValidatedNumberInput
                          id="text-tbl-page-idx"
                          value={(tblCfg.currentPage ?? 0) + 1}
                          min={1}
                          max={999}
                          step={1}
                          integer
                          disabled={disabledStyle || !(tblCfg.pageSize && tblCfg.pageSize > 0)}
                          ariaLabel="当前页码"
                          onCommit={(next) =>
                            commit({
                              tableConfig: {
                                ...tblCfg,
                                currentPage: Math.max(0, next - 1),
                              },
                            })
                          }
                        />
                      </div>
                    </PanelOptionRow>
                  </>
                )}

                <ColorPickerRow
                  id="text-tbl-header-bg"
                  label="表头背景"
                  value={tblCfg.headerBg ?? ""}
                  fallbackHex={preset.kind === "report" ? "#e6f4e0" : "#2c6bb2"}
                  disabled={disabledStyle}
                  onChange={(hex) => commit({ tableConfig: { ...tblCfg, headerBg: hex } })}
                />
                <ColorPickerRow
                  id="text-tbl-header-color"
                  label="表头文字"
                  value={tblCfg.headerColor ?? ""}
                  fallbackHex={preset.kind === "report" ? "#323c3f" : "#ffffff"}
                  disabled={disabledStyle}
                  onChange={(hex) => commit({ tableConfig: { ...tblCfg, headerColor: hex } })}
                />
                <ColorPickerRow
                  id="text-tbl-row-color"
                  label="正文文字"
                  value={tblCfg.rowColor ?? ""}
                  fallbackHex={preset.kind === "report" ? "#323c3f" : "#e2effb"}
                  disabled={disabledStyle}
                  onChange={(hex) => commit({ tableConfig: { ...tblCfg, rowColor: hex } })}
                />
                <ColorPickerRow
                  id="text-tbl-border-color"
                  label="网格线颜色"
                  value={tblCfg.borderColor ?? ""}
                  fallbackHex={preset.kind === "report" ? "#c3c9c2" : "#3a536d"}
                  disabled={disabledStyle}
                  onChange={(hex) => commit({ tableConfig: { ...tblCfg, borderColor: hex } })}
                />

                {preset.kind === "report" && (
                  <div className="flex flex-col gap-1.5 rounded-[2px] border border-border bg-card p-2">
                    <span className="text-[11px] font-medium text-foreground">
                      报表单元格合并（行/列从 0 起）
                    </span>
                    <div className="grid grid-cols-4 gap-1">
                      <Input
                        type="number"
                        min={0}
                        value={mergeDraft.row}
                        disabled={disabledStyle}
                        aria-label="合并起始行"
                        title="起始行"
                        className="h-6 rounded-[2px] px-1 text-xs"
                        onChange={(e) =>
                          setMergeDraft((m) => ({ ...m, row: Math.max(0, Number(e.target.value) || 0) }))
                        }
                      />
                      <Input
                        type="number"
                        min={0}
                        value={mergeDraft.col}
                        disabled={disabledStyle}
                        aria-label="合并起始列"
                        title="起始列"
                        className="h-6 rounded-[2px] px-1 text-xs"
                        onChange={(e) =>
                          setMergeDraft((m) => ({ ...m, col: Math.max(0, Number(e.target.value) || 0) }))
                        }
                      />
                      <Input
                        type="number"
                        min={1}
                        value={mergeDraft.rowSpan}
                        disabled={disabledStyle}
                        aria-label="合并跨行数"
                        title="跨行数"
                        className="h-6 rounded-[2px] px-1 text-xs"
                        onChange={(e) =>
                          setMergeDraft((m) => ({
                            ...m,
                            rowSpan: Math.max(1, Number(e.target.value) || 1),
                          }))
                        }
                      />
                      <Input
                        type="number"
                        min={1}
                        value={mergeDraft.colSpan}
                        disabled={disabledStyle}
                        aria-label="合并跨列数"
                        title="跨列数"
                        className="h-6 rounded-[2px] px-1 text-xs"
                        onChange={(e) =>
                          setMergeDraft((m) => ({
                            ...m,
                            colSpan: Math.max(1, Number(e.target.value) || 1),
                          }))
                        }
                      />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={disabledStyle}
                      className="h-6 w-full rounded-[2px]"
                      onClick={() => {
                        const prev = reportCfg.mergedCells ?? []
                        commit({
                          reportConfig: {
                            ...reportCfg,
                            mergedCells: [...prev, { ...mergeDraft }],
                          },
                        })
                      }}
                    >
                      添加合并区域
                    </Button>
                    {(reportCfg.mergedCells ?? []).map((m, idx) => (
                      <div
                        key={`${m.row}-${m.col}-${idx}`}
                        className="flex items-center justify-between text-[11px] text-muted-foreground"
                      >
                        <span>
                          R{m.row}C{m.col} ({m.rowSpan}×{m.colSpan})
                        </span>
                        <button
                          type="button"
                          disabled={disabledStyle}
                          className="text-destructive hover:underline"
                          onClick={() => {
                            const next = (reportCfg.mergedCells ?? []).filter((_, i) => i !== idx)
                            commit({ reportConfig: { ...reportCfg, mergedCells: next } })
                          }}
                        >
                          移除
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
            {preset.kind === "wordCloud" && (
              <>
                <PanelOptionRow label="词条" disabled={disabledStyle}>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <Textarea
                      rows={6}
                      value={words}
                      disabled={disabledStyle}
                      aria-label="词云词条"
                      className="min-h-20 text-xs"
                      onChange={(event) => {
                        const next = event.target.value
                        setWords(next)
                        scheduleDebouncedCommit(() => commitWordsValues(next))
                      }}
                      onBlur={commitWords}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={disabledStyle}
                      className="h-6 w-full rounded-[2px]"
                      onClick={commitWords}
                    >
                      应用词云数据
                    </Button>
                  </div>
                </PanelOptionRow>
                <PanelOptionRow label="图形形状" disabled={disabledStyle}>
                  <Select
                    value={cloudCfg.shape ?? "ellipse"}
                    disabled={disabledStyle}
                    onValueChange={(val) =>
                      commit({
                        wordCloudConfig: {
                          ...cloudCfg,
                          shape: val as NonNullable<WidgetConfig["wordCloudConfig"]>["shape"],
                        },
                      })
                    }
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="词云形状"
                      className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        {CLOUD_SHAPE_OPTIONS.map(([v, l]) => (
                          <SelectItem key={v} value={v} className="text-xs">
                            {l}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </PanelOptionRow>
                <PanelOptionRow label="词条角度" disabled={disabledStyle}>
                  <ToggleInline
                    options={[
                      ["mixed", "横竖混排"],
                      ["horizontal", "仅水平"],
                    ]}
                    value={cloudCfg.angleMode ?? "mixed"}
                    disabled={disabledStyle}
                    onChange={(val) =>
                      commit({
                        wordCloudConfig: {
                          ...cloudCfg,
                          angleMode: val as "mixed" | "horizontal",
                        },
                      })
                    }
                  />
                </PanelOptionRow>
                <PanelOptionRow label="内边距" disabled={disabledStyle}>
                  <ValidatedNumberInput
                    id="text-cloud-padding"
                    value={cloudCfg.padding ?? 4}
                    min={0}
                    max={40}
                    step={1}
                    integer
                    suffix="px"
                    disabled={disabledStyle}
                    ariaLabel="词云内边距"
                    onCommit={(next) =>
                      commit({ wordCloudConfig: { ...cloudCfg, padding: next } })
                    }
                  />
                </PanelOptionRow>
                <PanelOptionRow
                  label="悬停提示"
                  disabled={disabledStyle}
                  controlClassName="justify-end"
                >
                  <InlineSwitch
                    checked={cloudCfg.showTooltip !== false}
                    disabled={disabledStyle}
                    ariaLabel="词云悬停提示"
                    onChange={(checked) =>
                      commit({ wordCloudConfig: { ...cloudCfg, showTooltip: checked } })
                    }
                  />
                </PanelOptionRow>
                <PanelOptionRow label="数据色板" disabled={disabledStyle}>
                  <Input
                    value={cloudColorsText}
                    placeholder="#4b9eff, #3ddbb5, #e8b04b"
                    disabled={disabledStyle}
                    aria-label="词云数据色板"
                    className="h-6 rounded-[2px] text-xs"
                    onChange={(e) => {
                      const raw = e.target.value
                      setCloudColorsText(raw)
                      const parsed = raw
                        .split(/[,，\s]+/)
                        .map((s) => s.trim())
                        .filter((s) => /^#[0-9a-f]{3,8}$/i.test(s))
                      commit({
                        wordCloudConfig: {
                          ...cloudCfg,
                          colors: parsed.length > 0 ? parsed : undefined,
                        },
                      })
                    }}
                  />
                </PanelOptionRow>
              </>
            )}
            <PanelOptionRow
              label="文本排列"
              disabled={disabledStyle}
              roleDescriptor={{
                optionPaths: ["textAlign"],
                valueKind: "string",
                currentValue: draft.textAlign ?? "left",
                defaultValue: "left",
                onApplyValue: (val) =>
                  commit({ textAlign: String(val ?? "left") as WidgetConfig["textAlign"] }),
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
                currentValue:
                  typeof draft.textOverflow === "string" ? draft.textOverflow : "truncate",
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
            commit(
              {
                fontFamily: defaults.fontFamily,
                fontSize: preset.fontSize,
                fontSpacing: defaults.fontSpacing,
                fontIndent: defaults.fontIndent,
                lineHeight: undefined,
                textColor: undefined,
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
              },
              { fontSize: preset.fontSize },
            )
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
                    value={effectiveFontSize}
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
                <ColorPickerRow
                  id="text-font-color"
                  label="文字颜色"
                  value={font.textColor ?? ""}
                  fallbackHex="#e2effb"
                  disabled={disabledStyle}
                  onChange={(hex) => fontPatch({ textColor: hex })}
                  onReset={() => fontPatch({ textColor: undefined })}
                />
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
                {preset.kind === "multiline" && (
                  <PanelOptionRow label="行高倍率" disabled={disabledStyle}>
                    <ValidatedNumberInput
                      id="text-line-height"
                      value={typeof font.lineHeight === "number" && font.lineHeight > 0 ? font.lineHeight : 1.4}
                      min={0.8}
                      max={4}
                      step={0.1}
                      disabled={disabledStyle}
                      ariaLabel="行高倍率"
                      onCommit={(next) => fontPatch({ lineHeight: next })}
                    />
                  </PanelOptionRow>
                )}
                <PanelOptionRow
                  label="文字倾斜"
                  disabled={disabledStyle}
                  controlClassName="justify-end"
                >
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
                    options={[
                      ["top", "顶部"],
                      ["middle", "居中"],
                      ["bottom", "底部"],
                    ]}
                    value={typeof draft.vAlign === "string" ? draft.vAlign : "middle"}
                    disabled={disabledStyle}
                    onChange={(value) => commit({ vAlign: value })}
                  />
                </PanelOptionRow>
              </>
            )}
            {tab === 1 && (
              <>
                <ColorPickerRow
                  id="text-glow-color"
                  label="外发光颜色"
                  value={typeof font.glowColor === "string" ? font.glowColor : ""}
                  fallbackHex="#38bdf8"
                  disabled={disabledStyle}
                  onChange={(hex) => glowPatch({ glowColor: hex })}
                  onReset={() => glowPatch({ glowColor: undefined })}
                />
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
                <ColorPickerRow
                  id="text-shadow-color"
                  label="投影颜色"
                  value={typeof font.shadowColor === "string" ? font.shadowColor : ""}
                  fallbackHex="#000000"
                  disabled={disabledStyle}
                  onChange={(hex) => glowPatch({ shadowColor: hex })}
                  onReset={() => glowPatch({ shadowColor: undefined })}
                />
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
            <PanelOptionRow
              label="播放动画"
              disabled={disabledStyle}
              controlClassName="justify-end"
            >
              <InlineSwitch
                checked={draft.playAnimation === true}
                disabled={disabledStyle}
                ariaLabel="播放动画"
                onChange={(checked) => commit({ playAnimation: checked })}
              />
            </PanelOptionRow>
            <PanelOptionRow label="动画类型" disabled={disabledStyle}>
              <ToggleInline
                options={[
                  ["scroll", "滚动"],
                  ["carousel", "轮播"],
                  ["blink", "闪烁"],
                ]}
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
                value={typeof draft.animationDelaySec === "number" ? draft.animationDelaySec : 0}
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
                value={
                  typeof draft.animationDurationSec === "number" ? draft.animationDurationSec : 4
                }
                min={0.5}
                max={60}
                step={0.5}
                suffix="秒"
                disabled={disabledStyle}
                ariaLabel="单个动画持续时长"
                onCommit={(next) => commit({ animationDurationSec: next })}
              />
            </PanelOptionRow>
            <PanelOptionRow
              label="循环播放动画"
              disabled={disabledStyle}
              controlClassName="justify-end"
            >
              <InlineSwitch
                checked={draft.animationLoop !== false}
                disabled={disabledStyle}
                ariaLabel="循环播放动画"
                onChange={(checked) => commit({ animationLoop: checked })}
              />
            </PanelOptionRow>
          </div>
        </InspectorSection>
      )
    }

    if (id === "size-position") {
      if (isInsideFluid) return null
      const widthPx = Math.round(layer.size[0] * boardPixelsPerUnit)
      const heightPx = Math.round(layer.size[2] * boardPixelsPerUnit)
      const xPx = Math.round(layer.center[0] * boardPixelsPerUnit)
      const yPx = Math.round(layer.center[2] * boardPixelsPerUnit)
      const lockAspect = draft.lockAspectRatio === true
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
                {widthPx} × {heightPx} px
              </span>
            </PanelOptionRow>
            <PanelOptionRow
              label="锁定宽高比"
              disabled={disabledStyle}
              controlClassName="justify-end"
            >
              <InlineSwitch
                checked={lockAspect}
                disabled={disabledStyle}
                ariaLabel="锁定宽高比"
                onChange={(checked) => commit({ lockAspectRatio: checked })}
              />
            </PanelOptionRow>
            <PanelOptionRow label="宽度" disabled={disabledStyle}>
              <ValidatedNumberInput
                id="text-size-w"
                value={widthPx}
                min={1}
                max={3840}
                step={1}
                integer
                suffix="px"
                disabled={disabledStyle}
                ariaLabel="组件宽度"
                onCommit={(px) => {
                  const size: Vector = [...layer.size]
                  const prevW = Math.max(1, widthPx)
                  size[0] = Math.max(0.01, px / boardPixelsPerUnit)
                  if (lockAspect) {
                    const nextH = Math.max(1, Math.round((heightPx * px) / prevW))
                    size[2] = Math.max(0.01, nextH / boardPixelsPerUnit)
                  }
                  onUpdateLayer(layer.id, { size })
                }}
              />
            </PanelOptionRow>
            <PanelOptionRow label="高度" disabled={disabledStyle}>
              <ValidatedNumberInput
                id="text-size-h"
                value={heightPx}
                min={1}
                max={2160}
                step={1}
                integer
                suffix="px"
                disabled={disabledStyle}
                ariaLabel="组件高度"
                onCommit={(px) => {
                  const size: Vector = [...layer.size]
                  const prevH = Math.max(1, heightPx)
                  size[2] = Math.max(0.01, px / boardPixelsPerUnit)
                  if (lockAspect) {
                    const nextW = Math.max(1, Math.round((widthPx * px) / prevH))
                    size[0] = Math.max(0.01, nextW / boardPixelsPerUnit)
                  }
                  onUpdateLayer(layer.id, { size })
                }}
              />
            </PanelOptionRow>
            <PanelOptionRow label="组件位置" disabled={disabledStyle}>
              <span className="text-[11px] text-muted-foreground">
                X {xPx} · Y {yPx} px
              </span>
            </PanelOptionRow>
            <PanelOptionRow label="位置 X / Y" disabled={disabledStyle}>
              <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                <ValidatedNumberInput
                  id="text-pos-x"
                  value={xPx}
                  min={-10000}
                  max={10000}
                  step={1}
                  integer
                  suffix="px"
                  disabled={disabledStyle}
                  ariaLabel="位置 X"
                  onCommit={(px) => {
                    const center: Vector = [...layer.center]
                    center[0] = px / boardPixelsPerUnit
                    onUpdateLayer(layer.id, { center })
                  }}
                />
                <ValidatedNumberInput
                  id="text-pos-y"
                  value={yPx}
                  min={-10000}
                  max={10000}
                  step={1}
                  integer
                  suffix="px"
                  disabled={disabledStyle}
                  ariaLabel="位置 Y"
                  onCommit={(px) => {
                    const center: Vector = [...layer.center]
                    center[2] = px / boardPixelsPerUnit
                    onUpdateLayer(layer.id, { center })
                  }}
                />
              </div>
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
                <SelectTrigger
                  size="sm"
                  aria-label="横向布局"
                  className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectGroup>
                    {SHANHAIBI_RESPONSIVE_X_OPTIONS.map(([value, label]) => (
                      <SelectItem key={value} value={value} className="text-xs">
                        {label}
                      </SelectItem>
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
                <SelectTrigger
                  size="sm"
                  aria-label="纵向布局"
                  className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectGroup>
                    {SHANHAIBI_RESPONSIVE_Y_OPTIONS.map(([value, label]) => (
                      <SelectItem key={value} value={value} className="text-xs">
                        {label}
                      </SelectItem>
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
          onReset={() =>
            commit(
              { showBorder: false, borderStyle: "solid" },
              { borderColor: null, borderWidth: 0, borderRadius: 0 },
            )
          }
        >
          <div className="panel-body">
            <PanelOptionRow label="边框样式" disabled={disabledStyle}>
              <ToggleInline
                options={BORDER_STYLE_OPTIONS}
                value={draft.borderStyle ?? "solid"}
                disabled={disabledStyle}
                onChange={(val) =>
                  commit({
                    showBorder: val !== "none",
                    borderStyle: val as NonNullable<WidgetConfig["borderStyle"]>,
                  })
                }
              />
            </PanelOptionRow>
            <ColorPickerRow
              id="text-border-color"
              label="边框颜色"
              value={layer.borderColor ?? ""}
              fallbackHex="#2e3a4b"
              disabled={disabledStyle}
              onChange={(hex) =>
                onUpdateLayer(layer.id, {
                  borderColor: hex,
                  borderWidth:
                    layer.borderWidth && layer.borderWidth > 0 ? layer.borderWidth : 1,
                })
              }
              onReset={() => onUpdateLayer(layer.id, { borderColor: null })}
            />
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
          onReset={() =>
            commit(
              {
                showBackground: false,
                panelBackgroundImage: "",
                backgroundFillMode: "stretch",
                backdropBlurPx: 0,
              },
              { panelBackground: null },
            )
          }
        >
          <div className="panel-body">
            <ColorPickerRow
              id="text-bg-color"
              label="背景颜色"
              value={layer.panelBackground ?? ""}
              fallbackHex="#141923"
              disabled={disabledStyle}
              onChange={(hex) =>
                commit({ showBackground: true }, { panelBackground: hex })
              }
              onReset={() => onUpdateLayer(layer.id, { panelBackground: null })}
            />
            <PanelOptionRow label="背景图片" disabled={disabledStyle}>
              <Input
                value={draft.panelBackgroundImage ?? ""}
                placeholder="https://... 或本地图片 URL"
                disabled={disabledStyle}
                aria-label="背景图片地址"
                className="h-6 min-w-0 flex-1 rounded-[2px] text-xs"
                onChange={(event) =>
                  commit({
                    showBackground: true,
                    panelBackgroundImage: event.target.value,
                  })
                }
              />
            </PanelOptionRow>
            <PanelOptionRow label="填充方式" disabled={disabledStyle}>
              <ToggleInline
                options={BG_FIT_OPTIONS}
                value={draft.backgroundFillMode ?? "stretch"}
                disabled={disabledStyle}
                onChange={(val) =>
                  commit({
                    backgroundFillMode: val as WidgetConfig["backgroundFillMode"],
                  })
                }
              />
            </PanelOptionRow>
            <PanelOptionRow label="背景模糊" disabled={disabledStyle}>
              <ValidatedNumberInput
                id="text-bg-blur"
                value={draft.backdropBlurPx ?? 0}
                min={0}
                max={100}
                step={1}
                integer
                suffix="px"
                disabled={disabledStyle}
                ariaLabel="背景模糊"
                onCommit={(next) => commit({ showBackground: true, backdropBlurPx: next })}
              />
            </PanelOptionRow>
          </div>
        </InspectorSection>
      )
    }

    if (id === "cover") {
      const coverUrl = draft.coverDataUrl || layer.coverDataUrl || ""
      return (
        <InspectorSection
          key="cover"
          title="组件封面"
          open={isOpen("cover") ?? false}
          onOpenChange={(open) => setOpen("cover", open)}
        >
          <div className="panel-body">
            <PanelOptionRow
              label="截图"
              tooltip={SHANHAIBI_TOOLTIPS.widgetCover}
              disabled={disabledStyle}
            >
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={disabledStyle || capturingCover}
                  className="h-6 rounded-[2px] border border-input bg-background px-2 text-xs transition-colors hover:border-ring"
                  onClick={async () => {
                    setCapturingCover(true)
                    try {
                      let url = onCaptureCover ? await onCaptureCover(layer.id) : undefined
                      if (!url) {
                        const canvas = document.querySelector("canvas")
                        if (canvas instanceof HTMLCanvasElement && canvas.width > 0) {
                          url = canvas.toDataURL("image/png")
                        }
                      }
                      if (url) {
                        commit({ coverDataUrl: url }, { coverDataUrl: url })
                      }
                    } catch {
                      // 忽略跨域污染
                    } finally {
                      setCapturingCover(false)
                    }
                  }}
                >
                  {capturingCover ? "截屏中..." : "截屏"}
                </button>
                {coverUrl ? (
                  <button
                    type="button"
                    disabled={disabledStyle}
                    className="h-6 rounded-[2px] border border-input bg-background px-1.5 text-[11px] text-muted-foreground hover:text-destructive"
                    onClick={() => commit({ coverDataUrl: undefined }, { coverDataUrl: undefined })}
                  >
                    清除
                  </button>
                ) : null}
              </div>
            </PanelOptionRow>
            {coverUrl ? (
              <div className="overflow-hidden rounded-[2px] border border-border bg-card p-1">
                <img
                  src={coverUrl}
                  alt="组件封面预览"
                  className="h-20 w-full object-contain"
                />
              </div>
            ) : null}
          </div>
        </InspectorSection>
      )
    }

    return null
  }

  const sectionIds = [
    "basic",
    "fonts",
    "animation",
    "size-position",
    "responsive",
    "border",
    "background",
    "cover",
  ]

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      <div className="flex flex-col gap-0.5 border-b border-border bg-card px-2.5 py-2">
        <span className="truncate text-[13px] font-medium text-foreground">
          {draft.title || layer.name || "文本"}
        </span>
        <span className="truncate text-[11px] leading-4 text-muted-foreground">文本组件</span>
      </div>
      {sectionIds.map((id) => renderSection(id))}
      {notice && <div className="px-2.5 py-1 text-[11px] text-amber-400">{notice}</div>}
      {error && (
        <div role="alert" className="px-2.5 py-1.5 text-[11px] text-destructive">
          {error}
        </div>
      )}
    </div>
  )
}
