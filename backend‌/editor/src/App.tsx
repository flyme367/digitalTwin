import { useEffect, useMemo, useRef, useState } from "react"
import { CircleAlert } from "lucide-react"
import { CreateProjectDialog } from "@/components/CreateProjectDialog"
import { EditorViewport } from "@/components/EditorViewport"
import { ProjectDialog, type ProjectAction, type WorkspaceAction } from "@/components/ProjectDialogs"
import { ProjectPreview } from "@/components/ProjectPreview"
import { SceneEditor } from "@/components/SceneEditor"
import { Workspace, type WorkspaceView } from "@/components/Workspace"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { EditorShellSkeleton } from "@/components/EditorSkeletons"
import {
  DEFAULT_BOARD_SETTINGS,
  type BoardSettings,
  type EditableScene,
} from "@/lib/editorTypes"
import type { TwinCanvasHost } from "@/lib/twinRenderer"
import {
  deploymentApi,
  downloadProject,
  editorUrl,
  errorText,
  folderTrail,
  folderUrl,
  projectsApi,
  type DeploymentSettingsConfig,
  type Project,
  type ProjectBoard,
  type ProjectSaveExtras,
  type ProjectSettings,
  type ProjectTemplate,
  type ProjectWithExtras,
} from "@/lib/api"
import {
  boardHasTwinBindings,
  resolveSceneWithTwinDataBindings,
} from "@/lib/twinDataBinding"
import { compilePublishedProject } from "@/lib/publishedProject"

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
  const [view, setView] = useState<WorkspaceView>("projects")
  const [items, setItems] = useState<Project[] | null>(null)
  const [trashItems, setTrashItems] = useState<Project[] | null>(null)
  const [templates, setTemplates] = useState<ProjectTemplate[] | null>(null)
  const [action, setAction] = useState<Exclude<WorkspaceAction, { kind: "duplicate" | "export" | "restore" }> | null>(null)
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
    <>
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
            const created = await projectsApi.create({ kind: "project", folderId, name, templateId })
            store(created)
            return created
          }}
        />
      )}
      {action && action.kind !== "project" && (
        <ProjectDialog action={action} destinations={destinations} onSubmit={submit} onClose={() => setAction(null)} />
      )}
    </>
  )
}

async function fetchNormalizedProject(
  id: string,
  signal?: AbortSignal,
): Promise<ProjectWithExtras> {
  const remote = await projectsApi.get(id, signal)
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

function StandalonePreviewRoute({
  project,
  onReloadProject,
}: {
  project: ProjectWithExtras
  onReloadProject: () => Promise<void>
}) {
  const [engineHost, setEngineHost] = useState<TwinCanvasHost | null>(null)
  const [engineReady, setEngineReady] = useState(false)
  const { rawBoards, boundRowsByNode } = useMemo(() => {
    const baseBoards: ProjectBoard[] = project.boards?.length
      ? project.boards
      : [{ id: project.id, name: "看板 1", scene: project.scene ?? { view: "board", cuboids: [] } }]
    const mergedRows = new Map<string, ReturnType<typeof resolveSceneWithTwinDataBindings>["boundRowsByNode"] extends Map<string, infer V> ? V : never>()
    const resolvedBoards = baseBoards.map((b) => {
      if (!boardHasTwinBindings(b.scene as EditableScene)) return b
      const res = resolveSceneWithTwinDataBindings(
        b.scene as EditableScene,
        {
          dataSources: project.dataSources,
          resolvedTablesBySourceId: new Map(),
          dataConditions: project.dataConditions,
          projectParams: project.projectSettings?.params ?? [],
        },
      )
      for (const [k, v] of res.boundRowsByNode) {
        mergedRows.set(k, v)
      }
      return {
        ...b,
        scene: res.scene as ProjectBoard["scene"],
      }
    })
    return { rawBoards: resolvedBoards, boundRowsByNode: mergedRows }
  }, [project.boards, project.dataConditions, project.dataSources, project.id, project.projectSettings?.params, project.scene])
  const [activeBoardId, setActiveBoardId] = useState(() =>
    project.activeBoardId && rawBoards.some((b) => b.id === project.activeBoardId)
      ? project.activeBoardId
      : rawBoards[0]!.id,
  )
  const activeBoard = rawBoards.find((b) => b.id === activeBoardId) ?? rawBoards[0]!
  const activeSettings: BoardSettings = useMemo(
    () => ({
      ...DEFAULT_BOARD_SETTINGS,
      ...activeBoard.scene.settings,
    }),
    [activeBoard.scene.settings],
  )
  const [paramOverrides, setParamOverrides] = useState<Record<string, string>>({})
  const effectiveProjectParams = useMemo(() => {
    const base = project.projectSettings?.params ?? []
    if (Object.keys(paramOverrides).length === 0) return base
    const seen = new Set<string>()
    const next = base.map((p) => {
      seen.add(p.key)
      return p.key in paramOverrides ? { ...p, value: paramOverrides[p.key]! } : p
    })
    for (const [k, v] of Object.entries(paramOverrides)) {
      if (!seen.has(k)) next.push({ key: k, value: v })
    }
    return next
  }, [paramOverrides, project.projectSettings?.params])

  const onReloadRef = useRef(onReloadProject)
  useEffect(() => {
    onReloadRef.current = onReloadProject
  }, [onReloadProject])
  useEffect(() => {
    const onRefresh = () => {
      void onReloadRef.current()
    }
    window.addEventListener("dt:refresh-data", onRefresh)
    return () => window.removeEventListener("dt:refresh-data", onRefresh)
  }, [])

  return (
    <div className="relative flex h-dvh w-screen overflow-hidden bg-background">
      <EditorViewport
        boardId={activeBoard.id}
        boardName={activeBoard.name}
        scene={activeBoard.scene as EditableScene}
        settings={activeSettings}
        zoom="fit"
        grid={false}
        rulers={false}
        disabled={false}
        previewActive={true}
        onSelect={() => {}}
        onMoveLayer={() => {}}
        onZoomChange={() => {}}
        onFitPercentChange={() => {}}
        onHostReady={(host) => {
          setEngineHost(host)
          setEngineReady(Boolean(host?.getBackend()))
        }}
        onBootStatusChange={(status) => {
          setEngineReady(Boolean(status.ready))
        }}
      />
      <ProjectPreview
        name={project.name}
        boards={rawBoards}
        initialId={activeBoard.id}
        externalBoardId={activeBoardId}
        onActiveBoardChange={setActiveBoardId}
        demoOrder={project.projectSettings?.demoOrder}
        projectParams={effectiveProjectParams}
        boundRowsByNode={boundRowsByNode}
        host={engineHost}
        hostReady={engineReady}
        onUpdateParam={(key, value) => {
          setParamOverrides((prev) => ({ ...prev, [key]: value }))
        }}
        onRefreshData={() => {
          void onReloadProject()
        }}
        onClose={() => window.location.assign(editorUrl(project.id))}
      />
    </div>
  )
}

function EditorRoute({ id }: { id: string }) {
  const [project, setProject] = useState<ProjectWithExtras | null>(null)
  const [publishing, setPublishing] = useState<ProjectWithExtras | null>(null)
  const [error, setError] = useState("")
  const serverRevisionRef = useRef<string | null>(null)
  const standalonePreview =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("preview") === "standalone"

  useEffect(() => {
    const controller = new AbortController()
    serverRevisionRef.current = null

    async function load() {
      const normalized = await fetchNormalizedProject(id, controller.signal)
      if (controller.signal.aborted) return
      serverRevisionRef.current = normalized.draftRevision
      setProject(normalized)
    }

    load().catch((cause) => {
      if (!controller.signal.aborted) setError(errorText(cause))
    })
    return () => controller.abort()
  }, [id])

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

  if (standalonePreview) {
    return (
      <StandalonePreviewRoute
        project={project}
        onReloadProject={async () => {
          const normalized = await fetchNormalizedProject(id)
          serverRevisionRef.current = normalized.draftRevision
          setProject(normalized)
        }}
      />
    )
  }

  return (
    <>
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
        onPublish={(currentProject) => setPublishing(currentProject as ProjectWithExtras)} />
      {publishing && (
        <ProjectDialog
          action={{ kind: "publish", project: publishing }}
          destinations={[]}
          onClose={() => setPublishing(null)}
          onExportDeployment={async (nextDeployment) => {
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
    </>
  )
}

export default function App() {
  const editorId = /^\/editor\/([\w-]+)\/?$/.exec(window.location.pathname)?.[1]
  return editorId ? <EditorRoute id={editorId} /> : <ProjectWorkspace />
}
