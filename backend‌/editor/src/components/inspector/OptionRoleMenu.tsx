import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react"
import { Check, Copy, HelpCircle, Plus, X } from "lucide-react"
import { ShanhaibiWarningCircleIcon } from "@/components/BoardIcons"
import { ColorPickerPopover } from "@/components/inspector/ColorPickerPopover"
import { formatF32DisplayValue } from "@/components/inspector/primitives"
import {
  SHANHAIBI_OPTION_MENU_CONTENT_CLASS,
  SHANHAIBI_OPTION_MENU_ITEM_CLASS,
  SHANHAIBI_ROW_BTN_MENU_CLASS,
  ShanhaibiMoreVerticalDotsIcon,
  ShanhaibiResetRollbackIcon,
} from "@/components/inspector/optionMenuPrimitives"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import type { DataConditionDef, DataSourceDef } from "@/lib/api"
import type {
  OptionAnimationItem,
  OptionConditionBranch,
  OptionConditionStyleEntry,
  OptionDiyDataSourceEntry,
  OptionRelatedFieldEntry,
  OptionRoleMetaMap,
  OptionValueKind,
} from "@/lib/editorTypes"
import { cn } from "@/lib/utils"

// ============================================================================
// 1. Official Shanhaibi 1:1 SVG Icons for `.btn-menu` & `OptionRoleMenu`
// ============================================================================

export {
  ShanhaibiMoreVerticalDotsIcon,
  ShanhaibiResetRollbackIcon,
}

type IconProps = { className?: string }

/** 1. 条件样式漏斗图标 (`viewBox="0 0 24 24"`) */
export function ShanhaibiConditionFunnelIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-4 shrink-0", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M14 20.5h-4a.76.76 0 0 1-.75-.75V12L3.9 4.69a.73.73 0 0 1-.07-.78a.76.76 0 0 1 .67-.41h15a.76.76 0 0 1 .67.41a.73.73 0 0 1-.07.78L14.75 12v7.75a.76.76 0 0 1-.75.75ZM10.75 19h2.5v-7.25a.71.71 0 0 1 .15-.44L18 5H6l4.62 6.31a.71.71 0 0 1 .15.44Z"
      />
    </svg>
  )
}

/** 2. 调用代码示例图标 (`<>`, `viewBox="0 0 24 24"`) */
export function ShanhaibiSampleCodeIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-4 shrink-0", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M9.53 6.47a.75.75 0 0 0-1.06 0l-5 5a.75.75 0 0 0 0 1.06l5 5a.75.75 0 0 0 1.06 0a.75.75 0 0 0 0-1.06L5.06 12l4.47-4.47a.75.75 0 0 0 0-1.06Zm11 5l-5-5a.75.75 0 0 0-1.06 1.06L18.94 12l-4.47 4.47a.75.75 0 0 0 0 1.06a.75.75 0 0 0 1.06 0l5-5a.75.75 0 0 0 0-1.06Z"
      />
    </svg>
  )
}

/** 3. 属性动画多环渐变图标 (`material-symbols-animation`, `viewBox="0 0 24 24"`) */
export function ShanhaibiPropertyAnimIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-4 shrink-0", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M9 22q-1.45 0-2.725-.55t-2.225-1.5q-.95-.95-1.5-2.225T2 15q0-2.025 1.05-3.7T5.8 8.75q.5-.975 1.238-1.713T8.75 5.8q.825-1.7 2.525-2.75T15 2q1.45 0 2.725.55t2.225 1.5q.95.95 1.5 2.225T22 9q0 2.125-1.05 3.75t-2.75 2.5q-.5.975-1.237 1.713T15.25 18.2q-.875 1.7-2.55 2.75T9 22Zm0-2q.825 0 1.588-.25T12 19q-1.45 0-2.725-.55t-2.225-1.5q-.95-.95-1.5-2.225T5 12q-.5.65-.75 1.413T4 15q0 1.05.4 1.95t1.075 1.575Q6.15 19.2 7.05 19.6T9 20Zm3-3q.825 0 1.613-.25T15.05 16q-1.475 0-2.75-.562t-2.225-1.513q-.95-.95-1.512-2.225T8 8.95q-.5.65-.75 1.438T7 12q0 1.05.388 1.95t1.087 1.575q.675.7 1.575 1.087T12 17Zm3-3q.45 0 .863-.075t.837-.225q.55-1.5.163-2.887t-1.338-2.338q-.95-.95-2.337-1.338T10.3 7.3q-.15.425-.225.838T10 9q0 1.05.388 1.95t1.087 1.575q.675.7 1.575 1.088T15 14Zm4-1.95q.5-.65.75-1.437T20 9q0-1.05-.387-1.95t-1.088-1.575q-.675-.7-1.575-1.087T15 4q-.875 0-1.638.25T11.95 5q1.475 0 2.75.563t2.225 1.512q.95.95 1.513 2.225T19 12.05Z"
      />
    </svg>
  )
}

/** 4a. 生成属性数据源图标 (`ven-icon-generate-property-connection`, `viewBox="0 0 32 32"`) */
export function ShanhaibiGenPropDataSourceIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-4 shrink-0", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M20.1015 3.62639C20.492 3.23586 21.1252 3.23587 21.5157 3.62639L23.9906 6.10127C24.3811 6.49179 24.3811 7.12494 23.9906 7.51547L21.5157 9.99037C21.1252 10.3809 20.492 10.3809 20.1015 9.99039C19.711 9.59987 19.711 8.9667 20.1015 8.57617L21.0111 7.6665H7.25C6.83579 7.6665 6.5 8.00229 6.5 8.4165V24.7498C6.5 25.1641 6.83578 25.4998 7.25 25.4998H24.75C25.1642 25.4998 25.5 25.1641 25.5 24.7498V16.5832V12.4998C25.5 11.9476 25.9477 11.4998 26.5 11.4998C27.0523 11.4998 27.5 11.9476 27.5 12.4998V16.5832V24.7498C27.5 26.2686 26.2688 27.4998 24.75 27.4998H7.25C5.73123 27.4998 4.5 26.2687 4.5 24.7498V8.4165C4.5 6.89772 5.73122 5.6665 7.25 5.6665H20.7274L20.1015 5.0406C19.711 4.65007 19.711 4.01691 20.1015 3.62639ZM17 11.9165C17 11.3642 16.5523 10.9165 16 10.9165C15.4477 10.9165 15 11.3642 15 11.9165V21.8332C15 22.3855 15.4477 22.8332 16 22.8332C16.5523 22.8332 17 22.3855 17 21.8332V11.9165ZM20.668 15C21.2203 15 21.668 15.4477 21.668 16V21.8333C21.668 22.3856 21.2203 22.8333 20.668 22.8333C20.1157 22.8333 19.668 22.3856 19.668 21.8333V16C19.668 15.4477 20.1157 15 20.668 15ZM12.332 16C12.332 15.4477 11.8843 15 11.332 15C10.7797 15 10.332 15.4477 10.332 16V21.8333C10.332 22.3856 10.7797 22.8333 11.332 22.8333C11.8843 22.8333 12.332 22.3856 12.332 21.8333V16Z"
      />
    </svg>
  )
}

/** 4b. 移除属性数据源图标 (`ven-icon-remove-property-connection`, `viewBox="0 0 32 32"`) */
export function ShanhaibiRemovePropDataSourceIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-4 shrink-0", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M7.83464 3.3335C6.54597 3.3335 5.5013 4.37817 5.5013 5.66683V26.3335C5.5013 27.6222 6.54597 28.6668 7.83464 28.6668H24.168C25.4566 28.6668 26.5013 27.6222 26.5013 26.3335V10.081L20.4203 3.99998C19.9827 3.56239 19.3892 3.3335 18.7704 3.3335H7.83464ZM7.66797 5.50016H18.5013V10.1668C18.5013 10.7191 18.949 11.1668 19.5013 11.1668H24.3346V26.5002H7.66797V5.50016ZM11.918 17.3335C11.3657 17.3335 10.918 17.7812 10.918 18.3335C10.918 18.8858 11.3657 19.3335 11.918 19.3335H20.0846C20.6369 19.3335 21.0846 18.8858 21.0846 18.3335C21.0846 17.7812 20.6369 17.3335 20.0846 17.3335H11.918Z"
      />
    </svg>
  )
}

/** 5. 生成/移除数据字段数据库圆柱图标 (`prime-database`, `viewBox="0 0 24 24"`) */
export function ShanhaibiGenDataFieldIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" className={cn("size-4 shrink-0", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M19.48 4.54A19.17 19.17 0 0 0 12 2.75a19.17 19.17 0 0 0-7.48 1.79a1.74 1.74 0 0 0-1 1.59v11.74a1.74 1.74 0 0 0 1 1.59A19.17 19.17 0 0 0 12 21.25a19.17 19.17 0 0 0 7.48-1.79a1.74 1.74 0 0 0 1-1.59V6.13a1.74 1.74 0 0 0-1-1.59Zm-.48 8a17.76 17.76 0 0 1-7 1.72a17.76 17.76 0 0 1-7-1.72V8.68a18.64 18.64 0 0 0 7 1.57a18.64 18.64 0 0 0 7-1.57ZM5.15 5.9A17.56 17.56 0 0 1 12 4.25a17.67 17.67 0 0 1 6.86 1.65a.26.26 0 0 1 .14.23V7a17.76 17.76 0 0 1-7 1.72A17.76 17.76 0 0 1 5 7v-.9a.25.25 0 0 1 .15-.2Zm13.7 12.2A17.56 17.56 0 0 1 12 19.75a17.67 17.67 0 0 1-6.86-1.65a.26.26 0 0 1-.14-.23v-3.69a18.64 18.64 0 0 0 7 1.57a18.64 18.64 0 0 0 7-1.57v3.69a.25.25 0 0 1-.15.23Z"
      />
    </svg>
  )
}

/** 条件样式弹窗内「打开数据条件弹窗」漏斗+号图标 */
export function ShanhaibiFunnelPlusIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 24 24" fill="none" className={cn("size-3.5 shrink-0", className)} aria-hidden="true">
      <path
        d="M4 5h14l-5.5 6.5V18l-3 1.5v-8L4 5Z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M18 14v5M15.5 16.5h5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

/** 山海鲸成功绿色圆标 (`ElMessage.success`) */
export function ShanhaibiSuccessCircleIcon({ className }: IconProps) {
  return (
    <svg viewBox="0 0 1024 1024" className={cn("size-4 shrink-0 text-[#67c23a]", className)} aria-hidden="true">
      <path
        fill="currentColor"
        d="M512 64a448 448 0 1 1 0 896 448 448 0 0 1 0-896zm-55.808 536.384-99.52-99.584a38.4 38.4 0 1 0-54.336 54.336l126.72 126.72a38.272 38.272 0 0 0 54.336 0l262.4-262.464a38.4 38.4 0 1 0-54.272-54.336L456.192 600.384z"
      />
    </svg>
  )
}

// ============================================================================
// 2. Pure Testable Helpers (Sample Code Generator, Property DataSource, Tween)
// ============================================================================

function formatLuaLiteral(value: unknown, depth = 0): string {
  if (value === null || value === undefined) return "nil"
  if (typeof value === "boolean") return value ? "true" : "false"
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : "0"
  if (typeof value === "string") return JSON.stringify(value)
  if (depth >= 6) return "{}"
  if (Array.isArray(value)) {
    return `{ ${value.map((item) => formatLuaLiteral(item, depth + 1)).join(", ")} }`
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 0) return "{}"
    return `{ ${entries
      .map(([k, v]) => `[${JSON.stringify(k)}] = ${formatLuaLiteral(v, depth + 1)}`)
      .join(", ")} }`
  }
  return "nil"
}

export function buildLuaSampleCodeSnippets(
  optionPaths: readonly string[],
  optionValue: unknown,
  elementUids: readonly string[],
): {
  getOptionCode: string
  setOptionCode: string
  postMessageCode: string
} {
  const pathsLua = formatLuaLiteral(optionPaths)
  const valLua = formatLuaLiteral(optionValue ?? null)
  const uidHint = elementUids.length > 0 ? elementUids.join(", ") : "board"

  const getOptionCode = `local value = self.element:get_option(\n    ${pathsLua}\n)`
  const setOptionCode = `self.element:set_option(\n    ${pathsLua},\n    ${valLua}\n)`
  const postMessageCode =
    `-- 目标组件 UID: ${uidHint}\n` +
    `local current = self.element:get_option(${pathsLua})\n` +
    `self.element:add_event_listener("option-changed", function(ev)\n` +
    `    if Paths.equals(ev.path, ${pathsLua}) then\n` +
    `        console.log("设置项已更新", current, "->", ev.value)\n` +
    `        current = ev.value\n` +
    `    end\n` +
    `end)`

  return { getOptionCode, setOptionCode, postMessageCode }
}

export function buildPropertyDataSourceRow(
  currentValue: unknown,
  vectorFieldNames?: readonly string[],
): Record<string, string | number | boolean> {
  if (Array.isArray(currentValue)) {
    const names =
      vectorFieldNames && vectorFieldNames.length >= currentValue.length
        ? vectorFieldNames
        : currentValue.length === 2
          ? ["width", "height"]
          : currentValue.length === 3
            ? ["x", "y", "z"]
            : ["top", "right", "bottom", "left"]
    const row: Record<string, string | number | boolean> = {}
    currentValue.forEach((v, idx) => {
      const key = names[idx] ?? `v${idx}`
      row[key] = typeof v === "number" || typeof v === "boolean" || typeof v === "string" ? v : String(v ?? "")
    })
    return row
  }
  if (typeof currentValue === "number" || typeof currentValue === "boolean" || typeof currentValue === "string") {
    return { value: currentValue }
  }
  return { value: currentValue == null ? "" : JSON.stringify(currentValue) }
}

export function buildPropertyDataSourceDef(params: {
  dataSourceId: string
  ownerName: string
  label: string
  currentValue: unknown
  vectorFieldNames?: readonly string[]
}): DataSourceDef {
  const dsName = `${params.ownerName}-${params.label}`
  const row = buildPropertyDataSourceRow(params.currentValue, params.vectorFieldNames)
  const columns = Object.keys(row)
  const sampleJson = JSON.stringify([row], null, 2)
  return {
    id: params.dataSourceId,
    name: dsName,
    type: "json",
    connectorType: "json",
    endpoint: `builtin://property/${encodeURIComponent(params.dataSourceId)}`,
    refreshSec: 0,
    sampleJson,
    updatedAt: new Date().toLocaleTimeString(),
    tables: [
      {
        id: "default",
        name: dsName,
        columns,
        rows: [row],
      },
    ],
  }
}

export function interpolateOptionAnimationValue(
  startVal: unknown,
  endVal: unknown,
  t: number,
): unknown {
  const clamped = Math.max(0, Math.min(1, t))
  if (Array.isArray(startVal) && Array.isArray(endVal) && startVal.length === endVal.length) {
    return startVal.map((s, idx) => {
      const a = Number(s)
      const b = Number(endVal[idx])
      if (!Number.isFinite(a) || !Number.isFinite(b)) return endVal[idx]
      return Math.round((a + (b - a) * clamped) * 100) / 100
    })
  }
  const a = Number(startVal)
  const b = Number(endVal)
  if (Number.isFinite(a) && Number.isFinite(b)) {
    return Math.round((a + (b - a) * clamped) * 100) / 100
  }
  return clamped < 0.5 ? startVal : endVal
}

// ============================================================================
// 3. Option Descriptor & Context Architecture
// ============================================================================

export type OptionSelectChoice = {
  value: string
  label: string
}

export type OptionRoleDescriptor = {
  optionKey: string
  optionPaths?: readonly string[]
  label: string
  valueKind?: OptionValueKind
  currentValue?: unknown
  defaultValue?: unknown
  selectOptions?: readonly OptionSelectChoice[]
  vectorLabels?: readonly string[]
  vectorFieldNames?: readonly string[]
  unitSuffix?: string
  onApplyValue?: (nextValue: unknown) => void
  onReset?: () => void
}

type ActivePopoverState =
  | { kind: "condition"; descriptor: OptionRoleDescriptor; anchorTop: number; rightOffsetPx: number }
  | { kind: "sampleCode"; descriptor: OptionRoleDescriptor; anchorTop: number; rightOffsetPx: number }
  | { kind: "animation"; descriptor: OptionRoleDescriptor; anchorTop: number; rightOffsetPx: number }
  | null

type OptionToastState = {
  tone: "success" | "warning"
  message: string
} | null

type OptionRoleContextValue = {
  inStyleTab: boolean
  entityId: string
  entityName: string
  elementUids: readonly string[]
  meta: OptionRoleMetaMap
  dataSources: readonly DataSourceDef[]
  dataConditions: readonly DataConditionDef[]
  activePopoverKey: string | null
  openConditionPopover: (descriptor: OptionRoleDescriptor, anchorTop: number) => void
  openSampleCodePopover: (descriptor: OptionRoleDescriptor, anchorTop: number) => void
  openAnimationPopover: (descriptor: OptionRoleDescriptor, anchorTop: number) => void
  toggleDiyDataSource: (descriptor: OptionRoleDescriptor) => void
  toggleRelatedField: (descriptor: OptionRoleDescriptor) => void
  resetOptionWithMeta: (descriptor: OptionRoleDescriptor) => void
  navigateToDataTab: () => void
  showToast: (tone: "success" | "warning", message: string) => void
}

const OptionRoleContext = createContext<OptionRoleContextValue | null>(null)

export function useOptionRoleContext(): OptionRoleContextValue | null {
  return useContext(OptionRoleContext)
}

export function slugifyOptionKey(label: string): string {
  const cleaned = label.trim().replace(/\s+/g, "-")
  return cleaned || "option"
}

function makeShortId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
}

export function OptionRoleProvider({
  inStyleTab,
  entityId,
  entityName,
  elementUids,
  meta,
  onUpdateMeta,
  dataSources,
  onDataSourcesChange,
  dataConditions,
  onOpenDataConditionsModal,
  onNavigateToDataTab,
  asideRef,
  children,
}: {
  inStyleTab: boolean
  entityId: string
  entityName: string
  elementUids: readonly string[]
  meta: OptionRoleMetaMap
  onUpdateMeta: (updater: (prev: OptionRoleMetaMap) => OptionRoleMetaMap) => void
  dataSources: readonly DataSourceDef[]
  onDataSourcesChange?: (next: DataSourceDef[]) => void
  dataConditions: readonly DataConditionDef[]
  onOpenDataConditionsModal?: () => void
  onNavigateToDataTab: () => void
  asideRef: RefObject<HTMLElement | null>
  children: ReactNode
}) {
  const [activePopover, setActivePopover] = useState<ActivePopoverState>(null)
  const [toast, setToast] = useState<OptionToastState>(null)
  const toastTimerRef = useRef<number | null>(null)
  const animFrameRef = useRef<number | null>(null)

  const showToast = useCallback((tone: "success" | "warning", message: string) => {
    setToast({ tone, message })
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current)
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null)
      toastTimerRef.current = null
    }, 2400)
  }, [])

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current)
      if (animFrameRef.current !== null) window.cancelAnimationFrame(animFrameRef.current)
    }
  }, [])

  // Close open popover when switching target board/layer entity
  const [prevEntityId, setPrevEntityId] = useState(entityId)
  if (prevEntityId !== entityId) {
    setPrevEntityId(entityId)
    if (activePopover !== null) {
      setActivePopover(null)
    }
  }

  const toggleDiyDataSource = useCallback(
    (descriptor: OptionRoleDescriptor) => {
      const existing = meta.diyConnections?.[descriptor.optionKey]
      if (existing) {
        onUpdateMeta((prev) => {
          const nextDiy = { ...prev.diyConnections }
          delete nextDiy[descriptor.optionKey]
          return { ...prev, diyConnections: nextDiy }
        })
        if (onDataSourcesChange) {
          onDataSourcesChange(dataSources.filter((ds) => ds.id !== existing.dataSourceId))
        }
        showToast("success", "移除成功")
        return
      }

      const dataSourceId = `prop-ds-${entityId}-${descriptor.optionKey}`
      const createdDs = buildPropertyDataSourceDef({
        dataSourceId,
        ownerName: entityName,
        label: descriptor.label,
        currentValue: descriptor.currentValue,
        vectorFieldNames: descriptor.vectorFieldNames,
      })
      const entry: OptionDiyDataSourceEntry = {
        dataSourceId,
        name: createdDs.name,
        label: descriptor.label,
      }
      onUpdateMeta((prev) => ({
        ...prev,
        diyConnections: {
          ...prev.diyConnections,
          [descriptor.optionKey]: entry,
        },
      }))
      if (onDataSourcesChange) {
        const filtered = dataSources.filter((ds) => ds.id !== dataSourceId)
        onDataSourcesChange([...filtered, createdDs])
      }
      showToast("success", "生成成功")
    },
    [dataSources, entityId, entityName, meta.diyConnections, onDataSourcesChange, onUpdateMeta, showToast],
  )

  const toggleRelatedField = useCallback(
    (descriptor: OptionRoleDescriptor) => {
      const existing = meta.relatedFields?.[descriptor.optionKey]
      if (existing) {
        if (existing.originalStaticValue !== undefined) {
          descriptor.onApplyValue?.(existing.originalStaticValue)
        }
        onUpdateMeta((prev) => {
          const nextRelated = { ...prev.relatedFields }
          delete nextRelated[descriptor.optionKey]
          return { ...prev, relatedFields: nextRelated }
        })
        showToast("success", "移除成功")
        return
      }

      const entry: OptionRelatedFieldEntry = {
        key: descriptor.optionKey,
        label: descriptor.label,
        ...(descriptor.currentValue !== undefined
          ? { originalStaticValue: structuredClone(descriptor.currentValue) }
          : {}),
      }
      onUpdateMeta((prev) => ({
        ...prev,
        relatedFields: {
          ...prev.relatedFields,
          [descriptor.optionKey]: entry,
        },
      }))
      showToast("success", "生成成功")
    },
    [meta.relatedFields, onUpdateMeta, showToast],
  )

  const resetOptionWithMeta = useCallback(
    (descriptor: OptionRoleDescriptor) => {
      const key = descriptor.optionKey
      if (
        meta.relatedFields?.[key]
        || meta.conditionStyles?.[key]
        || meta.propertyAnimations?.[key]
        || meta.diyConnections?.[key]
      ) {
        onUpdateMeta((prev) => {
          const nextRelated = prev.relatedFields ? { ...prev.relatedFields } : undefined
          const nextCond = prev.conditionStyles ? { ...prev.conditionStyles } : undefined
          const nextAnim = prev.propertyAnimations ? { ...prev.propertyAnimations } : undefined
          const nextDiy = prev.diyConnections ? { ...prev.diyConnections } : undefined
          if (nextRelated) delete nextRelated[key]
          if (nextCond) delete nextCond[key]
          if (nextAnim) delete nextAnim[key]
          if (nextDiy) delete nextDiy[key]
          return {
            ...prev,
            ...(nextRelated ? { relatedFields: nextRelated } : {}),
            ...(nextCond ? { conditionStyles: nextCond } : {}),
            ...(nextAnim ? { propertyAnimations: nextAnim } : {}),
            ...(nextDiy ? { diyConnections: nextDiy } : {}),
          }
        })
      }
      descriptor.onReset?.()
    },
    [meta.conditionStyles, meta.diyConnections, meta.propertyAnimations, meta.relatedFields, onUpdateMeta],
  )

  const startAutoplayTween = useCallback((descriptor: OptionRoleDescriptor, anim: OptionAnimationItem) => {
    if (!descriptor.onApplyValue) return
    if (animFrameRef.current !== null) {
      window.cancelAnimationFrame(animFrameRef.current)
      animFrameRef.current = null
    }
    const durationMs = Math.max(100, (anim.durationSec || 3) * 1000)
    let startTs = performance.now()
    const step = (now: number) => {
      const elapsed = now - startTs
      if (elapsed >= durationMs) {
        descriptor.onApplyValue?.(anim.endValue)
        if (anim.isLoop) {
          startTs = now
          animFrameRef.current = window.requestAnimationFrame(step)
        } else {
          animFrameRef.current = null
        }
        return
      }
      const ratio = elapsed / durationMs
      const eased = 0.5 - Math.cos(ratio * Math.PI) / 2
      descriptor.onApplyValue?.(interpolateOptionAnimationValue(anim.startValue, anim.endValue, eased))
      animFrameRef.current = window.requestAnimationFrame(step)
    }
    descriptor.onApplyValue(anim.startValue)
    animFrameRef.current = window.requestAnimationFrame(step)
  }, [])

  const computeFloatingRightPx = useCallback(() => {
    if (typeof window === "undefined") return 268
    const rect = asideRef.current?.getBoundingClientRect()
    if (!rect || rect.width === 0) return 268
    return Math.max(16, Math.round(window.innerWidth - rect.left + 8))
  }, [asideRef])

  const ctxValue = useMemo<OptionRoleContextValue>(
    () => ({
      inStyleTab,
      entityId,
      entityName,
      elementUids,
      meta,
      dataSources,
      dataConditions,
      activePopoverKey: activePopover ? activePopover.descriptor.optionKey : null,
      openConditionPopover: (descriptor, anchorTop) =>
        setActivePopover({ kind: "condition", descriptor, anchorTop, rightOffsetPx: computeFloatingRightPx() }),
      openSampleCodePopover: (descriptor, anchorTop) =>
        setActivePopover({ kind: "sampleCode", descriptor, anchorTop, rightOffsetPx: computeFloatingRightPx() }),
      openAnimationPopover: (descriptor, anchorTop) =>
        setActivePopover({ kind: "animation", descriptor, anchorTop, rightOffsetPx: computeFloatingRightPx() }),
      toggleDiyDataSource,
      toggleRelatedField,
      resetOptionWithMeta,
      navigateToDataTab: onNavigateToDataTab,
      showToast,
    }),
    [
      activePopover,
      computeFloatingRightPx,
      dataConditions,
      dataSources,
      elementUids,
      entityId,
      entityName,
      inStyleTab,
      meta,
      onNavigateToDataTab,
      resetOptionWithMeta,
      showToast,
      toggleDiyDataSource,
      toggleRelatedField,
    ],
  )

  return (
    <OptionRoleContext.Provider value={ctxValue}>
      {toast && (
        <output
          aria-live="polite"
          data-slot="option-role-toast"
          className={cn(
            "fixed top-4 left-1/2 z-[10000] flex -translate-x-1/2 items-center gap-2 rounded-[4px] border px-4 py-2 text-xs shadow-lg",
            toast.tone === "success"
              ? "border-[#2e4c32] bg-[#1c2b1e] text-[#67c23a]"
              : "border-[#59411c] bg-[#292218] text-[#e6a23c]",
          )}
        >
          {toast.tone === "success" ? <ShanhaibiSuccessCircleIcon /> : <ShanhaibiWarningCircleIcon />}
          <span>{toast.message}</span>
        </output>
      )}

      {children}

      {activePopover?.kind === "condition" && (
        <ConditionStylePopoverPanel
          key={`cond:${entityId}:${activePopover.descriptor.optionKey}`}
          descriptor={activePopover.descriptor}
          anchorTop={activePopover.anchorTop}
          rightOffsetPx={activePopover.rightOffsetPx}
          savedEntry={meta.conditionStyles?.[activePopover.descriptor.optionKey]}
          hasRelatedField={Boolean(meta.relatedFields?.[activePopover.descriptor.optionKey])}
          dataConditions={dataConditions}
          onOpenDataConditionsModal={onOpenDataConditionsModal}
          onWarn={(msg) => showToast("warning", msg)}
          onClose={() => setActivePopover(null)}
          onSave={(nextEntry) => {
            onUpdateMeta((prev) => {
              const nextMap = { ...prev.conditionStyles }
              if (!nextEntry || nextEntry.branches.length === 0) {
                delete nextMap[activePopover.descriptor.optionKey]
              } else {
                nextMap[activePopover.descriptor.optionKey] = nextEntry
              }
              return { ...prev, conditionStyles: nextMap }
            })
            setActivePopover(null)
            showToast("success", "保存成功")
          }}
        />
      )}

      {activePopover?.kind === "sampleCode" && (
        <SampleCodePopoverPanel
          key={`code:${entityId}:${activePopover.descriptor.optionKey}`}
          descriptor={activePopover.descriptor}
          elementUids={elementUids}
          anchorTop={activePopover.anchorTop}
          rightOffsetPx={activePopover.rightOffsetPx}
          onCopied={() => showToast("success", "已复制")}
          onClose={() => setActivePopover(null)}
        />
      )}

      {activePopover?.kind === "animation" && (
        <PropertyAnimationPopoverPanel
          key={`anim:${entityId}:${activePopover.descriptor.optionKey}`}
          descriptor={activePopover.descriptor}
          anchorTop={activePopover.anchorTop}
          rightOffsetPx={activePopover.rightOffsetPx}
          savedAnimations={meta.propertyAnimations?.[activePopover.descriptor.optionKey]}
          onClose={() => setActivePopover(null)}
          onSave={(animations) => {
            onUpdateMeta((prev) => {
              const nextMap = { ...prev.propertyAnimations }
              if (animations.length === 0) {
                delete nextMap[activePopover.descriptor.optionKey]
              } else {
                nextMap[activePopover.descriptor.optionKey] = animations
              }
              return { ...prev, propertyAnimations: nextMap }
            })
            const autoAnim = animations.find((a) => a.isAutoplay)
            if (autoAnim) {
              startAutoplayTween(activePopover.descriptor, autoAnim)
            }
            setActivePopover(null)
            showToast("success", "保存成功")
          }}
        />
      )}
    </OptionRoleContext.Provider>
  )
}

// ============================================================================
// 4. Typed Value Editor Inside `条件样式` Popover
// ============================================================================

function OptionInlineValueEditor({
  descriptor,
  value,
  onChange,
}: {
  descriptor: OptionRoleDescriptor
  value: unknown
  onChange: (next: unknown) => void
}) {
  const kind = descriptor.valueKind ?? "string"

  if ((kind === "vector2" || kind === "vector3" || kind === "vector4") && Array.isArray(value)) {
    const labels =
      descriptor.vectorLabels ??
      (kind === "vector2"
        ? ["宽", "高"]
        : kind === "vector3"
          ? ["X", "Y", "Z"]
          : ["上", "右", "下", "左"])
    return (
      <div className={cn("grid flex-1 gap-1.5", value.length === 2 ? "grid-cols-2" : "grid-cols-2")}>
        {value.map((item, idx) => (
          <div
            key={idx}
            className="flex h-7 items-center rounded-[2px] border border-[#545556] bg-[#161719] px-1.5 text-xs"
          >
            <span className="mr-1 shrink-0 text-[11px] text-muted-foreground">{labels[idx] ?? idx + 1}</span>
            <input
              type="number"
              value={Number.isFinite(Number(item)) ? formatF32DisplayValue(Number(item)) : 0}
              onChange={(event) => {
                const next = value.slice()
                next[idx] = Number(event.target.value) || 0
                onChange(next)
              }}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground tabular-nums outline-none"
            />
            {descriptor.unitSuffix && (
              <span className="ml-0.5 shrink-0 text-[11px] text-muted-foreground">
                {descriptor.unitSuffix}
              </span>
            )}
          </div>
        ))}
      </div>
    )
  }

  if (kind === "color") {
    const hex = typeof value === "string" && value.startsWith("#") ? value : "#1c222a"
    return (
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            className="flex h-7 w-14 items-center justify-between rounded-[2px] border border-[#545556] bg-[#161719] px-1.5"
          >
            <span className="h-4 w-5 rounded-[1px] border border-border" style={{ backgroundColor: hex }} />
            <span className="text-[10px] text-muted-foreground">▾</span>
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto p-2.5">
          <ColorPickerPopover value={hex} onChange={(nextHex) => onChange(nextHex)} />
        </PopoverContent>
      </Popover>
    )
  }

  if (kind === "select" && descriptor.selectOptions && descriptor.selectOptions.length > 0) {
    const strVal = typeof value === "string" ? value : descriptor.selectOptions[0]!.value
    return (
      <Select value={strVal} onValueChange={(next) => onChange(next)}>
        <SelectTrigger size="sm" className="h-7 flex-1 rounded-[2px] border-[#545556] bg-[#161719] text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectGroup>
            {descriptor.selectOptions.map((opt) => (
              <SelectItem key={opt.value} value={opt.value} className="text-xs">
                {opt.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    )
  }

  if (kind === "boolean") {
    return (
      <Switch
        size="sm"
        checked={Boolean(value)}
        onCheckedChange={(checked) => onChange(checked)}
      />
    )
  }

  if (kind === "number") {
    return (
      <div className="flex h-7 flex-1 items-center rounded-[2px] border border-[#545556] bg-[#161719] px-2 text-xs">
        <input
          type="number"
          value={Number.isFinite(Number(value)) ? formatF32DisplayValue(Number(value)) : 0}
          onChange={(event) => onChange(Number(event.target.value) || 0)}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground tabular-nums outline-none"
        />
        {descriptor.unitSuffix && (
          <span className="ml-1 shrink-0 text-[11px] text-muted-foreground">{descriptor.unitSuffix}</span>
        )}
      </div>
    )
  }

  return (
    <Input
      value={typeof value === "string" ? value : value == null ? "" : JSON.stringify(value)}
      placeholder={`输入${descriptor.label}`}
      onChange={(event) => onChange(event.target.value)}
      className="h-7 flex-1 rounded-[2px] border-[#545556] bg-[#161719] px-2 text-xs"
    />
  )
}

// ============================================================================
// 5. Popover 1: 1:1 Shanhaibi `条件样式` (`300px`, floating left of Inspector)
// ============================================================================

function ConditionStylePopoverPanel({
  descriptor,
  anchorTop,
  rightOffsetPx,
  savedEntry,
  hasRelatedField = false,
  dataConditions,
  onOpenDataConditionsModal,
  onWarn: _onWarn,
  onClose,
  onSave,
}: {
  descriptor: OptionRoleDescriptor
  anchorTop: number
  rightOffsetPx: number
  savedEntry?: OptionConditionStyleEntry
  hasRelatedField?: boolean
  dataConditions: readonly DataConditionDef[]
  onOpenDataConditionsModal?: () => void
  onWarn: (message: string) => void
  onClose: () => void
  onSave: (entry: OptionConditionStyleEntry | null) => void
}) {
  const [useFallback, setUseFallback] = useState<boolean>(() =>
    savedEntry ? savedEntry.fallbackValue !== undefined : !hasRelatedField,
  )
  const initialFallback =
    savedEntry?.fallbackValue !== undefined
      ? structuredClone(savedEntry.fallbackValue)
      : structuredClone(descriptor.currentValue ?? descriptor.defaultValue ?? "")
  const [branches, setBranches] = useState<OptionConditionBranch[]>(() =>
    savedEntry?.branches ? structuredClone(savedEntry.branches) : [],
  )
  const [fallbackValue, setFallbackValue] = useState<unknown>(initialFallback)

  const clampedTop =
    typeof window !== "undefined"
      ? Math.max(48, Math.min(window.innerHeight - 340, anchorTop - 16))
      : 160

  function handleAddBranch() {
    const defaultConditionId = dataConditions.length > 0 ? dataConditions[0]!.id : "__direct__"
    setBranches((prev) => [
      ...prev,
      {
        id: makeShortId("cond-br"),
        conditionId: defaultConditionId,
        value: structuredClone(descriptor.currentValue ?? descriptor.defaultValue ?? ""),
        ...(defaultConditionId === "__direct__"
          ? { directField: "", directOperator: "eq", directValue: "" }
          : {}),
      },
    ])
  }

  return (
    <dialog
      open
      aria-label={`条件样式 - ${descriptor.label}`}
      data-slot="option-condition-popover"
      style={{ top: `${clampedTop}px`, right: `${rightOffsetPx}px`, left: "auto" }}
      className="fixed left-auto z-[9000] m-0 flex w-[300px] flex-col rounded-[4px] border border-[#3e3f40] bg-[#1e1e1e] p-0 text-xs text-foreground shadow-2xl"
    >
      {/* Right-pointing caret */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-5 -right-[6px] size-2.5 rotate-45 border-t border-r border-[#3e3f40] bg-[#1e1e1e]"
      />

      {/* Header */}
      <div className="flex h-10 items-center justify-between border-b border-[#2c2d30] px-3.5">
        <span className="text-[13px] font-normal text-foreground">条件样式</span>
        <div className="flex items-center gap-2.5">
          <a
            href="#condition-style-help"
            onClick={(event) => {
              event.preventDefault()
              onOpenDataConditionsModal?.()
            }}
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            <HelpCircle className="size-3.5" aria-hidden="true" />
            <span>使用教程</span>
          </a>
          <button
            type="button"
            title="取消"
            aria-label="取消"
            onClick={onClose}
            className="flex size-5 items-center justify-center text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex max-h-[340px] flex-col gap-2.5 overflow-y-auto p-3.5">
        {branches.map((branch, idx) => (
          <div
            key={branch.id}
            className="condition-card relative flex flex-col gap-2 rounded-[2px] border border-[#3e3f40] bg-[#18191b] p-2.5 pt-3"
          >
            <button
              type="button"
              aria-label={`删除条件样式 ${idx + 1}`}
              onClick={() => setBranches((prev) => prev.filter((item) => item.id !== branch.id))}
              className="absolute top-1.5 right-1.5 flex size-4 items-center justify-center text-muted-foreground hover:text-foreground"
            >
              <X className="size-3" aria-hidden="true" />
            </button>

            <div className="flex items-center gap-2 pr-4">
              <span className="w-14 shrink-0 text-xs text-[#cccccc]">满足条件</span>
              <Select
                value={branch.conditionId}
                onValueChange={(conditionId) =>
                  setBranches((prev) =>
                    prev.map((item) =>
                      item.id === branch.id
                        ? {
                            ...item,
                            conditionId,
                            ...(conditionId === "__direct__" && !item.directOperator
                              ? { directField: item.directField ?? "", directOperator: "eq", directValue: item.directValue ?? "" }
                              : {}),
                          }
                        : item,
                    ),
                  )
                }
              >
                <SelectTrigger size="sm" className="h-7 flex-1 rounded-[2px] border-[#545556] bg-[#161719] text-xs">
                  <SelectValue placeholder="选择数据条件" />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectGroup>
                    {dataConditions.map((cond) => (
                      <SelectItem key={cond.id} value={cond.id} className="text-xs">
                        {cond.name}
                      </SelectItem>
                    ))}
                    <SelectItem value="__direct__" className="text-xs">
                      直接判断
                    </SelectItem>
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>

            {branch.conditionId === "__direct__" && (
              <div className="grid grid-cols-[minmax(0,1fr)_76px_minmax(0,1fr)] gap-1">
                <Input
                  value={branch.directField ?? ""}
                  placeholder="字段"
                  aria-label="直接判断字段"
                  onChange={(e) =>
                    setBranches((prev) =>
                      prev.map((item) =>
                        item.id === branch.id ? { ...item, directField: e.target.value } : item,
                      ),
                    )
                  }
                  className="h-6 rounded-[2px] border-[#545556] bg-[#161719] px-1.5 text-[11px]"
                />
                <Select
                  value={branch.directOperator ?? "eq"}
                  onValueChange={(directOperator) =>
                    setBranches((prev) =>
                      prev.map((item) =>
                        item.id === branch.id ? { ...item, directOperator } : item,
                      ),
                    )
                  }
                >
                  <SelectTrigger size="sm" aria-label="直接判断条件" className="h-6 rounded-[2px] border-[#545556] bg-[#161719] px-1.5 text-[11px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      <SelectItem value="eq" className="text-xs">等于</SelectItem>
                      <SelectItem value="neq" className="text-xs">不等于</SelectItem>
                      <SelectItem value="gt" className="text-xs">大于</SelectItem>
                      <SelectItem value="gte" className="text-xs">大于等于</SelectItem>
                      <SelectItem value="lt" className="text-xs">小于</SelectItem>
                      <SelectItem value="lte" className="text-xs">小于等于</SelectItem>
                      <SelectItem value="contains" className="text-xs">包含</SelectItem>
                      <SelectItem value="notContains" className="text-xs">不包含</SelectItem>
                      <SelectItem value="empty" className="text-xs">为空</SelectItem>
                      <SelectItem value="notEmpty" className="text-xs">不为空</SelectItem>
                    </SelectGroup>
                  </SelectContent>
                </Select>
                <Input
                  value={branch.directValue ?? ""}
                  placeholder="值"
                  aria-label="直接判断值"
                  disabled={branch.directOperator === "empty" || branch.directOperator === "notEmpty"}
                  onChange={(e) =>
                    setBranches((prev) =>
                      prev.map((item) =>
                        item.id === branch.id ? { ...item, directValue: e.target.value } : item,
                      ),
                    )
                  }
                  className="h-6 rounded-[2px] border-[#545556] bg-[#161719] px-1.5 text-[11px]"
                />
              </div>
            )}

            <div className="flex items-center gap-2">
              <span className="w-14 shrink-0 truncate text-xs text-[#cccccc]" title={descriptor.label}>
                {descriptor.label}
              </span>
              <OptionInlineValueEditor
                descriptor={descriptor}
                value={branch.value}
                onChange={(val) =>
                  setBranches((prev) =>
                    prev.map((item) => (item.id === branch.id ? { ...item, value: val } : item)),
                  )
                }
              />
            </div>
          </div>
        ))}

        {branches.length > 0 && (
          <div className="flex flex-col gap-2 rounded-[2px] border border-[#3e3f40] bg-[#18191b] p-2.5">
            <span className="text-xs text-[#cccccc]">以上条件均不满足时</span>
            <div className="flex items-center gap-2">
              <span className="w-14 shrink-0 truncate text-xs text-[#cccccc]" title={descriptor.label}>
                {descriptor.label}
              </span>
              <OptionInlineValueEditor
                descriptor={descriptor}
                value={fallbackValue}
                onChange={setFallbackValue}
              />
            </div>
          </div>
        )}

        {/* + 添加条件样式 + FunnelPlus button */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleAddBranch}
            className="flex h-7 flex-1 items-center justify-center gap-1 rounded-[2px] border border-[#545556] bg-transparent text-xs text-[#cccccc] transition-colors hover:border-primary hover:text-primary"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>添加条件样式</span>
          </button>
          <button
            type="button"
            title="数据条件"
            aria-label="打开数据条件管理"
            onClick={() => onOpenDataConditionsModal?.()}
            className="flex h-7 w-9 shrink-0 items-center justify-center rounded-[2px] border border-[#545556] bg-transparent text-[#cccccc] transition-colors hover:border-primary hover:text-primary"
          >
            <ShanhaibiFunnelPlusIcon />
          </button>
        </div>
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between px-3.5 pb-1.5 text-[11px] text-muted-foreground">
        <label className="inline-flex cursor-pointer items-center gap-1.5 select-none">
          <input
            type="checkbox"
            checked={useFallback}
            onChange={(e) => setUseFallback(e.target.checked)}
            className="size-3 accent-primary"
          />
          <span>未命中时应用默认回退值</span>
        </label>
        {hasRelatedField && !useFallback ? (
          <span className="text-[10px] text-emerald-400">透传动态字段</span>
        ) : null}
      </div>
      <div className="grid grid-cols-2 gap-2.5 px-3.5 pt-1 pb-3.5">
        <button
          type="button"
          onClick={onClose}
          className="h-7 rounded-[2px] border border-[#545556] bg-transparent text-xs text-[#cccccc] hover:border-foreground hover:text-foreground"
        >
          取消
        </button>
        <button
          type="button"
          onClick={() =>
            onSave(
              branches.length > 0
                ? { branches, ...(useFallback ? { fallbackValue } : {}) }
                : null,
            )
          }
          className="h-7 rounded-[2px] bg-primary text-xs text-primary-foreground hover:bg-[#39a3ff]"
        >
          完成
        </button>
      </div>
    </dialog>
  )
}

// ============================================================================
// 6. Popover 2: 1:1 Shanhaibi `二次开发调用代码示例：` (`330px`)
// ============================================================================

function CodeSnippetCard({
  title,
  code,
  rows,
  onCopy,
  onInsert,
}: {
  title: string
  code: string
  rows: number
  onCopy: (code: string) => void
  onInsert?: (code: string) => void
}) {
  const [copied, setCopied] = useState(false)
  const lines = code.split("\n")

  return (
    <div className="group/code flex flex-col overflow-hidden rounded-[3px] border border-[#3e3f40] bg-[#1b1d21]">
      <div className="flex h-7 items-center justify-between border-b border-[#2c2d30] bg-[#1e1e1e] px-2.5 text-xs text-[#cccccc]">
        <span>{title}</span>
        <div className="flex items-center gap-1">
          {onInsert ? (
            <button
              type="button"
              title="一键插入到当前二开脚本"
              aria-label={`插入${title}到脚本`}
              onClick={() => onInsert(code)}
              className="rounded-[2px] px-1.5 py-0.5 text-[10px] text-primary opacity-75 transition-opacity group-hover/code:opacity-100 group-focus-within/code:opacity-100 hover:bg-secondary focus-visible:opacity-100"
            >
              插入脚本
            </button>
          ) : null}
          <button
            type="button"
            title="复制代码"
            aria-label={`复制${title}`}
            onClick={() => {
              onCopy(code)
              setCopied(true)
              window.setTimeout(() => setCopied(false), 1200)
            }}
            className="flex size-5 items-center justify-center rounded-[2px] text-muted-foreground opacity-0 transition-opacity group-hover/code:opacity-100 group-focus-within/code:opacity-100 hover:bg-secondary hover:text-foreground focus-visible:opacity-100"
          >
            {copied ? (
              <Check className="size-3 text-[#67c23a]" aria-hidden="true" />
            ) : (
              <Copy className="size-3" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
      <div className="flex font-mono text-[11px] leading-[18px]">
        <div
          aria-hidden="true"
          className="flex w-7 shrink-0 flex-col items-end border-r border-[#27292d] bg-[#18191c] py-1.5 pr-2 text-[#636872] select-none"
        >
          {lines.map((_, i) => (
            <span key={i}>{i + 1}</span>
          ))}
        </div>
        <textarea
          readOnly
          rows={rows}
          value={code}
          aria-label={title}
          className="min-w-0 flex-1 resize-none overflow-x-auto bg-[#1b1d21] px-2.5 py-1.5 font-mono text-[11px] leading-[18px] whitespace-pre text-[#9cdcfe] outline-none"
        />
      </div>
    </div>
  )
}

function SampleCodePopoverPanel({
  descriptor,
  elementUids,
  anchorTop,
  rightOffsetPx,
  onCopied,
  onClose,
}: {
  descriptor: OptionRoleDescriptor
  elementUids: readonly string[]
  anchorTop: number
  rightOffsetPx: number
  onCopied: () => void
  onClose: () => void
}) {
  const optionPaths = descriptor.optionPaths ?? [descriptor.optionKey]
  const snippetInputVal = descriptor.currentValue ?? descriptor.defaultValue ?? null
  const snippets = buildLuaSampleCodeSnippets(optionPaths, snippetInputVal, elementUids)

  const clampedTop =
    typeof window !== "undefined"
      ? Math.max(40, Math.min(window.innerHeight - 570, anchorTop - 40))
      : 60

  const handleCopy = (text: string) => {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).catch(() => {})
    }
    onCopied()
  }

  const handleInsertToScript = (text: string) => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("dt:lua-insert-snippet", {
          detail: { code: text, label: descriptor.label },
        }),
      )
    }
    onClose()
  }

  return (
    <dialog
      open
      aria-label="二次开发调用代码示例"
      data-slot="sample-code-popover"
      style={{ top: `${clampedTop}px`, right: `${rightOffsetPx}px`, left: "auto" }}
      className="fixed left-auto z-[9000] m-0 flex max-h-[calc(100vh-48px)] w-[330px] flex-col overflow-y-auto rounded-[4px] border border-[#3e3f40] bg-[#1e1e1e] p-0 text-xs text-foreground shadow-2xl"
    >
      {/* Header */}
      <div className="flex h-10 items-center justify-between gap-2 border-b border-[#2c2d30] px-3.5">
        <span className="truncate text-[13px] font-normal text-foreground">Lua 5.4 二开代码示例：</span>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            title="取消"
            aria-label="取消"
            onClick={onClose}
            className="flex size-5 items-center justify-center text-muted-foreground hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 3 CodeMirror-styled ReadOnly Blocks */}
      <div className="flex flex-col gap-2.5 p-3.5">
        <CodeSnippetCard
          title="获取设置项："
          code={snippets.getOptionCode}
          rows={3}
          onCopy={handleCopy}
          onInsert={handleInsertToScript}
        />
        <CodeSnippetCard
          title="对设置项赋值："
          code={snippets.setOptionCode}
          rows={4}
          onCopy={handleCopy}
          onInsert={handleInsertToScript}
        />
        <CodeSnippetCard
          title="监听设置项变更："
          code={snippets.postMessageCode}
          rows={8}
          onCopy={handleCopy}
          onInsert={handleInsertToScript}
        />
      </div>

      {/* Footer */}
      <div className="grid grid-cols-2 gap-2.5 px-3.5 pt-0.5 pb-3.5">
        <button
          type="button"
          onClick={onClose}
          className="h-7 rounded-[2px] border border-[#545556] bg-transparent text-xs text-[#cccccc] hover:border-foreground hover:text-foreground"
        >
          取消
        </button>
        <button
          type="button"
          onClick={onClose}
          className="h-7 rounded-[2px] bg-primary text-xs text-primary-foreground hover:bg-[#39a3ff]"
        >
          完成
        </button>
      </div>
    </dialog>
  )
}

// ============================================================================
// 7. Popover 3: 1:1 Shanhaibi `属性动画` (`330px`, Multi-Animation Tabs)
// ============================================================================

type DraftAnimTab = {
  id: string
  name: string
  startInputs: string[]
  endInputs: string[]
  durationSec: string
  isLoop: boolean
  isAutoplay: boolean
}

function toDraftInputs(val: unknown, slotCount: number): string[] {
  if (Array.isArray(val)) {
    return Array.from({ length: slotCount }, (_, i) =>
      val[i] !== undefined && val[i] !== null && val[i] !== "" ? String(val[i]) : "",
    )
  }
  if (slotCount === 1) {
    return [val !== undefined && val !== null && val !== "" ? String(val) : ""]
  }
  return Array.from({ length: slotCount }, () => "")
}

function PropertyAnimationPopoverPanel({
  descriptor,
  anchorTop,
  rightOffsetPx,
  savedAnimations,
  onClose,
  onSave,
}: {
  descriptor: OptionRoleDescriptor
  anchorTop: number
  rightOffsetPx: number
  savedAnimations?: readonly OptionAnimationItem[]
  onClose: () => void
  onSave: (animations: OptionAnimationItem[]) => void
}) {
  const kind = descriptor.valueKind ?? "number"
  const slotCount =
    kind === "vector4" ? 4 : kind === "vector3" ? 3 : kind === "vector2" ? 2 : 1
  const slotLabels =
    descriptor.vectorLabels ??
    (slotCount === 2
      ? ["宽", "高"]
      : slotCount === 3
        ? ["X", "Y", "Z"]
        : slotCount === 4
          ? ["上", "右", "下", "左"]
          : [])

  const [tabs, setTabs] = useState<DraftAnimTab[]>(() => {
    if (savedAnimations && savedAnimations.length > 0) {
      return savedAnimations.map((a) => ({
        id: a.id,
        name: a.name,
        startInputs: toDraftInputs(a.startValue, slotCount),
        endInputs: toDraftInputs(a.endValue, slotCount),
        durationSec: String(a.durationSec ?? 3),
        isLoop: Boolean(a.isLoop),
        isAutoplay: Boolean(a.isAutoplay),
      }))
    }
    return [
      {
        id: makeShortId("anim"),
        name: "动画1",
        startInputs: Array.from({ length: slotCount }, () => ""),
        endInputs: Array.from({ length: slotCount }, () => ""),
        durationSec: "3",
        isLoop: false,
        isAutoplay: false,
      },
    ]
  })
  const [activeId, setActiveId] = useState<string>(() => tabs[0]!.id)
  const [renamingTabId, setRenamingTabId] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState("")

  const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0]!

  const clampedTop =
    typeof window !== "undefined"
      ? Math.max(40, Math.min(window.innerHeight - 465, anchorTop - 30))
      : 70

  function updateActiveTab(updater: (tab: DraftAnimTab) => DraftAnimTab) {
    setTabs((prev) => prev.map((t) => (t.id === activeTab.id ? updater(t) : t)))
  }

  function handleAddTab() {
    const names = new Set(tabs.map((t) => t.name))
    let n = tabs.length + 1
    while (names.has(`动画${n}`)) n += 1
    const nextTab: DraftAnimTab = {
      id: makeShortId("anim"),
      name: `动画${n}`,
      startInputs: Array.from({ length: slotCount }, () => ""),
      endInputs: Array.from({ length: slotCount }, () => ""),
      durationSec: "3",
      isLoop: false,
      isAutoplay: false,
    }
    setTabs((prev) => [...prev, nextTab])
    setActiveId(nextTab.id)
  }

  function handleRemoveTab(id: string) {
    if (tabs.length <= 1) return
    const idx = tabs.findIndex((t) => t.id === id)
    const next = tabs.filter((t) => t.id !== id)
    setTabs(next)
    if (activeId === id) {
      setActiveId(next[Math.max(0, idx - 1)]!.id)
    }
  }

  function handleToggleAutoplay(checked: boolean) {
    // Shanhaibi: enabling autoplay on one animation disables autoplay on sibling tabs
    setTabs((prev) =>
      prev.map((t) =>
        t.id === activeTab.id
          ? { ...t, isAutoplay: checked }
          : checked
            ? { ...t, isAutoplay: false }
            : t,
      ),
    )
  }

  function handleConfirm() {
    const fallbackArr = Array.isArray(descriptor.currentValue)
      ? descriptor.currentValue
      : Array.from({ length: slotCount }, () => descriptor.currentValue ?? 0)
    const serialized: OptionAnimationItem[] = tabs.map((t) => {
      const parseSlots = (inputs: string[]) => {
        if (slotCount === 1) {
          const raw = inputs[0]?.trim() ?? ""
          if (!raw) return typeof descriptor.currentValue === "number" ? descriptor.currentValue : 0
          const num = Number(raw)
          return Number.isFinite(num) ? num : raw
        }
        return inputs.map((raw, i) => {
          const trimmed = raw.trim()
          if (!trimmed) return Number(fallbackArr[i]) || 0
          const num = Number(trimmed)
          return Number.isFinite(num) ? num : 0
        })
      }
      const dur = Number(t.durationSec)
      return {
        id: t.id,
        name: t.name.trim() || "动画1",
        startValue: parseSlots(t.startInputs),
        endValue: parseSlots(t.endInputs),
        durationSec: Number.isFinite(dur) && dur > 0 ? dur : 3,
        isLoop: t.isLoop,
        isAutoplay: t.isAutoplay,
      }
    })
    onSave(serialized)
  }

  return (
    <dialog
      open
      aria-label={`属性动画 - ${descriptor.label}`}
      data-slot="property-animation-popover"
      style={{ top: `${clampedTop}px`, right: `${rightOffsetPx}px`, left: "auto" }}
      className="fixed left-auto z-[9000] m-0 flex max-h-[calc(100vh-48px)] w-[330px] flex-col overflow-y-auto rounded-[4px] border border-[#3e3f40] bg-[#1e1e1e] p-0 text-xs text-foreground shadow-2xl"
    >
      {/* Header */}
      <div className="flex h-10 items-center justify-between border-b border-[#2c2d30] px-4">
        <span className="flex-1 text-center text-[13px] font-normal text-foreground">属性动画</span>
        <button
          type="button"
          title="取消"
          aria-label="取消"
          onClick={onClose}
          className="flex size-5 items-center justify-center text-muted-foreground hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Multi-Animation Tabs Bar */}
      <div className="flex items-center border-b border-[#2c2d30] px-4">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const isActive = tab.id === activeTab.id
            const isRenaming = renamingTabId === tab.id
            return (
              <div
                key={tab.id}
                className={cn(
                  "group/animtab relative flex h-9 shrink-0 items-center border-b-2 px-2.5 text-xs transition-colors",
                  isActive
                    ? "border-b-primary text-primary"
                    : "border-b-transparent text-[#cccccc] hover:text-foreground",
                )}
              >
                {isRenaming ? (
                  <input
                    type="text"
                    autoFocus
                    value={renameDraft}
                    onChange={(event) => setRenameDraft(event.target.value)}
                    onBlur={() => {
                      const nextName = renameDraft.trim()
                      if (nextName) {
                        setTabs((prev) =>
                          prev.map((t) => (t.id === tab.id ? { ...t, name: nextName } : t)),
                        )
                      }
                      setRenamingTabId(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur()
                    }}
                    className="h-5 w-16 rounded-[2px] border border-primary bg-[#131415] px-1 text-xs text-foreground outline-none"
                  />
                ) : (
                  <button
                    type="button"
                    onClick={() => setActiveId(tab.id)}
                    onDoubleClick={() => {
                      setRenamingTabId(tab.id)
                      setRenameDraft(tab.name)
                    }}
                    className="truncate outline-none"
                  >
                    {tab.name}
                  </button>
                )}
                {tabs.length > 1 && !isRenaming && (
                  <button
                    type="button"
                    aria-label={`删除${tab.name}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      handleRemoveTab(tab.id)
                    }}
                    className="ml-1 hidden size-3.5 items-center justify-center text-muted-foreground hover:text-foreground group-hover/animtab:inline-flex"
                  >
                    <X className="size-2.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            )
          })}
        </div>
        <button
          type="button"
          aria-label="新增属性动画"
          onClick={handleAddTab}
          className="ml-1 flex size-6 shrink-0 items-center justify-center rounded-[2px] text-[#cccccc] hover:bg-secondary hover:text-foreground"
        >
          <Plus className="size-3.5" aria-hidden="true" />
        </button>
      </div>

      {/* Form Fields */}
      <div className="flex flex-col gap-3.5 px-4 py-3.5">
        {/* 开始值 */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-[#cccccc]">开始值</span>
          <div className={cn("grid gap-2", slotCount >= 2 ? "grid-cols-2" : "grid-cols-1")}>
            {activeTab.startInputs.map((val, idx) => (
              <div
                key={idx}
                className="flex h-7 items-center rounded-[2px] border border-[#545556] bg-[#18191b] px-2"
              >
                {slotLabels[idx] && (
                  <span className="mr-1.5 shrink-0 text-xs text-muted-foreground">{slotLabels[idx]}</span>
                )}
                <input
                  type="text"
                  value={val}
                  placeholder="请输入开始值"
                  aria-label={`开始值${slotLabels[idx] ?? ""}`}
                  onChange={(event) => {
                    const nextVal = event.target.value
                    updateActiveTab((t) => {
                      const next = t.startInputs.slice()
                      next[idx] = nextVal
                      return { ...t, startInputs: next }
                    })
                  }}
                  className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-[#666666] outline-none"
                />
              </div>
            ))}
          </div>
        </div>

        {/* 结束值 */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-[#cccccc]">结束值</span>
          <div className={cn("grid gap-2", slotCount >= 2 ? "grid-cols-2" : "grid-cols-1")}>
            {activeTab.endInputs.map((val, idx) => (
              <div
                key={idx}
                className="flex h-7 items-center rounded-[2px] border border-[#545556] bg-[#18191b] px-2"
              >
                {slotLabels[idx] && (
                  <span className="mr-1.5 shrink-0 text-xs text-muted-foreground">{slotLabels[idx]}</span>
                )}
                <input
                  type="text"
                  value={val}
                  placeholder="请输入结束值"
                  aria-label={`结束值${slotLabels[idx] ?? ""}`}
                  onChange={(event) => {
                    const nextVal = event.target.value
                    updateActiveTab((t) => {
                      const next = t.endInputs.slice()
                      next[idx] = nextVal
                      return { ...t, endInputs: next }
                    })
                  }}
                  className="min-w-0 flex-1 bg-transparent text-xs text-foreground placeholder:text-[#666666] outline-none"
                />
              </div>
            ))}
          </div>
        </div>

        {/* 动画时长 */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-[#cccccc]">动画时长</span>
          <div className="flex h-7 items-center rounded-[2px] border border-[#545556] bg-[#18191b] px-2">
            <input
              type="number"
              min={0.1}
              step={0.1}
              value={activeTab.durationSec}
              aria-label="动画时长"
              onChange={(event) =>
                updateActiveTab((t) => ({ ...t, durationSec: event.target.value }))
              }
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground tabular-nums outline-none"
            />
            <span className="ml-1.5 shrink-0 text-xs text-muted-foreground">秒</span>
          </div>
        </div>

        {/* 是否循环 */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-[#cccccc]">是否循环</span>
          <div className="flex items-center gap-2">
            <Switch
              size="sm"
              checked={activeTab.isLoop}
              aria-label="是否循环"
              onCheckedChange={(checked) => updateActiveTab((t) => ({ ...t, isLoop: checked }))}
            />
            <span className="text-xs text-muted-foreground">
              {activeTab.isLoop ? "开启循环" : "关闭循环"}
            </span>
          </div>
        </div>

        {/* 是否自动播放 */}
        <div className="flex flex-col gap-1.5">
          <span className="text-xs text-[#cccccc]">是否自动播放</span>
          <div className="flex items-center gap-2">
            <Switch
              size="sm"
              checked={activeTab.isAutoplay}
              aria-label="是否自动播放"
              onCheckedChange={handleToggleAutoplay}
            />
            <span className="text-xs text-muted-foreground">
              {activeTab.isAutoplay ? "开启自动播放" : "关闭自动播放"}
            </span>
          </div>
        </div>
      </div>

      {/* Footer */}
      <div className="flex h-[50px] items-center justify-end gap-3 border-t border-[#2c2d30] px-5">
        <button
          type="button"
          onClick={onClose}
          className="h-7 w-[100px] rounded-[2px] border border-[#545556] bg-transparent text-xs text-[#cccccc] hover:border-foreground hover:text-foreground"
        >
          取消
        </button>
        <button
          type="button"
          onClick={handleConfirm}
          className="h-7 w-[100px] rounded-[2px] bg-primary text-xs text-primary-foreground hover:bg-[#39a3ff]"
        >
          确认
        </button>
      </div>
    </dialog>
  )
}

// ============================================================================
// 8. 3-Dot Trigger & 6-Item Popup Menu (`OptionRoleMenuTrigger`)
// ============================================================================

export type LegacyQuickAction =
  | "conditional"
  | "snippet"
  | "animate"
  | "propDataSource"
  | "dataField"

export function OptionRoleMenuTrigger({
  descriptor,
  disabled = false,
  open: controlledOpen,
  onOpenChange: controlledOnOpenChange,
  onLegacyQuickAction,
  className,
}: {
  descriptor: OptionRoleDescriptor
  disabled?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onLegacyQuickAction?: (action: LegacyQuickAction) => void
  className?: string
}) {
  const ctx = useOptionRoleContext()
  const [internalOpen, setInternalOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const isOpen = controlledOpen ?? internalOpen
  const setOpen = (next: boolean) => {
    setInternalOpen(next)
    controlledOnOpenChange?.(next)
  }

  const hasDiyConnection = Boolean(ctx?.meta.diyConnections?.[descriptor.optionKey])
  const hasRelatedField = Boolean(ctx?.meta.relatedFields?.[descriptor.optionKey])
  const hasConditionStyle = Boolean(
    (ctx?.meta.conditionStyles?.[descriptor.optionKey]?.branches.length ?? 0) > 0,
  )

  const getAnchorTop = () => triggerRef.current?.getBoundingClientRect().top ?? 180

  return (
    <DropdownMenu open={isOpen} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          ref={triggerRef}
          type="button"
          disabled={disabled}
          title="扩展设置"
          aria-label={`${descriptor.label}扩展设置`}
          className={cn(SHANHAIBI_ROW_BTN_MENU_CLASS, className)}
        >
          <ShanhaibiMoreVerticalDotsIcon />
        </button>
      </DropdownMenuTrigger>

      <DropdownMenuContent
        align="start"
        side="bottom"
        sideOffset={4}
        className={SHANHAIBI_OPTION_MENU_CONTENT_CLASS}
      >
        <DropdownMenuItem
          disabled={hasRelatedField && !hasConditionStyle}
          className={SHANHAIBI_OPTION_MENU_ITEM_CLASS}
          onSelect={() => {
            if (ctx) {
              ctx.openConditionPopover(descriptor, getAnchorTop())
            } else {
              onLegacyQuickAction?.("conditional")
            }
          }}
        >
          <ShanhaibiConditionFunnelIcon />
          <span>条件样式</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          className={SHANHAIBI_OPTION_MENU_ITEM_CLASS}
          onSelect={() => {
            if (ctx) {
              ctx.openSampleCodePopover(descriptor, getAnchorTop())
            } else {
              onLegacyQuickAction?.("snippet")
            }
          }}
        >
          <ShanhaibiSampleCodeIcon />
          <span>调用代码示例</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          className={SHANHAIBI_OPTION_MENU_ITEM_CLASS}
          onSelect={() => {
            if (ctx) {
              ctx.openAnimationPopover(descriptor, getAnchorTop())
            } else {
              onLegacyQuickAction?.("animate")
            }
          }}
        >
          <ShanhaibiPropertyAnimIcon />
          <span>属性动画</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          className={SHANHAIBI_OPTION_MENU_ITEM_CLASS}
          onSelect={() => {
            if (ctx) {
              ctx.toggleDiyDataSource(descriptor)
            } else {
              onLegacyQuickAction?.("propDataSource")
            }
          }}
        >
          {hasDiyConnection ? (
            <ShanhaibiRemovePropDataSourceIcon />
          ) : (
            <ShanhaibiGenPropDataSourceIcon />
          )}
          <span>{hasDiyConnection ? "移除属性数据源" : "生成属性数据源"}</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          disabled={hasConditionStyle && !hasRelatedField}
          className={SHANHAIBI_OPTION_MENU_ITEM_CLASS}
          onSelect={() => {
            if (ctx) {
              ctx.toggleRelatedField(descriptor)
            } else {
              onLegacyQuickAction?.("dataField")
            }
          }}
        >
          <ShanhaibiGenDataFieldIcon />
          <span>{hasRelatedField ? "移除数据字段" : "生成数据字段"}</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          disabled={!descriptor.onReset && !hasRelatedField}
          className={SHANHAIBI_OPTION_MENU_ITEM_CLASS}
          onSelect={() => {
            if (ctx) {
              ctx.resetOptionWithMeta(descriptor)
            } else {
              descriptor.onReset?.()
            }
          }}
        >
          <ShanhaibiResetRollbackIcon />
          <span>重置</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

// ============================================================================
// 9. Controlled Mask & Row State Helpers
// ============================================================================

export function useOptionRowRoleState(descriptor: OptionRoleDescriptor) {
  const ctx = useOptionRoleContext()
  const [menuOpen, setMenuOpen] = useState(false)
  const enabled = Boolean(ctx?.inStyleTab)
  const hasDiyConnection = enabled && Boolean(ctx?.meta.diyConnections?.[descriptor.optionKey])
  const relatedEntry = enabled ? ctx?.meta.relatedFields?.[descriptor.optionKey] : undefined
  const hasConditionStyle =
    enabled && Boolean((ctx?.meta.conditionStyles?.[descriptor.optionKey]?.branches.length ?? 0) > 0)
  const isPopoverActive = enabled && ctx?.activePopoverKey === descriptor.optionKey
  const isHighlightedBlue = menuOpen || isPopoverActive

  const openMenuOnContextMenu = (event: React.MouseEvent) => {
    if (!enabled) return
    event.preventDefault()
    event.stopPropagation()
    setMenuOpen(true)
  }

  const maskOverlay =
    relatedEntry ? (
      <button
        type="button"
        onClick={() => ctx?.navigateToDataTab()}
        className={cn(
          "menu-callback-tips absolute inset-0 z-10 flex items-center justify-center rounded-[2px] bg-[#2e2f33]/75 text-xs select-none",
          relatedEntry.boundField
            ? "controlled text-primary hover:text-[#3591e2]"
            : "text-[#9d6b44] hover:text-[#d79460]",
        )}
      >
        {relatedEntry.boundField ? "已设置数据字段" : "请设置数据字段"}
      </button>
    ) : hasConditionStyle ? (
      <button
        type="button"
        onClick={(event) => {
          const top = event.currentTarget.getBoundingClientRect().top
          ctx?.openConditionPopover(descriptor, top)
        }}
        className="menu-callback-tips controlled absolute inset-0 z-10 flex items-center justify-center rounded-[2px] bg-[#2e2f33]/75 text-xs text-primary select-none hover:text-[#3591e2]"
      >
        已设置条件样式
      </button>
    ) : null

  return {
    enabled,
    menuOpen,
    setMenuOpen,
    hasDiyConnection,
    isHighlightedBlue,
    isMasked: Boolean(maskOverlay),
    maskOverlay,
    openMenuOnContextMenu,
  }
}


