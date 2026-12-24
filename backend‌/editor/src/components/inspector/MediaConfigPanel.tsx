import { useRef, useState, type ClipboardEvent, type ReactNode } from "react"
import { ArrowDown, ArrowUp, ChevronDown, Lock, Plus, Trash2, Unlock, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Slider } from "@/components/ui/slider"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ColorPickerRow, InspectorSection, PanelOptionRow, SHANHAIBI_TOOLTIPS, ValidatedNumberInput } from "./primitives"
import type { OptionRoleDescriptor } from "./OptionRoleMenu"
import {
  ResponsiveConstraintsPreview,
  SHANHAIBI_RESPONSIVE_X_SELECT_OPTIONS,
  SHANHAIBI_RESPONSIVE_Y_SELECT_OPTIONS,
  normalizeResponsiveX,
  normalizeResponsiveY,
  useIsInsideFluidContainer,
} from "@/lib/boardResponsiveLayout"
import { boardPixelsPerUnit } from "@/lib/boardGeometry"
import { defaultBoardLayerSize } from "@/lib/presetDefaults"
import type { EditableLayer } from "@/lib/editorTypes"
import type { Vector } from "@/lib/projects"
import { saveBoardMedia } from "@/media/boardMedia"
import {
  DEFAULT_POST_PROCESS,
  MEDIA_EASING_CHOICES,
  MEDIA_PDF_FONT_FAMILIES,
  MEDIA_WIDGET_META,
  defaultMediaState,
  isMediaKind,
  type MediaAudioNode,
  type MediaKind,
  type MediaState,
} from "@/media/catalog"

/**
 * 山海鲸 v4.7.14 + 官方文档 1:1 媒体属性面板。
 * 覆盖全部 7 种媒体组件（图片/视频/监控/轮播图/轮播视频/基础PDF/音频），
 * 默认仅展开「基本设置」，全部板块支持锁定/解锁与重置，全部属性行透传精确 optionPaths。
 */

type ProjectAssetOption = { label: string; value: string }

type Props = {
  layer: EditableLayer
  disabled: boolean
  onUpdateLayer: (id: string, patch: Partial<Omit<EditableLayer, "id">>) => void
  /** 组件封面截屏（宿主 WebGPU 画布按图层视口裁剪）。 */
  onCaptureCover?: (layerId: string) => Promise<string | undefined>
  /** 测试或外部状态可按需覆盖默认展开板块（未传时仅 `basic` 默认展开）。 */
  defaultOpenSections?: Record<string, boolean>
  /** 项目已有资源列表（用于媒体选择器下拉快捷切换）。 */
  projectAssets?: ProjectAssetOption[]
}

const disabledCls = "disabled:opacity-50"

const BLACK_BG_TRANSPARENT_TIP =
  "开启前，请确保视频文件是 webm 格式且包含 Alpha 通道；开启后可将黑色背景素材变为透明以融入画面。"
const HUE_TIP = "调整画面色相偏移（单位：°），取值范围 -180 至 360。"
const RTSP_RTMP_BRIDGE_HINT =
  "提示：浏览器安全模型不支持原始 RTSP/RTMP TCP 套接字，配置将完整持久化；实时预览需通过 RTSP/RTMP 转 HLS 或 HTTP/WS-FLV 网关播放。"

function makeRole(
  optionKey: string,
  extra?: Partial<OptionRoleDescriptor>,
): Partial<OptionRoleDescriptor> {
  return {
    optionKey,
    optionPaths: extra?.optionPaths ?? [optionKey],
    ...extra,
  }
}

function Row({
  label,
  tooltip,
  disabled,
  roleDescriptor,
  onReset,
  children,
}: {
  label: string
  tooltip?: string
  disabled?: boolean
  roleDescriptor?: Partial<OptionRoleDescriptor>
  onReset?: () => void
  children: ReactNode
}) {
  return (
    <PanelOptionRow
      label={label}
      tooltip={tooltip}
      disabled={disabled}
      roleDescriptor={roleDescriptor}
      onReset={onReset}
    >
      {children}
    </PanelOptionRow>
  )
}

function ToggleRow({
  label,
  optionKey,
  tooltip,
  checked,
  defaultValue = false,
  disabled,
  onChange,
}: {
  label: string
  optionKey: string
  tooltip?: string
  checked: boolean
  defaultValue?: boolean
  disabled: boolean
  onChange: (value: boolean) => void
}) {
  return (
    <PanelOptionRow
      label={label}
      tooltip={tooltip}
      disabled={disabled}
      controlClassName="justify-end"
      roleDescriptor={makeRole(optionKey, {
        valueKind: "boolean",
        currentValue: checked,
        defaultValue,
        onApplyValue: (val) => onChange(Boolean(val)),
      })}
      onReset={() => onChange(defaultValue)}
    >
      <Switch
        size="sm"
        checked={checked}
        disabled={disabled}
        aria-label={label}
        onCheckedChange={onChange}
      />
    </PanelOptionRow>
  )
}

function NumberRow({
  id,
  label,
  optionKey,
  tooltip,
  value,
  defaultValue,
  min,
  max,
  step,
  integer,
  suffix,
  disabled,
  onChange,
}: {
  id?: string
  label: string
  optionKey: string
  tooltip?: string
  value: number
  defaultValue?: number
  min: number
  max: number
  step: number
  integer?: boolean
  suffix?: string
  disabled: boolean
  onChange: (value: number) => void
}) {
  const fallback = defaultValue ?? min
  return (
    <Row
      label={label}
      tooltip={tooltip}
      disabled={disabled}
      roleDescriptor={makeRole(optionKey, {
        valueKind: "number",
        currentValue: value,
        defaultValue: fallback,
        unitSuffix: suffix,
        onApplyValue: (val) => {
          const n = Number(val)
          if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)))
        },
      })}
      onReset={() => onChange(fallback)}
    >
      <ValidatedNumberInput
        id={id ?? `media-${optionKey}`}
        value={value}
        min={min}
        max={max}
        step={step}
        integer={integer}
        suffix={suffix}
        disabled={disabled}
        ariaLabel={label}
        onCommit={onChange}
      />
    </Row>
  )
}

function SliderNumberRow({
  id,
  label,
  optionKey,
  tooltip,
  value,
  defaultValue,
  min,
  max,
  step,
  integer,
  suffix,
  disabled,
  onChange,
}: {
  id?: string
  label: string
  optionKey: string
  tooltip?: string
  value: number
  defaultValue: number
  min: number
  max: number
  step: number
  integer?: boolean
  suffix?: string
  disabled: boolean
  onChange: (value: number) => void
}) {
  const clamped = Math.min(max, Math.max(min, value))
  return (
    <Row
      label={label}
      tooltip={tooltip}
      disabled={disabled}
      roleDescriptor={makeRole(optionKey, {
        valueKind: "number",
        currentValue: value,
        defaultValue,
        unitSuffix: suffix,
        onApplyValue: (val) => {
          const n = Number(val)
          if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)))
        },
      })}
      onReset={() => onChange(defaultValue)}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <Slider
          min={min}
          max={max}
          step={step}
          value={[clamped]}
          disabled={disabled}
          onValueChange={([next]) => onChange(next)}
          className="min-w-0 flex-1"
        />
        <ValidatedNumberInput
          id={id ?? `media-${optionKey}`}
          value={value}
          min={min}
          max={max}
          step={step}
          integer={integer}
          suffix={suffix}
          disabled={disabled}
          ariaLabel={label}
          onCommit={onChange}
        />
      </div>
    </Row>
  )
}

function SegmentRow<T extends string>({
  label,
  optionKey,
  value,
  defaultValue,
  options,
  disabled,
  onChange,
}: {
  label: string
  optionKey: string
  value: T
  defaultValue?: T
  options: readonly (readonly [T, string])[]
  disabled: boolean
  onChange: (value: T) => void
}) {
  const fallback = defaultValue ?? options[0]?.[0] ?? value
  return (
    <Row
      label={label}
      disabled={disabled}
      roleDescriptor={makeRole(optionKey, {
        valueKind: "select",
        currentValue: value,
        defaultValue: fallback,
        selectOptions: options.map(([key, text]) => ({ value: key, label: text })),
        onApplyValue: (val) => onChange(val as T),
      })}
      onReset={() => onChange(fallback)}
    >
      <div className="flex min-w-0 flex-1 gap-px rounded-[2px] border border-input p-0.5">
        {options.map(([key, text]) => (
          <button
            key={key}
            type="button"
            disabled={disabled}
            aria-label={`${label} ${text}`}
            aria-pressed={value === key}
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
  optionKey,
  value,
  defaultValue,
  options,
  disabled,
  onChange,
}: {
  label: string
  optionKey: string
  value: string
  defaultValue?: string
  options: readonly { value: string; label: string }[]
  disabled: boolean
  onChange: (value: string) => void
}) {
  const fallback = defaultValue ?? options[0]?.value ?? value
  return (
    <Row
      label={label}
      disabled={disabled}
      roleDescriptor={makeRole(optionKey, {
        valueKind: "select",
        currentValue: value,
        defaultValue: fallback,
        selectOptions: options,
        onApplyValue: (val) => onChange(String(val)),
      })}
      onReset={() => onChange(fallback)}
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

function isRemoteUrl(value: string): boolean {
  return /^(https?:|rtsp:|rtmp:|wss?:|\/\/)/i.test(value.trim())
}

function fileAcceptFor(acceptKind: "image" | "video" | "audio" | "pdf" | "bg"): string {
  switch (acceptKind) {
    case "image": return "image/*"
    case "video": return "video/*"
    case "audio": return "audio/*"
    case "pdf": return "application/pdf,.pdf"
    case "bg": return "image/*,video/*"
  }
}

/** 山海鲸原版单行组合选择器：「点击选择文件」+ 下拉「输入网络链接 / 项目已有资源」（保留 Ctrl+V 粘贴图片）。 */
function MediaFilePicker({
  label,
  optionKey,
  value,
  displayName,
  acceptKind,
  disabled,
  projectAssets,
  placeholder = "点击选择文件",
  urlPlaceholder = "https://",
  onChange,
  onNameChange,
  onReset,
}: {
  label: string
  optionKey: string
  value: string
  displayName?: string
  acceptKind: "image" | "video" | "audio" | "pdf" | "bg"
  disabled: boolean
  projectAssets?: ProjectAssetOption[]
  placeholder?: string
  urlPlaceholder?: string
  onChange: (value: string) => void
  onNameChange?: (name: string) => void
  onReset?: () => void
}) {
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [urlMode, setUrlMode] = useState(() => isRemoteUrl(value))
  const [prevValue, setPrevValue] = useState(value)
  const [error, setError] = useState("")
  if (prevValue !== value) {
    setPrevValue(value)
    if (isRemoteUrl(value)) setUrlMode(true)
    else if (!value) setUrlMode(false)
  }

  async function handleFile(file: File | undefined) {
    if (!file) return
    try {
      const record = await saveBoardMedia(file)
      setError("")
      setUrlMode(false)
      onNameChange?.(record.name)
      onChange(`dt-media://${record.id}`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "媒体文件保存失败")
    }
  }

  async function handlePaste(event: ClipboardEvent) {
    if (acceptKind !== "image" && acceptKind !== "bg") return
    const image = [...event.clipboardData.files].find((file) => file.type.startsWith("image/"))
    if (!image) return
    event.preventDefault()
    await handleFile(image)
  }

  const labelText = displayName?.trim()
    ? displayName.trim()
    : value
      ? value.startsWith("dt-media://")
        ? "已选择本地文件"
        : value
      : placeholder

  return (
    <div>
      <Row
        label={label}
        disabled={disabled}
        roleDescriptor={makeRole(optionKey, {
          valueKind: "string",
          currentValue: value,
          defaultValue: "",
          onApplyValue: (val) => onChange(val == null ? "" : String(val)),
        })}
        onReset={onReset ?? (() => {
          onNameChange?.("")
          onChange("")
        })}
      >
        <div
          className="flex min-w-0 flex-1 items-center rounded-[2px] border border-input bg-background"
          onPaste={(event) => void handlePaste(event)}
        >
          <input
            ref={fileRef}
            type="file"
            aria-label={`${label}文件上传`}
            className="sr-only"
            accept={fileAcceptFor(acceptKind)}
            disabled={disabled}
            onChange={(event) => {
              void handleFile(event.target.files?.[0])
              event.target.value = ""
            }}
          />
          {urlMode ? (
            <input
              type="text"
              value={value}
              placeholder={urlPlaceholder}
              disabled={disabled}
              aria-label={label}
              className={`h-6 min-w-0 flex-1 bg-transparent px-1.5 text-xs outline-none ${disabledCls}`}
              onChange={(event) => onChange(event.target.value)}
            />
          ) : (
            <button
              type="button"
              disabled={disabled}
              aria-label={label}
              title={value ? `${labelText}（支持 Ctrl+V 粘贴图片）` : "点击选择本地文件（支持 Ctrl+V 粘贴图片）"}
              onClick={() => fileRef.current?.click()}
              className={`flex h-6 min-w-0 flex-1 items-center truncate px-1.5 text-left text-xs transition-colors ${
                value ? "text-foreground" : "text-muted-foreground hover:text-foreground"
              } ${disabledCls}`}
            >
              <span className="truncate">{labelText}</span>
            </button>
          )}
          {value && (
            <button
              type="button"
              aria-label={`清空${label}`}
              disabled={disabled}
              className={`flex size-5 shrink-0 items-center justify-center text-muted-foreground hover:text-foreground ${disabledCls}`}
              onClick={() => {
                onNameChange?.("")
                onChange("")
                setUrlMode(false)
              }}
            >
              <X className="size-3" />
            </button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                disabled={disabled}
                aria-label={`${label}选项切换`}
                className={`flex h-6 w-5 shrink-0 items-center justify-center border-l border-input text-muted-foreground hover:bg-accent hover:text-foreground ${disabledCls}`}
              >
                <ChevronDown className="size-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-[144px]">
              <DropdownMenuItem
                onSelect={() => {
                  setUrlMode(false)
                  fileRef.current?.click()
                }}
              >
                点击选择文件
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setUrlMode(true)}>
                输入网络链接
              </DropdownMenuItem>
              {projectAssets && projectAssets.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <div className="px-2 py-1 text-[10px] text-muted-foreground">项目已有资源</div>
                  {projectAssets.slice(0, 12).map((asset) => (
                    <DropdownMenuItem
                      key={asset.value}
                      onSelect={() => {
                        setUrlMode(isRemoteUrl(asset.value))
                        onNameChange?.(asset.label)
                        onChange(asset.value)
                      }}
                    >
                      <span className="truncate">{asset.label}</span>
                    </DropdownMenuItem>
                  ))}
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </Row>
      {error && <div className="px-2 pb-1 text-[11px] text-destructive">{error}</div>}
    </div>
  )
}

/** 轮播图 / 轮播视频 多地址组合选择器：每项同款「点击选择文件 / 输入网络链接」+ `+` 新增 + 排序删除。 */
function MediaFileListPicker({
  label,
  optionKey,
  values,
  names,
  acceptKind,
  disabled,
  projectAssets,
  onChange,
}: {
  label: string
  optionKey: string
  values: string[]
  names?: string[]
  acceptKind: "image" | "video"
  disabled: boolean
  projectAssets?: ProjectAssetOption[]
  onChange: (values: string[], nextNames?: string[]) => void
}) {
  const effectiveValues = values.length > 0 ? values : [""]
  const effectiveNames = effectiveValues.map((_, i) => names?.[i] ?? "")

  function updateItem(index: number, nextVal: string, nextName?: string) {
    const nextValues = [...effectiveValues]
    const nextNames = [...effectiveNames]
    nextValues[index] = nextVal
    if (nextName !== undefined) nextNames[index] = nextName
    onChange(nextValues, nextNames)
  }

  function moveItem(index: number, delta: number) {
    const target = index + delta
    if (target < 0 || target >= effectiveValues.length) return
    const nextValues = [...effectiveValues]
    const nextNames = [...effectiveNames]
    ;[nextValues[index], nextValues[target]] = [nextValues[target]!, nextValues[index]!]
    ;[nextNames[index], nextNames[target]] = [nextNames[target]!, nextNames[index]!]
    onChange(nextValues, nextNames)
  }

  function removeItem(index: number) {
    const nextValues = effectiveValues.filter((_, i) => i !== index)
    const nextNames = effectiveNames.filter((_, i) => i !== index)
    onChange(nextValues, nextNames)
  }

  return (
    <div className="flex flex-col gap-1">
      {effectiveValues.map((val, index) => (
        <MediaListItemRow
          key={index}
          label={index === 0 ? label : ""}
          ariaLabel={`${label} ${index + 1}`}
          optionKey={optionKey}
          isFirst={index === 0}
          isLast={index === effectiveValues.length - 1}
          value={val}
          displayName={effectiveNames[index]}
          acceptKind={acceptKind}
          disabled={disabled}
          canAdd={effectiveValues.length < 24}
          canRemove={values.length > 0}
          projectAssets={projectAssets}
          onChange={(nextVal) => updateItem(index, nextVal)}
          onNameChange={(nextName) => updateItem(index, val, nextName)}
          onAdd={() => onChange([...effectiveValues, ""], [...effectiveNames, ""])}
          onMoveUp={() => moveItem(index, -1)}
          onMoveDown={() => moveItem(index, 1)}
          onRemove={() => removeItem(index)}
          onReset={() => onChange([], [])}
        />
      ))}
      {effectiveValues.length >= 64 && (
        <div className="px-2 pb-1 text-[10px] text-amber-400">
          轮播列表最多支持 64 项，超出部分将被截断。
        </div>
      )}
    </div>
  )
}

function MediaListItemRow({
  label,
  ariaLabel,
  optionKey,
  isFirst,
  isLast,
  value,
  displayName,
  acceptKind,
  disabled,
  canAdd,
  canRemove,
  projectAssets,
  onChange,
  onNameChange,
  onAdd,
  onMoveUp,
  onMoveDown,
  onRemove,
  onReset,
}: {
  label: string
  ariaLabel: string
  optionKey: string
  isFirst: boolean
  isLast: boolean
  value: string
  displayName?: string
  acceptKind: "image" | "video"
  disabled: boolean
  canAdd: boolean
  canRemove: boolean
  projectAssets?: ProjectAssetOption[]
  onChange: (value: string) => void
  onNameChange: (name: string) => void
  onAdd: () => void
  onMoveUp: () => void
  onMoveDown: () => void
  onRemove: () => void
  onReset: () => void
}) {
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [urlMode, setUrlMode] = useState(() => isRemoteUrl(value))
  const [error, setError] = useState("")

  async function handleFile(file: File | undefined) {
    if (!file) return
    try {
      const record = await saveBoardMedia(file)
      setError("")
      setUrlMode(false)
      onNameChange(record.name)
      onChange(`dt-media://${record.id}`)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "媒体文件保存失败")
    }
  }

  const labelText = displayName?.trim()
    ? displayName.trim()
    : value
      ? value.startsWith("dt-media://")
        ? "已选择本地文件"
        : value
      : "点击选择文件"

  const picker = (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <div className="flex min-w-0 flex-1 items-center rounded-[2px] border border-input bg-background">
        <input
          ref={fileRef}
          type="file"
          aria-label={`${ariaLabel}文件上传`}
          className="sr-only"
          accept={fileAcceptFor(acceptKind)}
          disabled={disabled}
          onChange={(event) => {
            void handleFile(event.target.files?.[0])
            event.target.value = ""
          }}
        />
        {urlMode ? (
          <input
            type="text"
            value={value}
            placeholder="https://"
            disabled={disabled}
            aria-label={ariaLabel}
            className={`h-6 min-w-0 flex-1 bg-transparent px-1.5 text-xs outline-none ${disabledCls}`}
            onChange={(event) => onChange(event.target.value)}
          />
        ) : (
          <button
            type="button"
            disabled={disabled}
            aria-label={ariaLabel}
            onClick={() => fileRef.current?.click()}
            className={`flex h-6 min-w-0 flex-1 items-center truncate px-1.5 text-left text-xs ${
              value ? "text-foreground" : "text-muted-foreground hover:text-foreground"
            } ${disabledCls}`}
          >
            <span className="truncate">{labelText}</span>
          </button>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              aria-label={`${ariaLabel}选项切换`}
              className={`flex h-6 w-5 shrink-0 items-center justify-center border-l border-input text-muted-foreground hover:bg-accent hover:text-foreground ${disabledCls}`}
            >
              <ChevronDown className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[144px]">
            <DropdownMenuItem
              onSelect={() => {
                setUrlMode(false)
                fileRef.current?.click()
              }}
            >
              点击选择文件
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setUrlMode(true)}>
              输入网络链接
            </DropdownMenuItem>
            {projectAssets && projectAssets.length > 0 && (
              <>
                <DropdownMenuSeparator />
                {projectAssets.slice(0, 12).map((asset) => (
                  <DropdownMenuItem
                    key={asset.value}
                    onSelect={() => {
                      setUrlMode(isRemoteUrl(asset.value))
                      onNameChange(asset.label)
                      onChange(asset.value)
                    }}
                  >
                    <span className="truncate">{asset.label}</span>
                  </DropdownMenuItem>
                ))}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {isFirst ? (
        <button
          type="button"
          disabled={disabled || !canAdd}
          aria-label={`添加${ariaLabel.replace(/\s+\d+$/, "")}`}
          title="添加"
          onClick={onAdd}
          className={`flex size-6 shrink-0 items-center justify-center rounded-[2px] border border-input text-muted-foreground hover:text-foreground ${disabledCls}`}
        >
          <Plus className="size-3.5" />
        </button>
      ) : (
        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            disabled={disabled}
            aria-label={`上移${ariaLabel}`}
            onClick={onMoveUp}
            className={`flex size-5 items-center justify-center text-muted-foreground hover:text-foreground ${disabledCls}`}
          >
            <ArrowUp className="size-3" />
          </button>
          <button
            type="button"
            disabled={disabled || isLast}
            aria-label={`下移${ariaLabel}`}
            onClick={onMoveDown}
            className={`flex size-5 items-center justify-center text-muted-foreground hover:text-foreground ${disabledCls}`}
          >
            <ArrowDown className="size-3" />
          </button>
          {canRemove && (
            <button
              type="button"
              disabled={disabled}
              aria-label={`删除${ariaLabel}`}
              onClick={onRemove}
              className={`flex size-5 items-center justify-center text-muted-foreground hover:text-destructive ${disabledCls}`}
            >
              <X className="size-3" />
            </button>
          )}
        </div>
      )}
    </div>
  )

  return (
    <div>
      {isFirst ? (
        <Row
          label={label}
          disabled={disabled}
          roleDescriptor={makeRole(optionKey, {
            valueKind: "string",
            currentValue: value,
            defaultValue: "",
            onApplyValue: (val) => onChange(val == null ? "" : String(val)),
          })}
          onReset={onReset}
        >
          {picker}
        </Row>
      ) : (
        <div className="panel-row" data-disabled={disabled || undefined}>
          <div className="panel-label w-[var(--panel-label-w,100px)] flex-none" />
          <div className="panel-control min-w-0 flex-1">{picker}</div>
        </div>
      )}
      {error && <div className="px-2 pb-1 text-[11px] text-destructive">{error}</div>}
    </div>
  )
}

/** 后期（仅图片/视频）：4 项滑块+数值（对比度/饱和度/色相/亮度，无高斯模糊，色相无 ° 后缀）。 */
function PostProcessFields({
  media,
  disabled,
  patch,
}: {
  media: MediaState
  disabled: boolean
  patch: (next: Partial<MediaState>) => void
}) {
  const post = media.postProcess ?? DEFAULT_POST_PROCESS
  const update = (key: "contrast" | "saturate" | "hue" | "brightness", value: number) =>
    patch({ postProcess: { ...post, [key]: value } })
  return (
    <>
      <SliderNumberRow
        label="对比度"
        optionKey="contrast"
        value={post.contrast}
        defaultValue={1}
        min={0}
        max={5}
        step={0.05}
        disabled={disabled}
        onChange={(v) => update("contrast", v)}
      />
      <SliderNumberRow
        label="饱和度"
        optionKey="saturate"
        value={post.saturate}
        defaultValue={1}
        min={0}
        max={100}
        step={0.05}
        disabled={disabled}
        onChange={(v) => update("saturate", v)}
      />
      <SliderNumberRow
        label="色相"
        optionKey="hue"
        tooltip={HUE_TIP}
        value={post.hue}
        defaultValue={0}
        min={-180}
        max={360}
        step={1}
        disabled={disabled}
        onChange={(v) => update("hue", v)}
      />
      <SliderNumberRow
        label="亮度"
        optionKey="brightness"
        value={post.brightness}
        defaultValue={1}
        min={0}
        max={100}
        step={0.05}
        disabled={disabled}
        onChange={(v) => update("brightness", v)}
      />
    </>
  )
}

/** 监控协议切换：旧协议地址写回 {old}Src，新协议地址恢复到主地址。 */
function switchMonitorProtocol(
  media: MediaState,
  patch: (next: Partial<MediaState>) => void,
  protocol: NonNullable<MediaState["protocol"]>,
) {
  const previous = media.protocol ?? "hls"
  if (previous === protocol) return
  const currentSrc = media.srcs?.[0] ?? ""
  const restored = media[`${protocol}Src` as keyof MediaState]
  const fallbackPrefix = protocol === "rtsp" ? "rtsp://" : protocol === "rtmp" ? "rtmp://" : ""
  patch({
    protocol,
    [`${previous}Src`]: currentSrc,
    srcs: typeof restored === "string" && restored ? [restored] : fallbackPrefix ? [fallbackPrefix] : [],
  } as Partial<MediaState>)
}

/** 基础PDF 按钮字体：官方字体族下拉 + 默认 30px + 颜色 + B/I/U/S。 */
function PdfButtonFontEditor({
  media,
  disabled,
  patch,
}: {
  media: MediaState
  disabled: boolean
  patch: (next: Partial<MediaState>) => void
}) {
  const font = media.buttonFont ?? {
    family: "",
    size: 30,
    color: "#ffffff",
    bold: false,
    italic: false,
    underline: false,
    strike: false,
  }
  const update = (next: Partial<typeof font>) => patch({ buttonFont: { ...font, ...next } })
  const currentFamily = font.family?.trim() || "系统默认字体"
  const toggles = [
    ["bold", "B", "font-bold", "加粗"],
    ["italic", "I", "italic", "倾斜"],
    ["underline", "U", "underline", "下划线"],
    ["strike", "S", "line-through", "删除线"],
  ] as const
  return (
    <>
      <Row
        label="按钮字体"
        disabled={disabled}
        roleDescriptor={makeRole("btn-font", {
          valueKind: "string",
          currentValue: currentFamily,
          defaultValue: "系统默认字体",
          onApplyValue: (val) => update({ family: val === "系统默认字体" ? "" : String(val ?? "") }),
        })}
        onReset={() => update({ family: "", size: 30, color: "#ffffff", bold: false, italic: false, underline: false, strike: false })}
      >
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <Select
            value={currentFamily}
            disabled={disabled}
            onValueChange={(family) => update({ family: family === "系统默认字体" ? "" : family })}
          >
            <SelectTrigger size="sm" aria-label="按钮字体族" className={`h-6 min-w-0 flex-1 rounded-[2px] px-1.5 text-xs ${disabledCls}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-60">
              {MEDIA_PDF_FONT_FAMILIES.map((family) => (
                <SelectItem key={family} value={family}>{family}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ValidatedNumberInput
            id="media-pdf-font-size"
            value={font.size}
            min={8}
            max={96}
            step={1}
            integer
            suffix="px"
            disabled={disabled}
            ariaLabel="按钮字号"
            className="w-[62px] shrink-0"
            onCommit={(size) => update({ size })}
          />
        </div>
      </Row>
      <div className="panel-row" data-disabled={disabled || undefined}>
        <div className="panel-label w-[var(--panel-label-w,100px)] flex-none" />
        <div className="panel-control flex min-w-0 flex-1 items-center gap-1">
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
                aria-pressed={font[key]}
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
      </div>
    </>
  )
}

/** 音频「交互节点设置」(`nodeSetting`)：`配置1..N` 标签页 + `+` 添加/删除。 */
function AudioNodeSettingSection({
  media,
  disabled,
  open,
  locked,
  onOpenChange,
  onToggleLock,
  patch,
}: {
  media: MediaState
  disabled: boolean
  open: boolean
  locked: boolean
  onOpenChange: (open: boolean) => void
  onToggleLock: () => void
  patch: (next: Partial<MediaState>) => void
}) {
  const nodes: MediaAudioNode[] = media.audioNodes && media.audioNodes.length > 0
    ? media.audioNodes
    : [{ id: "node-1", name: "节点1", timeSec: 0 }]
  const [activeIndex, setActiveIndex] = useState(0)
  const safeIndex = Math.min(Math.max(0, activeIndex), nodes.length - 1)
  const current = nodes[safeIndex]!

  function addNode() {
    const nextNum = nodes.length + 1
    const nextNode: MediaAudioNode = {
      id: `node-${Date.now().toString(36)}-${nextNum}`,
      name: `节点${nextNum}`,
      timeSec: 0,
    }
    patch({ audioNodes: [...nodes, nextNode] })
    setActiveIndex(nodes.length)
  }

  function removeNode(index: number) {
    if (nodes.length <= 1) return
    const next = nodes.filter((_, i) => i !== index)
    patch({ audioNodes: next })
    setActiveIndex(Math.max(0, Math.min(safeIndex, next.length - 1)))
  }

  function updateNode(index: number, nextPatch: Partial<MediaAudioNode>) {
    const next = nodes.map((item, i) => (i === index ? { ...item, ...nextPatch } : item))
    patch({ audioNodes: next })
  }

  return (
    <InspectorSection
      title="交互节点设置"
      open={open}
      onOpenChange={onOpenChange}
      locked={locked}
      onToggleLock={onToggleLock}
      headerAction={
        <button
          type="button"
          disabled={disabled || locked}
          aria-label="添加交互节点"
          title="添加交互节点"
          onClick={(event) => {
            event.stopPropagation()
            if (!open) onOpenChange(true)
            addNode()
          }}
          className={`flex size-5 items-center justify-center rounded-[2px] text-muted-foreground hover:bg-accent hover:text-foreground ${disabledCls}`}
        >
          <Plus className="size-3.5" />
        </button>
      }
      onReset={() => {
        patch({ audioNodes: [{ id: "node-1", name: "节点1", timeSec: 0 }] })
        setActiveIndex(0)
      }}
    >
      <div className="panel-body px-2.5 py-1.5">
        <div className="mb-1.5 flex flex-wrap items-center gap-1 border-b border-border pb-1.5">
          {nodes.map((node, index) => (
            <button
              key={node.id}
              type="button"
              disabled={disabled}
              onClick={() => setActiveIndex(index)}
              className={`rounded-[2px] border px-2 py-0.5 text-[11px] transition-colors ${
                index === safeIndex
                  ? "border-primary bg-primary/15 text-primary"
                  : "border-input text-muted-foreground hover:text-foreground"
              } ${disabledCls}`}
            >
              配置{index + 1}
            </button>
          ))}
          {nodes.length > 1 && (
            <button
              type="button"
              disabled={disabled}
              aria-label={`删除配置${safeIndex + 1}`}
              title="删除当前配置"
              onClick={() => removeNode(safeIndex)}
              className={`ml-auto flex size-5 items-center justify-center rounded-[2px] text-muted-foreground hover:text-destructive ${disabledCls}`}
            >
              <Trash2 className="size-3" />
            </button>
          )}
        </div>
        <Row
          label="节点名称"
          disabled={disabled}
          roleDescriptor={makeRole("node-name", {
            valueKind: "string",
            currentValue: current.name,
            defaultValue: `节点${safeIndex + 1}`,
            onApplyValue: (val) => updateNode(safeIndex, { name: String(val ?? "") }),
          })}
          onReset={() => updateNode(safeIndex, { name: `节点${safeIndex + 1}` })}
        >
          <input
            type="text"
            value={current.name}
            disabled={disabled}
            aria-label="节点名称"
            className={`h-6 w-full min-w-0 rounded-[2px] border border-input bg-background px-1.5 text-xs ${disabledCls}`}
            onChange={(event) => updateNode(safeIndex, { name: event.target.value })}
          />
        </Row>
        {nodes.filter((n) => n.name.trim() && n.name.trim() === current.name.trim()).length > 1 && (
          <div className="px-2 pb-1 text-[10px] text-amber-400">
            存在重复节点名称「{current.name}」，交互触发可能产生冲突。
          </div>
        )}
        <NumberRow
          id={`media-node-value-${safeIndex}`}
          label="节点值"
          optionKey="node-value"
          value={current.timeSec}
          defaultValue={0}
          min={0}
          max={36000}
          step={0.5}
          suffix="秒"
          disabled={disabled}
          onChange={(timeSec) => updateNode(safeIndex, { timeSec })}
        />
      </div>
    </InspectorSection>
  )
}

export function MediaConfigPanel({
  layer,
  disabled,
  onUpdateLayer,
  onCaptureCover,
  defaultOpenSections,
  projectAssets,
}: Props) {
  const isInsideFluid = useIsInsideFluidContainer()
  const [imgTab, setImgTab] = useState<"default" | "selected">("default")
  const [capturing, setCapturing] = useState(false)
  const [openSections, setOpenSections] = useState<Record<string, boolean>>({})
  const [lockedSections, setLockedSections] = useState<Record<string, boolean>>({})
  const [lockAspectRatio, setLockAspectRatio] = useState(false)
  const media = layer.media
  if (!media || !isMediaKind(media.kind)) return null
  const kind: MediaKind = media.kind
  const meta = MEDIA_WIDGET_META[kind]
  const defaults = defaultMediaState(kind, [])
  const patch = (next: Partial<MediaState>) => {
    onUpdateLayer(layer.id, { media: { ...media, ...next } })
  }
  const isOpen = (id: string) => openSections[id] ?? defaultOpenSections?.[id] ?? (id === "basic")
  const setOpen = (id: string, open: boolean) => setOpenSections((prev) => ({ ...prev, [id]: open }))
  const isLocked = (id: string) => lockedSections[id] === true
  const toggleLock = (id: string) => setLockedSections((prev) => ({ ...prev, [id]: !prev[id] }))
  const opacityPercent = Math.round((layer.opacity ?? 1) * 100)
  const ninePatch = media.ninePatch ?? [10, 10, 10, 10]
  const widthPx = Math.round(layer.size[0] * boardPixelsPerUnit)
  const heightPx = Math.round(layer.size[2] * boardPixelsPerUnit)
  const showBorder = media.showBorder === true
  const showBackground = media.showBackground === true
  const bgFit = media.backgroundFit === "stretch" ? "stretch" : media.backgroundFit === "none" ? "none" : "tile"
  const protocol = media.protocol ?? "hls"

  return (
    <div className="flex w-full min-w-0 flex-col gap-px bg-background">
      {/* 山海鲸原版组件信息栏 */}
      <div className="flex flex-col gap-0.5 border-b border-border bg-card px-2.5 py-2">
        <span className="truncate text-[13px] font-medium text-foreground">{layer.name}</span>
        <div className="flex items-center justify-between gap-2 text-[11px] leading-4 text-muted-foreground">
          <span className="truncate tabular-nums">
            {meta.typeLabel} | v{meta.version}
          </span>
          <a
            href={meta.docUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 text-primary hover:underline"
          >
            查看教程
          </a>
        </div>
      </div>

      {/* 1. 基本设置 */}
      <InspectorSection
        title="基本设置"
        open={isOpen("basic")}
        onOpenChange={(open) => setOpen("basic", open)}
        locked={isLocked("basic")}
        onToggleLock={() => toggleLock("basic")}
        onReset={() => {
          const basicMediaPatch: Partial<MediaState> = {
            passThrough: defaults.passThrough,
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
          if (kind === "video" || kind === "carouselVideo" || kind === "audio" || kind === "pdf") {
            basicMediaPatch.srcs = []
            basicMediaPatch.srcNames = []
          }
          onUpdateLayer(layer.id, { opacity: 1, media: { ...media, ...basicMediaPatch } })
        }}
      >
        <div className="panel-body px-2.5 py-1.5">
          <SliderNumberRow
            id="media-layer-opacity"
            label="不透明度"
            optionKey="opacity"
            value={opacityPercent}
            defaultValue={100}
            min={0}
            max={100}
            step={1}
            integer
            suffix="%"
            disabled={disabled}
            onChange={(pct) => onUpdateLayer(layer.id, { opacity: Math.max(0, Math.min(1, pct / 100)) })}
          />
          <ToggleRow
            label="鼠标穿透"
            optionKey="no-events"
            tooltip={SHANHAIBI_TOOLTIPS.widgetNoEvents}
            checked={media.passThrough === true}
            disabled={disabled}
            onChange={(passThrough) => patch({ passThrough })}
          />
          {kind === "image" && (
            <>
              <ToggleRow label="滚轮放大缩小" optionKey="image-allow-zoom" checked={media.allowZoom === true} disabled={disabled} onChange={(allowZoom) => patch({ allowZoom })} />
              <ToggleRow label="使用原尺寸" optionKey="image-original-size" checked={media.originalSize === true} disabled={disabled} onChange={(originalSize) => patch({ originalSize })} />
              <ToggleRow label="禁用缓存" optionKey="image-no-cache" checked={media.disableCache === true} disabled={disabled} onChange={(disableCache) => patch({ disableCache })} />
            </>
          )}
          {kind === "video" && (
            <>
              <MediaFilePicker
                label="视频地址"
                optionKey="video"
                value={media.srcs?.[0] ?? ""}
                displayName={media.srcNames?.[0]}
                acceptKind="video"
                disabled={disabled}
                projectAssets={projectAssets}
                onChange={(src) => patch({ srcs: src ? [src] : [] })}
                onNameChange={(name) => patch({ srcNames: name ? [name] : [] })}
              />
              <ToggleRow
                label="黑色背景透明"
                optionKey="set-mix-blend-mode"
                tooltip={BLACK_BG_TRANSPARENT_TIP}
                checked={media.transparentBlack === true}
                disabled={disabled}
                onChange={(transparentBlack) => patch({ transparentBlack })}
              />
              <ToggleRow label="预加载" optionKey="preload-when-hidden" checked={media.preload === true} disabled={disabled} onChange={(preload) => patch({ preload })} />
            </>
          )}
          {kind === "carouselVideo" && (
            <MediaFileListPicker
              label="视频地址"
              optionKey="video"
              values={media.srcs ?? []}
              names={media.srcNames}
              acceptKind="video"
              disabled={disabled}
              projectAssets={projectAssets}
              onChange={(srcs, srcNames) => patch({ srcs, srcNames })}
            />
          )}
          {kind === "pdf" && (
            <>
              <MediaFilePicker
                label="文件地址"
                optionKey="pdf"
                value={media.srcs?.[0] ?? ""}
                displayName={media.srcNames?.[0]}
                acceptKind="pdf"
                disabled={disabled}
                projectAssets={projectAssets}
                onChange={(src) => patch({ srcs: src ? [src] : [] })}
                onNameChange={(name) => patch({ srcNames: name ? [name] : [] })}
              />
              <ColorPickerRow
                id="media-pdf-loading-color"
                label="加载时颜色"
                value={media.loadingColor ?? "#333333"}
                fallbackHex="#333333"
                disabled={disabled}
                roleDescriptor={makeRole("loading-background-color", { valueKind: "color", currentValue: media.loadingColor ?? "#333333", defaultValue: "#333333" })}
                onChange={(loadingColor) => patch({ loadingColor })}
              />
              <NumberRow
                id="media-pdf-btn-size"
                label="按钮大小"
                optionKey="btn-size"
                value={media.pdfButtonSize ?? 30}
                defaultValue={30}
                min={16}
                max={120}
                step={1}
                integer
                suffix="px"
                disabled={disabled}
                onChange={(pdfButtonSize) => patch({ pdfButtonSize })}
              />
              <PdfButtonFontEditor media={media} disabled={disabled} patch={patch} />
              <ToggleRow label="点击切换下一页" optionKey="btn-click" checked={media.clickNext === true} disabled={disabled} onChange={(clickNext) => patch({ clickNext })} />
            </>
          )}
          {kind === "audio" && (
            <MediaFilePicker
              label="音频地址"
              optionKey="audio"
              value={media.srcs?.[0] ?? ""}
              displayName={media.srcNames?.[0]}
              acceptKind="audio"
              disabled={disabled}
              projectAssets={projectAssets}
              onChange={(src) => patch({ srcs: src ? [src] : [] })}
              onNameChange={(name) => patch({ srcNames: name ? [name] : [] })}
            />
          )}
        </div>
      </InspectorSection>

      {/* 图片设置（默认 | 选中 双页签） */}
      {kind === "image" && (
        <InspectorSection
          title="图片设置"
          open={isOpen("image")}
          onOpenChange={(open) => setOpen("image", open)}
          locked={isLocked("image")}
          onToggleLock={() => toggleLock("image")}
          onReset={() =>
            patch({
              srcs: [],
              srcNames: [],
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
            <Tabs value={imgTab} onValueChange={(next) => setImgTab(next as "default" | "selected")}>
              <TabsList className="mb-1 h-6 w-full justify-start rounded-[2px] bg-transparent p-0">
                <TabsTrigger value="default" className="h-6 px-2 text-[11px]">默认</TabsTrigger>
                <TabsTrigger value="selected" className="h-6 px-2 text-[11px]">选中</TabsTrigger>
              </TabsList>
            </Tabs>
            {imgTab === "default" ? (
              <>
                <MediaFilePicker
                  label="图片地址"
                  optionKey="image"
                  value={media.srcs?.[0] ?? ""}
                  displayName={media.srcNames?.[0]}
                  acceptKind="image"
                  disabled={disabled}
                  projectAssets={projectAssets}
                  onChange={(src) => patch({ srcs: src ? [src] : [] })}
                  onNameChange={(name) => patch({ srcNames: name ? [name] : [] })}
                />
                <SegmentRow
                  label="填充方式"
                  optionKey="fill-style"
                  value={media.objectFit === "stretch" ? "stretch" : "center"}
                  defaultValue="center"
                  options={[["stretch", "拉伸填充"], ["center", "居中"]] as const}
                  disabled={disabled}
                  onChange={(objectFit) => patch({ objectFit })}
                />
                {media.objectFit !== "stretch" && (
                  <>
                    <SegmentRow
                      label="居中模式"
                      optionKey="center-mode"
                      value={media.centerMode === "cover" ? "cover" : "contain"}
                      defaultValue="contain"
                      options={[["contain", "短边居中"], ["cover", "长边居中"]] as const}
                      disabled={disabled}
                      onChange={(centerMode) => patch({ centerMode })}
                    />
                    <ToggleRow
                      label="外框跟随图片尺寸"
                      optionKey="outline-follow-image-size"
                      checked={media.frameFollowsImage === true}
                      disabled={disabled}
                      onChange={(frameFollowsImage) => patch({ frameFollowsImage })}
                    />
                  </>
                )}
              </>
            ) : (
              <>
                <ToggleRow
                  label="启用选中"
                  optionKey="show-selected"
                  checked={media.showSelected === true}
                  disabled={disabled}
                  onChange={(showSelected) => patch({ showSelected })}
                />
                {media.showSelected === true && (
                  <>
                    <MediaFilePicker
                      label="图片地址"
                      optionKey="image-selected"
                      value={media.selectedSrc ?? ""}
                      acceptKind="image"
                      disabled={disabled}
                      projectAssets={projectAssets}
                      onChange={(selectedSrc) => patch({ selectedSrc })}
                    />
                    <SegmentRow
                      label="填充方式"
                      optionKey="fill-style-selected"
                      value={media.selectedFit === "center" ? "center" : "stretch"}
                      defaultValue="stretch"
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
          locked={isLocked("carousel")}
          onToggleLock={() => toggleLock("carousel")}
          onReset={() =>
            patch({
              srcs: [],
              srcNames: [],
              objectFit: defaults.objectFit,
              displayStyle: defaults.displayStyle,
              direction: defaults.direction,
              sideOpacity: defaults.sideOpacity,
            })
          }
        >
          <div className="panel-body px-2.5 py-1.5">
            <MediaFileListPicker
              label="图片地址"
              optionKey="carousel-image"
              values={media.srcs ?? []}
              names={media.srcNames}
              acceptKind="image"
              disabled={disabled}
              projectAssets={projectAssets}
              onChange={(srcs, srcNames) => patch({ srcs, srcNames })}
            />
            <SegmentRow
              label="填充方式"
              optionKey="fill-style"
              value={media.objectFit === "center" ? "center" : media.objectFit === "tile" ? "tile" : "stretch"}
              defaultValue="stretch"
              options={[["stretch", "拉伸"], ["center", "居中"], ["tile", "平铺"]] as const}
              disabled={disabled}
              onChange={(objectFit) => patch({ objectFit })}
            />
            <SegmentRow
              label="显示风格"
              optionKey="carousel-style"
              value={media.displayStyle === "card" ? "card" : "none"}
              defaultValue="none"
              options={[["none", "无"], ["card", "卡片"]] as const}
              disabled={disabled}
              onChange={(displayStyle) => patch({ displayStyle })}
            />
            {media.displayStyle === "card" && (
              <NumberRow
                label="两侧图片不透明度"
                optionKey="side-opacity"
                value={media.sideOpacity ?? 100}
                defaultValue={100}
                min={0}
                max={100}
                step={1}
                integer
                suffix="%"
                disabled={disabled}
                onChange={(sideOpacity) => patch({ sideOpacity })}
              />
            )}
            <SegmentRow
              label="切换方向"
              optionKey="carousel-direction"
              value={media.direction === "vertical" ? "vertical" : "horizontal"}
              defaultValue="horizontal"
              options={[["horizontal", "水平"], ["vertical", "竖直"]] as const}
              disabled={disabled}
              onChange={(direction) => patch({ direction })}
            />
          </div>
        </InspectorSection>
      )}

      {/* 切换按钮（轮播图） */}
      {kind === "carousel" && (
        <InspectorSection
          title="切换按钮"
          open={isOpen("carousel-indicator")}
          onOpenChange={(open) => setOpen("carousel-indicator", open)}
          locked={isLocked("carousel-indicator")}
          onToggleLock={() => toggleLock("carousel-indicator")}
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
          <div className="panel-body px-2.5 py-1.5" data-disabled={disabled || media.indicatorEnabled === false || undefined}>
            {media.indicatorEnabled !== false && (
              <>
                <SegmentRow
                  label="位置"
                  optionKey="carousel-indicator-position"
                  value={media.buttonPosition === "outside" ? "outside" : "inside"}
                  defaultValue="inside"
                  options={[["inside", "内部"], ["outside", "外部"]] as const}
                  disabled={disabled}
                  onChange={(buttonPosition) => patch({ buttonPosition })}
                />
                <Row
                  label="按钮尺寸"
                  disabled={disabled}
                  roleDescriptor={makeRole("carousel-indicator-size", {
                    valueKind: "string",
                    currentValue: `${media.buttonWidth ?? 30},${media.buttonHeight ?? 10}`,
                    defaultValue: "30,10",
                  })}
                  onReset={() => patch({ buttonWidth: 30, buttonHeight: 10 })}
                >
                  <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
                    <ValidatedNumberInput
                      id="media-button-width"
                      value={media.buttonWidth ?? 30}
                      min={4}
                      max={200}
                      step={1}
                      integer
                      prefix="W"
                      disabled={disabled}
                      ariaLabel="按钮宽度"
                      onCommit={(buttonWidth) => patch({ buttonWidth })}
                    />
                    <ValidatedNumberInput
                      id="media-button-height"
                      value={media.buttonHeight ?? 10}
                      min={4}
                      max={200}
                      step={1}
                      integer
                      prefix="H"
                      disabled={disabled}
                      ariaLabel="按钮高度"
                      onCommit={(buttonHeight) => patch({ buttonHeight })}
                    />
                  </div>
                </Row>
                <ColorPickerRow
                  id="media-button-color"
                  label="按钮颜色"
                  value={media.buttonColor ?? "#ffffff"}
                  fallbackHex="#ffffff"
                  disabled={disabled}
                  roleDescriptor={makeRole("carousel-indicator-color", { valueKind: "color", currentValue: media.buttonColor ?? "#ffffff", defaultValue: "#ffffff" })}
                  onChange={(buttonColor) => patch({ buttonColor })}
                />
                <NumberRow
                  id="media-button-radius"
                  label="按钮圆角"
                  optionKey="carousel-indicator-border-radius"
                  value={media.buttonRadius ?? 0}
                  defaultValue={0}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  suffix="px"
                  disabled={disabled}
                  onChange={(buttonRadius) => patch({ buttonRadius })}
                />
                <SegmentRow
                  label="切换箭头"
                  optionKey="carousel-arrow-type"
                  value={media.arrows ?? "never"}
                  defaultValue="never"
                  options={[["always", "常显示"], ["hover", "移入显示"], ["never", "不显示"]] as const}
                  disabled={disabled}
                  onChange={(arrows) => patch({ arrows })}
                />
                {media.arrows && media.arrows !== "never" && (
                  <>
                    <MediaFilePicker
                      label="左箭头图片"
                      optionKey="carousel-prev-arrow"
                      value={media.prevArrowSrc ?? ""}
                      acceptKind="image"
                      disabled={disabled}
                      projectAssets={projectAssets}
                      onChange={(prevArrowSrc) => patch({ prevArrowSrc })}
                    />
                    <MediaFilePicker
                      label="右箭头图片"
                      optionKey="carousel-next-arrow"
                      value={media.nextArrowSrc ?? ""}
                      acceptKind="image"
                      disabled={disabled}
                      projectAssets={projectAssets}
                      onChange={(nextArrowSrc) => patch({ nextArrowSrc })}
                    />
                  </>
                )}
              </>
            )}
          </div>
        </InspectorSection>
      )}

      {/* 后期（仅图片/视频） */}
      {(kind === "image" || kind === "video") && (
        <InspectorSection
          title="后期"
          open={isOpen("anaphase")}
          onOpenChange={(open) => setOpen("anaphase", open)}
          locked={isLocked("anaphase")}
          onToggleLock={() => toggleLock("anaphase")}
          onReset={() => patch({ postProcess: { ...DEFAULT_POST_PROCESS } })}
        >
          <div className="panel-body px-2.5 py-1.5">
            <PostProcessFields media={media} disabled={disabled} patch={patch} />
          </div>
        </InspectorSection>
      )}

      {/* 监控设置 */}
      {kind === "monitor" && (
        <InspectorSection
          title="监控设置"
          open={isOpen("monitor")}
          onOpenChange={(open) => setOpen("monitor", open)}
          locked={isLocked("monitor")}
          onToggleLock={() => toggleLock("monitor")}
          onReset={() =>
            patch({
              protocol: defaults.protocol,
              srcs: defaults.srcs,
              hlsSrc: defaults.hlsSrc,
              rtspSrc: defaults.rtspSrc,
              rtmpSrc: defaults.rtmpSrc,
              flvSrc: defaults.flvSrc,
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
              optionKey="protocal-type"
              value={protocol}
              defaultValue="hls"
              options={[
                { value: "hls", label: "HLS" },
                { value: "rtsp", label: "RTSP" },
                { value: "rtmp", label: "RTMP" },
                { value: "flv", label: "FLV" },
              ]}
              disabled={disabled}
              onChange={(nextProto) => switchMonitorProtocol(media, patch, nextProto as NonNullable<MediaState["protocol"]>)}
            />
            <Row
              label={`${protocol.toUpperCase()}监控地址`}
              disabled={disabled}
              roleDescriptor={makeRole(`${protocol}-address`, {
                valueKind: "string",
                currentValue: media.srcs?.[0] ?? "",
                defaultValue: "",
                onApplyValue: (val) => {
                  const nextSrc = val == null ? "" : String(val)
                  patch({ srcs: nextSrc ? [nextSrc] : [], [`${protocol}Src`]: nextSrc } as Partial<MediaState>)
                },
              })}
              onReset={() => patch({ srcs: [], [`${protocol}Src`]: "" } as Partial<MediaState>)}
            >
              <input
                type="text"
                value={media.srcs?.[0] ?? ""}
                disabled={disabled}
                aria-label={`${protocol.toUpperCase()}监控地址`}
                placeholder={protocol === "rtsp" ? "rtsp://" : protocol === "rtmp" ? "rtmp://" : protocol === "flv" ? "http(s):// 或 ws(s)://" : "http(s)://"}
                className={`h-6 w-full min-w-0 rounded-[2px] border border-input bg-background px-1.5 text-xs ${disabledCls}`}
                onChange={(event) => {
                  const nextSrc = event.target.value
                  patch({ srcs: nextSrc ? [nextSrc] : [], [`${protocol}Src`]: nextSrc } as Partial<MediaState>)
                }}
              />
            </Row>
            {(protocol === "rtsp" || protocol === "rtmp") && (
              <div className="mx-1 mb-1 rounded-[2px] border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[10px] leading-4 text-amber-300">
                {RTSP_RTMP_BRIDGE_HINT}
              </div>
            )}
            {protocol === "rtsp" && (
              <SelectRow
                label="RTSP底层传输协议"
                optionKey="rtsp-transport-protocol"
                value={media.rtspTransport ?? "tcp"}
                defaultValue="tcp"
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
            {protocol !== "flv" && (
              <>
                <ToggleRow
                  label="支持H265"
                  optionKey="allow-h265"
                  checked={media.h265 === true}
                  disabled={disabled}
                  onChange={(h265) => patch({ h265 })}
                />
                {media.h265 === true && (
                  <>
                    <ToggleRow
                      label="手动设置分辨率"
                      optionKey="resolution"
                      checked={media.limitResolution === true}
                      disabled={disabled}
                      onChange={(limitResolution) => patch({ limitResolution })}
                    />
                    {media.limitResolution === true && (
                      <Row
                        label="宽高"
                        disabled={disabled}
                        roleDescriptor={makeRole("monitor-scale", {
                          valueKind: "string",
                          currentValue: `${media.monitorScaleW ?? 1920},${media.monitorScaleH ?? -1}`,
                          defaultValue: "1920,-1",
                        })}
                        onReset={() => patch({ monitorScaleW: 1920, monitorScaleH: -1 })}
                      >
                        <div className="grid min-w-0 flex-1 grid-cols-2 gap-1.5">
                          <ValidatedNumberInput
                            id="media-monitor-w"
                            value={media.monitorScaleW ?? 1920}
                            min={0}
                            max={7680}
                            step={1}
                            integer
                            prefix="W"
                            suffix="px"
                            disabled={disabled}
                            ariaLabel="监控分辨率宽度"
                            onCommit={(monitorScaleW) => patch({ monitorScaleW })}
                          />
                          <ValidatedNumberInput
                            id="media-monitor-h"
                            value={media.monitorScaleH ?? -1}
                            min={-1}
                            max={4320}
                            step={1}
                            integer
                            prefix="H"
                            suffix="px"
                            disabled={disabled}
                            ariaLabel="监控分辨率高度"
                            onCommit={(monitorScaleH) => patch({ monitorScaleH })}
                          />
                        </div>
                      </Row>
                    )}
                  </>
                )}
              </>
            )}
            {(protocol === "rtsp" || protocol === "rtmp") && (
              <ToggleRow
                label="优化延迟"
                optionKey="no-buffer"
                checked={media.noBuffer !== false}
                defaultValue
                disabled={disabled}
                onChange={(noBuffer) => patch({ noBuffer })}
              />
            )}
            <ToggleRow label="显示控制条" optionKey="show-controls" checked={media.showControls === true} disabled={disabled} onChange={(showControls) => patch({ showControls })} />
            <NumberRow id="media-monitor-wait" label="隐藏后销毁等待时间" optionKey="wait-time" value={media.destroyDelay ?? 20} defaultValue={20} min={0} max={3600} step={1} integer suffix="秒" disabled={disabled} onChange={(destroyDelay) => patch({ destroyDelay })} />
            <ToggleRow label="隐藏时保持视频流" optionKey="keep-stream-when-hidden" checked={media.keepStreamWhenHidden === true} disabled={disabled} onChange={(keepStreamWhenHidden) => patch({ keepStreamWhenHidden })} />
            <NumberRow id="media-monitor-timeout" label="首次加载超时时间" optionKey="load-timeout" value={media.loadTimeout ?? 5} defaultValue={5} min={1} max={120} step={1} integer suffix="秒" disabled={disabled} onChange={(loadTimeout) => patch({ loadTimeout })} />
            <ToggleRow label="静音" optionKey="muted" checked={media.muted !== false} defaultValue disabled={disabled} onChange={(muted) => patch({ muted })} />
            <ToggleRow label="自适应大小" optionKey="auto-size" checked={media.autoSize === true} disabled={disabled} onChange={(autoSize) => patch({ autoSize })} />
          </div>
        </InspectorSection>
      )}

      {/* 播放设置（视频/轮播视频/音频） */}
      {(kind === "video" || kind === "carouselVideo" || kind === "audio") && (
        <InspectorSection
          title="播放设置"
          open={isOpen("play")}
          onOpenChange={(open) => setOpen("play", open)}
          locked={isLocked("play")}
          onToggleLock={() => toggleLock("play")}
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
            {kind === "carouselVideo" ? (
              <>
                <ToggleRow label="自动播放" optionKey="autoplay" checked={media.autoplay !== false} defaultValue disabled={disabled} onChange={(autoplay) => patch({ autoplay })} />
                <SliderNumberRow
                  id="media-cv-volume"
                  label="音量"
                  optionKey="volume"
                  value={media.volume ?? 100}
                  defaultValue={100}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  disabled={disabled}
                  onChange={(volume) => patch({ volume })}
                />
                <ToggleRow label="循环播放" optionKey="loop" checked={media.loop !== false} defaultValue disabled={disabled} onChange={(loop) => patch({ loop })} />
                <SegmentRow
                  label="播放速度"
                  optionKey="speed"
                  value={String(media.playbackRate ?? 1)}
                  defaultValue="1"
                  options={[["2", "2.0x"], ["1.5", "1.5x"], ["1", "1.0x"], ["0.5", "0.5x"]] as const}
                  disabled={disabled}
                  onChange={(rate) => patch({ playbackRate: Number(rate) })}
                />
                <ToggleRow label="静音" optionKey="muted" checked={media.muted !== false} defaultValue disabled={disabled} onChange={(muted) => patch({ muted })} />
                <ToggleRow label="隐藏控制条" optionKey="no-controls" checked={media.hideControls === true} disabled={disabled} onChange={(hideControls) => patch({ hideControls })} />
              </>
            ) : kind === "video" ? (
              <>
                <ToggleRow label="自动播放" optionKey="autoplay" checked={media.autoplay !== false} defaultValue disabled={disabled} onChange={(autoplay) => patch({ autoplay })} />
                <SliderNumberRow
                  id="media-video-volume"
                  label="音量"
                  optionKey="volume"
                  value={media.volume ?? 100}
                  defaultValue={100}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  disabled={disabled}
                  onChange={(volume) => patch({ volume })}
                />
                <ToggleRow label="循环播放" optionKey="loop" checked={media.loop !== false} defaultValue disabled={disabled} onChange={(loop) => patch({ loop })} />
                {media.loop !== false && (
                  <NumberRow id="media-loop-start" label="循环开始时间" optionKey="loop-start-time" value={media.loopStart ?? 0} defaultValue={0} min={0} max={36000} step={0.5} suffix="秒" disabled={disabled} onChange={(loopStart) => patch({ loopStart })} />
                )}
                <SegmentRow
                  label="播放速度"
                  optionKey="speed"
                  value={String(media.playbackRate ?? 1)}
                  defaultValue="1"
                  options={[["2", "2.0x"], ["1.5", "1.5x"], ["1", "1.0x"], ["0.5", "0.5x"]] as const}
                  disabled={disabled}
                  onChange={(rate) => patch({ playbackRate: Number(rate) })}
                />
                <NumberRow
                  id="media-video-custom-speed"
                  label="自定义倍速"
                  optionKey="speed"
                  value={media.playbackRate ?? 1}
                  defaultValue={1}
                  min={0.25}
                  max={4}
                  step={0.25}
                  suffix="x"
                  disabled={disabled}
                  onChange={(playbackRate) => patch({ playbackRate })}
                />
                <ToggleRow label="静音" optionKey="muted" checked={media.muted !== false} defaultValue disabled={disabled} onChange={(muted) => patch({ muted })} />
                <ToggleRow label="隐藏控制栏" optionKey="no-controls" checked={media.hideControls === true} disabled={disabled} onChange={(hideControls) => patch({ hideControls })} />
                <SegmentRow
                  label="播放方式"
                  optionKey="pause-to-continue"
                  value={media.playMode === "restart" ? "restart" : "pauseResume"}
                  defaultValue="pauseResume"
                  options={[["pauseResume", "暂停继续"], ["restart", "从头播放"]] as const}
                  disabled={disabled}
                  onChange={(playMode) => patch({ playMode })}
                />
              </>
            ) : (
              <>
                <ToggleRow label="自动播放" optionKey="autoplay" checked={media.autoplay !== false} defaultValue disabled={disabled} onChange={(autoplay) => patch({ autoplay })} />
                <NumberRow id="media-audio-start" label="开始时间" optionKey="start-time" value={media.startTime ?? 0} defaultValue={0} min={0} max={36000} step={0.5} suffix="秒" disabled={disabled} onChange={(startTime) => patch({ startTime })} />
                <SliderNumberRow
                  id="media-audio-volume"
                  label="音量"
                  optionKey="volume"
                  value={media.volume ?? 100}
                  defaultValue={100}
                  min={0}
                  max={100}
                  step={1}
                  integer
                  disabled={disabled}
                  onChange={(volume) => patch({ volume })}
                />
                <ToggleRow label="循环播放" optionKey="loop" checked={media.loop !== false} defaultValue disabled={disabled} onChange={(loop) => patch({ loop })} />
                <SegmentRow
                  label="播放速度"
                  optionKey="speed"
                  value={String(media.playbackRate ?? 1)}
                  defaultValue="1"
                  options={[["2", "2.0x"], ["1.5", "1.5x"], ["1", "1.0x"], ["0.5", "0.5x"]] as const}
                  disabled={disabled}
                  onChange={(rate) => patch({ playbackRate: Number(rate) })}
                />
                <ToggleRow label="隐藏控制条" optionKey="no-controls" checked={media.hideControls === true} disabled={disabled} onChange={(hideControls) => patch({ hideControls })} />
                <SegmentRow
                  label="播放方式"
                  optionKey="pause-to-continue"
                  value={media.playMode === "restart" ? "restart" : "pauseResume"}
                  defaultValue="pauseResume"
                  options={[["pauseResume", "暂停继续"], ["restart", "从开始播放"]] as const}
                  disabled={disabled}
                  onChange={(playMode) => patch({ playMode })}
                />
              </>
            )}
          </div>
        </InspectorSection>
      )}

      {/* 交互节点设置（仅音频） */}
      {kind === "audio" && (
        <AudioNodeSettingSection
          media={media}
          disabled={disabled}
          open={isOpen("nodeSetting")}
          locked={isLocked("nodeSetting")}
          onOpenChange={(open) => setOpen("nodeSetting", open)}
          onToggleLock={() => toggleLock("nodeSetting")}
          patch={patch}
        />
      )}

      {/* 展示设置（图片/轮播图） */}
      {(kind === "image" || kind === "carousel") && (
        <InspectorSection
          title="展示设置"
          open={isOpen("display")}
          onOpenChange={(open) => setOpen("display", open)}
          locked={isLocked("display")}
          onToggleLock={() => toggleLock("display")}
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
            {kind === "image" ? (
              <>
                <ToggleRow label="播放动画" optionKey="animation-display" checked={media.playAnimation === true} disabled={disabled} onChange={(playAnimation) => patch({ playAnimation })} />
                <SelectRow
                  label="动画类型"
                  optionKey="animation-type"
                  value={media.animType ?? "blink"}
                  defaultValue="blink"
                  options={[
                    { value: "cw", label: "顺时针旋转" },
                    { value: "ccw", label: "逆时针旋转" },
                    { value: "blink", label: "闪烁" },
                    { value: "slide", label: "平移" },
                    { value: "flip", label: "翻转" },
                  ]}
                  disabled={disabled}
                  onChange={(animType) => patch({ animType: animType as MediaState["animType"] })}
                />
                <SelectRow
                  label="缓动方式"
                  optionKey="animation-easing"
                  value={media.easing ?? "none"}
                  defaultValue="none"
                  options={MEDIA_EASING_CHOICES.map(([value, label]) => ({ value, label }))}
                  disabled={disabled}
                  onChange={(easing) => patch({ easing })}
                />
                <NumberRow id="media-anim-delay" label="动画延迟时长" optionKey="animation-delay" value={media.animDelay ?? 1} defaultValue={1} min={0} max={60} step={0.1} suffix="秒" disabled={disabled} onChange={(animDelay) => patch({ animDelay })} />
                <SliderNumberRow
                  id="media-anim-duration"
                  label="单个动画持续时长"
                  optionKey="animation-duration"
                  value={media.animDuration ?? 1}
                  defaultValue={1}
                  min={0.1}
                  max={60}
                  step={0.1}
                  suffix="秒"
                  disabled={disabled}
                  onChange={(animDuration) => patch({ animDuration })}
                />
                <ToggleRow label="循环播放动画" optionKey="animation-loop" checked={media.animLoop === true} disabled={disabled} onChange={(animLoop) => patch({ animLoop })} />
                {media.animLoop === true && (
                  <NumberRow id="media-anim-interval" label="循环间隔" optionKey="animation-interval" value={media.animInterval ?? 0} defaultValue={0} min={0} max={60} step={0.1} suffix="秒" disabled={disabled} onChange={(animInterval) => patch({ animInterval })} />
                )}
              </>
            ) : (
              <>
                <ToggleRow label="播放动画" optionKey="carousel-display" checked={media.playAnimation !== false} defaultValue disabled={disabled} onChange={(playAnimation) => patch({ playAnimation })} />
                <SegmentRow
                  label="动画类型"
                  optionKey="animation-type"
                  value={media.animType === "flip" ? "flip" : "slide"}
                  defaultValue="slide"
                  options={[["slide", "平移"], ["flip", "翻转"]] as const}
                  disabled={disabled}
                  onChange={(animType) => patch({ animType })}
                />
                <ToggleRow label="循环播放" optionKey="carousel-loop" checked={media.animLoop !== false} defaultValue disabled={disabled} onChange={(animLoop) => patch({ animLoop })} />
                <NumberRow id="media-carousel-duration" label="单个轮播后停留时长" optionKey="carousel-duration" value={media.interval ?? 3} defaultValue={3} min={0.1} max={3600} step={0.5} suffix="秒" disabled={disabled} onChange={(interval) => patch({ interval })} />
              </>
            )}
          </div>
        </InspectorSection>
      )}

      {/* 公共尾部 1：大小&位置（流式容器下隐藏） */}
      {!isInsideFluid && (
        <InspectorSection
          title="大小&位置"
          open={isOpen("space")}
          onOpenChange={(open) => setOpen("space", open)}
          locked={isLocked("space")}
          onToggleLock={() => toggleLock("space")}
          onReset={() => {
            const defaultSize = defaultBoardLayerSize(layer)
            onUpdateLayer(layer.id, {
              center: [0, 0, 0],
              rotation: 0,
              rotateX: 0,
              rotateY: 0,
              ...(defaultSize ? { size: defaultSize } : {}),
            })
          }}
        >
          <div className="panel-body px-2.5 py-1.5">
            <Row label="组件大小" disabled={disabled} roleDescriptor={makeRole("size", { valueKind: "string", currentValue: `${widthPx},${heightPx}` })}>
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <ValidatedNumberInput
                  id="media-size-w"
                  value={widthPx}
                  min={1}
                  max={3840}
                  step={1}
                  integer
                  prefix="W"
                  suffix="px"
                  disabled={disabled}
                  ariaLabel="组件宽度"
                  className="min-w-0 flex-1 [&>[data-slot=input-group-addon]]:px-0.5 [&>[data-slot=input-group-addon]]:text-[10px] [&>input]:px-0.5 [&>input]:text-[11px]"
                  onCommit={(px) => {
                    const size: Vector = [...layer.size]
                    const ratio = size[0] > 0 ? size[2] / size[0] : 1
                    size[0] = Math.max(0.01, px / boardPixelsPerUnit)
                    if (lockAspectRatio) size[2] = Math.max(0.01, size[0] * ratio)
                    onUpdateLayer(layer.id, { size })
                  }}
                />
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={lockAspectRatio ? "解锁宽高比" : "锁定宽高比"}
                  aria-pressed={lockAspectRatio}
                  title={lockAspectRatio ? "解锁宽高比" : "锁定宽高比"}
                  onClick={() => setLockAspectRatio((prev) => !prev)}
                  className={`flex size-5 shrink-0 items-center justify-center rounded-[2px] border text-muted-foreground transition-colors ${
                    lockAspectRatio ? "border-primary bg-primary/10 text-primary" : "border-input hover:text-foreground"
                  } ${disabledCls}`}
                >
                  {lockAspectRatio ? <Lock className="size-3" /> : <Unlock className="size-3" />}
                </button>
                <ValidatedNumberInput
                  id="media-size-h"
                  value={heightPx}
                  min={1}
                  max={2160}
                  step={1}
                  integer
                  prefix="H"
                  suffix="px"
                  disabled={disabled}
                  ariaLabel="组件高度"
                  className="min-w-0 flex-1 [&>[data-slot=input-group-addon]]:px-0.5 [&>[data-slot=input-group-addon]]:text-[10px] [&>input]:px-0.5 [&>input]:text-[11px]"
                  onCommit={(px) => {
                    const size: Vector = [...layer.size]
                    const ratio = size[2] > 0 ? size[0] / size[2] : 1
                    size[2] = Math.max(0.01, px / boardPixelsPerUnit)
                    if (lockAspectRatio) size[0] = Math.max(0.01, size[2] * ratio)
                    onUpdateLayer(layer.id, { size })
                  }}
                />
              </div>
            </Row>
            <Row label="组件位置" disabled={disabled} roleDescriptor={makeRole("position", { valueKind: "string", currentValue: `${Math.round(layer.center[0] * boardPixelsPerUnit)},${Math.round(layer.center[2] * boardPixelsPerUnit)}` })}>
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
            <Row label="组件旋转" disabled={disabled} roleDescriptor={makeRole("rotate", { valueKind: "string", currentValue: `${layer.rotateX ?? 0},${layer.rotateY ?? 0},${layer.rotation ?? 0}` })}>
              <div className="grid min-w-0 flex-1 grid-cols-3 gap-1">
                <ValidatedNumberInput
                  id="media-rotation-x"
                  value={Math.round((layer.rotateX ?? 0) * 10) / 10}
                  min={-360}
                  max={360}
                  step={1}
                  prefix="X"
                  suffix="°"
                  disabled={disabled}
                  ariaLabel="组件旋转 X"
                  onCommit={(rotateX) => onUpdateLayer(layer.id, { rotateX })}
                />
                <ValidatedNumberInput
                  id="media-rotation-y"
                  value={Math.round((layer.rotateY ?? 0) * 10) / 10}
                  min={-360}
                  max={360}
                  step={1}
                  prefix="Y"
                  suffix="°"
                  disabled={disabled}
                  ariaLabel="组件旋转 Y"
                  onCommit={(rotateY) => onUpdateLayer(layer.id, { rotateY })}
                />
                <ValidatedNumberInput
                  id="media-rotation-z"
                  value={Math.round((layer.rotation ?? 0) * 10) / 10}
                  min={-360}
                  max={360}
                  step={1}
                  prefix="Z"
                  suffix="°"
                  disabled={disabled}
                  ariaLabel="组件旋转 Z"
                  onCommit={(rotation) => onUpdateLayer(layer.id, { rotation })}
                />
              </div>
            </Row>
          </div>
        </InspectorSection>
      )}

      {/* 公共尾部 2：响应式布局 */}
      {!isInsideFluid && (
        <InspectorSection
          title="响应式布局"
          open={isOpen("responsive")}
          onOpenChange={(open) => setOpen("responsive", open)}
          locked={isLocked("responsive")}
          onToggleLock={() => toggleLock("responsive")}
          onReset={() => patch({ responsiveX: "left", responsiveY: "top" })}
        >
          <div className="panel-body px-2.5 py-1.5">
            <SelectRow
              label="横向布局"
              optionKey="responsive-x"
              value={normalizeResponsiveX(media.responsiveX)}
              defaultValue="left"
              options={SHANHAIBI_RESPONSIVE_X_SELECT_OPTIONS}
              disabled={disabled}
              onChange={(responsiveX) => patch({ responsiveX: responsiveX as MediaState["responsiveX"] })}
            />
            <SelectRow
              label="纵向布局"
              optionKey="responsive-y"
              value={normalizeResponsiveY(media.responsiveY)}
              defaultValue="top"
              options={SHANHAIBI_RESPONSIVE_Y_SELECT_OPTIONS}
              disabled={disabled}
              onChange={(responsiveY) => patch({ responsiveY: responsiveY as MediaState["responsiveY"] })}
            />
            <ResponsiveConstraintsPreview
              modeX={media.responsiveX}
              modeY={media.responsiveY}
            />
          </div>
        </InspectorSection>
      )}

      {/* 公共尾部 3：边框设置 */}
      <InspectorSection
        title="边框设置"
        open={isOpen("border")}
        onOpenChange={(open) => setOpen("border", open)}
        locked={isLocked("border")}
        onToggleLock={() => toggleLock("border")}
        switchControl={{
          checked: showBorder,
          disabled,
          ariaLabel: "边框设置",
          onCheckedChange: (checked) => {
            onUpdateLayer(layer.id, {
              ...(checked && !(layer.borderWidth && layer.borderWidth > 0) ? { borderWidth: 1 } : {}),
              media: { ...media, showBorder: checked },
            })
          },
        }}
        onReset={() =>
          onUpdateLayer(layer.id, {
            borderColor: null,
            borderWidth: 1,
            borderRadius: 0,
            media: { ...media, showBorder: false, borderStyle: "solid" },
          })
        }
      >
        <div className="panel-body px-2.5 py-1.5" data-disabled={disabled || !showBorder || undefined}>
          <ColorPickerRow
            id="media-border-color"
            label="边框颜色"
            value={layer.borderColor}
            fallbackHex="#2e3a4b"
            disabled={disabled || !showBorder}
            canReset={Boolean(layer.borderColor)}
            roleDescriptor={makeRole("border-color", { valueKind: "color", currentValue: layer.borderColor ?? "#2e3a4b", defaultValue: "#2e3a4b" })}
            onChange={(borderColor) =>
              onUpdateLayer(layer.id, {
                borderColor,
                borderWidth: layer.borderWidth && layer.borderWidth > 0 ? layer.borderWidth : 1,
                media: { ...media, showBorder: true },
              })
            }
            onReset={() => onUpdateLayer(layer.id, { borderColor: null })}
          />
          <NumberRow
            id="media-border-width"
            label="边框宽度"
            optionKey="border-width"
            value={layer.borderWidth && layer.borderWidth > 0 ? layer.borderWidth : 1}
            defaultValue={1}
            min={0}
            max={24}
            step={0.5}
            suffix="px"
            disabled={disabled || !showBorder}
            onChange={(borderWidth) => onUpdateLayer(layer.id, { borderWidth })}
          />
          <NumberRow
            id="media-border-radius"
            label="圆角半径"
            optionKey="border-radius"
            value={layer.borderRadius ?? 0}
            defaultValue={0}
            min={0}
            max={200}
            step={1}
            integer
            suffix="px"
            disabled={disabled || !showBorder}
            onChange={(borderRadius) => onUpdateLayer(layer.id, { borderRadius })}
          />
          <SegmentRow
            label="边框样式"
            optionKey="border-style"
            value={media.borderStyle ?? "solid"}
            defaultValue="solid"
            options={[["solid", "实线"], ["dashed", "虚线"], ["dotted", "点状线"], ["none", "无边框"]] as const}
            disabled={disabled || !showBorder}
            onChange={(borderStyle) => patch({ borderStyle })}
          />
        </div>
      </InspectorSection>

      {/* 公共尾部 4：背景设置 */}
      <InspectorSection
        title="背景设置"
        open={isOpen("background")}
        onOpenChange={(open) => setOpen("background", open)}
        locked={isLocked("background")}
        onToggleLock={() => toggleLock("background")}
        switchControl={{
          checked: showBackground,
          disabled,
          ariaLabel: "背景设置",
          onCheckedChange: (checked) => patch({ showBackground: checked }),
        }}
        onReset={() =>
          onUpdateLayer(layer.id, {
            panelBackground: null,
            media: {
              ...media,
              showBackground: false,
              backgroundSrc: undefined,
              backgroundFit: "tile",
              useNinePatch: false,
              ninePatch: [10, 10, 10, 10],
              backgroundBlur: 0,
            },
          })
        }
      >
        <div className="panel-body px-2.5 py-1.5" data-disabled={disabled || !showBackground || undefined}>
          <ColorPickerRow
            id="media-panel-bg"
            label="背景颜色"
            value={layer.panelBackground}
            fallbackHex="#141923"
            disabled={disabled || !showBackground}
            canReset={Boolean(layer.panelBackground)}
            roleDescriptor={makeRole("background-color", { valueKind: "color", currentValue: layer.panelBackground ?? "#141923", defaultValue: "#141923" })}
            onChange={(panelBackground) => onUpdateLayer(layer.id, { panelBackground, media: { ...media, showBackground: true } })}
            onReset={() => onUpdateLayer(layer.id, { panelBackground: null })}
          />
          <MediaFilePicker
            label="背景图/视频"
            optionKey="background-image"
            value={media.backgroundSrc ?? ""}
            acceptKind="bg"
            disabled={disabled || !showBackground}
            projectAssets={projectAssets}
            onChange={(backgroundSrc) => patch({ backgroundSrc, ...(backgroundSrc ? { showBackground: true } : {}) })}
          />
          <SegmentRow
            label="填充方式"
            optionKey="background-fill-type"
            value={bgFit}
            defaultValue="tile"
            options={[["stretch", "拉伸"], ["tile", "平铺"], ["none", "不填充"]] as const}
            disabled={disabled || !showBackground}
            onChange={(backgroundFit) => patch({ backgroundFit })}
          />
          {bgFit === "stretch" && (
            <>
              <ToggleRow
                label="是否使用点九"
                optionKey="use-nine-patch"
                checked={media.useNinePatch === true}
                disabled={disabled || !showBackground}
                onChange={(useNinePatch) => patch({ useNinePatch })}
              />
              {media.useNinePatch === true && (
                <Row
                  label="点九设置"
                  disabled={disabled || !showBackground}
                  roleDescriptor={makeRole("nine-patch-rect", { valueKind: "string", currentValue: ninePatch.join(",") })}
                  onReset={() => patch({ ninePatch: [10, 10, 10, 10] })}
                >
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="grid grid-cols-2 gap-1">
                      {(["上", "右", "下", "左"] as const).map((edge, idx) => (
                        <ValidatedNumberInput
                          key={edge}
                          id={`media-nine-patch-${idx}`}
                          value={ninePatch[idx] ?? 10}
                          min={0}
                          max={4096}
                          step={1}
                          integer
                          prefix={edge}
                          suffix="px"
                          disabled={disabled || !showBackground}
                          ariaLabel={`点九${edge}边距`}
                          onCommit={(val) => {
                            const next: [number, number, number, number] = [...ninePatch] as [number, number, number, number]
                            next[idx] = val
                            patch({ ninePatch: next })
                          }}
                        />
                      ))}
                    </div>
                  </div>
                </Row>
              )}
            </>
          )}
          <NumberRow
            id="media-background-blur"
            label="背景模糊"
            optionKey="background-blur"
            value={media.backgroundBlur ?? 0}
            defaultValue={0}
            min={0}
            max={40}
            step={1}
            integer
            suffix="px"
            disabled={disabled || !showBackground}
            onChange={(backgroundBlur) => patch({ backgroundBlur })}
          />
        </div>
      </InspectorSection>

      {/* 公共尾部 5：组件封面 */}
      <InspectorSection
        title="组件封面"
        tooltip={SHANHAIBI_TOOLTIPS.widgetCover}
        open={isOpen("cover")}
        onOpenChange={(open) => setOpen("cover", open)}
        locked={isLocked("cover")}
        onToggleLock={() => toggleLock("cover")}
        onReset={() => patch({ coverDataUrl: "" })}
      >
        <div className="panel-body px-2.5 py-1.5">
          <Row label="截图" tooltip={SHANHAIBI_TOOLTIPS.widgetCover} disabled={disabled}>
            <div className="flex min-w-0 flex-1 items-center gap-1.5">
              {media.coverDataUrl ? (
                <div className="flex h-8 w-12 shrink-0 items-center justify-center overflow-hidden rounded-[2px] border border-border bg-card">
                  {/* eslint-disable-next-line jsx/no-img-element */}
                  <img src={media.coverDataUrl} alt={`${layer.name} 组件封面`} className="size-full object-contain" />
                </div>
              ) : (
                <div className="flex h-8 w-12 shrink-0 items-center justify-center rounded-[2px] border border-dashed border-input text-[10px] text-muted-foreground">
                  无封面
                </div>
              )}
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
          </Row>
        </div>
      </InspectorSection>
    </div>
  )
}
