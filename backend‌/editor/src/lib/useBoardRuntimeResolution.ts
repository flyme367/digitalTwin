import { useMemo } from "react"
import type { DataConditionDef, DataSourceDef, ProjectParamItem } from "@/lib/api"
import {
  buildConditionContext,
  evaluateStateConditions,
  findResolvedTableByIdOrName,
  resolveLayerChartState,
  resolveStaticSourceTables,
  type ActiveLinkageSelection,
  type ResolvedTable,
  type Row,
} from "@/lib/dataEngine"
import {
  buildAutoSwitchConfigList,
  extractLayerRowsForStateEval,
  resolveBoardStateView,
  resolveLayerWithStateAndHydration,
  type BoardStateOverridesMap,
  type StateConfigEntry,
} from "@/lib/componentStates"
import { DEFAULT_BOARD_SETTINGS } from "@/lib/boardRuntimeDefaults"
import type { EditableLayer, EditableScene, EditorStateItem } from "@/lib/editorTypes"
import {
  filterNonChartRowsByLinkage,
  resolveLinkedImageLayer,
  resolveLinkedTableLayer,
} from "@/lib/linkageSelectionRuntime"
import { applyWidgetConfigRowFilter, evaluateOptionRoleOverrides } from "@/lib/optionRoleRuntime"
import { hydrateKitLayerPublicData } from "@/kits/runtime"
import type { ProjectBoard } from "@/lib/projects"
import { boardHasTwinBindings, resolveSceneWithTwinDataBindings } from "@/lib/twinDataBinding"
import {
  extractWhaleMap2dEffectiveRows,
  hydrateWhaleMap2dLayerData,
  readWhaleMap2dConfig,
} from "@/lib/whaleMap2dRuntime"

export type UseBoardRuntimeResolutionParams = {
  boards: readonly ProjectBoard[]
  dataSources: readonly DataSourceDef[]
  dataConditions?: readonly DataConditionDef[]
  projectParams?: readonly ProjectParamItem[]
  states?: readonly EditorStateItem[]
  stateConfigs?: Readonly<Record<string, StateConfigEntry>>
  boardStateOverrides?: Readonly<Record<string, BoardStateOverridesMap>>
  manualBoardStateId?: string
  layerStateOverrides?: Readonly<Record<string, string>>
  resolvedTablesBySourceId?: ReadonlyMap<string, ResolvedTable[]>
  linkageSelections?: readonly ActiveLinkageSelection[]
  rowCarouselTick?: number
}

/**
 * Unified runtime resolution hook shared by Standalone Preview (`/preview/:id`)
 * and mirrors Editor Preview + Published Board evaluation order:
 * 1) Multi-state board & layer selection
 * 2) Charts (`resolveLayerChartState` with linkage + dataFilter)
 * 3) 2D Maps (`hydrateWhaleMap2dLayerData` with conditionContext + linkage)
 * 4) Linked images (`resolveLinkedImageLayer`)
 * 5) Option-role overrides (`relatedFields` + `conditionStyles` + `propertyConditionStyles`)
 * 6) 3D Twin bindings (`resolveSceneWithTwinDataBindings`)
 */
export function useBoardRuntimeResolution(params: UseBoardRuntimeResolutionParams) {
  const {
    boards,
    dataSources,
    dataConditions = [],
    projectParams = [],
    states = [{ id: "default", name: "默认状态" }],
    stateConfigs = {},
    boardStateOverrides = {},
    manualBoardStateId = "default",
    layerStateOverrides = {},
    resolvedTablesBySourceId = new Map<string, ResolvedTable[]>(),
    linkageSelections = [],
    rowCarouselTick = 0,
  } = params

  return useMemo(() => {
    const conditionContext = buildConditionContext({
      dataSources: dataSources as DataSourceDef[],
      resolvedTablesBySourceId,
      dataConditions: dataConditions as DataConditionDef[],
      projectParams: projectParams as ProjectParamItem[],
    })

    const mergedRows = new Map<string, Row[]>()
    let defaultStateRows: Row[] = []
    for (const b of boards) {
      const chartLayer = (b.scene.cuboids ?? []).find((l) => Boolean((l as EditableLayer).chart)) as EditableLayer | undefined
      if (chartLayer?.chart) {
        const cd = chartLayer.chart.data as Record<string, unknown>
        if (cd.sourceMode === "public" || cd.dataSourceMode === "public") {
          const rawPubId = typeof cd.publicSourceId === "string" && cd.publicSourceId ? cd.publicSourceId : undefined
          const effId =
            rawPubId && (resolvedTablesBySourceId.has(rawPubId) || dataSources.some((d) => d.id === rawPubId))
              ? rawPubId
              : dataSources[0]?.id
          const ds = effId ? dataSources.find((d) => d.id === effId) : undefined
          const tbls = effId ? resolvedTablesBySourceId.get(effId) : undefined
          const pubTableId = typeof cd.publicTableId === "string" ? cd.publicTableId : undefined
          const t =
            (tbls?.length ? findResolvedTableByIdOrName(tbls, pubTableId, ds) : undefined) ??
            (ds ? findResolvedTableByIdOrName(resolveStaticSourceTables(ds), pubTableId, ds) : undefined)
          if (t?.rows?.length) {
            defaultStateRows = t.rows
            break
          }
        } else if (Array.isArray(cd.rows) && cd.rows.length > 0) {
          defaultStateRows = cd.rows.filter((r): r is Row => Boolean(r && typeof r === "object" && !Array.isArray(r)))
          break
        }
      }
    }
    if (defaultStateRows.length === 0 && dataSources[0]) {
      defaultStateRows =
        resolvedTablesBySourceId.get(dataSources[0].id)?.[0]?.rows ??
        resolveStaticSourceTables(dataSources[0])[0]?.rows ??
        []
    }

    const effectiveBoardStateId =
      manualBoardStateId !== "default" || stateConfigs[manualBoardStateId]?.locked
        ? manualBoardStateId
        : evaluateStateConditions(
            buildAutoSwitchConfigList(states, stateConfigs),
            defaultStateRows,
            conditionContext,
          ) ?? manualBoardStateId

    const linkedByLayer: Record<string, number[]> = {}
    const resolveSceneLayers = (baseCuboids: EditableLayer[]): EditableLayer[] =>
      baseCuboids.map((layer) => {
        const res = resolveLayerWithStateAndHydration({
          layer,
          boardStateId: effectiveBoardStateId,
          manualLayerStateId: layerStateOverrides[layer.id],
          defaultStateRows,
          dataSources,
          resolvedTablesBySourceId,
          conditionContext,
          hydrateLayer: (stateLayer) => {
            if (stateLayer.chart) {
              const resolvedChart = resolveLayerChartState(stateLayer, {
                dataSources: dataSources as DataSourceDef[],
                resolvedTablesBySourceId,
                dataConditions: dataConditions as DataConditionDef[],
                projectParams: projectParams as ProjectParamItem[],
                linkageSelections: linkageSelections as ActiveLinkageSelection[],
                allLayers: baseCuboids,
                rowCarouselTick,
              })
              return {
                layer: { ...stateLayer, chart: resolvedChart.chartState },
                effectiveRows: resolvedChart.resolvedRows,
                alreadyFiltered: true,
                missingRequiredSlots: resolvedChart.missingRequiredSlots,
                linked: resolvedChart.linked,
              }
            }
            if (stateLayer.category === "map") {
              const mapCtx = {
                dataSources,
                resolvedTablesBySourceId,
                linkageSelections,
                conditionContext,
              }
              const mapHydrated = hydrateWhaleMap2dLayerData(stateLayer, mapCtx)
              const mapBindings = readWhaleMap2dConfig(mapHydrated).dataBindings
              const hasMapBindings = Boolean(
                mapBindings &&
                  Object.values(mapBindings).some((v) => typeof v === "string" && v.trim().length > 0),
              )
              if (hasMapBindings) {
                return {
                  layer: mapHydrated,
                  effectiveRows: extractWhaleMap2dEffectiveRows(mapHydrated, mapCtx),
                  alreadyFiltered: true,
                }
              }
              const rawRows = extractLayerRowsForStateEval(
                mapHydrated,
                defaultStateRows,
                dataSources,
                resolvedTablesBySourceId,
              )
              const filteredRows = applyWidgetConfigRowFilter(mapHydrated, rawRows, {
                dataSources,
                resolvedTablesBySourceId,
                dataConditions,
                conditionContext,
              })
              return {
                layer: mapHydrated,
                effectiveRows: [...filteredRows],
                alreadyFiltered: true,
              }
            }
            const withKitData = stateLayer.kit
              ? hydrateKitLayerPublicData(stateLayer, dataSources, resolvedTablesBySourceId, conditionContext)
              : stateLayer
            const withLinkedImg = resolveLinkedImageLayer(
              withKitData,
              linkageSelections,
              baseCuboids,
              dataSources,
              resolvedTablesBySourceId,
            )
            const hydrated = resolveLinkedTableLayer(withLinkedImg, linkageSelections, baseCuboids)
            const rawRows = extractLayerRowsForStateEval(
              hydrated,
              defaultStateRows,
              dataSources,
              resolvedTablesBySourceId,
            )
            const { rows: linkageFilteredRows } = filterNonChartRowsByLinkage(
              hydrated,
              rawRows,
              linkageSelections,
              baseCuboids,
            )
            const filteredRows = applyWidgetConfigRowFilter(hydrated, linkageFilteredRows, {
              dataSources,
              resolvedTablesBySourceId,
              dataConditions,
              conditionContext,
            })
            return {
              layer: hydrated,
              effectiveRows: [...filteredRows],
              alreadyFiltered: true,
            }
          },
          evaluateOptionRoles: (hydratedLayer, effectiveRows, alreadyFiltered, layerConditionContext) =>
            evaluateOptionRoleOverrides(hydratedLayer, {
              dataSources,
              resolvedTablesBySourceId,
              dataConditions,
              conditionContext: layerConditionContext,
              layerRows: effectiveRows,
              layerRowsAlreadyFiltered: alreadyFiltered,
            }),
        })
        if (res.linked && res.linked.length > 0) {
          linkedByLayer[layer.id] = res.linked
        }
        return res.layer
      })

    const resolvedBoards: ProjectBoard[] = boards.map((b) => {
      const baseCuboids = (b.scene.cuboids ?? []) as EditableLayer[]
      const nextCuboids = resolveSceneLayers(baseCuboids)
      const resolvedForeboard = b.scene.foreboard
        ? {
            ...b.scene.foreboard,
            cuboids: resolveSceneLayers((b.scene.foreboard.cuboids ?? []) as EditableLayer[]),
          }
        : b.scene.foreboard
      const resolvedBackboard = b.scene.backboard
        ? {
            ...b.scene.backboard,
            cuboids: resolveSceneLayers((b.scene.backboard.cuboids ?? []) as EditableLayer[]),
          }
        : b.scene.backboard

      const baseSettings = { ...DEFAULT_BOARD_SETTINGS, ...b.scene.settings }
      const boardView = resolveBoardStateView(
        baseSettings,
        b.scene.background,
        effectiveBoardStateId,
        boardStateOverrides[b.id],
      )

      const resolveSubTwinBindings = (
        subScene: EditableScene | null | undefined,
      ): EditableScene | null | undefined => {
        if (!subScene || !boardHasTwinBindings(subScene)) return subScene
        const subTwin = resolveSceneWithTwinDataBindings(subScene, {
          dataSources: dataSources as DataSourceDef[],
          resolvedTablesBySourceId,
          dataConditions: dataConditions as DataConditionDef[],
          projectParams: projectParams as ProjectParamItem[],
          linkageSelections: linkageSelections as ActiveLinkageSelection[],
          allLayers: (subScene.cuboids ?? []) as EditableLayer[],
        })
        for (const [k, v] of subTwin.boundRowsByNode) {
          mergedRows.set(k, v)
        }
        return subTwin.scene
      }

      const resolvedForeboardWithTwin = resolveSubTwinBindings(
        resolvedForeboard as EditableScene | null | undefined,
      )
      const resolvedBackboardWithTwin = resolveSubTwinBindings(
        resolvedBackboard as EditableScene | null | undefined,
      )

      const sceneWithLayers: EditableScene = {
        ...(b.scene as EditableScene),
        ...(boardView.background !== undefined ? { background: boardView.background } : {}),
        ...(resolvedForeboardWithTwin !== undefined
          ? { foreboard: resolvedForeboardWithTwin as ProjectBoard["scene"]["foreboard"] }
          : {}),
        ...(resolvedBackboardWithTwin !== undefined
          ? { backboard: resolvedBackboardWithTwin as ProjectBoard["scene"]["backboard"] }
          : {}),
        settings: boardView.settings,
        cuboids: nextCuboids,
      }

      if (!boardHasTwinBindings(sceneWithLayers)) {
        return { ...b, scene: sceneWithLayers as ProjectBoard["scene"] }
      }
      const twinRes = resolveSceneWithTwinDataBindings(sceneWithLayers, {
        dataSources: dataSources as DataSourceDef[],
        resolvedTablesBySourceId,
        dataConditions: dataConditions as DataConditionDef[],
        projectParams: projectParams as ProjectParamItem[],
        linkageSelections: linkageSelections as ActiveLinkageSelection[],
        allLayers: nextCuboids,
      })
      for (const [k, v] of twinRes.boundRowsByNode) {
        mergedRows.set(k, v)
      }
      return { ...b, scene: twinRes.scene as ProjectBoard["scene"] }
    })

    return {
      resolvedBoards,
      boundRowsByNode: mergedRows,
      effectiveBoardStateId,
      conditionContext,
      linkedByLayer: new Map(Object.entries(linkedByLayer)),
    }
  }, [
    boardStateOverrides,
    boards,
    dataConditions,
    dataSources,
    layerStateOverrides,
    linkageSelections,
    manualBoardStateId,
    projectParams,
    resolvedTablesBySourceId,
    rowCarouselTick,
    stateConfigs,
    states,
  ])
}
