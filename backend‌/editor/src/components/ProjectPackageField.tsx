import { useEffect, useId, useRef, useState } from "react"
import type { InspectProject, ProjectInspection } from "@/lib/projectDependencies"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import type { PortableOptions } from "@/lib/portableProject"

export function useProjectPackage() {
  const [includeAssets, setIncludeAssets] = useState(false)
  const [progress, setProgress] = useState("")
  const [missing, setMissing] = useState<string[]>([])
  const [replacements, setReplacements] = useState(new Map<string, File>())
  const options: PortableOptions | undefined = includeAssets
    ? { replacements, onProgress: setProgress, onMissing: setMissing }
    : undefined
  return { includeAssets, setIncludeAssets, missing, setMissing, replacements, setReplacements, progress, setProgress, options }
}

function CheckDependencies({ getProject, state, disabled }: {
  getProject: InspectProject
  state: ReturnType<typeof useProjectPackage>
  disabled: boolean
}) {
  const [report, setReport] = useState<ProjectInspection>()
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState("")
  const current = useRef<AbortController | null>(null)
  useEffect(() => () => current.current?.abort(), [])
  async function check() {
    const controller = new AbortController()
    current.current = controller
    setChecking(true)
    setReport(undefined)
    setError("")
    try {
      const { inspectProject } = await import("@/lib/projectDependencies")
      const result = await inspectProject(await getProject(), controller.signal)
      if (!controller.signal.aborted) setReport(result)
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "检查失败，请重试。")
    } finally {
      if (current.current === controller) {
        current.current = null
        setChecking(false)
      }
    }
  }
  const missing = report?.assets.filter(item => item.status === "missing").map(item => item.url) ?? []
  const bytes = report?.assets.reduce((sum, item) => sum + (item.bytes ?? 0), 0) ?? 0
  return <div className="flex flex-col gap-1.5 text-xs">
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" size="xs" variant="outline" disabled={disabled}
        onClick={() => checking ? current.current?.abort() : void check()}>
        {checking ? "停止检查" : "检查素材与引用"}
      </Button>
      {report && <span>本地 {report.assets.length} 项 · 其他链接 {report.remoteCount} 项</span>}
    </div>
    {error && <p role="alert" className="text-destructive">{error}</p>}
    {report && <>
      <details className="min-w-0 break-all">
        <summary className="cursor-pointer">
          已知大小 {(bytes / 1048576).toFixed(1)} MB · 缺失 {missing.length} 项 · 引用问题 {report.issues.length} 项
        </summary>
        <ul className="mt-1 flex max-h-36 flex-col gap-1 overflow-auto text-muted-foreground">
          {report.issues.map(text => <li className="text-destructive" key={text}>{text}</li>)}
          {report.assets.map(item => <li className={item.status === "missing" ? "text-destructive" : ""} key={item.url}>
            {item.status === "found" ? "可读取" : item.status === "missing" ? "缺失" : "待打包确认"} · {item.url.split(/[?#]/)[0]}
          </li>)}
        </ul>
      </details>
      <p className="text-[11px] text-muted-foreground">
        只检查本地素材路径和三维引用。外部服务需自行核对。导出 ZIP 时会逐项读取本地素材。
      </p>
      {!!missing.length && <Button type="button" size="xs" variant="outline" disabled={disabled}
        onClick={() => { state.setIncludeAssets(true); state.setMissing(missing) }}>为 ZIP 补选缺失素材</Button>}
    </>}
  </div>
}

export function ProjectPackageField({
  state, disabled, deploy = false, getProject,
}: { state: ReturnType<typeof useProjectPackage>; disabled: boolean; deploy?: boolean; getProject?: InspectProject }) {
  const id = useId()
  return (
    <FieldGroup className="gap-2">
      <Field className="gap-1.5 rounded-md border bg-background/60 p-3">
        <FieldLabel htmlFor={id} className="cursor-pointer text-xs">
          <Checkbox
            id={id}
            checked={state.includeAssets}
            disabled={disabled}
            onCheckedChange={next => {
              state.setIncludeAssets(next === true)
              state.setProgress("")
            }}
          />
          {deploy ? "部署文件打包本地素材 (.zip)" : "打包本地素材 (.zip)"}
        </FieldLabel>
        <FieldDescription className="text-[11px]">
          {state.includeAssets
            ? "检查并打包套件和已上传的模型、图片、音视频等素材，限 256 MB。外部链接、直播与数据服务需要另行配置。"
            : "仅导出 .dtpj 时保留原素材路径。迁移到其他工作台时，建议勾选此项。"}
        </FieldDescription>
        {getProject && <CheckDependencies getProject={getProject} state={state} disabled={disabled} />}
        {state.includeAssets && state.progress && (
          <output className="text-xs text-muted-foreground">{state.progress}</output>
        )}
      </Field>
      {state.includeAssets && state.missing.length > 0 && (
        <div className="flex max-h-44 flex-col gap-2 overflow-auto rounded-md border p-2">
          <p className="text-xs">为缺失项补选同格式文件，再次导出。仅替换包内素材。</p>
          {state.missing.map((url, index) => (
            <Field className="gap-1" key={url}>
              <FieldLabel htmlFor={id + index} className="break-all text-xs">{url.split("?")[0]}</FieldLabel>
              <Input id={id + index} type="file" disabled={disabled} className="h-8 text-xs"
                onChange={event => {
                  const file = event.target.files?.[0]
                  const next = new Map(state.replacements)
                  if (file) next.set(url, file)
                  else next.delete(url)
                  state.setReplacements(next)
                }}
              />
            </Field>
          ))}
        </div>
      )}
    </FieldGroup>
  )
}
