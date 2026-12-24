import { useEffect, useRef, useState, type ReactNode } from "react"
import {
  ChevronDown,
  Copy,
  Eraser,
  LayoutGrid,
  List,
  Lock,
  Plus,
  Trash2,
  Unlock,
  X,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { GroupFlowChildSize } from "@/components/inspector/GroupFlowControls"
import {
  HelpTip,
  InspectorSection,
  SHANHAIBI_TOOLTIPS,
  ValidatedNumberInput,
  ColorPickerRow,
  PropertyRow,
  SectionCaret,
  normalizeSixHex,
  type PropertyQuickAction,
} from "./primitives"
import type { OptionRoleDescriptor } from "@/components/inspector/OptionRoleMenu"
import {
  SHANHAIBI_RESPONSIVE_X_OPTIONS,
  SHANHAIBI_RESPONSIVE_Y_OPTIONS,
  normalizeResponsiveX,
  normalizeResponsiveY,
  useIsInsideFluidContainer,
} from "@/lib/boardResponsiveLayout"
import { ColorPickerPopover, isCssGradientColor } from "@/components/inspector/ColorPickerPopover"
import {
  chartSettingKeys,
  chartColorCount,
} from "@/vendor/data-wind/data/chartCatalog"
import { columnTextFontFamilies, columnTextFontFamilyOption } from "@/vendor/data-wind/data/columnChart"
import type { WidgetKind } from "@/vendor/data-wind/data/editor"
import { chartPaddingOrder } from "@/vendor/data-wind/data/chartCatalog"
import type { ChartField, ChartFieldGroup } from "./chartConfigSchema"
import { chartSections, extendedKeys } from "./chartSections"
import { kitSections } from "./chartKitSections"
import { deleteChartKeys, getChartKitInfo, mergeChartPatch } from "./chartKitMeta"
import { ConditionStyleModal, type ColorConditionRuleDraft } from "@/components/modals/ConditionStyleModal"
import { PropertyAnimModal, type PropertyAnimConfig } from "@/components/modals/PropertyAnimModal"
import type { DataConditionDef } from "@/lib/api"
import { boardHeight, boardHeightPx, boardPixelsPerUnit, boardWidth, boardWidthPx } from "@/lib/boardGeometry"
import type { EditableLayer } from "@/lib/editorTypes"
import { colorHex, hexToRgb } from "@/lib/editorTypes"
import { IMAGE_UPLOAD_ACCEPT, uploadImageAsDataUrl } from "@/lib/imageUpload"
import { defaultBoardLayerSize } from "@/lib/presetDefaults"
import type { Vector } from "@/lib/projects"
import { cn } from "@/lib/utils"

type RecordValue = Record<string, unknown>

const record = (input: unknown): RecordValue =>
  input !== null && typeof input === "object" && !Array.isArray(input)
    ? (input as RecordValue)
    : {}

function getIn(source: RecordValue, path: string): unknown {
  return path
    .split(".")
    .filter(Boolean)
    .reduce<unknown>((value, key) => {
      if (["__proto__", "constructor", "prototype"].includes(key)) return undefined
      return value && typeof value === "object" ? (value as RecordValue)[key] : undefined
    }, source)
}

function setIn(source: RecordValue, path: string, value: unknown): RecordValue {
  const keys = path.split(".").filter(Boolean)
  if (!keys.length) return source
  const next: RecordValue = { ...source }
  let cursor: RecordValue = next
  for (let index = 0; index < keys.length - 1; index += 1) {
    const key = keys[index]!
    const nextKey = keys[index + 1]!
    const child = cursor[key]
    // 数字路径段使用数组承载（与渲染端的数组消费方式一致）
    const isArrayBranch = /^\d+$/.test(nextKey)
    const branch = isArrayBranch
      ? Array.isArray(child) ? [...child] : []
      : child && typeof child === "object" && !Array.isArray(child)
      ? { ...(child as RecordValue) }
      : {}
    cursor[key] = branch
    cursor = branch as RecordValue
  }
  const last = keys.at(-1)!
  if (value === undefined) delete cursor[last]
  else cursor[last] = value
  return next
}

function readSvgAttr(attrs: string, name: string): string {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i")
  const match = attrs.match(re)
  return (match?.[1] ?? match?.[2] ?? "").trim()
}

function parseSvgNumber(attrs: string, name: string, fallback = 0): number {
  const raw = readSvgAttr(attrs, name)
  if (!raw) return fallback
  const num = Number.parseFloat(raw)
  return Number.isFinite(num) ? num : fallback
}

function formatSvgCoord(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(4)))
}

/** Extracts an SVG path `d` string from uploaded `<svg>` markup or primitive shape elements. */
export function extractSvgPathFromMarkup(svgMarkup: string): string {
  const cleaned = svgMarkup.replace(/<(defs|clipPath|mask)\b[\s\S]*?<\/\1>/gi, "")
  const segments: string[] = []
  for (const match of cleaned.matchAll(/<(path|polygon|polyline|line|rect|circle|ellipse)\b([^>]*?)\/?>/gi)) {
    const tag = match[1]!.toLowerCase()
    const attrs = match[2] ?? ""
    if (tag === "path") {
      const d = readSvgAttr(attrs, "d")
      if (d) segments.push(d)
    } else if (tag === "polygon" || tag === "polyline") {
      const nums = readSvgAttr(attrs, "points").match(/-?\d*\.?\d+(?:e[+-]?\d+)?/gi) ?? []
      if (nums.length >= 4) {
        const pts: string[] = []
        for (let i = 0; i + 1 < nums.length; i += 2) {
          pts.push(`${i === 0 ? "M" : "L"}${nums[i]} ${nums[i + 1]}`)
        }
        if (tag === "polygon") pts.push("Z")
        segments.push(pts.join(" "))
      }
    } else if (tag === "line") {
      const x1 = parseSvgNumber(attrs, "x1")
      const y1 = parseSvgNumber(attrs, "y1")
      const x2 = parseSvgNumber(attrs, "x2")
      const y2 = parseSvgNumber(attrs, "y2")
      segments.push(`M${formatSvgCoord(x1)} ${formatSvgCoord(y1)} L${formatSvgCoord(x2)} ${formatSvgCoord(y2)}`)
    } else if (tag === "rect") {
      const x = parseSvgNumber(attrs, "x")
      const y = parseSvgNumber(attrs, "y")
      const w = parseSvgNumber(attrs, "width")
      const h = parseSvgNumber(attrs, "height")
      if (w > 0 && h > 0) {
        segments.push(
          `M${formatSvgCoord(x)} ${formatSvgCoord(y)} L${formatSvgCoord(x + w)} ${formatSvgCoord(y)} L${formatSvgCoord(x + w)} ${formatSvgCoord(y + h)} L${formatSvgCoord(x)} ${formatSvgCoord(y + h)} Z`,
        )
      }
    } else if (tag === "circle") {
      const cx = parseSvgNumber(attrs, "cx")
      const cy = parseSvgNumber(attrs, "cy")
      const r = parseSvgNumber(attrs, "r")
      if (r > 0) {
        const rs = formatSvgCoord(r)
        segments.push(
          `M${formatSvgCoord(cx - r)} ${formatSvgCoord(cy)} A${rs} ${rs} 0 1 0 ${formatSvgCoord(cx + r)} ${formatSvgCoord(cy)} A${rs} ${rs} 0 1 0 ${formatSvgCoord(cx - r)} ${formatSvgCoord(cy)} Z`,
        )
      }
    } else if (tag === "ellipse") {
      const cx = parseSvgNumber(attrs, "cx")
      const cy = parseSvgNumber(attrs, "cy")
      const rx = parseSvgNumber(attrs, "rx")
      const ry = parseSvgNumber(attrs, "ry")
      if (rx > 0 && ry > 0) {
        const rxs = formatSvgCoord(rx)
        const rys = formatSvgCoord(ry)
        segments.push(
          `M${formatSvgCoord(cx - rx)} ${formatSvgCoord(cy)} A${rxs} ${rys} 0 1 0 ${formatSvgCoord(cx + rx)} ${formatSvgCoord(cy)} A${rxs} ${rys} 0 1 0 ${formatSvgCoord(cx - rx)} ${formatSvgCoord(cy)} Z`,
        )
      }
    }
  }
  return segments.join(" ")
}

const FONT_FAMILY_OPTIONS = columnTextFontFamilies

/* 响应式布局五态选项（与山海鲸 v4.7.14 一致：左/右/居中/左右/缩放、上/下/居中/上下/缩放） */
const RESPONSIVE_X_OPTIONS = SHANHAIBI_RESPONSIVE_X_OPTIONS
const RESPONSIVE_Y_OPTIONS = SHANHAIBI_RESPONSIVE_Y_OPTIONS

/* 大小&位置坐标轴（与 InspectorPanel 的看板轴一致） */
const POSITION_AXES = [
  {
    index: 0 as const, label: "X", suffix: "px", integer: true,
    min: -boardWidthPx / 2, max: boardWidthPx / 2,
    minUnit: -boardWidth / 2, maxUnit: boardWidth / 2,
    toDisplay: (u: number) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d: number) => Math.max(-boardWidth / 2, Math.min(boardWidth / 2, d / boardPixelsPerUnit)),
  },
  {
    index: 2 as const, label: "Y", suffix: "px", integer: true,
    min: -boardHeightPx / 2, max: boardHeightPx / 2,
    minUnit: -boardHeight / 2, maxUnit: boardHeight / 2,
    toDisplay: (u: number) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d: number) => Math.max(-boardHeight / 2, Math.min(boardHeight / 2, d / boardPixelsPerUnit)),
  },
]
const SIZE_AXES = [
  {
    index: 0 as const, label: "宽", suffix: "px", integer: true,
    min: 1, max: boardWidthPx, minUnit: 0.000001, maxUnit: boardWidth,
    toDisplay: (u: number) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d: number) => Math.max(0.000001, Math.min(boardWidth, d / boardPixelsPerUnit)),
  },
  {
    index: 2 as const, label: "高", suffix: "px", integer: true,
    min: 1, max: boardHeightPx, minUnit: 0.000001, maxUnit: boardHeight,
    toDisplay: (u: number) => Math.round(u * boardPixelsPerUnit),
    fromDisplay: (d: number) => Math.max(0.000001, Math.min(boardHeight, d / boardPixelsPerUnit)),
  },
]

/* ------------------------------------------------------------------ */
/* 子标签页（山海鲸蓝色下划线样式）                                        */
/* ------------------------------------------------------------------ */

function PanelTabs({
  tabs,
  active,
  onChange,
  arrows = false,
}: {
  tabs: readonly string[]
  active: number
  onChange: (index: number) => void
  arrows?: boolean
}) {
  return (
    <div className="flex items-center gap-0.5">
      {arrows && (
        <button
          type="button"
          aria-label="上一个系列"
          className="px-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-30"
          disabled={active <= 0}
          onClick={() => onChange(Math.max(0, active - 1))}
        >
          ‹
        </button>
      )}
      <div className="flex min-w-0 flex-1 items-center overflow-x-auto">
        {tabs.map((tab, index) => (
          <button
            key={tab}
            type="button"
            className={cn(
              "relative shrink-0 px-2 py-1.5 text-xs transition-colors",
              index === active
                ? "font-medium text-primary after:absolute after:inset-x-1.5 after:bottom-0 after:h-0.5 after:rounded-full after:bg-primary"
                : "text-muted-foreground hover:text-foreground"
            )}
            onClick={() => onChange(index)}
          >
            {tab}
          </button>
        ))}
      </div>
      {arrows && (
        <button
          type="button"
          aria-label="下一个系列"
          className="px-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-30"
          disabled={active >= tabs.length - 1}
          onClick={() => onChange(Math.min(tabs.length - 1, active + 1))}
        >
          ›
        </button>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 子分组（带边框的可折叠块，同山海鲸 数据格式/文字样式 样式）               */
/* ------------------------------------------------------------------ */

export function SubGroup({
  title,
  tooltip,
  defaultOpen = true,
  children,
}: {
  title?: string
  tooltip?: string
  defaultOpen?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  if (!title) return <div className="flex flex-col gap-2">{children}</div>
  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      {/* 山海鲸样式：框线子分组（panel-subgroup token） */}
      <div className="panel-subgroup">
        <div className="flex h-8 w-full items-center gap-1 px-2 text-xs text-card-foreground">
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="flex min-w-0 items-center gap-1.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <SectionCaret open={open} />
              <span className="truncate">{title}</span>
            </button>
          </CollapsibleTrigger>
          {tooltip && <HelpTip content={tooltip} />}
        </div>
        <CollapsibleContent>
          <div className="panel-body">{children}</div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  )
}

/* ------------------------------------------------------------------ */
/* 调色板编辑（数据颜色 / 热力色带等数组字段）                              */
/* ------------------------------------------------------------------ */

function ArrayEditor({
  idPrefix,
  value,
  disabled,
  colored,
  onChange,
}: {
  idPrefix: string
  value: readonly unknown[]
  disabled: boolean
  colored: boolean
  onChange: (next: string[]) => void
}) {
  const items = value.map((item) => (typeof item === "string" ? item : ""))
  return (
    <div className="flex flex-wrap items-center gap-1">
      {items.map((item, index) => (
        <Popover key={`${idPrefix}-${index}`}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              aria-label={`第${index + 1}项`}
              className={cn(
                "group flex size-6 items-center justify-center border border-input text-[10px] text-muted-foreground transition-colors hover:border-ring disabled:opacity-50",
                colored && "bg-transparent"
              )}
              style={colored ? { backgroundColor: normalizeSixHex(item) ?? "transparent" } : undefined}
            >
              {!colored && <span className="max-w-5 truncate">{item}</span>}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={6} className="w-auto p-2.5">
            {colored ? (
              <ColorPickerPopover
                value={item}
                onChange={(hex) => onChange(items.map((v, i) => (i === index ? hex : v)))}
              />
            ) : (
              <Input
                value={item}
                disabled={disabled}
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(event) =>
                  onChange(items.map((v, i) => (i === index ? event.target.value : v)))
                }
              />
            )}
            <div className="mt-1.5 flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled || items.length <= 1}
                onClick={() => onChange(items.filter((_, i) => i !== index))}
              >
                <X aria-hidden="true" />
                删除
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      ))}
      <button
        type="button"
        disabled={disabled || items.length >= 64}
        aria-label="添加一项"
        className="flex size-6 items-center justify-center rounded-[2px] border border-dashed border-border text-muted-foreground transition-colors hover:border-ring disabled:opacity-50"
        onClick={() => onChange([...items, colored ? "#1087e4" : ""])}
      >
        <Plus className="size-3" aria-hidden="true" />
      </button>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 字段行                                                               */
/* ------------------------------------------------------------------ */

/** 图片上传字段（独立组件，避免在分支中调用 hooks）。 */
function ImageFieldRow({
  field,
  url,
  disabled,
  onCommit,
  roleDescriptor,
  onReset,
  onQuickAction,
}: {
  field: ChartField
  url: string
  disabled: boolean
  onCommit: (value: unknown) => void
  roleDescriptor?: Partial<OptionRoleDescriptor>
  onReset?: () => void
  onQuickAction?: (action: PropertyQuickAction) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [uploading, setUploading] = useState(false)
  return (
    <PropertyRow
      label={field.label}
      tooltip={field.tooltip}
      disabled={disabled}
      roleDescriptor={roleDescriptor}
      onReset={onReset}
      onQuickAction={onQuickAction}
    >
      <input
        ref={inputRef}
        type="file"
        accept={IMAGE_UPLOAD_ACCEPT}
        className="hidden"
        onChange={async (event) => {
          const file = event.target.files?.[0]
          if (!file) return
          setUploading(true)
          try {
            const dataUrl = await uploadImageAsDataUrl(file, { maxDim: 1920 })
            onCommit(dataUrl)
          } finally {
            setUploading(false)
            event.target.value = ""
          }
        }}
      />
      {/* 山海鲸样式：选择框 + 右侧箭头 */}
      <button
        type="button"
        disabled={disabled || uploading}
        aria-label={field.label}
        className="flex h-6 min-w-0 flex-1 items-center justify-between gap-1 rounded-[2px] border border-input bg-background px-1.5 text-xs text-muted-foreground transition-colors hover:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        onClick={() => inputRef.current?.click()}
      >
        <span className="truncate">{uploading ? "上传中…" : url ? "重新选择文件" : "点击选择文件"}</span>
        <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>
      {url && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={disabled}
          aria-label={`清除${field.label}`}
          onClick={() => onCommit("")}
        >
          <X aria-hidden="true" />
        </Button>
      )}
    </PropertyRow>
  )
}

/** 山海鲸 每条折线独立设置：折线形状 / 平滑线 / 点形状 / 点大小 / 折线粗细，写入 seriesStyles[n]。 */
function LineSeriesStylesEditor({
  chart,
  kind,
  disabled,
  onChange,
}: {
  chart: RecordValue
  kind: string
  disabled: boolean
  onChange: (patch: RecordValue) => void
}) {
  const seriesStyles = (Array.isArray(chart.seriesStyles) ? chart.seriesStyles : []).map(record)
  const count = Math.max(1, chartColorCount(kind as never, chart))
  const [active, setActive] = useState(0)
  const index = Math.min(active, count - 1)
  const current = seriesStyles[index] ?? {}

  const update = (patch: RecordValue) => {
    const next = seriesStyles.map((item) => ({ ...item }))
    while (next.length <= index) next.push({})
    next[index] = { ...next[index]!, ...patch }
    onChange({ seriesStyles: next })
  }

  return (
    <div className="flex flex-col gap-1.5 pt-1">
      <PanelTabs
        tabs={Array.from({ length: count }, (_, i) => `配置${i + 1}`)}
        active={index}
        onChange={setActive}
        arrows
      />
      <PropertyRow label="折线形状" disabled={disabled}>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={typeof current.lineStyle === "string" ? current.lineStyle : (typeof chart.lineStyle === "string" ? chart.lineStyle : "solid")}
          disabled={disabled}
          onValueChange={(value) => {
            if (value) update({ lineStyle: value })
          }}
          className="flex-1"
        >
          <ToggleGroupItem value="solid" className="h-6 flex-1 text-[11px]">实线</ToggleGroupItem>
          <ToggleGroupItem value="dashed" className="h-6 flex-1 text-[11px]">虚线</ToggleGroupItem>
          <ToggleGroupItem value="dotted" className="h-6 flex-1 text-[11px]">点线</ToggleGroupItem>
        </ToggleGroup>
      </PropertyRow>
      <PropertyRow label="平滑线" disabled={disabled}>
        <div className="ml-auto flex items-center gap-1">
          <Switch
            size="sm"
            checked={typeof current.smooth === "boolean" ? current.smooth : Boolean(chart.smooth)}
            disabled={disabled}
            aria-label={`配置${index + 1}平滑线`}
            onCheckedChange={(checked) => update({ smooth: checked })}
          />
        </div>
      </PropertyRow>
      <PropertyRow label="点形状" disabled={disabled}>
        <Select
          value={typeof current.pointShape === "string" ? current.pointShape : (typeof chart.pointShape === "string" ? chart.pointShape : "circleEmpty")}
          disabled={disabled}
          onValueChange={(value) => update({ pointShape: value })}
        >
          <SelectTrigger size="sm" className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6">
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            <SelectGroup>
              {([
                ["circle", "圆点"],
                ["circleEmpty", "空心圆"],
                ["rect", "矩形"],
                ["rectEmpty", "空心矩形"],
                ["triangle", "三角形"],
                ["diamond", "菱形"],
                ["pin", "图钉"],
                ["arrow", "箭头"],
                ["none", "无"],
              ] as const).map(([value, label]) => (
                <SelectItem key={value} value={value} className="text-xs">
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </PropertyRow>
      <PropertyRow label="点大小" htmlFor={`line-series-point-size-${index}`} disabled={disabled}>
        <ValidatedNumberInput
          id={`line-series-point-size-${index}`}
          value={typeof current.pointSize === "number" ? current.pointSize : (typeof chart.linePointDiameter === "number" ? chart.linePointDiameter : 4)}
          min={0}
          max={100}
          step={1}
          suffix="px"
          disabled={disabled}
          ariaLabel={`配置${index + 1}点大小`}
          onCommit={(next) => update({ pointSize: next })}
        />
      </PropertyRow>
      <PropertyRow label="折线粗细" htmlFor={`line-series-width-${index}`} disabled={disabled}>
        <ValidatedNumberInput
          id={`line-series-width-${index}`}
          value={typeof current.lineWidth === "number" ? current.lineWidth : (typeof chart.lineWidth === "number" ? chart.lineWidth : 2)}
          min={0}
          max={50}
          step={1}
          suffix="px"
          disabled={disabled}
          ariaLabel={`配置${index + 1}折线粗细`}
          onCommit={(next) => update({ lineWidth: next })}
        />
      </PropertyRow>
    </div>
  )
}

const RADAR_AXIS_LEGACY_MAP: Readonly<Record<string, string>> = {
  showXAxis: "radarAngleDisplay",
  showAxisLabelX: "radarAngleLabel",
  xLabelOffset: "radarAngleLabelOffset",
  gridStyleX: "radarGridStyle",
  gridWidthX: "radarGridWidth",
  showYAxis: "radarRadiusDisplay",
  showAxisLineY: "radarRadiusLine",
  axisLineStyleY: "radarRadiusLineStyle",
  axisLineColorY: "radarRadiusLineColor",
  axisLineWidthY: "radarRadiusLineWidth",
  showAxisTicksY: "radarRadiusTicks",
  axisTickColorY: "radarRadiusTickColor",
  axisTickWidthY: "radarRadiusTickWidth",
  axisTickLengthY: "radarRadiusTickLength",
  showAxisLabelY: "radarRadiusLabel",
  yLabelOffset: "radarRadiusLabelOffset",
  axisRangeModeY: "radarRangeMode",
  axisMinY: "radarRangeMin",
  axisMaxY: "radarRangeMax",
  gridStyleY: "radarGridStyle",
  gridWidthY: "radarGridWidth",
}

function radarLegacyAxisValue(chart: RecordValue, key: string): unknown {
  if (key === "gridColorX" || key === "gridColorY") {
    if (typeof chart.radarGridColor === "string") return chart.radarGridColor
    return Array.isArray(chart.radarGridColors) ? chart.radarGridColors[0] : undefined
  }
  const legacyKey = RADAR_AXIS_LEGACY_MAP[key]
  if (!legacyKey) return undefined
  const val = chart[legacyKey]
  if (key === "axisRangeModeY" && val === "adaptive") return "auto"
  return val
}

function FieldRow({
  field,
  chart,
  disabled,
  idPrefix,
  kind,
  onChange,
  onResetKeys,
  onQuickAction,
}: {
  field: ChartField
  chart: RecordValue
  disabled: boolean
  idPrefix: string
  kind: string
  onChange: (patch: RecordValue) => void
  onResetKeys: (keys: readonly string[]) => void
  onQuickAction?: (action: PropertyQuickAction, fieldKey: string, fieldLabel: string) => void
}) {
  const control = field.control
  const fallback = field.fallback
  const stored = getIn(chart, field.key)
  const isRadar = kind === "radar" || kind === "radarFilled"
  const raw = field.key === "ganttWidthMode" && stored === undefined
    ? (Number(chart.ganttHeight) > 0 ? "custom" : "auto")
    : field.key === "barWidthMode" && stored === undefined
      ? (typeof chart.barWidth === "number" && chart.barWidth > 1 ? "custom" : "auto")
      : isRadar && stored === undefined
        ? radarLegacyAxisValue(chart, field.key)
        : stored
  const effectiveChart = isRadar && chart.axisRangeModeY === undefined && chart.radarRangeMode === "custom"
    ? { ...chart, axisRangeModeY: "custom" }
    : chart
  const show = field.when ? field.when(effectiveChart) : true
  if (!show) return null

  const commit = (value: unknown) => {
    if (field.key === "ganttWidthMode" && value === "custom" && stored === undefined
      && !(Number(chart.ganttHeight) > 0)) {
      onChange({ ganttWidthMode: value, ganttHeight: 100 })
      return
    }
    if (field.key === "barWidthMode" && value === "custom"
      && !(typeof chart.barWidth === "number" && chart.barWidth > 1)) {
      onChange({ barWidthMode: value, barWidth: 8 })
      return
    }
    const next = setIn(chart, field.key, value)
    const topKey = field.key.split(".")[0]!
    onChange({ [topKey]: next[topKey] })
  }
  const onResetField = () => {
    onResetKeys([field.key, ...(field.extraKeys ?? [])])
  }
  const quickActionHandler = onQuickAction
    ? (action: PropertyQuickAction) => onQuickAction(action, field.key, field.label)
    : undefined

  const baseRoleDescriptor: Partial<OptionRoleDescriptor> = {
    optionKey: field.key,
    optionPaths: field.key.split("."),
    currentValue: raw ?? fallback,
    defaultValue: fallback,
    onApplyValue: commit,
    onReset: onResetField,
  }

  switch (control.kind) {
    case "toggle": {
      const boolVal =
        field.key === "barTopShapePosition"
          ? raw === "bottom"
            ? false
            : raw === "top" || raw === undefined
              ? true
              : Boolean(raw)
          : raw === undefined
            ? Boolean(fallback)
            : raw === "follow"
              ? true
              : raw === "default"
                ? false
                : Boolean(raw)
      return (
        <PropertyRow
          label={field.label}
          tooltip={field.tooltip}
          disabled={disabled}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "boolean",
            currentValue: boolVal,
            defaultValue: Boolean(fallback),
          }}
        >
          <div className="ml-auto flex items-center gap-1">
            <Switch
              size="sm"
              checked={boolVal}
              disabled={disabled}
              aria-label={field.label}
              onCheckedChange={commit}
            />
          </div>
        </PropertyRow>
      )
    }
    case "number": {
      const numeric = typeof raw === "number" && Number.isFinite(raw)
        ? raw
        : typeof fallback === "number"
        ? fallback
        : 0
      return (
        <PropertyRow
          label={field.label}
          tooltip={field.tooltip}
          htmlFor={`${idPrefix}-${field.key}`}
          disabled={disabled}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "number",
            currentValue: numeric,
            defaultValue: typeof fallback === "number" ? fallback : 0,
            unitSuffix: control.unit,
          }}
        >
          <ValidatedNumberInput
            id={`${idPrefix}-${field.key}`}
            value={numeric}
            min={control.min ?? -100000}
            max={control.max ?? 100000}
            step={control.step ?? "any"}
            integer={control.integer}
            suffix={control.unit}
            disabled={disabled}
            ariaLabel={field.label}
            onCommit={commit}
          />
        </PropertyRow>
      )
    }
    case "slider": {
      const numeric = typeof raw === "number" && Number.isFinite(raw)
        ? raw
        : typeof fallback === "number"
        ? fallback
        : control.min
      return (
        <PropertyRow
          label={field.label}
          htmlFor={`${idPrefix}-${field.key}`}
          tooltip={field.tooltip}
          disabled={disabled}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "number",
            currentValue: numeric,
            defaultValue: typeof fallback === "number" ? fallback : control.min,
            unitSuffix: control.unit,
          }}
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Slider
              min={control.min}
              max={control.max}
              step={control.integer ? 1 : 0.1}
              value={[numeric]}
              disabled={disabled}
              onValueChange={([next]) => commit(next)}
              className="min-w-0 flex-1"
            />
            <ValidatedNumberInput
              id={`${idPrefix}-${field.key}`}
              className="w-16 shrink-0"
              value={Math.round(numeric * 10) / 10}
              min={control.min}
              max={control.max}
              step={control.integer ? 1 : "any"}
              suffix={control.unit}
              disabled={disabled}
              ariaLabel={field.label}
              onCommit={commit}
            />
          </div>
        </PropertyRow>
      )
    }
    case "text":
    case "textarea": {
      const strVal = typeof raw === "string" ? raw : typeof fallback === "string" ? fallback : ""
      const supportsSvgUpload =
        control.kind === "text" && (field.key === "svgPathD" || field.key === "waterShapeCustom")
      return (
        <PropertyRow
          label={field.label}
          htmlFor={`${idPrefix}-${field.key}`}
          tooltip={field.tooltip}
          disabled={disabled}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "string",
            currentValue: strVal,
            defaultValue: typeof fallback === "string" ? fallback : "",
          }}
        >
          {control.kind === "textarea" ? (
            <Textarea
              id={`${idPrefix}-${field.key}`}
              value={strVal}
              placeholder={control.placeholder}
              disabled={disabled}
              className="min-h-16 min-w-0 flex-1 rounded-[2px] px-1.5 py-1 text-xs"
              onChange={(event) => commit(event.target.value)}
            />
          ) : supportsSvgUpload ? (
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <Input
                id={`${idPrefix}-${field.key}`}
                value={strVal}
                placeholder={control.placeholder}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                onChange={(event) => {
                  const nextText = event.target.value
                  commit(/<svg[\s>]/i.test(nextText) ? extractSvgPathFromMarkup(nextText) || nextText : nextText)
                }}
              />
              <label
                className={`inline-flex h-6 shrink-0 cursor-pointer items-center rounded-[2px] border border-border/70 bg-muted/40 px-1.5 text-[11px] text-muted-foreground hover:bg-muted/70 ${disabled ? "pointer-events-none opacity-50" : ""}`}
              >
                导入SVG
                <input
                  type="file"
                  accept=".svg,image/svg+xml"
                  aria-label="导入SVG路径文件"
                  disabled={disabled}
                  className="sr-only"
                  onChange={async (event) => {
                    const inputEl = event.currentTarget
                    const file = inputEl.files?.[0]
                    inputEl.value = ""
                    if (!file) return
                    const extracted = extractSvgPathFromMarkup(await file.text())
                    if (extracted) commit(extracted)
                  }}
                />
              </label>
            </div>
          ) : (
            <Input
              id={`${idPrefix}-${field.key}`}
              value={strVal}
              placeholder={control.placeholder}
              disabled={disabled}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(event) => commit(event.target.value)}
            />
          )}
        </PropertyRow>
      )
    }
    case "select": {
      const isScaleField = field.key.startsWith("axisValueScale") || field.key === "rightAxisValueScale"
      const rawSelVal = typeof raw === "string"
        ? raw
        : typeof raw === "number" && Number.isFinite(raw)
        ? String(raw)
        : String(fallback ?? "")
      const selVal =
        field.key === "legendPosition"
          ? rawSelVal === "left"
            ? "left-center"
            : rawSelVal === "right"
              ? "right-center"
              : rawSelVal === "top"
                ? "top-center"
                : rawSelVal === "bottom"
                  ? "bottom-center"
                  : rawSelVal
          : field.key === "legendMarker"
            ? rawSelVal === "square"
              ? "rect"
              : ["circleEmpty", "lineCircle", "lineSquareEmpty"].includes(rawSelVal)
                ? "default"
                : rawSelVal
            : field.key === "barShape"
              ? rawSelVal === "rect" || rawSelVal === "segment"
                ? "burst"
                : rawSelVal
              : rawSelVal
      const commitSelect = (nextVal: string) => {
        if (isScaleField) {
          const parsed = Number(nextVal)
          commit(Number.isFinite(parsed) ? parsed : 1)
          return
        }
        commit(nextVal)
      }
      return (
        <PropertyRow
          label={field.label}
          htmlFor={`${idPrefix}-${field.key}`}
          tooltip={field.tooltip}
          disabled={disabled}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "select",
            currentValue: selVal,
            defaultValue: String(fallback ?? ""),
            selectOptions: control.options.map(([value, label]) => ({ value, label })),
          }}
        >
          <Select
            value={selVal}
            disabled={disabled}
            onValueChange={commitSelect}
          >
            <SelectTrigger
              id={`${idPrefix}-${field.key}`}
              size="sm"
              className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="end">
              <SelectGroup>
                {control.options.map(([value, label]) => (
                  <SelectItem key={value} value={value} className="text-xs">
                    {label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </PropertyRow>
      )
    }
    case "radio": {
      const normalizedRaw =
        (field.key === "labelColorMode" ||
          field.key === "lineLabelColorMode" ||
          field.key === "lineLabelRightColorMode") &&
        typeof raw === "boolean"
          ? (raw ? "follow" : "default")
          : field.key === "barTopShapeImageCommon" && typeof raw === "boolean"
            ? (raw ? "common" : "single")
          : field.key === "barTopShapeColorMode" && raw === "custom"
            ? "customize"
          : field.key === "dynamicBarColorMode" && (raw === "gradient" || raw === "category")
            ? "individual"
          : (field.key === "axisIntervalModeX" ||
              field.key === "axisIntervalModeY" ||
              field.key === "rightAxisIntervalMode") &&
            (raw === "adaptive" || raw === "custom")
            ? "value"
            : raw
      const radioVal = typeof normalizedRaw === "string"
        ? normalizedRaw
        : String(fallback ?? control.options[0]?.[0] ?? "")
      const pizzaFormat = chart.variant === "pizza" && field.key === "tooltipFormat"
      return (
        <PropertyRow
          label={field.label}
          tooltip={field.tooltip}
          disabled={disabled}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "select",
            currentValue: radioVal,
            defaultValue: String(fallback ?? control.options[0]?.[0] ?? ""),
            selectOptions: control.options.map(([value, label]) => ({ value, label })),
          }}
        >
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            spacing={pizzaFormat ? 0 : undefined}
            value={radioVal}
            disabled={disabled}
            onValueChange={(value) => {
              if (value) commit(value)
            }}
            className="flex-1 justify-start flex-wrap"
          >
            {control.options.map(([value, label]) => (
              <ToggleGroupItem key={value} value={value} className="h-6 flex-1 px-1.5 text-[11px]"
                style={pizzaFormat ? {
                  borderRadius: 0,
                  backgroundColor: value === radioVal ? "#168cfb" : "transparent",
                  borderColor: value === radioVal ? "#168cfb" : undefined,
                  color: value === radioVal ? "#fff" : undefined,
                } : undefined}>
                {label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </PropertyRow>
      )
    }
    case "color":
      return (
        <ColorPickerRow
          id={`${idPrefix}-${field.key}`}
          label={field.label}
          tooltip={field.tooltip}
          value={typeof raw === "string" ? raw : typeof fallback === "string" ? fallback : undefined}
          fallbackHex={control.fallback ?? "#1087e4"}
          disabled={disabled}
          onChange={commit}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "color",
            currentValue: typeof raw === "string" ? raw : (control.fallback ?? "#1087e4"),
            defaultValue: control.fallback ?? "#1087e4",
          }}
        />
      )
    case "font":
    case "fontPlain": {
      const sizeKey = control.sizeKeys?.[0] ?? (field.extraKeys ?? []).find((key) => key.endsWith("Size"))
      const boldKey = (field.extraKeys ?? []).find((key) => key.endsWith("Bold"))
      const italicKey = (field.extraKeys ?? []).find((key) => key.endsWith("Italic"))
      const underlineKey = (field.extraKeys ?? []).find((key) => key.endsWith("Underline"))
      const strikeKey = (field.extraKeys ?? []).find((key) => key.endsWith("Strike"))
      const familyValue = typeof raw === "string" ? raw : ""
      const familyOption = columnTextFontFamilyOption(familyValue)
      const sizeValue = sizeKey
        ? (typeof getIn(chart, sizeKey) === "number" ? getIn(chart, sizeKey) as number : 12)
        : 12
      return (
        <div className="flex flex-col gap-1.5">
          <PropertyRow
            label={field.label}
            tooltip={field.tooltip}
            htmlFor={`${idPrefix}-${field.key}-family`}
            disabled={disabled}
            onReset={onResetField}
            onQuickAction={quickActionHandler}
            roleDescriptor={{
              ...baseRoleDescriptor,
              valueKind: "string",
              currentValue: familyValue,
              defaultValue: "sans-serif",
            }}
          >
            <Select
              value={familyOption}
              disabled={disabled}
              onValueChange={commit}
            >
              <SelectTrigger
                id={`${idPrefix}-${field.key}-family`}
                size="sm"
                className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="end" className="max-h-60">
                <SelectGroup>
                  {FONT_FAMILY_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value} className="text-xs">
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
            {sizeKey && (
              <ValidatedNumberInput
                id={`${idPrefix}-${field.key}-size`}
                value={sizeValue}
                min={6}
                max={120}
                step={1}
                integer
                suffix="px"
                disabled={disabled}
                ariaLabel={`${field.label}大小`}
                onCommit={(next) => {
                  const updated = setIn(chart, sizeKey, next)
                  const topKey = sizeKey.split(".")[0]!
                  onChange({ [topKey]: updated[topKey] })
                }}
              />
            )}
          </PropertyRow>
          {(boldKey || italicKey || underlineKey || strikeKey) && (
            <div className="flex items-center justify-end gap-1">
              {([
                [boldKey, "加粗", "font-bold", "B", false],
                [italicKey, "倾斜", "italic", "I", false],
                [underlineKey, "下划线", "underline", "U", false],
                [strikeKey, "删除线", "line-through", "S", false],
              ] as const).map(([key, label, styleClass, glyph, unsupportedOnChart]) =>
                key ? (
                  <button
                    key={key}
                    type="button"
                    aria-label={`${field.label}${label}`}
                    title={unsupportedOnChart ? `${label}（图表文本暂不支持）` : label}
                    disabled={disabled || unsupportedOnChart}
                    className={cn(
                      "flex size-6 items-center justify-center rounded-[2px] border text-xs transition-colors",
                      unsupportedOnChart
                        ? "cursor-not-allowed border-border/50 text-muted-foreground/40"
                        : getIn(chart, key) === true
                          ? "border-primary bg-primary/10 text-primary"
                          : "border-border text-muted-foreground hover:text-foreground",
                      styleClass
                    )}
                    onClick={() => {
                      if (unsupportedOnChart) return
                      const updated = setIn(chart, key, getIn(chart, key) !== true)
                      const topKey = key.split(".")[0]!
                      onChange({ [topKey]: updated[topKey] })
                    }}
                  >
                    {glyph}
                  </button>
                ) : null
              )}
            </div>
          )}
        </div>
      )
    }
    case "xy": {
      const x = Number(getIn(chart, control.xKey)) || 0
      const y = Number(getIn(chart, control.yKey)) || 0
      return (
        <PropertyRow
          label={field.label}
          tooltip={field.tooltip}
          disabled={disabled}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "vector2",
            vectorLabels: ["X", "Y"],
            vectorFieldNames: ["x", "y"],
            unitSuffix: control.unit,
            currentValue: [x, y],
            defaultValue: [0, 0],
            onApplyValue: (val) => {
              if (Array.isArray(val) && val.length >= 2) {
                const updatedX = setIn(chart, control.xKey, Number(val[0]) || 0)
                const updatedXY = setIn(updatedX, control.yKey, Number(val[1]) || 0)
                const topX = control.xKey.split(".")[0]!
                const topY = control.yKey.split(".")[0]!
                onChange({
                  [topX]: updatedXY[topX],
                  [topY]: updatedXY[topY],
                })
              }
            },
          }}
        >
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
            <ValidatedNumberInput
              id={`${idPrefix}-${field.key}-x`}
              value={x}
              min={-1000}
              max={1000}
              step={1}
              prefix="X"
              suffix={control.unit}
              disabled={disabled}
              ariaLabel={`${field.label} X`}
              onCommit={(next) => {
                const updated = setIn(chart, control.xKey, next)
                const topKey = control.xKey.split(".")[0]!
                onChange({ [topKey]: updated[topKey] })
              }}
            />
            <ValidatedNumberInput
              id={`${idPrefix}-${field.key}-y`}
              value={y}
              min={-1000}
              max={1000}
              step={1}
              prefix="Y"
              suffix={control.unit}
              disabled={disabled}
              ariaLabel={`${field.label} Y`}
              onCommit={(next) => {
                const updated = setIn(chart, control.yKey, next)
                const topKey = control.yKey.split(".")[0]!
                onChange({ [topKey]: updated[topKey] })
              }}
            />
          </div>
        </PropertyRow>
      )
    }
    case "image":
      return (
        <ImageFieldRow
          field={field}
          url={typeof raw === "string" ? raw : ""}
          disabled={disabled}
          onCommit={commit}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "string",
            currentValue: typeof raw === "string" ? raw : "",
            defaultValue: "",
          }}
        />
      )
    case "seriesPalette": {
      const list = Array.isArray(raw) ? raw : Array.isArray(fallback) ? fallback : []
      const colored = /olor/i.test(field.key) || /Palette|Colors|Fills|Gradients/.test(field.key)
      return (
        <PropertyRow
          label={field.label}
          tooltip={field.tooltip}
          stacked
          disabled={disabled}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "json",
            currentValue: list,
            defaultValue: Array.isArray(fallback) ? fallback : [],
          }}
        >
          <div className="min-w-0 flex-1">
            <ArrayEditor
              idPrefix={`${idPrefix}-${field.key}`}
              value={list}
              disabled={disabled}
              colored={colored}
              onChange={(next) => commit(next)}
            />
          </div>
        </PropertyRow>
      )
    }
    case "lineSeriesStyles":
      return (
        <LineSeriesStylesEditor
          chart={chart}
          kind={kind}
          disabled={disabled}
          onChange={onChange}
        />
      )
    case "borderColor":
      return (
        <ColorPickerRow
          id={`${idPrefix}-${field.key}`}
          label={field.label}
          value={typeof raw === "string" ? raw : undefined}
          fallbackHex="#cccccc"
          disabled={disabled}
          onChange={commit}
          onReset={onResetField}
          onQuickAction={quickActionHandler}
          roleDescriptor={{
            ...baseRoleDescriptor,
            valueKind: "color",
            currentValue: typeof raw === "string" ? raw : "#cccccc",
            defaultValue: "#cccccc",
          }}
        />
      )
    default:
      return null
  }
}

function FieldGroupBlock({
  group,
  chart,
  disabled,
  idPrefix,
  kind,
  onChange,
  onResetKeys,
  onQuickAction,
}: {
  group: ChartFieldGroup
  chart: RecordValue
  disabled: boolean
  idPrefix: string
  kind: string
  onChange: (patch: RecordValue) => void
  onResetKeys: (keys: readonly string[]) => void
  onQuickAction?: (action: PropertyQuickAction, fieldKey: string, fieldLabel: string) => void
}) {
  const fields = (
    <div className="flex flex-col gap-1.5">
      {group.fields.map((field) => (
        <FieldRow
          key={field.key}
          field={field}
          chart={chart}
          disabled={disabled}
          idPrefix={idPrefix}
          kind={kind}
          onChange={onChange}
          onResetKeys={onResetKeys}
          onQuickAction={onQuickAction}
        />
      ))}
    </div>
  )
  if (!group.title) return fields
  if (group.collapsible === false) {
    return (
      <div className="panel-subgroup">
        <div className="flex h-8 w-full items-center gap-1 px-2 text-xs text-card-foreground">
          <span aria-hidden="true">•</span><span>{group.title}</span>
        </div>
        <div className="panel-body">{fields}</div>
      </div>
    )
  }
  return (
    <SubGroup title={group.title} defaultOpen={group.openByDefault ?? false}>
      {fields}
    </SubGroup>
  )
}

/* ------------------------------------------------------------------ */
/* 山海鲸 1:1 内联条件样式编辑器（颜色 -> 条件样式 -> 数据条件）             */
/* ------------------------------------------------------------------ */

const INLINE_COLOR_CONDITION_OPS = [
  ["=", "等于"],
  [">", "大于"],
  ["<", "小于"],
  ["!=", "不等于"],
  [">=", "大于等于"],
  ["<=", "小于等于"],
  ["contains", "包含"],
  ["notContains", "不包含"],
  ["empty", "为空"],
  ["notEmpty", "不为空"],
] as const

function InlineColorConditionsEditor({
  layer,
  chart,
  seriesIndex,
  dataConditions = [],
  disabled,
  onChange,
  onOpenDataConditionsModal,
}: {
  layer: EditableLayer
  chart: RecordValue
  seriesIndex?: number
  dataConditions?: DataConditionDef[]
  disabled: boolean
  onChange: (patch: RecordValue) => void
  onOpenDataConditionsModal?: () => void
}) {
  const [active, setActive] = useState(0)
  const [layout, setLayout] = useState<"tabs" | "list">("tabs")

  const allRules = (Array.isArray(chart.colorConditions) ? chart.colorConditions : []).map(record)
  const scopedIndices: number[] = []
  allRules.forEach((rule, idx) => {
    const ruleSeries = typeof rule.series === "number" ? rule.series : 0
    if (seriesIndex === undefined || ruleSeries === seriesIndex) scopedIndices.push(idx)
  })
  const scopedRules = scopedIndices.map((idx) => allRules[idx]!)

  const dataRec = record(layer.chart?.data)
  const rows = Array.isArray(dataRec.rows) ? dataRec.rows.map(record) : []
  const colNamesMap = record(dataRec.chartColumnNames)
  const fieldNames = (() => {
    const set = new Set<string>()
    for (const k of Object.keys(colNamesMap)) {
      if (k && !k.startsWith("__")) set.add(k)
    }
    if (rows[0]) {
      for (const k of Object.keys(rows[0])) {
        if (k && !k.startsWith("__")) set.add(k)
      }
    }
    return [...set]
  })()

  const safeIndex = scopedRules.length > 0 ? Math.min(active, scopedRules.length - 1) : 0
  const activeRule = scopedRules[safeIndex] ?? {
    series: seriesIndex ?? 0,
    mode: "direct",
    field: "",
    op: "empty",
    value: "",
    color: "#ea8146",
  }

  const commitScoped = (nextScoped: RecordValue[]) => {
    if (seriesIndex === undefined) {
      onChange({ colorConditions: nextScoped })
      return
    }
    const others = allRules.filter((rule) => {
      const ruleSeries = typeof rule.series === "number" ? rule.series : 0
      return ruleSeries !== seriesIndex
    })
    onChange({ colorConditions: [...others, ...nextScoped.map((r) => ({ ...r, series: seriesIndex }))] })
  }

  const updateCurrent = (patch: RecordValue) => {
    if (scopedRules.length === 0) {
      commitScoped([{ ...activeRule, ...patch }])
      return
    }
    commitScoped(scopedRules.map((item, idx) => (idx === safeIndex ? { ...item, ...patch } : item)))
  }

  const judgeMode =
    activeRule.mode === "project" ||
    activeRule.mode === "condition" ||
    (activeRule.conditionId && activeRule.mode !== "direct")
      ? "project"
      : "direct"
  const curOp = typeof activeRule.op === "string" ? activeRule.op : "empty"
  const opNeedsValue = curOp !== "empty" && curOp !== "notEmpty"
  const curField = typeof activeRule.field === "string" ? activeRule.field : ""
  const curVal = activeRule.value === undefined || activeRule.value === null ? "" : String(activeRule.value)
  const curColor = typeof activeRule.color === "string" ? activeRule.color : "#ea8146"

  const displayRules = scopedRules.length > 0 ? scopedRules : [activeRule]

  return (
    <Collapsible defaultOpen>
      <div className="panel-subgroup mt-1">
        <div className="flex h-8 items-center gap-1.5 px-2 text-xs text-card-foreground">
          <CollapsibleTrigger asChild>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
              <SectionCaret open />
              <span className="truncate">数据条件</span>
            </button>
          </CollapsibleTrigger>
          <div className="flex items-center gap-0.5 text-muted-foreground">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="条件选项卡布局"
              title="选项卡布局"
              className={cn(layout === "tabs" && "text-primary")}
              onClick={() => setLayout("tabs")}
            >
              <LayoutGrid aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="条件列表布局"
              title="列表布局"
              className={cn(layout === "list" && "text-primary")}
              onClick={() => setLayout("list")}
            >
              <List aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="清理数据条件"
              title="清理"
              disabled={disabled || scopedRules.length === 0}
              onClick={() => {
                commitScoped([])
                setActive(0)
              }}
            >
              <Eraser aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="添加数据条件规则"
              title="添加"
              disabled={disabled || scopedRules.length >= 16}
              onClick={() => {
                const next = [
                  ...scopedRules,
                  { series: seriesIndex ?? 0, mode: "direct", field: fieldNames[0] ?? "", op: "empty", value: "", color: "#ea8146" },
                ]
                commitScoped(next)
                setActive(next.length - 1)
              }}
            >
              <Plus aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="复制数据条件规则"
              title="复制"
              disabled={disabled || scopedRules.length === 0}
              onClick={() => {
                const next = [...scopedRules, { ...activeRule }]
                commitScoped(next)
                setActive(next.length - 1)
              }}
            >
              <Copy aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="删除数据条件规则"
              title="删除"
              disabled={disabled || scopedRules.length === 0}
              onClick={() => {
                const next = scopedRules.filter((_, idx) => idx !== safeIndex)
                commitScoped(next)
                setActive(Math.max(0, safeIndex - 1))
              }}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        </div>
        <CollapsibleContent>
          <div className="panel-body">
            {layout === "tabs" ? (
              <PanelTabs
                tabs={displayRules.map((_, idx) => `配置${idx + 1}`)}
                active={safeIndex}
                onChange={setActive}
                arrows={displayRules.length > 3}
              />
            ) : (
              <div className="flex flex-col gap-1">
                {displayRules.map((_, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className={cn(
                      "flex h-6 items-center gap-2 rounded-[2px] px-2 text-xs",
                      idx === safeIndex ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => setActive(idx)}
                  >
                    配置{idx + 1}
                  </button>
                ))}
              </div>
            )}

            <PropertyRow label="判断方式" disabled={disabled}>
              <Select
                value={judgeMode}
                disabled={disabled}
                onValueChange={(mode) => updateCurrent({ mode })}
              >
                <SelectTrigger size="sm" aria-label="判断方式" className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectGroup>
                    <SelectItem value="project" className="text-xs">数据条件</SelectItem>
                    <SelectItem value="direct" className="text-xs">直接判断</SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>

            {judgeMode === "project" ? (
              <PropertyRow label="数据条件" disabled={disabled}>
                <div className="flex min-w-0 flex-1 items-center gap-1">
                  <Select
                    value={typeof activeRule.conditionId === "string" && activeRule.conditionId ? activeRule.conditionId : "__none__"}
                    disabled={disabled}
                    onValueChange={(val) => updateCurrent({ mode: "project", conditionId: val === "__none__" ? "" : val })}
                  >
                    <SelectTrigger size="sm" aria-label="选择条件" className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6">
                      <SelectValue placeholder="请选择条件" />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        <SelectItem value="__none__" className="text-xs">请选择条件</SelectItem>
                        {dataConditions.map((cond) => (
                          <SelectItem key={cond.id} value={cond.id} className="text-xs">{cond.name}</SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  {onOpenDataConditionsModal ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={disabled}
                      aria-label="管理数据条件"
                      title="管理数据条件"
                      onClick={onOpenDataConditionsModal}
                    >
                      <Plus aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
              </PropertyRow>
            ) : (
              <>
                <PropertyRow label="条件字段" disabled={disabled}>
                  <Select
                    value={curField || "__none__"}
                    disabled={disabled}
                    onValueChange={(val) => updateCurrent({ mode: "direct", field: val === "__none__" ? "" : val })}
                  >
                    <SelectTrigger size="sm" aria-label="条件字段" className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6">
                      <SelectValue placeholder="请选择字段" />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        <SelectItem value="__none__" className="text-xs">请选择字段</SelectItem>
                        {fieldNames.map((fn) => (
                          <SelectItem key={fn} value={fn} className="text-xs">
                            {typeof colNamesMap[fn] === "string" ? (colNamesMap[fn] as string) : fn}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </PropertyRow>
                <div className="flex items-center gap-1.5">
                  <Select
                    value={curOp}
                    disabled={disabled}
                    onValueChange={(op) => updateCurrent({ mode: "direct", op })}
                  >
                    <SelectTrigger size="sm" aria-label="条件运算符" className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent position="popper" align="end">
                      <SelectGroup>
                        {INLINE_COLOR_CONDITION_OPS.map(([val, label]) => (
                          <SelectItem key={val} value={val} className="text-xs">{label}</SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                  {opNeedsValue ? (
                    <Input
                      value={curVal}
                      disabled={disabled}
                      placeholder="值"
                      aria-label="条件比较值"
                      className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
                      onChange={(e) => {
                        const text = e.target.value
                        const numVal = Number(text)
                        updateCurrent({
                          mode: "direct",
                          value: text.trim() !== "" && Number.isFinite(numVal) ? numVal : text,
                        })
                      }}
                    />
                  ) : null}
                </div>
              </>
            )}

            <PropertyRow label="颜色" disabled={disabled}>
              <div className="ml-auto">
                <ColorSwatchButton
                  label={`条件${safeIndex + 1}颜色`}
                  value={curColor}
                  disabled={disabled}
                  onChange={(hex) => updateCurrent({ color: hex })}
                />
              </div>
            </PropertyRow>
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  )
}

/* ------------------------------------------------------------------ */
/* 颜色分区：默认颜色 + 每系列标签页                                       */
/* ------------------------------------------------------------------ */

/** 按系列索引解析图表“默认颜色 / 高亮设置”中展示的 数据字段 名称（超出数据列返回“无”）。 */
export function resolveChartSeriesFieldName(
  layer: Pick<EditableLayer, "chart">,
  chart: RecordValue,
  idx: number,
): string {
  const dataRec = record(layer.chart?.data)
  const columnNames = record(dataRec.chartColumnNames ?? dataRec.tBarColumnNames)
  const seriesLabels = Array.isArray(chart.seriesLabels) ? (chart.seriesLabels as unknown[]) : []
  const dataRowsRaw = Array.isArray(dataRec.rows) ? dataRec.rows.map(record) : []
  const bindings = record(dataRec.fieldBindings)
  const tFields = record(dataRec.tBarFields ?? dataRec.chartFields)
  const boundValueFields = Array.isArray(bindings.value) && bindings.value.length > 0
    ? bindings.value.map((b) => String(record(b).field ?? "")).filter(Boolean)
    : Array.isArray(tFields.values) && tFields.values.length > 0
      ? (tFields.values as unknown[]).map((v) => String(v ?? "")).filter(Boolean)
      : dataRowsRaw.length > 0
        ? Object.keys(dataRowsRaw[0]!)
            .filter((k) => /^value(?:[2-9]|[1-9]\d+)?$/.test(k))
            .sort((a, b) => Number(a.slice(5) || 1) - Number(b.slice(5) || 1))
        : []
  if (boundValueFields.length > 0) {
    const mappedKey = boundValueFields[idx]
    if (!mappedKey) return "无"
    const colLabel = columnNames[mappedKey]
    if (typeof colLabel === "string" && colLabel.trim()) return colLabel
    const seriesLbl = seriesLabels[idx]
    if (typeof seriesLbl === "string" && seriesLbl.trim()) return seriesLbl
    return mappedKey
  }
  const valueKey = idx === 0 ? "value" : `value${idx + 1}`
  if (typeof columnNames[valueKey] === "string" && (columnNames[valueKey] as string).trim()) {
    return columnNames[valueKey] as string
  }
  if (typeof seriesLabels[idx] === "string" && (seriesLabels[idx] as string).trim()) {
    return seriesLabels[idx] as string
  }
  return `值${idx + 1}`
}

function SeriesColorsEditor({
  layer,
  chart,
  keys,
  dataConditions = [],
  disabled,
  onChange,
  onUpdateLayer,
  onOpenDataConditionsModal,
}: {
  layer: EditableLayer
  chart: RecordValue
  keys: Set<string>
  dataConditions?: DataConditionDef[]
  disabled: boolean
  onChange: (patch: RecordValue) => void
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  onOpenDataConditionsModal?: () => void
}) {
  const kind = layer.chart!.kind
  const count = Math.max(1, chartColorCount(kind, chart))
  const [active, setActive] = useState(0)
  const [layout, setLayout] = useState<"tabs" | "list">("tabs")
  const [highlightGroupOpen, setHighlightGroupOpen] = useState(true)
  const colors = Array.isArray(chart.colors) ? (chart.colors as unknown[]).map((item) => (typeof item === "string" ? item : "")) : []
  const areaColors = Array.isArray(chart.areaColors) ? (chart.areaColors as unknown[]).map((item) => (typeof item === "string" ? item : "")) : []
  const isAreaSeries = kind.startsWith("area") && chart.variant !== "rangeArea" && chart.kitType !== "widget.echarts.area-interval"
  const totalSeries = Math.max(count, colors.length, 1)
  const seriesIndex = Math.min(active, totalSeries - 1)
  const seriesStyles = Array.isArray(chart.seriesStyles) ? chart.seriesStyles.map(record) : []
  const bar3dFacesRaw = Array.isArray(chart.bar3dFaceColors)
    ? chart.bar3dFaceColors.map(record)
    : Array.isArray(chart.bar3dSeriesColors)
    ? chart.bar3dSeriesColors.map(record)
    : []
  const dataRec = record(layer.chart?.data)
  const dataRowsRaw = Array.isArray(dataRec.rows) ? dataRec.rows.map(record) : []
  const resolveSeriesFieldName = (idx: number): string => resolveChartSeriesFieldName(layer, chart, idx)
  const fieldName = resolveSeriesFieldName(seriesIndex)
  const columnChart = ["bar", "barGradient", "barGrouped", "barStacked", "barPercent", "barHorizontal", "barHorizontalStacked"].includes(kind)
  const isBar3d = kind === "bar3dGrouped" || kind === "bar3dStacked"
  const barFamily = columnChart || isBar3d || kind === "dualAxis"
  const highlightSupported = barFamily || ["line", "lineSmooth", "lineMulti", "area", "areaGradient", "areaStacked"].includes(kind)
  const highlightEnabled = isBar3d ? chart.bar3dHighlightEnabled === true : chart.chartHighlightEnabled === true
  const dataRows = dataRowsRaw.length
  const highlightCount = Math.min(Math.max(dataRows, totalSeries, 1), 12)

  const currentSeriesStyle = seriesStyles[seriesIndex] ?? {}

  const duplicateSeries = () => {
    if (totalSeries >= 8) return
    const nextColors = Array.from({ length: totalSeries }, (_, idx) => colors[idx] ?? "")
    nextColors.push(colors[seriesIndex] ?? "#1087e4")
    const patch: RecordValue = { colors: nextColors, seriesCount: totalSeries + 1 }
    if (areaColors.length > 0) {
      const nextArea = Array.from({ length: totalSeries }, (_, idx) => areaColors[idx] ?? "")
      nextArea.push(areaColors[seriesIndex] ?? colors[seriesIndex] ?? "#1087e4")
      patch.areaColors = nextArea
    }
    if (seriesStyles.length > 0) {
      const nextStyles = Array.from({ length: totalSeries }, (_, idx) => ({ ...seriesStyles[idx] }))
      nextStyles.push({ ...seriesStyles[seriesIndex] })
      patch.seriesStyles = nextStyles
    }
    if (isBar3d || bar3dFacesRaw.length > 0) {
      const nextFaces = Array.from({ length: totalSeries }, (_, idx) => readBar3dFace(idx))
      nextFaces.push({ ...readBar3dFace(seriesIndex) })
      patch.bar3dFaceColors = nextFaces
    }
    onChange(patch)
    setActive(totalSeries)
  }

  const removeSeriesAt = (targetIdx: number) => {
    if (totalSeries <= 1) return
    const nextCount = Math.max(1, totalSeries - 1)
    const nextColors = Array.from({ length: totalSeries }, (_, idx) => colors[idx] ?? "").filter((_, idx) => idx !== targetIdx)
    const patch: RecordValue = { colors: nextColors, seriesCount: nextCount }
    if (areaColors.length > 0) {
      patch.areaColors = Array.from({ length: totalSeries }, (_, idx) => areaColors[idx] ?? "")
        .filter((_, idx) => idx !== targetIdx)
    }
    if (seriesStyles.length > 0) {
      patch.seriesStyles = Array.from({ length: totalSeries }, (_, idx) => ({ ...seriesStyles[idx] }))
        .filter((_, idx) => idx !== targetIdx)
    }
    if (bar3dFacesRaw.length > 0) {
      patch.bar3dFaceColors = Array.from({ length: totalSeries }, (_, idx) => readBar3dFace(idx))
        .filter((_, idx) => idx !== targetIdx)
    }
    onChange(patch)
    setActive(Math.max(0, Math.min(targetIdx, nextCount - 1)))
  }

  const updateSeriesStyle = (patch: RecordValue) => {
    const next = seriesStyles.map((item) => ({ ...item }))
    while (next.length <= seriesIndex) next.push({})
    next[seriesIndex] = { ...next[seriesIndex]!, ...patch }
    onChange({ seriesStyles: next })
  }

  const readBar3dFace = (idx: number) => {
    const raw = bar3dFacesRaw[idx] ?? {}
    return {
      front: typeof raw.front === "string" ? raw.front : typeof raw.frontColor === "string" ? raw.frontColor : (colors[idx] ?? "#1087e4"),
      side: typeof raw.side === "string" ? raw.side : typeof raw.sideColor === "string" ? raw.sideColor : "#0d4e82",
      top: typeof raw.top === "string" ? raw.top : typeof raw.topColor === "string" ? raw.topColor : "#4aa6f0",
      border: typeof raw.border === "string" ? raw.border : "transparent",
    }
  }

  const updateBar3dFace = (face: "front" | "side" | "top" | "border", hex: string) => {
    const total = Math.max(count, bar3dFacesRaw.length, seriesIndex + 1)
    const next = Array.from({ length: total }, (_, idx) => readBar3dFace(idx))
    next[seriesIndex] = { ...next[seriesIndex]!, [face]: hex }
    if (face === "front") {
      const nextColors = [...colors]
      while (nextColors.length <= seriesIndex) nextColors.push("")
      nextColors[seriesIndex] = hex
      onChange({ bar3dFaceColors: next, colors: nextColors })
      return
    }
    onChange({ bar3dFaceColors: next })
  }

  const curBar3dFace = readBar3dFace(seriesIndex)

  const borderValue = isBar3d
    ? (curBar3dFace.border === "transparent" ? undefined : curBar3dFace.border)
    : typeof currentSeriesStyle.borderColor === "string"
    ? currentSeriesStyle.borderColor as string
    : typeof chart.barBorderColor === "string"
    ? chart.barBorderColor as string
    : undefined

  return (
    <div className="panel-body">
      <Collapsible defaultOpen>
        <div className="panel-subgroup">
          <div className="flex h-8 items-center gap-1.5 px-2 text-xs text-card-foreground">
            <CollapsibleTrigger asChild>
              <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
                <SectionCaret open />
                <span className="truncate">默认颜色</span>
              </button>
            </CollapsibleTrigger>
            <div className="flex items-center gap-0.5 text-muted-foreground">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="选项卡布局"
                className={cn(layout === "tabs" && "text-primary")}
                onClick={() => setLayout("tabs")}
              >
                <LayoutGrid aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="列表布局"
                className={cn(layout === "list" && "text-primary")}
                onClick={() => setLayout("list")}
              >
                <List aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="清理默认颜色"
                title="清理"
                disabled={disabled}
                onClick={() => {
                  onChange({
                    colors: undefined,
                    areaColors: undefined,
                    seriesCount: undefined,
                    seriesStyles: undefined,
                    bar3dFaceColors: undefined,
                    colorConditionsEnabled: false,
                    colorConditions: [],
                  })
                  setActive(0)
                }}
              >
                <Eraser aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="添加系列"
                disabled={disabled || totalSeries >= 8}
                onClick={() => {
                  const next = Array.from({ length: totalSeries }, (_, idx) => colors[idx] ?? "")
                  next.push("#1087e4")
                  onChange({ colors: next, seriesCount: totalSeries + 1 })
                  setActive(totalSeries)
                }}
              >
                <Plus aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="复制系列"
                disabled={disabled || totalSeries >= 8}
                onClick={duplicateSeries}
              >
                <Copy aria-hidden="true" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="删除系列"
                disabled={disabled || totalSeries <= 1}
                onClick={() => removeSeriesAt(seriesIndex)}
              >
                <Trash2 aria-hidden="true" />
              </Button>
            </div>
          </div>
          <CollapsibleContent>
            <div className="panel-body">
              {layout === "tabs" ? (
                <PanelTabs
                  tabs={Array.from({ length: Math.max(count, colors.length) }, (_, index) => `配置${index + 1}`)}
                  active={seriesIndex}
                  onChange={setActive}
                  arrows
                />
              ) : (
                <div className="flex flex-col gap-1">
                  {Array.from({ length: Math.max(count, colors.length) }, (_, index) => (
                    <button
                      key={index}
                      type="button"
                      className={cn(
                        "flex h-7 items-center gap-2 rounded-[2px] px-2 text-xs",
                        index === seriesIndex ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground"
                      )}
                      onClick={() => setActive(index)}
                    >
                      <span
                        className="size-3 rounded-[1px] border border-border"
                        style={{ backgroundColor: normalizeSixHex(colors[index]) ?? "#1087e4" }}
                        aria-hidden="true"
                      />
                      配置{index + 1}
                    </button>
                  ))}
                </div>
              )}

              {columnChart || isBar3d ? (
                <PropertyRow label="数据字段" disabled={disabled}>
                  <span className="ml-auto text-xs text-muted-foreground">{fieldName}</span>
                </PropertyRow>
              ) : null}

              {isBar3d ? (
                <>
                  <ColorPickerRow
                    id={`bar3d-front-${seriesIndex}`}
                    label="正面填充"
                    value={curBar3dFace.front}
                    fallbackHex="#1087e4"
                    disabled={disabled}
                    onChange={(hex) => updateBar3dFace("front", hex)}
                  />
                  <ColorPickerRow
                    id={`bar3d-side-${seriesIndex}`}
                    label="侧面填充"
                    value={curBar3dFace.side}
                    fallbackHex="#0d4e82"
                    disabled={disabled}
                    onChange={(hex) => updateBar3dFace("side", hex)}
                  />
                  <ColorPickerRow
                    id={`bar3d-top-${seriesIndex}`}
                    label="顶面填充"
                    value={curBar3dFace.top}
                    fallbackHex="#4aa6f0"
                    disabled={disabled}
                    onChange={(hex) => updateBar3dFace("top", hex)}
                  />
                </>
              ) : (
                <>
                  <PropertyRow label="数据颜色" disabled={disabled}>
                    <div className="ml-auto flex items-center gap-1">
                      <div className="relative">
                        <ColorSwatchButton
                          label={`配置${seriesIndex + 1}数据颜色`}
                          value={colors[seriesIndex] ?? colorHex(layer.color)}
                          disabled={disabled}
                          onChange={(hex) => {
                            const nextColors = [...colors]
                            while (nextColors.length <= seriesIndex) nextColors.push("")
                            nextColors[seriesIndex] = hex
                            const patch: RecordValue = { colors: nextColors }
                            if (seriesIndex === 0) {
                              onUpdateLayer(layer.id, {
                                color: hexToRgb(hex),
                                chart: {
                                  ...layer.chart!,
                                  data: { ...layer.chart!.data, chart: { ...chart, ...patch } },
                                },
                              })
                              return
                            }
                            onChange(patch)
                          }}
                        />
                        <button
                          type="button"
                          aria-label="移除当前系列颜色"
                          title={totalSeries <= 1 ? "当前项不可删除" : "移除"}
                          disabled={disabled || totalSeries <= 1}
                          className="absolute -right-1.5 -top-1.5 flex size-3.5 items-center justify-center rounded-[2px] border border-input bg-background text-[9px] leading-none text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
                          onClick={() => removeSeriesAt(seriesIndex)}
                        >
                          ×
                        </button>
                      </div>
                      <button
                        type="button"
                        aria-label="添加系列颜色"
                        disabled={disabled || totalSeries >= 8}
                        className="flex size-6 items-center justify-center border border-dashed border-input text-muted-foreground transition-colors hover:border-ring disabled:opacity-50"
                        onClick={() => {
                          const next = Array.from({ length: totalSeries }, (_, idx) => colors[idx] ?? "")
                          next.push("#1087e4")
                          onChange({ colors: next, seriesCount: totalSeries + 1 })
                          setActive(totalSeries)
                        }}
                      >
                        +
                      </button>
                    </div>
                  </PropertyRow>
                  {isAreaSeries ? (
                    <ColorPickerRow
                      id={`series-area-color-${seriesIndex}`}
                      label="面积颜色"
                      value={areaColors[seriesIndex] || colors[seriesIndex] || "#1087e4"}
                      fallbackHex={colors[seriesIndex] || "#1087e4"}
                      disabled={disabled}
                      onChange={(hex) => {
                        const nextArea = Array.from({ length: totalSeries }, (_, idx) => areaColors[idx] ?? "")
                        nextArea[seriesIndex] = hex
                        onChange({ areaColors: nextArea })
                      }}
                    />
                  ) : null}
                </>
              )}

              {isBar3d || keys.has("barBorderColor") || keys.has("seriesStyles") ? (
                <ColorPickerRow
                  id={`series-border-${seriesIndex}`}
                  label="边框颜色"
                  value={borderValue}
                  fallbackHex="#cccccc"
                  disabled={disabled}
                  onChange={(hex) => {
                    if (isBar3d) {
                      updateBar3dFace("border", hex)
                    } else if (keys.has("seriesStyles")) {
                      updateSeriesStyle({ borderColor: hex })
                    } else {
                      onChange({ barBorderColor: hex })
                    }
                  }}
                />
              ) : null}

              {chart.variant === "waterfall" || chart.kitType === "widget.echarts.waterfall" ? (
                <ColorPickerRow
                  id="waterfall-total-color"
                  label="总计颜色"
                  value={typeof chart.waterfallTotalColor === "string" ? chart.waterfallTotalColor : "#8c8c8c"}
                  fallbackHex="#8c8c8c"
                  disabled={disabled}
                  onChange={(hex) => onChange({ waterfallTotalColor: hex })}
                />
              ) : null}

              {chart.variant === "rangeArea" || chart.kitType === "widget.echarts.area-interval" ? (
                <ColorPickerRow
                  id="range-area-interval-color"
                  label="区间颜色"
                  value={typeof chart.intervalColor === "string" ? chart.intervalColor : "#b4cbeb20"}
                  fallbackHex="#b4cbeb"
                  disabled={disabled}
                  onChange={(hex) => onChange({ intervalColor: hex })}
                />
              ) : null}

              {keys.has("colorConditionsEnabled") || barFamily ? (
                <>
                  <PropertyRow label="条件样式" disabled={disabled}>
                    <div className="ml-auto">
                      <Switch
                        size="sm"
                        checked={chart.colorConditionsEnabled === true}
                        disabled={disabled}
                        aria-label="条件样式"
                        onCheckedChange={(value) => onChange({ colorConditionsEnabled: value })}
                      />
                    </div>
                  </PropertyRow>
                  {chart.colorConditionsEnabled === true ? (
                    <InlineColorConditionsEditor
                      layer={layer}
                      chart={chart}
                      seriesIndex={seriesIndex}
                      dataConditions={dataConditions}
                      disabled={disabled}
                      onChange={onChange}
                      onOpenDataConditionsModal={onOpenDataConditionsModal}
                    />
                  ) : null}
                </>
              ) : null}
            </div>
          </CollapsibleContent>
        </div>
      </Collapsible>

      {highlightSupported ? (
        <Collapsible open={highlightGroupOpen} onOpenChange={setHighlightGroupOpen}>
          <div className="panel-subgroup">
            <CollapsibleTrigger asChild>
              <button type="button" className="flex h-8 w-full items-center gap-1.5 px-2 text-left text-xs text-card-foreground">
                <SectionCaret open={highlightGroupOpen} />
                <span className="truncate">高亮颜色</span>
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="panel-body">
                <PropertyRow label="高亮设置" disabled={disabled}>
                  <div className="ml-auto">
                    <Switch
                      size="sm"
                      checked={highlightEnabled}
                      disabled={disabled}
                      aria-label="高亮设置"
                      onCheckedChange={(value) =>
                        onChange(isBar3d ? { bar3dHighlightEnabled: value } : { chartHighlightEnabled: value })
                      }
                    />
                  </div>
                </PropertyRow>
                {highlightEnabled ? (
                  <HighlightSeriesEditor
                    chart={chart}
                    isBar3d={isBar3d}
                    resolveFieldName={resolveSeriesFieldName}
                    disabled={disabled}
                    rowsCount={highlightCount}
                    onChange={onChange}
                  />
                ) : null}
              </div>
            </CollapsibleContent>
          </div>
        </Collapsible>
      ) : null}
    </div>
  )
}

/** 仪表盘分段颜色编辑器：编辑 gaugeColors 数组（百分比分段 + 色块） */
function GaugeColorsEditor({
  chart,
  disabled,
  onChange,
}: {
  chart: RecordValue
  disabled: boolean
  onChange: (patch: RecordValue) => void
}) {
  const rawStops = Array.isArray(chart.gaugeColors)
    ? chart.gaugeColors.map((item, idx) => {
        if (Array.isArray(item)) {
          return { stop: Number(item[0]) || (idx + 1) / 3, color: typeof item[1] === "string" ? item[1] : "#1087e4" }
        }
        const rec = record(item)
        return {
          stop: Number(rec.stop ?? rec.percent ?? (idx + 1) / 3),
          color: typeof rec.color === "string" ? rec.color : "#1087e4",
        }
      })
    : [
        { stop: 0.3, color: "#1087e4" },
        { stop: 0.7, color: "#1cc8a8" },
        { stop: 1, color: "#ea8146" },
      ]

  const commit = (next: { stop: number; color: string }[]) => {
    onChange({ gaugeColors: next.map((item) => [item.stop, item.color]) })
  }

  return (
    <div className="panel-body">
      <div className="flex items-center justify-between text-[11px] text-muted-foreground">
        <span>区间分段</span>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          disabled={disabled || rawStops.length >= 10}
          aria-label="添加分段颜色"
          onClick={() => commit([...rawStops, { stop: 1, color: "#f59e0b" }])}
        >
          <Plus aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-col gap-1.5">
        {rawStops.map((item, index) => (
          <div key={index} className="flex items-center gap-1.5">
            <span className="w-10 shrink-0 text-[11px] text-muted-foreground">段{index + 1}</span>
            <ValidatedNumberInput
              id={`gauge-stop-${index}`}
              value={Math.round(item.stop * 100)}
              min={0}
              max={100}
              step={1}
              integer
              suffix="%"
              disabled={disabled}
              ariaLabel={`段${index + 1}占比`}
              onCommit={(pct) =>
                commit(rawStops.map((s, i) => (i === index ? { ...s, stop: Math.max(0, Math.min(1, pct / 100)) } : s)))
              }
            />
            <ColorSwatchButton
              label={`段${index + 1}颜色`}
              value={item.color}
              disabled={disabled}
              onChange={(hex) => commit(rawStops.map((s, i) => (i === index ? { ...s, color: hex } : s)))}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              disabled={disabled || rawStops.length <= 1}
              aria-label={`删除分段${index + 1}`}
              onClick={() => commit(rawStops.filter((_, i) => i !== index))}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        ))}
      </div>
    </div>
  )
}

/** 多色块/类目数据颜色编辑器（饼图/玫瑰图/漏斗/热力/雷达/树图/箱线/甘特/旭日图等） */
function DataColorsEditor({
  layer,
  kind,
  chart,
  colors,
  dataConditions = [],
  disabled,
  onChange,
  onUpdateLayer,
  onOpenDataConditionsModal,
}: {
  layer: EditableLayer
  kind: WidgetKind
  chart: RecordValue
  colors: string[]
  dataConditions?: DataConditionDef[]
  disabled: boolean
  onChange: (patch: RecordValue) => void
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  onOpenDataConditionsModal?: () => void
}) {
  const variant = String(chart.variant ?? "")
  const isCalendarHeatmap = variant === "calendarHeatmap"
  const isContinuousHeat = kind === "heatmap" && (variant === "" || variant === "heatmap" || isCalendarHeatmap)
  const [newHeatStop, setNewHeatStop] = useState<number | null>(null)
  const heatmapColors = Array.isArray(chart.heatmapColors)
    ? (chart.heatmapColors as unknown[]).filter((c): c is string => typeof c === "string")
    : []
  const isRadar = kind === "radar" || kind === "radarFilled"
  const isDynamicBar = variant === "dynamicBar"
  const dynamicBarColorMode =
    chart.dynamicBarColorMode === "individual" || chart.dynamicBarColorMode === "gradient" || chart.dynamicBarColorMode === "category"
      ? "individual"
      : "uniform"
  const dynamicBarEntries = Array.isArray(chart.dynamicBarColors)
    ? chart.dynamicBarColors.map(record).filter((item) => typeof item.color === "string" && item.color)
    : []
  const palette = isContinuousHeat && heatmapColors.length > 0
    ? heatmapColors
    : isDynamicBar && dynamicBarColorMode === "individual" && colors.length <= 1 && dynamicBarEntries.length > 0
      ? dynamicBarEntries.map((item) => String(item.color))
      : colors.length > 0 ? colors : [colorHex(layer.color)]
  const setPalette = (nextColors: string[]) => {
    const firstHex = nextColors[0]
    const nextDynamicColors = isDynamicBar && dynamicBarColorMode === "individual" && dynamicBarEntries.length > 0
      ? dynamicBarEntries.map((item, idx) => ({
          ...item,
          color: nextColors[idx % Math.max(1, nextColors.length)] ?? String(item.color),
        }))
      : undefined
    onUpdateLayer(layer.id, {
      ...(firstHex ? { color: hexToRgb(firstHex) } : {}),
      chart: {
        ...layer.chart!,
        data: { ...layer.chart!.data, chart: {
          ...chart, colors: nextColors,
          ...(isContinuousHeat ? { heatmapColors: nextColors, polarHeatmapPalette: nextColors } : {}),
          ...(nextDynamicColors ? { dynamicBarColors: nextDynamicColors } : {}),
        } },
      },
    })
  }
  const heatColorStops = heatmapColors.length > 0 ? heatmapColors : ["#0f2942", "#1087e4", "#22d3ee", "#f59e0b"]
  const isHeat = String(kind) === "heatmap" || variant === "calendarHeatmap" || variant === "polarHeatmap"
  const isRingBlock = variant === "colorRing" || variant === "polarHeatmap"
  const isColorBlocks = isRingBlock || variant === "colorBlocks"
  const innerRadiusPercent =
    typeof chart.polarHeatmapInnerRadius === "number" ? Math.max(0, Math.min(90, Math.round(chart.polarHeatmapInnerRadius))) : 35
  const borderWidthValue =
    typeof chart.polarHeatmapBorderWidth === "number" ? chart.polarHeatmapBorderWidth : isCalendarHeatmap ? 0 : 1
  const borderColorValue =
    typeof chart.polarHeatmapBorderColor === "string" ? (chart.polarHeatmapBorderColor as string) : isCalendarHeatmap ? "#ffffff" : "#444854"
  const linkOpacityPercent =
    typeof chart.linkOpacity === "number" ? Math.max(0, Math.min(100, Math.round(chart.linkOpacity))) : 60
  const radarAreaPalette = Array.isArray(chart.radarAreaColors) && chart.radarAreaColors.length > 0
    ? (chart.radarAreaColors as unknown[]).map((c, idx) => (typeof c === "string" && c ? c : palette[idx % palette.length] ?? "#1087e4"))
    : palette.slice(0, Math.max(1, palette.length))

  return (
    <div className="panel-body">
      {isDynamicBar ? (
        <PropertyRow label="颜色设置方式" disabled={disabled}>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={dynamicBarColorMode}
            disabled={disabled}
            onValueChange={(value) => {
              if (value) onChange({ dynamicBarColorMode: value })
            }}
            className="flex-1 justify-start"
          >
            <ToggleGroupItem value="uniform" className="h-6 flex-1 px-1.5 text-[11px]">
              统一设置
            </ToggleGroupItem>
            <ToggleGroupItem value="individual" className="h-6 flex-1 px-1.5 text-[11px]">
              逐项设置
            </ToggleGroupItem>
          </ToggleGroup>
        </PropertyRow>
      ) : null}
      <PropertyRow
        label={isRadar ? "线条颜色" : isDynamicBar ? "数据颜色" : isContinuousHeat ? "设置颜色" : "色系设置"}
        disabled={disabled}
      >
        <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
          {palette.map((hex, idx) => (
            <div key={idx} className="relative">
              <ColorSwatchButton
                label={`数据颜色${idx + 1}`}
                value={hex}
                disabled={disabled}
                onChange={(nextHex) => setPalette(palette.map((c, i) => (i === idx ? nextHex : c)))}
                defaultOpen={isContinuousHeat && newHeatStop === idx}
                onClose={() => setNewHeatStop(null)}
              />
              {palette.length > 1 ? (
                <button
                  type="button"
                  aria-label={`移除颜色${idx + 1}`}
                  disabled={disabled}
                  className="absolute -right-1 -top-1 flex size-3 items-center justify-center rounded-[2px] border border-input bg-background text-[9px] leading-none text-muted-foreground hover:text-foreground"
                  onClick={() => setPalette(palette.filter((_, i) => i !== idx))}
                >
                  ×
                </button>
              ) : null}
            </div>
          ))}
          <button
            type="button"
            aria-label="新增数据颜色"
            disabled={disabled || palette.length >= 16}
            className="flex size-6 items-center justify-center border border-dashed border-input text-xs text-muted-foreground hover:border-ring disabled:opacity-50"
            onClick={() => {
              if (isContinuousHeat) setNewHeatStop(palette.length)
              setPalette([...palette, isContinuousHeat ? "#ffffff" : "#22d3ee"])
            }}
          >
            +
          </button>
        </div>
      </PropertyRow>

      {isHeat && !isContinuousHeat ? (
        <PropertyRow label="热力色阶" disabled={disabled}>
          <div className="ml-auto flex items-center gap-1">
            {heatColorStops.map((hex, idx) => (
              <ColorSwatchButton
                key={idx}
                label={`热力色阶${idx + 1}`}
                value={hex}
                disabled={disabled}
                onChange={(nextHex) =>
                  onChange({
                    heatmapColors: heatColorStops.map((c, i) => (i === idx ? nextHex : c)),
                    polarHeatmapPalette: heatColorStops.map((c, i) => (i === idx ? nextHex : c)),
                  })
                }
              />
            ))}
          </div>
        </PropertyRow>
      ) : null}

      {variant === "treemap" ? (
        <>
          <ColorPickerRow
            id="treemap-border-color"
            label="块边框颜色"
            value={typeof chart.treemapBorderColor === "string" ? (chart.treemapBorderColor as string) : "#1e293b"}
            fallbackHex="#1e293b"
            disabled={disabled}
            onChange={(hex) => onChange({ treemapBorderColor: hex })}
          />
          <ColorPickerRow
            id="treemap-shadow-color"
            label="块阴影颜色"
            value={typeof chart.treemapShadowColor === "string" ? (chart.treemapShadowColor as string) : "#000000"}
            fallbackHex="#000000"
            disabled={disabled}
            onChange={(hex) => onChange({ treemapShadowColor: hex })}
          />
        </>
      ) : null}

      {variant === "jade" ? (
        <ColorPickerRow
          id="jade-selected-color"
          label="选中色"
          value={typeof chart.radialSelectedColor === "string" ? (chart.radialSelectedColor as string) : "#f59e0b"}
          fallbackHex="#f59e0b"
          disabled={disabled}
          onChange={(hex) => onChange({ radialSelectedColor: hex })}
        />
      ) : null}

      {variant === "boxplot" ? (
        (() => {
          const boxFills = Array.isArray(chart.boxFills) && chart.boxFills.length > 0
            ? (chart.boxFills as unknown[]).map((c) => (typeof c === "string" ? c : "#1087e4"))
            : [typeof chart.boxFill === "string" ? (chart.boxFill as string) : "#1087e4"]
          return (
            <PropertyRow label="箱体填充" disabled={disabled}>
              <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
                {boxFills.map((hex, idx) => (
                  <div key={idx} className="relative">
                    <ColorSwatchButton
                      label={`箱体填充${idx + 1}`}
                      value={hex}
                      disabled={disabled}
                      onChange={(nextHex) =>
                        onChange({
                          boxFills: boxFills.map((c, i) => (i === idx ? nextHex : c)),
                        })
                      }
                    />
                    {boxFills.length > 1 ? (
                      <button
                        type="button"
                        aria-label={`移除箱体填充${idx + 1}`}
                        disabled={disabled}
                        className="absolute -right-1 -top-1 flex size-3 items-center justify-center rounded-[2px] border border-input bg-background text-[9px] leading-none text-muted-foreground hover:text-foreground"
                        onClick={() => onChange({ boxFills: boxFills.filter((_, i) => i !== idx) })}
                      >
                        ×
                      </button>
                    ) : null}
                  </div>
                ))}
                <button
                  type="button"
                  aria-label="新增箱体填充"
                  disabled={disabled || boxFills.length >= 16}
                  className="flex size-6 items-center justify-center border border-dashed border-input text-xs text-muted-foreground hover:border-ring disabled:opacity-50"
                  onClick={() => onChange({ boxFills: [...boxFills, "#22d3ee"] })}
                >
                  +
                </button>
              </div>
            </PropertyRow>
          )
        })()
      ) : null}

      {isRadar ? (
        <PropertyRow label="面积颜色" disabled={disabled}>
          <div className="ml-auto flex flex-wrap items-center justify-end gap-1">
            {radarAreaPalette.map((hex, idx) => (
              <div key={idx} className="relative">
                <ColorSwatchButton
                  label={`面积颜色${idx + 1}`}
                  value={hex}
                  disabled={disabled}
                  onChange={(nextHex) =>
                    onChange({
                      radarAreaColors: radarAreaPalette.map((c, i) => (i === idx ? nextHex : c)),
                    })
                  }
                />
                {radarAreaPalette.length > 1 ? (
                  <button
                    type="button"
                    aria-label={`移除面积颜色${idx + 1}`}
                    disabled={disabled}
                    className="absolute -right-1 -top-1 flex size-3 items-center justify-center rounded-[2px] border border-input bg-background text-[9px] leading-none text-muted-foreground hover:text-foreground"
                    onClick={() => onChange({ radarAreaColors: radarAreaPalette.filter((_, i) => i !== idx) })}
                  >
                    ×
                  </button>
                ) : null}
              </div>
            ))}
            <button
              type="button"
              aria-label="新增面积颜色"
              disabled={disabled || radarAreaPalette.length >= 16}
              className="flex size-6 items-center justify-center border border-dashed border-input text-xs text-muted-foreground hover:border-ring disabled:opacity-50"
              onClick={() => onChange({ radarAreaColors: [...radarAreaPalette, "#1087e455"] })}
            >
              +
            </button>
          </div>
        </PropertyRow>
      ) : null}

      {isRingBlock ? (
        <PropertyRow label="内圆半径占比" disabled={disabled}>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Slider
              min={0}
              max={90}
              step={1}
              value={[innerRadiusPercent]}
              disabled={disabled}
              onValueChange={([pct]) => onChange({ polarHeatmapInnerRadius: pct })}
              className="min-w-0 flex-1"
            />
            <ValidatedNumberInput
              id="colorblocks-inner-radius"
              className="w-16 shrink-0"
              value={innerRadiusPercent}
              min={0}
              max={90}
              step={1}
              integer
              suffix="%"
              disabled={disabled}
              ariaLabel="内圆半径占比"
              onCommit={(pct) => onChange({ polarHeatmapInnerRadius: pct })}
            />
          </div>
        </PropertyRow>
      ) : null}

      {isCalendarHeatmap ? (
        <>
          <ColorPickerRow
            id="calendar-cell-border-color"
            label="边框颜色"
            value={borderColorValue}
            fallbackHex="#ffffff"
            disabled={disabled}
            onChange={(hex) => onChange({ polarHeatmapBorderColor: hex })}
          />
          <PropertyRow label="边框大小" htmlFor="calendar-cell-border-width" disabled={disabled}>
            <ValidatedNumberInput
              id="calendar-cell-border-width"
              value={borderWidthValue}
              min={0}
              max={100}
              step={0.5}
              suffix="px"
              disabled={disabled}
              ariaLabel="边框大小"
              onCommit={(val) => onChange({ polarHeatmapBorderWidth: val })}
            />
          </PropertyRow>
        </>
      ) : isColorBlocks ? (
        <>
          <PropertyRow label="边框宽度" htmlFor="heat-border-width" disabled={disabled}>
            <ValidatedNumberInput
              id="heat-border-width"
              value={borderWidthValue}
              min={0}
              max={24}
              step={0.5}
              suffix="px"
              disabled={disabled}
              ariaLabel="边框宽度"
              onCommit={(val) => onChange({ polarHeatmapBorderWidth: val })}
            />
          </PropertyRow>
          <ColorPickerRow
            id="heat-border-color"
            label="边框颜色"
            value={borderColorValue}
            fallbackHex="#444854"
            disabled={disabled}
            onChange={(hex) => onChange({ polarHeatmapBorderColor: hex })}
          />
        </>
      ) : null}

      {variant === "sankey" ? (
        <PropertyRow label="连线透明度" disabled={disabled}>
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Slider
              min={0}
              max={100}
              step={1}
              value={[linkOpacityPercent]}
              disabled={disabled}
              onValueChange={([pct]) => onChange({ linkOpacity: pct })}
              className="min-w-0 flex-1"
            />
            <ValidatedNumberInput
              id="sankey-link-opacity"
              className="w-16 shrink-0"
              value={linkOpacityPercent}
              min={0}
              max={100}
              step={1}
              integer
              suffix="%"
              disabled={disabled}
              ariaLabel="连线透明度"
              onCommit={(pct) => onChange({ linkOpacity: pct })}
            />
          </div>
        </PropertyRow>
      ) : null}

      {!isContinuousHeat ? (
        <>
          <PropertyRow label="条件样式" disabled={disabled}>
            <div className="ml-auto">
              <Switch
                size="sm"
                checked={chart.colorConditionsEnabled === true}
                disabled={disabled}
                aria-label="条件样式"
                onCheckedChange={(value) => onChange({ colorConditionsEnabled: value })}
              />
            </div>
          </PropertyRow>
          {chart.colorConditionsEnabled === true ? (
            <InlineColorConditionsEditor
              layer={layer}
              chart={chart}
              dataConditions={dataConditions}
              disabled={disabled}
              onChange={onChange}
              onOpenDataConditionsModal={onOpenDataConditionsModal}
            />
          ) : null}
        </>
      ) : null}
    </div>
  )
}

/** 色块按钮（点击弹出取色器），供数据颜色等单色/渐变场景使用。 */
function ColorSwatchButton({
  label,
  value,
  disabled,
  onChange,
  defaultOpen = false,
  onClose,
}: {
  label: string
  value: string
  disabled: boolean
  onChange: (hex: string) => void
  defaultOpen?: boolean
  onClose?: () => void
}) {
  const [open, setOpen] = useState(defaultOpen)
  const setPopoverOpen = (next: boolean) => {
    setOpen(next)
    if (!next) onClose?.()
  }
  const previewStyle = isCssGradientColor(value)
    ? { background: value }
    : { backgroundColor: normalizeSixHex(value) ?? "transparent" }
  return (
    <Popover open={open} onOpenChange={setPopoverOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          aria-label={`选择${label}`}
          className="h-6 w-7 rounded-[2px] border border-input transition-colors hover:border-ring disabled:opacity-50"
          style={previewStyle}
        />
      </PopoverTrigger>
      <PopoverContent align="end" sideOffset={6} className="w-auto p-2.5">
        <ColorPickerPopover
          value={value}
          onChange={onChange}
          onConfirm={() => setPopoverOpen(false)}
        />
      </PopoverContent>
    </Popover>
  )
}

/** 高亮设置：每系列/类目一个配置页，字段写入 kitSeriesHighlights 或 bar3dHighlights。 */
function HighlightSeriesEditor({
  chart,
  isBar3d = false,
  fieldName,
  resolveFieldName,
  rowsCount,
  disabled,
  onChange,
}: {
  chart: RecordValue
  isBar3d?: boolean
  fieldName?: string
  resolveFieldName?: (index: number) => string
  rowsCount: number
  disabled: boolean
  onChange: (patch: RecordValue) => void
}) {
  const highlights = isBar3d
    ? (Array.isArray(chart.bar3dHighlights) ? chart.bar3dHighlights : []).map(record)
    : (Array.isArray(chart.kitSeriesHighlights) ? chart.kitSeriesHighlights : []).map(record)
  const total = Math.max(rowsCount, highlights.length, 1)
  const [active, setActive] = useState(0)
  const [layout, setLayout] = useState<"tabs" | "list">("tabs")
  const [open, setOpen] = useState(true)
  const index = Math.min(active, total - 1)
  const current = highlights[index] ?? {}
  const storageKey = isBar3d ? "bar3dHighlights" : "kitSeriesHighlights"

  const materialize = (): RecordValue[] => {
    const next = Array.from({ length: total }, (_, i) => ({ ...highlights[i] }))
    return next
  }

  const update = (patch: RecordValue) => {
    const next = highlights.map((item) => ({ ...item }))
    while (next.length <= index) next.push({})
    next[index] = {
      ...next[index]!,
      ...patch,
      ...(isBar3d && Object.hasOwn(patch, "borderWidth") ? { borderConfigured: true } : {}),
    }
    onChange({ [storageKey]: next })
  }

  const addItem = () => {
    const next = [...materialize(), {}]
    onChange({ [storageKey]: next })
    setActive(next.length - 1)
  }

  const duplicateItem = () => {
    const base = materialize()
    const next = [...base, { ...base[index] }]
    onChange({ [storageKey]: next })
    setActive(next.length - 1)
  }

  const deleteItem = () => {
    if (highlights.length <= 1) {
      onChange({ [storageKey]: [] })
      setActive(0)
      return
    }
    const next = highlights.filter((_, i) => i !== index)
    onChange({ [storageKey]: next })
    setActive(Math.max(0, index - 1))
  }

  const fieldRows: { key: string; label: string; control: "color" | "number" }[] = isBar3d
    ? [
        { key: "front", label: "正面高亮颜色", control: "color" },
        { key: "side", label: "侧面高亮颜色", control: "color" },
        { key: "top", label: "顶面高亮颜色", control: "color" },
        { key: "borderColor", label: "高亮边框颜色", control: "color" },
        { key: "borderWidth", label: "高亮边框宽度", control: "number" },
        { key: "textColor", label: "高亮文字颜色", control: "color" },
        { key: "textSize", label: "高亮字体大小", control: "number" },
      ]
    : [
        { key: "seriesColor", label: "高亮颜色", control: "color" },
        { key: "borderColor", label: "高亮边框颜色", control: "color" },
        { key: "borderWidth", label: "高亮边框宽度", control: "number" },
        { key: "textColor", label: "高亮文字颜色", control: "color" },
        { key: "textSize", label: "高亮字体大小", control: "number" },
        { key: "unitColor", label: "单位高亮字体颜色", control: "color" },
        { key: "unitSize", label: "单位高亮字体大小", control: "number" },
      ]

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="panel-subgroup">
        <div className="flex h-8 items-center gap-1.5 px-2 text-xs text-card-foreground">
          <CollapsibleTrigger asChild>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-1.5 text-left">
              <SectionCaret open={open} />
              <span className="truncate">高亮设置</span>
            </button>
          </CollapsibleTrigger>
          <div className="flex items-center gap-0.5 text-muted-foreground">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="高亮选项卡布局"
              className={cn(layout === "tabs" && "text-primary")}
              onClick={() => setLayout("tabs")}
            >
              <LayoutGrid aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="高亮列表布局"
              className={cn(layout === "list" && "text-primary")}
              onClick={() => setLayout("list")}
            >
              <List aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="清理高亮"
              title="清理"
              disabled={disabled}
              onClick={() => {
                onChange({ [storageKey]: [] })
                setActive(0)
              }}
            >
              <Eraser aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="添加高亮配置"
              disabled={disabled || total >= 16}
              onClick={addItem}
            >
              <Plus aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="复制高亮配置"
              disabled={disabled || total >= 16}
              onClick={duplicateItem}
            >
              <Copy aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="删除高亮配置"
              disabled={disabled || highlights.length === 0}
              onClick={deleteItem}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        </div>
        <CollapsibleContent>
          <div className="panel-body">
            {layout === "tabs" ? (
              <PanelTabs
                tabs={Array.from({ length: total }, (_, i) => `配置${i + 1}`)}
                active={index}
                onChange={setActive}
                arrows
              />
            ) : (
              <div className="flex flex-col gap-1">
                {Array.from({ length: total }, (_, i) => (
                  <button
                    key={i}
                    type="button"
                    className={cn(
                      "flex h-6 items-center gap-1.5 rounded-[2px] px-2 text-xs",
                      i === index ? "bg-primary/10 text-primary" : "text-muted-foreground hover:text-foreground",
                    )}
                    onClick={() => setActive(i)}
                  >
                    配置{i + 1}
                  </button>
                ))}
              </div>
            )}
            <PropertyRow label="数据字段" disabled={disabled}>
              <span className="ml-auto text-xs text-muted-foreground">
                {String(current.dataField ?? resolveFieldName?.(index) ?? fieldName ?? `值${index + 1}`)}
              </span>
            </PropertyRow>
            {fieldRows.map((field) => (
              <PropertyRow key={field.key} label={field.label} disabled={disabled}>
                {field.control === "color" ? (
                  <div className="ml-auto">
                    <ColorSwatchButton
                      label={field.label}
                      value={typeof current[field.key] === "string" ? current[field.key] as string : ""}
                      disabled={disabled}
                      onChange={(hex) => update({ [field.key]: hex })}
                    />
                  </div>
                ) : (
                  <ValidatedNumberInput
                    id={`highlight-${field.key}-${index}`}
                    value={typeof current[field.key] === "number" ? current[field.key] as number : 0}
                    min={0}
                    max={60}
                    step={0.5}
                    suffix="px"
                    disabled={disabled}
                    ariaLabel={field.label}
                    onCommit={(next) => update({ [field.key]: next })}
                  />
                )}
              </PropertyRow>
            ))}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  )
}

/* ------------------------------------------------------------------ */
/* 辅助线分区                                                            */
/* ------------------------------------------------------------------ */

function ReferenceLinesEditor({
  chart,
  disabled,
  onChange,
}: {
  chart: RecordValue
  disabled: boolean
  onChange: (patch: RecordValue) => void
}) {
  const rows = (Array.isArray(chart.referenceLines) ? chart.referenceLines : []).map(record) as RecordValue[]
  const update = (next: RecordValue[]) => onChange({ referenceLines: next })
  return (
    <div className="panel-body">
      <div className="flex items-center justify-end gap-0.5 text-muted-foreground">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="添加辅助线"
          disabled={disabled || rows.length >= 32}
          onClick={() => update([...rows, { name: "辅助线", value: 0, color: "#ea8146", lineStyle: "dashed", width: 1 }])}
        >
          <Plus aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="清空辅助线"
          disabled={disabled || rows.length === 0}
          onClick={() => update([])}
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
      {rows.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">未设置，请点击右上角加号添加</p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {rows.map((row, index) => (
            <div key={index} className="flex flex-col gap-1 border border-input p-1.5">
              <div className="flex items-center gap-1">
                <Input
                  value={typeof row.name === "string" ? row.name : ""}
                  disabled={disabled}
                  aria-label={`辅助线${index + 1}名称`}
                  className="h-6 w-16 shrink-0 rounded-[2px] px-1 text-xs"
                  onChange={(event) =>
                    update(rows.map((item, i) => (i === index ? { ...item, name: event.target.value } : item)))
                  }
                />
                <ValidatedNumberInput
                  id={`ref-line-${index}`}
                  value={Number(row.value) || 0}
                  min={-100000}
                  max={100000}
                  step="any"
                  disabled={disabled}
                  ariaLabel={`辅助线${index + 1}数值`}
                  onCommit={(next) =>
                    update(rows.map((item, i) => (i === index ? { ...item, value: next } : item)))
                  }
                />
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      aria-label={`辅助线${index + 1}颜色`}
                      className="size-6 shrink-0 border border-input"
                      style={{ backgroundColor: normalizeSixHex(typeof row.color === "string" ? row.color : "") ?? "#ea8146" }}
                    />
                  </PopoverTrigger>
                  <PopoverContent align="end" sideOffset={6} className="w-auto p-2.5">
                    <ColorPickerPopover
                      value={typeof row.color === "string" ? row.color : ""}
                      onChange={(hex) =>
                        update(rows.map((item, i) => (i === index ? { ...item, color: hex } : item)))
                      }
                    />
                  </PopoverContent>
                </Popover>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={`删除辅助线${index + 1}`}
                  disabled={disabled}
                  onClick={() => update(rows.filter((_, i) => i !== index))}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
              <div className="flex items-center gap-1.5">
                <Select
                  value={typeof row.lineStyle === "string" ? row.lineStyle : "dashed"}
                  disabled={disabled}
                  onValueChange={(value) =>
                    update(rows.map((item, i) => (i === index ? { ...item, lineStyle: value } : item)))
                  }
                >
                  <SelectTrigger size="sm" className="h-6 min-w-0 flex-1 rounded-[2px] text-[11px] data-[size=sm]:h-6">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="end">
                    <SelectGroup>
                      <SelectItem value="solid" className="text-xs">实线</SelectItem>
                      <SelectItem value="dashed" className="text-xs">虚线</SelectItem>
                      <SelectItem value="dotted" className="text-xs">点状线</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <ValidatedNumberInput
                  id={`ref-line-width-${index}`}
                  value={typeof row.width === "number" ? row.width : 1}
                  min={0.5}
                  max={12}
                  step={0.5}
                  suffix="px"
                  disabled={disabled}
                  ariaLabel={`辅助线${index + 1}线宽`}
                  onCommit={(width) =>
                    update(rows.map((item, i) => (i === index ? { ...item, width } : item)))
                  }
                />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 内边距分区                                                            */
/* ------------------------------------------------------------------ */

function PaddingEditor({
  chart,
  kind,
  disabled,
  onChange,
}: {
  chart: RecordValue
  kind: WidgetKind
  disabled: boolean
  onChange: (patch: RecordValue) => void
}) {
  const [top, right, bottom, left] = chartPaddingOrder(kind, chart)
  const displayOrder = [
    { label: "右边距", index: right },
    { label: "左边距", index: left },
    { label: "上边距", index: top },
    { label: "下边距", index: bottom },
  ] as const
  const modes = Array.isArray(chart.tBarPaddingModes) ? (chart.tBarPaddingModes as unknown[]).map((item) => String(item)) : []
  const values = Array.isArray(chart.kitPadding)
    ? (chart.kitPadding as unknown[]).map((item) => Number(item) || 0)
    : Array.isArray(chart.tBarPaddingValues)
    ? (chart.tBarPaddingValues as unknown[]).map((item) => Number(item) || 0)
    : []
  const modeOf = (index: number) => (modes[index] === "custom" || (!modes.length && values[index] !== undefined) ? "custom" : "auto")
  const setMode = (index: number, mode: "auto" | "custom") => {
    const next = [...modes]
    while (next.length < 4) next.push("auto")
    next[index] = mode
    onChange({ tBarPaddingModes: next })
  }
  const setValue = (index: number, value: number) => {
    const next = [...values]
    while (next.length < 4) next.push(20)
    next[index] = value
    onChange({ kitPadding: next, tBarPaddingValues: next })
  }
  return (
    <div className="panel-body">
      {displayOrder.map(({ label, index }) => (
        <div key={label} className="flex flex-col gap-1.5">
          <PropertyRow label={label} disabled={disabled}>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={modeOf(index)}
              disabled={disabled}
              onValueChange={(value) => {
                if (value) setMode(index, value as "auto" | "custom")
              }}
              className="flex-1"
            >
              <ToggleGroupItem value="auto" className="h-6 flex-1 text-[11px]">自动</ToggleGroupItem>
              <ToggleGroupItem value="custom" className="h-6 flex-1 text-[11px]">自定义</ToggleGroupItem>
            </ToggleGroup>
          </PropertyRow>
          {modeOf(index) === "custom" ? (
            <ValidatedNumberInput
              id={`chart-padding-${index}`}
              value={values[index] ?? 20}
              min={0}
              max={400}
              step={1}
              integer
              suffix="px"
              disabled={disabled}
              ariaLabel={label}
              onCommit={(next) => setValue(index, next)}
            />
          ) : null}
        </div>
      ))}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 分区渲染                                                             */
/* ------------------------------------------------------------------ */

function sectionFieldKeys(section: ReturnType<typeof chartSections>[number]): string[] {
  const fromGroups = (groups?: readonly ChartFieldGroup[]) =>
    (groups ?? []).flatMap((group) => group.fields.flatMap((field) => [field.key, ...(field.extraKeys ?? [])]))
  const fromTabs = (section.tabs ?? []).flatMap((tab) => fromGroups(tab.groups))
  return [...fromGroups(section.groups), ...fromTabs]
}

/* ------------------------------------------------------------------ */
/* 面板主体：山海鲸式图表配置（样式页全部内容）                             */
/* ------------------------------------------------------------------ */

function genericBasicGroups(
  kind: WidgetKind,
  variant: string,
  kitType: string,
): readonly ChartFieldGroup[] | undefined {
  if (variant === "polarBar") {
    return [{ fields: [
      { key: "startAngle", label: "开始角度", control: { kind: "number", min: -360, max: 360, step: 1, unit: "°" }, fallback: 90 },
      { key: "polarInnerRadius", label: "内圆半径占比", control: { kind: "slider", min: 0, max: 95, unit: "%", integer: true }, fallback: 30 },
      { key: "polarOuterRadius", label: "外圆半径占比", control: { kind: "slider", min: 5, max: 100, unit: "%", integer: true }, fallback: 80 },
    ] }]
  }
  if (
    kitType === "widget.echarts.column-percent" ||
    kitType === "widget.echarts.bar-percent" ||
    variant === "horizontalPercent" ||
    kind === "barPercent"
  ) {
    return [
      {
        fields: [
          {
            key: "percentDenominatorMode",
            label: "百分比参考",
            control: {
              kind: "select",
              options: [
                ["sum", "总和"],
                ["max", "最大值"],
                ["custom", "自定义"],
              ] as const,
            },
            fallback: "sum",
          },
          {
            key: "percentDenominatorCustom",
            label: "最大值",
            control: { kind: "number", min: 0.01, max: 1000000, step: "any" },
            fallback: 100,
            when: (c) => c.percentDenominatorMode === "custom",
          },
        ],
      },
    ]
  }
  if (kitType === "widget.echarts.histogram" || variant === "histogram") {
    return [
      {
        fields: [
          {
            key: "histogramBinMethod",
            label: "间距跨度",
            control: {
              kind: "select",
              options: [
                ["squareRoot", "默认"],
                ["scott", "平均跨度"],
                ["fd", "细分跨度"],
                ["sturges", "大值跨度"],
              ] as const,
            },
            fallback: "squareRoot",
          },
        ],
      },
    ]
  }
  if (kitType === "widget.echarts.waterfall" || variant === "waterfall") {
    return [
      {
        fields: [
          {
            key: "waterfallCustomWidth",
            label: "自定义图形宽度",
            control: { kind: "toggle" },
            fallback: false,
          },
          {
            key: "waterfallWidth",
            label: "图形宽度",
            control: { kind: "number", min: 0, max: 2000, step: 1, unit: "px" },
            fallback: 100,
            when: (c) => c.waterfallCustomWidth === true,
          },
        ],
      },
    ]
  }
  return undefined
}

export function ChartConfigPanel({
  layer,
  disabled,
  liveTransform,
  parentPanel,
  boardPixelSize,
  onUpdateLayer,
  onCaptureWidgetCover,
  dataConditions = [],
  onOpenDataConditionsModal,
  onQuickAction,
  defaultOpenSections,
}: {
  layer: EditableLayer
  disabled: boolean
  liveTransform?: { id: string; center: Vector; size: Vector; rotation?: number } | null
  parentPanel?: EditableLayer
  boardPixelSize?: [number, number]
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  onCaptureWidgetCover?: (layerId: string) => Promise<string | undefined> | string | undefined | void
  dataConditions?: DataConditionDef[]
  onOpenDataConditionsModal?: () => void
  onQuickAction?: (action: PropertyQuickAction, fieldKey: string, label: string) => void
  defaultOpenSections?: Record<string, boolean>
}) {
  const chartState = layer.chart
  const kitType = typeof chartState?.data.kitType === "string" ? chartState.data.kitType : ""
  const baseChart = record(chartState?.data.chart)
  const chart = kitType && !baseChart.kitType ? { ...baseChart, kitType } : baseChart
  const kind = chartState!.kind
  const keys = extendedKeys(kind, new Set(chartSettingKeys(kind, chart)), chart)
  const sections = chartSections(kind, chart)
  const kitInfo = getChartKitInfo(kind, chartState!.data, layer.name ?? "")
  const kitManual = kitInfo.manual
  const kitSubtitle = kitInfo.version ? `${kitInfo.title} | v${kitInfo.version}` : kitInfo.title
  const kit = kitSections(kind, String(chart.variant ?? ""), chart)
  const extraBasicGroups = genericBasicGroups(kind, String(chart.variant ?? ""), kitType)
  const displayCenter = liveTransform?.id === layer.id ? liveTransform.center : layer.center
  const displaySize = liveTransform?.id === layer.id ? liveTransform.size : layer.size
  const panelPosition = (index: 0 | 2) => {
    if (!parentPanel) return displayCenter[index]
    return displayCenter[index] - displaySize[index] / 2 - parentPanel.center[index] + parentPanel.size[index] / 2
  }
  const panelPixelsPerUnit = (index: 0 | 2) => index === 0
    ? (boardPixelSize?.[0] ?? boardWidthPx) / boardWidth
    : (boardPixelSize?.[1] ?? boardHeightPx) / boardHeight
  const displayRotation =
    liveTransform?.id === layer.id && liveTransform.rotation !== undefined
      ? liveTransform.rotation
      : (layer.rotation ?? 0)
  const opacityPercent = Math.round((layer.opacity ?? 1) * 100)
  const backgroundInputRef = useRef<HTMLInputElement | null>(null)
  const isInsideFluid = useIsInsideFluidContainer()
  const [openSections, setOpenSections] = useState<Record<string, boolean>>(
    () => defaultOpenSections ?? { "basic-settings": true },
  )
  const [lockedSections, setLockedSections] = useState<Record<string, boolean>>({})
  const [sectionTabIndexById, setSectionTabIndexById] = useState<Record<string, number>>({})
  const [condStyleTarget, setCondStyleTarget] = useState<{ fieldKey: string; label: string } | null>(null)
  const [animTarget, setAnimTarget] = useState<{ fieldKey: string; label: string } | null>(null)
  const colors = Array.isArray(chart.colors)
    ? (chart.colors as unknown[]).map((item) => (typeof item === "string" ? item : ""))
    : []

  const isOpen = (id: string) => openSections[id] ?? false
  const setOpen = (id: string, open: boolean) =>
    setOpenSections((previous) => ({ ...previous, [id]: open }))
  const sectionLocked = (id: string) => Boolean(lockedSections[id])
  const toggleSectionLock = (id: string) =>
    setLockedSections((previous) => ({ ...previous, [id]: !previous[id] }))

  const updateChartOption = (patch: RecordValue) => {
    if (!chartState) return
    onUpdateLayer(layer.id, {
      chart: {
        ...chartState,
        data: { ...chartState.data, chart: mergeChartPatch(baseChart, patch) },
      },
    })
  }
  const mountedRef = useRef(true)
  const latestLayerIdRef = useRef<string | null>(layer.id)
  const latestUpdateChartOptionRef = useRef(updateChartOption)
  useEffect(() => {
    latestLayerIdRef.current = layer.id
    latestUpdateChartOptionRef.current = updateChartOption
  })
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      latestLayerIdRef.current = null
    }
  }, [])

  const resetChartKeys = (
    keysToReset: readonly string[],
    extraLayerPatch?: Partial<Omit<EditableLayer, "id">>,
  ) => {
    if (!chartState) {
      if (extraLayerPatch) onUpdateLayer(layer.id, extraLayerPatch)
      return
    }
    const topKeys = keysToReset.map((k) => k.split(".")[0]!).filter(Boolean)
    if (topKeys.length === 0 && !extraLayerPatch) return
    onUpdateLayer(layer.id, {
      ...extraLayerPatch,
      ...(topKeys.length > 0
        ? {
            chart: {
              ...chartState,
              data: { ...chartState.data, chart: deleteChartKeys(baseChart, topKeys) },
            },
          }
        : {}),
    })
  }

  const handleQuickAction = (action: PropertyQuickAction, fieldKey: string, label: string) => {
    if (action === "conditional") {
      setCondStyleTarget({ fieldKey, label })
      return
    }
    if (action === "animate") {
      setAnimTarget({ fieldKey, label })
      return
    }
    if (action === "snippet") {
      const code = `const opt = chart.getOption();\n// ${label} (${fieldKey})\nchart.setOption({ ${fieldKey.split(".")[0]}: opt?.${fieldKey.split(".")[0]} });`
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(code).catch(() => {})
      }
      onQuickAction?.(action, fieldKey, label)
      return
    }
    onQuickAction?.(action, fieldKey, label)
  }

  function updateVector(field: "center" | "size", index: 0 | 1 | 2, nextVal: number) {
    const current = field === "center" ? displayCenter : displaySize
    if (current[index] === nextVal) return
    const next: Vector = [...current]
    next[index] = nextVal
    if (field === "size" && chart.aspectLocked === true) {
      const width = current[0]
      const height = current[2]
      if (index === 0 && height !== 0) next[2] = Math.round((nextVal * (height / width)) * 1000) / 1000
      if (index === 2 && width !== 0) next[0] = Math.round((nextVal * (width / height)) * 1000) / 1000
    }
    onUpdateLayer(layer.id, { [field]: next })
  }

  type UnifiedSection = {
    id: string
    title: string
    toggleKey?: string
    tabs?: { title: string; groups: readonly ChartFieldGroup[] }[]
    groups?: readonly ChartFieldGroup[]
    custom?: "seriesColors" | "referenceLines" | "padding" | "dataColors" | "gaugeColors"
  }
  const genericSections: UnifiedSection[] = [
    ...sections.map((s) => s as unknown as UnifiedSection),
    { id: "size-position", title: "大小&位置" },
    { id: "responsive", title: "响应式布局" },
    { id: "border", title: "边框设置", toggleKey: "showBorder" },
    { id: "background", title: "背景设置", toggleKey: "showBackground" },
    { id: "cover", title: "组件封面" },
  ]
  const unified: UnifiedSection[] = kit
    ? (kit as unknown as UnifiedSection[])
    : [
        {
          id: "basic-settings",
          title: "基本设置",
          ...(extraBasicGroups ? { groups: extraBasicGroups } : {}),
        },
        ...genericSections,
      ]

  const resetSection = (id: string, extraLayerPatch?: Partial<Omit<EditableLayer, "id">>) => {
    const section = unified.find((item) => item.id === id) ?? (sections.find((item) => item.id === id) as unknown as UnifiedSection | undefined)
    if (!section) {
      if (extraLayerPatch) onUpdateLayer(layer.id, extraLayerPatch)
      return
    }
    const topKeys = sectionFieldKeys(section as ReturnType<typeof chartSections>[number]).map((k) => k.split(".")[0]!).filter(Boolean)
    if (id === "basic-settings") topKeys.push("mouseThrough", "renderMode")
    if (section.toggleKey) topKeys.push(section.toggleKey)
    if (section.custom === "seriesColors") {
      topKeys.push(
        "colors",
        "areaColors",
        "seriesStyles",
        "bar3dFaceColors",
        "bar3dHighlights",
        "bar3dSeriesColors",
        "kitSeriesHighlights",
        "waterfallTotalColor",
        "intervalColor",
        "colorConditionsEnabled",
        "colorConditions",
      )
    }
    if (section.custom === "dataColors") {
      topKeys.push(
        "colors",
        "dynamicBarColorMode",
        "heatmapColors",
        "polarHeatmapPalette",
        "radarAreaColors",
        "boxFills",
        "boxFill",
        "treemapBorderColor",
        "treemapShadowColor",
        "radialSelectedColor",
        "polarHeatmapInnerRadius",
        "polarHeatmapBorderWidth",
        "polarHeatmapBorderColor",
        "linkOpacity",
        "colorConditionsEnabled",
        "colorConditions",
      )
    }
    if (section.custom === "gaugeColors") topKeys.push("gaugeColors")
    if (section.custom === "referenceLines") topKeys.push("referenceLines")
    if (section.custom === "padding") topKeys.push("kitPadding", "tBarPaddingModes", "tBarPaddingValues")
    if (!chartState) {
      if (extraLayerPatch) onUpdateLayer(layer.id, extraLayerPatch)
      return
    }
    onUpdateLayer(layer.id, {
      ...extraLayerPatch,
      chart: {
        ...chartState,
        data: { ...chartState.data, chart: deleteChartKeys(baseChart, topKeys) },
      },
    })
  }

  const renderSectionBody = (section: UnifiedSection, bodyDisabled: boolean) => {
    if (section.custom === "seriesColors") {
      return (
        <SeriesColorsEditor
          layer={layer}
          chart={chart}
          keys={keys}
          dataConditions={dataConditions}
          disabled={bodyDisabled}
          onChange={updateChartOption}
          onUpdateLayer={onUpdateLayer}
          onOpenDataConditionsModal={onOpenDataConditionsModal}
        />
      )
    }
    if (section.custom === "gaugeColors") {
      return <GaugeColorsEditor chart={chart} disabled={bodyDisabled} onChange={updateChartOption} />
    }
    if (section.custom === "dataColors") {
      return (
        <DataColorsEditor
          layer={layer}
          kind={kind}
          chart={chart}
          colors={colors}
          dataConditions={dataConditions}
          disabled={bodyDisabled}
          onChange={updateChartOption}
          onUpdateLayer={onUpdateLayer}
          onOpenDataConditionsModal={onOpenDataConditionsModal}
        />
      )
    }
    if (section.custom === "referenceLines") {
      return <ReferenceLinesEditor chart={chart} disabled={bodyDisabled} onChange={updateChartOption} />
    }
    if (section.custom === "padding") {
      return <PaddingEditor chart={chart} kind={kind} disabled={bodyDisabled} onChange={updateChartOption} />
    }
    const activeTabs = section.tabs ?? []
    if (activeTabs.length > 0) {
      const index = Math.min(sectionTabIndexById[section.id] ?? 0, activeTabs.length - 1)
      const setIndex = (next: number) =>
        setSectionTabIndexById((previous) => ({ ...previous, [section.id]: next }))
      const showTabBar = activeTabs.length > 1 || activeTabs[0]!.title !== section.title
      return (
        <div className="flex flex-col px-2.5 py-1.5">
          {showTabBar ? (
            <PanelTabs tabs={activeTabs.map((item) => item.title)} active={index} onChange={setIndex} />
          ) : null}
          <div className={cn("flex flex-col gap-1.5", showTabBar && "mt-1")}>
            {activeTabs[index]!.groups.map((group, groupIndex) => (
              <FieldGroupBlock
                key={`${section.id}-${index}-${groupIndex}`}
                group={group}
                chart={chart}
                disabled={bodyDisabled}
                idPrefix={`chart-${section.id}-${index}`}
                kind={kind}
                onChange={updateChartOption}
                onResetKeys={resetChartKeys}
                onQuickAction={handleQuickAction}
              />
            ))}
          </div>
        </div>
      )
    }
    const groups = section.groups ?? []
    return (
      <div className="panel-body">
        {groups.map((group, groupIndex) => (
          <FieldGroupBlock
            key={`${section.id}-${groupIndex}`}
            group={group}
            chart={chart}
            disabled={bodyDisabled}
            idPrefix={`chart-${section.id}`}
            kind={kind}
            onChange={updateChartOption}
            onResetKeys={resetChartKeys}
            onQuickAction={handleQuickAction}
          />
        ))}
      </div>
    )
  }

  const renderRenderModeRow = (bodyDisabled: boolean, triggerId?: string) => {
    const variant = String(chart.variant ?? "")
    const hideRenderMode =
      (variant === "stream" && chart.streamMode === "stacked") ||
      variant === "pathAnimation" ||
      ["pie3d", "donut3d", "rose3d", "roseRing3d"].includes(kind)
    if (hideRenderMode) return null
    const mode = chart.renderMode === "svg" ? "svg" : "canvas"
    return (
      <PropertyRow
        label="渲染模式"
        disabled={bodyDisabled}
        onReset={() => updateChartOption({ renderMode: "canvas" })}
        onQuickAction={(action) => handleQuickAction(action, "renderMode", "渲染模式")}
        roleDescriptor={{
          optionKey: "renderMode",
          optionPaths: ["render-mode"],
          valueKind: "select",
          currentValue: mode,
          defaultValue: "canvas",
          selectOptions: [
            { value: "canvas", label: "canvas" },
            { value: "svg", label: "svg" },
          ],
          onApplyValue: (val) => updateChartOption({ renderMode: String(val) }),
        }}
      >
        <Select
          value={mode}
          disabled={bodyDisabled}
          onValueChange={(value) => updateChartOption({ renderMode: value })}
        >
          <SelectTrigger
            id={triggerId}
            size="sm"
            className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            <SelectGroup>
              <SelectItem value="canvas" className="text-xs">canvas</SelectItem>
              <SelectItem value="svg" className="text-xs">svg</SelectItem>
            </SelectGroup>
          </SelectContent>
        </Select>
      </PropertyRow>
    )
  }

  const opacityRoleDescriptor: Partial<OptionRoleDescriptor> = {
    optionKey: "opacity",
    optionPaths: ["opacity"],
    valueKind: "number",
    currentValue: opacityPercent,
    defaultValue: 100,
    unitSuffix: "%",
    onApplyValue: (val) => {
      const pct = Number(val)
      if (Number.isFinite(pct)) {
        onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
      }
    },
    onReset: () => onUpdateLayer(layer.id, { opacity: 1 }),
  }

  const mouseThroughRoleDescriptor: Partial<OptionRoleDescriptor> = {
    optionKey: "mouseThrough",
    optionPaths: ["no-events"],
    valueKind: "boolean",
    currentValue: chart.mouseThrough === true,
    defaultValue: false,
    onApplyValue: (val) => updateChartOption({ mouseThrough: Boolean(val) }),
    onReset: () => updateChartOption({ mouseThrough: false }),
  }

  const renderSection = (section: UnifiedSection) => {
    const lockedNow = sectionLocked(section.id)
    const toggleValue = section.toggleKey ? chart[section.toggleKey] : undefined
    const toggleDefault =
      section.toggleKey === "showLegend" ||
      section.toggleKey === "showTooltip"
    const toggleChecked = section.toggleKey
      ? toggleValue === undefined ? toggleDefault : Boolean(toggleValue)
      : undefined
    const bodyDisabled = disabled || lockedNow || toggleChecked === false

    if (section.id === "basic-settings" && !section.groups) {
      return (
        <InspectorSection
          key="basic-settings"
          title="基本设置"
          open={isOpen("basic-settings")}
          onOpenChange={(open) => setOpen("basic-settings", open)}
          locked={sectionLocked("basic-settings")}
          onToggleLock={() => toggleSectionLock("basic-settings")}
          onReset={() => {
            if (!chartState) {
              onUpdateLayer(layer.id, { opacity: 1 })
              return
            }
            onUpdateLayer(layer.id, {
              opacity: 1,
              chart: {
                ...chartState,
                data: { ...chartState.data, chart: deleteChartKeys(baseChart, ["mouseThrough", "renderMode"]) },
              },
            })
          }}
        >
          <div className="panel-body">
            <PropertyRow
              label="不透明度"
              disabled={bodyDisabled}
              roleDescriptor={opacityRoleDescriptor}
              onReset={() => onUpdateLayer(layer.id, { opacity: 1 })}
              onQuickAction={(action) => handleQuickAction(action, "opacity", "不透明度")}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Slider
                  min={0}
                  max={100}
                  step={1}
                  value={[opacityPercent]}
                  disabled={bodyDisabled}
                  onValueChange={([pct]) =>
                    onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
                  }
                  className="min-w-0 flex-1"
                />
                <ValidatedNumberInput
                  id="chart-layer-opacity"
                  className="w-16 shrink-0"
                  value={opacityPercent}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  suffix="%"
                  disabled={bodyDisabled}
                  ariaLabel="不透明度"
                  onCommit={(pct) => onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })}
                />
              </div>
            </PropertyRow>
            <PropertyRow
              label="鼠标穿透"
              tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
              disabled={bodyDisabled}
              roleDescriptor={mouseThroughRoleDescriptor}
              onReset={() => updateChartOption({ mouseThrough: false })}
              onQuickAction={(action) => handleQuickAction(action, "mouseThrough", "鼠标穿透")}
            >
              <div className="ml-auto">
                <Switch
                  size="sm"
                  checked={chart.mouseThrough === true}
                  disabled={bodyDisabled}
                  aria-label="鼠标穿透"
                  onCheckedChange={(value) => updateChartOption({ mouseThrough: value })}
                />
              </div>
            </PropertyRow>
            {isInsideFluid && parentPanel && <GroupFlowChildSize layer={layer} disabled={bodyDisabled} onUpdate={onUpdateLayer} />}
            {renderRenderModeRow(bodyDisabled, "chart-render-mode")}
          </div>
        </InspectorSection>
      )
    }
    if (section.id === "basic-settings" && section.groups) {
      return (
        <InspectorSection
          key="basic-settings"
          title="基本设置"
          open={isOpen("basic-settings")}
          onOpenChange={(open) => setOpen("basic-settings", open)}
          locked={sectionLocked("basic-settings")}
          onToggleLock={() => toggleSectionLock("basic-settings")}
          onReset={() => {
            resetSection("basic-settings", { opacity: 1 })
          }}
        >
          <div className="panel-body">
            <PropertyRow
              label="不透明度"
              disabled={bodyDisabled}
              roleDescriptor={opacityRoleDescriptor}
              onReset={() => onUpdateLayer(layer.id, { opacity: 1 })}
              onQuickAction={(action) => handleQuickAction(action, "opacity", "不透明度")}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <Slider
                  min={0}
                  max={100}
                  step={1}
                  value={[opacityPercent]}
                  disabled={bodyDisabled}
                  onValueChange={([pct]) =>
                    onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
                  }
                  className="min-w-0 flex-1"
                />
                <ValidatedNumberInput
                  id="chart-layer-opacity"
                  className="w-16 shrink-0"
                  value={opacityPercent}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  suffix="%"
                  disabled={bodyDisabled}
                  ariaLabel="不透明度"
                  onCommit={(pct) => onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })}
                />
              </div>
            </PropertyRow>
            <PropertyRow
              label="鼠标穿透"
              tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
              disabled={bodyDisabled}
              roleDescriptor={mouseThroughRoleDescriptor}
              onReset={() => updateChartOption({ mouseThrough: false })}
              onQuickAction={(action) => handleQuickAction(action, "mouseThrough", "鼠标穿透")}
            >
              <div className="ml-auto">
                <Switch
                  size="sm"
                  checked={chart.mouseThrough === true}
                  disabled={bodyDisabled}
                  aria-label="鼠标穿透"
                  onCheckedChange={(value) => updateChartOption({ mouseThrough: value })}
                />
              </div>
            </PropertyRow>
            {isInsideFluid && parentPanel && <GroupFlowChildSize layer={layer} disabled={bodyDisabled} onUpdate={onUpdateLayer} />}
            {renderRenderModeRow(bodyDisabled)}
            {section.groups.map((group, groupIndex) => (
              <FieldGroupBlock
                key={`basic-${groupIndex}`}
                group={group}
                chart={chart}
                disabled={bodyDisabled}
                idPrefix="chart-basic"
                kind={kind}
                onChange={updateChartOption}
                onResetKeys={resetChartKeys}
                onQuickAction={handleQuickAction}
              />
            ))}
          </div>
        </InspectorSection>
      )
    }
    if (section.id === "size-position") {
      if (isInsideFluid) return null
      const sizeDisabled = disabled || Boolean(layer.locked) || sectionLocked("size-position")
      return (
        <InspectorSection
          key="size-position"
          title="大小&位置"
          open={isOpen("size-position")}
          onOpenChange={(open) => setOpen("size-position", open)}
          locked={sectionLocked("size-position")}
          onToggleLock={() => toggleSectionLock("size-position")}
          onReset={() => {
            const defaultSize = defaultBoardLayerSize(layer)
            const nextSize = defaultSize ?? layer.size
            onUpdateLayer(layer.id, {
              center: parentPanel
                ? [parentPanel.center[0] - parentPanel.size[0] / 2 + nextSize[0] / 2, layer.center[1], parentPanel.center[2] - parentPanel.size[2] / 2 + nextSize[2] / 2]
                : [0, 0, 0],
              rotateX: 0,
              rotateY: 0,
              rotation: 0,
              ...(defaultSize ? { size: defaultSize } : {}),
            })
          }}
        >
          <div className="panel-body">
            <PropertyRow label="组件大小" disabled={sizeDisabled}>
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
                  {SIZE_AXES.map((axis) => (
                    <ValidatedNumberInput
                      key={`chart-size-${axis.index}`}
                      id={`chart-layer-size-${axis.index}`}
                      value={axis.toDisplay(displaySize[axis.index])}
                      min={axis.min}
                      max={axis.max}
                      step={1}
                      integer
                      prefix={axis.index === 0 ? "W" : "H"}
                      suffix={axis.suffix}
                      disabled={sizeDisabled}
                      ariaLabel={`组件大小 ${axis.index === 0 ? "W" : "H"}`}
                      onCommit={(val) => updateVector("size", axis.index, axis.fromDisplay(val))}
                    />
                  ))}
                </div>
                <button
                  type="button"
                  title="已锁定比例"
                  aria-label="已锁定比例"
                  aria-pressed={chart.aspectLocked === true}
                  disabled={disabled || sectionLocked("size-position")}
                  className={cn(
                    "ration-icon flex size-6 shrink-0 items-center justify-center rounded-[2px] border border-transparent text-muted-foreground hover:text-foreground disabled:opacity-50",
                    chart.aspectLocked === true && "border-primary/40 bg-primary/10 text-primary",
                  )}
                  onClick={() => updateChartOption({ aspectLocked: !(chart.aspectLocked === true) })}
                >
                  {chart.aspectLocked === true ? (
                    <Lock className="size-3.5" aria-hidden="true" />
                  ) : (
                    <Unlock className="size-3.5" aria-hidden="true" />
                  )}
                </button>
              </div>
            </PropertyRow>
            <PropertyRow label="组件位置" disabled={sizeDisabled}>
              <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
                {POSITION_AXES.map((axis) => (
                  <ValidatedNumberInput
                    key={`chart-pos-${axis.index}`}
                    id={`chart-layer-pos-${axis.index}`}
                    value={parentPanel ? Math.round(panelPosition(axis.index) * panelPixelsPerUnit(axis.index)) : axis.toDisplay(displayCenter[axis.index])}
                    min={parentPanel ? -16384 : axis.min}
                    max={parentPanel ? 16384 : axis.max}
                    step={1}
                    integer
                    prefix={axis.label}
                    suffix={axis.suffix}
                    disabled={sizeDisabled}
                    ariaLabel={`组件位置 ${axis.label}`}
                    onCommit={(val) => updateVector("center", axis.index, parentPanel
                      ? parentPanel.center[axis.index] - parentPanel.size[axis.index] / 2 + displaySize[axis.index] / 2 + val / panelPixelsPerUnit(axis.index)
                      : axis.fromDisplay(val))}
                  />
                ))}
              </div>
            </PropertyRow>
            <PropertyRow label="组件旋转" disabled={sizeDisabled}>
              <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
                <ValidatedNumberInput
                  id="chart-layer-rotate-x"
                  value={Math.round((layer.rotateX ?? 0) * 10) / 10}
                  min={-360}
                  max={360}
                  step={1}
                  prefix="X"
                  suffix="°"
                  disabled={sizeDisabled}
                  ariaLabel="组件旋转 X"
                  onCommit={(rotateX) => onUpdateLayer(layer.id, { rotateX })}
                />
                <ValidatedNumberInput
                  id="chart-layer-rotate-y"
                  value={Math.round((layer.rotateY ?? 0) * 10) / 10}
                  min={-360}
                  max={360}
                  step={1}
                  prefix="Y"
                  suffix="°"
                  disabled={sizeDisabled}
                  ariaLabel="组件旋转 Y"
                  onCommit={(rotateY) => onUpdateLayer(layer.id, { rotateY })}
                />
                <ValidatedNumberInput
                  id="chart-layer-rotation"
                  value={Math.round(displayRotation * 10) / 10}
                  min={-360}
                  max={360}
                  step={1}
                  prefix="Z"
                  suffix="°"
                  disabled={sizeDisabled}
                  ariaLabel="组件旋转 Z"
                  onCommit={(rotation) => onUpdateLayer(layer.id, { rotation })}
                />
              </div>
            </PropertyRow>
          </div>
        </InspectorSection>
      )
    }
    if (section.id === "responsive") {
      if (isInsideFluid) return null
      const respX = normalizeResponsiveX(chart.responsiveLayoutX)
      const respY = normalizeResponsiveY(chart.responsiveLayoutY)
      return (
        <InspectorSection
          key="responsive"
          title="响应式布局"
          open={isOpen("responsive")}
          onOpenChange={(open) => setOpen("responsive", open)}
          locked={sectionLocked("responsive")}
          onToggleLock={() => toggleSectionLock("responsive")}
          onReset={() => resetChartKeys(["responsiveLayoutX", "responsiveLayoutY"])}
        >
          <div className="panel-body">
            <PropertyRow
              label="横向布局"
              disabled={bodyDisabled}
              onReset={() => updateChartOption({ responsiveLayoutX: "left" })}
              roleDescriptor={{
                optionKey: "responsiveLayoutX",
                optionPaths: ["responsive-x"],
                valueKind: "select",
                currentValue: respX,
                defaultValue: "left",
                selectOptions: RESPONSIVE_X_OPTIONS.map(([value, label]) => ({ value, label })),
                onApplyValue: (val) => updateChartOption({ responsiveLayoutX: String(val) }),
              }}
            >
              <Select
                value={respX}
                disabled={bodyDisabled}
                onValueChange={(value) => updateChartOption({ responsiveLayoutX: value })}
              >
                <SelectTrigger size="sm" aria-label="横向布局" className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectGroup>
                    {RESPONSIVE_X_OPTIONS.map(([value, label]) => (
                      <SelectItem key={value} value={value} className="text-xs">{label}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>
            <PropertyRow
              label="纵向布局"
              disabled={bodyDisabled}
              onReset={() => updateChartOption({ responsiveLayoutY: "top" })}
              roleDescriptor={{
                optionKey: "responsiveLayoutY",
                optionPaths: ["responsive-y"],
                valueKind: "select",
                currentValue: respY,
                defaultValue: "top",
                selectOptions: RESPONSIVE_Y_OPTIONS.map(([value, label]) => ({ value, label })),
                onApplyValue: (val) => updateChartOption({ responsiveLayoutY: String(val) }),
              }}
            >
              <Select
                value={respY}
                disabled={bodyDisabled}
                onValueChange={(value) => updateChartOption({ responsiveLayoutY: value })}
              >
                <SelectTrigger size="sm" aria-label="纵向布局" className="h-6 min-w-0 flex-1 rounded-[2px] text-xs data-[size=sm]:h-6">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  <SelectGroup>
                    {RESPONSIVE_Y_OPTIONS.map(([value, label]) => (
                      <SelectItem key={value} value={value} className="text-xs">{label}</SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>
          </div>
        </InspectorSection>
      )
    }
    if (section.id === "border") {
      const borderEnabled =
        chart.showBorder === true ||
        (chart.showBorder === undefined && (layer.borderWidth ?? 0) > 0 && chart.borderStyle !== "none")
      const borderDisabled = disabled || lockedNow || !borderEnabled
      return (
        <InspectorSection
          key="border"
          title="边框设置"
          open={isOpen("border")}
          onOpenChange={(open) => setOpen("border", open)}
          locked={sectionLocked("border")}
          onToggleLock={() => toggleSectionLock("border")}
          dimmed={!borderEnabled}
          switchControl={{
            checked: borderEnabled,
            disabled,
            ariaLabel: "边框设置开关",
            onCheckedChange: (checked) => updateChartOption({ showBorder: checked }),
          }}
          onReset={() =>
            resetChartKeys(["showBorder", "borderStyle"], {
              borderColor: null,
              borderWidth: 0,
              borderRadius: 0,
            })
          }
        >
          <div className={cn("panel-body", borderDisabled && "pointer-events-none opacity-50")}>
            <ColorPickerRow
              id="chart-layer-border-color"
              label="边框颜色"
              value={layer.borderColor}
              fallbackHex="#2e3a4b"
              disabled={borderDisabled}
              canReset={Boolean(layer.borderColor)}
              onChange={(borderColor) =>
                onUpdateLayer(layer.id, {
                  borderColor,
                  borderWidth: layer.borderWidth && layer.borderWidth > 0 ? layer.borderWidth : 1,
                })
              }
              onReset={() => onUpdateLayer(layer.id, { borderColor: null, borderWidth: 0 })}
            />
            <PropertyRow label="边框宽度" htmlFor="chart-layer-border-width" disabled={borderDisabled}>
              <ValidatedNumberInput
                id="chart-layer-border-width"
                value={layer.borderWidth ?? 0}
                min={0}
                max={24}
                step={0.5}
                suffix="px"
                disabled={borderDisabled}
                ariaLabel="边框宽度"
                onCommit={(borderWidth) => onUpdateLayer(layer.id, { borderWidth })}
              />
            </PropertyRow>
            <PropertyRow label="圆角半径" htmlFor="chart-layer-border-radius" disabled={borderDisabled}>
              <ValidatedNumberInput
                id="chart-layer-border-radius"
                value={layer.borderRadius ?? 0}
                min={0}
                max={200}
                step={1}
                integer
                suffix="px"
                disabled={borderDisabled}
                ariaLabel="圆角半径"
                onCommit={(borderRadius) => onUpdateLayer(layer.id, { borderRadius })}
              />
            </PropertyRow>
            <PropertyRow label="边框样式" disabled={borderDisabled}>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={typeof chart.borderStyle === "string" ? chart.borderStyle : "solid"}
                disabled={borderDisabled}
                className="flex-1"
                onValueChange={(value) => {
                  if (value) updateChartOption({ borderStyle: value })
                }}
              >
                <ToggleGroupItem value="solid" className="h-6 flex-1 text-[11px]">实线</ToggleGroupItem>
                <ToggleGroupItem value="dashed" className="h-6 flex-1 text-[11px]">虚线</ToggleGroupItem>
                <ToggleGroupItem value="dotted" className="h-6 flex-1 text-[11px]">点状线</ToggleGroupItem>
                <ToggleGroupItem value="none" className="h-6 flex-1 text-[11px]">无边框</ToggleGroupItem>
              </ToggleGroup>
            </PropertyRow>
          </div>
        </InspectorSection>
      )
    }
    if (section.id === "background") {
      const bgEnabled =
        chart.showBackground === true ||
        (chart.showBackground === undefined &&
          Boolean(layer.panelBackground || chart.panelBackgroundImage || (Number(chart.panelBackgroundBlur) || 0) > 0))
      const bgDisabled = disabled || lockedNow || !bgEnabled
      const bgFillMode = typeof chart.panelBackgroundFillMode === "string" ? chart.panelBackgroundFillMode : "tile"
      const ninePatchEnabled = chart.panelBackgroundNinePatch === true || Boolean(layer.kit?.ninePatch)
      const rawNinePatch = Array.isArray(chart.panelBackgroundNinePatchInsets)
        ? (chart.panelBackgroundNinePatchInsets as unknown[]).map((v) => (typeof v === "number" && Number.isFinite(v) ? v : 10))
        : layer.kit?.ninePatch
          ? [layer.kit.ninePatch.top, layer.kit.ninePatch.right, layer.kit.ninePatch.bottom, layer.kit.ninePatch.left]
          : [10, 10, 10, 10]
      const ninePatchInsets: [number, number, number, number] = [
        rawNinePatch[0] ?? 10,
        rawNinePatch[1] ?? 10,
        rawNinePatch[2] ?? 10,
        rawNinePatch[3] ?? 10,
      ]
      const commitNinePatch = (enabled: boolean, insets: [number, number, number, number]) => {
        const nextChartPatch: RecordValue = {
          panelBackgroundNinePatch: enabled,
          panelBackgroundNinePatchInsets: insets,
        }
        if (layer.kit) {
          onUpdateLayer(layer.id, {
            kit: {
              ...layer.kit,
              ninePatch: enabled
                ? { top: insets[0], right: insets[1], bottom: insets[2], left: insets[3] }
                : undefined,
            },
            chart: {
              ...layer.chart!,
              data: {
                ...layer.chart!.data,
                chart: mergeChartPatch(chart, nextChartPatch),
              },
            },
          })
          return
        }
        updateChartOption(nextChartPatch)
      }
      return (
        <InspectorSection
          key="background"
          title="背景设置"
          open={isOpen("background")}
          onOpenChange={(open) => setOpen("background", open)}
          locked={sectionLocked("background")}
          onToggleLock={() => toggleSectionLock("background")}
          dimmed={!bgEnabled}
          switchControl={{
            checked: bgEnabled,
            disabled,
            ariaLabel: "背景设置开关",
            onCheckedChange: (checked) => updateChartOption({ showBackground: checked }),
          }}
          onReset={() =>
            resetChartKeys(
              [
                "showBackground",
                "panelBackgroundImage",
                "panelBackgroundFillMode",
                "panelBackgroundNinePatch",
                "panelBackgroundNinePatchInsets",
                "panelBackgroundBlur",
              ],
              {
                panelBackground: null,
                ...(layer.kit ? { kit: { ...layer.kit, ninePatch: undefined } } : {}),
              },
            )
          }
        >
          <div className={cn("panel-body", bgDisabled && "pointer-events-none opacity-50")}>
            <ColorPickerRow
              id="chart-layer-panel-bg"
              label="背景颜色"
              value={layer.panelBackground}
              fallbackHex="#141923"
              disabled={bgDisabled}
              canReset={Boolean(layer.panelBackground)}
              onChange={(panelBackground) => onUpdateLayer(layer.id, { panelBackground })}
              onReset={() => onUpdateLayer(layer.id, { panelBackground: null })}
            />
            <PropertyRow label="背景图/视频" disabled={bgDisabled}>
              <input
                ref={backgroundInputRef}
                type="file"
                accept={IMAGE_UPLOAD_ACCEPT}
                className="hidden"
                onChange={async (event) => {
                  const file = event.target.files?.[0]
                  if (!file) return
                  try {
                    const dataUrl = await uploadImageAsDataUrl(file, { maxDim: 1920 })
                    updateChartOption({ panelBackgroundImage: dataUrl, panelBackgroundFillMode: chart.panelBackgroundFillMode ?? "tile" })
                  } finally {
                    event.target.value = ""
                  }
                }}
              />
              <button
                type="button"
                disabled={bgDisabled}
                aria-label="选择背景图或视频"
                className="flex h-6 min-w-0 flex-1 items-center justify-between gap-1 rounded-[2px] border border-input bg-background px-1.5 text-xs text-muted-foreground transition-colors hover:border-ring disabled:opacity-50"
                onClick={() => backgroundInputRef.current?.click()}
              >
                <span className="truncate">
                  {typeof chart.panelBackgroundImage === "string" && chart.panelBackgroundImage ? "重新选择文件" : "点击选择文件"}
                </span>
                <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              </button>
              {typeof chart.panelBackgroundImage === "string" && chart.panelBackgroundImage ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={bgDisabled}
                  aria-label="清除背景图"
                  onClick={() => updateChartOption({ panelBackgroundImage: "" })}
                >
                  <X aria-hidden="true" />
                </Button>
              ) : null}
            </PropertyRow>
            <PropertyRow label="填充方式" disabled={bgDisabled}>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={bgFillMode}
                disabled={bgDisabled}
                className="flex-1"
                onValueChange={(value) => {
                  if (value) updateChartOption({ panelBackgroundFillMode: value })
                }}
              >
                <ToggleGroupItem value="stretch" className="h-6 flex-1 text-[11px]">拉伸</ToggleGroupItem>
                <ToggleGroupItem value="tile" className="h-6 flex-1 text-[11px]">平铺</ToggleGroupItem>
                <ToggleGroupItem value="none" className="h-6 flex-1 text-[11px]">不填充</ToggleGroupItem>
              </ToggleGroup>
            </PropertyRow>
            {bgFillMode === "stretch" ? (
              <>
                <PropertyRow label="是否使用点九" disabled={bgDisabled}>
                  <div className="ml-auto">
                    <Switch
                      size="sm"
                      checked={ninePatchEnabled}
                      disabled={bgDisabled}
                      aria-label="是否使用点九"
                      onCheckedChange={(checked) => commitNinePatch(checked, ninePatchInsets)}
                    />
                  </div>
                </PropertyRow>
                {ninePatchEnabled ? (
                  <PropertyRow label="点九编辑" disabled={bgDisabled}>
                    <div className="grid min-w-0 flex-1 grid-cols-2 gap-1">
                      {(["上", "右", "下", "左"] as const).map((sideLabel, sideIdx) => (
                        <ValidatedNumberInput
                          key={sideLabel}
                          id={`chart-layer-bg-ninepatch-${sideIdx}`}
                          value={ninePatchInsets[sideIdx]!}
                          min={0}
                          max={2000}
                          step={1}
                          integer
                          prefix={sideLabel}
                          suffix="px"
                          disabled={bgDisabled}
                          ariaLabel={`点九编辑 ${sideLabel}`}
                          onCommit={(val) => {
                            const next: [number, number, number, number] = [...ninePatchInsets]
                            next[sideIdx] = val
                            commitNinePatch(true, next)
                          }}
                        />
                      ))}
                    </div>
                  </PropertyRow>
                ) : null}
              </>
            ) : null}
            <PropertyRow label="背景模糊" htmlFor="chart-layer-bg-blur" disabled={bgDisabled}>
              <ValidatedNumberInput
                id="chart-layer-bg-blur"
                value={typeof chart.panelBackgroundBlur === "number" ? chart.panelBackgroundBlur : 0}
                min={0}
                max={60}
                step={1}
                integer
                suffix="px"
                disabled={bgDisabled}
                ariaLabel="背景模糊"
                onCommit={(next) => updateChartOption({ panelBackgroundBlur: next })}
              />
            </PropertyRow>
          </div>
        </InspectorSection>
      )
    }
    if (section.id === "cover") {
      const coverUrl = typeof chart.coverDataUrl === "string" ? chart.coverDataUrl : ""
      return (
        <InspectorSection
          key="cover"
          title="组件封面"
          open={isOpen("cover")}
          onOpenChange={(open) => setOpen("cover", open)}
          locked={sectionLocked("cover")}
          onToggleLock={() => toggleSectionLock("cover")}
          onReset={() => resetChartKeys(["coverDataUrl"])}
        >
          <div className="panel-body">
            <PropertyRow label="截图" tooltip={SHANHAIBI_TOOLTIPS.widgetCover} disabled={disabled || lockedNow}>
              <div className="ml-auto flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={disabled || lockedNow}
                  className="h-6 rounded-[2px] px-2 text-xs"
                  onClick={() => {
                    const fallbackCanvasCapture = () => {
                      const canvas = document.querySelector("canvas")
                      if (!(canvas instanceof HTMLCanvasElement) || canvas.width === 0 || canvas.height === 0) return
                      try {
                        latestUpdateChartOptionRef.current({ coverDataUrl: canvas.toDataURL("image/png") })
                      } catch {
                        // 画布被跨域污染时忽略截屏
                      }
                    }
                    if (onCaptureWidgetCover) {
                      const capturedLayerId = layer.id
                      void Promise.resolve(onCaptureWidgetCover(capturedLayerId))
                        .then((captured) => {
                          if (!mountedRef.current || latestLayerIdRef.current !== capturedLayerId) return
                          if (typeof captured === "string" && captured.length > 0) {
                            latestUpdateChartOptionRef.current({ coverDataUrl: captured })
                          } else {
                            fallbackCanvasCapture()
                          }
                        })
                        .catch(() => {
                          if (mountedRef.current && latestLayerIdRef.current === capturedLayerId) {
                            fallbackCanvasCapture()
                          }
                        })
                      return
                    }
                    fallbackCanvasCapture()
                  }}
                >
                  截屏
                </Button>
                {coverUrl ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="清除封面"
                    disabled={disabled || lockedNow}
                    onClick={() => resetChartKeys(["coverDataUrl"])}
                  >
                    <X aria-hidden="true" />
                  </Button>
                ) : null}
              </div>
            </PropertyRow>
            {coverUrl ? (
              <div className="overflow-hidden rounded-[2px] border border-border bg-muted/20 p-1">
                <img src={coverUrl} alt="组件封面预览" className="max-h-24 w-full object-contain" />
              </div>
            ) : null}
          </div>
        </InspectorSection>
      )
    }

    return (
      <InspectorSection
        key={section.id}
        title={section.title}
        open={isOpen(section.id)}
        onOpenChange={(open) => setOpen(section.id, open)}
        locked={sectionLocked(section.id)}
        onToggleLock={() => toggleSectionLock(section.id)}
        dimmed={section.toggleKey ? toggleChecked === false : false}
        switchControl={
          section.toggleKey
            ? {
                checked: toggleChecked ?? false,
                disabled,
                ariaLabel: `${section.title}开关`,
                onCheckedChange: (checked) => updateChartOption({ [section.toggleKey!]: checked }),
              }
            : undefined
        }
        onReset={() => resetSection(section.id)}
      >
        <div className={cn(bodyDisabled && "pointer-events-none opacity-50")}>
          {renderSectionBody(section, bodyDisabled)}
        </div>
      </InspectorSection>
    )
  }

  const rootCondStylesRecord = record(layer.chart?.data?.propertyConditionStyles)
  const legacyCondStylesRecord = record(chart.propertyConditionStyles)
  const condStylesRecord =
    Object.keys(rootCondStylesRecord).length > 0 ? rootCondStylesRecord : legacyCondStylesRecord
  const currentCondRules = condStyleTarget
    ? (condStyleTarget.fieldKey === "colors"
        ? (Array.isArray(chart.colorConditions)
            ? (chart.colorConditions as ColorConditionRuleDraft[])
            : Array.isArray(chart.colorConditionRules)
            ? (chart.colorConditionRules as ColorConditionRuleDraft[])
            : Array.isArray(condStylesRecord.colors)
            ? (condStylesRecord.colors as ColorConditionRuleDraft[])
            : [])
        : Array.isArray(condStylesRecord[condStyleTarget.fieldKey])
        ? (condStylesRecord[condStyleTarget.fieldKey] as ColorConditionRuleDraft[])
        : [])
    : []

  const propAnimsRecord = record(chart.propertyAnimations)
  const currentAnimConfig = animTarget ? (propAnimsRecord[animTarget.fieldKey] as PropertyAnimConfig | undefined) : undefined

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      <div className="flex flex-col gap-1 border-b border-border bg-card px-2.5 py-2">
        <div className="flex items-center justify-between gap-1.5">
          <Input
            value={layer.name ?? ""}
            maxLength={120}
            disabled={disabled}
            aria-label="组件名称"
            className="h-6 min-w-0 flex-1 rounded-[2px] border-transparent bg-transparent px-1 text-[13px] font-medium text-foreground hover:border-border focus-visible:border-ring focus-visible:bg-background"
            onChange={(event) => {
              const nextName = event.target.value
              onUpdateLayer(layer.id, {
                name: nextName,
                ...(layer.kit
                  ? {
                      kit: {
                        ...layer.kit,
                        label: nextName,
                        source: {
                          ...layer.kit.source,
                          name: nextName,
                        },
                      },
                    }
                  : {}),
              })
            }}
          />
          {kitManual && (kitManual.startsWith("http") || kitManual.startsWith("/")) && (
            <a
              href={kitManual}
              target="_blank"
              rel="noreferrer"
              className="flex h-6 shrink-0 items-center rounded-[2px] bg-primary px-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              查看教程
            </a>
          )}
        </div>
        <span className="truncate px-1 text-[11px] leading-4 text-muted-foreground">
          {kitSubtitle}
        </span>
      </div>

      {unified.map((section) => renderSection(section))}

      <ConditionStyleModal
        key={`cond-${condStyleTarget?.fieldKey ?? "closed"}`}
        open={Boolean(condStyleTarget)}
        onOpenChange={(open) => {
          if (!open) setCondStyleTarget(null)
        }}
        enabled={chart.colorConditionsEnabled === true}
        rules={currentCondRules}
        dataConditions={dataConditions}
        seriesCount={Math.max(1, colors.length)}
        initialField={condStyleTarget?.fieldKey}
        onOpenDataConditionsModal={onOpenDataConditionsModal}
        onSave={(enabled, nextRules) => {
          if (!condStyleTarget || !layer.chart) return
          const nextMap = { ...condStylesRecord, [condStyleTarget.fieldKey]: nextRules }
          // DEF-BOARD-34: persist canonical path at `chart.data.propertyConditionStyles`.
          onUpdateLayer(layer.id, {
            chart: {
              ...layer.chart,
              data: {
                ...layer.chart.data,
                propertyConditionStyles: nextMap,
                ...(condStyleTarget.fieldKey === "colors"
                  ? {
                      chart: {
                        ...chart,
                        colorConditions: nextRules,
                        colorConditionRules: nextRules,
                        colorConditionsEnabled: enabled,
                      },
                    }
                  : {}),
              },
            },
          })
        }}
      />

      <PropertyAnimModal
        key={`anim-${animTarget?.fieldKey ?? "closed"}`}
        open={Boolean(animTarget)}
        onOpenChange={(open) => {
          if (!open) setAnimTarget(null)
        }}
        fieldKey={animTarget?.fieldKey ?? ""}
        fieldLabel={animTarget?.label ?? ""}
        value={currentAnimConfig}
        onSave={(nextCfg) => {
          if (!animTarget) return
          updateChartOption({
            propertyAnimations: { ...propAnimsRecord, [animTarget.fieldKey]: nextCfg },
          })
        }}
      />
    </div>
  )
}
