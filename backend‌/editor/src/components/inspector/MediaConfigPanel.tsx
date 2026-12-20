import { ArrowDown, ArrowUp, Plus, X } from "lucide-react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ColorPickerRow, InspectorSection, PanelOptionRow, SHANHAIBI_TOOLTIPS, ValidatedNumberInput } from "./primitives"
import type { OptionRoleDescriptor } from "./OptionRoleMenu"
import { useIsInsideFluidContainer } from "@/lib/boardResponsiveLayout"
import { useState } from "react"
import { Copy, Check } from "lucide-react"
import { DEFAULT_POST_PROCESS, defaultMediaState, isMediaKind, MEDIA_EASING_CHOICES, type MediaState } from "@/media/catalog"
import { mediaCodeSnippets } from "@/lib/layerInteractions"
import { Button } from "@/components/ui/button"
import { mediaBuiltinChoices } from "@/media/mediaSamples"
import { saveBoardMedia } from "@/media/boardMedia"
import { boardPixelsPerUnit } from "@/lib/boardGeometry"
import { defaultBoardLayerSize } from "@/lib/presetDefaults"
import type { EditableLayer } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"

/**
 * 山海鲸式媒体配置面板：5 组件（图片/视频/轮播图/轮播视频/音频）按实机分组复刻。
 * 全局复用类：panel-row / panel-label / panel-control（index.css token）。
 */

type Props = {
  layer: EditableLayer
  disabled: boolean
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  /** 组件封面截屏（宿主 WebGPU 画布按图层视口裁剪）。 */
  onCaptureCover?: (layerId: string) => Promise<string | undefined>
}

const disabledCls = "disabled:opacity-50"

function Row({
  label,
  disabled,
  roleDescriptor,
  onReset,
  children,
}: {
  label: string
  disabled?: boolean
  roleDescriptor?: Partial<OptionRoleDescriptor>
  onReset?: () => void
  children: React.ReactNode
}) {
  return (
    <PanelOptionRow label={label} disabled={disabled} roleDescriptor={roleDescriptor} onReset={onReset}>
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

function NumberRow({
  label,
  value,
  min,
  max,
  step,
  suffix,
  disabled,
  onChange,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  suffix?: string
  disabled: boolean
  onChange: (value: number) => void
}) {
  return (
    <Row
      label={label}
      disabled={disabled}
      roleDescriptor={{
        valueKind: "number",
        currentValue: value,
        defaultValue: min,
        unitSuffix: suffix,
        onApplyValue: (val) => {
          const n = Number(val)
          if (Number.isFinite(n)) onChange(n)
        },
      }}
      onReset={() => onChange(min)}
    >
      <ValidatedNumberInput
        id={`media-${label}`}
        value={value}
        min={min}
        max={max}
        step={step}
        suffix={suffix}
        disabled={disabled}
        ariaLabel={label}
        onCommit={onChange}
      />
    </Row>
  )
}

function SegmentRow<T extends string>({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string
  value: T
  options: readonly (readonly [T, string])[]
  disabled: boolean
  onChange: (value: T) => void
}) {
  return (
    <Row
      label={label}
      disabled={disabled}
      roleDescriptor={{
        valueKind: "select",
        currentValue: value,
        defaultValue: options[0]?.[0] ?? value,
        selectOptions: options.map(([key, text]) => ({ value: key, label: text })),
        onApplyValue: (val) => onChange(val as T),
      }}
      onReset={() => {
        if (options[0]) onChange(options[0][0])
      }}
    >
      <div className="flex min-w-0 gap-px rounded-[2px] border border-input p-0.5">
        {options.map(([key, text]) => (
          <button
            key={key}
            type="button"
            disabled={disabled}
            aria-label={`${label} ${text}`}
            className={`min-w-0 flex-1 truncate rounded-[1px] px-1 py-0.5 text-[11px] transition-colors disabled:cursor-not-allowed ${disabledCls} ${
              value === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
            }`}
            onClick={() => onChange(key)}
          >
            {text}
          </button>
        ))}
      </div>
    </Row>
  )
}

function SelectRow({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string
  value: string
  options: readonly { value: string; label: string }[]
  disabled: boolean
  onChange: (value: string) => void
}) {
  return (
    <Row
      label={label}
      disabled={disabled}
      roleDescriptor={{
        valueKind: "select",
        currentValue: value,
        defaultValue: options[0]?.value ?? value,
        selectOptions: options,
        onApplyValue: (val) => onChange(String(val)),
      }}
      onReset={() => {
        if (options[0]) onChange(options[0].value)
      }}
    >
      <Select value={value} onValueChange={onChange} disabled={disabled}>
        <SelectTrigger size="sm" aria-label={label} className={`h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs ${disabledCls}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </Row>
  )
}

function inferSourceMode(value: string): "local" | "url" | "builtin" {
  if (!value) return "local"
  if (value.startsWith("dt-media://") || value.startsWith("data:") || value.startsWith("/api/project-assets/")) return "local"
  if (value.startsWith("resources/")) return "builtin"
  return "url"
}

function SourceField({
  label,
  value,
  kind,
  disabled,
  onChange,
  onNameChange,
}: {
  label: string
  value: string
  kind: NonNullable<MediaState["kind"]>
  disabled: boolean
  onChange: (value: string) => void
  onNameChange?: (name: string) => void
}) {
  const [mode, setMode] = useState(() => inferSourceMode(value))
  const [prevValue, setPrevValue] = useState(value)
  const [error, setError] = useState("")
  if (prevValue !== value) {
    setPrevValue(value)
    setMode(inferSourceMode(value))
  }
  const choices = mediaBuiltinChoices(kind)

  async function handleFile(file: File | undefined) {
    if (!file) return
    try {
      const record = await saveBoardMedia(file)
      setError("")
      onNameChange?.(record.name)
      onChange(`dt-media://${record.id}`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "媒体文件保存失败")
    }
  }

  // 山海鲸：图片地址字段支持 Ctrl+V 直接粘贴剪贴板图片
  async function handlePaste(event: React.ClipboardEvent) {
    const files = [...event.clipboardData.files]
    const image = files.find((file) => file.type.startsWith("image/"))
    if (!image) return
    event.preventDefault()
    await handleFile(image)
  }

  return (
    <div>
      <Row label={label} disabled={disabled}>
        <div className="flex min-w-0 flex-1 items-center gap-0.5">
          <div className="flex min-w-0 shrink-0 rounded-[2px] border border-input p-0.5">
            {([
              ["local", "本地文件"],
              ["url", "网络链接"],
              ["builtin", "内置示例"],
            ] as const).map(([key, text]) => (
              <button
                key={key}
                type="button"
                disabled={disabled}
                className={`rounded-[1px] px-1 py-0.5 text-[10px] transition-colors disabled:cursor-not-allowed ${disabledCls} ${
                  mode === key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"
                }`}
                onClick={() => setMode(key)}
              >
                {text}
              </button>
            ))}
          </div>
          <div className="relative min-w-0 flex-1">
            {mode === "url" ? (
              <input
                value={value}
                placeholder="https://"
                disabled={disabled}
                aria-label={label}
                className={`h-6 w-full min-w-0 rounded-[2px] border border-input bg-background px-1.5 pr-5 text-xs ${disabledCls}`}
                onChange={(event) => onChange(event.target.value)}
                onPaste={(event) => void handlePaste(event)}
              />
            ) : mode === "builtin" ? (
              <Select value={value} onValueChange={onChange} disabled={disabled}>
                <SelectTrigger size="sm" aria-label={label} className={`h-6 w-full min-w-0 rounded-[2px] px-1.5 text-xs ${disabledCls}`}>
                  <SelectValue placeholder="选择内置示例" />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((choice) => (
                    <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : (
              <label
                className={`block h-6 w-full cursor-pointer rounded-[2px] border border-dashed border-input bg-background px-1.5 text-xs leading-6 text-muted-foreground focus-within:ring-1 focus-within:ring-ring ${disabledCls}`}
                onPaste={(event) => void handlePaste(event)}
              >
                <span className="block h-full w-full truncate">{value ? "已选择本地文件" : "点击选择文件 (可 Ctrl+V 粘贴图片)"}</span>
                <input
                  type="file"
                  aria-label={label}
                  className="sr-only"
                  accept={kind === "pdf" ? "application/pdf,.pdf" : "image/*,video/*,audio/*"}
                  disabled={disabled}
                  onChange={(event) => void handleFile(event.target.files?.[0])}
                />
              </label>
            )}
            {value && (
              <button
                type="button"
                aria-label={`清空${label}`}
                disabled={disabled}
                className={`absolute right-0.5 top-0.5 flex size-5 items-center justify-center text-muted-foreground hover:text-foreground ${disabledCls}`}
                onClick={() => {
                  onNameChange?.("")
                  onChange("")
                }}
              >
                <X className="size-3" />
              </button>
            )}
          </div>
        </div>
      </Row>
      {error && <div className="px-2 pb-1 text-[11px] text-destructive">{error}</div>}
    </div>
  )
}

function SourceListField({
  label,
  values,
  disabled,
  onChange,
}: {
  label: string
  values: string[]
  disabled: boolean
  onChange: (values: string[]) => void
}) {
  function update(index: number, value: string) {
    const next = [...values]
    next[index] = value
    onChange(next)
  }
  function move(index: number, delta: number) {
    const target = index + delta
    if (target < 0 || target >= values.length) return
    const next = [...values]
    ;[next[index], next[target]] = [next[target]!, next[index]!]
    onChange(next)
  }
  return (
    <div>
      <div className="panel-row">
        <div className="panel-label">{label}</div>
        <div className="panel-control text-[11px] text-muted-foreground">{values.length} 项</div>
      </div>
      {values.map((value, index) => (
        <div key={`${index}:${value}`} className="panel-row" data-disabled={disabled || undefined}>
          <div className="panel-control w-full min-w-0">
            <input
              value={value}
              placeholder="媒体地址"
              disabled={disabled}
              aria-label={`${label} ${index + 1}`}
              className={`h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs ${disabledCls}`}
              onChange={(event) => update(index, event.target.value)}
            />
            <button
              type="button"
              aria-label={`上移${index + 1}`}
              disabled={disabled || index === 0}
              className={`flex size-5 items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30 ${disabledCls}`}
              onClick={() => move(index, -1)}
            >
              <ArrowUp className="size-3" />
            </button>
            <button
              type="button"
              aria-label={`下移${index + 1}`}
              disabled={disabled || index === values.length - 1}
              className={`flex size-5 items-center justify-center text-muted-foreground hover:text-foreground disabled:opacity-30 ${disabledCls}`}
              onClick={() => move(index, 1)}
            >
              <ArrowDown className="size-3" />
            </button>
            <button
              type="button"
              aria-label={`删除${index + 1}`}
              disabled={disabled}
              className={`flex size-5 items-center justify-center text-muted-foreground hover:text-foreground ${disabledCls}`}
              onClick={() => onChange(values.filter((_, i) => i !== index))}
            >
              <X className="size-3" />
            </button>
          </div>
        </div>
      ))}
      <div className="px-2 pb-1">
        <button
          type="button"
          disabled={disabled || values.length >= 24}
          className={`flex h-6 w-full items-center justify-center gap-1 rounded-[2px] border border-dashed border-input text-[11px] text-muted-foreground hover:text-foreground disabled:opacity-40 ${disabledCls}`}
          onClick={() => onChange([...values, ""])}
        >
          <Plus className="size-3" /> 添加
        </button>
      </div>
    </div>
  )
}

function PostProcessFields({ media, disabled, patch }: {
  media: MediaState
  disabled: boolean
  patch: (next: Partial<MediaState>) => void
}) {
  const post = media.postProcess ?? { contrast: 1, saturate: 1, brightness: 1, hue: 0, blur: 0 }
  const update = (key: keyof typeof post, value: number) => patch({ postProcess: { ...post, [key]: value } })
  return (
    <>
      <NumberRow label="对比度" value={post.contrast} min={0} max={5} step={0.05} disabled={disabled} onChange={(v) => update("contrast", v)} />
      <NumberRow label="饱和度" value={post.saturate} min={0} max={100} step={0.05} disabled={disabled} onChange={(v) => update("saturate", v)} />
      <NumberRow label="亮度" value={post.brightness} min={0} max={100} step={0.05} disabled={disabled} onChange={(v) => update("brightness", v)} />
      <NumberRow label="色相偏移" value={post.hue} min={-180} max={360} step={1} suffix="°" disabled={disabled} onChange={(v) => update("hue", v)} />
      <NumberRow label="高斯模糊" value={post.blur} min={0} max={50} step={0.5} suffix="px" disabled={disabled} onChange={(v) => update("blur", v)} />
    </>
  )
}

function PlayFields({ media, disabled, patch, isAudio }: {
  media: MediaState
  disabled: boolean
  patch: (next: Partial<MediaState>) => void
  isAudio?: boolean
}) {
  return (
    <>
      <ToggleRow label="自动播放" checked={media.autoplay === true} disabled={disabled} onChange={(autoplay) => patch({ autoplay })} />
      {isAudio && (
        <NumberRow label="开始时间" value={media.startTime ?? 0} min={0} max={36000} step={0.5} suffix="秒" disabled={disabled} onChange={(startTime) => patch({ startTime })} />
      )}
      {isAudio && (
        <NumberRow label="音量" value={media.volume ?? 100} min={0} max={100} step={1} suffix="%" disabled={disabled} onChange={(volume) => patch({ volume })} />
      )}
      <ToggleRow label="循环播放" checked={media.loop !== false} disabled={disabled} onChange={(loop) => patch({ loop })} />
      {!isAudio && media.loop !== false && (
        <NumberRow label="循环开始时间" value={media.loopStart ?? 0} min={0} max={36000} step={0.5} suffix="秒" disabled={disabled} onChange={(loopStart) => patch({ loopStart })} />
      )}
      <SegmentRow
        label="播放速度"
        value={String(media.playbackRate ?? 1)}
        options={[["2", "2.0x"], ["1.5", "1.5x"], ["1", "1.0x"], ["0.5", "0.5x"]] as const}
        disabled={disabled}
        onChange={(rate) => patch({ playbackRate: Number(rate) })}
      />
      {isAudio && <ToggleRow label="静音" checked={media.muted === true} disabled={disabled} onChange={(muted) => patch({ muted })} />}
      <ToggleRow
        label={isAudio ? "隐藏控制条" : "隐藏控制栏"}
        checked={media.hideControls === true}
        disabled={disabled}
        onChange={(hideControls) => patch({ hideControls })}
      />
      <SegmentRow
        label="重新播放方式"
        value={media.playMode === "restart" ? "restart" : "pauseResume"}
        options={isAudio
          ? [["pauseResume", "暂停继续"], ["restart", "从开始播放"]] as const
          : [["pauseResume", "暂停继续"], ["restart", "从头播放"]] as const}
        disabled={disabled}
        onChange={(playMode) => patch({ playMode })}
      />
    </>
  )
}


/** 监控协议切换：旧协议地址写回 {old}Src，新协议地址恢复到主地址（data-wind 同款镜像）。 */
function switchMonitorProtocol(
  media: MediaState,
  patch: (next: Partial<MediaState>) => void,
  protocol: NonNullable<MediaState["protocol"]>,
) {
  const previous = media.protocol ?? "hls"
  if (previous === protocol) return
  const currentSrc = media.srcs?.[0] ?? ""
  const saved: Partial<MediaState> = { [`${previous}Src`]: currentSrc }
  const restored = media[`${protocol}Src` as keyof MediaState]
  patch({
    protocol,
    ...saved,
    srcs: typeof restored === "string" && restored ? [restored] : media.srcs,
  } as Partial<MediaState>)
}

/** 监控地址字段：标签随协议动态变化（HLS监控地址/RTSP监控地址…）。 */
function MonitorSourceField({
  media,
  disabled,
  patch,
}: {
  media: MediaState
  disabled: boolean
  patch: (next: Partial<MediaState>) => void
}) {
  const protocol = media.protocol ?? "hls"
  const label = `${protocol.toUpperCase()}监控地址`
  return (
    <SourceField
      label={label}
      value={media.srcs?.[0] ?? ""}
      kind="image"
      disabled={disabled}
      onChange={(src) => {
        // 写主地址并镜像到当前协议专用键
        patch({ srcs: src ? [src] : [], [`${protocol}Src`]: src } as Partial<MediaState>)
      }}
      onNameChange={() => {}}
    />
  )
}

/** 山海鲸紧凑双行按钮字体编辑器：第 1 行字体族 + 字号；第 2 行色块 + B/I/U/S。 */
function PdfButtonFontEditor({
  media,
  disabled,
  patch,
}: {
  media: MediaState
  disabled: boolean
  patch: (next: Partial<MediaState>) => void
}) {
  const font = media.buttonFont ?? { family: "", size: 14, color: "#ffffff", bold: false, italic: false, underline: false, strike: false }
  const update = (next: Partial<typeof font>) => patch({ buttonFont: { ...font, ...next } })
  const toggles = [
    ["bold", "B", "font-bold", "加粗"],
    ["italic", "I", "italic", "倾斜"],
    ["underline", "U", "underline", "下划线"],
    ["strike", "S", "line-through", "删除线"],
  ] as const
  return (
    <>
      <Row label="按钮字体" disabled={disabled}>
        <input
          value={font.family}
          placeholder="系统默认字体"
          disabled={disabled}
          aria-label="按钮字体族"
          className={`h-6 min-w-0 flex-1 rounded-[2px] border border-input bg-background px-1.5 text-xs ${disabledCls}`}
          onChange={(event) => update({ family: event.target.value })}
        />
        <ValidatedNumberInput
          id="media-pdf-font-size"
          value={font.size}
          min={8}
          max={72}
          step={1}
          suffix="px"
          disabled={disabled}
          ariaLabel="按钮字号"
          onCommit={(size) => update({ size })}
        />
      </Row>
      <Row label="按钮字体颜色" disabled={disabled}>
        <div className="flex min-w-0 items-center gap-1">
          <ColorPickerRow
            id="media-pdf-font-color"
            label="按钮字体颜色"
            value={font.color}
            fallbackHex="#ffffff"
            compact
            disabled={disabled}
            onChange={(color) => update({ color })}
          />
          <div className="flex shrink-0 items-center gap-px">
            {toggles.map(([key, glyph, cls, name]) => (
              <button
                key={key}
                type="button"
                aria-label={`按钮字体${name}`}
                disabled={disabled}
                className={`flex size-6 items-center justify-center rounded-[2px] border text-xs transition-colors ${cls} ${disabledCls} ${
                  font[key] ? "border-primary bg-primary/10 text-primary" : "border-input text-muted-foreground hover:text-foreground"
                }`}
                onClick={() => update({ [key]: !font[key] } as Partial<typeof font>)}
              >
                {glyph}
              </button>
            ))}
          </div>
        </div>
      </Row>
    </>
  )
}

/** 山海鲸「调用代码示例」：媒体 API 片段列表（复制到剪贴板）。 */
function MediaCodeSnippetsSection({ layerId, kind }: { layerId: string; kind: NonNullable<MediaState["kind"]> }) {
  const [sectionOpen, setSectionOpen] = useState(true)
  const [copied, setCopied] = useState<string | null>(null)
  const snippets = mediaCodeSnippets(layerId, kind)
  if (!snippets.length) return null
  async function copy(title: string, code: string) {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(title)
      window.setTimeout(() => setCopied((cur) => (cur === title ? null : cur)), 1400)
    } catch { /* 剪贴板不可用忽略 */ }
  }
  return (
    <InspectorSection title="二次开发示例" open={sectionOpen} onOpenChange={setSectionOpen}>
      <div className="panel-body px-2.5 py-1.5">
        {snippets.map((snippet) => (
          <div key={snippet.title} className="panel-row">
            <div className="panel-label">{snippet.title}</div>
            <div className="panel-control min-w-0 justify-end">
              <code className="truncate rounded-[2px] bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                {snippet.code}
              </code>
              <button
                type="button"
                aria-label={`复制${snippet.title}`}
                className="flex size-5 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground"
                onClick={() => void copy(snippet.title, snippet.code)}
              >
                {copied === snippet.title ? <Check className="size-3 text-primary" /> : <Copy className="size-3" />}
              </button>
            </div>
          </div>
        ))}
      </div>
    </InspectorSection>
  )
}

export function MediaConfigPanel({ layer, disabled, onUpdateLayer, onCaptureCover }: Props) {
  // Hooks 必须在早退之前：图片设置双页签状态
  const isInsideFluid = useIsInsideFluidContainer()
  const [tab, setImgTab] = useState<"default" | "selected">("default")
  const [capturing, setCapturing] = useState(false)
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({})
  const media = layer.media
  if (!media || !isMediaKind(media.kind)) return null
  const kind = media.kind
  const patch = (next: Partial<MediaState>) => {
    onUpdateLayer(layer.id, { media: { ...media, ...next } })
  }
  const isOpen = (id: string) => openSections[id] ?? true
  const setOpen = (id: string, open: boolean) =>
    setOpenSections((prev) => ({ ...prev, [id]: open }))
  const defaultSamples = mediaBuiltinChoices(kind)
    .slice(0, kind === "carousel" || kind === "carouselVideo" ? 2 : 1)
    .map((choice) => choice.value)
  const defaults = defaultMediaState(kind, defaultSamples)
  const opacityPercent = Math.round((layer.opacity ?? 1) * 100)

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      <div className="flex flex-col gap-0.5 border-b border-border bg-card px-2.5 py-2">
        <span className="truncate text-[13px] font-medium text-foreground">{layer.name}</span>
        <span className="truncate text-[11px] leading-4 text-muted-foreground">媒体</span>
      </div>

      <MediaCodeSnippetsSection layerId={layer.id} kind={kind} />

      {/* 基本设置 */}
      <InspectorSection
        title="基本设置"
        open={isOpen("basic")}
        onOpenChange={(open) => setOpen("basic", open)}
        onReset={() => {
          const basicMediaPatch: Partial<MediaState> = {
            passThrough: defaults.passThrough,
            loaded: defaults.loaded,
            allowZoom: defaults.allowZoom,
            originalSize: defaults.originalSize,
            disableCache: defaults.disableCache,
            transparentBlack: defaults.transparentBlack,
            preload: defaults.preload,
            loadingColor: defaults.loadingColor,
            pdfButtonSize: defaults.pdfButtonSize,
            buttonFont: defaults.buttonFont,
            clickNext: defaults.clickNext,
          }
          if (kind !== "image" && kind !== "carousel") {
            basicMediaPatch.srcs = defaults.srcs
          }
          onUpdateLayer(layer.id, { opacity: 1, media: { ...media, ...basicMediaPatch } })
        }}
      >
        <div className="panel-body px-2.5 py-1.5">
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
            <Slider
              min={0}
              max={100}
              step={1}
              value={[opacityPercent]}
              disabled={disabled}
              onValueChange={([pct]) =>
                onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
              }
              className="min-w-0 flex-1"
            />
            <ValidatedNumberInput
              id="media-layer-opacity"
              value={opacityPercent}
              min={0}
              max={100}
              step={1}
              integer
              suffix="%"
              disabled={disabled}
              ariaLabel="不透明度"
              onCommit={(pct) =>
                onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })
              }
            />
          </div>
        </Row>
        {kind === "image" && (
          <>
            <ToggleRow label="鼠标穿透" tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents} checked={media.passThrough === true} disabled={disabled} onChange={(passThrough) => patch({ passThrough })} />
            <ToggleRow label="是否加载" checked={media.loaded !== false} disabled={disabled} onChange={(loaded) => patch({ loaded })} />
            <ToggleRow label="滚轮放大缩小" checked={media.allowZoom === true} disabled={disabled} onChange={(allowZoom) => patch({ allowZoom })} />
            <ToggleRow label="使用原尺寸" checked={media.originalSize === true} disabled={disabled} onChange={(originalSize) => patch({ originalSize })} />
            <ToggleRow label="禁用缓存" checked={media.disableCache === true} disabled={disabled} onChange={(disableCache) => patch({ disableCache })} />
          </>
        )}
        {kind === "video" && (
          <>
            <SourceField label="视频地址" value={media.srcs?.[0] ?? ""} kind={kind} disabled={disabled} onChange={(src) => patch({ srcs: src ? [src] : [] })} />
            <ToggleRow label="鼠标穿透" tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents} checked={media.passThrough === true} disabled={disabled} onChange={(passThrough) => patch({ passThrough })} />
            <ToggleRow label="是否加载" checked={media.loaded !== false} disabled={disabled} onChange={(loaded) => patch({ loaded })} />
            <ToggleRow label="黑色背景透明" checked={media.transparentBlack === true} disabled={disabled} onChange={(transparentBlack) => patch({ transparentBlack })} />
            <ToggleRow label="预加载视频" checked={media.preload === true} disabled={disabled} onChange={(preload) => patch({ preload })} />
          </>
        )}
        {kind === "carouselVideo" && (
          <>
            <SourceListField label="视频地址" values={media.srcs ?? []} disabled={disabled} onChange={(srcs) => patch({ srcs })} />
            <ToggleRow label="鼠标穿透" tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents} checked={media.passThrough === true} disabled={disabled} onChange={(passThrough) => patch({ passThrough })} />
            <ToggleRow label="是否加载" checked={media.loaded !== false} disabled={disabled} onChange={(loaded) => patch({ loaded })} />
            <ToggleRow label="预加载视频" checked={media.preload === true} disabled={disabled} onChange={(preload) => patch({ preload })} />
          </>
        )}
        {(kind === "carousel") && (
          <>
            <ToggleRow label="鼠标穿透" tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents} checked={media.passThrough === true} disabled={disabled} onChange={(passThrough) => patch({ passThrough })} />
            <ToggleRow label="是否加载" checked={media.loaded !== false} disabled={disabled} onChange={(loaded) => patch({ loaded })} />
          </>
        )}
        {kind === "audio" && (
          <>
            <SourceField label="音频地址" value={media.srcs?.[0] ?? ""} kind={kind} disabled={disabled} onChange={(src) => patch({ srcs: src ? [src] : [] })} />
            <ToggleRow label="鼠标穿透" tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents} checked={media.passThrough === true} disabled={disabled} onChange={(passThrough) => patch({ passThrough })} />
            <ToggleRow label="是否加载" checked={media.loaded !== false} disabled={disabled} onChange={(loaded) => patch({ loaded })} />
            <ToggleRow label="黑色背景透明" checked={media.transparentBlack === true} disabled={disabled} onChange={(transparentBlack) => patch({ transparentBlack })} />
          </>
        )}
        {kind === "monitor" && (
          <>
            <MonitorSourceField media={media} disabled={disabled} patch={patch} />
            <ToggleRow label="鼠标穿透" tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents} checked={media.passThrough === true} disabled={disabled} onChange={(passThrough) => patch({ passThrough })} />
            <ToggleRow label="是否加载" checked={media.loaded !== false} disabled={disabled} onChange={(loaded) => patch({ loaded })} />
          </>
        )}
        {kind === "pdf" && (
          <>
            <SourceField label="文件地址" value={media.srcs?.[0] ?? ""} kind={kind} disabled={disabled} onChange={(src) => patch({ srcs: src ? [src] : [] })} />
            <ColorPickerRow
              id="media-pdf-loading-color"
              label="加载时颜色"
              value={media.loadingColor ?? "#333333"}
              fallbackHex="#333333"
              disabled={disabled}
              onChange={(loadingColor) => patch({ loadingColor })}
            />
            <NumberRow label="按钮大小" value={media.pdfButtonSize ?? 30} min={16} max={120} step={1} suffix="px" disabled={disabled} onChange={(pdfButtonSize) => patch({ pdfButtonSize })} />
            <PdfButtonFontEditor media={media} disabled={disabled} patch={patch} />
            <ToggleRow label="点击切换下一页" checked={media.clickNext === true} disabled={disabled} onChange={(clickNext) => patch({ clickNext })} />
          </>
        )}
        </div>
      </InspectorSection>

      {/* 后期（音频无） */}
      {kind !== "audio" && (
        <InspectorSection
          title="后期"
          open={isOpen("post")}
          onOpenChange={(open) => setOpen("post", open)}
          onReset={() => patch({ postProcess: { ...DEFAULT_POST_PROCESS } })}
        >
          <div className="panel-body px-2.5 py-1.5">
            <PostProcessFields media={media} disabled={disabled} patch={patch} />
          </div>
        </InspectorSection>
      )}

      {/* 图片设置（默认|选中 双页签） */}
      {kind === "image" && (
        <InspectorSection
          title="图片设置"
          open={isOpen("image")}
          onOpenChange={(open) => setOpen("image", open)}
          onReset={() =>
            patch({
              srcs: defaults.srcs,
              objectFit: defaults.objectFit,
              centerMode: defaults.centerMode,
              frameFollowsImage: defaults.frameFollowsImage,
              showSelected: defaults.showSelected,
              selectedSrc: "",
              selectedFit: defaults.selectedFit,
            })
          }
        >
          <div className="panel-body px-2.5 py-1.5">
          <Tabs value={tab} onValueChange={(next) => setImgTab(next as "default" | "selected")}>
            <TabsList className="h-6 w-full justify-start rounded-[2px] bg-transparent p-0">
              <TabsTrigger value="default" className="h-6 px-2 text-[11px]">默认</TabsTrigger>
              <TabsTrigger value="selected" className="h-6 px-2 text-[11px]">选中</TabsTrigger>
            </TabsList>
          </Tabs>
          {tab === "default" ? (
            <>
              <SourceField label="图片地址" value={media.srcs?.[0] ?? ""} kind={kind} disabled={disabled} onChange={(src) => patch({ srcs: src ? [src] : [] })} />
              <SegmentRow
                label="填充方式"
                value={media.objectFit === "center" ? "center" : "stretch"}
                options={[["stretch", "拉伸填充"], ["center", "居中"]] as const}
                disabled={disabled}
                onChange={(fit) => patch({ objectFit: fit })}
              />
              {media.objectFit === "center" && (
                <>
                  <SegmentRow
                    label="居中模式"
                    value={media.centerMode === "cover" ? "cover" : "contain"}
                    options={[["contain", "短边居中"], ["cover", "长边居中"]] as const}
                    disabled={disabled}
                    onChange={(centerMode) => patch({ centerMode })}
                  />
                  <ToggleRow label="外框跟随图片尺寸" checked={media.frameFollowsImage === true} disabled={disabled} onChange={(frameFollowsImage) => patch({ frameFollowsImage })} />
                </>
              )}
            </>
          ) : (
            <>
              <ToggleRow label="显示选中状态" checked={media.showSelected === true} disabled={disabled} onChange={(showSelected) => patch({ showSelected })} />
              {media.showSelected === true && (
                <>
                  <SourceField label="选中图片地址" value={media.selectedSrc ?? ""} kind={kind} disabled={disabled} onChange={(selectedSrc) => patch({ selectedSrc })} />
                  <SegmentRow
                    label="选中填充方式"
                    value={media.selectedFit === "center" ? "center" : "stretch"}
                    options={[["stretch", "拉伸填充"], ["center", "居中"]] as const}
                    disabled={disabled}
                    onChange={(selectedFit) => patch({ selectedFit })}
                  />
                </>
              )}
            </>
          )}
          </div>
        </InspectorSection>
      )}

      {/* 轮播图设置 */}
      {kind === "carousel" && (
        <InspectorSection
          title="轮播图设置"
          open={isOpen("carousel")}
          onOpenChange={(open) => setOpen("carousel", open)}
          onReset={() =>
            patch({
              srcs: defaults.srcs,
              objectFit: defaults.objectFit,
              displayStyle: defaults.displayStyle,
              direction: defaults.direction,
              sideOpacity: defaults.sideOpacity,
            })
          }
        >
          <div className="panel-body px-2.5 py-1.5">
          <SourceListField label="图片地址" values={media.srcs ?? []} disabled={disabled} onChange={(srcs) => patch({ srcs })} />
          <SegmentRow
            label="填充方式"
            value={media.objectFit === "center" ? "center" : media.objectFit === "tile" ? "tile" : "stretch"}
            options={[["stretch", "拉伸"], ["center", "居中"], ["tile", "平铺"]] as const}
            disabled={disabled}
            onChange={(objectFit) => patch({ objectFit })}
          />
          <SegmentRow
            label="显示风格"
            value={media.displayStyle === "card" ? "card" : "none"}
            options={[["none", "无"], ["card", "卡片"]] as const}
            disabled={disabled}
            onChange={(displayStyle) => patch({ displayStyle })}
          />
          <SegmentRow
            label="切换方向"
            value={media.direction === "vertical" ? "vertical" : "horizontal"}
            options={[["horizontal", "水平"], ["vertical", "竖直"]] as const}
            disabled={disabled}
            onChange={(direction) => patch({ direction })}
          />
          {media.displayStyle === "card" && (
            <NumberRow label="两侧图片不透明度" value={media.sideOpacity ?? 100} min={0} max={100} step={1} suffix="%" disabled={disabled} onChange={(sideOpacity) => patch({ sideOpacity })} />
          )}
          </div>
        </InspectorSection>
      )}

      {/* 切换按钮（轮播图） */}
      {kind === "carousel" && (
        <InspectorSection
          title="切换按钮"
          open={isOpen("indicator")}
          onOpenChange={(open) => setOpen("indicator", open)}
          switchControl={{
            checked: media.indicatorEnabled !== false,
            disabled,
            ariaLabel: "切换按钮",
            onCheckedChange: (indicatorEnabled) => patch({ indicatorEnabled }),
          }}
          onReset={() =>
            patch({
              indicatorEnabled: defaults.indicatorEnabled,
              buttonPosition: defaults.buttonPosition,
              buttonWidth: defaults.buttonWidth,
              buttonHeight: defaults.buttonHeight,
              buttonColor: defaults.buttonColor,
              buttonRadius: defaults.buttonRadius,
              arrows: defaults.arrows,
              prevArrowSrc: undefined,
              nextArrowSrc: undefined,
            })
          }
        >
          <div className="panel-body px-2.5 py-1.5" data-disabled={disabled || !media.indicatorEnabled || undefined}>
          {media.indicatorEnabled !== false && (
            <>
              <SegmentRow
                label="位置"
                value={media.buttonPosition === "outside" ? "outside" : "inside"}
                options={[["inside", "内部"], ["outside", "外部"]] as const}
                disabled={disabled}
                onChange={(buttonPosition) => patch({ buttonPosition })}
              />
              <NumberRow label="按钮宽度" value={media.buttonWidth ?? 30} min={4} max={200} step={1} suffix="px" disabled={disabled} onChange={(buttonWidth) => patch({ buttonWidth })} />
              <NumberRow label="按钮高度" value={media.buttonHeight ?? 10} min={4} max={200} step={1} suffix="px" disabled={disabled} onChange={(buttonHeight) => patch({ buttonHeight })} />
              <ColorPickerRow
                id="media-button-color"
                label="按钮颜色"
                value={media.buttonColor ?? "#ffffff"}
                fallbackHex="#ffffff"
                disabled={disabled}
                onChange={(buttonColor) => patch({ buttonColor })}
              />
              <NumberRow label="按钮圆角" value={media.buttonRadius ?? 0} min={0} max={100} step={1} suffix="px" disabled={disabled} onChange={(buttonRadius) => patch({ buttonRadius })} />
              <SegmentRow
                label="切换箭头"
                value={media.arrows ?? "always"}
                options={[["always", "常显示"], ["hover", "移入显示"], ["never", "不显示"]] as const}
                disabled={disabled}
                onChange={(arrows) => patch({ arrows })}
              />
              {media.arrows !== "never" && (
                <>
                  <SourceField label="左箭头图片" value={media.prevArrowSrc ?? ""} kind="image" disabled={disabled} onChange={(prevArrowSrc) => patch({ prevArrowSrc })} />
                  <SourceField label="右箭头图片" value={media.nextArrowSrc ?? ""} kind="image" disabled={disabled} onChange={(nextArrowSrc) => patch({ nextArrowSrc })} />
                </>
              )}
            </>
          )}
          </div>
        </InspectorSection>
      )}

      {/* 展示设置（图片/轮播图） */}
      {(kind === "image" || kind === "carousel") && (
        <InspectorSection
          title="展示设置"
          open={isOpen("display")}
          onOpenChange={(open) => setOpen("display", open)}
          onReset={() =>
            patch({
              playAnimation: defaults.playAnimation,
              animType: defaults.animType,
              easing: defaults.easing,
              animDelay: defaults.animDelay,
              animDuration: defaults.animDuration,
              animLoop: defaults.animLoop,
              animInterval: defaults.animInterval,
              interval: defaults.interval,
            })
          }
        >
          <div className="panel-body px-2.5 py-1.5">
          {kind === "image" && (
            <>
              <ToggleRow label="播放动画" checked={media.playAnimation === true} disabled={disabled} onChange={(playAnimation) => patch({ playAnimation })} />
              {media.playAnimation === true && (
                <>
                  <SegmentRow
                    label="动画类型"
                    value={media.animType === "ccw" ? "ccw" : media.animType === "blink" ? "blink" : "cw"}
                    options={[["cw", "顺时针旋转"], ["ccw", "逆时针旋转"], ["blink", "闪烁"]] as const}
                    disabled={disabled}
                    onChange={(animType) => patch({ animType })}
                  />
                  <SelectRow
                    label="缓动方式"
                    value={media.easing ?? "none"}
                    options={MEDIA_EASING_CHOICES.map(([value, label]) => ({ value, label }))}
                    disabled={disabled}
                    onChange={(easing) => patch({ easing })}
                  />
                  <NumberRow label="动画延迟时长" value={media.animDelay ?? 1} min={0} max={60} step={0.1} suffix="秒" disabled={disabled} onChange={(animDelay) => patch({ animDelay })} />
                  <NumberRow label="单个动画持续时长" value={media.animDuration ?? 1} min={0.1} max={60} step={0.1} suffix="秒" disabled={disabled} onChange={(animDuration) => patch({ animDuration })} />
                  <ToggleRow label="循环播放动画" checked={media.animLoop === true} disabled={disabled} onChange={(animLoop) => patch({ animLoop })} />
                  {media.animLoop === true && (
                    <NumberRow label="循环间隔" value={media.animInterval ?? 0} min={0} max={60} step={0.1} suffix="秒" disabled={disabled} onChange={(animInterval) => patch({ animInterval })} />
                  )}
                </>
              )}
            </>
          )}
          {kind === "carousel" && (
            <>
              <ToggleRow label="播放动画" checked={media.playAnimation !== false} disabled={disabled} onChange={(playAnimation) => patch({ playAnimation })} />
              {media.playAnimation !== false && (
                <SegmentRow
                  label="动画类型"
                  value={media.animType === "flip" ? "flip" : "slide"}
                  options={[["slide", "平移"], ["flip", "翻转"]] as const}
                  disabled={disabled}
                  onChange={(animType) => patch({ animType })}
                />
              )}
              <ToggleRow label="循环播放" checked={media.animLoop !== false} disabled={disabled} onChange={(animLoop) => patch({ animLoop })} />
              <NumberRow label="单个轮播后停留时长" value={media.interval ?? 3} min={0.1} max={3600} step={0.5} suffix="秒" disabled={disabled} onChange={(interval) => patch({ interval })} />
            </>
          )}
          </div>
        </InspectorSection>
      )}

      {/* 监控设置 */}
      {kind === "monitor" && (
        <InspectorSection
          title="监控设置"
          open={isOpen("monitor")}
          onOpenChange={(open) => setOpen("monitor", open)}
          onReset={() =>
            patch({
              protocol: defaults.protocol,
              rtspTransport: defaults.rtspTransport,
              h265: defaults.h265,
              limitResolution: defaults.limitResolution,
              monitorScaleW: defaults.monitorScaleW,
              monitorScaleH: defaults.monitorScaleH,
              noBuffer: defaults.noBuffer,
              showControls: defaults.showControls,
              destroyDelay: defaults.destroyDelay,
              keepStreamWhenHidden: defaults.keepStreamWhenHidden,
              loadTimeout: defaults.loadTimeout,
              autoSize: defaults.autoSize,
              muted: defaults.muted,
            })
          }
        >
          <div className="panel-body px-2.5 py-1.5">
          <SelectRow
            label="协议类型"
            value={media.protocol ?? "hls"}
            options={[
              { value: "hls", label: "HLS" },
              { value: "rtsp", label: "RTSP" },
              { value: "rtmp", label: "RTMP" },
              { value: "flv", label: "FLV" },
            ]}
            disabled={disabled}
            onChange={(protocol) => switchMonitorProtocol(media, patch, protocol as NonNullable<MediaState["protocol"]>)}
          />
          <MonitorSourceField media={media} disabled={disabled} patch={patch} />
          {media.protocol === "rtsp" && (
            <SelectRow
              label="RTSP底层传输协议"
              value={media.rtspTransport ?? "tcp"}
              options={[
                { value: "tcp", label: "TCP" },
                { value: "udp", label: "UDP" },
                { value: "udpMulticast", label: "UDP_MULTICAST" },
                { value: "http", label: "HTTP" },
              ]}
              disabled={disabled}
              onChange={(rtspTransport) => patch({ rtspTransport: rtspTransport as MediaState["rtspTransport"] })}
            />
          )}
          <ToggleRow label="支持H265" checked={media.h265 === true} disabled={disabled} onChange={(h265) => patch({ h265 })} />
          {media.h265 === true && (
            <>
              <ToggleRow label="限制视频分辨率" checked={media.limitResolution === true} disabled={disabled} onChange={(limitResolution) => patch({ limitResolution })} />
              {media.limitResolution === true && (
                <Row label="监控分辨率" disabled={disabled}>
                  <div className="flex min-w-0 items-center gap-1">
                    <ValidatedNumberInput
                      id="media-monitor-w"
                      value={media.monitorScaleW ?? 1920}
                      min={0}
                      max={7680}
                      step={1}
                      disabled={disabled}
                      ariaLabel="监控分辨率宽度"
                      onCommit={(monitorScaleW) => patch({ monitorScaleW })}
                    />
                    <span className="text-xs text-muted-foreground">×</span>
                    <ValidatedNumberInput
                      id="media-monitor-h"
                      value={media.monitorScaleH ?? -1}
                      min={-1}
                      max={4320}
                      step={1}
                      disabled={disabled}
                      ariaLabel="监控分辨率高度"
                      onCommit={(monitorScaleH) => patch({ monitorScaleH })}
                    />
                  </div>
                </Row>
              )}
            </>
          )}
          <ToggleRow label="显示控制条" checked={media.showControls === true} disabled={disabled} onChange={(showControls) => patch({ showControls })} />
          <NumberRow label="隐藏后销毁等待时间" value={media.destroyDelay ?? 20} min={0} max={3600} step={1} suffix="秒" disabled={disabled} onChange={(destroyDelay) => patch({ destroyDelay })} />
          <ToggleRow label="静音" checked={media.muted !== false} disabled={disabled} onChange={(muted) => patch({ muted })} />
          <ToggleRow label="禁用缓存以降低延迟" checked={media.noBuffer !== false} disabled={disabled} onChange={(noBuffer) => patch({ noBuffer })} />
          <ToggleRow label="隐藏时保持推流" checked={media.keepStreamWhenHidden === true} disabled={disabled} onChange={(keepStreamWhenHidden) => patch({ keepStreamWhenHidden })} />
          <NumberRow label="加载超时时间" value={media.loadTimeout ?? 5} min={1} max={120} step={1} suffix="秒" disabled={disabled} onChange={(loadTimeout) => patch({ loadTimeout })} />
          <ToggleRow label="自动设置组件尺寸" checked={media.autoSize === true} disabled={disabled} onChange={(autoSize) => patch({ autoSize })} />
          </div>
        </InspectorSection>
      )}

      {/* 大小&位置（父容器流式布局时隐藏） */}
      {!isInsideFluid && (
      <InspectorSection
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
        <div className="panel-body px-2.5 py-1.5">
        <Row label="组件大小" disabled={disabled}>
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
            <ValidatedNumberInput
              id="media-size-w"
              value={Math.round(layer.size[0] * boardPixelsPerUnit)}
              min={1}
              max={1920}
              step={1}
              integer
              prefix="W"
              suffix="px"
              disabled={disabled}
              ariaLabel="组件宽度"
              onCommit={(px) => {
                const size: Vector = [...layer.size]
                size[0] = Math.max(0.01, px / boardPixelsPerUnit)
                onUpdateLayer(layer.id, { size })
              }}
            />
            <ValidatedNumberInput
              id="media-size-h"
              value={Math.round(layer.size[2] * boardPixelsPerUnit)}
              min={1}
              max={1080}
              step={1}
              integer
              prefix="H"
              suffix="px"
              disabled={disabled}
              ariaLabel="组件高度"
              onCommit={(px) => {
                const size: Vector = [...layer.size]
                size[2] = Math.max(0.01, px / boardPixelsPerUnit)
                onUpdateLayer(layer.id, { size })
              }}
            />
          </div>
        </Row>
        <Row label="组件位置" disabled={disabled}>
          <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
            <ValidatedNumberInput
              id="media-pos-x"
              value={Math.round(layer.center[0] * boardPixelsPerUnit)}
              min={-3840}
              max={3840}
              step={1}
              integer
              prefix="X"
              suffix="px"
              disabled={disabled}
              ariaLabel="组件位置 X"
              onCommit={(px) => {
                const center: Vector = [...layer.center]
                center[0] = px / boardPixelsPerUnit
                onUpdateLayer(layer.id, { center })
              }}
            />
            <ValidatedNumberInput
              id="media-pos-y"
              value={Math.round(layer.center[2] * boardPixelsPerUnit)}
              min={-2160}
              max={2160}
              step={1}
              integer
              prefix="Y"
              suffix="px"
              disabled={disabled}
              ariaLabel="组件位置 Y"
              onCommit={(px) => {
                const center: Vector = [...layer.center]
                center[2] = px / boardPixelsPerUnit
                onUpdateLayer(layer.id, { center })
              }}
            />
          </div>
        </Row>
        <Row label="组件旋转" disabled={disabled}>
          <ValidatedNumberInput
            id="media-rotation"
            value={Math.round((layer.rotation ?? 0) * 10) / 10}
            min={-360}
            max={360}
            step={1}
            suffix="°"
            disabled={disabled}
            ariaLabel="组件旋转"
            onCommit={(rotation) => onUpdateLayer(layer.id, { rotation })}
          />
        </Row>
        </div>
      </InspectorSection>
      )}

      {/* 边框设置 */}
      <InspectorSection
        title="边框设置"
        open={isOpen("border")}
        onOpenChange={(open) => setOpen("border", open)}
        onReset={() =>
          onUpdateLayer(layer.id, {
            borderColor: null,
            borderWidth: 0,
            borderRadius: 0,
            media: { ...media, borderStyle: "solid" },
          })
        }
      >
        <div className="panel-body px-2.5 py-1.5">
        <ColorPickerRow
          id="media-border-color"
          label="边框颜色"
          value={layer.borderColor}
          fallbackHex="#2e3a4b"
          disabled={disabled}
          canReset={Boolean(layer.borderColor)}
          onChange={(borderColor) =>
            onUpdateLayer(layer.id, {
              borderColor,
              borderWidth: layer.borderWidth && layer.borderWidth > 0 ? layer.borderWidth : 1,
            })
          }
          onReset={() => onUpdateLayer(layer.id, { borderColor: null, borderWidth: 0 })}
        />
        <Row label="边框宽度" disabled={disabled}>
          <ValidatedNumberInput
            id="media-border-width"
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
        <SegmentRow
          label="边框样式"
          value={media.borderStyle ?? "solid"}
          options={[["solid", "实线"], ["dashed", "虚线"], ["dotted", "点状线"], ["none", "无边框"]] as const}
          disabled={disabled}
          onChange={(borderStyle) => patch({ borderStyle })}
        />
        <Row label="圆角半径" disabled={disabled}>
          <ValidatedNumberInput
            id="media-border-radius"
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
        </div>
      </InspectorSection>

      {/* 背景设置 */}
      <InspectorSection
        title="背景设置"
        open={isOpen("background")}
        onOpenChange={(open) => setOpen("background", open)}
        onReset={() =>
          onUpdateLayer(layer.id, {
            panelBackground: null,
            media: { ...media, backgroundSrc: undefined, backgroundFit: "stretch", backgroundBlur: 0 },
          })
        }
      >
        <div className="panel-body px-2.5 py-1.5">
        <ColorPickerRow
          id="media-panel-bg"
          label="背景颜色"
          value={layer.panelBackground}
          fallbackHex="#141923"
          disabled={disabled}
          canReset={Boolean(layer.panelBackground)}
          onChange={(panelBackground) => onUpdateLayer(layer.id, { panelBackground })}
          onReset={() => onUpdateLayer(layer.id, { panelBackground: null })}
        />
        <SourceField label="背景图" value={media.backgroundSrc ?? ""} kind="image" disabled={disabled} onChange={(backgroundSrc) => patch({ backgroundSrc })} />
        {media.backgroundSrc && (
          <>
            <SegmentRow
              label="填充方式"
              value={media.backgroundFit === "tile" ? "tile" : media.backgroundFit === "none" ? "none" : "stretch"}
              options={[["stretch", "拉伸"], ["tile", "平铺"], ["none", "不填充"]] as const}
              disabled={disabled}
              onChange={(backgroundFit) => patch({ backgroundFit })}
            />
            <NumberRow label="背景模糊" value={media.backgroundBlur ?? 0} min={0} max={40} step={1} suffix="px" disabled={disabled} onChange={(backgroundBlur) => patch({ backgroundBlur })} />
          </>
        )}
        </div>
      </InspectorSection>

      {/* 响应式布局（山海鲸壳层字段，存储于组件；流式容器下隐藏） */}
      {!isInsideFluid && (
      <InspectorSection
        title="响应式布局"
        open={isOpen("responsive")}
        onOpenChange={(open) => setOpen("responsive", open)}
        onReset={() => patch({ responsiveX: "left", responsiveY: "top" })}
      >
        <div className="panel-body px-2.5 py-1.5">
        <SelectRow
          label="横向布局"
          value={media.responsiveX ?? "left"}
          options={[
            { value: "left", label: "左间距固定" },
            { value: "right", label: "右间距固定" },
            { value: "center", label: "水平居中" },
            { value: "left-right", label: "左右间距固定" },
            { value: "scale", label: "水平缩放" },
          ]}
          disabled={disabled}
          onChange={(responsiveX) => patch({ responsiveX: responsiveX as MediaState["responsiveX"] })}
        />
        <SelectRow
          label="纵向布局"
          value={media.responsiveY ?? "top"}
          options={[
            { value: "top", label: "上间距固定" },
            { value: "bottom", label: "下间距固定" },
            { value: "middle", label: "垂直居中" },
            { value: "top-bottom", label: "上下间距固定" },
            { value: "scale", label: "垂直缩放" },
          ]}
          disabled={disabled}
          onChange={(responsiveY) => patch({ responsiveY: responsiveY as MediaState["responsiveY"] })}
        />
        </div>
      </InspectorSection>
      )}

      {/* 组件封面（WebGPU 实机截屏） */}
      <InspectorSection
        title="组件封面"
        tooltip={SHANHAIBI_TOOLTIPS.widgetCover}
        open={isOpen("cover")}
        onOpenChange={(open) => setOpen("cover", open)}
        onReset={() => patch({ coverDataUrl: "" })}
      >
        <div className="panel-body px-2.5 py-1.5">
        {media.coverDataUrl && (
          <div className="px-2 pb-1">
            {/* eslint-disable-next-line jsx/no-img-element */}
            <img
              src={media.coverDataUrl}
              alt={`${layer.name} 组件封面`}
              className="h-16 w-full rounded-[2px] border border-border object-contain"
            />
          </div>
        )}
        <div className="flex items-center gap-1 px-2 pb-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled || !onCaptureCover || capturing}
            className="h-6 rounded-[2px] px-2 text-[11px]"
            onClick={async () => {
              setCapturing(true)
              try {
                const url = await onCaptureCover?.(layer.id)
                if (url) patch({ coverDataUrl: url })
              } finally {
                setCapturing(false)
              }
            }}
          >
            {capturing ? "截屏中…" : "截屏"}
          </Button>
          {media.coverDataUrl && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              className="h-6 rounded-[2px] px-2 text-[11px]"
              onClick={() => patch({ coverDataUrl: "" })}
            >
              清除
            </Button>
          )}
        </div>
        </div>
      </InspectorSection>

      {/* 播放设置（视频/轮播视频/音频） */}
      {(kind === "video" || kind === "carouselVideo" || kind === "audio") && (
        <InspectorSection
          title="播放设置"
          open={isOpen("play")}
          onOpenChange={(open) => setOpen("play", open)}
          onReset={() =>
            patch({
              autoplay: defaults.autoplay,
              startTime: defaults.startTime,
              volume: defaults.volume,
              loop: defaults.loop,
              loopStart: defaults.loopStart,
              playbackRate: defaults.playbackRate,
              muted: defaults.muted,
              hideControls: defaults.hideControls,
              playMode: defaults.playMode,
            })
          }
        >
          <div className="panel-body px-2.5 py-1.5">
            <PlayFields media={media} disabled={disabled} patch={patch} isAudio={kind === "audio"} />
          </div>
        </InspectorSection>
      )}
    </div>
  )
}
