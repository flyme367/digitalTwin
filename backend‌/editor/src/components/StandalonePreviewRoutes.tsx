import { useEffect, useMemo, useRef, useState } from "react"
import { EditorViewport } from "@/components/EditorViewport"
import { ProjectPreview } from "@/components/ProjectPreview"
import { Button } from "@/components/ui/button"
import {
  DEFAULT_BOARD_SETTINGS,
  type BoardSettings,
  type EditableLayer,
  type EditableScene,
  type EditorStateItem,
} from "@/lib/editorTypes"
import type { BoardStateOverridesMap, StateConfigEntry } from "@/lib/componentStates"
import type { ActiveLinkageSelection } from "@/lib/dataEngine"
import type { TwinCanvasHost } from "@/lib/twinRenderer"
import {
  editorUrl,
  type ProjectBoard,
  type ProjectWithExtras,
} from "@/lib/api"
import { useBoardRuntimeResolution } from "@/lib/useBoardRuntimeResolution"

export function StandalonePreviewRoute({
  project,
  onReloadProject,
}: {
  project: ProjectWithExtras
  onReloadProject: () => Promise<void>
}) {
  const [engineHost, setEngineHost] = useState<TwinCanvasHost | null>(null)
  const [engineReady, setEngineReady] = useState(false)
  const [paramOverrides, setParamOverrides] = useState<Record<string, string>>({})
  const [linkageSelections, setLinkageSelections] = useState<ActiveLinkageSelection[]>([])
  const [manualBoardStateId, setManualBoardStateId] = useState("default")
  const [layerStateOverrides, setLayerStateOverrides] = useState<Record<string, string>>({})
  const [layerPatches, setLayerPatches] = useState<Record<string, Partial<EditableLayer>>>({})

  const baseBoards: ProjectBoard[] = useMemo(
    () =>
      project.boards?.length
        ? project.boards
        : [{ id: project.id, name: "看板 1", scene: project.scene ?? { view: "board", cuboids: [] } }],
    [project.boards, project.id, project.scene],
  )
  const patchedBoards: ProjectBoard[] = useMemo(() => {
    if (Object.keys(layerPatches).length === 0) return baseBoards
    return baseBoards.map((b) => ({
      ...b,
      scene: {
        ...b.scene,
        cuboids: (b.scene.cuboids ?? []).map((layer) => {
          const patch = layer.id ? layerPatches[layer.id] : undefined
          if (!patch) return layer
          return {
            ...layer,
            ...patch,
            ...(patch.widgetConfig ? { widgetConfig: { ...layer.widgetConfig, ...patch.widgetConfig } } : {}),
          }
        }),
      },
    }))
  }, [baseBoards, layerPatches])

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

  const psRec = (project.projectSettings ?? {}) as Record<string, unknown>
  const { resolvedBoards: rawBoards, boundRowsByNode } = useBoardRuntimeResolution({
    boards: patchedBoards,
    dataSources: project.dataSources ?? [],
    dataConditions: project.dataConditions,
    projectParams: effectiveProjectParams,
    states: Array.isArray(psRec.states) ? (psRec.states as EditorStateItem[]) : undefined,
    stateConfigs: (psRec.stateConfigs ?? {}) as Record<string, StateConfigEntry>,
    boardStateOverrides: (psRec.boardStateOverrides ?? {}) as Record<string, BoardStateOverridesMap>,
    manualBoardStateId,
    layerStateOverrides,
    linkageSelections,
  })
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
        onSwitchState={(stateId, targetLayerId) => {
          if (targetLayerId) {
            setLayerStateOverrides((prev) => ({ ...prev, [targetLayerId]: stateId }))
          } else {
            setManualBoardStateId(stateId)
          }
        }}
        onUpdateLayer={(layerId, patch) => {
          setLayerPatches((prev) => {
            const cur = prev[layerId]
            return {
              ...prev,
              [layerId]: {
                ...cur,
                ...patch,
                ...(patch.widgetConfig
                  ? { widgetConfig: { ...cur?.widgetConfig, ...patch.widgetConfig } }
                  : {}),
              },
            }
          })
        }}
        onApplyLinkage={(_targetId, conditions, sourceLayerId) => {
          if (!conditions?.length) return
          const src = sourceLayerId || "__board__"
          setLinkageSelections((prev) => {
            const filtered = prev.filter((item) => item.sourceLayerId !== src)
            const nextItems: ActiveLinkageSelection[] = conditions.map((c) => ({
              sourceLayerId: src,
              sourceMode: "public",
              categoryField: c.name,
              categoryValue: String(c.value ?? ""),
            }))
            return [...filtered, ...nextItems]
          })
        }}
        onWithdrawLinkage={(_targetId, sourceLayerId, names) => {
          setLinkageSelections((prev) =>
            prev.filter((item) => {
              if (sourceLayerId && item.sourceLayerId !== sourceLayerId) return true
              if (names && names.length > 0 && item.categoryField) {
                return !names.includes(item.categoryField)
              }
              return false
            }),
          )
        }}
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

export function HistoryVersionPreviewRoute({ project }: { project: ProjectWithExtras }) {
  const rawBoards = useMemo<ProjectBoard[]>(
    () =>
      project.boards?.length
        ? project.boards
        : [{ id: project.id, name: "看板 1", scene: project.scene ?? { view: "board", cuboids: [] } }],
    [project.boards, project.id, project.scene],
  )
  const [activeBoardId, setActiveBoardId] = useState(() => rawBoards[0]!.id)
  const activeBoard = rawBoards.find((b) => b.id === activeBoardId) ?? rawBoards[0]!
  const activeSettings: BoardSettings = useMemo(
    () => ({
      ...DEFAULT_BOARD_SETTINGS,
      ...activeBoard.scene.settings,
    }),
    [activeBoard.scene.settings],
  )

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
      />
      {rawBoards.length > 1 && (
        <div className="absolute bottom-4 left-1/2 z-[80] flex -translate-x-1/2 items-center gap-1 rounded-md border border-border bg-card/90 p-1 backdrop-blur-sm">
          {rawBoards.map((board) => (
            <Button
              key={board.id}
              type="button"
              size="xs"
              variant={board.id === activeBoard.id ? "default" : "ghost"}
              onClick={() => setActiveBoardId(board.id)}
            >
              {board.name}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}
