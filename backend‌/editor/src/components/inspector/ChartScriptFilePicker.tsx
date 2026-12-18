import { useEffect, useRef, useState } from "react"
import { RefreshCw, X } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select"
import { behaviorFilesApi, type BehaviorFileItem } from "@/lib/api"
import { parseTwinExtensionLanguage } from "@/lib/cesiumCompatBridge"
import type { DevScriptEntry } from "@/lib/editorTypes"

export function attachChartScriptFile(script: DevScriptEntry, file: BehaviorFileItem): DevScriptEntry {
  const isLuaFile = /\.lua$/i.test(file.relativePath.trim())
  const inferredLang = isLuaFile
    ? "lua54"
    : parseTwinExtensionLanguage({ code: file.content })
  const { language: _prevLanguage, ...rest } = script
  void _prevLanguage
  return {
    ...rest,
    fileName: file.relativePath,
    code: file.content,
    ...(inferredLang === "lua54" ? { language: "lua54" as const } : {}),
  }
}

export function ChartScriptFilePicker({
  projectId, script, disabled, onChange, onSeedFile,
}: {
  projectId?: string
  script: DevScriptEntry
  disabled: boolean
  onChange: (next: DevScriptEntry) => void
  onSeedFile?: (relativePath: string, content: string) => void
}) {
  const [refresh, setRefresh] = useState(0)
  const fetchKey = projectId ? `${projectId}:${refresh}` : null
  const [loadState, setLoadState] = useState<{
    key: string | null
    files: BehaviorFileItem[]
    error: string
  }>({ key: null, files: [], error: "" })
  const latestScript = useRef(script)
  const latestOnChange = useRef(onChange)
  const latestOnSeedFile = useRef(onSeedFile)
  const pendingRefresh = useRef<{ projectId: string; id: string; path: string; code: string } | null>(null)
  const seededRef = useRef<Set<string>>(new Set())

  useEffect(() => {
    latestScript.current = script
    latestOnChange.current = onChange
    latestOnSeedFile.current = onSeedFile
  })

  useEffect(() => {
    if (!projectId || !fetchKey) return
    const controller = new AbortController()
    behaviorFilesApi.list(projectId, controller.signal).then((result) => {
      if (controller.signal.aborted) return
      const latest = latestScript.current
      const seedKey = latest.fileName ? `${projectId}:${latest.fileName}` : ""
      let nextFiles = result.files
      if (
        latest.id === "gradient-stack-demo"
        && latest.fileName === "code/EchartsDemo1.js"
        && latest.code.trim().length > 0
        && !result.files.some((item) => item.relativePath === latest.fileName)
        && !seededRef.current.has(seedKey)
      ) {
        seededRef.current.add(seedKey)
        nextFiles = [...result.files, { relativePath: latest.fileName, content: latest.code, updatedAtMs: Date.now() }]
        if (latestOnSeedFile.current) {
          latestOnSeedFile.current(latest.fileName, latest.code)
        } else {
          void behaviorFilesApi.upsert(projectId, latest.fileName, { content: latest.code }).catch(() => {})
        }
      }
      setLoadState({ key: fetchKey, files: nextFiles, error: "" })
      const pending = pendingRefresh.current
      pendingRefresh.current = null
      const file = pending && nextFiles.find((item) => item.relativePath === pending.path)
      if (file && pending && pending.projectId === projectId && latest.id === pending.id && latest.fileName === pending.path && latest.code === pending.code) {
        latestOnChange.current(attachChartScriptFile(latest, file))
      }
    }).catch((reason: unknown) => {
      if (!controller.signal.aborted) {
        pendingRefresh.current = null
        setLoadState((prev) => ({
          key: fetchKey,
          files: prev.files,
          error: reason instanceof Error ? reason.message : "无法读取代码文件",
        }))
      }
    })
    return () => controller.abort()
  }, [projectId, fetchKey])

  const files = projectId ? loadState.files : []
  const loading = Boolean(fetchKey) && loadState.key !== fetchKey
  const error = loadState.key === fetchKey ? loadState.error : ""

  const current = script.fileName?.trim() || ""
  const missing = current && !files.some((file) => file.relativePath === current)
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1.5">
        <span className="shrink-0 text-[11px] text-muted-foreground">代码文件</span>
        <Select
          value={current || "__none__"}
          disabled={disabled || !projectId || loading}
          onValueChange={(path) => {
            const file = files.find((item) => item.relativePath === path)
            if (file) onChange(attachChartScriptFile(script, file))
          }}
        >
          <SelectTrigger size="sm" aria-label="选择图表代码文件" className="h-6 min-w-0 flex-1 rounded-[2px] text-[11px] data-[size=sm]:h-6">
            <SelectValue placeholder={script.code ? "内联脚本" : "点击选择文件"} />
          </SelectTrigger>
          <SelectContent position="popper" align="end">
            <SelectGroup>
              <SelectItem value="__none__" disabled className="text-xs">{script.code ? "内联脚本" : "点击选择文件"}</SelectItem>
              {missing ? <SelectItem value={current} disabled className="text-xs">{current}（文件不存在）</SelectItem> : null}
              {files.map((file) => <SelectItem key={file.relativePath} value={file.relativePath} className="text-xs">{file.relativePath}</SelectItem>)}
              {!loading && files.length === 0 && !missing ? <SelectItem value="__empty__" disabled className="text-xs">暂无代码文件</SelectItem> : null}
            </SelectGroup>
          </SelectContent>
        </Select>
        {current ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            disabled={disabled}
            aria-label="清除代码文件"
            onClick={() => {
              const { language: _prevLanguage, ...rest } = script
              void _prevLanguage
              onChange({ ...rest, fileName: "", code: "" })
            }}
          >
            <X aria-hidden="true" />
          </Button>
        ) : null}
        <Button type="button" variant="ghost" size="icon-xs" disabled={disabled || !projectId || loading} aria-label="刷新代码文件列表" onClick={() => {
          pendingRefresh.current = projectId && current ? { projectId, id: script.id, path: current, code: script.code } : null
          setRefresh((value) => value + 1)
        }}>
          <RefreshCw aria-hidden="true" />
        </Button>
      </div>
      {error ? <p role="alert" className="text-[11px] text-destructive">{error}</p> : null}
    </div>
  )
}
