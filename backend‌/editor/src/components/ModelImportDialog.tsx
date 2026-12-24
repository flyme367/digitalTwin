import { useEffect, useRef, useState, type ChangeEvent, type DragEvent, type ReactNode } from "react"
import {
  AlertTriangle,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Cpu,
  Loader2,
  Plus,
  Sparkles,
  Upload,
  X,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import {
  DEFAULT_MODEL_IMPORT_OPTIONS,
  formatModelBytes,
  MODEL_IMPORT_ACCEPT,
  optimizeModelFilesInWorker,
  splitPrimaryModelAndSidecars,
  type ModelImportOptions,
  type OptimizedModelOutput,
} from "@/lib/modelImport"
import { cn } from "@/lib/utils"

export interface ModelImportSubmitPayload {
  originalFileName: string
  optimized: OptimizedModelOutput
  customName?: string
  placeAtOrigin?: boolean
  focusCameraOnImport?: boolean
}

export interface ModelImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  isReplacing?: boolean
  replacingNodeName?: string
  initialFiles?: File[] | null
  onInitialFilesConsumed?: () => void
  onImport: (payload: ModelImportSubmitPayload) => Promise<string | null>
}

interface ModelImportQualityPreset {
  id: "fast" | "balanced" | "lossless"
  label: string
  desc: string
  options: ModelImportOptions
}

const MODEL_IMPORT_QUALITY_PRESETS: readonly ModelImportQualityPreset[] = [
  {
    id: "fast",
    label: "极速轻量",
    desc: "512px · 50% 减面",
    options: {
      weldVertices: true,
      removeDegenerate: true,
      generateNormals: true,
      optimizeVertexCache: true,
      detectInstances: true,
      optimizeTextures: true,
      maxTextureDim: 512,
      jpegQuality: 78,
      weldEpsilon: 1e-5,
      simplifyRatio: 0.5,
      preserveOriginalGlb: false,
    },
  },
  {
    id: "balanced",
    label: "标准均衡",
    desc: "1024px · 保留原面",
    options: { ...DEFAULT_MODEL_IMPORT_OPTIONS },
  },
  {
    id: "lossless",
    label: "无损原貌",
    desc: "4096px · 保留 UV1/材质扩展",
    options: {
      weldVertices: false,
      removeDegenerate: false,
      generateNormals: false,
      optimizeVertexCache: false,
      detectInstances: false,
      optimizeTextures: false,
      maxTextureDim: 4096,
      jpegQuality: 92,
      weldEpsilon: 1e-5,
      simplifyRatio: 1.0,
      preserveOriginalGlb: true,
    },
  },
]

function matchesImportPreset(a: ModelImportOptions, b: ModelImportOptions): boolean {
  return (
    a.weldVertices === b.weldVertices &&
    a.removeDegenerate === b.removeDegenerate &&
    a.generateNormals === b.generateNormals &&
    a.optimizeVertexCache === b.optimizeVertexCache &&
    a.detectInstances === b.detectInstances &&
    a.optimizeTextures === b.optimizeTextures &&
    a.maxTextureDim === b.maxTextureDim &&
    Math.abs(a.simplifyRatio - b.simplifyRatio) < 1e-3 &&
    Boolean(a.preserveOriginalGlb) === Boolean(b.preserveOriginalGlb)
  )
}

const SUPPORTED_FORMAT_BADGES: readonly { label: string; native: boolean }[] = [
  { label: "GLB", native: true },
  { label: "GLTF", native: true },
  { label: "FBX", native: true },
  { label: "高斯泼溅", native: true },
  { label: "OBJ", native: true },
  { label: "点云", native: true },
  { label: "STL", native: true },
  { label: "GLBX/GLTFX", native: false },
  { label: "RVT", native: false },
]

const DCC_EXPORT_GUIDE_ITEMS: readonly { tool: string; tip: string }[] = [
  { tool: "Blender", tip: "导出 glTF Binary (.glb)，勾选 +Y 向上、应用修改器、压缩贴图 ≤1024px" },
  { tool: "3ds Max", tip: "先执行 V-Ray/Corona 转标准物理材质（MAX转材质），再用 Babylon 插件导 .glb" },
  { tool: "Maya / C4D", tip: "烘焙关键帧与贴图路径，使用 glTF 2.0 导出器输出单文件 .glb" },
  { tool: "Revit (BIM)", tip: "通过 Revit glTF Exporter 或导出 FBX 转 Blender 合并同材质构件后导 .glb" },
  { tool: "SolidWorks / Rhino", tip: "装配体导出为 .glb / .stl / .obj，控制曲面细分避免百万级冗余三角面" },
  { tool: "SketchUp", tip: "清理反面法线材质（地面建议关闭背面剔除），使用 glTF Export 插件导出" },
  { tool: "造形家 (AI场地)", tip: "导出单区域/多区域合并 .glb，右键框选区域「复制原始/海拔偏移坐标」(经度,纬度,海拔) 粘贴至场景「预设原点」对齐" },
]

function resolveInitialCandidateSelection(initialFiles: File[] | null | undefined): {
  primaryFile: File | null
  sidecarFiles: File[]
  customName: string
  errorMsg: string | null
} {
  if (!initialFiles || initialFiles.length === 0) {
    return { primaryFile: null, sidecarFiles: [], customName: "", errorMsg: null }
  }
  const split = splitPrimaryModelAndSidecars(initialFiles)
  if (!split.primaryFile) {
    return {
      primaryFile: null,
      sidecarFiles: [],
      customName: "",
      errorMsg: split.error ?? "未检测到受支持的 3D 模型文件",
    }
  }
  return {
    primaryFile: split.primaryFile,
    sidecarFiles: split.sidecarFiles,
    customName: split.primaryFile.name.replace(/\.[^.]+$/, "") || "导入模型",
    errorMsg: null,
  }
}

/**
 * Inner body of the `导入模型` modal, exported separately so SSR tests can render it directly
 * alongside `ModelImportDialog`.
 */
export function ModelImportDialogBody({
  open,
  onOpenChange,
  isReplacing = false,
  replacingNodeName,
  initialFiles = null,
  onInitialFilesConsumed,
  onImport,
  renderHeader,
}: ModelImportDialogProps & {
  renderHeader?: (info: { title: string; description: string }) => ReactNode
}) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const sidecarInputRef = useRef<HTMLInputElement | null>(null)
  const [initialSeed] = useState(() => resolveInitialCandidateSelection(initialFiles))
  const [primaryFile, setPrimaryFile] = useState<File | null>(initialSeed.primaryFile)
  const [sidecarFiles, setSidecarFiles] = useState<File[]>(initialSeed.sidecarFiles)
  const [options, setOptions] = useState<ModelImportOptions>(DEFAULT_MODEL_IMPORT_OPTIONS)
  const [customName, setCustomName] = useState(initialSeed.customName)
  const [placeAtOrigin, setPlaceAtOrigin] = useState(false)
  const [focusCameraOnImport, setFocusCameraOnImport] = useState(true)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [showDccGuide, setShowDccGuide] = useState(false)
  const [isDragging, setIsDragging] = useState(false)
  const [optimizing, setOptimizing] = useState(() => Boolean(initialSeed.primaryFile))
  const [submitting, setSubmitting] = useState(false)
  const [optimized, setOptimized] = useState<OptimizedModelOutput | null>(null)
  const [errorMsg, setErrorMsg] = useState<string | null>(initialSeed.errorMsg)
  const isGlbOrUnset = !primaryFile || /\.(glb|obj3)$/i.test(primaryFile.name.trim())
  const geomDisabled =
    optimizing || submitting || (Boolean(options.preserveOriginalGlb) && isGlbOrUnset)
  const runTokenRef = useRef(0)
  const initialTriggeredRef = useRef(false)

  function resetState() {
    runTokenRef.current += 1
    setPrimaryFile(null)
    setSidecarFiles([])
    setOptions(DEFAULT_MODEL_IMPORT_OPTIONS)
    setCustomName("")
    setPlaceAtOrigin(false)
    setFocusCameraOnImport(true)
    setShowAdvanced(false)
    setIsDragging(false)
    setOptimizing(false)
    setSubmitting(false)
    setOptimized(null)
    setErrorMsg(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ""
    }
    if (sidecarInputRef.current) {
      sidecarInputRef.current.value = ""
    }
  }

  function handleClose() {
    resetState()
    onOpenChange(false)
  }

  async function runOptimization(
    nextPrimary: File,
    nextSidecars: readonly File[],
    nextOptions: ModelImportOptions,
  ) {
    const token = ++runTokenRef.current
    setOptimizing(true)
    setErrorMsg(null)
    setOptimized(null)
    try {
      const result = await optimizeModelFilesInWorker(nextPrimary, nextSidecars, nextOptions)
      if (runTokenRef.current !== token) return
      setOptimized(result)
      setOptimizing(false)
    } catch (cause) {
      if (runTokenRef.current !== token) return
      setErrorMsg(cause instanceof Error ? cause.message : String(cause))
      setOptimizing(false)
    }
  }

  function acceptCandidateFiles(fileList: FileList | readonly File[] | null | undefined) {
    if (!fileList || fileList.length === 0) return
    const files = Array.from(fileList)
    const split = splitPrimaryModelAndSidecars(files)
    if (!split.primaryFile) {
      setErrorMsg(split.error ?? "未检测到受支持的 3D 模型文件")
      return
    }
    setPrimaryFile(split.primaryFile)
    setSidecarFiles(split.sidecarFiles)
    setCustomName(split.primaryFile.name.replace(/\.[^.]+$/, "") || "导入模型")
    void runOptimization(split.primaryFile, split.sidecarFiles, options)
  }

  function appendSidecars(extraFiles: readonly File[]) {
    if (!primaryFile || extraFiles.length === 0) return
    const byName = new Map<string, File>()
    for (const f of sidecarFiles) {
      byName.set(f.name, f)
    }
    for (const f of extraFiles) {
      if (f.name !== primaryFile.name) {
        byName.set(f.name, f)
      }
    }
    const merged = Array.from(byName.values())
    setSidecarFiles(merged)
    void runOptimization(primaryFile, merged, options)
  }

  function removeSidecar(nameToRemove: string) {
    if (!primaryFile) return
    const nextSidecars = sidecarFiles.filter((f) => f.name !== nameToRemove)
    setSidecarFiles(nextSidecars)
    void runOptimization(primaryFile, nextSidecars, options)
  }

  useEffect(() => {
    if (!open || initialTriggeredRef.current || !initialFiles || initialFiles.length === 0) {
      return
    }
    initialTriggeredRef.current = true
    onInitialFilesConsumed?.()
    if (!initialSeed.primaryFile) return
    const token = ++runTokenRef.current
    void optimizeModelFilesInWorker(
      initialSeed.primaryFile,
      initialSeed.sidecarFiles,
      DEFAULT_MODEL_IMPORT_OPTIONS,
    )
      .then((result) => {
        if (runTokenRef.current !== token) return
        setOptimized(result)
        setOptimizing(false)
      })
      .catch((cause) => {
        if (runTokenRef.current !== token) return
        setErrorMsg(cause instanceof Error ? cause.message : String(cause))
        setOptimizing(false)
      })
  }, [initialFiles, initialSeed, onInitialFilesConsumed, open])

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const files = event.target.files
    acceptCandidateFiles(files)
    event.target.value = ""
  }

  function handleSidecarFileChange(event: ChangeEvent<HTMLInputElement>) {
    const files = event.target.files
    if (files && files.length > 0) {
      appendSidecars(Array.from(files))
    }
    event.target.value = ""
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    setIsDragging(false)
    const dropped = Array.from(event.dataTransfer.files ?? [])
    if (dropped.length === 0) return
    if (primaryFile) {
      const split = splitPrimaryModelAndSidecars(dropped)
      if (!split.primaryFile) {
        appendSidecars(dropped)
        return
      }
    }
    acceptCandidateFiles(dropped)
  }

  function patchOptions(patch: Partial<ModelImportOptions>) {
    const next = { ...options, ...patch }
    setOptions(next)
    if (primaryFile) {
      void runOptimization(primaryFile, sidecarFiles, next)
    }
  }

  async function handleConfirmImport() {
    if (!primaryFile || !optimized) {
      setErrorMsg("请先选择并完成模型优化")
      return
    }
    setSubmitting(true)
    setErrorMsg(null)
    try {
      const err = await onImport({
        originalFileName: primaryFile.name,
        optimized,
        customName: customName.trim() || undefined,
        placeAtOrigin,
        focusCameraOnImport,
      })
      if (err) {
        setErrorMsg(err)
        setSubmitting(false)
        return
      }
      resetState()
      onOpenChange(false)
    } catch (cause) {
      setErrorMsg(cause instanceof Error ? cause.message : "导入模型失败")
      setSubmitting(false)
    }
  }

  const stats = optimized?.manifest.stats
  const warnings = optimized?.manifest.warnings ?? []
  const activeQualityPreset = MODEL_IMPORT_QUALITY_PRESETS.find((preset) =>
    matchesImportPreset(options, preset.options),
  )
  const boundsDims =
    optimized?.manifest.boundsMin && optimized?.manifest.boundsMax
      ? ([
          Math.max(0, optimized.manifest.boundsMax[0] - optimized.manifest.boundsMin[0]),
          Math.max(0, optimized.manifest.boundsMax[1] - optimized.manifest.boundsMin[1]),
          Math.max(0, optimized.manifest.boundsMax[2] - optimized.manifest.boundsMin[2]),
        ] as const)
      : null
  const modalTitle = isReplacing
    ? `替换场景模型${replacingNodeName ? ` · ${replacingNodeName}` : ""}`
    : "导入模型"
  const modalDescription = isReplacing
    ? "同名子节点的位置、旋转、缩放、显隐及材质覆盖将被自动保留（1:1 替换机制）。"
    : "由前端独立 WASM Worker 离线转换并优化为标准 GLB 2.0，实例与场景结构同步写入 FlatBuffers。"

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (optimized && !optimizing && !submitting) {
          void handleConfirmImport()
        }
      }}
      className="flex min-h-0 flex-1 flex-col overflow-hidden"
    >
      {renderHeader ? (
        renderHeader({ title: modalTitle, description: modalDescription })
      ) : (
        <div className="flex shrink-0 flex-col gap-1 border-b border-border px-5 py-3.5 pr-11">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Box className="size-4 text-primary" aria-hidden="true" />
            {modalTitle}
          </h2>
          <p className="text-xs text-muted-foreground">{modalDescription}</p>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4 text-xs">
        {/* Supported format badges distinguishing direct native import vs DCC export-to-GLB */}
        <div className="flex flex-wrap items-center gap-1.5 rounded-[3px] border border-border/70 bg-background/40 px-2.5 py-2">
          {SUPPORTED_FORMAT_BADGES.map((item) => (
            <Badge
              key={item.label}
              variant={item.native ? "secondary" : "outline"}
              data-native={item.native ? "true" : "false"}
              title={
                item.native
                  ? `${item.label} 支持浏览器端直接解析导入`
                  : `${item.label} 需先在建模软件中导出为标准 .glb 后导入`
              }
              className={cn(
                "h-5 gap-1 rounded-[2px] px-1.5 text-[11px] font-normal",
                item.native ? "text-primary" : "text-muted-foreground",
              )}
            >
              {item.native && <Check data-icon="inline-start" aria-hidden="true" />}
              {item.label}
              {!item.native && <span className="text-[10px] opacity-75">(需转GLB)</span>}
            </Badge>
          ))}
        </div>

      {/* Click / drag-and-drop upload area */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={MODEL_IMPORT_ACCEPT}
        aria-label="选择模型文件输入"
        className="hidden"
        onChange={handleFileChange}
      />
      <input
        ref={sidecarInputRef}
        type="file"
        multiple
        accept={MODEL_IMPORT_ACCEPT}
        aria-label="追加配套文件输入"
        className="hidden"
        onChange={handleSidecarFileChange}
      />

      <div
        onDragOver={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setIsDragging(true)
        }}
        onDragLeave={(e) => {
          e.preventDefault()
          e.stopPropagation()
          setIsDragging(false)
        }}
        onDrop={handleDrop}
        className={cn(
          "flex min-h-[116px] w-full flex-col items-center justify-center gap-2 rounded-[4px] border border-dashed px-4 py-3 text-center transition-colors",
          isDragging
            ? "border-primary bg-primary/10"
            : "border-border/80 bg-background/30 hover:border-primary/60 hover:bg-background/50",
        )}
      >
        {optimizing ? (
          <>
            <Loader2 className="size-6 animate-spin text-primary" aria-hidden="true" />
            <span className="text-xs font-medium text-primary">
              WASM Worker 正在解析并优化模型...
            </span>
            <span className="text-[11px] text-muted-foreground">
              {primaryFile?.name}
            </span>
          </>
        ) : primaryFile ? (
          <div className="flex w-full flex-col gap-2 rounded-[3px] border border-border/60 bg-card/70 px-3 py-2 text-left">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <Sparkles className="size-3.5 shrink-0 text-emerald-400" aria-hidden="true" />
                <span className="truncate text-xs font-medium text-foreground">
                  {primaryFile.name}
                </span>
                <Badge variant="outline" className="h-4 shrink-0 px-1 font-mono text-[10px]">
                  {formatModelBytes(primaryFile.size)}
                </Badge>
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={submitting}
                  onClick={() => sidecarInputRef.current?.click()}
                  className="h-5 gap-0.5 rounded-[2px] px-1.5 text-[10px]"
                >
                  <Plus className="size-2.5" aria-hidden="true" />
                  追加配套
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  disabled={submitting}
                  aria-label="清除已选模型文件"
                  onClick={() => {
                    setPrimaryFile(null)
                    setSidecarFiles([])
                    setCustomName("")
                    setOptimized(null)
                    setErrorMsg(null)
                  }}
                >
                  <X className="size-3.5" aria-hidden="true" />
                </Button>
              </div>
            </div>
            {sidecarFiles.length > 0 && (
              <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                <span className="text-[10px]">配套 ({sidecarFiles.length}):</span>
                {sidecarFiles.map((f) => (
                  <span
                    key={f.name}
                    className="inline-flex items-center gap-1 rounded-[2px] border border-border/70 bg-background/60 px-1.5 py-0.5 text-[10px] text-foreground/85"
                  >
                    <span className="max-w-[120px] truncate">{f.name}</span>
                    <button
                      type="button"
                      disabled={submitting}
                      aria-label={`移除配套文件 ${f.name}`}
                      onClick={() => removeSidecar(f.name)}
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <X className="size-2.5" aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>
        ) : (
          <button
            type="button"
            disabled={submitting}
            onClick={() => fileInputRef.current?.click()}
            className="flex w-full flex-col items-center justify-center gap-2 outline-none"
          >
            <Upload className="size-6 text-muted-foreground" aria-hidden="true" />
            <div className="space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                点击选择或拖拽模型文件到此区域
              </p>
              <p className="text-[11px] text-muted-foreground">
                支持一次多选 .gltf + .bin / .obj + .mtl 及配套贴图，自动打包为单文件 .glb
              </p>
            </div>
            <span className="mt-1 inline-flex h-6 items-center rounded-[2px] border border-primary/50 bg-primary/15 px-2.5 text-[11px] font-medium text-primary">
              选择模型文件
            </span>
          </button>
        )}
      </div>

      {/* One-click optimization quality presets */}
      <div
        data-testid="model-import-quality-presets"
        className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-border/70 bg-background/30 px-2.5 py-1.5"
      >
        <div className="flex items-center gap-1.5">
          <span className="text-[11px] font-medium text-muted-foreground">优化预设</span>
          {!activeQualityPreset && (
            <Badge variant="outline" className="h-4 rounded-[2px] px-1 text-[10px]">
              自定义
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {MODEL_IMPORT_QUALITY_PRESETS.map((preset) => {
            const isSelected = activeQualityPreset?.id === preset.id
            return (
              <button
                key={preset.id}
                type="button"
                disabled={optimizing || submitting}
                aria-pressed={isSelected}
                title={preset.desc}
                onClick={() => patchOptions(preset.options)}
                className={cn(
                  "flex items-center gap-1 rounded-[2px] border px-2 py-0.5 text-[11px] transition-colors disabled:opacity-50",
                  isSelected
                    ? "border-primary bg-primary/15 font-medium text-primary"
                    : "border-border/70 bg-background/40 text-muted-foreground hover:border-border hover:text-foreground",
                )}
              >
                <span>{preset.label}</span>
                <span className="hidden text-[10px] opacity-75 sm:inline">({preset.desc})</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* Collapsible WASM optimization options */}
      <div className="rounded-[3px] border border-border/70 bg-background/30">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex w-full items-center justify-between px-2.5 py-1.5 text-xs font-medium text-foreground/90 hover:bg-muted/30"
        >
          <span className="flex items-center gap-1.5">
            {showAdvanced ? (
              <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
            )}
            <Cpu className="size-3.5 text-primary" aria-hidden="true" />
            前端 WASM 模型优化配置
          </span>
          <span className="text-[11px] text-muted-foreground">
            {options.preserveOriginalGlb && isGlbOrUnset
              ? `原样直通 · ${options.optimizeTextures ? `贴图上限 ${options.maxTextureDim}px` : "贴图无损"}`
              : `贴图上限 ${options.maxTextureDim}px · ${options.detectInstances ? "自动实例化" : "独立网格"}${options.simplifyRatio < 0.995 ? ` · 减面 ${Math.round(options.simplifyRatio * 100)}%` : ""}`}
          </span>
        </button>

        {showAdvanced && (
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-border/60 px-3 py-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="model-opt-weld" className="text-muted-foreground">焊接重复顶点</label>
              <Switch
                id="model-opt-weld"
                checked={options.weldVertices}
                disabled={geomDisabled}
                onCheckedChange={(v) => patchOptions({ weldVertices: v })}
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="model-opt-degen" className="text-muted-foreground">移除退化三角面</label>
              <Switch
                id="model-opt-degen"
                checked={options.removeDegenerate}
                disabled={geomDisabled}
                onCheckedChange={(v) => patchOptions({ removeDegenerate: v })}
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="model-opt-norm" className="text-muted-foreground">补全平滑法线</label>
              <Switch
                id="model-opt-norm"
                checked={options.generateNormals}
                disabled={geomDisabled}
                onCheckedChange={(v) => patchOptions({ generateNormals: v })}
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="model-opt-vcache" className="text-muted-foreground">GPU 顶点缓存重排</label>
              <Switch
                id="model-opt-vcache"
                checked={options.optimizeVertexCache}
                disabled={geomDisabled}
                onCheckedChange={(v) => patchOptions({ optimizeVertexCache: v })}
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="model-opt-inst" className="text-muted-foreground">自动识别共享实例</label>
              <Switch
                id="model-opt-inst"
                checked={options.detectInstances}
                disabled={geomDisabled}
                onCheckedChange={(v) => patchOptions({ detectInstances: v })}
              />
            </div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="model-opt-tex" className="text-muted-foreground">贴图缩放重压</label>
              <Switch
                id="model-opt-tex"
                checked={options.optimizeTextures}
                disabled={optimizing || submitting}
                onCheckedChange={(v) => patchOptions({ optimizeTextures: v })}
              />
            </div>
            <div className="col-span-2 flex items-center justify-between gap-2 pt-0.5">
              <span className="text-muted-foreground">最大贴图边长 (U8.2 推荐 1024)</span>
              <Select
                value={String(options.maxTextureDim)}
                disabled={!options.optimizeTextures || optimizing || submitting}
                onValueChange={(val) => patchOptions({ maxTextureDim: Number(val) || 1024 })}
              >
                <SelectTrigger className="h-6 w-28 rounded-[2px] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="512" className="text-xs">512 px</SelectItem>
                  <SelectItem value="1024" className="text-xs">1024 px</SelectItem>
                  <SelectItem value="2048" className="text-xs">2048 px</SelectItem>
                  <SelectItem value="4096" className="text-xs">4096 px</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="col-span-2 flex items-center justify-between gap-2 pt-0.5">
              <label htmlFor="model-opt-preserve-glb" className="text-muted-foreground">
                原样直通 GLB（保留 UV1 烘焙与材质扩展）
              </label>
              <Switch
                id="model-opt-preserve-glb"
                checked={Boolean(options.preserveOriginalGlb)}
                disabled={optimizing || submitting}
                onCheckedChange={(v) => patchOptions({ preserveOriginalGlb: v })}
              />
            </div>
            <div className="col-span-2 flex items-center justify-between gap-2 pt-0.5">
              <span className="text-muted-foreground">网格 QEM 减面比例</span>
              <Select
                value={String(options.simplifyRatio)}
                disabled={geomDisabled}
                onValueChange={(val) =>
                  patchOptions({ simplifyRatio: Number(val) || 1 })
                }
              >
                <SelectTrigger
                  aria-label="网格减面比例"
                  className="h-6 w-36 rounded-[2px] text-xs"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1" className="text-xs">100%（保持原面）</SelectItem>
                  <SelectItem value="0.75" className="text-xs">75%（轻度减面）</SelectItem>
                  <SelectItem value="0.5" className="text-xs">50%（中度减面）</SelectItem>
                  <SelectItem value="0.25" className="text-xs">25%（强力减面）</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
        )}
      </div>

      {/* Collapsible 8-DCC Modeling Software Export Guide (`ezo83sdzg9phrsbq`) */}
      <div className="rounded-[3px] border border-border/70 bg-background/30">
        <button
          type="button"
          onClick={() => setShowDccGuide((v) => !v)}
          className="flex w-full items-center justify-between px-2.5 py-1.5 text-xs font-medium text-foreground/90 hover:bg-muted/30"
        >
          <span className="flex items-center gap-1.5">
            {showDccGuide ? (
              <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-3.5 text-muted-foreground" aria-hidden="true" />
            )}
            <Sparkles className="size-3.5 text-amber-400" aria-hidden="true" />
            各建模软件导出 GLB 规范指引（Blender / Max / Revit / SU 等）
          </span>
          <span className="text-[11px] text-muted-foreground">MAX转材质 · +Y向上</span>
        </button>
        {showDccGuide && (
          <div className="grid grid-cols-1 gap-1.5 border-t border-border/60 px-3 py-2 text-[11px]">
            {DCC_EXPORT_GUIDE_ITEMS.map((item) => (
              <div key={item.tool} className="flex items-baseline gap-2 leading-snug">
                <span className="w-24 shrink-0 font-medium text-primary">{item.tool}</span>
                <span className="text-muted-foreground">{item.tip}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Optimization telemetry preview */}
      {optimized && stats && (
        <div
          data-testid="model-import-stats"
          className="flex flex-col gap-1.5 rounded-[3px] border border-emerald-500/35 bg-emerald-500/8 px-3 py-2 text-[11px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-emerald-300">
              输出: {optimized.filename} ({optimized.format.toUpperCase()})
            </span>
            <span className="font-mono text-emerald-200">
              {formatModelBytes(stats.originalBytes)} → {formatModelBytes(stats.optimizedBytes)}
              {stats.byteReductionPct > 0.5
                ? ` (-${stats.byteReductionPct.toFixed(1)}%)`
                : ""}
            </span>
          </div>
          <div className="grid grid-cols-3 gap-x-2 gap-y-1 text-muted-foreground">
            <span>
              节点:{" "}
              <strong className="font-mono text-foreground">
                {optimized.manifest.nodes.length}
              </strong>
            </span>
            <span>
              材质:{" "}
              <strong className="font-mono text-foreground">
                {optimized.manifest.materials.length}
              </strong>
            </span>
            <span>
              DrawCall:{" "}
              <strong className="font-mono text-foreground">
                {stats.estimatedDrawCalls}
              </strong>
            </span>
            <span>
              顶点:{" "}
              <strong className="font-mono text-foreground">
                {stats.optimizedVertices.toLocaleString()}
              </strong>
            </span>
            <span>
              三角面:{" "}
              <strong className="font-mono text-foreground">
                {stats.optimizedTriangles.toLocaleString()}
              </strong>
            </span>
            <span>
              共享实例组:{" "}
              <strong className="font-mono text-foreground">
                {optimized.manifest.instanceGroups.length}
              </strong>
            </span>
            {boundsDims && (
              <span className="col-span-2">
                尺寸:{" "}
                <strong className="font-mono text-foreground">
                  {boundsDims[0].toFixed(1)} × {boundsDims[1].toFixed(1)} ×{" "}
                  {boundsDims[2].toFixed(1)} m
                </strong>
              </span>
            )}
            {optimized.manifest.animationClips.length > 0 && (
              <span>
                动画:{" "}
                <strong className="font-mono text-foreground">
                  {optimized.manifest.animationClips.length} 轨
                </strong>
              </span>
            )}
          </div>
        </div>
      )}

      {/* Pre-import name & placement config */}
      {!isReplacing && optimized && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-border/70 bg-background/30 px-2.5 py-2 text-xs">
          <div className="flex min-w-[180px] flex-1 items-center gap-1.5">
            <label htmlFor="model-import-name" className="shrink-0 text-[11px] text-muted-foreground">
              名称
            </label>
            <Input
              id="model-import-name"
              type="text"
              disabled={submitting}
              aria-label="导入模型名称"
              placeholder="输入场景节点名称"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              className="h-6 flex-1 rounded-[2px] px-2 text-xs"
            />
          </div>
          <div className="flex items-center gap-3 text-[11px]">
            <div className="flex items-center gap-1">
              <label htmlFor="model-import-origin" className="text-muted-foreground">
                放置原点 (0,0,0)
              </label>
              <Switch
                id="model-import-origin"
                checked={placeAtOrigin}
                disabled={submitting}
                aria-label="放置原点"
                onCheckedChange={setPlaceAtOrigin}
              />
            </div>
            <div className="flex items-center gap-1">
              <label htmlFor="model-import-focus" className="text-muted-foreground">
                导入后聚焦
              </label>
              <Switch
                id="model-import-focus"
                checked={focusCameraOnImport}
                disabled={submitting}
                aria-label="导入后聚焦"
                onCheckedChange={setFocusCameraOnImport}
              />
            </div>
          </div>
        </div>
      )}

      {/* Actionable U6.4 / U8.2 warnings */}
      {warnings.length > 0 && (
        <div className="flex flex-col gap-1 rounded-[3px] border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11px] text-amber-200">
          {warnings.map((w, idx) => (
            <div key={idx} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-amber-400" aria-hidden="true" />
              <span>{w}</span>
            </div>
          ))}
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="rounded-[3px] border border-destructive/50 bg-destructive/12 px-2.5 py-1.5 text-xs text-destructive"
        >
          {errorMsg}
        </div>
      )}
      </div>

      <DialogFooter className="m-0 mx-0 mb-0 shrink-0 rounded-none border-t border-border bg-muted/50 px-5 py-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={submitting}
          onClick={handleClose}
          className="h-7 rounded-[2px] px-3 text-xs"
        >
          取消
        </Button>
        <Button
          type="submit"
          size="sm"
          disabled={!optimized || optimizing || submitting}
          className="h-7 rounded-[2px] bg-primary px-3.5 text-xs text-primary-foreground hover:bg-primary/90"
        >
          {submitting ? (
            <>
              <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
              正在上传...
            </>
          ) : isReplacing ? (
            "确认替换"
          ) : (
            "导入"
          )}
        </Button>
      </DialogFooter>
    </form>
  )
}

/**
 * 1:1 Shanhaibi v4.7.14 `导入模型` modal backed by the standalone `model-import-wasm` Web Worker.
 * Converts & optimizes uploaded 3D models off the main thread into standard `.glb` + `ModelManifest`.
 */
export function ModelImportDialog(props: ModelImportDialogProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        className="flex max-h-[88dvh] w-[486px] max-w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[486px]"
        onPointerDown={(e) => e.stopPropagation()}
      >
        {props.open ? (
          <ModelImportDialogBody
            {...props}
            renderHeader={({ title, description }) => (
              <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
                <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
                  <Box className="size-4 text-primary" aria-hidden="true" />
                  {title}
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground">
                  {description}
                </DialogDescription>
              </DialogHeader>
            )}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
