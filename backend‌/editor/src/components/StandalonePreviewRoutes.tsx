import { useEffect, useMemo, useRef, useState } from "react"
import { EditorViewport } from "@/components/EditorViewport"
import { ProjectPreview } from "@/components/ProjectPreview"
import {
  DEFAULT_BOARD_SETTINGS,
  type BoardSettings,
  type EditableLayer,
  type EditableScene,
  type EditorStateItem,
} from "@/lib/editorTypes"
import type { BoardStateOverridesMap, StateConfigEntry } from "@/lib/componentStates"
import {
  DataRefreshManager,
  hydrateParamsFromSearch,
  parsePayloadToTables,
  type ActiveLinkageSelection,
  type ResolvedTable,
} from "@/lib/dataEngine"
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
  const [liveResolvedTablesBySourceId, setLiveResolvedTablesBySourceId] = useState<
    Map<string, ResolvedTable[]>
  >(() => new Map())
  const [payloadOverrides, setPayloadOverrides] = useState<Record<string, unknown>>({})
  const refreshManagerRef = useRef<DataRefreshManager | null>(null)

  const baseBoards: ProjectBoard[] = useMemo(
    () =>
      project.boards?.length
        ? project.boards
        : [{ id: project.id, name: "看板 1", scene: project.scene ?? { view: "board", cuboids: [] } }],
    [project.boards, project.id, project.scene],
  )
  const patchedBoards: ProjectBoard[] = useMemo(() => {
    if (Object.keys(layerPatches).length === 0) return baseBoards
    const patchCuboids = (cuboids: EditableLayer[] | undefined) =>
      (cuboids ?? []).map((layer) => {
        const patch = layer.id ? layerPatches[layer.id] : undefined
        if (!patch) return layer
        return {
          ...layer,
          ...patch,
          ...(patch.widgetConfig ? { widgetConfig: { ...layer.widgetConfig, ...patch.widgetConfig } } : {}),
        }
      })
    return baseBoards.map((b) => ({
      ...b,
      scene: {
        ...b.scene,
        cuboids: patchCuboids(b.scene.cuboids as EditableLayer[] | undefined),
        ...(b.scene.foreboard
          ? {
              foreboard: {
                ...b.scene.foreboard,
                cuboids: patchCuboids(b.scene.foreboard.cuboids as EditableLayer[] | undefined),
              },
            }
          : {}),
        ...(b.scene.backboard
          ? {
              backboard: {
                ...b.scene.backboard,
                cuboids: patchCuboids(b.scene.backboard.cuboids as EditableLayer[] | undefined),
              },
            }
          : {}),
      },
    }))
  }, [baseBoards, layerPatches])

  const effectiveProjectParams = useMemo(() => {
    const hydrated = hydrateParamsFromSearch(
      project.projectSettings?.params ?? [],
      typeof window !== "undefined" ? window.location.search : "",
    )
    if (Object.keys(paramOverrides).length === 0) return hydrated
    const seen = new Set<string>()
    const next = hydrated.map((p) => {
      seen.add(p.key)
      return p.key in paramOverrides ? { ...p, value: paramOverrides[p.key]! } : p
    })
    for (const [k, v] of Object.entries(paramOverrides)) {
      if (!seen.has(k)) next.push({ key: k, value: v })
    }
    return next
  }, [paramOverrides, project.projectSettings?.params])

  useEffect(() => {
    const sources = project.dataSources ?? []
    if (sources.length === 0) {
      refreshManagerRef.current?.dispose()
      refreshManagerRef.current = null
      return
    }
    const ps = (project.projectSettings ?? {}) as Record<string, unknown>
    const otherSettings =
      ps.otherSettings && typeof ps.otherSettings === "object"
        ? (ps.otherSettings as Record<string, unknown>)
        : undefined
    const rawConcurrency = Number(otherSettings?.requestConcurrency ?? ps.requestConcurrency ?? 0)
    const concurrencyLimit = Number.isFinite(rawConcurrency) && rawConcurrency > 0 ? Math.trunc(rawConcurrency) : 0

    const manager = new DataRefreshManager(
      (result) => {
        if (!result.tables) return
        setLiveResolvedTablesBySourceId((prev) => {
          const next = new Map(prev)
          next.set(result.sourceId, result.tables)
          return next
        })
      },
      {
        concurrencyLimit,
        playbackOnly: false,
        isPlayback: true,
      },
    )
    refreshManagerRef.current = manager
    manager.syncSources(sources, {
      projectParams: effectiveProjectParams,
      autoRefresh: true,
      playbackOnly: false,
      isPlayback: true,
      requestConcurrency: concurrencyLimit,
      runInitial: true,
    })
    return () => {
      manager.dispose()
      if (refreshManagerRef.current === manager) {
        refreshManagerRef.current = null
      }
    }
  }, [effectiveProjectParams, project.dataSources, project.projectSettings])

  const effectiveResolvedTablesBySourceId = useMemo(() => {
    const keys = Object.keys(payloadOverrides)
    if (keys.length === 0) return liveResolvedTablesBySourceId
    const merged = new Map(liveResolvedTablesBySourceId)
    const sources = project.dataSources ?? []
    for (const sourceId of keys) {
      const targetDs = sources.find((s) => s.id === sourceId)
      const rawVal = payloadOverrides[sourceId]
      let parsed: unknown = rawVal
      if (typeof rawVal === "string") {
        try {
          parsed = JSON.parse(rawVal)
        } catch {
          parsed = [{ value: rawVal }]
        }
      }
      merged.set(
        sourceId,
        parsePayloadToTables(parsed ?? [], targetDs ?? { id: sourceId, name: sourceId, tables: [] }),
      )
    }
    return merged
  }, [liveResolvedTablesBySourceId, payloadOverrides, project.dataSources])

  const psRec = (project.projectSettings ?? {}) as Record<string, unknown>
  const {
    resolvedBoards: rawBoards,
    boundRowsByNode,
    conditionContext,
    linkedByLayer,
  } = useBoardRuntimeResolution({
    boards: patchedBoards,
    dataSources: project.dataSources ?? [],
    dataConditions: project.dataConditions,
    projectParams: effectiveProjectParams,
    states: Array.isArray(psRec.states) ? (psRec.states as EditorStateItem[]) : undefined,
    stateConfigs: (psRec.stateConfigs ?? {}) as Record<string, StateConfigEntry>,
    boardStateOverrides: (psRec.boardStateOverrides ?? {}) as Record<string, BoardStateOverridesMap>,
    manualBoardStateId,
    layerStateOverrides,
    resolvedTablesBySourceId: effectiveResolvedTablesBySourceId,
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
    const onRefresh = (e: Event) => {
      const detail = (e as CustomEvent<{ sourceId?: string; targetId?: string } | undefined>).detail
      const sid = detail?.sourceId || detail?.targetId
      const mgr = refreshManagerRef.current
      if (mgr) {
        if (sid && sid !== "__board__" && sid !== "__self__") {
          void mgr.refreshSource(sid)
        } else {
          void mgr.refreshAll()
        }
      } else {
        void onReloadRef.current()
      }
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
        linkedByLayer={linkedByLayer}
        onSelect={() => {}}
        onMoveLayer={() => {}}
        onZoomChange={() => {}}
        onFitPercentChange={() => {}}
        onNavigateBoard={(target) => {
          const hit = rawBoards.find((b) => b.id === target || b.name === target)
          if (hit) setActiveBoardId(hit.id)
        }}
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
        conditionContext={conditionContext}
        linkedByLayer={linkedByLayer}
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
          const srcLayer = rawBoards
            .flatMap((b) => [...(b.scene.cuboids ?? []), ...(b.scene.foreboard?.cuboids ?? []), ...(b.scene.backboard?.cuboids ?? [])])
            .find((l) => l.id === src) as EditableLayer | undefined
          const chartData = (srcLayer?.chart?.data ?? {}) as Record<string, unknown>
          const kitOpts = (srcLayer?.kit?.source?.options ?? {}) as Record<string, unknown>
          const cond0 = conditions[0] as
            | { name?: string; value?: unknown; publicSourceId?: string; publicTableId?: string }
            | undefined
          const pubSrc =
            cond0?.publicSourceId ||
            (typeof chartData.publicSourceId === "string" && chartData.publicSourceId) ||
            (typeof kitOpts.__dt_public_source_id === "string" && kitOpts.__dt_public_source_id) ||
            srcLayer?.widgetConfig?.dataBinding?.sourceId ||
            undefined
          const pubTbl =
            cond0?.publicTableId ||
            (typeof chartData.publicTableId === "string" && chartData.publicTableId) ||
            (typeof kitOpts.__dt_public_table_id === "string" && kitOpts.__dt_public_table_id) ||
            srcLayer?.widgetConfig?.dataBinding?.tableId ||
            undefined
          const srcMode: "public" | "local" =
            chartData.sourceMode === "public" ||
            chartData.dataSourceMode === "public" ||
            Boolean(pubSrc)
              ? "public"
              : "local"
          setLinkageSelections((prev) => {
            const filtered = prev.filter((item) => item.sourceLayerId !== src)
            const nextItems: ActiveLinkageSelection[] = conditions.map((c) => ({
              sourceLayerId: src,
              sourceMode: srcMode,
              ...(pubSrc ? { publicSourceId: pubSrc } : {}),
              ...(pubTbl ? { publicTableId: pubTbl } : {}),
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
        onPayloadWrite={(sourceId, payload) => {
          setPayloadOverrides((prev) => ({ ...prev, [sourceId]: payload }))
        }}
        onClearPayload={(sourceId) => {
          setPayloadOverrides((prev) => {
            if (!(sourceId in prev)) return prev
            const next = { ...prev }
            delete next[sourceId]
            return next
          })
        }}
        onRefreshData={() => {
          if (refreshManagerRef.current) {
            void refreshManagerRef.current.refreshAll()
          } else {
            void onReloadProject()
          }
        }}
        onClose={() => window.location.assign(editorUrl(project.id))}
      />
    </div>
  )
}

export function HistoryVersionPreviewRoute({ project }: { project: ProjectWithExtras }) {
  const [engineHost, setEngineHost] = useState<TwinCanvasHost | null>(null)
  const [engineReady, setEngineReady] = useState(false)
  const baseBoards = useMemo<ProjectBoard[]>(
    () =>
      project.boards?.length
        ? project.boards
        : [{ id: project.id, name: "看板 1", scene: project.scene ?? { view: "board", cuboids: [] } }],
    [project.boards, project.id, project.scene],
  )
  const psRec = (project.projectSettings ?? {}) as Record<string, unknown>
  const {
    resolvedBoards: rawBoards,
    boundRowsByNode,
    conditionContext,
    linkedByLayer,
  } = useBoardRuntimeResolution({
    boards: baseBoards,
    dataSources: project.dataSources ?? [],
    dataConditions: project.dataConditions,
    projectParams: project.projectSettings?.params ?? [],
    states: Array.isArray(psRec.states) ? (psRec.states as EditorStateItem[]) : undefined,
    stateConfigs: (psRec.stateConfigs ?? {}) as Record<string, StateConfigEntry>,
    boardStateOverrides: (psRec.boardStateOverrides ?? {}) as Record<string, BoardStateOverridesMap>,
    manualBoardStateId: "default",
    layerStateOverrides: {},
    resolvedTablesBySourceId: new Map(),
    linkageSelections: [],
  })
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
        linkedByLayer={linkedByLayer}
        onSelect={() => {}}
        onMoveLayer={() => {}}
        onZoomChange={() => {}}
        onFitPercentChange={() => {}}
        onNavigateBoard={(target) => {
          const hit = rawBoards.find((b) => b.id === target || b.name === target)
          if (hit) setActiveBoardId(hit.id)
        }}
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
        projectParams={project.projectSettings?.params ?? []}
        boundRowsByNode={boundRowsByNode}
        conditionContext={conditionContext}
        linkedByLayer={linkedByLayer}
        host={engineHost}
        hostReady={engineReady}
        onClose={() => window.location.assign(editorUrl(project.id))}
      />
    </div>
  )
}
