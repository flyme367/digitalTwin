import { Suspense, lazy, useEffect, useRef, useState } from "react"
import { CircleAlert } from "lucide-react"
import type { ProjectAction, WorkspaceAction } from "@/components/ProjectDialogs"
import type { WorkspaceView } from "@/components/Workspace"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { EditorShellSkeleton } from "@/components/EditorSkeletons"

const CreateProjectDialog = lazy(() =>
  import("@/components/CreateProjectDialog").then((m) => ({ default: m.CreateProjectDialog })),
)
const ProjectDialog = lazy(() =>
  import("@/components/ProjectDialogs").then((m) => ({ default: m.ProjectDialog })),
)
const ApiDomainReplaceDialog = lazy(() =>
  import("@/components/modals/ApiDomainReplaceDialog").then((m) => ({
    default: m.ApiDomainReplaceDialog,
  })),
)
const DataSourceModal = lazy(() =>
  import("@/components/modals/DataSourceModal").then((m) => ({
    default: m.DataSourceModal,
  })),
)
const SceneEditor = lazy(() =>
  import("@/components/SceneEditor").then((m) => ({ default: m.SceneEditor })),
)
const StandalonePreviewRoute = lazy(() =>
  import("@/components/StandalonePreviewRoutes").then((m) => ({
    default: m.StandalonePreviewRoute,
  })),
)
const HistoryVersionPreviewRoute = lazy(() =>
  import("@/components/StandalonePreviewRoutes").then((m) => ({
    default: m.HistoryVersionPreviewRoute,
  })),
)
const Workspace = lazy(() =>
  import("@/components/Workspace").then((m) => ({ default: m.Workspace })),
)
import {
  deploymentApi,
  downloadProject,
  editorUrl,
  errorText,
  folderTrail,
  folderUrl,
  projectDataSourcesApi,
  projectsApi,
  type ConnectionHistoryEntry,
  type DataConditionDef,
  type DataSourceDef,
  type DeploymentSettingsConfig,
  type Project,
  type ProjectBoard,
  type ProjectSaveExtras,
  type ProjectSettings,
  type ProjectTemplate,
  type ProjectWithExtras,
} from "@/lib/api"
import { initWorkbenchTheme } from "@/lib/workspaceSettings"

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function extractBoardExtras(
  boards: ProjectBoard[],
  fallback?: ProjectSaveExtras & { settings?: ProjectSettings | null },
): ProjectSaveExtras {
  const home = boards[0]?.scene as Record<string, unknown> | undefined
  const activeBoardId =
    nonEmptyString(fallback?.activeBoardId) ??
    nonEmptyString(fallback?.projectSettings?.activeBoardId) ??
    nonEmptyString(fallback?.settings?.activeBoardId) ??
    nonEmptyString(home?.activeBoardId)
  const dataSources =
    fallback?.dataSources ??
    fallback?.projectSettings?.dataSources ??
    fallback?.settings?.dataSources ??
    (Array.isArray(home?.dataSources) ? (home.dataSources as ProjectSaveExtras["dataSources"]) : undefined)
  const dataConditions =
    fallback?.dataConditions ??
    fallback?.projectSettings?.dataConditions ??
    fallback?.settings?.dataConditions ??
    (Array.isArray(home?.dataConditions)
      ? (home.dataConditions as ProjectSaveExtras["dataConditions"])
      : undefined)
  const interactions =
    fallback?.interactions ??
    fallback?.projectSettings?.interactions ??
    fallback?.settings?.interactions ??
    (Array.isArray(home?.interactions)
      ? (home.interactions as ProjectSaveExtras["interactions"])
      : undefined)
  const states =
    fallback?.states ??
    fallback?.projectSettings?.states ??
    fallback?.settings?.states ??
    (Array.isArray(home?.states) ? (home.states as ProjectSaveExtras["states"]) : undefined)
  const projectSettings =
    fallback?.projectSettings ??
    fallback?.settings ??
    (home?.projectSettings && typeof home.projectSettings === "object" && !Array.isArray(home.projectSettings)
      ? (home.projectSettings as ProjectSettings)
      : undefined)

  return {
    ...(activeBoardId !== undefined && { activeBoardId }),
    ...(dataSources !== undefined && { dataSources }),
    ...(dataConditions !== undefined && { dataConditions }),
    ...(interactions !== undefined && { interactions }),
    ...(states !== undefined && { states }),
    ...(projectSettings !== undefined && { projectSettings }),
  }
}

function ProjectWorkspace() {
  const [view, setView] = useState<WorkspaceView>(() => {
    const param = new URLSearchParams(window.location.search).get("view")
    if (param === "assets" || param === "trash" || param === "plaza") return param
    return "projects"
  })
  const [items, setItems] = useState<Project[] | null>(null)
  const [trashItems, setTrashItems] = useState<Project[] | null>(null)
  const [templates, setTemplates] = useState<ProjectTemplate[] | null>(null)
  const [action, setAction] = useState<
    Exclude<
      WorkspaceAction,
      { kind: "duplicate" | "export" | "restore" | "pin" | "edit-data" | "replace-api-domain" }
    > | null
  >(null)
  const [domainReplaceProject, setDomainReplaceProject] = useState<Project | null>(null)
  const [editDataState, setEditDataState] = useState<{
    project: ProjectWithExtras
    draftRevision: string | null
    dataSources: DataSourceDef[]
    connectionHistory: ConnectionHistoryEntry[]
    usedSourceTableKeys: Set<string>
    dataConditions: DataConditionDef[]
  } | null>(null)
  const [error, setError] = useState("")
  const [pending, setPending] = useState(false)
  const [loadVersion, setLoadVersion] = useState(0)
  const folderId =
    new URLSearchParams(window.location.search).get("folder") ||
    /^\/folder\/([\w-]+)\/?$/.exec(window.location.pathname)?.[1] ||
    null

  useEffect(() => {
    const controller = new AbortController()
    projectsApi.list(controller.signal).then(setItems).catch((cause) => {
      if (!controller.signal.aborted) setError(errorText(cause))
    })
    return () => controller.abort()
  }, [loadVersion])

  useEffect(() => {
    if (view !== "trash") return
    const controller = new AbortController()
    projectsApi.trash(controller.signal).then(setTrashItems).catch((cause) => {
      if (!controller.signal.aborted) setError(errorText(cause))
    })
    return () => controller.abort()
  }, [view, loadVersion])

  useEffect(() => {
    if (view !== "plaza" || templates !== null) return
    const controller = new AbortController()
    projectsApi.templates(controller.signal).then(setTemplates).catch((cause) => {
      if (!controller.signal.aborted) setError(errorText(cause))
    })
    return () => controller.abort()
  }, [view, templates])

  const folders = new Map((items ?? []).filter((item) => item.kind === "folder").map((item) => [item.id, item]))
  const moveItem = action?.kind === "move" ? action.project : null
  const destinations = moveItem ? [...folders.values()].flatMap((folder) => {
    const path = folderTrail(folders, folder.id)
    if (path.some((parent) => parent.id === moveItem.id)) return []
    return [{ id: folder.id, label: path.map((parent) => parent.name).join(" / ") }]
  }).sort((left, right) => left.label.localeCompare(right.label, "zh-CN")) : []

  function store(item: Project) {
    setItems((previous) => [item, ...(previous ?? []).filter((record) => record.id !== item.id)])
  }

  async function resolveLatestProjectDraft(projectId: string): Promise<ProjectWithExtras> {
    const remote = await projectsApi.get(projectId)
    if (!remote.boards?.length && remote.scene === null && remote.templateId) {
      const tplList = templates ?? (await projectsApi.templates().catch(() => []))
      const template = tplList.find((item) => item.id === remote.templateId)
      if (template) {
        return {
          ...remote,
          scene: template.scene,
          boards: [{ id: remote.id, name: "看板 1", scene: template.scene }],
        }
      }
    }
    return remote
  }

  async function submit(command: ProjectAction, value: string, nextDeployment?: DeploymentSettingsConfig) {
    let result: Project
    if (command.kind === "empty-trash") {
      await projectsApi.emptyTrash()
      setTrashItems([])
      return
    }
    if (command.kind === "import-dtpj") {
      setLoadVersion((v) => v + 1)
      return
    }
    if ("project" in command) {
      const { project } = command
      switch (command.kind) {
        case "rename":
          result = await projectsApi.update(project.id, { name: value.trim() })
          break
        case "tags": {
          const tags = [...new Set(value.split(/[,，]/u).map((tag) => tag.trim()).filter(Boolean))]
          result = await projectsApi.update(project.id, { tags })
          break
        }
        case "move":
          result = await projectsApi.update(project.id, { folderId: value === "root" ? null : value })
          break
        case "delete":
          await projectsApi.remove(project.id)
          setItems((previous) => (previous ?? []).filter((item) =>
            item.id !== project.id && !folderTrail(folders, item.folderId).some((parent) => parent.id === project.id),
          ))
          setTrashItems(null)
          return
        case "purge":
          await projectsApi.purge(project.id)
          setTrashItems((previous) => (previous ?? []).filter((item) => item.id !== project.id))
          return
        case "export-dtpj":
          return
        case "publish": {
          const draft = await resolveLatestProjectDraft(project.id)
          const effectiveDeployment =
            nextDeployment ?? draft.deployment ?? draft.projectSettings?.deployment ?? draft.settings?.deployment
          const nextSettings = effectiveDeployment
            ? { ...draft.projectSettings, deployment: effectiveDeployment }
            : draft.projectSettings
          const expectedHash = draft.publishedHash ?? null
          const { compilePublishedProject } = await import("@/lib/publishedProject")
          result = await projectsApi.publish(
            draft.id,
            compilePublishedProject({
              ...draft,
              ...(nextSettings ? { projectSettings: nextSettings, settings: nextSettings } : {}),
              ...(effectiveDeployment ? { deployment: effectiveDeployment } : {}),
            }),
            expectedHash,
          )
          break
        }
      }
    } else {
      result = await projectsApi.create({
        name: value.trim(),
        kind: "folder",
        folderId,
      })
    }
    store(result)
    return result
  }

  async function performProjectAction(command: Extract<WorkspaceAction, { kind: "duplicate" | "export" | "restore" }>) {
    setPending(true)
    try {
      if (command.kind === "duplicate") {
        store(await projectsApi.duplicate(command.project.id))
      } else if (command.kind === "restore") {
        const restored = await projectsApi.restore(command.project.id)
        setTrashItems((previous) => (previous ?? []).filter((item) => item.id !== command.project.id))
        store(restored)
        setLoadVersion((v) => v + 1)
      } else {
        const draft = await resolveLatestProjectDraft(command.project.id)
        await downloadProject(draft)
      }
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setPending(false)
    }
  }

  async function openProjectAction(command: WorkspaceAction) {
    setError("")
    if (command.kind === "export" || command.kind === "duplicate" || command.kind === "restore") {
      await performProjectAction(command)
      return
    }
    if (command.kind === "pin") {
      setPending(true)
      try {
        const updated = await projectsApi.update(command.project.id, {
          pinned: !command.project.pinnedAt,
        })
        store(updated)
        setLoadVersion((v) => v + 1)
      } catch (cause) {
        setError(errorText(cause))
      } finally {
        setPending(false)
      }
      return
    }
    if (command.kind === "edit-data") {
      setPending(true)
      try {
        const [dsResp, draft] = await Promise.all([
          projectDataSourcesApi.list(command.project.id),
          resolveLatestProjectDraft(command.project.id),
        ])
        setEditDataState({
          project: draft,
          draftRevision: dsResp.draftRevision ?? draft.draftRevision,
          dataSources: dsResp.dataSources,
          connectionHistory: dsResp.connectionHistory,
          usedSourceTableKeys: new Set(dsResp.usedSourceTableKeys),
          dataConditions: draft.dataConditions ?? draft.projectSettings?.dataConditions ?? [],
        })
      } catch (cause) {
        setError(errorText(cause))
      } finally {
        setPending(false)
      }
      return
    }
    if (command.kind === "replace-api-domain") {
      setDomainReplaceProject(command.project)
      return
    }
    if (command.kind === "publish") {
      setPending(true)
      try {
        const hydrated = await resolveLatestProjectDraft(command.project.id)
        setAction({ kind: "publish", project: hydrated })
      } catch (cause) {
        setError(errorText(cause))
      } finally {
        setPending(false)
      }
      return
    }
    setAction(command)
  }

  return (
    <Suspense fallback={<EditorShellSkeleton />}>
      <Workspace
        view={view}
        onViewChange={(nextView) => {
          setError("")
          setView(nextView)
        }}
        items={items}
        trashItems={trashItems}
        templates={templates}
        folderId={folderId}
        error={error}
        pending={pending}
        onAction={(command) => { void openProjectAction(command) }}
        onReload={() => { setError(""); setLoadVersion((version) => version + 1) }}
        onCloneTemplate={async (template) => {
          setError("")
          const created = await projectsApi.create({
            kind: "project",
            folderId,
            name: template.suggestedName || template.name,
            templateId: template.id,
          })
          store(created)
          window.location.assign(editorUrl(created.id))
        }}
      />
      {action?.kind === "project" && (
        <CreateProjectDialog
          location={["我的项目", ...folderTrail(folders, folderId).map((folder) => folder.name)].join(" / ")}
          onClose={() => setAction(null)}
          onCreate={async (name, templateId) => {
            const { createFromTemplate } = await import("@/lib/stationTemplates")
            const created = await createFromTemplate(name, templateId, folderId)
            store(created)
            return created
          }}
        />
      )}
      {action && action.kind !== "project" && (
        <ProjectDialog
          action={action}
          destinations={destinations}
          folderId={folderId}
          onSubmit={submit}
          onClose={() => setAction(null)}
        />
      )}
      {domainReplaceProject && (
        <ApiDomainReplaceDialog
          project={domainReplaceProject}
          onClose={() => setDomainReplaceProject(null)}
          onReplaced={() => setLoadVersion((v) => v + 1)}
        />
      )}
      {editDataState && (
        <DataSourceModal
          open
          onOpenChange={(open) => {
            if (!open) setEditDataState(null)
          }}
          mode={editDataState.dataSources.length > 0 ? "edit" : "add"}
          projectId={editDataState.project.id}
          projectSettings={{
            ...(editDataState.project.projectSettings ?? editDataState.project.settings),
            connectionHistory: editDataState.connectionHistory,
          }}
          projectParams={
            editDataState.project.projectSettings?.params ??
            editDataState.project.settings?.params ??
            []
          }
          dataSources={editDataState.dataSources}
          dataConditions={editDataState.dataConditions}
          usedSourceTableKeys={editDataState.usedSourceTableKeys}
          onSave={(nextSources) => {
            const target = editDataState
            void projectDataSourcesApi
              .replaceAll(target.project.id, {
                expectedRevision: target.draftRevision,
                dataSources: nextSources,
                connectionHistory: target.connectionHistory,
              })
              .then((res) => {
                setEditDataState((prev) =>
                  prev && prev.project.id === target.project.id
                    ? { ...prev, draftRevision: res.draftRevision, dataSources: res.dataSources }
                    : prev,
                )
                setLoadVersion((v) => v + 1)
              })
              .catch((cause) => {
                setError(errorText(cause))
              })
          }}
          onCommitAll={(payload) => {
            const target = editDataState
            void (async () => {
              const saved = await projectDataSourcesApi.replaceAll(target.project.id, {
                expectedRevision: target.draftRevision,
                dataSources: payload.dataSources,
                connectionHistory: payload.connectionHistory ?? target.connectionHistory,
              })
              let nextRev = saved.draftRevision
              let nextConds = payload.dataConditions ?? target.dataConditions
              if (payload.replacementPlan?.length) {
                const replaced = await projectDataSourcesApi.applyReplacement(target.project.id, {
                  expectedRevision: nextRev,
                  plan: payload.replacementPlan,
                })
                nextRev = replaced.draftRevision
                nextConds = replaced.dataConditions
              }
              setEditDataState((prev) =>
                prev && prev.project.id === target.project.id
                  ? {
                      ...prev,
                      draftRevision: nextRev,
                      dataSources: saved.dataSources,
                      connectionHistory: payload.connectionHistory ?? prev.connectionHistory,
                      dataConditions: nextConds,
                    }
                  : prev,
              )
              setLoadVersion((v) => v + 1)
            })().catch((cause) => {
              setError(errorText(cause))
            })
          }}
          onNotify={(message, variant) => {
            if (variant === "error") setError(message)
          }}
        />
      )}
    </Suspense>
  )
}

async function fetchNormalizedProject(
  id: string,
  signal?: AbortSignal,
  historyVersionId?: string | null,
): Promise<ProjectWithExtras> {
  const remote = historyVersionId
    ? await projectsApi.getHistoryVersion(id, historyVersionId, signal)
    : await projectsApi.get(id, signal)
  if (remote.kind !== "project") throw new Error("此条目是文件夹。")

  let boards = remote.boards?.length
    ? remote.boards
    : remote.scene !== null
      ? [{ id: remote.id, name: "看板 1", scene: remote.scene }]
      : []

  if (!boards.length && remote.templateId) {
    const templates = await projectsApi.templates(signal)
    const template = templates.find((item) => item.id === remote.templateId)
    const scene = template?.scene ?? { view: "board" as const, cuboids: [] }
    boards = [{ id: remote.id, name: "看板 1", scene }]
  } else if (!boards.length) {
    boards = [{ id: remote.id, name: "看板 1", scene: { view: "board" as const, cuboids: [] } }]
  }

  const extras = extractBoardExtras(boards, remote)
  return {
    ...remote,
    boards,
    scene: boards[0]?.scene ?? remote.scene,
    ...extras,
  }
}

function EditorRoute({ id }: { id: string }) {
  const [project, setProject] = useState<ProjectWithExtras | null>(null)
  const [publishing, setPublishing] = useState<ProjectWithExtras | null>(null)
  const [error, setError] = useState("")
  const serverRevisionRef = useRef<string | null>(null)
  const searchParams =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null
  const previewParam = searchParams?.get("preview") ?? null
  const historyVersionId = searchParams?.get("historyVersion")?.trim() || null
  const standalonePreview = previewParam === "standalone"
  const historyPreview = previewParam === "history" && Boolean(historyVersionId)

  useEffect(() => {
    const controller = new AbortController()
    serverRevisionRef.current = null

    async function load() {
      const normalized = await fetchNormalizedProject(
        id,
        controller.signal,
        historyPreview ? historyVersionId : null,
      )
      if (controller.signal.aborted) return
      serverRevisionRef.current = normalized.draftRevision
      setProject(normalized)
    }

    load().catch((cause) => {
      if (!controller.signal.aborted) setError(errorText(cause))
    })
    return () => controller.abort()
  }, [id, historyPreview, historyVersionId])

  if (error) {
    return (
      <main className="route-state">
        <Alert variant="destructive"><CircleAlert /><AlertTitle>无法打开项目</AlertTitle><AlertDescription>{error}</AlertDescription></Alert>
        <Button variant="outline" asChild><a href="/">返回我的项目</a></Button>
      </main>
    )
  }

  if (!project) {
    return <EditorShellSkeleton />
  }

  if (historyPreview) {
    return (
      <Suspense fallback={<EditorShellSkeleton />}>
        <HistoryVersionPreviewRoute project={project} />
      </Suspense>
    )
  }

  if (standalonePreview) {
    return (
      <Suspense fallback={<EditorShellSkeleton />}>
        <StandalonePreviewRoute
          project={project}
          onReloadProject={async () => {
            const normalized = await fetchNormalizedProject(id)
            serverRevisionRef.current = normalized.draftRevision
            setProject(normalized)
          }}
        />
      </Suspense>
    )
  }

  return (
    <Suspense fallback={<EditorShellSkeleton />}>
      <SceneEditor key={project.id} project={project}
        onBack={() => window.location.assign(folderUrl(project.folderId))}
        onSave={async (boards: ProjectBoard[], name: string, extras?: ProjectSaveExtras) => {
          const trimmedName = name.trim() || project.name
          const mergedExtras = extractBoardExtras(boards, {
            activeBoardId: extras?.activeBoardId ?? project.activeBoardId,
            dataSources: extras?.dataSources ?? project.dataSources,
            dataConditions: extras?.dataConditions ?? project.dataConditions,
            interactions: extras?.interactions ?? project.interactions,
            states: extras?.states ?? project.states,
            projectSettings: extras?.projectSettings ?? project.projectSettings,
            settings: project.settings,
          })
          const settingsPayload: ProjectSettings | undefined =
            mergedExtras.projectSettings ||
            mergedExtras.dataSources ||
            mergedExtras.dataConditions ||
            mergedExtras.interactions ||
            mergedExtras.states ||
            mergedExtras.activeBoardId
              ? {
                  ...mergedExtras.projectSettings,
                  ...(mergedExtras.activeBoardId !== undefined && {
                    activeBoardId: mergedExtras.activeBoardId,
                  }),
                  ...(mergedExtras.dataSources !== undefined && {
                    dataSources: mergedExtras.dataSources,
                  }),
                  ...(mergedExtras.dataConditions !== undefined && {
                    dataConditions: mergedExtras.dataConditions,
                  }),
                  ...(mergedExtras.interactions !== undefined && {
                    interactions: mergedExtras.interactions,
                  }),
                  ...(mergedExtras.states !== undefined && {
                    states: mergedExtras.states,
                  }),
                }
              : undefined

          const remoteSaved = await projectsApi.update(id, {
            name: trimmedName,
            boards,
            scene: boards[0]?.scene ?? null,
            expectedRevision: serverRevisionRef.current,
            ...(settingsPayload !== undefined && { settings: settingsPayload }),
            ...(extras?.historySnapshotUrl !== undefined && {
              historySnapshotUrl: extras.historySnapshotUrl,
            }),
            ...(extras?.coverUrl !== undefined && {
              coverUrl: extras.coverUrl,
            }),
          })
          serverRevisionRef.current = remoteSaved.draftRevision

          const nextProject: ProjectWithExtras = {
            ...remoteSaved,
            name: remoteSaved.name,
            boards,
            scene: boards[0]?.scene ?? remoteSaved.scene,
            settings: settingsPayload ?? remoteSaved.settings,
            ...mergedExtras,
          }
          setProject(nextProject)
          return nextProject
        }}
        onDraftRevisionSynced={(nextRevision) => {
          serverRevisionRef.current = nextRevision
          setProject((prev) => (prev ? { ...prev, draftRevision: nextRevision } : prev))
        }}
        onProjectRestored={() => {
          window.location.reload()
        }}
        onPublish={(currentProject) => setPublishing(currentProject as ProjectWithExtras)} />
      {publishing && (
        <ProjectDialog
          action={{ kind: "publish", project: publishing }}
          destinations={[]}
          onClose={() => setPublishing(null)}
          onExportDeployment={async (nextDeployment, portable) => {
            const activeBoards = publishing.boards?.length
              ? publishing.boards
              : project.boards ?? []
            const mergedExtras = extractBoardExtras(activeBoards, {
              ...project,
              ...publishing,
            })
            const nextSettings: ProjectSettings = {
              ...mergedExtras.projectSettings,
              deployment: nextDeployment,
            }
            await deploymentApi.download(id, {
              portable,
              name: publishing.name || project.name,
              boards: activeBoards,
              settings: nextSettings,
              deployment: nextDeployment,
            })
          }}
          onSubmit={async (_action, _value, nextDeployment) => {
            const activeBoards = publishing.boards?.length
              ? publishing.boards
              : project.boards ?? []
            const mergedExtras = extractBoardExtras(activeBoards, {
              ...project,
              ...publishing,
            })
            const effectiveDeployment =
              nextDeployment ??
              publishing.deployment ??
              mergedExtras.projectSettings?.deployment ??
              project.deployment
            const nextSettings: ProjectSettings | undefined = effectiveDeployment
              ? { ...mergedExtras.projectSettings, deployment: effectiveDeployment }
              : mergedExtras.projectSettings
            const target: ProjectWithExtras = {
              ...project,
              ...publishing,
              boards: activeBoards,
              scene: activeBoards[0]?.scene ?? publishing.scene ?? project.scene,
              ...mergedExtras,
              ...(nextSettings ? { projectSettings: nextSettings, settings: nextSettings } : {}),
              ...(effectiveDeployment ? { deployment: effectiveDeployment } : {}),
            }
            const expectedHash = target.publishedHash ?? project.publishedHash ?? null
            const { compilePublishedProject } = await import("@/lib/publishedProject")
            const published = await projectsApi.publish(id, compilePublishedProject(target), expectedHash)
            serverRevisionRef.current = published.draftRevision

            const nextProject: ProjectWithExtras = {
              ...published,
              boards: activeBoards,
              scene: activeBoards[0]?.scene ?? published.scene,
              ...mergedExtras,
              ...(nextSettings ? { projectSettings: nextSettings, settings: nextSettings } : {}),
              ...(effectiveDeployment ? { deployment: effectiveDeployment } : {}),
            }
            setProject(nextProject)
            return nextProject
          }}
        />
      )}
    </Suspense>
  )
}

export default function App() {
  useEffect(() => {
    initWorkbenchTheme()
  }, [])
  const editorId = /^\/editor\/([\w-]+)\/?$/.exec(window.location.pathname)?.[1]
  return editorId ? <EditorRoute id={editorId} /> : <ProjectWorkspace />
}
