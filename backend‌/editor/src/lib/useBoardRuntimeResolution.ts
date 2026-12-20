import { useMemo } from "react"
import type { DataConditionDef, DataSourceDef, ProjectParamItem } from "@/lib/api"
import {
  buildConditionContext,
  evaluateStateConditions,
  resolveLayerChartState,
  resolveStateLayer,
  type ActiveLinkageSelection,
  type ResolvedTable,
  type Row,
} from "@/lib/dataEngine"
import {
  buildAutoSwitchConfigList,
  extractLayerRowsForStateEval,
  resolveBoardStateView,
  resolveLayerEffectiveStateId,
  type BoardStateOverridesMap,
  type StateConfigEntry,
} from "@/lib/componentStates"
import { DEFAULT_BOARD_SETTINGS, type EditableLayer, type EditableScene, type EditorStateItem } from "@/lib/editorTypes"
import { resolveLinkedImageLayer } from "@/lib/linkageSelectionRuntime"
import { evaluateOptionRoleOverrides } from "@/lib/optionRoleRuntime"
import type { ProjectBoard } from "@/lib/projects"
import { boardHasTwinBindings, resolveSceneWithTwinDataBindings } from "@/lib/twinDataBinding"
import { hydrateWhaleMap2dLayerData } from "@/lib/whaleMap2dRuntime"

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
          const effId =
            typeof cd.publicSourceId === "string" && resolvedTablesBySourceId.has(cd.publicSourceId)
              ? cd.publicSourceId
              : dataSources[0]?.id
          const tbls = effId ? resolvedTablesBySourceId.get(effId) : undefined
          const t = (typeof cd.publicTableId === "string" ? tbls?.find((x) => x.id === cd.publicTableId) : undefined) ?? tbls?.[0]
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
      defaultStateRows = resolvedTablesBySourceId.get(dataSources[0].id)?.[0]?.rows ?? (dataSources[0].tables?.[0]?.rows as Row[] | undefined) ?? []
    }

    const effectiveBoardStateId =
      manualBoardStateId !== "default" || stateConfigs[manualBoardStateId]?.locked
        ? manualBoardStateId
        : evaluateStateConditions(
            buildAutoSwitchConfigList(states, stateConfigs),
            defaultStateRows,
            conditionContext,
          ) ?? manualBoardStateId

    const resolvedBoards: ProjectBoard[] = boards.map((b) => {
      const baseCuboids = (b.scene.cuboids ?? []) as EditableLayer[]
      const nextCuboids = baseCuboids.map((layer) => {
        const layerRows = extractLayerRowsForStateEval(
          layer,
          defaultStateRows,
          dataSources,
          resolvedTablesBySourceId,
        )
        const layerStateId = resolveLayerEffectiveStateId({
          layer,
          boardStateId: effectiveBoardStateId,
          manualLayerStateId: layerStateOverrides[layer.id],
          conditionContext,
          rows: layerRows,
        })

        let nextLayer = layer
        if (layer.chart) {
          const resolvedChart = resolveLayerChartState(layer, {
            dataSources: dataSources as DataSourceDef[],
            resolvedTablesBySourceId,
            dataConditions: dataConditions as DataConditionDef[],
            projectParams: projectParams as ProjectParamItem[],
            linkageSelections: linkageSelections as ActiveLinkageSelection[],
            allLayers: baseCuboids,
            rowCarouselTick,
          })
          nextLayer = { ...layer, chart: resolvedChart.chartState }
        } else if (layer.category === "map") {
          nextLayer = hydrateWhaleMap2dLayerData(layer, {
            dataSources,
            resolvedTablesBySourceId,
            linkageSelections,
            conditionContext,
          })
        } else {
          nextLayer = resolveLinkedImageLayer(
            layer,
            linkageSelections,
            baseCuboids,
            dataSources,
            resolvedTablesBySourceId,
          )
        }

        const withState = resolveStateLayer(nextLayer, layerStateId)
        return evaluateOptionRoleOverrides(withState, {
          dataSources,
          resolvedTablesBySourceId,
          dataConditions,
          conditionContext,
          layerRows,
        })
      })

      const baseSettings = { ...DEFAULT_BOARD_SETTINGS, ...b.scene.settings }
      const boardView = resolveBoardStateView(
        baseSettings,
        b.scene.background,
        effectiveBoardStateId,
        boardStateOverrides[b.id],
      )

      const sceneWithLayers: EditableScene = {
        ...(b.scene as EditableScene),
        ...(boardView.background !== undefined ? { background: boardView.background } : {}),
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
