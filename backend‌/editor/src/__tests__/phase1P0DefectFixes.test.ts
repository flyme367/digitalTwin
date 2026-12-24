import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Builder } from "flatbuffers"

import { mountPublishedProject } from "@/charts/publishedBoard"
import { CanvasEventSnapshot, EventKind } from "@/lib/generated/canvas-event/canvas_event"
import { extractAvailableFields } from "@/components/inspector/whaleMap2d/Map2dDataTab"
import {
  buildPreviewInteractionCallbacks,
  executePreviewWidgetInteractionRules,
  type PreviewCustomEventDeps,
} from "@/components/ProjectPreview"
import type { DataConditionDef, DataSourceDef } from "@/lib/api"
import {
  extractLayerRowsForStateEval,
  resolveLayerWithStateAndHydration,
  scopeConditionContextForLayer,
  type StateConfigEntry,
} from "@/lib/componentStates"
import { executeDataSource } from "@/lib/data/execution"
import { normalizeConditionToBoard } from "@/lib/data/operations"
import {
  buildConditionContext,
  evaluateStateConditions,
  findResolvedTableByIdOrName,
  resolveLayerChartState,
  resolveStaticSourceTables,
  type ResolvedTable,
  type Row,
} from "@/lib/dataEngine"
import { DEFAULT_BOARD_SETTINGS, type EditableLayer } from "@/lib/editorTypes"
import { LayerInteractions } from "@/lib/layerInteractions"
import type { LuaScriptWorkerLike, LuaWorkerOutboundMessage } from "@/lib/luaScriptHost"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import { applyWidgetConfigRowFilter, evaluateOptionRoleOverrides } from "@/lib/optionRoleRuntime"
import { handleKitLayerClick } from "@/kits/runtime"
import { resolveBindingSourceRows } from "@/lib/twinDataBinding"
import {
  createKitClickDeduper,
  executeChartInteractionAction,
  hasInteractive2dLayerAtPoint,
  TwinCanvasHost,
  type TwinDocumentInput,
} from "@/lib/twinRenderer"
import {
  createDefaultWhaleMap2dConfig,
  hydrateWhaleMap2dLayerData,
  parseMap2dFieldBindingRef,
  readWhaleMap2dConfig,
  writeWhaleMap2dConfigPatch,
} from "@/lib/whaleMap2dRuntime"
import { defaultMediaState } from "@/media/catalog"
import { MediaRuntimeManager, type MediaRuntimeHost } from "@/media/mediaRuntime"

function buildMockCanvas(): HTMLCanvasElement {
  return {
    width: 1280,
    height: 720,
    clientWidth: 1280,
    clientHeight: 720,
    dataset: {},
    style: {},
    parentElement: null,
    after: () => {},
    before: () => {},
    remove: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1280, height: 720 }),
  } as unknown as HTMLCanvasElement
}

async function withDomStub<T>(fn: () => T | Promise<T>): Promise<T> {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevWindow = (globalThis as { window?: unknown }).window
  const prevCustomEvent = (globalThis as { CustomEvent?: unknown }).CustomEvent
  const prevRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame
  const prevCancelRaf = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame
  const windowListeners = new Map<string, Set<(e: Event) => void>>()
  const stubEl = () => ({
    style: {},
    dataset: {},
    append() {},
    replaceChildren() {},
    addEventListener() {},
    removeEventListener() {},
    remove() {},
    requestFullscreen: async () => {},
  })
  const storage = new Map<string, string>()
  const makeStorage = () => ({
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, String(v))
    },
    removeItem: (k: string) => {
      storage.delete(k)
    },
  })
  if (typeof CustomEvent === "undefined") {
    ;(globalThis as { CustomEvent?: unknown }).CustomEvent = class {
      type: string
      detail: unknown
      constructor(type: string, init?: { detail?: unknown }) {
        this.type = type
        this.detail = init?.detail
      }
    }
  }
  ;(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = (
    cb: (ts: number) => void,
  ) => setTimeout(() => cb(Date.now()), 0) as unknown as number
  ;(globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = (id: number) => {
    clearTimeout(id as unknown as ReturnType<typeof setTimeout>)
  }
  ;(globalThis as { document?: unknown }).document = {
    createElement: stubEl,
    documentElement: stubEl(),
    fullscreenElement: null,
    addEventListener() {},
    removeEventListener() {},
    baseURI: new URL("../../node_modules/wasmoon/dist/index.html", import.meta.url).href,
  }
  ;(globalThis as { window?: unknown }).window = {
    localStorage: makeStorage(),
    sessionStorage: makeStorage(),
    addEventListener(type: string, cb: (e: Event) => void) {
      let set = windowListeners.get(type)
      if (!set) {
        set = new Set()
        windowListeners.set(type, set)
      }
      set.add(cb)
    },
    removeEventListener(type: string, cb: (e: Event) => void) {
      windowListeners.get(type)?.delete(cb)
    },
    dispatchEvent(ev: Event) {
      for (const cb of windowListeners.get(ev.type) ?? []) {
        cb(ev)
      }
      return true
    },
  }
  const hostProto = TwinCanvasHost.prototype as unknown as {
    init: (initialInput: unknown, publishedWire?: unknown) => Promise<void>
    update: (input: unknown, publishedWire?: unknown) => void
    dispose: () => void
  }
  const origInit = hostProto.init
  const origUpdate = hostProto.update
  const origDispose = hostProto.dispose
  hostProto.init = async function (this: TwinCanvasHost) {
    const mutable = this as unknown as { onStatus?: (s: { ready: boolean; backend?: string }) => void }
    queueMicrotask(() => mutable.onStatus?.({ ready: true, backend: "webgl2" }))
  }
  hostProto.update = function () {}
  hostProto.dispose = function () {}
  try {
    return await fn()
  } finally {
    hostProto.init = origInit
    hostProto.update = origUpdate
    hostProto.dispose = origDispose
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { window?: unknown }).window = prevWindow
    ;(globalThis as { CustomEvent?: unknown }).CustomEvent = prevCustomEvent
    ;(globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame = prevRaf
    ;(globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame = prevCancelRaf
  }
}

function makeDs(
  partial: Partial<DataSourceDef> & Pick<DataSourceDef, "id" | "name" | "type">,
): DataSourceDef {
  return {
    endpoint: "",
    refreshSec: 0,
    sampleJson: "",
    updatedAt: "2026-01-01T00:00:00Z",
    ...partial,
  }
}

function makeBarChartLayer(id: string, data: Record<string, unknown>, extra: Partial<EditableLayer> = {}): EditableLayer {
  return {
    id,
    name: id,
    category: "chart",
    presetId: "chart-bar",
    center: [0, 0, 0],
    size: [4, 0.05, 3],
    color: [1, 1, 1],
    opacity: 1,
    chart: {
      kind: "bar",
      data: {
        rows: [],
        ...data,
      },
    },
    ...extra,
  }
}

describe("Phase 1 P0 Regression Suite", () => {
  describe("DEF-CHART-11: Multi-table realtime isolation & dual-key table resolution", () => {
    const multiTableDs = makeDs({
      id: "ds_db_multi",
      name: "MySQL Multi",
      type: "mysql",
      connectorType: "mysql",
      tables: [
        {
          id: "tbl_uuid_alpha",
          name: "alpha_sales",
          columns: ["month", "sales"],
          rows: [{ month: "Jan", sales: 10 }],
        },
        {
          id: "tbl_uuid_beta",
          name: "beta_metrics",
          columns: ["region", "metric"],
          rows: [{ region: "North", metric: 99 }],
        },
      ],
    })

    it("never contaminates chart B with table A rows when live cache only contains table A", () => {
      const liveCache = new Map<string, ResolvedTable[]>([
        [
          "ds_db_multi",
          [
            {
              id: "alpha_sales",
              name: "alpha_sales",
              columns: ["month", "sales"],
              columnTypes: { month: "string", sales: "number" },
              rows: [{ month: "LiveJan", sales: 777 }],
            },
          ],
        ],
      ])
      const chartB = makeBarChartLayer("chart_beta", {
        sourceMode: "public",
        publicSourceId: "ds_db_multi",
        publicTableId: "tbl_uuid_beta",
        bindings: { xAxis: ["region"], yAxis: ["metric"] },
      })

      const res = resolveLayerChartState(chartB, {
        dataSources: [multiTableDs],
        resolvedTablesBySourceId: liveCache,
      })

      assert.deepEqual(res.resolvedRows, [{ region: "North", metric: 99 }])
      assert.equal(
        res.resolvedRows.some((r) => (r as Record<string, unknown>).month === "LiveJan"),
        false,
        "chart B must never receive alpha_sales live rows",
      )
    })

    it("resolves live realtime table tagged with SQL table_name when chart binds frontend UUID", () => {
      const liveCache = new Map<string, ResolvedTable[]>([
        [
          "ds_db_multi",
          [
            {
              id: "alpha_sales",
              name: "alpha_sales",
              columns: ["month", "sales"],
              columnTypes: { month: "string", sales: "number" },
              rows: [{ month: "LiveJan", sales: 777 }],
            },
            {
              id: "beta_metrics",
              name: "beta_metrics",
              columns: ["region", "metric"],
              columnTypes: { region: "string", metric: "number" },
              rows: [{ region: "LiveSouth", metric: 555 }],
            },
          ],
        ],
      ])
      const chartA = makeBarChartLayer("chart_alpha", {
        sourceMode: "public",
        publicSourceId: "ds_db_multi",
        publicTableId: "tbl_uuid_alpha",
        bindings: { xAxis: ["month"], yAxis: ["sales"] },
      })
      const chartB = makeBarChartLayer("chart_beta", {
        sourceMode: "public",
        publicSourceId: "ds_db_multi",
        publicTableId: "tbl_uuid_beta",
        bindings: { xAxis: ["region"], yAxis: ["metric"] },
      })

      const resA = resolveLayerChartState(chartA, {
        dataSources: [multiTableDs],
        resolvedTablesBySourceId: liveCache,
      })
      const resB = resolveLayerChartState(chartB, {
        dataSources: [multiTableDs],
        resolvedTablesBySourceId: liveCache,
      })

      assert.deepEqual(resA.resolvedRows, [{ month: "LiveJan", sales: 777 }])
      assert.deepEqual(resB.resolvedRows, [{ region: "LiveSouth", metric: 555 }])
    })

    it("findResolvedTableByIdOrName returns undefined on explicit multi-table miss (never tables[0])", () => {
      const tables = resolveStaticSourceTables(multiTableDs)
      assert.equal(tables.length, 2)
      assert.equal(findResolvedTableByIdOrName(tables, "tbl_uuid_beta", multiTableDs)?.name, "beta_metrics")
      assert.equal(findResolvedTableByIdOrName(tables, "beta_metrics", multiTableDs)?.id, "tbl_uuid_beta")
      assert.equal(findResolvedTableByIdOrName(tables, "nonexistent_table", multiTableDs), undefined)
    })
  })

  describe("DEF-STATE-02 & DEF-STATE-03: 4-stage pipeline, post-filter evaluation & static ds.tables", () => {
    const ds1 = makeDs({
      id: "ds-1",
      name: "DS1",
      type: "json",
      tables: [{ id: "t1", name: "t1", columns: ["name", "val"], rows: [{ name: "from-ds1", val: 10 }] }],
    })
    const ds2 = makeDs({
      id: "ds-2",
      name: "DS2",
      type: "json",
      tables: [{ id: "t2", name: "t2", columns: ["name", "val"], rows: [{ name: "from-ds2", val: 200 }] }],
    })

    it("DEF-STATE-02: resolves state-isolated publicSourceId BEFORE hydrating chart rows", () => {
      const layer = makeBarChartLayer(
        "chart-state-iso",
        {
          sourceMode: "public",
          publicSourceId: "ds-1",
          publicTableId: "t1",
          bindings: { xAxis: ["name"], yAxis: ["val"] },
          componentStates: [
            { id: "default", name: "默认", builtin: true },
            { id: "state-alt", name: "备用源" },
          ],
          stateOverrides: {
            "state-alt": {
              chartData: {
                sourceMode: "public",
                publicSourceId: "ds-2",
                publicTableId: "t2",
              },
            },
          },
        },
      )

      const resolvedTables = new Map<string, ResolvedTable[]>([
        ["ds-1", resolveStaticSourceTables(ds1)],
        ["ds-2", resolveStaticSourceTables(ds2)],
      ])
      const conditionContext = buildConditionContext({
        dataSources: [ds1, ds2],
        resolvedTablesBySourceId: resolvedTables,
      })

      const res = resolveLayerWithStateAndHydration({
        layer,
        boardStateId: "default",
        manualLayerStateId: "state-alt",
        defaultStateRows: [],
        dataSources: [ds1, ds2],
        resolvedTablesBySourceId: resolvedTables,
        conditionContext,
        hydrateLayer: (stateLayer) => {
          const chartRes = resolveLayerChartState(stateLayer, {
            dataSources: [ds1, ds2],
            resolvedTablesBySourceId: resolvedTables,
          })
          return {
            layer: { ...stateLayer, chart: chartRes.chartState },
            effectiveRows: chartRes.resolvedRows,
            alreadyFiltered: true,
          }
        },
        evaluateOptionRoles: (hydrated, effectiveRows, alreadyFiltered) =>
          evaluateOptionRoleOverrides(hydrated, {
            dataSources: [ds1, ds2],
            resolvedTablesBySourceId: resolvedTables,
            conditionContext,
            layerRows: effectiveRows,
            layerRowsAlreadyFiltered: alreadyFiltered,
          }),
      })

      assert.equal(res.effectiveStateId, "state-alt")
      assert.deepEqual(res.effectiveRows, [{ name: "from-ds2", val: 200 }])
      assert.deepEqual((res.layer.chart?.data as { rows?: Row[] } | undefined)?.rows, [{ name: "from-ds2", val: 200 }])
    })

    it("DEF-STATE-03: evaluates stateConfigs & optionRoleMeta.conditionStyles strictly on post-filter rows (and guards 0-row fallback)", () => {
      const rows: Row[] = [
        { name: "RowA", status: "alarm", val: 99 },
        { name: "RowB", status: "normal", val: 10 },
      ]
      const dsAlarm = makeDs({
        id: "ds-alarm",
        name: "AlarmDS",
        type: "json",
        tables: [{ id: "t_alarm", name: "t_alarm", columns: ["name", "status", "val"], rows }],
      })
      const condAlarm: DataConditionDef = {
        id: "cond-alarm",
        name: "Status is alarm",
        field: "status",
        operator: "eq",
        value: "alarm",
      }
      const resolvedTables = new Map<string, ResolvedTable[]>([
        ["ds-alarm", resolveStaticSourceTables(dsAlarm)],
      ])
      const conditionContext = buildConditionContext({
        dataSources: [dsAlarm],
        resolvedTablesBySourceId: resolvedTables,
        dataConditions: [condAlarm],
      })

      const runWithFilter = (filterEnabled: boolean, directValue = "normal") => {
        const layer = makeBarChartLayer(
          "chart-filtered",
          {
            sourceMode: "public",
            publicSourceId: "ds-alarm",
            publicTableId: "t_alarm",
            bindings: { xAxis: ["name"], yAxis: ["val"] },
            dataFilter: {
              enabled: filterEnabled,
              mode: "direct",
              directField: "status",
              directOperator: "eq",
              directValue,
            },
            componentStates: [
              { id: "default", name: "默认", builtin: true },
              { id: "alarm-state", name: "告警态" },
            ],
            stateConfigs: {
              "alarm-state": {
                autoSwitchMode: "data-condition",
                conditionIds: ["cond-alarm"],
              } as StateConfigEntry,
            },
            stateOverrides: {
              "alarm-state": { opacity: 0.5 },
            },
          },
          {
            panelBackground: "#112233",
            widgetConfig: {
              optionRoleMeta: {
                conditionStyles: {
                  panelBackground: {
                    fallbackValue: "#112233",
                    branches: [{ id: "b1", conditionId: "cond-alarm", value: "#ff0000" }],
                  },
                },
              },
            },
          },
        )
        return resolveLayerWithStateAndHydration({
          layer,
          boardStateId: "default",
          defaultStateRows: rows,
          dataSources: [dsAlarm],
          resolvedTablesBySourceId: resolvedTables,
          conditionContext,
          hydrateLayer: (stateLayer) => {
            const chartRes = resolveLayerChartState(stateLayer, {
              dataSources: [dsAlarm],
              resolvedTablesBySourceId: resolvedTables,
              dataConditions: [condAlarm],
            })
            return {
              layer: { ...stateLayer, chart: chartRes.chartState },
              effectiveRows: chartRes.resolvedRows,
              alreadyFiltered: true,
            }
          },
          evaluateOptionRoles: (hydrated, effectiveRows, alreadyFiltered) =>
            evaluateOptionRoleOverrides(hydrated, {
              dataSources: [dsAlarm],
              resolvedTablesBySourceId: resolvedTables,
              dataConditions: [condAlarm],
              conditionContext,
              layerRows: effectiveRows,
              layerRowsAlreadyFiltered: alreadyFiltered,
            }),
        })
      }

      // Filter keeps only status == "normal": alarm row is excluded -> must NOT trigger alarm state or red background
      const filteredNormal = runWithFilter(true, "normal")
      assert.equal(filteredNormal.effectiveStateId, "default")
      assert.equal(filteredNormal.layer.opacity, 1)
      assert.equal(filteredNormal.layer.panelBackground, "#112233")

      // Filter removes ALL rows -> empty array must NOT fall back to unfiltered source rows!
      const filteredEmpty = runWithFilter(true, "nonexistent")
      assert.deepEqual(filteredEmpty.effectiveRows, [])
      assert.equal(filteredEmpty.effectiveStateId, "default")
      assert.equal(filteredEmpty.layer.panelBackground, "#112233")

      // Filter disabled -> alarm row present -> BOTH alarm state AND red conditionStyle trigger!
      const unfiltered = runWithFilter(false)
      assert.equal(unfiltered.effectiveStateId, "alarm-state")
      assert.equal(unfiltered.layer.opacity, 0.5)
      assert.equal(unfiltered.layer.panelBackground, "#ff0000")
    })

    it("DEF-STATE-02: preserves multi-sheet static ds.tables across operations, execution, and twinDataBinding", async () => {
      const excelMultiSheet = makeDs({
        id: "ds_excel_4",
        name: "FactoryWorkbook",
        type: "excel",
        connectorType: "excel",
        sampleJson: JSON.stringify([{ col: "sheet1_only" }]),
        tables: [
          { id: "tbl_s1", name: "Sheet1", columns: ["col"], rows: [{ col: "s1" }] },
          { id: "tbl_s2", name: "Sheet2", columns: ["k"], rows: [{ k: "s2" }] },
          { id: "tbl_s3", name: "Sheet3", columns: ["m"], rows: [{ m: "s3" }] },
          { id: "tbl_s4", name: "Sheet4", columns: ["alarm_code"], rows: [{ alarm_code: "OVERHEAT" }] },
        ],
      })

      const staticTables = resolveStaticSourceTables(excelMultiSheet)
      assert.equal(staticTables.length, 4)
      assert.equal(staticTables[3]?.name, "Sheet4")

      // executeDataSource must keep all 4 static sheets even without contentBase64
      const execRes = await executeDataSource(excelMultiSheet)
      assert.equal(execRes.tables.length, 4)
      assert.deepEqual(execRes.tables[3]?.rows, [{ alarm_code: "OVERHEAT" }])

      // executeDataSource on a 1-table static JSON source with empty sampleJson must keep tables[0].rows (never wipe to [])
      const singleTableJson = makeDs({
        id: "ds_json_single",
        name: "SingleTableJson",
        type: "json",
        connectorType: "json",
        sampleJson: "",
        tables: [{ id: "tbl_1", name: "tbl_1", columns: ["name", "status"], rows: [{ name: "R1", status: "alarm" }] }],
      })
      const singleExecRes = await executeDataSource(singleTableJson)
      assert.equal(singleExecRes.tables.length, 1)
      assert.deepEqual(singleExecRes.tables[0]?.rows, [{ name: "R1", status: "alarm" }])

      // buildConditionContext + evaluateStateConditions can evaluate Sheet 4 via compound key & bare ds.id
      const ctx = buildConditionContext({ dataSources: [excelMultiSheet] })
      const byTableId = evaluateStateConditions(
        [
          {
            stateId: "hot",
            autoSwitchMode: "dataField",
            dataSourceId: "ds_excel_4:tbl_s4",
            dataField: "alarm_code",
            conditionOperator: "eq",
            expectedValue: "OVERHEAT",
          },
        ],
        [],
        ctx,
      )
      assert.equal(byTableId, "hot")

      const byBareSourceId = evaluateStateConditions(
        [
          {
            stateId: "hot_bare",
            autoSwitchMode: "dataField",
            dataSourceId: "ds_excel_4",
            dataField: "alarm_code",
            conditionOperator: "eq",
            expectedValue: "OVERHEAT",
          },
        ],
        [],
        ctx,
      )
      assert.equal(byBareSourceId, "hot_bare")

      // twinDataBinding resolveBindingSourceRows reads Sheet 4 by id OR name
      const rowsById = resolveBindingSourceRows(
        {
          id: "b-id",
          targetNodeId: "node-1",
          mode: "space",
          sourceId: "ds_excel_4",
          fieldMap: { tableId: "tbl_s4" },
        },
        { dataSources: [excelMultiSheet] },
      )
      const rowsByName = resolveBindingSourceRows(
        {
          id: "b-name",
          targetNodeId: "node-1",
          mode: "space",
          sourceId: "ds_excel_4",
          fieldMap: { tableId: "Sheet4" },
        },
        { dataSources: [excelMultiSheet] },
      )
      assert.deepEqual(rowsById, [{ alarm_code: "OVERHEAT" }])
      assert.deepEqual(rowsByName, [{ alarm_code: "OVERHEAT" }])
    })
  })

  describe("DEF-INTERACT-02 & DEF-INTERACT-03: Carousel targetId, control-custom, Preview & PublishedBoard events", () => {
    it("resolves empty/__self__ control-carousel target to __board__ on non-chart buttons, keeping layerId on charts", () => {
      const calls: Array<{ targetId: string; payload?: string }> = []
      const btnLayer: EditableLayer = {
        id: "btn-carousel",
        name: "轮播按钮",
        category: "control",
        presetId: "control-button",
        center: [0, 0, 0],
        size: [2, 0.05, 1],
        color: [1, 1, 1],
        opacity: 1,
      }
      const chartLayer = makeBarChartLayer("chart-carousel", {})

      executeChartInteractionAction(
        {
          id: "r1",
          enabled: true,
          trigger: "click",
          action: "control-carousel",
          target: "",
          actionPayload: "pause",
          delayMs: 0,
        },
        { layerId: "btn-carousel", seriesIndex: 0, dataIndex: 0, category: "" },
        {
          getLayer: (id) => (id === "btn-carousel" ? btnLayer : chartLayer),
          controlCarousel: (targetId, payload) => calls.push({ targetId, payload }),
        },
      )
      executeChartInteractionAction(
        {
          id: "r2",
          enabled: true,
          trigger: "click",
          action: "control-carousel",
          target: "__self__",
          actionPayload: "play",
          delayMs: 0,
        },
        { layerId: "chart-carousel", seriesIndex: 0, dataIndex: 0, category: "" },
        {
          getLayer: (id) => (id === "chart-carousel" ? chartLayer : btnLayer),
          controlCarousel: (targetId, payload) => calls.push({ targetId, payload }),
        },
      )

      assert.deepEqual(calls, [
        { targetId: "__board__", payload: "pause" },
        { targetId: "chart-carousel", payload: "play" },
      ])

      // LayerInteractions preserves targetId on controlCarousel effect
      const li = new LayerInteractions()
      const doc: TwinDocumentInput = {
        mode: "preview",
        activeBoard: {
          id: "b1",
          name: "Board 1",
          scene: {
            view: "board",
            cuboids: [
              {
                ...btnLayer,
                interactions: [
                  {
                    id: "li-c1",
                    enabled: true,
                    trigger: "click",
                    action: "control-carousel",
                    target: "__self__",
                    actionPayload: "toggle",
                    delayMs: 0,
                  },
                ],
              },
            ],
          },
        },
        selectedIds: [],
        showGrid: false,
        showRulers: false,
        zoom: "fit",
      }
      const runRes = li.run(doc, "btn-carousel", "click")
      const carouselEff = runRes.effects.find((e) => e.type === "controlCarousel")
      assert.deepEqual(carouselEff, {
        type: "controlCarousel",
        targetId: "__board__",
        payload: "toggle",
      })
    })

    it("executes button layer.interactions in ProjectPreview (popup, carousel, run-script, params, payload, navigate, logout, control-custom)", () => {
      const popupLayer: EditableLayer = {
        id: "popup-kit-1",
        name: "弹窗",
        category: "control",
        presetId: "group-popup",
        hidden: true,
        center: [0, 0, 0],
        size: [4, 0.05, 3],
        color: [1, 1, 1],
        opacity: 1,
        kit: {
          widgetType: "widget.group.popup",
          popupOpen: false,
          source: { type: "widget.group.popup" },
        } as unknown as EditableLayer["kit"],
      }
      const tabKitLayer: EditableLayer = {
        id: "tab-kit-1",
        name: "选项卡",
        category: "control",
        presetId: "control-tabs",
        center: [0, 0, 0],
        size: [4, 0.05, 1],
        color: [1, 1, 1],
        opacity: 1,
        kit: {
          widgetType: "widget.basic.tab",
          activeTabIndex: 0,
          source: { type: "widget.basic.tab" },
        } as unknown as EditableLayer["kit"],
      }
      const triggerButton: EditableLayer = {
        id: "btn-master",
        name: "主控按钮",
        category: "control",
        presetId: "control-button",
        center: [0, 0, 0],
        size: [2, 0.05, 1],
        color: [1, 1, 1],
        opacity: 1,
        interactions: [
          { id: "i1", enabled: true, trigger: "click", action: "control-popup", target: "popup-kit-1", actionPayload: "open", delayMs: 0 },
          { id: "i2", enabled: true, trigger: "click", action: "control-carousel", target: "", actionPayload: "pause", delayMs: 0 },
          { id: "i3", enabled: true, trigger: "click", action: "run-script", target: "__self__", actionPayload: "print('hi')", delayMs: 0 },
          { id: "i4", enabled: true, trigger: "click", action: "update-param", target: "", actionPayload: "city=Shanghai", delayMs: 0 },
          { id: "i5", enabled: true, trigger: "click", action: "payload-write", target: "ds_1", actionPayload: '[{"v":1}]', delayMs: 0 },
          { id: "i6", enabled: true, trigger: "click", action: "clear-payload", target: "ds_1", delayMs: 0 },
          { id: "i7", enabled: true, trigger: "click", action: "navigate-board", target: "board-2", delayMs: 0 },
          { id: "i8", enabled: true, trigger: "click", action: "guest-logout", target: "", delayMs: 0 },
          { id: "i9", enabled: true, trigger: "click", action: "control-custom:selectItem", target: "tab-kit-1", actionPayload: "2", delayMs: 0 },
        ],
      }

      const log: string[] = []
      let carousel = true
      const deps: PreviewCustomEventDeps = {
        boardScene: { view: "board", cuboids: [popupLayer, tabKitLayer, triggerButton] },
        orderedBoardIds: ["board-1", "board-2"],
        host: null,
        getLayerEntry: (id) => {
          const hit = [popupLayer, tabKitLayer, triggerButton].find((l) => l.id === id)
          return hit ? { boardId: "board-1", layer: hit } : undefined
        },
        updateLayer: (id, patch) => log.push(`updateLayer:${id}:${JSON.stringify(patch)}`),
        updateKitPopup: (_b, id, open) => log.push(`kitPopup:${id}:${open}`),
        updateKitTab: (_b, id, idx) => log.push(`kitTab:${id}:${idx}`),
        updateKitActiveIndex: (_b, id, idx) => log.push(`kitIndex:${id}:${idx}`),
        setCarouselPlaying: (playing) => {
          carousel = playing
          log.push(`carousel:${playing}`)
        },
        isCarouselPlaying: () => carousel,
        navigateBoard: (bId) => log.push(`nav:${bId}`),
        onUpdateParam: (k, v) => log.push(`param:${k}=${v}`),
        onPayloadWrite: (sid) => log.push(`payloadWrite:${sid}`),
        onClearPayload: (sid) => log.push(`clearPayload:${sid}`),
        onGuestLogout: () => log.push("guestLogout"),
        onRunInlineScript: (code) => log.push(`script:${code}`),
      }

      const count = executePreviewWidgetInteractionRules({
        layer: triggerButton,
        kind: "button",
        value: "click",
        handledByKit: false,
        deps,
      })

      assert.equal(count, 9)
      assert.ok(log.includes("kitPopup:popup-kit-1:true"))
      assert.ok(log.includes("carousel:false"))
      assert.ok(log.includes("script:print('hi')"))
      assert.ok(log.includes("param:city=Shanghai"))
      assert.ok(log.includes("payloadWrite:ds_1"))
      assert.ok(log.includes("clearPayload:ds_1"))
      assert.ok(log.includes("nav:board-2"))
      assert.ok(log.includes("guestLogout"))
      assert.ok(log.includes("kitIndex:tab-kit-1:2"))

      // Also verify buildPreviewInteractionCallbacks handles control-custom:openPopup via widgetCustom
      const cbs = buildPreviewInteractionCallbacks(deps, {
        ownerLayerId: "btn-master",
        scopedPayload: { layerId: "btn-master", seriesIndex: 0, dataIndex: 0, category: "" },
      })
      cbs.widgetCustom?.("popup-kit-1", "closePopup")
      assert.ok(log.includes("kitPopup:popup-kit-1:false"))
    })

    it("publishedBoard wires Lua onLog, dt:control-custom, dt:noop-payload, dt:control-carousel, webhook channel alias & getRealtimeSourceIds", async () => {
      const createLuaWorker = (): LuaScriptWorkerLike => {
        let terminated = false
        const engP = LuaScriptSandboxEngine.create().then((e) => {
          if (terminated) {
            e.close()
            return null
          }
          return e
        })
        const worker: LuaScriptWorkerLike = {
          onmessage: null,
          onerror: null,
          postMessage(msg) {
            if (terminated || typeof msg !== "object" || msg instanceof ArrayBuffer || msg.kind !== "batch") {
              return
            }
            void engP.then((e) => {
              if (!e || terminated) return
              const outBuf = e.handleBinaryInput(msg.buffer)
              worker.onmessage?.({
                data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
              } as MessageEvent<LuaWorkerOutboundMessage>)
            })
          },
          terminate() {
            terminated = true
            void engP.then((e) => e?.close())
          },
        }
        return worker
      }

      const scriptLogs: Array<{ scriptId: string; level: string; message: string }> = []
      const luaLogEvents: unknown[] = []
      let carouselState: boolean | null = null

      await withDomStub(async () => {
        window.addEventListener("dt:lua-log", (ev) => {
          luaLogEvents.push((ev as CustomEvent).detail)
        })

        const player = mountPublishedProject(
          buildMockCanvas(),
          {
            id: "proj-p0-pub",
            name: "P0 Published Parity",
            dataSources: [
              {
                id: "ds_webhook_uuid",
                name: "Webhook Source",
                type: "webhook",
                connectorType: "webhook",
                config: { channel: "factory_alerts" },
                tables: [{ id: "tbl_wh", name: "default", columns: ["msg"], rows: [{ msg: "init" }] }],
              },
              {
                id: "ds_static_csv",
                name: "Static CSV",
                type: "csv",
                connectorType: "csv",
                tables: [],
              },
            ],
            boards: [
              {
                id: "board-1",
                name: "Board 1",
                scene: {
                  view: "board",
                  settings: { ...DEFAULT_BOARD_SETTINGS },
                  cuboids: [
                    {
                      id: "popup-1",
                      name: "Popup",
                      category: "group",
                      presetId: "group-popup",
                      hidden: true,
                      center: [0, 0, 0],
                      size: [4, 0.05, 3],
                      color: [1, 1, 1],
                      opacity: 1,
                    },
                  ],
                  extensions: [
                    {
                      id: "ext-log",
                      name: "LogExt",
                      enabled: true,
                      code: `
local Ext = {}
function Ext:mounted()
  print("hello_publish_lua_log")
end
return Ext
`,
                    },
                  ],
                },
              },
              {
                id: "board-2",
                name: "Board 2",
                scene: { view: "board", settings: { ...DEFAULT_BOARD_SETTINGS }, cuboids: [] },
              },
            ],
          },
          null,
          {
            luaWorkerFactory: createLuaWorker,
            realtimeManaged: true,
            onScriptLog: (entry) => scriptLogs.push(entry),
            onCarouselChange: (playing) => {
              carouselState = playing
            },
          },
        )

        try {
          // 1. getRealtimeSourceIds includes webhook and excludes local csv
          assert.deepEqual(player.getRealtimeSourceIds(), ["ds_webhook_uuid"])

          // 2. dt:control-carousel controls board carousel even when targetId is empty/__board__
          window.dispatchEvent(
            new CustomEvent("dt:control-carousel", { detail: { targetId: "__board__", payload: "start" } }),
          )
          assert.equal(carouselState, true)
          window.dispatchEvent(
            new CustomEvent("dt:control-carousel", { detail: { targetId: "", payload: "pause" } }),
          )
          assert.equal(carouselState, false)

          // 3. dt:noop-payload forwards to onScriptLog
          window.dispatchEvent(
            new CustomEvent("dt:noop-payload", { detail: { payloadJson: '{"probe":42}' } }),
          )
          assert.ok(scriptLogs.some((l) => l.message.includes('{"probe":42}')))

          // 4. dt:control-custom handles openPopup without throwing and routes to controlPopup
          window.dispatchEvent(
            new CustomEvent("dt:control-custom", {
              detail: { targetId: "popup-1", command: "openPopup", payload: "" },
            }),
          )

          // 5. applyRealtimeTable accepts webhook channel alias ("factory_alerts" -> "ds_webhook_uuid")
          player.applyRealtimeTable("factory_alerts", {
            id: "factory_alerts",
            name: "factory_alerts",
            columns: ["msg"],
            columnTypes: { msg: "string" },
            rows: [{ msg: "live_alert" }],
          })

          // 6. Lua print() reaches onScriptLog & dt:lua-log!
          const deadline = Date.now() + 8_000
          while (Date.now() < deadline && !scriptLogs.some((l) => l.message.includes("hello_publish_lua_log"))) {
            await new Promise((r) => setTimeout(r, 20))
          }
          assert.ok(
            scriptLogs.some((l) => l.message.includes("hello_publish_lua_log")),
            `expected Lua print() in onScriptLog, got: ${JSON.stringify(scriptLogs)}`,
          )
          assert.ok(luaLogEvents.length > 0, "expected dt:lua-log window event")
        } finally {
          player.dispose()
        }
      })
    })
  })

  describe("DEF-CARVID-05/06: VideoCarouselDecoder binds all items, uploads frames & recovers from 404s", () => {
    type FakeVideoEl = {
      src: string
      muted: boolean
      loop: boolean
      playsInline: boolean
      crossOrigin: string
      preload: string
      playbackRate: number
      volume: number
      currentTime: number
      duration: number
      readyState: number
      videoWidth: number
      videoHeight: number
      paused: boolean
      ended: boolean
      error: { code: number } | null
      rvfcCallbacks: Array<() => void>
      rvfcCount: number
      playCalls: number
      listeners: Map<string, Set<() => void>>
      addEventListener: (ev: string, cb: () => void) => void
      removeEventListener: (ev: string, cb: () => void) => void
      emit: (ev: string) => void
      play: () => Promise<void>
      pause: () => void
      load: () => void
      removeAttribute: (k: string) => void
      requestVideoFrameCallback: (cb: () => void) => number
    }

    function createFakeVideoFactory(brokenUrls: Set<string>): {
      videos: FakeVideoEl[]
      createVideo: () => FakeVideoEl
    } {
      const videos: FakeVideoEl[] = []
      const createVideo = (): FakeVideoEl => {
        const el: FakeVideoEl = {
          src: "",
          muted: false,
          loop: false,
          playsInline: false,
          crossOrigin: "",
          preload: "",
          playbackRate: 1,
          volume: 1,
          currentTime: 5,
          duration: 10,
          readyState: 4,
          videoWidth: 640,
          videoHeight: 360,
          paused: true,
          ended: false,
          error: null,
          rvfcCallbacks: [],
          rvfcCount: 0,
          playCalls: 0,
          listeners: new Map(),
          addEventListener(ev, cb) {
            let set = el.listeners.get(ev)
            if (!set) {
              set = new Set()
              el.listeners.set(ev, set)
            }
            set.add(cb)
          },
          removeEventListener(ev, cb) {
            el.listeners.get(ev)?.delete(cb)
          },
          emit(ev) {
            for (const cb of el.listeners.get(ev) ?? []) {
              cb()
            }
          },
          play() {
            el.playCalls += 1
            if (brokenUrls.has(el.src)) {
              el.error = { code: 4 }
              const err = new Error("MEDIA_ERR_SRC_NOT_SUPPORTED")
              err.name = "NotSupportedError"
              return Promise.reject(err)
            }
            el.paused = false
            el.emit("play")
            return Promise.resolve()
          },
          pause() {
            el.paused = true
          },
          load() {},
          removeAttribute(k) {
            if (k === "src") el.src = ""
          },
          requestVideoFrameCallback(cb) {
            el.rvfcCount += 1
            el.rvfcCallbacks.push(cb)
            return el.rvfcCount
          },
        }
        videos.push(el)
        return el
      }
      return { videos, createVideo }
    }

    async function runWithFakeVideos(
      urls: string[],
      brokenUrls: Set<string>,
      testBody: (ctx: {
        videos: FakeVideoEl[]
        uploaded: Array<{ key: string; video?: FakeVideoEl; width?: number; height?: number }>
        events: Array<{ layerId: string; trigger: string }>
        runtimeSnapshots: Uint8Array[]
      }) => Promise<void>,
    ) {
      const prevDoc = (globalThis as { document?: unknown }).document
      const prevWindow = (globalThis as { window?: unknown }).window
      const prevOffscreen = (globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas
      const { videos, createVideo } = createFakeVideoFactory(brokenUrls)
      const uploaded: Array<{ key: string; video?: FakeVideoEl; width?: number; height?: number }> = []
      const events: Array<{ layerId: string; trigger: string }> = []
      const runtimeSnapshots: Uint8Array[] = []

      ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = class {
        width: number
        height: number
        constructor(w: number, h: number) {
          this.width = w
          this.height = h
        }
        getContext() {
          return {
            clearRect() {},
            drawImage() {},
            getImageData: (_x: number, _y: number, w: number, h: number) => ({
              data: new Uint8ClampedArray(w * h * 4),
            }),
          }
        }
      }
      ;(globalThis as { document?: unknown }).document = {
        createElement: (tag: string) => {
          if (tag === "video") return createVideo()
          return {
            width: 0,
            height: 0,
            getContext: () => ({
              clearRect() {},
              drawImage() {},
              getImageData: (_x: number, _y: number, w: number, h: number) => ({
                data: new Uint8ClampedArray(w * h * 4),
              }),
            }),
          }
        },
        baseURI: "https://example.test/",
      }
      ;(globalThis as { window?: unknown }).window = {
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
      }

      const host: MediaRuntimeHost = {
        registerImage: (key, _rgba, width, height) => {
          uploaded.push({ key, width, height })
        },
        registerExternalVideo: (key, video) => {
          uploaded.push({ key, video: video as unknown as FakeVideoEl })
        },
        updateMediaRuntime: (_layerId, snapshot) => {
          runtimeSnapshots.push(snapshot)
        },
      }
      const mgr = new MediaRuntimeManager(
        () => host,
        (layerId, trigger) => {
          events.push({ layerId, trigger })
        },
      )
      const baseMedia = defaultMediaState("carouselVideo", [])
      const layer: EditableLayer = {
        id: "carvid-1",
        name: "轮播视频",
        category: "media",
        presetId: "media-carousel-video",
        center: [0, 0, 0],
        size: [4, 0.05, 3],
        color: [1, 1, 1],
        opacity: 1,
        media: {
          ...baseMedia,
          kind: "carouselVideo",
          autoplay: true,
          muted: true,
          loop: true,
          srcs: [...urls],
        },
      }
      try {
        mgr.sync([layer], true)
        await new Promise((r) => setTimeout(r, 20))
        await testBody({ videos, uploaded, events, runtimeSnapshots })
      } finally {
        mgr.dispose()
        ;(globalThis as { document?: unknown }).document = prevDoc
        ;(globalThis as { window?: unknown }).window = prevWindow
        ;(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas = prevOffscreen
      }
    }

    it("DEF-CARVID-05: switches past broken first item, resets currentTime=0, binds rVFC on non-first video and uploads frames", async () => {
      await runWithFakeVideos(
        ["https://cdn.test/missing0.mp4", "https://cdn.test/good1.mp4"],
        new Set(["https://cdn.test/missing0.mp4"]),
        async ({ videos, uploaded }) => {
          assert.equal(videos.length, 2)
          const good1 = videos[1]!
          assert.equal(good1.currentTime, 0, "switchTo must reset next video currentTime to 0")
          assert.ok(good1.rvfcCount > 0, "non-first video must register requestVideoFrameCallback")
          const before = uploaded.length
          // Wait past 33ms frame throttle before invoking rVFC
          await new Promise((r) => setTimeout(r, 40))
          good1.rvfcCallbacks.shift()?.()
          assert.ok(uploaded.length > before, "non-first carousel video must upload frames via rVFC")
          assert.equal(uploaded[uploaded.length - 1]?.video, good1)
        },
      )
    })

    it("DEF-CARVID-06: skips preloaded mid-list 404 video and continues playing item 2 cleanly", async () => {
      await runWithFakeVideos(
        ["https://cdn.test/good0.mp4", "https://cdn.test/missing1.mp4", "https://cdn.test/good2.mp4"],
        new Set(["https://cdn.test/missing1.mp4"]),
        async ({ videos, uploaded, events }) => {
          assert.equal(videos.length, 3)
          // Background preload of element[1] fails with error while element[0] is still playing
          videos[1]!.error = { code: 4 }
          videos[1]!.emit("error")

          // Now element[0] finishes playback
          videos[0]!.emit("ended")
          await new Promise((r) => setTimeout(r, 20))

          // Carousel must skip broken element[1] and activate element[2]
          const good2 = videos[2]!
          assert.equal(good2.paused, false, "carousel must skip pre-errored mid-list 404 to item 2")
          assert.equal(good2.currentTime, 0)
          assert.ok(good2.rvfcCount > 0, "item 2 must attach requestVideoFrameCallback")
          const before = uploaded.length
          await new Promise((r) => setTimeout(r, 40))
          good2.rvfcCallbacks.shift()?.()
          assert.ok(uploaded.length > before, "item 2 must upload frames")
          assert.equal(uploaded[uploaded.length - 1]?.video, good2)
          assert.ok(events.some((e) => e.trigger === "videoEnded"))
        },
      )
    })

    it("DEF-CARVID-06: stops cleanly when ALL carousel videos fail (no infinite error loop)", async () => {
      await runWithFakeVideos(
        ["https://cdn.test/bad0.mp4", "https://cdn.test/bad1.mp4"],
        new Set(["https://cdn.test/bad0.mp4", "https://cdn.test/bad1.mp4"]),
        async ({ videos, runtimeSnapshots }) => {
          await new Promise((r) => setTimeout(r, 40))
          const totalPlays = videos.reduce((sum, v) => sum + v.playCalls, 0)
          assert.ok(totalPlays <= 2, `expected bounded attempts when all videos fail, got ${totalPlays}`)
          assert.ok(videos.every((v) => v.paused === true), "all broken videos must remain paused")
          assert.ok(runtimeSnapshots.length > 0, "must emit final runtime snapshot after stopping")
        },
      )
    })
  })

  describe("DEF-MAP2D-01: Multi-table independent sub-layer hydration, all 10 UI fields & ::/. separators", () => {
    const mapMultiSheetDs = makeDs({
      id: "ds_map_5",
      name: "MapWorkbook",
      type: "excel",
      connectorType: "excel",
      tables: [
        {
          id: "t_outline",
          name: "Outline",
          columns: ["province", "val", "tip"],
          rows: [{ province: "北京市", val: 88, tip: "北京总览" }],
        },
        {
          id: "t_breath",
          name: "Breathing",
          columns: ["coord", "score", "btip"],
          rows: [
            { coord: "121.47,31.23", score: 66, btip: "上海呼吸点" },
            { coord: "not-a-coord", score: 12, btip: "应被breathingUseLonLat过滤" },
          ],
        },
        {
          id: "t_fly",
          name: "Flylines",
          columns: ["from_pt", "to_pt", "ftip"],
          rows: [{ from_pt: "116.4,39.9", to_pt: "121.47,31.23", ftip: "京沪航线" }],
        },
        {
          id: "t_markers",
          name: "Markers",
          columns: ["pos", "mname", "mpop", "mtip"],
          rows: [{ pos: "113.26,23.13", mname: "广州站", mpop: "<b>详情弹窗</b>", mtip: "广州提示" }],
        },
        {
          id: "t_shapes",
          name: "Shapes",
          columns: ["sname", "pts", "radius"],
          rows: [
            { sname: "围栏A", pts: "[[116.1,39.8],[116.5,39.8],[116.3,40.1]]", radius: 0 },
            { sname: "警戒圈B", pts: "116.4,39.9", radius: 5000 },
          ],
        },
        {
          id: "t_weather",
          name: "Weather",
          columns: ["wpos", "wuv"],
          rows: [{ wpos: "120.15,30.28", wuv: "3,4" }],
        },
      ],
    })

    it("Map2dDataTab extractAvailableFields scans ALL ds.tables (not just tables[0])", () => {
      const fields = extractAvailableFields([mapMultiSheetDs])
      assert.ok(fields.includes("MapWorkbook::Outline::province"))
      assert.ok(fields.includes("MapWorkbook::Flylines::ftip"))
      assert.ok(fields.includes("MapWorkbook::Markers::mpop"))
      assert.ok(fields.includes("MapWorkbook::Shapes::radius"))
      assert.ok(fields.includes("MapWorkbook::Weather::wuv"))
    })

    it("hydrates all 5 sub-layers independently from separate tables and populates all 10 previously unhydrated fields", () => {
      // Mix `::` (Map2dDataTab format) and `.` (legacy format) to prove both work seamlessly!
      const mapLayer: EditableLayer = {
        id: "map-2d-1",
        name: "2D地图",
        category: "map",
        presetId: "map-2d-china",
        center: [0, 0, 0],
        size: [8, 0.05, 5],
        color: [1, 1, 1],
        opacity: 1,
        widgetConfig: writeWhaleMap2dConfigPatch(undefined, {
          ...createDefaultWhaleMap2dConfig("map-2d-china"),
          dataBindings: {
            baseProvinceField: "MapWorkbook::Outline::province",
            baseValueField: "MapWorkbook::Outline::val",
            baseTooltipField: "MapWorkbook::Outline::tip",
            breathingLocationField: "MapWorkbook.Breathing.coord",
            breathingValueField: "MapWorkbook.Breathing.score",
            breathingTooltipField: "MapWorkbook.Breathing.btip",
            breathingUseLonLat: true,
            flylineFromField: "MapWorkbook::Flylines::from_pt",
            flylineToField: "MapWorkbook::Flylines::to_pt",
            flylineTooltipField: "MapWorkbook::Flylines::ftip",
            markerLocationField: "MapWorkbook::Markers::pos",
            markerNameField: "MapWorkbook::Markers::mname",
            markerPopupField: "MapWorkbook::Markers::mpop",
            markerTooltipField: "MapWorkbook::Markers::mtip",
            shapeNameField: "MapWorkbook::Shapes::sname",
            shapePointsField: "MapWorkbook::Shapes::pts",
            shapeRadiusField: "MapWorkbook::Shapes::radius",
            heatLocationField: "MapWorkbook::Weather::wpos",
            weatherDataField: "MapWorkbook::Weather::wuv",
          },
        }),
      }

      const hydrated = hydrateWhaleMap2dLayerData(mapLayer, { dataSources: [mapMultiSheetDs] })
      const cfg = readWhaleMap2dConfig(hydrated)

      // 1. Base outline + baseTooltipField
      assert.equal(cfg.outline?.data?.length, 1)
      assert.equal(cfg.outline?.data?.[0]?.name, "北京市")
      assert.equal(cfg.outline?.data?.[0]?.value, 88)
      assert.equal(cfg.outline?.data?.[0]?.tooltip, "北京总览")

      // 2. Breathing isolated into outline.breathingData + breathingTooltipField + breathingUseLonLat
      assert.equal(cfg.outline?.breathingData?.length, 1, "breathingUseLonLat=true must skip non-coordinate rows")
      assert.deepEqual(cfg.outline?.breathingData?.[0]?.lonLat, [121.47, 31.23])
      assert.equal(cfg.outline?.breathingData?.[0]?.value, 66)
      assert.equal(cfg.outline?.breathingData?.[0]?.tooltip, "上海呼吸点")

      // 3. Flylines + flylineTooltipField
      assert.equal(cfg.flylines?.length, 1)
      assert.equal(cfg.flylines?.[0]?.tooltip, "京沪航线")

      // 4. Markers + markerPopupField + markerTooltipField
      assert.equal(cfg.markers?.length, 1)
      assert.equal(cfg.markers?.[0]?.name, "广州站")
      assert.equal(cfg.markers?.[0]?.popupContent, "<b>详情弹窗</b>")
      assert.equal(cfg.markers?.[0]?.tooltip, "广州提示")

      // 5. Shapes (polygon + circle) + shapeNameField/shapePointsField/shapeRadiusField
      assert.equal(cfg.shapes?.length, 2)
      assert.equal(cfg.shapes?.[0]?.kind, "polygon")
      assert.equal(cfg.shapes?.[0]?.name, "围栏A")
      assert.equal(cfg.shapes?.[0]?.points?.length, 3)
      assert.equal(cfg.shapes?.[1]?.kind, "circle")
      assert.equal(cfg.shapes?.[1]?.name, "警戒圈B")
      assert.equal(cfg.shapes?.[1]?.radiusKm, 5000)

      // 6. Weather + weatherDataField (heatPoints, weatherSamples, windFieldUvJson)
      assert.equal(cfg.heatPoints?.length, 1)
      assert.equal(cfg.heatPoints?.[0]?.value, 5) // hypot(3, 4) = 5
      assert.equal(cfg.weatherSamples?.length, 1)
      assert.equal(cfg.weatherSamples?.[0]?.u, 3)
      assert.equal(cfg.weatherSamples?.[0]?.v, 4)
      assert.ok(cfg.windFieldUvJson?.includes('"u":3'))

      // 7. parseMap2dFieldBindingRef & componentStates.extractLayerRowsForStateEval support BOTH `::` and `.`
      assert.deepEqual(parseMap2dFieldBindingRef("MapWorkbook::Outline::province"), {
        sourceOrTable: "MapWorkbook",
        tableName: "Outline",
        field: "province",
      })
      assert.deepEqual(parseMap2dFieldBindingRef("MapWorkbook.Breathing.coord"), {
        sourceOrTable: "MapWorkbook",
        tableName: "Breathing",
        field: "coord",
      })
      const extracted = extractLayerRowsForStateEval(mapLayer, [], [mapMultiSheetDs])
      assert.deepEqual(extracted, [{ province: "北京市", val: 88, tip: "北京总览" }])
    })
  })

  describe("Phase 1 P0: REST API error body & status preservation", () => {
    it("preserves HTTP 500 status & JSON error body instead of overwriting rawText with stale sampleJson", async () => {
      const prevFetch = globalThis.fetch
      const errorBody = JSON.stringify({ code: "E_UPSTREAM", detail: "database pool exhausted" })
      globalThis.fetch = (async () =>
        new Response(errorBody, {
          status: 500,
          statusText: "Internal Server Error",
          headers: { "content-type": "application/json" },
        })) as typeof fetch
      try {
        const restDs = makeDs({
          id: "ds_rest_500",
          name: "Broken REST",
          type: "rest",
          connectorType: "rest",
          endpoint: "https://api.example.test/v1/metrics",
          sampleJson: JSON.stringify([{ stale: "must-not-overwrite" }]),
          config: { directFetch: true },
        })
        const res = await executeDataSource(restDs)
        assert.equal(res.status, 500)
        assert.ok(res.error?.includes("database pool exhausted"), `expected upstream detail in error, got: ${res.error}`)
        assert.equal(res.rawText, errorBody, "rawText must preserve exact server error body")
        assert.equal(res.rawText.includes("must-not-overwrite"), false)
      } finally {
        globalThis.fetch = prevFetch
      }
    })

    it("preserves HTTP 403 SSRF proxy rejection status & error body even when sampleJson is present", async () => {
      const prevFetch = globalThis.fetch
      const errJson = JSON.stringify({ error: "target host resolves to private IP" })
      globalThis.fetch = (async () =>
        new Response(errJson, {
          status: 403,
          statusText: "Forbidden",
          headers: { "content-type": "application/json" },
        })) as typeof fetch
      try {
        const restDs = makeDs({
          id: "ds_rest_403",
          name: "Private REST",
          type: "rest",
          connectorType: "rest",
          endpoint: "http://10.0.0.5/internal",
          sampleJson: JSON.stringify([{ cached: true }]),
          config: { directFetch: true },
        })
        const res = await executeDataSource(restDs)
        assert.equal(res.status, 403)
        assert.ok(res.error?.includes("private IP"), `expected SSRF detail in error, got: ${res.error}`)
        assert.equal(res.rawText, errJson)
      } finally {
        globalThis.fetch = prevFetch
      }
    })
  })

  describe("Review Regression Fixes: single-table live replacement, scoped DataCondition sourceId, no double-toggle, weather-only Map2D & rvfc cancel", () => {
    it("DEF-PUB-RT-03: single-table webhook live frame replaces static ds.tables[0] instead of appending behind stale sample rows", async () => {
      await withDomStub(async () => {
        let lastDoc: TwinDocumentInput | null = null
        const origUpdate = TwinCanvasHost.prototype.update
        TwinCanvasHost.prototype.update = function (doc: TwinDocumentInput) {
          lastDoc = doc
        }
        try {
          const whDs = makeDs({
            id: "ds_wh_single",
            name: "Webhook Single",
            type: "webhook",
            connectorType: "webhook",
            config: { channel: "alerts_ch" },
            tables: [
              {
                id: "tbl_wh_uuid",
                name: "实时告警表",
                columns: ["msg", "val"],
                rows: [{ msg: "STALE_SAMPLE", val: 1 }],
              },
            ],
          })
          const chart = makeBarChartLayer("chart_wh", {
            sourceMode: "public",
            publicSourceId: "ds_wh_single",
            publicTableId: "tbl_wh_uuid",
            bindings: { xAxis: ["msg"], yAxis: ["val"] },
          })
          const player = mountPublishedProject(
            buildMockCanvas(),
            {
              id: "proj-wh-single",
              name: "Webhook Single",
              boards: [{ id: "b1", name: "Board 1", scene: { view: "board", cuboids: [chart] } }],
              dataSources: [whDs],
            },
            "b1",
            { realtimeManaged: true },
          )
          try {
            await new Promise((r) => setTimeout(r, 10))
            // Server delivers webhook frame tagged sourceId=ds_wh_single, tableId=ds_wh_single, name="table"
            player.applyRealtimeTable("ds_wh_single", {
              id: "ds_wh_single",
              name: "table",
              columns: ["msg", "val"],
              columnTypes: { msg: "string", val: "number" },
              rows: [{ msg: "LIVE_WEBHOOK", val: 999 }],
            })
            await new Promise((r) => setTimeout(r, 20))
            const activeLayer = (lastDoc as TwinDocumentInput | null)?.activeBoard?.scene?.cuboids?.find(
              (c) => c.id === "chart_wh",
            )
            const rows = (activeLayer?.chart?.data as { rows?: Row[] } | undefined)?.rows
            assert.deepEqual(
              rows,
              [{ msg: "LIVE_WEBHOOK", val: 999 }],
              "live single-table webhook update must replace static sample rows in ds.tables[0]",
            )
          } finally {
            player.dispose()
          }
        } finally {
          TwinCanvasHost.prototype.update = origUpdate
        }
      })
    })

    it("DEF-STATE-03: scopes DataCondition.sourceId referencing the layer's own filtered source while preserving unrelated cross-source conditions", () => {
      const alarmRows: Row[] = [
        { name: "RowA", status: "alarm", val: 99 },
        { name: "RowB", status: "normal", val: 10 },
      ]
      const dsAlarm = makeDs({
        id: "ds-alarm",
        name: "AlarmDS",
        type: "json",
        tables: [{ id: "t_alarm", name: "t_alarm", columns: ["name", "status", "val"], rows: alarmRows }],
      })
      const dsOther = makeDs({
        id: "ds-other",
        name: "OtherDS",
        type: "json",
        tables: [{ id: "t_other", name: "t_other", columns: ["flag"], rows: [{ flag: "ON" }] }],
      })
      // Condition explicitly names `sourceId: "ds-alarm"` (how UI DataConditionModal saves it!)
      const condSameSource: DataConditionDef = {
        id: "cond-same-src",
        name: "Same source alarm",
        field: "status",
        operator: "eq",
        value: "alarm",
        groups: [
          {
            id: "g-same",
            rules: [
              {
                sourceId: "ds-alarm",
                field: "status",
                operator: "eq",
                value: "alarm",
              },
            ],
          },
        ],
      }
      const condOtherSource: DataConditionDef = {
        id: "cond-other-src",
        name: "External flag ON",
        field: "flag",
        operator: "eq",
        value: "ON",
        groups: [
          {
            id: "g-other",
            rules: [
              {
                sourceId: "ds-other",
                field: "flag",
                operator: "eq",
                value: "ON",
              },
            ],
          },
        ],
      }
      const resolvedTables = new Map<string, ResolvedTable[]>([
        ["ds-alarm", resolveStaticSourceTables(dsAlarm)],
        ["ds-other", resolveStaticSourceTables(dsOther)],
      ])
      const conditionContext = buildConditionContext({
        dataSources: [dsAlarm, dsOther],
        resolvedTablesBySourceId: resolvedTables,
        dataConditions: [condSameSource, condOtherSource],
      })

      const layer = makeBarChartLayer(
        "chart-scoped-cond",
        {
          sourceMode: "public",
          publicSourceId: "ds-alarm",
          publicTableId: "t_alarm",
          bindings: { xAxis: ["name"], yAxis: ["val"] },
          dataFilter: {
            enabled: true,
            mode: "direct",
            directField: "status",
            directOperator: "eq",
            directValue: "normal",
          },
          componentStates: [
            { id: "default", name: "默认", builtin: true },
            { id: "alarm-state", name: "告警态" },
          ],
          stateConfigs: {
            "alarm-state": {
              autoSwitchMode: "data-condition",
              conditionIds: ["cond-same-src"],
            } as StateConfigEntry,
          },
          stateOverrides: { "alarm-state": { opacity: 0.4 } },
        },
        {
          panelBackground: "#112233",
          widgetConfig: {
            optionRoleMeta: {
              conditionStyles: {
                panelBackground: {
                  fallbackValue: "#112233",
                  branches: [{ id: "b1", conditionId: "cond-same-src", value: "#ff0000" }],
                },
                textColor: {
                  fallbackValue: "#cccccc",
                  branches: [{ id: "b2", conditionId: "cond-other-src", value: "#00ff88" }],
                },
              },
            },
          },
        },
      )

      const res = resolveLayerWithStateAndHydration({
        layer,
        boardStateId: "default",
        defaultStateRows: alarmRows,
        dataSources: [dsAlarm, dsOther],
        resolvedTablesBySourceId: resolvedTables,
        conditionContext,
        hydrateLayer: (stateLayer) => {
          const chartRes = resolveLayerChartState(stateLayer, {
            dataSources: [dsAlarm, dsOther],
            resolvedTablesBySourceId: resolvedTables,
            dataConditions: [condSameSource, condOtherSource],
          })
          return {
            layer: { ...stateLayer, chart: chartRes.chartState },
            effectiveRows: chartRes.resolvedRows,
            alreadyFiltered: true,
          }
        },
        evaluateOptionRoles: (hydrated, effectiveRows, alreadyFiltered, layerCondCtx) =>
          evaluateOptionRoleOverrides(hydrated, {
            dataSources: [dsAlarm, dsOther],
            resolvedTablesBySourceId: resolvedTables,
            dataConditions: [condSameSource, condOtherSource],
            conditionContext: layerCondCtx,
            layerRows: effectiveRows,
            layerRowsAlreadyFiltered: alreadyFiltered,
          }),
      })

      assert.equal(res.effectiveStateId, "default", "filtered-out alarm row must NOT trigger alarm-state even when condition.sourceId === ds.id")
      assert.equal(res.layer.panelBackground, "#112233", "conditionStyles on filtered source must NOT false-trigger red")
      assert.equal(res.layer.widgetConfig?.textColor, "#00ff88", "unrelated cross-source condition on ds-other must still trigger")

      // Non-chart widget with InspectorPanel's `dataFilterValue` (not `dataFilterDirectValue`)
      const widgetLayer: EditableLayer = {
        id: "metric-1",
        name: "Metric",
        category: "text",
        presetId: "text-metric",
        center: [0, 0, 0],
        size: [2, 0.05, 1],
        color: [1, 1, 1],
        opacity: 1,
        widgetConfig: {
          dataFilterEnabled: true,
          dataFilterMode: "direct-judge",
          dataFilterField: "status",
          dataFilterOperator: "eq",
          dataFilterValue: "normal",
        },
      }
      const filtered = applyWidgetConfigRowFilter(widgetLayer, alarmRows, {
        dataSources: [dsAlarm],
        resolvedTablesBySourceId: resolvedTables,
        conditionContext,
      })
      assert.deepEqual(filtered, [{ name: "RowB", status: "normal", val: 10 }])
    })

    it("DEF-INTERACT-03: clicking a layer with toggle actions in publishedBoard executes ONCE without double-toggling from TwinCanvasHost window events", async () => {
      await withDomStub(async () => {
        let lastDoc: TwinDocumentInput | null = null
        let capturedHost: TwinCanvasHost | null = null
        const hostProto = TwinCanvasHost.prototype as unknown as {
          init: (initialDoc: TwinDocumentInput, wire?: unknown) => Promise<void>
          update: (doc: TwinDocumentInput, wire?: unknown) => void
        }
        const origInit = hostProto.init
        const origUpdate = hostProto.update
        hostProto.init = async function (this: TwinCanvasHost, initialDoc: TwinDocumentInput) {
          // oxlint-disable-next-line typescript/no-this-alias -- test harness captures bound host instance
          capturedHost = this
          ;(this as unknown as { pendingInput: TwinDocumentInput }).pendingInput = initialDoc
          const mutable = this as unknown as { onStatus?: (s: { ready: boolean; backend?: string }) => void }
          queueMicrotask(() => mutable.onStatus?.({ ready: true, backend: "webgl2" }))
        }
        hostProto.update = function (this: TwinCanvasHost, doc: TwinDocumentInput) {
          ;(this as unknown as { pendingInput: TwinDocumentInput }).pendingInput = doc
          lastDoc = doc
        }
        try {
          const btnLayer: EditableLayer = {
            id: "btn-toggle",
            name: "ToggleBtn",
            category: "control",
            presetId: "ctrl-button",
            center: [0, 0, 0],
            size: [2, 0.05, 1],
            color: [1, 1, 1],
            opacity: 1,
            interactions: [
              {
                id: "r-pop-toggle",
                enabled: true,
                trigger: "click",
                action: "control-popup",
                target: "popup-group",
                actionPayload: "toggle",
                delayMs: 0,
              },
              {
                id: "r-car-toggle",
                enabled: true,
                trigger: "click",
                action: "control-carousel",
                target: "",
                actionPayload: "toggle",
                delayMs: 0,
              },
            ],
          }
          const popupGroup: EditableLayer = {
            id: "popup-group",
            name: "PopupGroup",
            category: "control",
            center: [0, 0, 0],
            size: [4, 0.05, 3],
            color: [1, 1, 1],
            opacity: 1,
            hidden: true,
          }
          const popupChild: EditableLayer = {
            id: "popup-child",
            name: "PopupChild",
            parentId: "popup-group",
            category: "text",
            center: [0, 0, 0],
            size: [2, 0.05, 1],
            color: [1, 1, 1],
            opacity: 1,
            hidden: true,
          }

          const player = mountPublishedProject(buildMockCanvas(), {
            id: "proj-no-double-toggle",
            name: "No Double Toggle",
            boards: [
              {
                id: "b1",
                name: "Board 1",
                scene: {
                  view: "board",
                  settings: { ...DEFAULT_BOARD_SETTINGS, carouselEnabled: false, carouselIntervalSec: 1 },
                  cuboids: [btnLayer, popupGroup, popupChild],
                },
              },
              {
                id: "b2",
                name: "Board 2",
                scene: { view: "board", cuboids: [] },
              },
            ],
          })
          try {
            await new Promise((r) => setTimeout(r, 15))
            assert.ok(capturedHost, "TwinCanvasHost should be captured")
            assert.equal(player.isCarouselPlaying(), false)
            // Encode real FlatBuffers `WidgetInteraction` ("layer-click") and deliver via handleRawEvent!
            const builder = new Builder(256)
            const layerOff = builder.createString("btn-toggle")
            const kindOff = builder.createString("layer-click")
            const valOff = builder.createString("")
            CanvasEventSnapshot.startCanvasEventSnapshot(builder)
            CanvasEventSnapshot.addKind(builder, EventKind.WidgetInteraction)
            CanvasEventSnapshot.addLayerId(builder, layerOff)
            CanvasEventSnapshot.addInteractionKind(builder, kindOff)
            CanvasEventSnapshot.addInteractionValue(builder, valOff)
            const ev = CanvasEventSnapshot.endCanvasEventSnapshot(builder)
            CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(builder, ev)
            ;(capturedHost as unknown as { handleRawEvent: (b: Uint8Array) => void }).handleRawEvent(
              builder.asUint8Array(),
            )
            await new Promise((r) => setTimeout(r, 15))
            const popAfterClick1 = (lastDoc as TwinDocumentInput | null)?.activeBoard?.scene?.cuboids?.find(
              (c) => c.id === "popup-group",
            )
            const childAfterClick1 = (lastDoc as TwinDocumentInput | null)?.activeBoard?.scene?.cuboids?.find(
              (c) => c.id === "popup-child",
            )
            assert.equal(popAfterClick1?.hidden, false, "single click must toggle popup open once (not open then immediately re-close)")
            assert.equal(childAfterClick1?.hidden, false, "opening popup group must also reveal hidden child layers")
            assert.equal(player.isCarouselPlaying(), true, "single click with empty target must toggle board carousel ON once (not double-toggle back to false)")
          } finally {
            player.dispose()
          }
        } finally {
          hostProto.init = origInit
          hostProto.update = origUpdate
        }
      })
    })

    it("DEF-MAP2D-01: weatherDataField hydrates weatherSamples & windFieldUvJson even without heatLocationField", () => {
      const dsWeatherOnly = makeDs({
        id: "ds_weather_only",
        name: "WeatherOnly",
        type: "json",
        tables: [
          {
            id: "tbl_w",
            name: "WindGrid",
            columns: ["uv_payload"],
            rows: [
              { uv_payload: JSON.stringify({ lon: 120.2, lat: 30.3, u: 4, v: 3 }) },
            ],
          },
        ],
      })
      const baseCfg = createDefaultWhaleMap2dConfig("map-gis-basic")
      const mapLayer: EditableLayer = {
        id: "map-weather-only",
        name: "WeatherMap",
        category: "map",
        presetId: "map-gis-basic",
        center: [0, 0, 0],
        size: [8, 0.05, 5],
        color: [1, 1, 1],
        opacity: 1,
        widgetConfig: writeWhaleMap2dConfigPatch(undefined, {
          ...baseCfg,
          dataBindings: {
            weatherDataField: "WeatherOnly::WindGrid::uv_payload",
          },
        }),
      }
      const hydrated = hydrateWhaleMap2dLayerData(mapLayer, { dataSources: [dsWeatherOnly] })
      const cfg = readWhaleMap2dConfig(hydrated)
      assert.equal(cfg.weatherSamples?.length, 1)
      assert.equal(cfg.weatherSamples?.[0]?.lon, 120.2)
      assert.equal(cfg.weatherSamples?.[0]?.u, 4)
      assert.ok(cfg.windFieldUvJson?.includes('"lon":120.2'))
    })

    it("DEF-CARVID-05: rapid switchTo force-uploads switched video first frame within throttle window and cancels prior rvfc handle", async () => {
      const prevDoc = (globalThis as { document?: unknown }).document
      type MockVideo = {
        src: string
        muted: boolean
        volume: number
        playbackRate: number
        playsInline: boolean
        preload: string
        crossOrigin: string
        currentTime: number
        duration: number
        paused: boolean
        ended: boolean
        readyState: number
        videoWidth: number
        videoHeight: number
        error: { code: number } | null
        rvfcCancelled: number[]
        listeners: Map<string, Set<() => void>>
        addEventListener: (type: string, cb: () => void) => void
        emit: (type: string) => void
        play: () => Promise<void>
        pause: () => void
        load: () => void
        removeAttribute: (attr: string) => void
        requestVideoFrameCallback: (cb: () => void) => number
        cancelVideoFrameCallback: (id: number) => void
      }
      let nextRvfcId = 1
      const videos: MockVideo[] = []
      ;(globalThis as { document?: unknown }).document = {
        createElement: (tag: string) => {
          if (tag !== "video") return {}
          const v: MockVideo = {
            src: "",
            muted: true,
            volume: 1,
            playbackRate: 1,
            playsInline: true,
            preload: "metadata",
            crossOrigin: "anonymous",
            currentTime: 0,
            duration: 1,
            paused: true,
            ended: false,
            readyState: 4,
            videoWidth: 640,
            videoHeight: 360,
            error: null,
            rvfcCancelled: [],
            listeners: new Map(),
            addEventListener(type, cb) {
              let set = v.listeners.get(type)
              if (!set) {
                set = new Set()
                v.listeners.set(type, set)
              }
              set.add(cb)
            },
            emit(type) {
              for (const cb of v.listeners.get(type) ?? []) cb()
            },
            async play() {
              v.paused = false
              v.ended = false
              v.emit("play")
            },
            pause() {
              v.paused = true
            },
            load() {},
            removeAttribute() {
              v.src = ""
            },
            requestVideoFrameCallback() {
              return nextRvfcId++
            },
            cancelVideoFrameCallback(id) {
              v.rvfcCancelled.push(id)
            },
          }
          videos.push(v)
          return v
        },
      }
      const uploadedSrcs: string[] = []
      const host: MediaRuntimeHost = {
        registerImage() {},
        registerExternalVideo(_key, video) {
          uploadedSrcs.push((video as unknown as MockVideo).src)
        },
        updateMediaRuntime() {},
      }
      try {
        const mgr = new MediaRuntimeManager(() => host, () => {})
        const media = {
          ...defaultMediaState("carouselVideo"),
          srcs: ["https://cdn.test/clip0.mp4", "https://cdn.test/clip1.mp4"],
          autoplay: true,
          loop: true,
        }
        mgr.sync([{ id: "car-rapid", media }], true)
        await new Promise((r) => setTimeout(r, 15))
        // Immediately trigger ended on clip0 (within <33ms throttle window of clip0's upload)
        videos[0]!.ended = true
        videos[0]!.emit("ended")
        await new Promise((r) => setTimeout(r, 15))
        assert.ok(
          uploadedSrcs.includes("https://cdn.test/clip1.mp4"),
          `expected forced first-frame upload of clip1 immediately on switch; uploaded=${JSON.stringify(uploadedSrcs)}`,
        )
        assert.ok(
          videos[0]!.rvfcCancelled.length >= 1,
          "switching away from clip0 must cancel its previous rvfcHandle",
        )
        mgr.dispose()
      } finally {
        ;(globalThis as { document?: unknown }).document = prevDoc
      }
    })

    it("DEF-INTERACT-03: deduplicates ctrl-button button+layer-click in publishedBoard and excludes non-Kit button popup targets in handleKitLayerClick", async () => {
      // 1. createKitClickDeduper deduplicates button <-> layer-click in both orders
      const deduper = createKitClickDeduper()
      assert.equal(deduper.consume("btn-1", "layer-click").skipRules, false)
      assert.equal(deduper.consume("btn-1", "button").skipRules, true)
      assert.equal(deduper.consume("btn-2", "button").skipRules, false)
      assert.equal(deduper.consume("btn-2", "layer-click").skipRules, true)

      // 2. handleKitLayerClick on a non-Kit button targeting a Kit popup does NOT close that popup
      const kitPopup: EditableLayer = {
        id: "kit-pop-1",
        name: "KitPopup",
        category: "control",
        center: [0, 0, 0],
        size: [4, 0.05, 3],
        color: [1, 1, 1],
        opacity: 1,
        hidden: false,
        kit: {
          widgetType: "widget.group.popup",
          popupOpen: true,
          closeOnOutside: true,
          source: { type: "widget.group.popup" },
        } as unknown as EditableLayer["kit"],
      }
      const nonKitBtn: EditableLayer = {
        id: "ctrl-btn-1",
        name: "CtrlBtn",
        category: "control",
        presetId: "ctrl-button",
        center: [0, 0, 0],
        size: [2, 0.05, 1],
        color: [1, 1, 1],
        opacity: 1,
        interactions: [
          {
            id: "r-open-kit-pop",
            enabled: true,
            trigger: "click",
            action: "control-popup",
            target: "kit-pop-1",
            actionPayload: "toggle",
            delayMs: 0,
          },
        ],
      }
      const nextOverrides = handleKitLayerClick([nonKitBtn, kitPopup], "ctrl-btn-1", {
        popupOpenByLayerId: { "kit-pop-1": true },
        hiddenByLayerId: { "kit-pop-1": false },
      })
      assert.equal(
        nextOverrides.popupOpenByLayerId?.["kit-pop-1"],
        true,
        "clicking non-Kit button targeting Kit popup must not close the Kit popup via closeOutsidePopups",
      )

      // 3. Delivering BOTH layer-click and button DTEV packets on a ctrl-button in publishedBoard toggles ONCE
      await withDomStub(async () => {
        let lastDoc: TwinDocumentInput | null = null
        let capturedHost: TwinCanvasHost | null = null
        const hostProto = TwinCanvasHost.prototype as unknown as {
          init: (initialDoc: TwinDocumentInput, wire?: unknown) => Promise<void>
          update: (doc: TwinDocumentInput, wire?: unknown) => void
        }
        const origInit = hostProto.init
        const origUpdate = hostProto.update
        hostProto.init = async function (this: TwinCanvasHost, initialDoc: TwinDocumentInput) {
          // oxlint-disable-next-line typescript/no-this-alias -- test harness captures bound host instance
          capturedHost = this
          ;(this as unknown as { pendingInput: TwinDocumentInput }).pendingInput = initialDoc
          const mutable = this as unknown as { onStatus?: (s: { ready: boolean; backend?: string }) => void }
          queueMicrotask(() => mutable.onStatus?.({ ready: true, backend: "webgl2" }))
        }
        hostProto.update = function (this: TwinCanvasHost, doc: TwinDocumentInput) {
          ;(this as unknown as { pendingInput: TwinDocumentInput }).pendingInput = doc
          lastDoc = doc
        }
        const encodeWidgetEvt = (layerId: string, kind: string, value: string): Uint8Array => {
          const b = new Builder(256)
          const lOff = b.createString(layerId)
          const kOff = b.createString(kind)
          const vOff = b.createString(value)
          CanvasEventSnapshot.startCanvasEventSnapshot(b)
          CanvasEventSnapshot.addKind(b, EventKind.WidgetInteraction)
          CanvasEventSnapshot.addLayerId(b, lOff)
          CanvasEventSnapshot.addInteractionKind(b, kOff)
          CanvasEventSnapshot.addInteractionValue(b, vOff)
          const ev = CanvasEventSnapshot.endCanvasEventSnapshot(b)
          CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, ev)
          return b.asUint8Array()
        }
        try {
          const btnLayer: EditableLayer = {
            id: "ctrl-btn-both",
            name: "CtrlToggle",
            category: "control",
            presetId: "ctrl-button",
            center: [0, 0, 0],
            size: [2, 0.05, 1],
            color: [1, 1, 1],
            opacity: 1,
            interactions: [
              {
                id: "r-pop",
                enabled: true,
                trigger: "click",
                action: "control-popup",
                target: "pop-plain",
                actionPayload: "toggle",
                delayMs: 0,
              },
              {
                id: "r-car",
                enabled: true,
                trigger: "click",
                action: "control-carousel",
                target: "",
                actionPayload: "toggle",
                delayMs: 0,
              },
            ],
          }
          const popPlain: EditableLayer = {
            id: "pop-plain",
            name: "PlainPopup",
            category: "control",
            center: [0, 0, 0],
            size: [4, 0.05, 3],
            color: [1, 1, 1],
            opacity: 1,
            hidden: true,
          }
          const player = mountPublishedProject(buildMockCanvas(), {
            id: "proj-btn-dedupe",
            name: "Btn Dedupe",
            boards: [
              {
                id: "b1",
                name: "B1",
                scene: {
                  view: "board",
                  settings: { ...DEFAULT_BOARD_SETTINGS, carouselEnabled: false },
                  cuboids: [btnLayer, popPlain],
                },
              },
              { id: "b2", name: "B2", scene: { view: "board", cuboids: [] } },
            ],
          })
          try {
            await new Promise((r) => setTimeout(r, 15))
            const h = capturedHost as unknown as { handleRawEvent: (b: Uint8Array) => void }
            h.handleRawEvent(encodeWidgetEvt("ctrl-btn-both", "layer-click", ""))
            h.handleRawEvent(encodeWidgetEvt("ctrl-btn-both", "button", "CtrlToggle"))
            await new Promise((r) => setTimeout(r, 15))
            const popAfter = (lastDoc as TwinDocumentInput | null)?.activeBoard?.scene?.cuboids?.find(
              (c) => c.id === "pop-plain",
            )
            assert.equal(popAfter?.hidden, false, "layer-click + button must toggle popup ONCE (open), not twice")
            assert.equal(player.isCarouselPlaying(), true, "layer-click + button must toggle carousel ONCE (on), not twice")
          } finally {
            player.dispose()
          }
        } finally {
          hostProto.init = origInit
          hostProto.update = origUpdate
        }
      })
    })

    it("DEF-INTERACT-03: hasInteractive2dLayerAtPoint prevents premature canvasOutsideClick race on 2D buttons while allowing empty-canvas, 3D/map, media.allowZoom/passThrough, and out-of-board outside clicks", () => {
      const viewport = {
        originX: 0,
        originY: 0,
        scaleX: 1,
        scaleY: 1,
        fitPercent: 100,
        zoomPercent: 100,
        zoomIsFit: true,
      }
      const doc: TwinDocumentInput = {
        mode: "published",
        activeRole: "board",
        foreboard: {
          id: "fore-b",
          name: "ForeBoard",
          settings: { ...DEFAULT_BOARD_SETTINGS, widthPx: 1920, heightPx: 1080 },
          scene: {
            view: "board",
            cuboids: [
              {
                id: "fore-badge",
                name: "ForeBadge",
                category: "text",
                center: [-6.0, 0, 3.0],
                size: [2.0, 0.05, 1.0],
                color: [1, 1, 1],
                opacity: 1,
              },
            ],
          },
        },
        activeBoard: {
          id: "b-hit",
          name: "HitBoard",
          settings: { ...DEFAULT_BOARD_SETTINGS, widthPx: 1920, heightPx: 1080 },
          scene: {
            view: "board",
            cuboids: [
              {
                id: "bg-3d",
                name: "3DViewport",
                category: "3d",
                center: [0, 0, 0],
                size: [16, 0.05, 9],
                color: [0.1, 0.1, 0.1],
                opacity: 1,
              },
              {
                id: "btn-kit",
                name: "KitBtn",
                category: "control",
                presetId: "control-button",
                center: [5.0, 0, -2.5],
                size: [3.2, 0.05, 1.4],
                color: [0.1, 0.5, 0.4],
                opacity: 1,
                kit: {
                  templateId: "tpl-kit-btn",
                  widgetType: "widget.basic.button-v2",
                  source: { type: "widget.basic.button-v2", options: { text: "KIT" } },
                },
              },
              {
                id: "pass-through-overlay",
                name: "Overlay",
                category: "text",
                center: [-5.0, 0, -2.5],
                size: [3.0, 0.05, 1.4],
                color: [1, 1, 1],
                opacity: 1,
                widgetConfig: { mouseThrough: true },
              },
              {
                id: "media-zoom-img",
                name: "ZoomImg",
                category: "media",
                center: [-2.0, 0, -2.5],
                size: [2.0, 0.05, 1.4],
                color: [1, 1, 1],
                opacity: 1,
                media: {
                  ...defaultMediaState("image"),
                  allowZoom: true,
                },
              },
              {
                id: "media-passthrough-img",
                name: "PassThroughImg",
                category: "media",
                center: [2.0, 0, -2.5],
                size: [2.0, 0.05, 1.4],
                color: [1, 1, 1],
                opacity: 1,
                media: {
                  ...defaultMediaState("image"),
                  passThrough: true,
                },
              },
              {
                id: "hidden-parent",
                name: "HiddenPopup",
                category: "suite",
                center: [0, 0, 2.5],
                size: [3.0, 0.05, 2.0],
                color: [1, 1, 1],
                opacity: 1,
                hidden: true,
              },
              {
                id: "hidden-child",
                name: "HiddenChild",
                parentId: "hidden-parent",
                category: "text",
                center: [0, 0, 2.5],
                size: [2.8, 0.05, 1.8],
                color: [1, 1, 1],
                opacity: 1,
                hidden: false,
              },
            ],
          },
        },
        selectedIds: [],
        showGrid: false,
        showRulers: false,
        zoom: "fit",
      }
      // Center of btn-kit at world (+5.0, -2.5) on 1920x1080 -> x = (5+8)/16*1920 = 1560, y = (-2.5+4.5)/9*1080 = 240
      assert.equal(
        hasInteractive2dLayerAtPoint(doc, viewport, { width: 1920, height: 1080 }, 1560, 240),
        true,
        "clicking visible 2D Kit button above 3D viewport must suppress speculative canvasOutsideClick",
      )
      // Center of pass-through overlay at (-5.0, -2.5) -> topmost non-pass-through is bg-3d -> false
      assert.equal(
        hasInteractive2dLayerAtPoint(doc, viewport, { width: 1920, height: 1080 }, 360, 240),
        false,
        "mouseThrough overlay over 3D viewport must still permit canvasOutsideClick",
      )
      // Media allowZoom layer at (-2.0, -2.5) -> x = 720, y = 240 -> Rust media_zoom_hit clears runtime_press -> false
      assert.equal(
        hasInteractive2dLayerAtPoint(doc, viewport, { width: 1920, height: 1080 }, 720, 240),
        false,
        "media.allowZoom layer must not block canvasOutsideClick",
      )
      // Media passThrough layer at (+2.0, -2.5) -> x = 1200, y = 240 -> skipped -> falls through to bg-3d -> false
      assert.equal(
        hasInteractive2dLayerAtPoint(doc, viewport, { width: 1920, height: 1080 }, 1200, 240),
        false,
        "media.passThrough layer over 3D viewport must still permit canvasOutsideClick",
      )
      // Child of hidden parent at (0, +2.5) -> effectively hidden, falls through to bg-3d -> false
      assert.equal(
        hasInteractive2dLayerAtPoint(doc, viewport, { width: 1920, height: 1080 }, 960, 840),
        false,
        "child of hidden container must not block canvasOutsideClick",
      )
      // Foreboard layer at (-6.0, +3.0) -> x = 240, y = 900 -> hit when activeRole === 'board', skipped when activeRole === 'fore'
      assert.equal(
        hasInteractive2dLayerAtPoint(doc, viewport, { width: 1920, height: 1080 }, 240, 900),
        true,
        "foreboard layer hits when activeRole is board",
      )
      assert.equal(
        hasInteractive2dLayerAtPoint({ ...doc, activeRole: "fore" }, viewport, { width: 1920, height: 1080 }, 240, 900),
        false,
        "foreboard layer must be skipped when activeRole === 'fore' (matching surface.rs)",
      )
      // Click outside letterboxed artboard bounds -> false
      const letterboxedVp = { ...viewport, originX: 200, scaleX: 0.5, scaleY: 0.5 }
      assert.equal(
        hasInteractive2dLayerAtPoint(doc, letterboxedVp, { width: 1920, height: 1080 }, 50, 240),
        false,
        "click outside artboard bounds must return false",
      )
    })

    it("DEF-STATE-02: normalizeConditionToBoard preserves explicit sourceId on legacy flat DataConditionDef", () => {
      const flatCond = {
        id: "cond-flat-param",
        name: "ParamShanghai",
        sourceId: "builtin:project-params",
        field: "region",
        operator: "eq",
        value: "shanghai",
      } as unknown as Parameters<typeof normalizeConditionToBoard>[0]
      const boardCond = normalizeConditionToBoard(flatCond)
      assert.equal(boardCond.groups.length, 1)
      assert.equal(boardCond.groups[0]?.[0]?.sourceId, "builtin:project-params")
      assert.equal(boardCond.groups[0]?.[0]?.field, "region")
      assert.equal(boardCond.groups[0]?.[0]?.operator, "=")
      assert.equal(boardCond.groups[0]?.[0]?.value, "shanghai")
    })

    it("DEF-STATE-03: scopeConditionContextForLayer preserves publicTableId on multi-table Kit layers without clobbering table 1", () => {
      const dsMulti: DataSourceDef = {
        id: "ds_kit_multi",
        name: "KitWorkbook",
        type: "excel",
        connectorType: "excel",
        endpoint: "",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
        tables: [
          { id: "sheet_1", name: "Sheet1", columns: ["status"], rows: [{ status: "alarm" }] },
          { id: "sheet_2", name: "Sheet2", columns: ["status"], rows: [{ status: "alarm" }, { status: "ok" }] },
        ],
      }
      const kitLayer: EditableLayer = {
        id: "kit-sheet2-card",
        name: "KitSheet2",
        category: "suite",
        center: [0, 0, 0],
        size: [4, 0.05, 2],
        color: [1, 1, 1],
        opacity: 1,
        kit: {
          templateId: "tpl-card",
          widgetType: "widget.basic.text",
          source: {
            type: "widget.basic.text",
            options: {
              __dt_public_source_id: "ds_kit_multi",
              __dt_public_table_id: "sheet_2",
            },
          },
        },
      }
      const baseCtx = buildConditionContext({
        dataConditions: [],
        dataSources: [dsMulti],
      })
      const scoped = scopeConditionContextForLayer(
        baseCtx,
        kitLayer,
        [{ status: "ok" }],
        [dsMulti],
      )
      assert.deepEqual(
        scoped.sources["ds_kit_multi:sheet_2"]?.rows,
        [{ status: "ok" }],
        "multi-table Kit layer must scope its bound sheet_2 rows",
      )
      assert.deepEqual(
        scoped.sources["ds_kit_multi"]?.rows,
        [{ status: "alarm" }],
        "multi-table Kit layer bound to sheet_2 must NOT overwrite table 1 default source entry",
      )
    })

    it("DEF-INTERACT-03: publishedBoard does not double-dispatch Lua click when button arrives before layer-click", async () => {
      const createLuaWorker = (): LuaScriptWorkerLike => {
        let terminated = false
        const engP = LuaScriptSandboxEngine.create().then((e) => {
          if (terminated) {
            e.close()
            return null
          }
          return e
        })
        const worker: LuaScriptWorkerLike = {
          onmessage: null,
          onerror: null,
          postMessage(msg) {
            if (terminated || typeof msg !== "object" || msg instanceof ArrayBuffer || msg.kind !== "batch") {
              return
            }
            void engP.then((e) => {
              if (!e || terminated) return
              const outBuf = e.handleBinaryInput(msg.buffer)
              worker.onmessage?.({
                data: { kind: "batch", requestId: msg.requestId, buffer: outBuf },
              } as MessageEvent<LuaWorkerOutboundMessage>)
            })
          },
          terminate() {
            terminated = true
            void engP.then((e) => e?.close())
          },
        }
        return worker
      }

      await withDomStub(async () => {
        let capturedHost: TwinCanvasHost | null = null
        const scriptLogs: Array<{ scriptId: string; level: string; message: string }> = []
        const hostProto = TwinCanvasHost.prototype as unknown as {
          init: (initialDoc: TwinDocumentInput, wire?: unknown) => Promise<void>
          update: (doc: TwinDocumentInput, wire?: unknown) => void
        }
        const origInit = hostProto.init
        const origUpdate = hostProto.update
        hostProto.init = async function (this: TwinCanvasHost, initialDoc: TwinDocumentInput) {
          // oxlint-disable-next-line typescript/no-this-alias -- test harness captures bound host instance
          capturedHost = this
          ;(this as unknown as { pendingInput: TwinDocumentInput }).pendingInput = initialDoc
          const mutable = this as unknown as { onStatus?: (s: { ready: boolean; backend?: string }) => void }
          queueMicrotask(() => mutable.onStatus?.({ ready: true, backend: "webgl2" }))
        }
        hostProto.update = function (this: TwinCanvasHost, doc: TwinDocumentInput) {
          ;(this as unknown as { pendingInput: TwinDocumentInput }).pendingInput = doc
        }
        const encodeWidgetEvt = (layerId: string, kind: string, value: string): Uint8Array => {
          const b = new Builder(256)
          const lOff = b.createString(layerId)
          const kOff = b.createString(kind)
          const vOff = b.createString(value)
          CanvasEventSnapshot.startCanvasEventSnapshot(b)
          CanvasEventSnapshot.addKind(b, EventKind.WidgetInteraction)
          CanvasEventSnapshot.addLayerId(b, lOff)
          CanvasEventSnapshot.addInteractionKind(b, kOff)
          CanvasEventSnapshot.addInteractionValue(b, vOff)
          const ev = CanvasEventSnapshot.endCanvasEventSnapshot(b)
          CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, ev)
          return b.asUint8Array()
        }
        try {
          const btnLayer: EditableLayer = {
            id: "ctrl-btn-lua-order",
            name: "CtrlLuaOrder",
            category: "control",
            presetId: "ctrl-button",
            center: [0, 0, 0],
            size: [2, 0.05, 1],
            color: [1, 1, 1],
            opacity: 1,
          }
          const player = mountPublishedProject(
            buildMockCanvas(),
            {
              id: "proj-btn-lua-dedupe",
              name: "Btn Lua Dedupe",
              boards: [
                {
                  id: "b1",
                  name: "B1",
                  scene: {
                    view: "board",
                    settings: { ...DEFAULT_BOARD_SETTINGS },
                    cuboids: [btnLayer],
                    extensions: [
                      {
                        id: "ext-btn-click",
                        name: "BtnClickExt",
                        enabled: true,
                        code: `
function on_init()
  print("BTN_LUA_EXT_READY")
end
function on_event(ev)
  if ev and ev.name == "click" then
    print("BTN_LUA_EL_CLICK")
  end
end
`,
                      },
                    ],
                  },
                },
              ],
            },
            null,
            {
              luaWorkerFactory: createLuaWorker,
              onScriptLog: (entry) => scriptLogs.push(entry),
            },
          )
          try {
            const deadline = Date.now() + 2000
            while (Date.now() < deadline && !scriptLogs.some((l) => l.message.includes("BTN_LUA_EXT_READY"))) {
              await new Promise((r) => setTimeout(r, 15))
            }
            assert.ok(
              scriptLogs.some((l) => l.message.includes("BTN_LUA_EXT_READY")),
              "Lua extension must mount before dispatching click",
            )
            const h = capturedHost as unknown as { handleRawEvent: (b: Uint8Array) => void }
            // Send `button` FIRST, then `layer-click` SECOND:
            h.handleRawEvent(encodeWidgetEvt("ctrl-btn-lua-order", "button", "CtrlLuaOrder"))
            h.handleRawEvent(encodeWidgetEvt("ctrl-btn-lua-order", "layer-click", ""))
            const clickDeadline = Date.now() + 1000
            while (
              Date.now() < clickDeadline &&
              !scriptLogs.some((l) => l.message.includes("BTN_LUA_EL_CLICK"))
            ) {
              await new Promise((r) => setTimeout(r, 15))
            }
            await new Promise((r) => setTimeout(r, 120))
            const luaClickCount = scriptLogs.filter((l) => l.message.includes("BTN_LUA_EL_CLICK")).length
            assert.equal(
              luaClickCount,
              1,
              "button followed by layer-click must dispatch Lua click exactly ONCE, not twice",
            )
          } finally {
            player.dispose()
          }
        } finally {
          hostProto.init = origInit
          hostProto.update = origUpdate
        }
      })
    })

    it("DEF-PUB-RT-03/05: publishedBoard applyRealtimeTable matches eventName on multi-table webhook and aligns single-table custom-key webhook", async () => {
      await withDomStub(async () => {
        let lastDoc: TwinDocumentInput | null = null
        const hostProto = TwinCanvasHost.prototype as unknown as {
          init: (initialDoc: TwinDocumentInput, wire?: unknown) => Promise<void>
          update: (doc: TwinDocumentInput, wire?: unknown) => void
        }
        const origInit = hostProto.init
        const origUpdate = hostProto.update
        hostProto.init = async function (this: TwinCanvasHost, initialDoc: TwinDocumentInput) {
          ;(this as unknown as { pendingInput: TwinDocumentInput }).pendingInput = initialDoc
          lastDoc = initialDoc
          const mutable = this as unknown as { onStatus?: (s: { ready: boolean; backend?: string }) => void }
          queueMicrotask(() => mutable.onStatus?.({ ready: true, backend: "webgl2" }))
        }
        hostProto.update = function (this: TwinCanvasHost, doc: TwinDocumentInput) {
          ;(this as unknown as { pendingInput: TwinDocumentInput }).pendingInput = doc
          lastDoc = doc
        }
        try {
          const chartAlerts: EditableLayer = {
            id: "chart-alerts",
            name: "AlertsChart",
            category: "chart",
            presetId: "chart-bar",
            center: [-4, 0, 0],
            size: [5, 0.05, 4],
            color: [1, 1, 1],
            opacity: 1,
            chart: {
              kind: "bar",
              data: {
                sourceMode: "public",
                publicSourceId: "ds_wh_multi",
                publicTableId: "tbl_alerts_uuid",
                chartFields: { category: "label", values: ["value"] },
                rows: [{ label: "INIT_A", value: 1 }],
              },
            },
          }
          const chartMetrics: EditableLayer = {
            id: "chart-metrics",
            name: "MetricsChart",
            category: "chart",
            presetId: "chart-bar",
            center: [4, 0, 0],
            size: [5, 0.05, 4],
            color: [1, 1, 1],
            opacity: 1,
            chart: {
              kind: "bar",
              data: {
                sourceMode: "public",
                publicSourceId: "ds_wh_multi",
                publicTableId: "tbl_metrics_uuid",
                chartFields: { category: "label", values: ["value"] },
                rows: [{ label: "INIT_M", value: 50 }],
              },
            },
          }
          const chartSingleWh: EditableLayer = {
            id: "chart-single-wh",
            name: "SingleWhChart",
            category: "chart",
            presetId: "chart-bar",
            center: [0, 0, 2],
            size: [5, 0.05, 3],
            color: [1, 1, 1],
            opacity: 1,
            chart: {
              kind: "bar",
              data: {
                sourceMode: "public",
                publicSourceId: "ds_wh_single",
                publicTableId: "tbl_cn_uuid",
                chartFields: { category: "label", values: ["value"] },
                rows: [{ label: "STATIC_CN", value: 5 }],
              },
            },
          }
          const player = mountPublishedProject(buildMockCanvas(), {
            id: "proj-wh-rt-tables",
            name: "WH RT Tables",
            boards: [
              {
                id: "b1",
                name: "B1",
                scene: {
                  view: "board",
                  settings: { ...DEFAULT_BOARD_SETTINGS },
                  cuboids: [chartAlerts, chartMetrics, chartSingleWh],
                  dataSources: [
                    {
                      id: "ds_wh_multi",
                      name: "MultiWh",
                      type: "webhook",
                      connectorType: "webhook",
                      config: { channel: "alerts" },
                      tables: [
                        {
                          id: "tbl_alerts_uuid",
                          name: "告警表",
                          eventName: "alerts",
                          columns: ["label", "value"],
                          rows: [{ label: "INIT_A", value: 1 }],
                        },
                        {
                          id: "tbl_metrics_uuid",
                          name: "metrics",
                          columns: ["label", "value"],
                          rows: [{ label: "INIT_M", value: 50 }],
                        },
                      ],
                    },
                    {
                      id: "ds_wh_single",
                      name: "SingleWh",
                      type: "webhook",
                      connectorType: "webhook",
                      config: { channel: "hook1" },
                      tables: [
                        {
                          id: "tbl_cn_uuid",
                          name: "实时告警",
                          columns: ["label", "value"],
                          rows: [{ label: "STATIC_CN", value: 5 }],
                        },
                      ],
                    },
                  ],
                },
              },
            ],
          })
          try {
            await new Promise((r) => setTimeout(r, 15))
            // 1. Update ONLY `alerts` (matched via `eventName`) -> metrics MUST remain intact!
            player.applyRealtimeTable("ds_wh_multi", {
              id: "alerts",
              name: "alerts",
              columns: ["label", "value"],
              columnTypes: { label: "string", value: "number" },
              rows: [{ label: "LIVE_ALERT", value: 999 }],
            })
            // 2. Single-table webhook receiving custom named sub-key `{"events":[...]}` aligns onto sole table `"实时告警"`!
            player.applyRealtimeTable("ds_wh_single", {
              id: "events",
              name: "events",
              columns: ["label", "value"],
              columnTypes: { label: "string", value: "number" },
              rows: [{ label: "LIVE_SINGLE", value: 777 }],
            })
            await new Promise((r) => setTimeout(r, 20))
            const cuboids = (lastDoc as TwinDocumentInput | null)?.activeBoard?.scene?.cuboids ?? []
            const alertsRows = (cuboids.find((c) => c.id === "chart-alerts")?.chart?.data as { rows?: Row[] } | undefined)?.rows
            const metricsRows = (cuboids.find((c) => c.id === "chart-metrics")?.chart?.data as { rows?: Row[] } | undefined)?.rows
            const singleRows = (cuboids.find((c) => c.id === "chart-single-wh")?.chart?.data as { rows?: Row[] } | undefined)?.rows
            assert.deepEqual(alertsRows, [{ label: "LIVE_ALERT", value: 999 }])
            assert.deepEqual(metricsRows, [{ label: "INIT_M", value: 50 }])
            assert.deepEqual(singleRows, [{ label: "LIVE_SINGLE", value: 777 }])
          } finally {
            player.dispose()
          }
        } finally {
          hostProto.init = origInit
          hostProto.update = origUpdate
        }
      })
    })
  })
})
