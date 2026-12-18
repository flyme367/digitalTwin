import { useMemo, useRef, useState, type DragEvent } from "react"
import { FileSpreadsheet, Loader2, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { DataSourceDef } from "@/lib/api"
import {
  CSV_UTF8_ERROR_MESSAGE,
  FILE_COPY_TO_ROOT_NOTE,
  detectExcelFormat,
  enforceFileCopyPolicy,
  executeDataSource,
  resolveFileCopyPolicy,
  validateCsvUtf8Bytes,
  type ResolvedTable,
} from "@/lib/dataEngine"
import { cn } from "@/lib/utils"
import {
  bytesToBase64,
  createDefaultSourceForConnector,
  extractTablePreviewRows,
  generateId,
  normalizeDataSourceForCommit,
  resolveSourcePreviewTables,
  type ConnectorFormProps,
} from "./types"

type FileConnectorKind = "excel" | "csv" | "json"

const FILE_ACCEPT_MAP: Record<FileConnectorKind, string> = {
  excel: ".xlsx,.xls",
  csv: ".csv",
  json: ".json",
}

const FILE_DROPZONE_TEXT: Record<FileConnectorKind, string> = {
  excel: "点击 或拖拽添加Excel",
  csv: "点击 或拖拽添加CSV",
  json: "点击 或拖拽添加JSON",
}

export function FileConnectorForm({
  connectorType,
  initialSource,
  projectId,
  projectParams,
  onConfirm,
  onCancel,
  onToast,
}: ConnectorFormProps) {
  const kind = String(connectorType).toLowerCase() as FileConnectorKind
  const [draft, setDraft] = useState<DataSourceDef>(() =>
    enforceFileCopyPolicy(
      initialSource ? structuredClone(initialSource) : createDefaultSourceForConnector(kind, projectId),
      "bs",
    ),
  )
  const [selectedFilename, setSelectedFilename] = useState<string>(() =>
    String(draft.config?.filename ?? draft.filePath ?? ""),
  )
  const [uploading, setUploading] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [fileError, setFileError] = useState("")
  const [previewTables, setPreviewTables] = useState<ResolvedTable[]>(() => {
    if (!initialSource) return []
    const resolved = resolveSourcePreviewTables(draft)
    return resolved.some((t) => t.rows.length > 0 || t.columns.length > 0) ? resolved : []
  })
  const [activePreviewIdx, setActivePreviewIdx] = useState(0)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const copyPolicy = useMemo(
    () => resolveFileCopyPolicy(kind, "bs", draft.copyToProjectRoot ?? true),
    [kind, draft.copyToProjectRoot],
  )

  const handleFile = async (file: File) => {
    setFileError("")
    setUploading(true)
    try {
      const buffer = await file.arrayBuffer()
      const bytes = new Uint8Array(buffer)
      if (bytes.byteLength === 0 && kind !== "csv") {
        const msg = "文件内容为空，请选择有效数据文件"
        setFileError(msg)
        onToast(msg, "error")
        return
      }

      if (kind === "csv") {
        const utf8Check = validateCsvUtf8Bytes(bytes)
        if (!utf8Check.ok) {
          setFileError(utf8Check.error)
          onToast(utf8Check.error, "error")
          return
        }
      }

      const detectedFormat =
        kind === "excel" ? detectExcelFormat(file.name, bytes) : kind

      const contentBase64 = bytesToBase64(bytes)
      const discoveryCandidate: DataSourceDef = {
        ...draft,
        filePath: file.name,
        copyToProjectRoot: true,
        tables: [],
        config: {
          ...draft.config,
          filename: file.name,
          format: detectedFormat,
          copyToProjectRoot: true,
          contentBytes: bytes,
          contentBase64,
        },
      }

      const result = await executeDataSource(discoveryCandidate, { projectParams })
      if (result.error) {
        setFileError(result.error)
        onToast(result.error, "error")
        return
      }

      const csvBaseName = file.name.replace(/\.[^.]+$/, "")
      const discoveredTables = result.tables.map((tbl, idx) => ({
        id: tbl.id || generateId("tbl"),
        name:
          kind === "csv" &&
          result.tables.length === 1 &&
          Boolean(csvBaseName) &&
          (!tbl.name || tbl.name === `table_${idx + 1}`)
            ? csvBaseName
            : tbl.name || (kind === "csv" ? csvBaseName || `table_${idx + 1}` : `table_${idx + 1}`),
        columns: tbl.columns,
        columnTypes: tbl.columnTypes,
        columnSchemas: tbl.columnSchemas,
        rows: tbl.rows,
      }))

      setSelectedFilename(file.name)
      setPreviewTables(result.tables)
      setActivePreviewIdx(0)
      setDraft((prev) => {
        const nextConfig: Record<string, unknown> = {
          ...prev.config,
          filename: file.name,
          format: detectedFormat,
          copyToProjectRoot: true,
          contentBase64,
          cachedData: result.rawPayload,
          lastFetchedAt: result.updatedAt,
        }
        delete nextConfig.contentBytes
        return {
          ...prev,
          filePath: file.name,
          copyToProjectRoot: true,
          sampleJson: result.rawText || prev.sampleJson,
          tables: discoveredTables.length > 0 ? discoveredTables : prev.tables,
          lastImportedAt: new Date().toISOString(),
          config: nextConfig,
        }
      })
      onToast(
        `已解析 ${file.name}（${result.tables.length} 张表，共 ${result.tables.reduce((s, t) => s + t.rows.length, 0)} 行）`,
        "success",
      )
    } catch (err) {
      const msg = err instanceof Error ? err.message : "文件解析失败"
      setFileError(msg)
      onToast(msg, "error")
    } finally {
      setUploading(false)
    }
  }

  const handleDrop = (e: DragEvent<HTMLButtonElement>) => {
    e.preventDefault()
    setDragging(false)
    const file = e.dataTransfer.files?.[0]
    if (file) void handleFile(file)
  }

  const handleConfirm = () => {
    const hasFile = Boolean(
      selectedFilename ||
        draft.filePath ||
        draft.config?.filename ||
        draft.config?.contentBase64 ||
        draft.config?.cachedData !== undefined,
    )
    if (!hasFile) {
      onToast("请先选择文件", "error")
      return
    }
    if (fileError) {
      onToast(fileError, "error")
      return
    }
    const normalized = enforceFileCopyPolicy(
      normalizeDataSourceForCommit({
        ...draft,
        lastImportedAt: draft.lastImportedAt ?? new Date().toISOString(),
      }),
      "bs",
    )
    onConfirm(normalized)
  }

  const activeTable = previewTables[activePreviewIdx] ?? previewTables[0]
  const previewRows = extractTablePreviewRows(activeTable, 30)

  return (
    <div className="flex flex-col gap-3" data-testid={`file-connector-form-${kind}`}>
      <div className="flex flex-col gap-1">
        <Label htmlFor="file-conn-name" className="text-xs">
          连接名称
        </Label>
        <Input
          id="file-conn-name"
          value={draft.name}
          onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
          className="h-8 rounded-[2px] text-xs"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <input
          ref={fileInputRef}
          id="file-upload-input"
          type="file"
          accept={FILE_ACCEPT_MAP[kind]}
          aria-label={FILE_DROPZONE_TEXT[kind]}
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void handleFile(file)
            e.target.value = ""
          }}
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          onDragOver={(e) => {
            e.preventDefault()
            setDragging(true)
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          disabled={uploading}
          className={cn(
            "flex min-h-28 flex-col items-center justify-center gap-2 rounded-[2px] border border-dashed px-4 py-5 text-center transition-colors",
            dragging
              ? "border-primary bg-primary/10"
              : "border-input bg-muted/15 hover:border-primary/70 hover:bg-muted/30",
          )}
        >
          {uploading ? (
            <Loader2 className="size-6 animate-spin text-primary" />
          ) : selectedFilename ? (
            <FileSpreadsheet className="size-6 text-primary" />
          ) : (
            <Upload className="size-6 text-muted-foreground" />
          )}
          <div className="text-xs font-medium text-foreground">
            {selectedFilename ? `已选择：${selectedFilename}` : FILE_DROPZONE_TEXT[kind]}
          </div>
          <div className="text-[11px] text-muted-foreground">
            支持格式：{FILE_ACCEPT_MAP[kind]}
          </div>
        </button>

        {kind === "csv" ? (
          <p className="text-[11px] text-muted-foreground">
            提示：CSV 文件必须为 UTF-8 编码（如遇乱码请另存为 CSV UTF-8）
          </p>
        ) : null}

        {fileError ? (
          <p role="alert" className="text-xs text-destructive">
            {fileError || (kind === "csv" ? CSV_UTF8_ERROR_MESSAGE : "")}
          </p>
        ) : null}
      </div>

      <div className="flex flex-col gap-1 rounded-[2px] border border-border bg-muted/10 p-2.5">
        <div className="flex items-center gap-2">
          <input
            id="file-copy-to-root"
            type="checkbox"
            checked={copyPolicy.checked}
            disabled={copyPolicy.disabled}
            readOnly
          />
          <Label htmlFor="file-copy-to-root" className="text-xs">
            是否拷贝数据文件到项目根目录
          </Label>
        </div>
        <p className="text-[11px] text-muted-foreground">{FILE_COPY_TO_ROOT_NOTE}</p>
      </div>

      {previewTables.length > 0 && activeTable ? (
        <div className="flex flex-col gap-1.5 rounded-[2px] border border-border p-2">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <span className="text-[11px] font-medium text-foreground">
              数据预览 ({previewTables.length} 张表)
            </span>
            {previewTables.length > 1 ? (
              <div className="flex flex-wrap gap-1">
                {previewTables.map((tbl, idx) => (
                  <Button
                    key={tbl.id}
                    type="button"
                    size="xs"
                    variant={activePreviewIdx === idx ? "default" : "outline"}
                    onClick={() => setActivePreviewIdx(idx)}
                  >
                    {tbl.name}
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
          <div className="max-h-36 overflow-auto rounded-[2px] border border-border">
            <table className="w-full border-collapse text-left text-[11px]">
              <thead className="sticky top-0 bg-muted">
                <tr>
                  {activeTable.columns.map((c) => (
                    <th key={c} className="border-b border-r border-border px-2 py-1 font-medium">
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {previewRows.map((row, rIdx) => (
                  <tr key={`file_prev_${rIdx}`} className="border-b border-border/50">
                    {activeTable.columns.map((c) => (
                      <td key={c} className="max-w-[140px] truncate border-r border-border/50 px-2 py-1">
                        {row[c] === undefined || row[c] === null ? "" : String(row[c])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="flex justify-end gap-2 border-t border-border pt-3">
        <Button type="button" variant="outline" size="sm" onClick={onCancel}>
          取消
        </Button>
        <Button type="button" size="sm" onClick={handleConfirm} disabled={uploading}>
          确定
        </Button>
      </div>
    </div>
  )
}
