import { useId, useMemo, useState, type ChangeEvent, type FormEvent, type ReactNode } from "react"
import { CheckCircle2, CircleAlert, Copy, Download, ExternalLink, FileUp, Link2, Send } from "lucide-react"
import { ProjectPackageField, useProjectPackage } from "@/components/ProjectPackageField"
import type { PortableOptions, ProjectPackage } from "@/lib/portableProject"
import { scanProjectAssets, type AssetCheckIssue } from "@/components/modals/AssetCheckModal"
import {
  DeploymentSettingsFields,
  defaultDeploymentSettings,
  normalizeDeploymentSettings,
} from "@/components/modals/DeploymentSettingsFields"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group"
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Spinner } from "@/components/ui/spinner"
import { deploymentApi, editorUrl, projectsApi, type DeploymentSettingsConfig, type ProjectWithExtras } from "@/lib/api"
import type { EditableBoard, EditableScene } from "@/lib/editorTypes"
import { errorText, publishedUrl, type Project, type ProjectBoard, type Scene } from "@/lib/projects"
import { cn } from "@/lib/utils"
import { recordLocalHistorySnapshot, toDeploymentDefaultsPatch } from "@/lib/workspaceSettings"

export type ProjectCommand = "rename" | "tags" | "move" | "delete" | "publish" | "export-dtpj" | "purge"
export type ProjectAction =
  | { kind: "folder" }
  | { kind: "import-dtpj" }
  | { kind: "empty-trash" }
  | { kind: ProjectCommand; project: Project | ProjectWithExtras }
export type WorkspaceAction =
  | { kind: "project" }
  | { kind: "duplicate"; project: Project }
  | { kind: "export"; project: Project }
  | { kind: "restore"; project: Project }
  | { kind: "pin"; project: Project }
  | { kind: "edit-data"; project: Project }
  | { kind: "replace-api-domain"; project: Project }
  | ProjectAction

type MoveOption = { id: string; label: string }
type SubmitAction = (
  action: ProjectAction,
  value: string,
  deployment?: DeploymentSettingsConfig,
) => Promise<Project | void>

const titles: Record<ProjectAction["kind"], string> = {
  folder: "新建文件夹",
  rename: "重命名",
  tags: "编辑标签",
  move: "移动到文件夹",
  delete: "删除项目",
  publish: "发布项目",
  "export-dtpj": "导出项目文件 (.dtpj / .zip)",
  "import-dtpj": "导入项目文件 (.dtpj / .zip)",
  purge: "永久删除项目",
  "empty-trash": "清空回收站",
}

const labels: Record<ProjectAction["kind"], string> = {
  folder: "创建文件夹",
  rename: "保存名称",
  tags: "保存标签",
  move: "移动",
  delete: "删除",
  publish: "发布",
  "export-dtpj": "导出",
  "import-dtpj": "导入",
  purge: "删除",
  "empty-trash": "清空",
}

function initialValue(action: ProjectAction) {
  if (!("project" in action)) return ""
  if (action.kind === "rename") return action.project.name
  if (action.kind === "tags") return action.project.tags.join("，")
  if (action.kind === "move") return action.project.folderId ?? "root"
  return ""
}

const B7_BLOCK_MESSAGE =
  "当前项目包含测试影像，测试影像禁止用于生产发布或部署导出，请先替换为正式影像服务。"

function toEditableScene(scene: Scene): EditableScene {
  return {
    ...scene,
    cuboids: (scene.cuboids ?? []).map((cuboid, idx) => ({
      ...cuboid,
      id: cuboid.id || `layer-${idx + 1}`,
      twinScene: cuboid.twinScene ? toEditableScene(cuboid.twinScene) : cuboid.twinScene,
    })),
  }
}

function toEditableBoard(board: ProjectBoard): EditableBoard {
  return {
    ...board,
    scene: toEditableScene(board.scene),
    settings: board.scene.settings,
  }
}

export function collectPublishB7Errors(
  project: ProjectWithExtras | null,
  options?: {
    boards?: EditableBoard[]
    foreboard?: EditableBoard | null
    backboard?: EditableBoard | null
    hasTestImagery?: boolean
  },
): AssetCheckIssue[] {
  const resolvedBoards: EditableBoard[] = options?.boards
    ? options.boards
    : project?.boards?.length
      ? project.boards.map(toEditableBoard)
      : project?.scene
        ? [
            {
              id: project.id || "board-1",
              name: project.name || "看板 1",
              scene: toEditableScene(project.scene),
              settings: project.scene.settings,
            },
          ]
        : []
  const rawFore =
    options?.boards !== undefined
      ? options.boards[0]?.scene?.foreboard
      : (project?.boards?.[0]?.scene?.foreboard ?? project?.scene?.foreboard)
  const rawBack =
    options?.boards !== undefined
      ? options.boards[0]?.scene?.backboard
      : (project?.boards?.[0]?.scene?.backboard ?? project?.scene?.backboard)
  const resolvedFore =
    options?.foreboard !== undefined
      ? options.foreboard
      : rawFore
        ? {
            id: `${project?.id || "board"}-fore`,
            name: "前景看板",
            scene: toEditableScene(rawFore),
            settings: rawFore.settings,
          }
        : null
  const resolvedBack =
    options?.backboard !== undefined
      ? options.backboard
      : rawBack
        ? {
            id: `${project?.id || "board"}-back`,
            name: "背景看板",
            scene: toEditableScene(rawBack),
            settings: rawBack.settings,
          }
        : null

  const issues = scanProjectAssets(
    resolvedBoards,
    resolvedFore,
    resolvedBack,
    project?.dataSources ?? [],
    { mode: "production" },
  ).filter((issue) => issue.severity === "error" && issue.category === "GIS底图")

  const seenForeScenes = new Set<Scene>()
  const seenBackScenes = new Set<Scene>()
  if (options?.foreboard === undefined && rawFore) seenForeScenes.add(rawFore)
  if (options?.backboard === undefined && rawBack) seenBackScenes.add(rawBack)

  const extraStacks: Array<{
    id: string
    name: string
    isPrimary: boolean
    fore?: Scene | null
    back?: Scene | null
  }> = []
  if (options?.boards === undefined) {
    for (const [idx, board] of (project?.boards ?? []).entries()) {
      extraStacks.push({
        id: board.id || `board-${idx + 1}`,
        name: board.name || `看板 ${idx + 1}`,
        isPrimary: idx === 0,
        fore: board.scene?.foreboard,
        back: board.scene?.backboard,
      })
    }
    if (project?.scene) {
      extraStacks.push({
        id: project.id || "project-scene",
        name: project.name || "当前项目",
        isPrimary: true,
        fore: project.scene.foreboard,
        back: project.scene.backboard,
      })
    }
  }
  for (const [idx, board] of resolvedBoards.entries()) {
    extraStacks.push({
      id: board.id || `resolved-board-${idx + 1}`,
      name: board.name || `看板 ${idx + 1}`,
      isPrimary: idx === 0,
      fore: board.scene?.foreboard,
      back: board.scene?.backboard,
    })
  }

  for (const entry of extraStacks) {
    const foreOverridden = entry.isPrimary && options?.foreboard !== undefined
    if (!foreOverridden && entry.fore && !seenForeScenes.has(entry.fore)) {
      seenForeScenes.add(entry.fore)
      const extraFore: EditableBoard = {
        id: `${entry.id}-fore`,
        name: `${entry.name} · 前景看板`,
        scene: toEditableScene(entry.fore),
        settings: entry.fore.settings,
      }
      const foreIssues = scanProjectAssets([], extraFore, null, project?.dataSources ?? [], {
        mode: "production",
      }).filter((issue) => issue.severity === "error" && issue.category === "GIS底图")
      for (const issue of foreIssues) {
        issues.push({ ...issue, id: `${entry.id}-fore-${issue.id}` })
      }
    }
    const backOverridden = entry.isPrimary && options?.backboard !== undefined
    if (!backOverridden && entry.back && !seenBackScenes.has(entry.back)) {
      seenBackScenes.add(entry.back)
      const extraBack: EditableBoard = {
        id: `${entry.id}-back`,
        name: `${entry.name} · 背景看板`,
        scene: toEditableScene(entry.back),
        settings: entry.back.settings,
      }
      const backIssues = scanProjectAssets([], null, extraBack, project?.dataSources ?? [], {
        mode: "production",
      }).filter((issue) => issue.severity === "error" && issue.category === "GIS底图")
      for (const issue of backIssues) {
        issues.push({ ...issue, id: `${entry.id}-back-${issue.id}` })
      }
    }
  }

  if (options?.hasTestImagery && issues.length === 0) {
    issues.push({
      id: "b7-active-test-imagery",
      severity: "error",
      boardId: resolvedBoards[0]?.id ?? project?.id ?? "board-1",
      boardName: resolvedBoards[0]?.name ?? project?.name ?? "当前项目",
      role: "board",
      category: "GIS底图",
      message: "当前项目使用了内置测试影像，测试影像禁止用于生产发布或部署导出",
    })
  }
  return issues
}

export async function executeWithB7Guard(
  b7Errors: AssetCheckIssue[],
  run: () => Promise<void>,
): Promise<{ blocked: boolean; message?: string }> {
  if (b7Errors.length > 0) {
    return { blocked: true, message: B7_BLOCK_MESSAGE }
  }
  await run()
  return { blocked: false }
}

export type ProjectDialogProps = {
  action: ProjectAction
  destinations: MoveOption[]
  onClose: () => void
  onSubmit: SubmitAction
  onExportDeployment?: (deployment: DeploymentSettingsConfig, portable?: PortableOptions) => Promise<void> | void
  boards?: EditableBoard[]
  foreboard?: EditableBoard | null
  backboard?: EditableBoard | null
  hasTestImagery?: boolean
  folderId?: string | null
}

export function ProjectDialogBody({
  action,
  destinations,
  onClose,
  onSubmit,
  onExportDeployment,
  boards,
  foreboard,
  backboard,
  hasTestImagery,
  folderId,
  defaultDeploymentTab,
  renderHeader,
  onBusyChange,
  onPublishedChange,
}: ProjectDialogProps & {
  defaultDeploymentTab?: "basic" | "advanced" | "offline" | "cloud"
  renderHeader?: (info: { title: string; description: string }) => ReactNode
  onBusyChange?: (busy: boolean) => void
  onPublishedChange?: (published: boolean) => void
}) {
  const project = "project" in action ? (action.project as ProjectWithExtras) : null
  const [value, setValue] = useState(() => initialValue(action))
  const [deployment, setDeployment] = useState<DeploymentSettingsConfig>(() => {
    const projectSettings = project?.projectSettings ?? project?.settings
    const hasExplicitDeployment = Boolean(project?.deployment || projectSettings?.deployment)
    const mergedSettings =
      project?.deployment && !projectSettings?.deployment
        ? { ...projectSettings, deployment: project.deployment }
        : projectSettings
    const base = defaultDeploymentSettings(mergedSettings)
    if (hasExplicitDeployment) return base
    const workspacePatch = toDeploymentDefaultsPatch()
    return Object.keys(workspacePatch).length > 0 ? { ...base, ...workspacePatch } : base
  })
  const [published, setPublished] = useState<Project | null>(null)
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState("")
  const [convertDynamicToStatic, setConvertDynamicToStatic] = useState(false)
  const [importFileBytes, setImportFileBytes] = useState<Uint8Array | null>(null)
  const packageState = useProjectPackage()
  const [archive, setArchive] = useState<ProjectPackage | null>(null)
  const [importFileName, setImportFileName] = useState("")
  const [customProjectName, setImportProjectName] = useState<string | null>(null)
  const importProjectName = customProjectName ??
    (archive?.name.trim() || importFileName.replace(/\.(?:dtpj|zip)$/i, "")).slice(0, 120)
  const [openAfterImport, setOpenAfterImport] = useState(true)
  const [restoreDynamicSources, setRestoreDynamicSources] = useState(true)
  const staticSnapshotCheckboxId = useId()
  const importFileInputId = useId()
  const openAfterImportId = useId()
  const restoreDynamicId = useId()
  const isName = action.kind === "rename" || action.kind === "folder"
  const isPublish = action.kind === "publish"
  const isExportDtpj = action.kind === "export-dtpj"
  const isImportDtpj = action.kind === "import-dtpj"
  const isDestructive = action.kind === "delete" || action.kind === "purge" || action.kind === "empty-trash"
  const heading =
    action.kind === "delete" && project?.kind === "folder"
      ? "删除文件夹"
      : action.kind === "purge" && project?.kind === "folder"
        ? "永久删除文件夹"
        : titles[action.kind]
  const slug = published?.publishedSlug ?? project?.publishedSlug
  const link = isPublish && slug ? publishedUrl(slug) : null

  const b7Errors = useMemo(() => {
    if (!isPublish || published) return []
    return collectPublishB7Errors(project, { boards, foreboard, backboard, hasTestImagery })
  }, [isPublish, published, project, boards, foreboard, backboard, hasTestImagery])
  const hasB7Block = isPublish && !published && b7Errors.length > 0

  const dialogTitle = published ? "发布成功" : heading
  const dialogDescription =
    action.kind === "folder"
      ? "在当前位置创建文件夹。"
      : action.kind === "rename"
        ? `修改「${project?.name}」的名称。`
        : action.kind === "tags"
          ? `整理「${project?.name}」的标签。`
          : action.kind === "move"
            ? `为「${project?.name}」选择目标位置。`
            : action.kind === "delete"
              ? project?.kind === "folder"
                ? `是否将该文件夹放入回收站? 「${project.name}」及其内部条目可在回收站中恢复。`
                : `是否将该项目放入回收站? 「${project?.name}」移入回收站后可在回收站恢复。`
              : action.kind === "purge"
                ? `确认永久删除「${project?.name}」？删除后将无法恢复。`
                : action.kind === "empty-trash"
                  ? "确认清空回收站？清空后所有项目与文件夹将被永久删除且无法恢复。"
                  : action.kind === "export-dtpj"
                    ? `将「${project?.name}」导出为 .dtpj 或含本地素材的 ZIP。`
                    : action.kind === "import-dtpj"
                      ? "请选择 .dtpj 文件或工作台导出的 ZIP 工程包。"
                      : published
                        ? `「${published.name}」现在可以通过下方链接直接打开。`
                        : `发布「${project?.name}」当前已保存的场景，访客可通过链接打开独立渲染页。`

  function updateBusy(nextBusy: boolean) {
    setBusy(nextBusy)
    onBusyChange?.(nextBusy)
  }

  async function handleImportFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    setImportFileBytes(null)
    setImportFileName("")
    setArchive(null)
    setError("")
    packageState.setProgress("")
    if (!file) return
    updateBusy(true)
    try {
      if (file.size > 256 * 1024 * 1024) throw new Error("工程包上限为 256 MB。")
      const buf = await file.arrayBuffer()
      const bytes = new Uint8Array(buf)
      if (bytes.byteLength < 8) {
        setImportFileBytes(null)
        setImportFileName("")
        setError("所选文件为空或不完整，请重新选择 .dtpj 文件或 ZIP 工程包。")
        return
      }
      const magic = String.fromCharCode(bytes[4] ?? 0, bytes[5] ?? 0, bytes[6] ?? 0, bytes[7] ?? 0)
      if (magic !== "DTPJ") {
        const { isProjectPackage, readProjectPackage } = await import("@/lib/portableProject")
        if (isProjectPackage(bytes)) {
          const parsed = readProjectPackage(bytes)
          setArchive(parsed)
          setImportFileBytes(parsed.snapshot)
          setImportFileName(file.name)
          return
        }
        setImportFileBytes(null)
        setImportFileName("")
        setError("无法识别项目格式，请选择 .dtpj 文件或工作台导出的 ZIP 工程包。")
        return
      }
      setImportFileBytes(bytes)
      setImportFileName(file.name)
      setError("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取工程文件失败，请重新选择。")
    } finally {
      updateBusy(false)
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || (isName && !value.trim())) return
    if (isImportDtpj && !importFileBytes?.byteLength) {
      setError("请先选择 .dtpj 文件或 ZIP 工程包。")
      return
    }
    if (hasB7Block) {
      setError(B7_BLOCK_MESSAGE)
      return
    }
    updateBusy(true)
    setError("")
    try {
      if (isExportDtpj && project) {
        await projectsApi.exportDtpj(project.id, { convertDynamicToStatic, portable: packageState.options })
        recordLocalHistorySnapshot({
          projectId: project.id,
          label: `导出项目文件：${project.name}`,
          boardCount: project.boards?.length ?? 1,
          revision: project.draftRevision,
        })
        onClose()
        return
      }
      if (isImportDtpj && importFileBytes) {
        const snapshot = archive
          ? await (await import("@/lib/portableProject")).restoreProjectPackage(
              archive, projectsApi.uploadAsset, packageState.setProgress,
            )
          : importFileBytes
        const imported = await projectsApi.importDtpj(snapshot, {
          restoreDynamicSources,
          name: importProjectName.trim() || undefined,
          ...(folderId ? { folderId } : {}),
        })
        await onSubmit(action, imported.id)
        if (openAfterImport) {
          window.location.assign(editorUrl(imported.id))
        } else {
          onClose()
        }
        return
      }
      const outcome = await executeWithB7Guard(b7Errors, async () => {
        const nextDeployment = isPublish ? normalizeDeploymentSettings(deployment) : undefined
        const result = await onSubmit(action, value, nextDeployment)
        if (isPublish && result) {
          recordLocalHistorySnapshot({
            projectId: result.id,
            label: `发布快照：${result.name}`,
            boardCount: result.boards?.length ?? 1,
            revision: result.draftRevision,
          })
          setPublished(result)
          onPublishedChange?.(true)
        } else {
          onClose()
        }
      })
      if (outcome.blocked && outcome.message) {
        setError(outcome.message)
      }
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      updateBusy(false)
    }
  }

  async function handleExportOffline() {
    if (!project || busy) return
    if (hasB7Block) {
      setError(B7_BLOCK_MESSAGE)
      return
    }
    updateBusy(true)
    setError("")
    try {
      const outcome = await executeWithB7Guard(b7Errors, async () => {
        const normalized = normalizeDeploymentSettings(deployment)
        if (onExportDeployment) {
          await onExportDeployment(normalized, packageState.options)
        } else {
          const baseSettings = project.projectSettings ?? project.settings
          await deploymentApi.download(project.id, {
            portable: packageState.options,
            name: project.name,
            boards: project.boards,
            settings: { ...baseSettings, deployment: normalized },
            deployment: normalized,
          })
        }
      })
      if (outcome.blocked && outcome.message) {
        setError(outcome.message)
      }
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      updateBusy(false)
    }
  }

  async function copyLink() {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
    } catch {
      document.querySelector<HTMLInputElement>("#published-link")?.select()
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex min-h-0 flex-1 flex-col">
      {renderHeader ? (
        renderHeader({ title: dialogTitle, description: dialogDescription })
      ) : (
        <div className="flex shrink-0 flex-col gap-1 border-b border-border px-5 py-3.5 pr-11">
          <h2 className="font-heading text-sm leading-none font-semibold text-foreground">{dialogTitle}</h2>
          <p className="text-xs text-muted-foreground">{dialogDescription}</p>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4 text-xs">
        {hasB7Block && (
          <Alert variant="destructive" data-testid="b7-production-block">
            <CircleAlert />
            <AlertTitle className="text-xs">内置测试影像禁止用于生产发布或部署导出</AlertTitle>
            <AlertDescription className="grid gap-1 text-xs">
              <span>{B7_BLOCK_MESSAGE}</span>
              {b7Errors.map((issue) => (
                <span key={issue.id} className="text-[11px]">
                  · {issue.boardName}：{issue.message}
                </span>
              ))}
            </AlertDescription>
          </Alert>
        )}

        {(isName || action.kind === "tags" || action.kind === "move" || link) && (
          <FieldGroup className="gap-3.5">
            {isName && (
              <Field>
                <FieldLabel htmlFor="project-value" className="text-xs">
                  {action.kind === "folder" ? "文件夹名称" : "名称"}
                </FieldLabel>
                <Input
                  id="project-value"
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  placeholder={action.kind === "folder" ? "例如：项目归档" : "输入项目名称"}
                  maxLength={120}
                  required
                  disabled={busy}
                  className="h-8 text-xs"
                />
              </Field>
            )}
            {action.kind === "tags" && (
              <Field>
                <FieldLabel htmlFor="project-value" className="text-xs">标签</FieldLabel>
                <Input
                  id="project-value"
                  value={value}
                  onChange={(event) => setValue(event.target.value)}
                  placeholder="例如：园区，3D，展示"
                  disabled={busy}
                  className="h-8 text-xs"
                />
                <FieldDescription className="text-[11px]">用逗号分隔标签，每个标签最多 24 个字符。</FieldDescription>
              </Field>
            )}
            {action.kind === "move" && (
              <Field>
                <FieldLabel htmlFor="project-value" className="text-xs">目标位置</FieldLabel>
                <Select value={value} onValueChange={setValue} disabled={busy}>
                  <SelectTrigger id="project-value" className="h-8 w-full text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper">
                    <SelectGroup>
                      <SelectItem value="root">我的项目</SelectItem>
                      {destinations.map((destination) => (
                        <SelectItem key={destination.id} value={destination.id}>
                          {destination.label}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
            )}
            {link && (
              <Field>
                <FieldLabel htmlFor="published-link" className="text-xs">发布链接</FieldLabel>
                <InputGroup className="h-8 bg-background/60">
                  <InputGroupAddon>
                    <Link2 aria-hidden="true" />
                  </InputGroupAddon>
                  <InputGroupInput id="published-link" readOnly value={link} className="font-mono text-xs" />
                  <InputGroupAddon align="inline-end">
                    <InputGroupButton type="button" className="text-xs" onClick={() => void copyLink()} aria-label="复制发布链接">
                      <Copy data-icon="inline-start" />
                      {copied ? "已复制" : "复制"}
                    </InputGroupButton>
                  </InputGroupAddon>
                </InputGroup>
              </Field>
            )}
          </FieldGroup>
        )}

        {isExportDtpj && (
          <div className="flex flex-col gap-3">
            <ProjectPackageField state={packageState} disabled={busy}
              getProject={project ? () => projectsApi.get(project.id) : undefined} />
            <label
              htmlFor={staticSnapshotCheckboxId}
              className="flex cursor-pointer items-start gap-2.5 rounded-md border border-border bg-background/60 p-3 text-xs"
            >
              <Checkbox
                id={staticSnapshotCheckboxId}
                checked={convertDynamicToStatic}
                disabled={busy}
                onCheckedChange={(checked) => setConvertDynamicToStatic(checked === true)}
                className="mt-0.5"
              />
              <span className="grid gap-1">
                <span className="font-medium text-foreground">
                  是否将动态数据源转换为静态数据源（适用于数据库和 API）
                </span>
                <span className="text-[11px] text-muted-foreground">
                  开启后将每个动态数据表前 100 行数据快照内嵌为静态表，便于离线携带与分享。
                </span>
              </span>
            </label>
          </div>
        )}

        {isImportDtpj && (
          <FieldGroup className="gap-3.5">
            <Field>
              <FieldLabel htmlFor={importFileInputId} className="text-xs">选择 .dtpj 文件或 .zip 工程包</FieldLabel>
              <Input
                id={importFileInputId}
                type="file"
                accept=".dtpj,.zip,application/zip,application/x-flatbuffers"
                disabled={busy}
                onChange={(e) => void handleImportFileChange(e)}
                className="h-9 cursor-pointer py-1.5 text-xs"
              />
              {importFileName && (
                <FieldDescription className="text-[11px]">
                  {archive
                    ? importFileName + " · " + archive.entries.length + " 项素材已校验，导入时写入当前工作台。外部或未打包链接 " + archive.remoteCount + " 项。"
                    : importFileName + "（" + Math.max(1, Math.round((importFileBytes?.byteLength ?? 0) / 1024)) + " KB）"}
                </FieldDescription>
              )}
            </Field>
            <Field>
              {archive && busy && <output className="text-xs text-muted-foreground">{packageState.progress}</output>}
              <FieldLabel htmlFor="import-project-name" className="text-xs">项目名称（可选）</FieldLabel>
              <Input
                id="import-project-name"
                value={importProjectName}
                onChange={(e) => setImportProjectName(e.target.value)}
                placeholder="默认使用项目文件内原名称"
                maxLength={120}
                disabled={busy}
                className="h-8 text-xs"
              />
            </Field>
            <div className="grid gap-2">
              <label
                htmlFor={openAfterImportId}
                className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
              >
                <Checkbox
                  id={openAfterImportId}
                  checked={openAfterImport}
                  disabled={busy}
                  onCheckedChange={(checked) => setOpenAfterImport(checked === true)}
                />
                <span>打开项目文件</span>
              </label>
              <label
                htmlFor={restoreDynamicId}
                className="flex cursor-pointer items-center gap-2 text-xs text-foreground"
              >
                <Checkbox
                  id={restoreDynamicId}
                  checked={restoreDynamicSources}
                  disabled={busy}
                  onCheckedChange={(checked) => setRestoreDynamicSources(checked === true)}
                />
                <span>还原动态数据源</span>
              </label>
            </div>
          </FieldGroup>
        )}

        {isPublish && !published && (
          <DeploymentSettingsFields
            value={deployment}
            onChange={setDeployment}
            disabled={busy || hasB7Block}
            defaultTab={defaultDeploymentTab}
            onExportDeployment={() => void handleExportOffline()}
          />
        )}

        {isPublish && !published && <ProjectPackageField state={packageState} disabled={busy || hasB7Block} deploy
          getProject={project ? () => project.boards?.length ? project : projectsApi.get(project.id) : undefined} />}

        {error && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription className="text-xs">{error}</AlertDescription>
          </Alert>
        )}
      </div>

      <DialogFooter
        className={cn(
          "m-0 mx-0 mb-0 shrink-0 rounded-none border-t border-border bg-muted/50 px-5 py-3 sm:flex-row sm:items-center",
          isPublish && !published ? "sm:justify-between" : "sm:justify-end",
        )}
      >
        {isPublish && !published && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy || hasB7Block}
            onClick={() => void handleExportOffline()}
          >
            <Download data-icon="inline-start" />
            导出部署文件
          </Button>
        )}
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="outline" size="sm" type="button" disabled={busy} onClick={onClose}>
            {published ? "完成" : "取消"}
          </Button>
          {link && (
            <Button variant={published ? "default" : "secondary"} size="sm" type="button" asChild>
              <a href={link} target="_blank" rel="noopener noreferrer">
                <ExternalLink data-icon="inline-start" />
                打开发布页
              </a>
            </Button>
          )}
          {!published && (
            <Button
              type="submit"
              size="sm"
              variant={isDestructive ? "destructive" : "default"}
              disabled={
                busy ||
                hasB7Block ||
                (isName && !value.trim()) ||
                (isImportDtpj && !importFileBytes?.byteLength) ||
                (action.kind === "move" && value === (project?.folderId ?? "root"))
              }
            >
              {busy ? (
                <Spinner data-icon="inline-start" />
              ) : isPublish ? (
                <Send data-icon="inline-start" />
              ) : isExportDtpj ? (
                <Download data-icon="inline-start" />
              ) : isImportDtpj ? (
                <FileUp data-icon="inline-start" />
              ) : null}
              {isPublish && link ? "更新发布" : isExportDtpj && packageState.includeAssets ? "导出 .zip" : labels[action.kind]}
            </Button>
          )}
        </div>
      </DialogFooter>
    </form>
  )
}

export function ProjectDialog(props: ProjectDialogProps) {
  const { action, onClose } = props
  const [busy, setBusy] = useState(false)
  const [published, setPublished] = useState(false)
  const isPublish = action.kind === "publish"

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
      <DialogContent
        showCloseButton={!busy}
        className={cn(
          "flex max-h-[86dvh] flex-col gap-0 overflow-hidden p-0",
          isPublish && !published
            ? "w-[680px] max-w-[calc(100%-2rem)] sm:max-w-[680px]"
            : "w-[460px] max-w-[calc(100%-2rem)] sm:max-w-[460px]",
        )}
      >
        <ProjectDialogBody
          {...props}
          onBusyChange={setBusy}
          onPublishedChange={setPublished}
          renderHeader={({ title, description }) => (
            <DialogHeader className="shrink-0 gap-1 border-b border-border px-5 py-3.5 pr-11">
              <DialogTitle className="flex items-center gap-2 text-sm font-semibold">
                {isPublish ? (
                  published ? (
                    <CheckCircle2 className="size-4 shrink-0 text-emerald-500" aria-hidden="true" />
                  ) : (
                    <Send className="size-4 shrink-0 text-primary" aria-hidden="true" />
                  )
                ) : null}
                {title}
              </DialogTitle>
              <DialogDescription className="text-xs">{description}</DialogDescription>
            </DialogHeader>
          )}
        />
      </DialogContent>
    </Dialog>
  )
}
