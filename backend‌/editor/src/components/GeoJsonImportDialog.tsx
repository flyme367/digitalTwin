import { useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react"
import { FileJson2, Loader2, Upload, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"

export interface GeoJsonImportSubmitPayload {
  file: File
  height?: number
}

export interface GeoJsonImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  isReplacing?: boolean
  onImport: (payload: GeoJsonImportSubmitPayload) => Promise<string | null>
  onSubmittingChange?: (submitting: boolean) => void
}

/**
 * Converts a positive ShanHaiBi GeoJSON modal `高度` value (`500` default -> `0.092` normalized
 * slab height on the `4.4m x 4.0m` 3D map) monotonically across `(0, +inf)` with non-degenerate
 * floor `0.005` and upper bound `50`.
 */
export function normalizeGeoJsonExtrudeHeight(numeric: number): number {
  const scaled = (numeric / 500) * 0.092
  return Math.min(Math.max(scaled, 0.005), 50)
}

/**
 * Inner body of the 350px `导入GeoJson` modal, exported for direct SSR parity testing
 * and mounted conditionally inside `GeoJsonImportDialog` so state resets cleanly on reopen.
 */
export function GeoJsonImportDialogBody({
  onOpenChange,
  onImport,
  onSubmittingChange,
}: GeoJsonImportDialogProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const [heightText, setHeightText] = useState("500")
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  function updateSubmitting(next: boolean) {
    setSubmitting(next)
    onSubmittingChange?.(next)
  }

  function resetState() {
    setHeightText("500")
    setSelectedFile(null)
    setIsDragging(false)
    updateSubmitting(false)
    setErrorMsg(null)
    if (fileInputRef.current) {
      fileInputRef.current.value = ""
    }
  }

  function acceptCandidateFile(file: File | undefined) {
    if (!file) return
    const lower = file.name.toLowerCase()
    if (!lower.endsWith(".json") && !lower.endsWith(".geojson")) {
      setErrorMsg("文件格式错误，请选择 .json 或 .geojson 文件")
      return
    }
    setSelectedFile(file)
    setErrorMsg(null)
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    event.target.value = ""
    acceptCandidateFile(file)
  }

  function handleDrop(event: DragEvent<HTMLButtonElement>) {
    event.preventDefault()
    event.stopPropagation()
    setIsDragging(false)
    const file = event.dataTransfer.files?.[0]
    acceptCandidateFile(file)
  }

  async function handleConfirmImport() {
    if (!selectedFile) {
      setErrorMsg("请选择需要导入的GeoJson文件")
      return
    }

    let parsedHeight: number | undefined
    const trimmedHeight = heightText.trim()
    if (trimmedHeight !== "") {
      const numeric = Number(trimmedHeight)
      if (!Number.isFinite(numeric) || numeric <= 0) {
        setErrorMsg("高度必须为大于 0 的有效数值")
        return
      }
      parsedHeight = normalizeGeoJsonExtrudeHeight(numeric)
    }

    updateSubmitting(true)
    setErrorMsg(null)
    try {
      const err = await onImport({
        file: selectedFile,
        ...(parsedHeight !== undefined ? { height: parsedHeight } : {}),
      })
      if (err) {
        setErrorMsg(err)
        updateSubmitting(false)
        return
      }
      resetState()
      onOpenChange(false)
    } catch (cause) {
      setErrorMsg(cause instanceof Error ? cause.message : "正在加载geoJson模型失败")
      updateSubmitting(false)
    }
  }

  return (
    <form
      noValidate
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!submitting) {
          void handleConfirmImport()
        }
      }}
    >
      <FieldGroup className="gap-3.5">
        <Field orientation="horizontal" className="*:data-[slot=field-label]:flex-none">
          <FieldLabel htmlFor="map3d-geojson-height" className="w-12 text-xs font-normal">
            高度
          </FieldLabel>
          <Input
            id="map3d-geojson-height"
            type="number"
            min={0.01}
            step="any"
            value={heightText}
            disabled={submitting}
            placeholder="输入高度"
            className="h-7 min-w-0 flex-1 rounded-[2px] px-2 text-xs"
            onChange={(event) => {
              setHeightText(event.target.value)
              if (errorMsg) setErrorMsg(null)
            }}
          />
        </Field>

        <Field data-invalid={errorMsg ? true : undefined} className="gap-1.5">
          <FieldLabel htmlFor="map3d-geojson-path" className="text-xs font-normal">
            选择需要导入的GeoJson
          </FieldLabel>

          <input
            ref={fileInputRef}
            type="file"
            accept=".geojson,.json,application/geo+json,application/json"
            className="hidden"
            aria-label="上传GeoJson文件"
            onChange={handleFileChange}
          />

          <div className="flex items-center gap-1.5">
            <Input
              id="map3d-geojson-path"
              type="text"
              readOnly
              spellCheck={false}
              value={selectedFile?.name ?? ""}
              placeholder="拖拽或点击上传文件"
              onClick={() => {
                if (!submitting) fileInputRef.current?.click()
              }}
              className="h-7 min-w-0 flex-1 cursor-pointer rounded-[2px] px-2 text-xs"
            />
            {selectedFile ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                disabled={submitting}
                aria-label="清除已选GeoJson文件"
                onClick={() => setSelectedFile(null)}
              >
                <X aria-hidden="true" />
              </Button>
            ) : null}
          </div>

          <button
            type="button"
            disabled={submitting}
            aria-label="拖拽或点击上传文件"
            onDragOver={(event) => {
              event.preventDefault()
              event.stopPropagation()
              if (!submitting) setIsDragging(true)
            }}
            onDragLeave={(event) => {
              event.preventDefault()
              event.stopPropagation()
              setIsDragging(false)
            }}
            onDrop={handleDrop}
            onClick={() => {
              if (!submitting) fileInputRef.current?.click()
            }}
            className={cn(
              "flex min-h-[84px] w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-[4px] border border-dashed px-3 py-3 text-center text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-60",
              isDragging
                ? "border-primary bg-primary/10 text-primary"
                : "border-border bg-muted/30 text-muted-foreground hover:border-primary/70 hover:text-foreground",
            )}
          >
            {selectedFile ? (
              <>
                <FileJson2 className="size-5 text-primary" aria-hidden="true" />
                <span className="max-w-full truncate font-medium text-foreground">
                  {selectedFile.name}
                </span>
                <Badge variant="outline" className="h-4 px-1.5 font-mono text-[10px]">
                  {Math.max(1, Math.round(selectedFile.size / 1024))} KB
                </Badge>
              </>
            ) : (
              <>
                <Upload className="size-5" aria-hidden="true" />
                <span>拖拽或点击上传文件</span>
                <span className="text-[11px] opacity-75">支持 .geojson / .json 区域多边形</span>
              </>
            )}
          </button>

          {errorMsg ? <FieldError className="text-xs">{errorMsg}</FieldError> : null}
        </Field>
      </FieldGroup>

      <DialogFooter className="pt-1">
        <Button
          type="submit"
          size="sm"
          disabled={submitting}
          className="h-7 min-w-20 rounded-[2px] text-xs"
        >
          {submitting ? (
            <>
              <Loader2 data-icon="inline-start" className="animate-spin" aria-hidden="true" />
              正在加载geoJson模型
            </>
          ) : (
            "导入"
          )}
        </Button>
      </DialogFooter>
    </form>
  )
}

export function GeoJsonImportDialog(props: GeoJsonImportDialogProps) {
  const { open, onOpenChange, isReplacing = false } = props
  const submittingRef = useRef(false)
  useEffect(() => {
    if (!open) {
      submittingRef.current = false
    }
  }, [open])

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && submittingRef.current) return
        onOpenChange(nextOpen)
      }}
    >
      <DialogContent
        data-testid="map3d-geojson-import-dialog"
        className="flex flex-col gap-4 p-4 sm:max-w-[350px]"
        onInteractOutside={(event) => {
          event.preventDefault()
        }}
      >
        <DialogHeader>
          <DialogTitle className="text-sm font-medium">导入GeoJson</DialogTitle>
          <DialogDescription className="sr-only">
            {isReplacing
              ? "选择新的 GeoJSON 文件并设置挤压高度以替换当前 3D 地图模型"
              : "上传 GeoJSON 区域多边形文件并设置挤压高度以生成 3D 地图模型"}
          </DialogDescription>
        </DialogHeader>

        {open ? (
          <GeoJsonImportDialogBody
            {...props}
            onSubmittingChange={(busy) => {
              submittingRef.current = busy
            }}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
