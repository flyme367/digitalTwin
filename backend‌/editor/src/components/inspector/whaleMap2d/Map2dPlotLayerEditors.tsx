import { useEffect, useRef, useState } from "react"
import { Link2, Plus, Trash2, Unlink2, Upload, X } from "lucide-react"
import { Button } from "@/components/ui/button"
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
import { InspectorSection, PropertyRow } from "@/components/inspector/primitives"
import { MAP2D_MILITARY_PRESETS } from "@/lib/whaleMap2dCatalog"
import type {
  WhaleMap2dConfig,
  WhaleMap2dEndpointStyle,
  WhaleMap2dFlylineLayerStyle,
  WhaleMap2dPolylineLayerStyle,
  WhaleMap2dPopupDisplayMode,
  WhaleMap2dShapeLayerStyle,
  WhaleMap2dVectorLayerStyle,
  WhaleMap2dWeatherHeatmapConfig,
  WhaleMap2dWeatherIsolineConfig,
  WhaleMap2dWeatherWaveConfig,
  WhaleMapMilitaryPlotKind,
} from "@/lib/whaleMap2dRuntime"

export type Map2dSubEditorProps = {
  cfg: WhaleMap2dConfig
  selectedId?: string
  disabled?: boolean
  popupCandidates?: ReadonlyArray<{ id: string; name?: string }>
  onCommit: (updater: (prev: WhaleMap2dConfig) => WhaleMap2dConfig) => void
}

type StyleStateTab = "default" | "hover" | "selected"

function num(raw: string, fallback: number): number {
  const v = Number(raw)
  return Number.isFinite(v) ? v : fallback
}

function DraftNumberInput({
  value,
  min,
  max,
  step = "any",
  disabled,
  ariaLabel,
  className,
  onCommit,
}: {
  value: number
  min?: number
  max?: number
  step?: string | number
  disabled?: boolean
  ariaLabel?: string
  className?: string
  onCommit: (next: number) => void
}) {
  const safeVal = Number.isFinite(value) ? value : 0
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const latestRef = useRef({ safeVal, min, max, onCommit })

  useEffect(() => {
    latestRef.current = { safeVal, min, max, onCommit }
  })

  const commit = () => {
    const raw = draftRef.current
    if (raw === null) return
    draftRef.current = null
    setDraft(null)
    const trimmed = raw.trim()
    if (!trimmed) return
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed)) return
    let next = parsed
    if (latestRef.current.min !== undefined) next = Math.max(latestRef.current.min, next)
    if (latestRef.current.max !== undefined) next = Math.min(latestRef.current.max, next)
    if (!Object.is(next, latestRef.current.safeVal)) {
      latestRef.current.onCommit(next)
    }
  }

  return (
    <Input
      type="number"
      min={min}
      max={max}
      step={step}
      value={draft ?? String(safeVal)}
      disabled={disabled}
      aria-label={ariaLabel}
      className={className}
      onChange={(e) => {
        const text = e.target.value
        draftRef.current = text
        setDraft(text)
        const trimmed = text.trim()
        if (!trimmed) return
        const parsed = Number(trimmed)
        if (!Number.isFinite(parsed)) return
        if (min !== undefined && parsed < min) return
        if (max !== undefined && parsed > max) return
        if (!Object.is(parsed, safeVal)) {
          onCommit(parsed)
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commit()
        } else if (e.key === "Escape") {
          draftRef.current = null
          setDraft(null)
        }
      }}
      onBlur={commit}
    />
  )
}

function StyleStateTabs({
  value,
  disabled,
  onChange,
}: {
  value: StyleStateTab
  disabled?: boolean
  onChange: (next: StyleStateTab) => void
}) {
  return (
    <div className="grid grid-cols-3 gap-1 rounded-[2px] border border-border bg-muted/30 p-0.5">
      {(
        [
          ["default", "默认"],
          ["hover", "悬停时"],
          ["selected", "选中后"],
        ] as const
      ).map(([tab, label]) => (
        <button
          key={tab}
          type="button"
          disabled={disabled}
          onClick={() => onChange(tab)}
          className={`h-6 rounded-[2px] text-[11px] font-medium transition-colors ${
            value === tab
              ? "bg-[#1677ff] text-white"
              : "text-muted-foreground hover:text-foreground"
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function ZoomRangeRow({
  minZoom,
  maxZoom,
  disabled,
  ariaPrefix,
  onChangeMin,
  onChangeMax,
}: {
  minZoom: number
  maxZoom: number
  disabled?: boolean
  ariaPrefix: string
  onChangeMin: (v: number) => void
  onChangeMax: (v: number) => void
}) {
  return (
    <PropertyRow label="显示层级" disabled={disabled}>
      <div className="grid flex-1 grid-cols-2 gap-1">
        <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1">
          <span className="text-[10px] text-muted-foreground">min</span>
          <Input
            type="number"
            min={0}
            max={22}
            step="any"
            value={minZoom}
            disabled={disabled}
            aria-label={`${ariaPrefix}最小显示层级`}
            className="h-5 border-0 bg-transparent px-0 text-[11px] shadow-none focus-visible:ring-0"
            onChange={(e) => onChangeMin(Math.max(0, Math.min(22, num(e.target.value, 0))))}
          />
        </div>
        <div className="flex items-center gap-1 rounded-[2px] border border-border bg-background px-1">
          <span className="text-[10px] text-muted-foreground">max</span>
          <Input
            type="number"
            min={0}
            max={22}
            step="any"
            value={maxZoom}
            disabled={disabled}
            aria-label={`${ariaPrefix}最大显示层级`}
            className="h-5 border-0 bg-transparent px-0 text-[11px] shadow-none focus-visible:ring-0"
            onChange={(e) => onChangeMax(Math.max(0, Math.min(22, num(e.target.value, 19))))}
          />
        </div>
      </div>
    </PropertyRow>
  )
}

function PopupPanelSection({
  popupLayerId,
  popupDisplayMode = "follow",
  popupOffset = [0, -12],
  popupCandidates = [],
  disabled,
  ariaPrefix,
  onChange,
}: {
  popupLayerId?: string
  popupDisplayMode?: WhaleMap2dPopupDisplayMode
  popupOffset?: [number, number]
  popupCandidates?: ReadonlyArray<{ id: string; name?: string }>
  disabled?: boolean
  ariaPrefix: string
  onChange: (patch: {
    popupLayerId?: string
    popupDisplayMode?: WhaleMap2dPopupDisplayMode
    popupOffset?: [number, number]
  }) => void
}) {
  const [open, setOpen] = useState(false)
  return (
    <InspectorSection title="面板设置" open={open} onOpenChange={setOpen}>
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        <PropertyRow label="绑定弹窗面板" disabled={disabled}>
          <Select
            value={popupLayerId || "__none__"}
            disabled={disabled}
            onValueChange={(v) => onChange({ popupLayerId: v === "__none__" ? undefined : v })}
          >
            <SelectTrigger
              size="sm"
              aria-label={`${ariaPrefix}绑定弹窗面板`}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
            >
              <SelectValue placeholder="未绑定弹窗" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value="__none__" className="text-xs">未绑定弹窗</SelectItem>
                {popupCandidates.map((p) => (
                  <SelectItem key={p.id} value={p.id} className="text-xs">
                    {p.name || p.id}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </PropertyRow>
        <PropertyRow label="显示方式" disabled={disabled}>
          <div className="grid flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-border">
            {(
              [
                ["follow", "二维跟随"],
                ["fixed", "二维固定"],
              ] as const
            ).map(([mode, lbl]) => (
              <button
                key={mode}
                type="button"
                disabled={disabled}
                onClick={() => onChange({ popupDisplayMode: mode })}
                className={`h-6 text-[11px] transition-colors ${
                  popupDisplayMode === mode
                    ? "bg-[#1677ff] font-medium text-white"
                    : "bg-card text-muted-foreground hover:text-foreground"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </PropertyRow>
        <PropertyRow label="偏移 (X / Y)" disabled={disabled}>
          <div className="grid flex-1 grid-cols-2 gap-1">
            <Input
              type="number"
              aria-label={`${ariaPrefix}面板X偏移`}
              value={popupOffset[0]}
              disabled={disabled}
              className="h-6 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => onChange({ popupOffset: [num(e.target.value, 0), popupOffset[1]] })}
            />
            <Input
              type="number"
              aria-label={`${ariaPrefix}面板Y偏移`}
              value={popupOffset[1]}
              disabled={disabled}
              className="h-6 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => onChange({ popupOffset: [popupOffset[0], num(e.target.value, -12)] })}
            />
          </div>
        </PropertyRow>
      </FieldGroup>
    </InspectorSection>
  )
}

function VectorStyleSections({
  style,
  popupCandidates,
  disabled,
  ariaPrefix,
  onPatch,
}: {
  style: WhaleMap2dVectorLayerStyle
  popupCandidates?: ReadonlyArray<{ id: string; name?: string }>
  disabled?: boolean
  ariaPrefix: string
  onPatch: (patch: Partial<WhaleMap2dVectorLayerStyle>) => void
}) {
  const [styleOpen, setStyleOpen] = useState(true)
  const [textOpen, setTextOpen] = useState(false)
  const [tab, setTab] = useState<StyleStateTab>("default")
  const lbl = style.label ?? {}

  const fillVal =
    tab === "hover"
      ? (style.hoverFillColor ?? "#38bdf866")
      : tab === "selected"
        ? (style.selectedFillColor ?? "#f59e0b66")
        : (style.fillColor ?? "#2563eb44")

  return (
    <>
      <InspectorSection title="基本样式" open={styleOpen} onOpenChange={setStyleOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <StyleStateTabs value={tab} disabled={disabled} onChange={setTab} />
          <PropertyRow
            label={tab === "hover" ? "悬停填充色" : tab === "selected" ? "选中填充色" : "填充颜色"}
            disabled={disabled}
          >
            <Input
              value={fillVal}
              disabled={disabled}
              aria-label={`${ariaPrefix}填充颜色`}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
              onChange={(e) => {
                const v = e.target.value
                if (tab === "hover") onPatch({ hoverFillColor: v })
                else if (tab === "selected") onPatch({ selectedFillColor: v })
                else onPatch({ fillColor: v })
              }}
            />
          </PropertyRow>
          <PropertyRow label="线条类型" disabled={disabled}>
            <div className="grid flex-1 grid-cols-3 overflow-hidden rounded-[2px] border border-border">
              {(
                [
                  ["solid", "实线"],
                  ["dashed", "虚线"],
                  ["dotted", "点线"],
                ] as const
              ).map(([lt, label]) => (
                <button
                  key={lt}
                  type="button"
                  disabled={disabled}
                  onClick={() => onPatch({ lineType: lt })}
                  className={`h-6 text-[11px] transition-colors ${
                    (style.lineType ?? "solid") === lt
                      ? "bg-[#1677ff] font-medium text-white"
                      : "bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </PropertyRow>
          <PropertyRow label="描边色 / 线宽" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <Input
                value={style.strokeColor ?? "#38bdf8"}
                disabled={disabled}
                aria-label={`${ariaPrefix}描边颜色`}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => onPatch({ strokeColor: e.target.value })}
              />
              <Input
                type="number"
                min={0.5}
                max={12}
                step={0.5}
                value={style.strokeWidth ?? 1.5}
                disabled={disabled}
                aria-label={`${ariaPrefix}描边线宽`}
                className="h-6 w-14 rounded-[2px] px-1 text-xs"
                onChange={(e) => onPatch({ strokeWidth: Math.max(0.5, num(e.target.value, 1.5)) })}
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <InspectorSection title="图形文本" open={textOpen} onOpenChange={setTextOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="显示文本" disabled={disabled}>
            <Switch
              size="sm"
              checked={lbl.visible !== false}
              disabled={disabled}
              onCheckedChange={(visible) => onPatch({ label: { ...lbl, visible } })}
            />
          </PropertyRow>
          <PropertyRow label="文本来源字段" disabled={disabled}>
            <Input
              value={style.textSourceField ?? "name"}
              disabled={disabled}
              aria-label={`${ariaPrefix}文本来源字段`}
              className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
              onChange={(e) => onPatch({ textSourceField: e.target.value })}
            />
          </PropertyRow>
          <PropertyRow label="颜色 / 字号" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <Input
                value={lbl.color ?? "#e2e8f0"}
                disabled={disabled}
                className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => onPatch({ label: { ...lbl, color: e.target.value } })}
              />
              <Input
                type="number"
                min={8}
                max={28}
                value={lbl.fontSize ?? 11}
                disabled={disabled}
                className="h-6 w-14 rounded-[2px] px-1 text-xs"
                onChange={(e) =>
                  onPatch({ label: { ...lbl, fontSize: Math.max(8, num(e.target.value, 11)) } })
                }
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <PopupPanelSection
        popupLayerId={style.popupLayerId}
        popupDisplayMode={style.popupDisplayMode}
        popupOffset={style.popupOffset}
        popupCandidates={popupCandidates}
        disabled={disabled}
        ariaPrefix={ariaPrefix}
        onChange={(p) => onPatch(p)}
      />
    </>
  )
}

/**
 * URL text input that buffers typing locally and commits only on Enter or blur
 * so typing partial GeoJSON / WFS URLs never spams 404 network fetches.
 */
export function CommitUrlInput({
  value,
  placeholder,
  disabled = false,
  ariaLabel,
  className,
  onCommit,
}: {
  value: string
  placeholder?: string
  disabled?: boolean
  ariaLabel?: string
  className?: string
  onCommit: (next: string) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const draftRef = useRef<string | null>(null)
  const latestRef = useRef({ value, onCommit })

  useEffect(() => {
    latestRef.current = { value, onCommit }
  })

  const commit = () => {
    const pending = draftRef.current
    if (pending === null) return
    draftRef.current = null
    setDraft(null)
    const trimmed = pending.trim()
    if (trimmed !== latestRef.current.value) {
      latestRef.current.onCommit(trimmed)
    }
  }

  return (
    <Input
      value={draft ?? value}
      placeholder={placeholder}
      disabled={disabled}
      aria-label={ariaLabel}
      className={className}
      onChange={(e) => {
        draftRef.current = e.target.value
        setDraft(e.target.value)
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          commit()
        } else if (e.key === "Escape") {
          draftRef.current = null
          setDraft(null)
        }
      }}
      onBlur={commit}
    />
  )
}

export function MvtServiceEditor({
  cfg,
  disabled = false,
  popupCandidates,
  onCommit,
}: Map2dSubEditorProps) {
  const [open, setOpen] = useState(true)
  const style = cfg.mvtLayerStyle ?? {}
  const patchStyle = (p: Partial<WhaleMap2dVectorLayerStyle>) =>
    onCommit((prev) => ({ ...prev, mvtLayerStyle: { ...prev.mvtLayerStyle, ...p } }))

  return (
    <div className="flex flex-col gap-px">
      <InspectorSection title="基本设置" open={open} onOpenChange={setOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="是否显示" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.visible !== false}
              disabled={disabled}
              aria-label="显示MVT矢量瓦片"
              onCheckedChange={(visible) => patchStyle({ visible })}
            />
          </PropertyRow>
          <PropertyRow label="图层层级" disabled={disabled}>
            <Input
              type="number"
              min={-100}
              max={999}
              value={style.zIndex ?? 10}
              disabled={disabled}
              className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchStyle({ zIndex: Math.round(num(e.target.value, 10)) })}
            />
          </PropertyRow>
          <ZoomRangeRow
            minZoom={style.minZoom ?? 0}
            maxZoom={style.maxZoom ?? 19}
            disabled={disabled}
            ariaPrefix="MVT"
            onChangeMin={(minZoom) => patchStyle({ minZoom })}
            onChangeMax={(maxZoom) => patchStyle({ maxZoom })}
          />
          <PropertyRow label="MVT 地址" disabled={disabled}>
            <CommitUrlInput
              value={cfg.mvtUrl ?? ""}
              placeholder="https://tiles.example.com/{z}/{x}/{y}.pbf"
              disabled={disabled}
              ariaLabel="MVT 矢量瓦片地址"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
              onCommit={(mvtUrl) => onCommit((prev) => ({ ...prev, mvtUrl }))}
            />
          </PropertyRow>
          <PropertyRow label="Access Token" disabled={disabled}>
            <Input
              value={cfg.mvtToken ?? cfg.mapboxAccessToken}
              placeholder="pk.eyJ1..."
              disabled={disabled}
              aria-label="MVT Access Token"
              className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
              onChange={(e) =>
                onCommit((prev) => ({
                  ...prev,
                  mvtToken: e.target.value,
                  mapboxAccessToken: e.target.value,
                }))
              }
            />
          </PropertyRow>
          <PropertyRow label="Style URL" disabled={disabled}>
            <Input
              value={cfg.mvtStyleUrl ?? cfg.mapboxStyleUrl}
              placeholder="mapbox://styles/mapbox/dark-v11"
              disabled={disabled}
              aria-label="MVT Style URL"
              className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
              onChange={(e) =>
                onCommit((prev) => ({
                  ...prev,
                  mvtStyleUrl: e.target.value,
                  mapboxStyleUrl: e.target.value,
                }))
              }
            />
          </PropertyRow>
          <PropertyRow label="是否可点击" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.clickable !== false}
              disabled={disabled}
              onCheckedChange={(clickable) => patchStyle({ clickable })}
            />
          </PropertyRow>
          <PropertyRow label="选中切换视角" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.switchViewOnClick)}
              disabled={disabled}
              onCheckedChange={(switchViewOnClick) => patchStyle({ switchViewOnClick })}
            />
          </PropertyRow>
          <PropertyRow label="同时选中" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.multiSelect)}
              disabled={disabled}
              onCheckedChange={(multiSelect) => patchStyle({ multiSelect })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
      <VectorStyleSections
        style={style}
        popupCandidates={popupCandidates}
        disabled={disabled}
        ariaPrefix="MVT"
        onPatch={patchStyle}
      />
    </div>
  )
}

export function WfsServiceEditor({
  cfg,
  disabled = false,
  popupCandidates,
  onCommit,
}: Map2dSubEditorProps) {
  const [open, setOpen] = useState(true)
  const style = cfg.wfsLayerStyle ?? {}
  const patchStyle = (p: Partial<WhaleMap2dVectorLayerStyle>) =>
    onCommit((prev) => ({ ...prev, wfsLayerStyle: { ...prev.wfsLayerStyle, ...p } }))

  return (
    <div className="flex flex-col gap-px">
      <InspectorSection title="基本设置" open={open} onOpenChange={setOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="是否显示" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.visible !== false}
              disabled={disabled}
              aria-label="显示WFS要素"
              onCheckedChange={(visible) => patchStyle({ visible })}
            />
          </PropertyRow>
          <PropertyRow label="图层层级" disabled={disabled}>
            <Input
              type="number"
              min={-100}
              max={999}
              value={style.zIndex ?? 20}
              disabled={disabled}
              className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchStyle({ zIndex: Math.round(num(e.target.value, 20)) })}
            />
          </PropertyRow>
          <ZoomRangeRow
            minZoom={style.minZoom ?? 0}
            maxZoom={style.maxZoom ?? 19}
            disabled={disabled}
            ariaPrefix="WFS"
            onChangeMin={(minZoom) => patchStyle({ minZoom })}
            onChangeMax={(maxZoom) => patchStyle({ maxZoom })}
          />
          <PropertyRow label="WFS 地址" disabled={disabled}>
            <CommitUrlInput
              value={cfg.wfsUrl}
              placeholder="https://.../wfs?service=WFS&request=GetFeature"
              disabled={disabled}
              ariaLabel="WFS 服务地址"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
              onCommit={(wfsUrl) => onCommit((prev) => ({ ...prev, wfsUrl }))}
            />
          </PropertyRow>
          <PropertyRow label="WFS 图层名" disabled={disabled}>
            <Input
              value={style.wfsLayerName ?? ""}
              placeholder="workspace:layer_name"
              disabled={disabled}
              aria-label="WFS图层名"
              className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
              onChange={(e) => patchStyle({ wfsLayerName: e.target.value })}
            />
          </PropertyRow>
          <PropertyRow label="是否可点击" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.clickable !== false}
              disabled={disabled}
              onCheckedChange={(clickable) => patchStyle({ clickable })}
            />
          </PropertyRow>
          <PropertyRow label="选中切换视角" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.switchViewOnClick)}
              disabled={disabled}
              onCheckedChange={(switchViewOnClick) => patchStyle({ switchViewOnClick })}
            />
          </PropertyRow>
          <PropertyRow label="同时选中" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.multiSelect)}
              disabled={disabled}
              onCheckedChange={(multiSelect) => patchStyle({ multiSelect })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
      <VectorStyleSections
        style={style}
        popupCandidates={popupCandidates}
        disabled={disabled}
        ariaPrefix="WFS"
        onPatch={patchStyle}
      />
    </div>
  )
}

export function CustomGeoJsonEditor({
  cfg,
  disabled = false,
  popupCandidates,
  onCommit,
}: Map2dSubEditorProps) {
  const [open, setOpen] = useState(true)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const style = cfg.geoJsonLayerStyle ?? {}
  const patchStyle = (p: Partial<WhaleMap2dVectorLayerStyle>) =>
    onCommit((prev) => ({
      ...prev,
      geoJsonLayerStyle: { ...prev.geoJsonLayerStyle, ...p },
    }))

  return (
    <div className="flex flex-col gap-px">
      <InspectorSection title="基本设置" open={open} onOpenChange={setOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="是否显示" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.visible !== false}
              disabled={disabled}
              aria-label="显示自定义GeoJSON"
              onCheckedChange={(visible) => patchStyle({ visible })}
            />
          </PropertyRow>
          <PropertyRow label="图层层级" disabled={disabled}>
            <Input
              type="number"
              min={-100}
              max={999}
              value={style.zIndex ?? 30}
              disabled={disabled}
              className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchStyle({ zIndex: Math.round(num(e.target.value, 30)) })}
            />
          </PropertyRow>
          <ZoomRangeRow
            minZoom={style.minZoom ?? 0}
            maxZoom={style.maxZoom ?? 19}
            disabled={disabled}
            ariaPrefix="GeoJSON"
            onChangeMin={(minZoom) => patchStyle({ minZoom })}
            onChangeMax={(maxZoom) => patchStyle({ maxZoom })}
          />
          <PropertyRow label="GeoJSON 地址" disabled={disabled}>
            <CommitUrlInput
              value={cfg.geoJsonUrl}
              placeholder="https://.../custom.geojson"
              disabled={disabled}
              ariaLabel="自定义 GeoJSON 地址"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
              onCommit={(geoJsonUrl) => onCommit((prev) => ({ ...prev, geoJsonUrl }))}
            />
          </PropertyRow>
          <PropertyRow label="本地文件" disabled={disabled}>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
              <input
                ref={fileRef}
                type="file"
                accept=".geojson,.json,application/geo+json,application/json"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  e.target.value = ""
                  if (!file) return
                  const reader = new FileReader()
                  reader.onload = () => {
                    const text = typeof reader.result === "string" ? reader.result : ""
                    try {
                      const parsed = JSON.parse(text) as { features?: unknown; geometry?: unknown }
                      if (!Array.isArray(parsed?.features) && !parsed?.geometry) {
                        setUploadError("GeoJSON 缺少 features 数组")
                        return
                      }
                      setUploadError(null)
                      onCommit((prev) => ({ ...prev, customGeoJson: text }))
                    } catch {
                      setUploadError("GeoJSON 解析失败")
                    }
                  }
                  reader.readAsText(file)
                }}
              />
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                className="h-6 min-w-0 flex-1 whitespace-nowrap px-1.5 text-[11px]"
                onClick={() => fileRef.current?.click()}
              >
                <Upload data-icon="inline-start" />
                {cfg.customGeoJson ? "替换文件" : "上传 .geojson"}
              </Button>
              {cfg.customGeoJson && (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  className="h-6 shrink-0 whitespace-nowrap px-1.5 text-[11px]"
                  onClick={() => {
                    setUploadError(null)
                    onCommit((prev) => ({ ...prev, customGeoJson: undefined }))
                  }}
                >
                  清除
                </Button>
              )}
            </div>
          </PropertyRow>
          {uploadError && <div className="text-[10px] text-destructive">{uploadError}</div>}
          <PropertyRow label="属性主键" disabled={disabled}>
            <Input
              value={cfg.geoJsonKeyProp}
              disabled={disabled}
              aria-label="GeoJSON 属性主键"
              className="h-6 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => onCommit((prev) => ({ ...prev, geoJsonKeyProp: e.target.value }))}
            />
          </PropertyRow>
          <PropertyRow label="允许点击" disabled={disabled}>
            <Switch
              checked={cfg.geoJsonClickable}
              disabled={disabled}
              onCheckedChange={(geoJsonClickable) =>
                onCommit((prev) => ({ ...prev, geoJsonClickable }))
              }
            />
          </PropertyRow>
          <PropertyRow label="选中切换视角" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.switchViewOnClick)}
              disabled={disabled}
              onCheckedChange={(switchViewOnClick) => patchStyle({ switchViewOnClick })}
            />
          </PropertyRow>
          <PropertyRow label="同时选中" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.multiSelect)}
              disabled={disabled}
              onCheckedChange={(multiSelect) => patchStyle({ multiSelect })}
            />
          </PropertyRow>
          <PropertyRow label="自动刷新 (秒)" disabled={disabled}>
            <Input
              type="number"
              min={0}
              value={cfg.geoJsonRefreshSec}
              disabled={disabled}
              className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
              onChange={(e) =>
                onCommit((prev) => ({
                  ...prev,
                  geoJsonRefreshSec: Math.max(0, Math.round(num(e.target.value, 0))),
                }))
              }
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
      <VectorStyleSections
        style={style}
        popupCandidates={popupCandidates}
        disabled={disabled}
        ariaPrefix="GeoJSON"
        onPatch={patchStyle}
      />
    </div>
  )
}

export function BasemapLayerEditor({ cfg, disabled = false, onCommit }: Map2dSubEditorProps) {
  const [open, setOpen] = useState(true)
  const bm = cfg.basemapStyle ?? {}
  const patchBm = (p: Partial<NonNullable<WhaleMap2dConfig["basemapStyle"]>>) =>
    onCommit((prev) => ({ ...prev, basemapStyle: { ...prev.basemapStyle, ...p } }))

  return (
    <InspectorSection title="底图与影像叠加" open={open} onOpenChange={setOpen}>
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        <PropertyRow label="显示底图" disabled={disabled}>
          <Switch
            checked={cfg.basemapVisible !== false}
            disabled={disabled}
            onCheckedChange={(basemapVisible) =>
              onCommit((prev) => ({ ...prev, basemapVisible }))
            }
          />
        </PropertyRow>
        <PropertyRow label="显示影像瓦片" disabled={disabled}>
          <Switch
            checked={cfg.showImagery !== false}
            disabled={disabled}
            onCheckedChange={(showImagery) =>
              onCommit((prev) => ({ ...prev, showImagery }))
            }
          />
        </PropertyRow>
        <PropertyRow label="图层层级" disabled={disabled}>
          <Input
            type="number"
            min={-100}
            max={999}
            value={bm.zIndex ?? 0}
            disabled={disabled}
            className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
            onChange={(e) => patchBm({ zIndex: Math.round(num(e.target.value, 0)) })}
          />
        </PropertyRow>
        <ZoomRangeRow
          minZoom={bm.minZoom ?? 0}
          maxZoom={bm.maxZoom ?? 19}
          disabled={disabled}
          ariaPrefix="底图"
          onChangeMin={(minZoom) => patchBm({ minZoom })}
          onChangeMax={(maxZoom) => patchBm({ maxZoom })}
        />
        <PropertyRow label="自定义底图" disabled={disabled}>
          <CommitUrlInput
            value={bm.imageUrl ?? ""}
            placeholder="https://.../basemap.png"
            disabled={disabled}
            ariaLabel="自定义底图图片地址"
            className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
            onCommit={(imageUrl) => patchBm({ imageUrl })}
          />
        </PropertyRow>
        <PropertyRow label="瓦片不透明度" disabled={disabled}>
          <Slider
            min={0}
            max={1}
            step={0.05}
            disabled={disabled}
            value={[cfg.tileOpacity ?? 1]}
            onValueChange={([tileOpacity]) =>
              onCommit((prev) => ({ ...prev, tileOpacity: tileOpacity ?? 1 }))
            }
            className="flex-1"
          />
        </PropertyRow>
      </FieldGroup>
    </InspectorSection>
  )
}

export function WeatherHeatmapEditor({ cfg, disabled = false, onCommit }: Map2dSubEditorProps) {
  const [basicOpen, setBasicOpen] = useState(true)
  const [styleOpen, setStyleOpen] = useState(true)
  const wh: WhaleMap2dWeatherHeatmapConfig = cfg.weatherHeatmap ?? {
    enabled: true,
    zIndex: 40,
    minZoom: 0,
    maxZoom: 19,
    radiusPx: 42,
    blur: 0.85,
    opacity: 0.72,
    gradient: ["#1d4ed8", "#06b6d4", "#22c55e", "#facc15", "#ef4444"],
  }
  const patchWh = (p: Partial<WhaleMap2dWeatherHeatmapConfig>) =>
    onCommit((prev) => ({
      ...prev,
      weatherHeatmap: { ...(prev.weatherHeatmap ?? wh), ...p },
    }))
  const gradient = wh.gradient?.length
    ? wh.gradient
    : ["#1d4ed8", "#06b6d4", "#22c55e", "#facc15", "#ef4444"]

  return (
    <div data-testid="whalemap-2d-weather-heatmap-inspector" className="flex flex-col gap-px">
      <InspectorSection title="基本设置" open={basicOpen} onOpenChange={setBasicOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="开启气象热力图" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(wh.enabled)}
              disabled={disabled}
              aria-label="开启气象热力图"
              onCheckedChange={(enabled) => patchWh({ enabled })}
            />
          </PropertyRow>
          <PropertyRow label="图层层级" disabled={disabled}>
            <Input
              type="number"
              value={wh.zIndex ?? 40}
              disabled={disabled}
              className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchWh({ zIndex: Math.round(num(e.target.value, 40)) })}
            />
          </PropertyRow>
          <ZoomRangeRow
            minZoom={wh.minZoom ?? 0}
            maxZoom={wh.maxZoom ?? 19}
            disabled={disabled}
            ariaPrefix="气象热力图"
            onChangeMin={(minZoom) => patchWh({ minZoom })}
            onChangeMax={(maxZoom) => patchWh({ maxZoom })}
          />
        </FieldGroup>
      </InspectorSection>
      <InspectorSection title="气象热力设置" open={styleOpen} onOpenChange={setStyleOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="热力半径 (px)" disabled={disabled}>
            <Slider
              min={12}
              max={120}
              step={2}
              disabled={disabled}
              value={[wh.radiusPx ?? 42]}
              onValueChange={([radiusPx]) => patchWh({ radiusPx: radiusPx ?? 42 })}
              className="flex-1"
            />
          </PropertyRow>
          <PropertyRow label="模糊度" disabled={disabled}>
            <Slider
              min={0.2}
              max={1.5}
              step={0.05}
              disabled={disabled}
              value={[wh.blur ?? 0.85]}
              onValueChange={([blur]) => patchWh({ blur: blur ?? 0.85 })}
              className="flex-1"
            />
          </PropertyRow>
          <PropertyRow label="不透明度" disabled={disabled}>
            <Slider
              min={0.1}
              max={1}
              step={0.05}
              disabled={disabled}
              value={[wh.opacity ?? 0.72]}
              onValueChange={([opacity]) => patchWh({ opacity: opacity ?? 0.72 })}
              className="flex-1"
            />
          </PropertyRow>
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] text-muted-foreground">热力色带</span>
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled}
                className="h-5 px-1.5 text-[10px]"
                onClick={() => patchWh({ gradient: [...gradient, "#ef4444"] })}
              >
                <Plus data-icon="inline-start" />
                色标
              </Button>
            </div>
            <div className="flex flex-wrap gap-1">
              {gradient.map((c, idx) => (
                <div
                  key={`${idx}-${c}`}
                  className="flex items-center gap-0.5 rounded-[2px] border border-border bg-card px-1 py-0.5"
                >
                  <input
                    type="color"
                    aria-label={`气象热力色标 ${idx + 1}`}
                    disabled={disabled}
                    value={/^#[0-9a-fA-F]{6}$/.test(c) ? c : "#ef4444"}
                    onChange={(e) =>
                      patchWh({ gradient: gradient.map((x, i) => (i === idx ? e.target.value : x)) })
                    }
                    className="size-4 cursor-pointer rounded-[2px] border-0 bg-transparent p-0"
                  />
                  {gradient.length > 2 && (
                    <button
                      type="button"
                      disabled={disabled}
                      aria-label={`删除气象热力色标 ${idx + 1}`}
                      onClick={() => patchWh({ gradient: gradient.filter((_, i) => i !== idx) })}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <X className="size-2.5" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}

export function WeatherWaveEditor({ cfg, disabled = false, onCommit }: Map2dSubEditorProps) {
  const [basicOpen, setBasicOpen] = useState(true)
  const [styleOpen, setStyleOpen] = useState(true)
  const ww: WhaleMap2dWeatherWaveConfig = cfg.weatherWave ?? {
    enabled: true,
    zIndex: 42,
    minZoom: 0,
    maxZoom: 19,
    density: 96,
    speed: 1,
    lineWidth: 1.6,
    opacity: 0.78,
    color: "#38bdf8",
  }
  const patchWw = (p: Partial<WhaleMap2dWeatherWaveConfig>) =>
    onCommit((prev) => ({
      ...prev,
      weatherWave: { ...(prev.weatherWave ?? ww), ...p },
    }))

  return (
    <div data-testid="whalemap-2d-weather-wave-inspector" className="flex flex-col gap-px">
      <InspectorSection title="基本设置" open={basicOpen} onOpenChange={setBasicOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="开启波浪层" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(ww.enabled)}
              disabled={disabled}
              aria-label="开启波浪层"
              onCheckedChange={(enabled) => patchWw({ enabled })}
            />
          </PropertyRow>
          <PropertyRow label="图层层级" disabled={disabled}>
            <Input
              type="number"
              value={ww.zIndex ?? 42}
              disabled={disabled}
              className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchWw({ zIndex: Math.round(num(e.target.value, 42)) })}
            />
          </PropertyRow>
          <ZoomRangeRow
            minZoom={ww.minZoom ?? 0}
            maxZoom={ww.maxZoom ?? 19}
            disabled={disabled}
            ariaPrefix="波浪"
            onChangeMin={(minZoom) => patchWw({ minZoom })}
            onChangeMax={(maxZoom) => patchWw({ maxZoom })}
          />
        </FieldGroup>
      </InspectorSection>
      <InspectorSection title="波浪样式设置" open={styleOpen} onOpenChange={setStyleOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="粒子密度" disabled={disabled}>
            <Slider
              min={16}
              max={240}
              step={8}
              disabled={disabled}
              value={[ww.density ?? 96]}
              onValueChange={([density]) => patchWw({ density: density ?? 96 })}
              className="flex-1"
            />
          </PropertyRow>
          <PropertyRow label="波动速度" disabled={disabled}>
            <Slider
              min={0.1}
              max={4}
              step={0.1}
              disabled={disabled}
              value={[ww.speed ?? 1]}
              onValueChange={([speed]) => patchWw({ speed: speed ?? 1 })}
              className="flex-1"
            />
          </PropertyRow>
          <PropertyRow label="线宽 / 透明度" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 gap-1">
              <Input
                type="number"
                min={0.5}
                max={6}
                step={0.2}
                aria-label="波浪线宽"
                value={ww.lineWidth ?? 1.6}
                disabled={disabled}
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchWw({ lineWidth: Math.max(0.5, num(e.target.value, 1.6)) })}
              />
              <Input
                type="number"
                min={0.1}
                max={1}
                step={0.05}
                aria-label="波浪不透明度"
                value={ww.opacity ?? 0.78}
                disabled={disabled}
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchWw({ opacity: Math.max(0.1, Math.min(1, num(e.target.value, 0.78))) })
                }
              />
            </div>
          </PropertyRow>
          <PropertyRow label="波浪颜色" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <input
                type="color"
                aria-label="波浪颜色色块"
                disabled={disabled}
                value={/^#[0-9a-f]{6}$/i.test(ww.color ?? "") ? ww.color : "#38bdf8"}
                onChange={(e) => patchWw({ color: e.target.value })}
                className="size-6 shrink-0 cursor-pointer rounded-[2px] border border-border bg-transparent p-0"
              />
              <Input
                value={ww.color ?? "#38bdf8"}
                disabled={disabled}
                aria-label="波浪颜色"
                className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => patchWw({ color: e.target.value })}
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}

export function WeatherIsolineEditor({ cfg, disabled = false, onCommit }: Map2dSubEditorProps) {
  const [basicOpen, setBasicOpen] = useState(true)
  const [styleOpen, setStyleOpen] = useState(true)
  const wi: WhaleMap2dWeatherIsolineConfig = cfg.weatherIsoline ?? {
    enabled: true,
    zIndex: 44,
    minZoom: 0,
    maxZoom: 19,
    levels: 8,
    interval: 4,
    lineWidth: 1.4,
    color: "#e2e8f0",
    showLabels: true,
    labelFontSize: 10,
    fillBands: false,
    opacity: 0.85,
  }
  const patchWi = (p: Partial<WhaleMap2dWeatherIsolineConfig>) =>
    onCommit((prev) => ({
      ...prev,
      weatherIsoline: { ...(prev.weatherIsoline ?? wi), ...p },
    }))

  return (
    <div data-testid="whalemap-2d-weather-isoline-inspector" className="flex flex-col gap-px">
      <InspectorSection title="基本设置" open={basicOpen} onOpenChange={setBasicOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="开启等值线" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(wi.enabled)}
              disabled={disabled}
              aria-label="开启等值线"
              onCheckedChange={(enabled) => patchWi({ enabled })}
            />
          </PropertyRow>
          <PropertyRow label="图层层级" disabled={disabled}>
            <Input
              type="number"
              value={wi.zIndex ?? 44}
              disabled={disabled}
              className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchWi({ zIndex: Math.round(num(e.target.value, 44)) })}
            />
          </PropertyRow>
          <ZoomRangeRow
            minZoom={wi.minZoom ?? 0}
            maxZoom={wi.maxZoom ?? 19}
            disabled={disabled}
            ariaPrefix="等值线"
            onChangeMin={(minZoom) => patchWi({ minZoom })}
            onChangeMax={(maxZoom) => patchWi({ maxZoom })}
          />
        </FieldGroup>
      </InspectorSection>
      <InspectorSection title="等值线样式设置" open={styleOpen} onOpenChange={setStyleOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="等值线层数" disabled={disabled}>
            <Input
              type="number"
              min={3}
              max={24}
              aria-label="等值线层数"
              value={wi.levels ?? 8}
              disabled={disabled}
              className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
              onChange={(e) =>
                patchWi({ levels: Math.max(3, Math.min(24, Math.round(num(e.target.value, 8)))) })
              }
            />
          </PropertyRow>
          <PropertyRow label="间隔 / 线宽" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 gap-1">
              <Input
                type="number"
                min={1}
                max={20}
                aria-label="等值线间隔"
                value={wi.interval ?? 4}
                disabled={disabled}
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchWi({ interval: Math.max(1, num(e.target.value, 4)) })}
              />
              <Input
                type="number"
                min={0.5}
                max={5}
                step={0.2}
                aria-label="等值线线宽"
                value={wi.lineWidth ?? 1.4}
                disabled={disabled}
                className="h-6 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchWi({ lineWidth: Math.max(0.5, num(e.target.value, 1.4)) })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="线条颜色" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <input
                type="color"
                aria-label="等值线颜色色块"
                disabled={disabled}
                value={/^#[0-9a-f]{6}$/i.test(wi.color ?? "") ? wi.color : "#e2e8f0"}
                onChange={(e) => patchWi({ color: e.target.value })}
                className="size-6 shrink-0 cursor-pointer rounded-[2px] border border-border bg-transparent p-0"
              />
              <Input
                value={wi.color ?? "#e2e8f0"}
                disabled={disabled}
                aria-label="等值线颜色"
                className="h-6 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => patchWi({ color: e.target.value })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="显示标注数值" disabled={disabled}>
            <Switch
              size="sm"
              checked={wi.showLabels !== false}
              disabled={disabled}
              aria-label="显示等值线标注"
              onCheckedChange={(showLabels) => patchWi({ showLabels })}
            />
          </PropertyRow>
          {wi.showLabels !== false && (
            <PropertyRow label="标注字号" disabled={disabled}>
              <Input
                type="number"
                min={8}
                max={20}
                value={wi.labelFontSize ?? 10}
                disabled={disabled}
                className="h-6 w-20 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchWi({ labelFontSize: Math.max(8, Math.min(20, num(e.target.value, 10))) })
                }
              />
            </PropertyRow>
          )}
          <PropertyRow label="等值色带填充" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(wi.fillBands)}
              disabled={disabled}
              aria-label="等值线色带填充"
              onCheckedChange={(fillBands) => patchWi({ fillBands })}
            />
          </PropertyRow>
          <PropertyRow label="不透明度" disabled={disabled}>
            <Slider
              min={0.1}
              max={1}
              step={0.05}
              disabled={disabled}
              value={[wi.opacity ?? 0.85]}
              onValueChange={([opacity]) => patchWi({ opacity: opacity ?? 0.85 })}
              className="flex-1"
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}

export function FlylineLayerEditor({
  cfg,
  selectedId,
  disabled = false,
  popupCandidates,
  onCommit,
}: Map2dSubEditorProps) {
  const [basicOpen, setBasicOpen] = useState(true)
  const [endpointOpen, setEndpointOpen] = useState(false)
  const [styleOpen, setStyleOpen] = useState(true)
  const [listOpen, setListOpen] = useState(true)
  const [tab, setTab] = useState<StyleStateTab>("default")

  const style: WhaleMap2dFlylineLayerStyle = cfg.flylineLayerStyle ?? {}
  const patchStyle = (p: Partial<WhaleMap2dFlylineLayerStyle>) =>
    onCommit((prev) => ({
      ...prev,
      flylineLayerStyle: { ...prev.flylineLayerStyle, ...p },
    }))
  const patchEndpoint = (which: "start" | "end", p: Partial<WhaleMap2dEndpointStyle>) =>
    patchStyle({ [which]: { ...(style[which] ?? { visible: true, mode: "color", size: 8 }), ...p } })

  const list = selectedId ? cfg.flylines.filter((x) => x.id === selectedId) : cfg.flylines
  const activeColor =
    tab === "hover"
      ? (style.hoverColor ?? "#fde047")
      : tab === "selected"
        ? (style.selectedColor ?? "#f97316")
        : (style.color ?? "#38bdf8")

  return (
    <div data-testid="whalemap-2d-flyline-inspector" className="flex flex-col gap-px">
      <InspectorSection title="基本设置" open={basicOpen} onOpenChange={setBasicOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="是否显示" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.visible !== false && !(cfg.hiddenGroups ?? []).includes("flylines")}
              disabled={disabled}
              aria-label="显示飞线组"
              onCheckedChange={(visible) =>
                onCommit((prev) => ({
                  ...prev,
                  flylineLayerStyle: { ...prev.flylineLayerStyle, visible },
                  hiddenGroups: visible
                    ? (prev.hiddenGroups ?? []).filter((g) => g !== "flylines")
                    : Array.from(new Set([...(prev.hiddenGroups ?? []), "flylines"])),
                }))
              }
            />
          </PropertyRow>
          <PropertyRow label="是否可点击" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.clickable !== false}
              disabled={disabled}
              onCheckedChange={(clickable) => patchStyle({ clickable })}
            />
          </PropertyRow>
          <PropertyRow label="同时选中" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.multiSelect)}
              disabled={disabled}
              onCheckedChange={(multiSelect) => patchStyle({ multiSelect })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <InspectorSection title="起点&终点样式" open={endpointOpen} onOpenChange={setEndpointOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          {(
            [
              ["start", "起点"],
              ["end", "终点"],
            ] as const
          ).map(([which, lbl]) => {
            const ep = style[which] ?? { visible: true, mode: "color", color: "#38bdf8", size: 8 }
            return (
              <div key={which} className="flex flex-col gap-1 rounded-[2px] border border-border/70 p-1.5">
                <PropertyRow label={`显示${lbl}`} disabled={disabled}>
                  <Switch
                    size="sm"
                    checked={ep.visible !== false}
                    disabled={disabled}
                    onCheckedChange={(visible) => patchEndpoint(which, { visible })}
                  />
                </PropertyRow>
                <PropertyRow label={`${lbl}样式`} disabled={disabled}>
                  <div className="flex flex-1 items-center gap-1">
                    <Select
                      value={ep.mode ?? "color"}
                      disabled={disabled}
                      onValueChange={(m) => patchEndpoint(which, { mode: m as "color" | "image" })}
                    >
                      <SelectTrigger size="sm" className="h-5 w-16 rounded-[2px] px-1 text-[10px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="color" className="text-xs">颜色</SelectItem>
                        <SelectItem value="image" className="text-xs">图片</SelectItem>
                      </SelectContent>
                    </Select>
                    <Input
                      value={ep.mode === "image" ? (ep.imageUrl ?? "") : (ep.color ?? "#38bdf8")}
                      disabled={disabled}
                      placeholder={ep.mode === "image" ? "图片地址" : "#38bdf8"}
                      className="h-5 min-w-0 flex-1 rounded-[2px] px-1 font-mono text-[10px]"
                      onChange={(e) =>
                        patchEndpoint(
                          which,
                          ep.mode === "image"
                            ? { imageUrl: e.target.value }
                            : { color: e.target.value },
                        )
                      }
                    />
                    <Input
                      type="number"
                      min={2}
                      max={32}
                      value={ep.size ?? 8}
                      disabled={disabled}
                      className="h-5 w-11 rounded-[2px] px-1 text-[10px]"
                      onChange={(e) => patchEndpoint(which, { size: Math.max(2, num(e.target.value, 8)) })}
                    />
                  </div>
                </PropertyRow>
              </div>
            )
          })}
        </FieldGroup>
      </InspectorSection>

      <InspectorSection title="飞线样式" open={styleOpen} onOpenChange={setStyleOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <StyleStateTabs value={tab} disabled={disabled} onChange={setTab} />
          <PropertyRow label="线型 / 样式" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 gap-1">
              <Select
                value={style.lineType ?? "solid"}
                disabled={disabled}
                onValueChange={(v) => patchStyle({ lineType: v as "solid" | "dashed" })}
              >
                <SelectTrigger size="sm" aria-label="飞线线型" className="h-6 rounded-[2px] px-1.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="solid" className="text-xs">实线</SelectItem>
                  <SelectItem value="dashed" className="text-xs">虚线</SelectItem>
                </SelectContent>
              </Select>
              <Select
                value={style.lineStyle ?? "curve"}
                disabled={disabled}
                onValueChange={(v) => {
                  const nextStyle = v as "curve" | "straight"
                  onCommit((prev) => ({
                    ...prev,
                    flylineLayerStyle: { ...prev.flylineLayerStyle, lineStyle: nextStyle },
                    flylines: prev.flylines.map((f) => ({ ...f, lineStyle: nextStyle })),
                  }))
                }}
              >
                <SelectTrigger size="sm" aria-label="飞线轨迹样式" className="h-6 rounded-[2px] px-1.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="curve" className="text-xs">曲线</SelectItem>
                  <SelectItem value="straight" className="text-xs">直线</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </PropertyRow>
          <PropertyRow
            label={tab === "hover" ? "悬停颜色" : tab === "selected" ? "选中颜色" : "颜色 / 线宽"}
            disabled={disabled}
          >
            <div className="flex flex-1 items-center gap-1">
              <Input
                value={activeColor}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => {
                  const v = e.target.value
                  if (tab === "hover") patchStyle({ hoverColor: v })
                  else if (tab === "selected") patchStyle({ selectedColor: v })
                  else patchStyle({ color: v })
                }}
              />
              <Input
                type="number"
                min={0.5}
                max={12}
                step={0.5}
                value={style.width ?? 2}
                disabled={disabled}
                className="h-6 w-14 rounded-[2px] px-1 text-xs"
                onChange={(e) => patchStyle({ width: Math.max(0.5, num(e.target.value, 2)) })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="开启动画" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.animate !== false}
              disabled={disabled}
              onCheckedChange={(animate) =>
                onCommit((prev) => ({
                  ...prev,
                  flylineLayerStyle: { ...prev.flylineLayerStyle, animate },
                  flylines: prev.flylines.map((f) => ({ ...f, animate })),
                }))
              }
            />
          </PropertyRow>
          <PropertyRow label="显示飞行物" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.showFlyObject !== false}
              disabled={disabled}
              onCheckedChange={(showFlyObject) => patchStyle({ showFlyObject })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <PopupPanelSection
        popupLayerId={style.popupLayerId}
        popupDisplayMode={style.popupDisplayMode}
        popupOffset={style.popupOffset}
        popupCandidates={popupCandidates}
        disabled={disabled}
        ariaPrefix="飞线"
        onChange={(p) => patchStyle(p)}
      />

      <InspectorSection title={`飞线列表 (${cfg.flylines.length})`} open={listOpen} onOpenChange={setListOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() =>
              onCommit((prev) => ({
                ...prev,
                flylines: [
                  ...prev.flylines,
                  {
                    id: `fl-${Date.now().toString(36)}`,
                    name: `飞线 ${prev.flylines.length + 1}`,
                    from: [116.3919, 39.9071],
                    to: [120.1551, 30.2741],
                    color: style.color ?? "#38bdf8",
                    curvature: 0.24,
                    width: style.width ?? 2,
                    speed: 1,
                    lineStyle: style.lineStyle ?? "curve",
                    animate: style.animate !== false,
                  },
                ],
              }))
            }
          >
            <Plus data-icon="inline-start" />
            新增飞线
          </Button>
          {list.map((fl) => (
            <div key={fl.id} className="flex flex-col gap-1 rounded-[2px] border border-border p-1.5">
              <div className="flex items-center gap-1">
                <Input
                  value={fl.name}
                  disabled={disabled}
                  aria-label={`飞线名称 ${fl.name}`}
                  className="h-5 flex-1 rounded-[2px] px-1 text-[11px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      flylines: prev.flylines.map((x) =>
                        x.id === fl.id ? { ...x, name: e.target.value } : x,
                      ),
                    }))
                  }
                />
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={`删除飞线 ${fl.name}`}
                  onClick={() =>
                    onCommit((prev) => ({
                      ...prev,
                      flylines: prev.flylines.filter((x) => x.id !== fl.id),
                    }))
                  }
                >
                  <Trash2 />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-1 text-[10px]">
                <Input
                  value={fl.color ?? "#38bdf8"}
                  disabled={disabled}
                  className="h-5 rounded-[2px] px-1 font-mono text-[10px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      flylines: prev.flylines.map((x) =>
                        x.id === fl.id ? { ...x, color: e.target.value } : x,
                      ),
                    }))
                  }
                />
                <Input
                  type="number"
                  step={0.1}
                  value={fl.speed ?? 1}
                  disabled={disabled}
                  placeholder="速度"
                  className="h-5 rounded-[2px] px-1 text-[10px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      flylines: prev.flylines.map((x) =>
                        x.id === fl.id ? { ...x, speed: Math.max(0.1, num(e.target.value, 1)) } : x,
                      ),
                    }))
                  }
                />
                <Input
                  type="number"
                  step={0.05}
                  value={fl.curvature ?? 0.24}
                  disabled={disabled}
                  placeholder="弧度"
                  className="h-5 rounded-[2px] px-1 text-[10px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      flylines: prev.flylines.map((x) =>
                        x.id === fl.id ? { ...x, curvature: num(e.target.value, 0.24) } : x,
                      ),
                    }))
                  }
                />
                <Input
                  type="number"
                  step={0.2}
                  value={fl.width ?? 2}
                  disabled={disabled}
                  placeholder="线宽"
                  className="h-5 rounded-[2px] px-1 text-[10px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      flylines: prev.flylines.map((x) =>
                        x.id === fl.id ? { ...x, width: Math.max(0.5, num(e.target.value, 2)) } : x,
                      ),
                    }))
                  }
                />
              </div>
            </div>
          ))}
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}

export function PolylineLayerEditor({
  cfg,
  selectedId,
  disabled = false,
  popupCandidates,
  onCommit,
}: Map2dSubEditorProps) {
  const [basicOpen, setBasicOpen] = useState(true)
  const [animOpen, setAnimOpen] = useState(false)
  const [styleOpen, setStyleOpen] = useState(true)
  const [listOpen, setListOpen] = useState(true)
  const [tab, setTab] = useState<StyleStateTab>("default")

  const style: WhaleMap2dPolylineLayerStyle = cfg.polylineLayerStyle ?? {}
  const patchStyle = (p: Partial<WhaleMap2dPolylineLayerStyle>) =>
    onCommit((prev) => ({
      ...prev,
      polylineLayerStyle: { ...prev.polylineLayerStyle, ...p },
    }))
  const all = cfg.polylines ?? []
  const list = selectedId ? all.filter((x) => x.id === selectedId) : all
  const activeColor =
    tab === "hover"
      ? (style.hoverColor ?? "#fde047")
      : tab === "selected"
        ? (style.selectedColor ?? "#f97316")
        : (style.color ?? "#22d3ee")

  return (
    <div data-testid="whalemap-2d-polyline-inspector" className="flex flex-col gap-px">
      <InspectorSection title="基本设置" open={basicOpen} onOpenChange={setBasicOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="是否显示" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.visible !== false && !(cfg.hiddenGroups ?? []).includes("polylines")}
              disabled={disabled}
              aria-label="显示线段组"
              onCheckedChange={(visible) =>
                onCommit((prev) => ({
                  ...prev,
                  polylineLayerStyle: { ...prev.polylineLayerStyle, visible },
                  hiddenGroups: visible
                    ? (prev.hiddenGroups ?? []).filter((g) => g !== "polylines")
                    : Array.from(new Set([...(prev.hiddenGroups ?? []), "polylines"])),
                }))
              }
            />
          </PropertyRow>
          <PropertyRow label="是否可点击" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.clickable !== false}
              disabled={disabled}
              onCheckedChange={(clickable) => patchStyle({ clickable })}
            />
          </PropertyRow>
          <PropertyRow label="选中切换视角" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.switchViewOnClick)}
              disabled={disabled}
              onCheckedChange={(switchViewOnClick) => patchStyle({ switchViewOnClick })}
            />
          </PropertyRow>
          <PropertyRow label="同时选中" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.multiSelect)}
              disabled={disabled}
              onCheckedChange={(multiSelect) => patchStyle({ multiSelect })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <InspectorSection title="展示动画" open={animOpen} onOpenChange={setAnimOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="线段条动画" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1.5">
              <Switch
                size="sm"
                checked={Boolean(style.lineAnimEnabled)}
                disabled={disabled}
                onCheckedChange={(lineAnimEnabled) => patchStyle({ lineAnimEnabled })}
              />
              <Input
                type="number"
                min={0.1}
                max={10}
                step={0.1}
                aria-label="线段条动画速度"
                value={style.lineAnimSpeed ?? 1}
                disabled={disabled}
                className="h-6 w-16 rounded-[2px] px-1.5 text-xs"
                onChange={(e) => patchStyle({ lineAnimSpeed: Math.max(0.1, num(e.target.value, 1)) })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="图案动画" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1.5">
              <Switch
                size="sm"
                checked={style.patternAnimEnabled !== false}
                disabled={disabled}
                onCheckedChange={(patternAnimEnabled) => patchStyle({ patternAnimEnabled })}
              />
              <Input
                type="number"
                min={0.1}
                max={10}
                step={0.1}
                aria-label="图案动画速度"
                value={style.patternAnimSpeed ?? 1}
                disabled={disabled}
                className="h-6 w-16 rounded-[2px] px-1.5 text-xs"
                onChange={(e) =>
                  patchStyle({ patternAnimSpeed: Math.max(0.1, num(e.target.value, 1)) })
                }
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <InspectorSection title="线段样式" open={styleOpen} onOpenChange={setStyleOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <StyleStateTabs value={tab} disabled={disabled} onChange={setTab} />
          <PropertyRow label="线段类型" disabled={disabled}>
            <div className="grid flex-1 grid-cols-2 overflow-hidden rounded-[2px] border border-border">
              {(
                [
                  ["solid", "实线段"],
                  ["dashed", "虚线段"],
                ] as const
              ).map(([lt, label]) => (
                <button
                  key={lt}
                  type="button"
                  disabled={disabled}
                  onClick={() => patchStyle({ lineType: lt })}
                  className={`h-6 text-[11px] transition-colors ${
                    (style.lineType ?? "solid") === lt
                      ? "bg-[#1677ff] font-medium text-white"
                      : "bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </PropertyRow>
          {style.lineType === "dashed" && (
            <PropertyRow label="段长 / 间距" disabled={disabled}>
              <div className="grid flex-1 grid-cols-2 gap-1">
                <Input
                  type="number"
                  min={2}
                  max={60}
                  aria-label="虚线段长"
                  value={style.dashLength ?? 10}
                  disabled={disabled}
                  className="h-6 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => patchStyle({ dashLength: Math.max(2, num(e.target.value, 10)) })}
                />
                <Input
                  type="number"
                  min={2}
                  max={60}
                  aria-label="虚线间距"
                  value={style.dashGap ?? 6}
                  disabled={disabled}
                  className="h-6 rounded-[2px] px-1.5 text-xs"
                  onChange={(e) => patchStyle({ dashGap: Math.max(2, num(e.target.value, 6)) })}
                />
              </div>
            </PropertyRow>
          )}
          <PropertyRow
            label={tab === "hover" ? "悬停颜色" : tab === "selected" ? "选中颜色" : "颜色 / 线宽"}
            disabled={disabled}
          >
            <div className="flex flex-1 items-center gap-1">
              <Input
                value={activeColor}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => {
                  const v = e.target.value
                  if (tab === "hover") patchStyle({ hoverColor: v })
                  else if (tab === "selected") patchStyle({ selectedColor: v })
                  else patchStyle({ color: v })
                }}
              />
              <Input
                type="number"
                min={0.5}
                max={20}
                step={0.5}
                value={style.width ?? 2.5}
                disabled={disabled}
                className="h-6 w-14 rounded-[2px] px-1 text-xs"
                onChange={(e) => patchStyle({ width: Math.max(0.5, num(e.target.value, 2.5)) })}
              />
            </div>
          </PropertyRow>
          <PropertyRow label="图案样式" disabled={disabled}>
            <Select
              value={style.patternStyle ?? "arrow1"}
              disabled={disabled}
              onValueChange={(v) =>
                patchStyle({
                  patternStyle: v as NonNullable<WhaleMap2dPolylineLayerStyle["patternStyle"]>,
                })
              }
            >
              <SelectTrigger size="sm" aria-label="线段图案样式" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="none" className="text-xs">无图案</SelectItem>
                  <SelectItem value="glow" className="text-xs">流光条纹</SelectItem>
                  <SelectItem value="arrow1" className="text-xs">箭头样式一</SelectItem>
                  <SelectItem value="arrow2" className="text-xs">箭头样式二</SelectItem>
                  <SelectItem value="arrow3" className="text-xs">箭头样式三</SelectItem>
                  <SelectItem value="custom" className="text-xs">自定义图案</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <PopupPanelSection
        popupLayerId={style.popupLayerId}
        popupDisplayMode={style.popupDisplayMode}
        popupOffset={style.popupOffset}
        popupCandidates={popupCandidates}
        disabled={disabled}
        ariaPrefix="线段"
        onChange={(p) => patchStyle(p)}
      />

      <InspectorSection title={`线段列表 (${all.length})`} open={listOpen} onOpenChange={setListOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={disabled}
            onClick={() =>
              onCommit((prev) => ({
                ...prev,
                polylines: [
                  ...(prev.polylines ?? []),
                  {
                    id: `pl-${Date.now().toString(36)}`,
                    name: `线段 ${(prev.polylines?.length ?? 0) + 1}`,
                    points: [
                      [114.0579, 22.5431],
                      [120.1551, 30.2741],
                      [121.4737, 31.2304],
                    ],
                    color: style.color ?? "#22d3ee",
                    width: style.width ?? 2.5,
                    pattern: style.lineType === "dashed" ? "dashed" : "arrow",
                    lineType: style.lineType ?? "solid",
                    dashLength: style.dashLength ?? 10,
                    dashGap: style.dashGap ?? 6,
                    speed: style.patternAnimSpeed ?? 1,
                  },
                ],
              }))
            }
          >
            <Plus data-icon="inline-start" />
            新增线段
          </Button>
          {list.map((pl) => (
            <div key={pl.id} className="flex flex-col gap-1 rounded-[2px] border border-border p-1.5">
              <div className="flex items-center gap-1">
                <Input
                  value={pl.name}
                  disabled={disabled}
                  className="h-5 flex-1 rounded-[2px] px-1 text-[11px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      polylines: (prev.polylines ?? []).map((x) =>
                        x.id === pl.id ? { ...x, name: e.target.value } : x,
                      ),
                    }))
                  }
                />
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={`删除线段 ${pl.name}`}
                  onClick={() =>
                    onCommit((prev) => ({
                      ...prev,
                      polylines: (prev.polylines ?? []).filter((x) => x.id !== pl.id),
                    }))
                  }
                >
                  <Trash2 />
                </Button>
              </div>
              <div className="grid grid-cols-3 gap-1">
                <Select
                  value={pl.pattern ?? "solid"}
                  disabled={disabled}
                  onValueChange={(pattern) =>
                    onCommit((prev) => ({
                      ...prev,
                      polylines: (prev.polylines ?? []).map((x) =>
                        x.id === pl.id
                          ? {
                              ...x,
                              pattern: pattern as "solid" | "dashed" | "stripe" | "arrow",
                              lineType: pattern === "dashed" ? "dashed" : "solid",
                            }
                          : x,
                      ),
                    }))
                  }
                >
                  <SelectTrigger size="sm" className="h-5 rounded-[2px] px-1 text-[10px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      <SelectItem value="solid" className="text-xs">实线</SelectItem>
                      <SelectItem value="dashed" className="text-xs">虚线</SelectItem>
                      <SelectItem value="stripe" className="text-xs">条纹流光</SelectItem>
                      <SelectItem value="arrow" className="text-xs">图案箭头</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <Input
                  value={pl.color ?? "#22d3ee"}
                  disabled={disabled}
                  className="h-5 rounded-[2px] px-1 font-mono text-[10px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      polylines: (prev.polylines ?? []).map((x) =>
                        x.id === pl.id ? { ...x, color: e.target.value } : x,
                      ),
                    }))
                  }
                />
                <Input
                  type="number"
                  step={0.2}
                  value={pl.width ?? 2.5}
                  disabled={disabled}
                  className="h-5 rounded-[2px] px-1 text-[10px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      polylines: (prev.polylines ?? []).map((x) =>
                        x.id === pl.id ? { ...x, width: Math.max(0.5, num(e.target.value, 2.5)) } : x,
                      ),
                    }))
                  }
                />
              </div>
            </div>
          ))}
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}

export function ShapeLayerEditor({
  cfg,
  kind,
  selectedId,
  disabled = false,
  popupCandidates,
  onCommit,
}: Map2dSubEditorProps & { kind: "circle" | "polygon" }) {
  const [basicOpen, setBasicOpen] = useState(true)
  const [styleOpen, setStyleOpen] = useState(true)
  const [listOpen, setListOpen] = useState(true)
  const [tab, setTab] = useState<StyleStateTab>("default")

  const styleKey = kind === "circle" ? "circleLayerStyle" : "polygonLayerStyle"
  const style: WhaleMap2dShapeLayerStyle = cfg[styleKey] ?? {}
  const patchStyle = (p: Partial<WhaleMap2dShapeLayerStyle>) =>
    onCommit((prev) => ({
      ...prev,
      [styleKey]: { ...prev[styleKey], ...p },
    }))
  const all = (cfg.shapes ?? []).filter((s) => s.kind === kind)
  const list = selectedId ? all.filter((x) => x.id === selectedId) : all
  const labelZh = kind === "circle" ? "圆形" : "多边形"
  const fillVal =
    tab === "hover"
      ? (style.hoverFillColor ?? "#38bdf866")
      : tab === "selected"
        ? (style.selectedFillColor ?? "#f59e0b66")
        : (style.fillColor ?? "#38bdf833")

  return (
    <div data-testid={`whalemap-2d-${kind}-inspector`} className="flex flex-col gap-px">
      <InspectorSection title="基本设置" open={basicOpen} onOpenChange={setBasicOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="是否显示" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.visible !== false}
              disabled={disabled}
              aria-label={`显示${labelZh}组`}
              onCheckedChange={(visible) => patchStyle({ visible })}
            />
          </PropertyRow>
          <PropertyRow label="是否可点击" disabled={disabled}>
            <Switch
              size="sm"
              checked={style.clickable !== false}
              disabled={disabled}
              onCheckedChange={(clickable) => patchStyle({ clickable })}
            />
          </PropertyRow>
          <PropertyRow label="选中切换视角" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.switchViewOnClick)}
              disabled={disabled}
              onCheckedChange={(switchViewOnClick) => patchStyle({ switchViewOnClick })}
            />
          </PropertyRow>
          <PropertyRow label="同时选中" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(style.multiSelect)}
              disabled={disabled}
              onCheckedChange={(multiSelect) => patchStyle({ multiSelect })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <InspectorSection title="图形样式" open={styleOpen} onOpenChange={setStyleOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <StyleStateTabs value={tab} disabled={disabled} onChange={setTab} />
          <PropertyRow
            label={tab === "hover" ? "悬停填充色" : tab === "selected" ? "选中填充色" : "填充颜色"}
            disabled={disabled}
          >
            <Input
              value={fillVal}
              disabled={disabled}
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
              onChange={(e) => {
                const v = e.target.value
                if (tab === "hover") patchStyle({ hoverFillColor: v })
                else if (tab === "selected") patchStyle({ selectedFillColor: v })
                else patchStyle({ fillColor: v })
              }}
            />
          </PropertyRow>
          <PropertyRow label="边框类型" disabled={disabled}>
            <div className="grid flex-1 grid-cols-3 overflow-hidden rounded-[2px] border border-border">
              {(
                [
                  ["solid", "实线"],
                  ["dashed", "虚线"],
                  ["dotted", "点线"],
                ] as const
              ).map(([lt, lbl]) => (
                <button
                  key={lt}
                  type="button"
                  disabled={disabled}
                  onClick={() => patchStyle({ lineType: lt })}
                  className={`h-6 text-[11px] transition-colors ${
                    (style.lineType ?? "solid") === lt
                      ? "bg-[#1677ff] font-medium text-white"
                      : "bg-card text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </PropertyRow>
          <PropertyRow label="描边色 / 线宽" disabled={disabled}>
            <div className="flex flex-1 items-center gap-1">
              <Input
                value={style.strokeColor ?? "#38bdf8"}
                disabled={disabled}
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[11px]"
                onChange={(e) => patchStyle({ strokeColor: e.target.value })}
              />
              <Input
                type="number"
                min={0.5}
                max={12}
                step="any"
                value={style.strokeWidth ?? 1.8}
                disabled={disabled}
                className="h-6 w-14 rounded-[2px] px-1 text-xs"
                onChange={(e) => patchStyle({ strokeWidth: Math.max(0.5, num(e.target.value, 1.8)) })}
              />
            </div>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <PopupPanelSection
        popupLayerId={style.popupLayerId}
        popupDisplayMode={style.popupDisplayMode}
        popupOffset={style.popupOffset}
        popupCandidates={popupCandidates}
        disabled={disabled}
        ariaPrefix={labelZh}
        onChange={(p) => patchStyle(p)}
      />

      <InspectorSection title={`${labelZh}列表 (${all.length})`} open={listOpen} onOpenChange={setListOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          {kind === "circle" && (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() =>
                onCommit((prev) => ({
                  ...prev,
                  shapes: [
                    ...(prev.shapes ?? []),
                    {
                      id: `sh-${Date.now().toString(36)}`,
                      name: `圆形 ${(prev.shapes?.length ?? 0) + 1}`,
                      kind: "circle",
                      center: prev.center ?? [104.2, 35.8],
                      radiusKm: 150,
                      fillColor: style.fillColor ?? "#38bdf833",
                      strokeColor: style.strokeColor ?? "#38bdf8",
                      strokeWidth: style.strokeWidth ?? 1.8,
                      lineType: style.lineType ?? "solid",
                    },
                  ],
                }))
              }
            >
              <Plus data-icon="inline-start" />
              新增圆形
            </Button>
          )}
          {list.length === 0 && (
            <span className="text-[11px] text-muted-foreground">
              {kind === "polygon" ? "在工具栏选择「多边形」点击地图绘制顶点" : "暂无圆形"}
            </span>
          )}
          {list.map((sh) => (
            <div key={sh.id} className="flex flex-col gap-1 rounded-[2px] border border-border p-1.5">
              <div className="flex items-center gap-1">
                <Input
                  value={sh.name}
                  disabled={disabled}
                  className="h-5 flex-1 rounded-[2px] px-1 text-[11px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      shapes: (prev.shapes ?? []).map((x) =>
                        x.id === sh.id ? { ...x, name: e.target.value } : x,
                      ),
                    }))
                  }
                />
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  disabled={disabled}
                  aria-label={`删除图形 ${sh.name}`}
                  onClick={() =>
                    onCommit((prev) => ({
                      ...prev,
                      shapes: (prev.shapes ?? []).filter((x) => x.id !== sh.id),
                    }))
                  }
                >
                  <Trash2 />
                </Button>
              </div>
              <div className="grid grid-cols-2 gap-1">
                <Input
                  value={sh.fillColor ?? "#38bdf833"}
                  disabled={disabled}
                  placeholder="填充色"
                  className="h-5 rounded-[2px] px-1 font-mono text-[10px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      shapes: (prev.shapes ?? []).map((x) =>
                        x.id === sh.id ? { ...x, fillColor: e.target.value } : x,
                      ),
                    }))
                  }
                />
                <Input
                  value={sh.strokeColor ?? "#38bdf8"}
                  disabled={disabled}
                  placeholder="描边色"
                  className="h-5 rounded-[2px] px-1 font-mono text-[10px]"
                  onChange={(e) =>
                    onCommit((prev) => ({
                      ...prev,
                      shapes: (prev.shapes ?? []).map((x) =>
                        x.id === sh.id ? { ...x, strokeColor: e.target.value } : x,
                      ),
                    }))
                  }
                />
              </div>
              {kind === "circle" ? (
                <PropertyRow label="半径 (km)" disabled={disabled}>
                  <Input
                    type="number"
                    min={1}
                    value={sh.radiusKm ?? 120}
                    disabled={disabled}
                    className="h-5 w-20 rounded-[2px] px-1 text-[10px]"
                    onChange={(e) =>
                      onCommit((prev) => ({
                        ...prev,
                        shapes: (prev.shapes ?? []).map((x) =>
                          x.id === sh.id ? { ...x, radiusKm: Math.max(1, num(e.target.value, 120)) } : x,
                        ),
                      }))
                    }
                  />
                </PropertyRow>
              ) : (
                <span className="text-[10px] text-muted-foreground">
                  顶点数：{sh.points?.length ?? 0}
                </span>
              )}
            </div>
          ))}
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}

export function MilitaryPlotLayerEditor({
  cfg,
  selectedId,
  disabled = false,
  popupCandidates,
  onCommit,
}: Map2dSubEditorProps) {
  const [open, setOpen] = useState(true)
  const all = cfg.militaryPlots ?? []
  const list = selectedId ? all.filter((x) => x.id === selectedId) : all
  const patchMp = (
    id: string,
    patch: Partial<NonNullable<WhaleMap2dConfig["militaryPlots"]>[number]>,
  ) =>
    onCommit((prev) => ({
      ...prev,
      militaryPlots: (prev.militaryPlots ?? []).map((x) => (x.id === id ? { ...x, ...patch } : x)),
    }))

  return (
    <InspectorSection title={`军事标记 (${all.length})`} open={open} onOpenChange={setOpen}>
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        {list.length === 0 && (
          <span className="text-[11px] text-muted-foreground">从左侧「标绘 → 军事标记」添加</span>
        )}
        {list.map((mp) => (
          <div key={mp.id} className="flex flex-col gap-1.5 rounded-[2px] border border-border p-1.5">
            <div className="flex items-center gap-1">
              <Input
                value={mp.name}
                disabled={disabled}
                className="h-5 flex-1 rounded-[2px] px-1 text-[11px]"
                onChange={(e) => patchMp(mp.id, { name: e.target.value })}
              />
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={disabled}
                aria-label={`删除军标 ${mp.name}`}
                onClick={() =>
                  onCommit((prev) => ({
                    ...prev,
                    militaryPlots: (prev.militaryPlots ?? []).filter((x) => x.id !== mp.id),
                  }))
                }
              >
                <Trash2 />
              </Button>
            </div>
            <PropertyRow label="军标类型" disabled={disabled}>
              <Select
                value={mp.kind}
                disabled={disabled}
                onValueChange={(kind) => patchMp(mp.id, { kind: kind as WhaleMapMilitaryPlotKind })}
              >
                <SelectTrigger size="sm" className="h-6 flex-1 rounded-[2px] px-1.5 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {MAP2D_MILITARY_PRESETS.map((p) => (
                      <SelectItem key={p.kind} value={p.kind} className="text-xs">
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </PropertyRow>
            <PropertyRow label="填充 / 描边" disabled={disabled}>
              <div className="grid flex-1 grid-cols-2 gap-1">
                <Input
                  value={mp.fillColor ?? "#ef444455"}
                  disabled={disabled}
                  className="h-5 rounded-[2px] px-1 font-mono text-[10px]"
                  onChange={(e) => patchMp(mp.id, { fillColor: e.target.value })}
                />
                <Input
                  value={mp.strokeColor ?? "#f87171"}
                  disabled={disabled}
                  className="h-5 rounded-[2px] px-1 font-mono text-[10px]"
                  onChange={(e) => patchMp(mp.id, { strokeColor: e.target.value })}
                />
              </div>
            </PropertyRow>
            <PropertyRow label="显示 / 动画" disabled={disabled}>
              <div className="flex flex-1 items-center gap-3 text-[10px] text-muted-foreground">
                <div className="flex items-center gap-1">
                  <Switch
                    size="sm"
                    checked={mp.visible !== false}
                    disabled={disabled}
                    onCheckedChange={(visible) => patchMp(mp.id, { visible })}
                  />
                  <span>显示</span>
                </div>
                <div className="flex items-center gap-1">
                  <Switch
                    size="sm"
                    checked={Boolean(mp.animate)}
                    disabled={disabled}
                    aria-label={`军标动画 ${mp.name}`}
                    onCheckedChange={(animate) => patchMp(mp.id, { animate })}
                  />
                  <span>动画</span>
                </div>
              </div>
            </PropertyRow>
            {popupCandidates && popupCandidates.length > 0 && (
              <PropertyRow label="绑定弹窗" disabled={disabled}>
                <Select
                  value={mp.popupLayerId || "__none__"}
                  disabled={disabled}
                  onValueChange={(v) =>
                    patchMp(mp.id, { popupLayerId: v === "__none__" ? undefined : v })
                  }
                >
                  <SelectTrigger size="sm" className="h-5 flex-1 rounded-[2px] px-1 text-[10px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__" className="text-xs">未绑定弹窗</SelectItem>
                    {popupCandidates.map((p) => (
                      <SelectItem key={p.id} value={p.id} className="text-xs">
                        {p.name || p.id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>
            )}
          </div>
        ))}
      </FieldGroup>
    </InspectorSection>
  )
}

export function PathAnimLayerEditor({ cfg, selectedId, disabled = false, onCommit }: Map2dSubEditorProps) {
  const [open, setOpen] = useState(true)
  const all = cfg.pathAnimations ?? []
  const list = selectedId ? all.filter((x) => x.id === selectedId) : all
  const elements = cfg.elements ?? []
  const patchPa = (
    id: string,
    patch: Partial<NonNullable<WhaleMap2dConfig["pathAnimations"]>[number]>,
  ) =>
    onCommit((prev) => ({
      ...prev,
      pathAnimations: (prev.pathAnimations ?? []).map((x) => (x.id === id ? { ...x, ...patch } : x)),
    }))

  return (
    <InspectorSection title={`路径动画 (${all.length})`} open={open} onOpenChange={setOpen}>
      <FieldGroup className="gap-1.5 px-2.5 py-2">
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={disabled}
          onClick={() =>
            onCommit((prev) => ({
              ...prev,
              pathAnimations: [
                ...(prev.pathAnimations ?? []),
                {
                  id: `pa-${Date.now().toString(36)}`,
                  name: `轨迹 ${(prev.pathAnimations?.length ?? 0) + 1}`,
                  points: [
                    [116.3919, 39.9071],
                    [118.7969, 32.0603],
                    [120.1551, 30.2741],
                  ],
                  showTrack: true,
                  loopPlay: true,
                  playing: true,
                  autoOrient: true,
                  trackWidth: 2,
                  speed: 1,
                  color: "#facc15",
                },
              ],
            }))
          }
        >
          <Plus data-icon="inline-start" />
          新增轨迹
        </Button>
        {list.map((pa) => (
          <div key={pa.id} className="flex flex-col gap-1.5 rounded-[2px] border border-border p-1.5">
            <div className="flex items-center gap-1">
              <Input
                value={pa.name}
                disabled={disabled}
                className="h-5 flex-1 rounded-[2px] px-1 text-[11px]"
                onChange={(e) => patchPa(pa.id, { name: e.target.value })}
              />
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={disabled}
                aria-label={`删除轨迹 ${pa.name}`}
                onClick={() =>
                  onCommit((prev) => ({
                    ...prev,
                    pathAnimations: (prev.pathAnimations ?? []).filter((x) => x.id !== pa.id),
                  }))
                }
              >
                <Trash2 />
              </Button>
            </div>
            {elements.length > 0 && (
              <PropertyRow label="绑定目标元素" disabled={disabled}>
                <Select
                  value={pa.targetElementId || "__none__"}
                  disabled={disabled}
                  onValueChange={(v) =>
                    patchPa(pa.id, { targetElementId: v === "__none__" ? undefined : v })
                  }
                >
                  <SelectTrigger size="sm" className="h-5 flex-1 rounded-[2px] px-1 text-[10px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__" className="text-xs">默认光点</SelectItem>
                    {elements.map((el) => (
                      <SelectItem key={el.id} value={el.id} className="text-xs">
                        {el.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </PropertyRow>
            )}
            <div className="grid grid-cols-3 gap-1 text-[10px]">
              <Input
                value={pa.color ?? "#facc15"}
                disabled={disabled}
                className="h-5 rounded-[2px] px-1 font-mono text-[10px]"
                onChange={(e) => patchPa(pa.id, { color: e.target.value })}
              />
              <Input
                type="number"
                step={0.1}
                value={pa.speed}
                disabled={disabled}
                placeholder="速度"
                className="h-5 rounded-[2px] px-1 text-[10px]"
                onChange={(e) => patchPa(pa.id, { speed: Math.max(0.1, num(e.target.value, 1)) })}
              />
              <Input
                type="number"
                step={0.5}
                min={0.5}
                max={10}
                value={pa.trackWidth ?? 2}
                disabled={disabled}
                placeholder="线宽"
                className="h-5 rounded-[2px] px-1 text-[10px]"
                onChange={(e) => patchPa(pa.id, { trackWidth: Math.max(0.5, num(e.target.value, 2)) })}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-muted-foreground">
              <div className="flex items-center gap-1">
                <Switch
                  id={`pa-play-${pa.id}`}
                  size="sm"
                  checked={pa.playing !== false}
                  disabled={disabled}
                  onCheckedChange={(playing) => patchPa(pa.id, { playing })}
                />
                <label htmlFor={`pa-play-${pa.id}`}>播放</label>
              </div>
              <div className="flex items-center gap-1">
                <Switch
                  id={`pa-track-${pa.id}`}
                  size="sm"
                  checked={pa.showTrack}
                  disabled={disabled}
                  onCheckedChange={(showTrack) => patchPa(pa.id, { showTrack })}
                />
                <label htmlFor={`pa-track-${pa.id}`}>轨迹线</label>
              </div>
              <div className="flex items-center gap-1">
                <Switch
                  id={`pa-loop-${pa.id}`}
                  size="sm"
                  checked={pa.loopPlay}
                  disabled={disabled}
                  onCheckedChange={(loopPlay) => patchPa(pa.id, { loopPlay })}
                />
                <label htmlFor={`pa-loop-${pa.id}`}>循环</label>
              </div>
              <div className="flex items-center gap-1">
                <Switch
                  id={`pa-orient-${pa.id}`}
                  size="sm"
                  checked={pa.autoOrient !== false}
                  disabled={disabled}
                  onCheckedChange={(autoOrient) => patchPa(pa.id, { autoOrient })}
                />
                <label htmlFor={`pa-orient-${pa.id}`}>朝向</label>
              </div>
            </div>
          </div>
        ))}
      </FieldGroup>
    </InspectorSection>
  )
}

export type ElementLayerEditorProps = Map2dSubEditorProps

export function ElementLayerEditor({
  cfg,
  selectedId,
  disabled = false,
  popupCandidates = [],
  onCommit,
}: ElementLayerEditorProps) {
  const [basicOpen, setBasicOpen] = useState(true)
  const [waterBallOpen, setWaterBallOpen] = useState(false)
  const [textOpen, setTextOpen] = useState(true)
  const [postOpen, setPostOpen] = useState(false)
  const [panelOpen, setPanelOpen] = useState(true)
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null)

  const all = cfg.elements ?? []
  const activeEl = selectedId
    ? all.find((x) => x.id === selectedId) ?? null
    : (activeGroupId ? all.find((x) => x.id === activeGroupId) : null) ?? all[0] ?? null

  const patchEl = (
    id: string,
    patch: Partial<NonNullable<WhaleMap2dConfig["elements"]>[number]>,
  ) =>
    onCommit((prev) => ({
      ...prev,
      elements: (prev.elements ?? []).map((x) => (x.id === id ? { ...x, ...patch } : x)),
    }))

  if (!activeEl) {
    return (
      <InspectorSection
        title={selectedId ? "基本设置" : `行业元素 (${all.length})`}
        open={basicOpen}
        onOpenChange={setBasicOpen}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <span className="text-[11px] text-muted-foreground">
            从左侧「元素」标签点击图标添加到地图
          </span>
        </FieldGroup>
      </InspectorSection>
    )
  }

  const w = activeEl.width ?? activeEl.size ?? 40
  const h = activeEl.height ?? activeEl.size ?? 40
  const rot = Math.round(activeEl.rotationDeg ?? 0)
  const lockAspect = activeEl.lockAspect !== false

  return (
    <div className="flex flex-col gap-px">
      {!selectedId && all.length > 1 && (
        <div className="flex flex-wrap gap-1 border-b border-border bg-card/40 px-2.5 py-1.5">
          {all.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveGroupId(item.id)}
              className={`rounded-[2px] border px-1.5 py-0.5 text-[11px] ${
                item.id === activeEl.id
                  ? "border-primary bg-primary/15 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground"
              }`}
            >
              {item.name}
            </button>
          ))}
        </div>
      )}

      <InspectorSection
        title={selectedId ? "基本设置" : `行业元素 (${all.length})`}
        open={basicOpen}
        onOpenChange={setBasicOpen}
      >
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <div className="flex items-center gap-1.5">
            <img
              src={activeEl.iconUrl}
              alt={activeEl.name}
              className="size-6 shrink-0 rounded-[2px] bg-[#1d2837] object-cover"
            />
            <Input
              value={activeEl.name}
              disabled={disabled}
              aria-label="元素名称"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) => patchEl(activeEl.id, { name: e.target.value })}
            />
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={disabled}
              aria-label={`删除元素 ${activeEl.name}`}
              onClick={() =>
                onCommit((prev) => ({
                  ...prev,
                  elements: (prev.elements ?? []).filter((x) => x.id !== activeEl.id),
                }))
              }
            >
              <Trash2 />
            </Button>
          </div>

          <PropertyRow label="是否显示" disabled={disabled}>
            <Switch
              size="sm"
              checked={activeEl.visible !== false}
              disabled={disabled}
              aria-label={`显示元素 ${activeEl.name}`}
              onCheckedChange={(visible) => patchEl(activeEl.id, { visible })}
            />
          </PropertyRow>

          <PropertyRow label="图层层级" disabled={disabled}>
            <Input
              type="number"
              min={-100}
              max={999}
              step={1}
              value={activeEl.zIndex ?? 120}
              disabled={disabled}
              aria-label="元素图层层级"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs"
              onChange={(e) =>
                patchEl(activeEl.id, { zIndex: Math.round(num(e.target.value, 120)) })
              }
            />
          </PropertyRow>

          <ZoomRangeRow
            minZoom={activeEl.minZoom ?? 0}
            maxZoom={activeEl.maxZoom ?? 19}
            disabled={disabled}
            ariaPrefix="元素"
            onChangeMin={(minZoom) => patchEl(activeEl.id, { minZoom })}
            onChangeMax={(maxZoom) => patchEl(activeEl.id, { maxZoom })}
          />

          <PropertyRow label="是否可点击" disabled={disabled}>
            <Switch
              size="sm"
              checked={activeEl.clickable !== false}
              disabled={disabled}
              aria-label="元素是否可点击"
              onCheckedChange={(clickable) => patchEl(activeEl.id, { clickable })}
            />
          </PropertyRow>

          <PropertyRow label="位置" disabled={disabled}>
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-center gap-1.5 rounded-[2px] border border-border bg-background px-1.5">
                <span className="shrink-0 text-[10px] text-muted-foreground">经度 X</span>
                <DraftNumberInput
                  min={-180}
                  max={180}
                  step="any"
                  value={activeEl.lon}
                  disabled={disabled}
                  ariaLabel="元素经度"
                  className="h-6 min-w-0 flex-1 border-0 bg-transparent px-0 font-mono text-[11px] shadow-none focus-visible:ring-0"
                  onCommit={(lon) => patchEl(activeEl.id, { lon })}
                />
              </div>
              <div className="flex items-center gap-1.5 rounded-[2px] border border-border bg-background px-1.5">
                <span className="shrink-0 text-[10px] text-muted-foreground">纬度 Y</span>
                <DraftNumberInput
                  min={-85}
                  max={85}
                  step="any"
                  value={activeEl.lat}
                  disabled={disabled}
                  ariaLabel="元素纬度"
                  className="h-6 min-w-0 flex-1 border-0 bg-transparent px-0 font-mono text-[11px] shadow-none focus-visible:ring-0"
                  onCommit={(lat) => patchEl(activeEl.id, { lat })}
                />
              </div>
            </div>
          </PropertyRow>

          <PropertyRow label="元素尺寸" disabled={disabled}>
            <div className="flex min-w-0 flex-1 items-center gap-1">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center gap-1.5 rounded-[2px] border border-border bg-background px-1.5">
                  <span className="shrink-0 text-[10px] text-muted-foreground">宽度 W</span>
                  <DraftNumberInput
                    min={12}
                    max={240}
                    step={1}
                    value={w}
                    disabled={disabled}
                    ariaLabel="元素宽度"
                    className="h-6 min-w-0 flex-1 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                    onCommit={(nextW) => {
                      const clampedW = Math.round(Math.max(12, Math.min(240, nextW)))
                      if (lockAspect && w > 0) {
                        const nextH = Math.max(12, Math.min(240, Math.round((clampedW * h) / w)))
                        patchEl(activeEl.id, { width: clampedW, height: nextH, size: clampedW })
                      } else {
                        patchEl(activeEl.id, { width: clampedW, size: clampedW })
                      }
                    }}
                  />
                </div>
                <div className="flex items-center gap-1.5 rounded-[2px] border border-border bg-background px-1.5">
                  <span className="shrink-0 text-[10px] text-muted-foreground">高度 H</span>
                  <DraftNumberInput
                    min={12}
                    max={240}
                    step={1}
                    value={h}
                    disabled={disabled}
                    ariaLabel="元素高度"
                    className="h-6 min-w-0 flex-1 border-0 bg-transparent px-0 text-xs shadow-none focus-visible:ring-0"
                    onCommit={(nextH) => {
                      const clampedH = Math.round(Math.max(12, Math.min(240, nextH)))
                      if (lockAspect && h > 0) {
                        const nextW = Math.max(12, Math.min(240, Math.round((clampedH * w) / h)))
                        patchEl(activeEl.id, { width: nextW, height: clampedH, size: nextW })
                      } else {
                        patchEl(activeEl.id, { height: clampedH })
                      }
                    }}
                  />
                </div>
              </div>
              <Button
                type="button"
                size="icon-xs"
                variant={lockAspect ? "secondary" : "ghost"}
                disabled={disabled}
                title={lockAspect ? "已锁定宽高比" : "已解锁宽高比"}
                aria-label="锁定元素宽高比"
                onClick={() => patchEl(activeEl.id, { lockAspect: !lockAspect })}
              >
                {lockAspect ? <Link2 className="size-3" /> : <Unlink2 className="size-3" />}
              </Button>
            </div>
          </PropertyRow>

          <PropertyRow label="元素地址" disabled={disabled}>
            <Input
              value={activeEl.iconUrl}
              disabled={disabled}
              aria-label="元素图标地址"
              className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 font-mono text-[10px]"
              onChange={(e) => patchEl(activeEl.id, { iconUrl: e.target.value })}
            />
          </PropertyRow>

          <PropertyRow label="旋转" disabled={disabled}>
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              <Slider
                min={0}
                max={360}
                step={1}
                disabled={disabled}
                value={[rot]}
                onValueChange={([v]) => patchEl(activeEl.id, { rotationDeg: v ?? 0 })}
                className="min-w-0 flex-1"
              />
              <DraftNumberInput
                min={0}
                max={360}
                step={1}
                value={rot}
                disabled={disabled}
                ariaLabel="元素旋转角度"
                className="h-5 w-12 shrink-0 rounded-[2px] px-1 text-right text-[10px]"
                onCommit={(v) =>
                  patchEl(activeEl.id, {
                    rotationDeg: ((Math.round(v) % 360) + 360) % 360,
                  })
                }
              />
            </div>
          </PropertyRow>

          <PropertyRow label="自动旋转" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(activeEl.autoRotate)}
              disabled={disabled}
              aria-label="元素自动旋转"
              onCheckedChange={(autoRotate) => patchEl(activeEl.id, { autoRotate })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <InspectorSection title="水球" open={waterBallOpen} onOpenChange={setWaterBallOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="启用水球" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(activeEl.waterBallEnabled)}
              disabled={disabled}
              aria-label="元素启用水球"
              onCheckedChange={(waterBallEnabled) => patchEl(activeEl.id, { waterBallEnabled })}
            />
          </PropertyRow>
          {activeEl.waterBallEnabled && (
            <>
              <PropertyRow label="水球液位" disabled={disabled}>
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <Slider
                    min={0}
                    max={100}
                    step={1}
                    disabled={disabled}
                    value={[Math.round((activeEl.waterBallValue ?? 0.62) * 100)]}
                    onValueChange={([v]) =>
                      patchEl(activeEl.id, { waterBallValue: (v ?? 62) / 100 })
                    }
                    className="min-w-0 flex-1"
                  />
                  <span className="w-9 text-right text-[10px] text-muted-foreground">
                    {Math.round((activeEl.waterBallValue ?? 0.62) * 100)}%
                  </span>
                </div>
              </PropertyRow>
              <PropertyRow label="水球颜色" disabled={disabled}>
                <Input
                  type="color"
                  value={activeEl.color || "#38bdf8"}
                  disabled={disabled}
                  aria-label="元素水球颜色"
                  className="h-6 w-10 rounded-[2px] p-0.5"
                  onChange={(e) => patchEl(activeEl.id, { color: e.target.value })}
                />
              </PropertyRow>
            </>
          )}
        </FieldGroup>
      </InspectorSection>

      <InspectorSection title="文本" open={textOpen} onOpenChange={setTextOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="是否显示" disabled={disabled}>
            <Switch
              size="sm"
              checked={activeEl.showLabel !== false}
              disabled={disabled}
              aria-label="元素显示文本"
              onCheckedChange={(showLabel) => patchEl(activeEl.id, { showLabel })}
            />
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>

      <InspectorSection title="后处理" open={postOpen} onOpenChange={setPostOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="背景处理" disabled={disabled}>
            <Select
              value={activeEl.blendMode ?? "normal"}
              disabled={disabled}
              onValueChange={(v) =>
                patchEl(activeEl.id, {
                  blendMode: v as "normal" | "multiply" | "screen" | "overlay",
                })
              }
            >
              <SelectTrigger
                size="sm"
                aria-label="元素背景处理"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="normal" className="text-xs">正常</SelectItem>
                  <SelectItem value="multiply" className="text-xs">正片叠底</SelectItem>
                  <SelectItem value="screen" className="text-xs">滤色</SelectItem>
                  <SelectItem value="overlay" className="text-xs">叠加</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>

          <PropertyRow label="使用滤镜" disabled={disabled}>
            <Switch
              size="sm"
              checked={Boolean(activeEl.filterEnabled)}
              disabled={disabled}
              aria-label="元素使用滤镜"
              onCheckedChange={(filterEnabled) => patchEl(activeEl.id, { filterEnabled })}
            />
          </PropertyRow>

          <PropertyRow label="着色" disabled={disabled}>
            <div className="flex items-center gap-2">
              <Switch
                size="sm"
                checked={Boolean(activeEl.tintEnabled)}
                disabled={disabled}
                aria-label="元素着色"
                onCheckedChange={(tintEnabled) => patchEl(activeEl.id, { tintEnabled })}
              />
              {activeEl.tintEnabled && (
                <Input
                  type="color"
                  value={activeEl.color || "#38bdf8"}
                  disabled={disabled}
                  aria-label="元素着色颜色"
                  className="h-5 w-8 rounded-[2px] p-0.5"
                  onChange={(e) => patchEl(activeEl.id, { color: e.target.value })}
                />
              )}
            </div>
          </PropertyRow>

          {(
            [
              ["灰度", "grayscale", activeEl.grayscale ?? 0, 0, 100, "%"],
              ["反相", "invert", activeEl.invert ?? 0, 0, 100, "%"],
              ["褐色", "sepia", activeEl.sepia ?? 0, 0, 100, "%"],
              [
                "色相旋转",
                "hueRotate",
                (((activeEl.hueRotate ?? 0) % 360) + 360) % 360,
                0,
                360,
                "°",
              ],
              ["饱和度", "saturate", activeEl.saturate ?? 100, 0, 300, "%"],
              ["亮度", "brightness", activeEl.brightness ?? 100, 0, 300, "%"],
              ["对比度", "contrast", activeEl.contrast ?? 100, 0, 300, "%"],
              ["模糊", "blurPx", activeEl.blurPx ?? 0, 0, 30, "px"],
            ] as const
          ).map(([label, key, val, minV, maxV, unit]) => {
            const filterDisabled = disabled || !activeEl.filterEnabled
            return (
              <PropertyRow key={key} label={label} disabled={filterDisabled}>
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <Slider
                    min={minV}
                    max={maxV}
                    step={1}
                    disabled={filterDisabled}
                    value={[val]}
                    onValueChange={([v]) => patchEl(activeEl.id, { [key]: v ?? val })}
                    className="min-w-0 flex-1"
                  />
                  <span className="w-10 text-right text-[10px] text-muted-foreground">
                    {Math.round(val)}
                    {unit}
                  </span>
                </div>
              </PropertyRow>
            )
          })}
        </FieldGroup>
      </InspectorSection>

      <InspectorSection title="面板设置" open={panelOpen} onOpenChange={setPanelOpen}>
        <FieldGroup className="gap-1.5 px-2.5 py-2">
          <PropertyRow label="绑定弹窗" disabled={disabled}>
            <Select
              value={activeEl.popupLayerId || "__none__"}
              disabled={disabled}
              onValueChange={(v) =>
                patchEl(activeEl.id, { popupLayerId: v === "__none__" ? undefined : v })
              }
            >
              <SelectTrigger
                size="sm"
                aria-label="元素绑定弹窗面板"
                className="h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs data-[size=sm]:h-6"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="__none__" className="text-xs">未绑定弹窗</SelectItem>
                  {popupCandidates.map((p) => (
                    <SelectItem key={p.id} value={p.id} className="text-xs">
                      {p.name || p.id}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </PropertyRow>
        </FieldGroup>
      </InspectorSection>
    </div>
  )
}
