import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import test from "node:test"
import { Builder, ByteBuffer } from "flatbuffers"

import { attachChartScriptFile } from "../components/inspector/ChartScriptFilePicker"
import { ChartSnapshot, ChartTheme } from "../charts/protocol/chart"
import { encodeChartSnapshot } from "../charts/wire"
import {
  decodeDeploymentManifest,
  mountPublishedProject,
  normalizePublishedPayload,
} from "../charts/publishedBoard"
import type { DataSourceDef, ProjectSettings } from "../lib/api"
import { decodeDataProxyRequest, encodeDataProxyResponse } from "../lib/dataFeedWire"
import { resolveLayerChartState, type ExtendedDataConditionDef } from "../lib/dataEngine"
import type { EditableLayer, InteractionRule } from "../lib/editorTypes"
import { wrapLayersInBoardPanel } from "../lib/boardGroupPanels"
import { applyKitOptionPatch } from "../kits/runtime"
import { CanvasDocumentSnapshot } from "../lib/generated/canvas-document/canvas_document"
import { CanvasEventSnapshot, EventKind } from "../lib/generated/canvas-event/canvas_event"
import type { ProjectBoard } from "../lib/projects"
import { compilePublishedProject, decodePublishedProject } from "../lib/publishedProject"
import { TwinCanvasHost } from "../lib/twinRenderer"
import type { LuaScriptWorkerLike, LuaWorkerOutboundMessage } from "../lib/luaScriptHost"
import { LuaScriptSandboxEngine } from "../lib/luaScriptSandbox"
import { gradientStackScript } from "../vendor/data-wind/data/chartExamples"

function createRealLuaTestWorkerFactory(): () => LuaScriptWorkerLike {
  return () => {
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
        if (
          terminated ||
          typeof msg !== "object" ||
          msg instanceof ArrayBuffer ||
          msg.kind !== "batch"
        ) {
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
}

async function waitForLuaCondition(
  cond: () => boolean,
  timeoutMs = 8_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (cond()) return
    await new Promise((r) => setTimeout(r, 15))
  }
}

function makeChartLayer(
  id: string,
  kind: NonNullable<EditableLayer["chart"]>["kind"],
  rows: Record<string, unknown>[],
  chartOpts: Record<string, unknown> = {},
  extraData: Record<string, unknown> = {},
  interactions?: InteractionRule[],
): EditableLayer {
  return {
    id,
    name: `图表-${id}`,
    center: [0, 0, 0],
    size: [400, 1, 240],
    color: [0.06, 0.53, 0.89],
    category: "chart",
    chart: {
      kind,
      data: {
        rows,
        chart: chartOpts,
        ...extraData,
      },
    },
    ...(interactions ? { interactions } : {}),
  }
}

function makeTextLayer(
  id: string,
  title: string,
  interactions?: InteractionRule[],
): EditableLayer {
  return {
    id,
    name: `文本-${id}`,
    center: [100, 0, 100],
    size: [200, 1, 48],
    color: [1, 1, 1],
    category: "text",
    presetId: "text-title",
    widgetConfig: { title },
    ...(interactions ? { interactions } : {}),
  }
}

function buildElementClickBytes(
  layerId: string,
  category: string,
  seriesIndex = 0,
  dataIndex = 0,
  numericValue?: number,
): Uint8Array {
  const builder = new Builder(256)
  const layerOff = builder.createString(layerId)
  const catOff = builder.createString(category)
  CanvasEventSnapshot.startCanvasEventSnapshot(builder)
  CanvasEventSnapshot.addKind(builder, EventKind.ChartElementClicked)
  CanvasEventSnapshot.addLayerId(builder, layerOff)
  CanvasEventSnapshot.addSeriesIndex(builder, seriesIndex)
  CanvasEventSnapshot.addDataIndex(builder, dataIndex)
  CanvasEventSnapshot.addCategory(builder, catOff)
  if (numericValue !== undefined) {
    CanvasEventSnapshot.addNumericValue(builder, numericValue)
  }
  const ev = CanvasEventSnapshot.endCanvasEventSnapshot(builder)
  CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(builder, ev)
  return builder.asUint8Array()
}

function buildWidgetInteractionBytes(layerId: string, kind: string, value = ""): Uint8Array {
  const builder = new Builder(256)
  const layerOff = builder.createString(layerId)
  const kindOff = builder.createString(kind)
  const valOff = builder.createString(value)
  CanvasEventSnapshot.startCanvasEventSnapshot(builder)
  CanvasEventSnapshot.addKind(builder, EventKind.WidgetInteraction)
  CanvasEventSnapshot.addLayerId(builder, layerOff)
  CanvasEventSnapshot.addInteractionKind(builder, kindOff)
  CanvasEventSnapshot.addInteractionValue(builder, valOff)
  const ev = CanvasEventSnapshot.endCanvasEventSnapshot(builder)
  CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(builder, ev)
  return builder.asUint8Array()
}

type CapturedHost = {
  host: TwinCanvasHost
  initialWire: unknown
  snapshots: Uint8Array[]
  transitions: Array<{ animation: number; durationSec: number }>
  latestDoc(): ReturnType<CanvasDocumentSnapshot["unpack"]> | null
  latestChart(layerId: string): ReturnType<ChartSnapshot["unpack"]> | null
  emitRaw(bytes: Uint8Array): void
}

async function withDomAndTwinHost<T>(fn: (capture: CapturedHost) => Promise<T> | T): Promise<T> {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevWindow = (globalThis as { window?: unknown }).window

  const windowListeners = new Map<string, Set<(e: Event) => void>>()
  const stubEl = () => ({
    style: {},
    append() {},
    replaceChildren() {},
    addEventListener() {},
    removeEventListener() {},
    remove() {},
    requestFullscreen: async () => {},
  })

  ;(globalThis as { document?: unknown }).document = {
    createElement: stubEl,
    documentElement: stubEl(),
    fullscreenElement: null,
    baseURI: new URL("../../node_modules/wasmoon/dist/index.html", import.meta.url).href,
  }
  ;(globalThis as { window?: unknown }).window = {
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
    dispatchEvent(evt: Event) {
      const set = windowListeners.get(evt.type)
      if (set) {
        for (const cb of Array.from(set)) cb(evt)
      }
      return true
    },
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    localStorage: { removeItem() {} },
    sessionStorage: { removeItem() {} },
    location: { origin: "http://localhost:3000", href: "http://localhost:3000/", assign() {} },
    open() {},
  }

  const hostProto = TwinCanvasHost.prototype as unknown as {
    init: (initialInput: unknown, publishedWire?: unknown) => Promise<void>
    handleRawEvent: (bytes: Uint8Array) => void
  }
  const origInit = hostProto.init

  const snapshots: Uint8Array[] = []
  const transitions: Array<{ animation: number; durationSec: number }> = []
  let capturedHost: TwinCanvasHost | undefined
  let initialWire: unknown
  const recordHost = (host: TwinCanvasHost) => {
    capturedHost = host
  }

  hostProto.init = async function (this: TwinCanvasHost, initialInput: unknown, publishedWire?: unknown) {
    recordHost(this)
    initialWire = publishedWire
    const mutable = this as unknown as {
      instance?: unknown
      backend?: string
      pendingInput?: unknown
      redraw?: (input: unknown) => void
      onStatus?: (s: { ready: boolean; backend?: string }) => void
    }
    mutable.instance = {
      update_document(s: Uint8Array) {
        snapshots.push(s.slice())
      },
      update_control() {},
      register_image() {},
      update_media_runtime() {},
      pointer_down() {},
      pointer_up() {},
      trigger_board_transition(_prev: Uint8Array, animation: number, durationSec: number) {
        transitions.push({ animation, durationSec })
      },
      free() {},
    }
    mutable.backend = "webgl2"
    if (mutable.pendingInput) {
      mutable.redraw?.(mutable.pendingInput)
    } else if (initialInput) {
      mutable.redraw?.(initialInput)
    }
    mutable.onStatus?.({ ready: true, backend: "webgl2" })
  }

  const capture: CapturedHost = {
    get host() {
      if (!capturedHost) throw new Error("TwinCanvasHost was not initialized")
      return capturedHost
    },
    get initialWire() { return initialWire },
    snapshots,
    transitions,
    latestDoc() {
      const last = snapshots.at(-1)
      if (!last) return null
      return CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(last)).unpack()
    },
    latestChart(layerId: string) {
      const doc = this.latestDoc()
      if (!doc) return null
      const allLayers = [
        ...(doc.activeBoard?.layers ?? []),
        ...(doc.foreboard?.layers ?? []),
        ...(doc.backboard?.layers ?? []),
      ]
      const layer = allLayers.find((l) => l.id === layerId)
      if (!layer?.chartSnapshot?.length) return null
      return ChartSnapshot.getRootAsChartSnapshot(
        new ByteBuffer(Uint8Array.from(layer.chartSnapshot)),
      ).unpack()
    },
    emitRaw(bytes: Uint8Array) {
      ;(this.host as unknown as { handleRawEvent: (b: Uint8Array) => void }).handleRawEvent(bytes)
    },
  }

  try {
    return await fn(capture)
  } finally {
    hostProto.init = origInit
    if (prevDocument === undefined) {
      delete (globalThis as { document?: unknown }).document
    } else {
      ;(globalThis as { document?: unknown }).document = prevDocument
    }
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window
    } else {
      ;(globalThis as { window?: unknown }).window = prevWindow
    }
  }
}

test("published flow groups use reflowed geometry instead of the saved static wire", async () => {
  const boardId = "11111111-1111-4111-8111-111111111111"
  const a = { ...makeChartLayer("flow-a", "bar", [{ name: "A", value: 10 }]), size: [2, 1, 2] as EditableLayer["size"] }
  const b = { ...makeChartLayer("flow-b", "line", [{ name: "B", value: 20 }]), size: [2, 1, 2] as EditableLayer["size"] }
  const wrapped = wrapLayersInBoardPanel([a, b], [a.id, b.id], "flow-panel")!
  const scene = {
    view: "board" as const,
    cuboids: wrapped.layers.map((layer) => layer.id === "flow-panel"
      ? applyKitOptionPatch({ ...layer, size: [4, 1, 3] }, { "container-layout": "fluid", "flow-direction": "vertical" })
      : layer),
  }
  const bytes = await compilePublishedProject({
    id: "flow-project", name: "流式测试", kind: "project", folderId: null, tags: [], templateId: null,
    scene, boards: [{ id: boardId, name: "看板", scene }], draftRevision: null,
    publishedHash: null, createdAt: "", updatedAt: "", publishedSlug: null,
  }).arrayBuffer()
  const decoded = decodePublishedProject(bytes)
  assert.ok(decoded.wires?.get(boardId), "the roundtrip should include a precompiled wire")
  await withDomAndTwinHost((cap) => {
    const player = mountPublishedProject(makeCanvasStub(), decoded, boardId)
    try {
      assert.equal(cap.initialWire, undefined)
      const layers = cap.latestDoc()?.activeBoard?.layers ?? []
      const first = layers.find((layer) => layer.id === "flow-a")
      const second = layers.find((layer) => layer.id === "flow-b")
      assert.ok(first?.center && second?.center)
      assert.notEqual(first.center.z, second.center.z)
      assert.ok(Math.abs((first.size?.z ?? 0) - 100 / 120) < 1e-5)
    } finally {
      player.dispose()
    }
  })
  const staticScene = { view: "board" as const, cuboids: wrapped.layers }
  const staticBytes = await compilePublishedProject({
    id: "static-project", name: "静态测试", kind: "project", folderId: null, tags: [], templateId: null,
    scene: staticScene, boards: [{ id: boardId, name: "看板", scene: staticScene }], draftRevision: null,
    publishedHash: null, createdAt: "", updatedAt: "", publishedSlug: null,
  }).arrayBuffer()
  await withDomAndTwinHost((cap) => {
    const player = mountPublishedProject(makeCanvasStub(), decodePublishedProject(staticBytes), boardId)
    try {
      assert.ok(cap.initialWire, "static groups should keep the precompiled wire optimization")
    } finally {
      player.dispose()
    }
  })
})

function makeCanvasStub(): HTMLCanvasElement {
  return {
    after() {},
    getContext() {
      return null
    },
    toDataURL() {
      return "data:image/png;base64,"
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 1280, height: 720 }
    },
    addEventListener() {},
    removeEventListener() {},
  } as unknown as HTMLCanvasElement
}

test("M5 1: DTPJ, legacy JSON, and DeploymentManifest decoding + activeBoardId + light theme DTCH", async () => {
  const b1Id = "11111111-1111-4111-8111-111111111111"
  const b2Id = "22222222-2222-4222-8222-222222222222"
  const boards: ProjectBoard[] = [
    {
      id: b1Id,
      name: "首页看板",
      scene: {
        view: "board",
        cuboids: [makeChartLayer("c1", "bar", [{ name: "A", value: 10 }])],
      },
    },
    {
      id: b2Id,
      name: "浅色看板",
      scene: {
        view: "board",
        cuboids: [makeChartLayer("c2", "bar", [{ name: "B", value: 42 }])],
      },
    },
  ]
  const projectSettings: ProjectSettings = {
    activeBoardId: b2Id,
    otherSettings: { theme: "light", title: "自定义标题" },
    params: [{ key: "region", value: "east", type: "string" }],
  }

  const blob = compilePublishedProject({
    id: "00000000-0000-4000-8000-000000000001",
    name: "M5测试项目",
    kind: "project",
    folderId: null,
    tags: [],
    templateId: null,
    scene: boards[0]!.scene,
    boards,
    draftRevision: null,
    publishedHash: null,
    createdAt: "",
    publishedSlug: null,
    activeBoardId: b2Id,
    projectSettings,
    updatedAt: "",
  })
  const ab = await blob.arrayBuffer()
  const dtpjBase64 = Buffer.from(new Uint8Array(ab)).toString("base64")

  // 1a. DeploymentManifest with dtpjBase64
  const fromManifest = decodeDeploymentManifest({
    version: 1,
    projectId: "proj-m5",
    name: "M5测试项目",
    boards,
    settings: projectSettings,
    dtpjBase64,
  })
  assert.equal(fromManifest.activeBoardId, b2Id)
  assert.equal(fromManifest.projectSettings?.otherSettings?.theme, "light")

  // 1b. DeploymentManifest without dtpjBase64 (non-UUID IDs preserved!)
  const manifestNoWire = decodeDeploymentManifest({
    version: 1,
    projectId: "proj-raw",
    name: "离线非UUID项目",
    boards: [
      { id: "board-alpha", name: "Alpha", scene: boards[0]!.scene },
      { id: "board-beta", name: "Beta", scene: boards[1]!.scene },
    ],
    settings: { activeBoardId: "board-beta", otherSettings: { theme: "light" } },
  })
  assert.equal(manifestNoWire.activeBoardId, "board-beta")
  assert.equal(manifestNoWire.boards?.[1]?.id, "board-beta")

  // 1c. Legacy /api/public/projects/{slug} JSON normalization
  const legacyNorm = normalizePublishedPayload({
    name: "旧版发布JSON",
    scene: boards[0]!.scene,
    boards: [
      { id: "legacy-1", name: "L1", scene: boards[0]!.scene },
      { id: "legacy-2", name: "L2", scene: boards[1]!.scene },
    ],
    settings: { activeBoardId: "legacy-2", params: [{ key: "k", value: "v" }] },
  })
  assert.equal(legacyNorm.activeBoardId, "legacy-2")
  assert.equal(legacyNorm.projectSettings?.params?.[0]?.key, "k")

  // 1d. Mount decoded DTPJ and verify activeBoardId + ChartTheme.Light in DTCH
  await withDomAndTwinHost(async (cap) => {
    const decoded = decodePublishedProject(ab)
    const player = mountPublishedProject(makeCanvasStub(), decoded, null, {
      initialParams: { region: "west" },
    })
    try {
      assert.equal(player.activeBoardId, b2Id)
      assert.equal(player.getParams().find((p) => p.key === "region")?.value, "west")
      const chartSnap = cap.latestChart("c2")
      assert.ok(chartSnap, "Expected c2 chart snapshot in DTCD")
      assert.equal(chartSnap.style?.theme, ChartTheme.Light)
      assert.equal(chartSnap.rows[0]?.values[0], 42)
    } finally {
      player.dispose()
    }
  })
})

test("M5 2: DataRefreshManager + /api/data-proxy pm.* pipeline + stream + conditionContext + multi-state + missingSlotLayerIds", async () => {
  const prevFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const urlStr = String(input)
    if (urlStr === "/api/data-proxy") {
      const raw =
        init?.body instanceof Uint8Array
          ? init.body
          : init?.body instanceof ArrayBuffer
            ? new Uint8Array(init.body)
            : new Uint8Array(0)
      const body = decodeDataProxyRequest(raw)
      assert.ok(body.url?.includes("/metrics/shanghai"), `Unexpected proxy target: ${body.url}`)
      const respBytes = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/json" },
        bodyJson: {
          nested: {
            items: [
              { cat: "CPU", val: 45 },
              { cat: "MEM", val: 92 },
            ],
          },
        },
        elapsedMs: 4,
      })
      return new Response(respBytes.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }
    return new Response("Not Found", { status: 404 })
  }) as typeof fetch

  try {
    const apiSource: DataSourceDef = {
      id: "ds-api",
      name: "API监控",
      type: "api",
      connectorType: "api",
      endpoint: "/metrics/{{city}}",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
      variables: { city: "beijing" },
      preScript: `pm.variables.set("city", "shanghai");`,
      postScript: `return { list: pm.response.data.nested.items.map(r => ({ name: r.cat, value: r.val * 2 })) };`,
      parseMode: "jsonPath",
      jsonPath: "$.list",
    }
    const webhookSource: DataSourceDef = {
      id: "ds-hook",
      name: "Webhook流",
      type: "webhook",
      connectorType: "webhook",
      endpoint: "",
      refreshSec: 0,
      sampleJson: JSON.stringify([{ name: "Init", value: 1 }]),
      updatedAt: "",
    }
    const alarmCond: ExtendedDataConditionDef = {
      id: "cond-high",
      name: "超阈值",
      field: "value",
      operator: "gt",
      value: "150",
      groups: [
        {
          id: "g1",
          rules: [
            {
              sourceId: "ds-api",
              selector: "each",
              index: 1,
              field: "value",
              operator: "gt",
              value: "150",
            },
          ],
        },
      ],
    }

    const publicChart = makeChartLayer(
      "chart-pub",
      "bar",
      [],
      {
        title: "NormalTitle",
        colorConditionsEnabled: true,
        colorConditions: [
          {
            mode: "project",
            conditionId: "cond-high",
            series: -1,
            color: "#ef4444",
          },
        ],
      },
      {
        sourceMode: "public",
        publicSourceId: "ds-api",
        stateOverrides: {
          "state-alarm": {
            borderColor: "#ff0000",
            chart: { title: "AlarmTitle" },
          },
        },
      },
    )
    const hookChart = makeChartLayer(
      "chart-hook",
      "bar",
      [],
      {},
      { sourceMode: "public", publicSourceId: "ds-hook" },
    )
    const missingChart = makeChartLayer(
      "chart-missing",
      "pie",
      [{ name: "X", value: 10 }],
      {},
      { chartInput: { columns: { name: "", value: "value" } } },
    )

    await withDomAndTwinHost(async (cap) => {
      let missingReported: ReadonlySet<string> = new Set()
      const player = mountPublishedProject(
        makeCanvasStub(),
        {
          name: "动态数据看板",
          boards: [
            {
              id: "b-dyn",
              name: "动态",
              scene: { view: "board", cuboids: [publicChart, hookChart, missingChart] },
            },
          ],
          dataSources: [apiSource, webhookSource],
          dataConditions: [alarmCond],
          states: [
            { id: "default", name: "默认状态", builtin: true },
            { id: "state-alarm", name: "告警态" },
          ],
          projectSettings: {
            stateConfigs: {
              "state-alarm": {
                autoSwitchMode: "data-condition",
                conditionId: "cond-high",
              },
            },
          },
        },
        null,
        {
          onMissingSlotsChange: (ids) => {
            missingReported = ids
          },
        },
      )

      try {
        // Wait for async initial DataRefreshManager.refreshAll()
        await new Promise((r) => setTimeout(r, 30))

        // Verify API transformed rows [90, 184] unpacked into DTCH + state auto-switched to state-alarm
        const pubSnap = cap.latestChart("chart-pub")
        assert.ok(pubSnap)
        assert.deepEqual(
          pubSnap.rows.map((r) => [r.label, r.values[0]]),
          [
            ["CPU", 90],
            ["MEM", 184],
          ],
        )
        assert.equal(player.getEffectiveStateMode(), "state-alarm")
        const docSnap = cap.latestDoc()
        const pubLayerSnap = docSnap?.activeBoard?.layers.find((l) => l.id === "chart-pub")
        assert.equal(pubLayerSnap?.style?.borderColor?.r, 255)
        assert.equal(pubLayerSnap?.style?.borderColor?.g, 0)

        // Verify missingRequiredSlots emptied chart-missing rows & reported ID
        assert.equal(missingReported.has("chart-missing"), true)
        assert.equal(player.getMissingSlotLayerIds().has("chart-missing"), true)
        const missingSnap = cap.latestChart("chart-missing")
        assert.equal(missingSnap?.rows.length ?? 0, 0)

        // Verify webhook stream updates chart-hook in DTCH
        window.dispatchEvent(
          new CustomEvent("dt:webhook-payload", {
            detail: { sourceId: "ds-hook", payload: [{ name: "LiveRow", value: 777 }] },
          }),
        )
        const hookSnap = cap.latestChart("chart-hook")
        assert.equal(hookSnap?.rows[0]?.label, "LiveRow")
        assert.equal(hookSnap?.rows[0]?.values[0], 777)
      } finally {
        player.dispose()
      }
    })
  } finally {
    globalThis.fetch = prevFetch
  }
})

test("M5 3: ChartElementClicked & WidgetInteraction single-execution (zero double-toggle!) across all actions + linkage + selectionPass + demoOrder", async () => {
  const dsBuiltIn: DataSourceDef = {
    id: "ds-buf",
    name: "BuiltIn",
    type: "json",
    endpoint: "",
    refreshSec: 0,
    sampleJson: JSON.stringify([{ name: "Initial", value: 10 }]),
    updatedAt: "",
  }

  let scriptRanCount = 0
  const devEventsReceived: unknown[] = []

  const srcChart = makeChartLayer(
    "chart-src",
    "bar",
    [
      { name: "East", value: 100 },
      { name: "West", value: 200 },
    ],
    {},
    {
      linkage: { broadcastEnabled: true },
      selectionPass: { enabled: true, paramName: "selectedRegion" },
    },
    [
      {
        id: "rule-toggle",
        enabled: true,
        trigger: "element-click",
        allItems: "all",
        cancelTrigger: true,
        action: "toggle-layer",
        target: "text-badge",
        delayMs: 0,
      },
      {
        id: "rule-click-dedup",
        enabled: true,
        trigger: "click",
        allItems: "all",
        action: "toggle-layer",
        target: "text-click-dedup",
        delayMs: 0,
      },
      {
        id: "rule-payload",
        enabled: true,
        trigger: "element-click",
        allItems: "East",
        action: "payload-write",
        target: "ds-buf",
        actionPayload: '[{"name":"Written","value":333}]',
        order: "sequential",
        delayMs: 0,
      },
      {
        id: "rule-emit",
        enabled: true,
        trigger: "element-click",
        allItems: "East",
        action: "emit-event",
        target: "__self__",
        eventName: "custom-go",
        actionPayload: "go-val",
        delayMs: 0,
      },
      {
        id: "rule-dev",
        enabled: true,
        trigger: "element-click",
        allItems: "West",
        action: "trigger-dev-event",
        target: "__self__",
        eventName: "dev-ping",
        actionPayload: "ping-payload",
        delayMs: 0,
      },
    ],
  )

  const dstChart = makeChartLayer(
    "chart-dst",
    "line",
    [
      { name: "East", value: 11 },
      { name: "West", value: 22 },
    ],
    {},
    { linkage: { receiveEnabled: true, receiveMode: "all" } },
  )

  const bufChart = makeChartLayer(
    "chart-buf",
    "bar",
    [],
    {},
    { sourceMode: "public", publicSourceId: "ds-buf" },
  )

  const badgeText = makeTextLayer("text-badge", "Initial", [
    {
      id: "rule-custom-rx",
      enabled: true,
      trigger: "custom-event",
      eventName: "custom-go",
      action: "update-setting",
      target: "__self__",
      settingField: "title",
      actionPayload: "CustomUpdated",
      delayMs: 0,
    },
    {
      id: "rule-dbl-state",
      enabled: true,
      trigger: "dblclick",
      action: "switch-state",
      target: "__board__",
      targetStateId: "s2",
      delayMs: 0,
    },
    {
      id: "rule-hover-param",
      enabled: true,
      trigger: "mouseenter",
      action: "update-param",
      target: "__self__",
      actionPayload: "hovered=yes",
      delayMs: 0,
    },
    {
      id: "rule-run-script",
      enabled: true,
      trigger: "mouseleave",
      action: "run-script",
      target: "__self__",
      actionPayload: `Extension.set_param("left", "1")`,
      delayMs: 0,
    },
  ])
  badgeText.hidden = false

  const dedupText = makeTextLayer("text-click-dedup", "Dedup")
  dedupText.hidden = false

  await withDomAndTwinHost(async (cap) => {
    const onDev = (e: Event) => {
      devEventsReceived.push((e as CustomEvent).detail)
    }
    window.addEventListener("dt:dev-event", onDev)

    const player = mountPublishedProject(
      makeCanvasStub(),
      {
        name: "全量交互项目",
        boards: [
          {
            id: "b1",
            name: "板1",
            scene: { view: "board", cuboids: [srcChart, dstChart, bufChart, badgeText, dedupText] },
          },
          {
            id: "b2",
            name: "板2",
            scene: {
              view: "board",
              cuboids: [
                makeChartLayer("b2-c", "bar", [{ name: "B2", value: 9 }], {}, {}, [
                  {
                    id: "rule-b2-script",
                    enabled: true,
                    trigger: "componentEnter",
                    action: "run-script",
                    target: "__self__",
                    actionPayload: `self.element:set_option("widgetConfig.animate", true)`,
                    delayMs: 0,
                  },
                ]),
              ],
            },
          },
        ],
        dataSources: [dsBuiltIn],
        states: [
          { id: "default", name: "默认", builtin: true },
          { id: "s2", name: "状态2" },
        ],
        interactions: [
          {
            id: "board-enter-b1",
            enabled: true,
            trigger: "board-enter",
            action: "update-param",
            target: "__board__",
            actionPayload: "enteredBoard=yes",
            delayMs: 0,
          },
          {
            id: "board-nav",
            enabled: true,
            trigger: "custom-event",
            eventName: "go-board-2",
            action: "navigate-board",
            target: "b2",
            delayMs: 0,
          },
        ],
        projectSettings: {
          demoOrder: { mode: "sequence", boardIds: ["b1", "b2"], intervalSec: 1, loop: false },
        },
      },
      null,
      {
        luaWorkerFactory: createRealLuaTestWorkerFactory(),
        onWidgetInteraction: () => {
          scriptRanCount += 1
        },
      },
    )

    try {
      // board-enter fired on mount
      assert.equal(player.getParams().find((p) => p.key === "enteredBoard")?.value, "yes")

      // Simulate Bevy frame emitting BOTH layer-click and ChartElementClicked on chart-src -> East
      cap.emitRaw(buildWidgetInteractionBytes("chart-src", "layer-click"))
      cap.emitRaw(buildElementClickBytes("chart-src", "East", 0, 0, 100))
      await new Promise((r) => setTimeout(r, 10))

      // 1. Zero double-toggle on both toggle-layer rules!
      const docAfterClick = cap.latestDoc()
      const badgeSnap = docAfterClick?.activeBoard?.layers.find((l) => l.id === "text-badge")
      const dedupSnap = docAfterClick?.activeBoard?.layers.find((l) => l.id === "text-click-dedup")
      assert.equal(badgeSnap?.hidden, true, "text-badge should toggle hidden false -> true ONCE")
      assert.equal(dedupSnap?.hidden, true, "text-click-dedup should toggle ONCE even with both layer-click and ChartElementClicked")

      // 2. Linkage filtered chart-dst to ["East"]
      const dstSnap = cap.latestChart("chart-dst")
      assert.deepEqual(
        dstSnap?.rows.map((r) => r.label),
        ["East"],
      )

      // 3. selectionPass wrote selectedRegion=East
      assert.equal(player.getParams().find((p) => p.key === "selectedRegion")?.value, "East")

      // 4. payload-write updated ds-buf -> chart-buf
      const bufSnap = cap.latestChart("chart-buf")
      assert.equal(bufSnap?.rows[0]?.label, "Written")
      assert.equal(bufSnap?.rows[0]?.values[0], 333)

      // 5. emit-event -> custom-event updated text-badge title
      assert.equal(badgeSnap?.widgetConfig?.title, "CustomUpdated")

      // 6. Pointer triggers: dblclick -> switch-state, mouseenter -> update-param, mouseleave -> run-script
      cap.emitRaw(buildWidgetInteractionBytes("text-badge", "layer-dblclick"))
      assert.equal(player.getEffectiveStateMode(), "s2")
      cap.emitRaw(buildWidgetInteractionBytes("text-badge", "layer-mouseenter"))
      assert.equal(player.getParams().find((p) => p.key === "hovered")?.value, "yes")
      cap.emitRaw(buildWidgetInteractionBytes("text-badge", "layer-mouseleave"))
      await waitForLuaCondition(() => player.getParams().some((p) => p.key === "left" && p.value === "1"))
      assert.equal(player.getParams().find((p) => p.key === "left")?.value, "1")
      assert.ok(scriptRanCount >= 3)

      // 7. trigger-dev-event on West
      cap.emitRaw(buildElementClickBytes("chart-src", "West", 0, 1, 200))
      assert.equal(devEventsReceived.length, 1)

      // 8. custom-event navigate-board to b2
      window.dispatchEvent(
        new CustomEvent("dt:interaction-event", { detail: { eventName: "go-board-2" } }),
      )
      assert.equal(player.activeBoardId, "b2")

      // 9. demoOrder with loop: false stops carousel at last board (b2)
      player.selectBoard("b1")
      assert.equal(player.isCarouselPlaying(), true)
      await new Promise((r) => setTimeout(r, 1150))
      assert.equal(player.activeBoardId, "b2")
      await new Promise((r) => setTimeout(r, 1150))
      assert.equal(player.isCarouselPlaying(), false)
      assert.equal(player.activeBoardId, "b2")
    } finally {
      window.removeEventListener("dt:dev-event", onDev)
      player.dispose()
    }
  })
})

test("M5 4: Safe Lua 5.4 tBarScripts (Extension, Element, get_option, set_option, get_full_data, error isolation)", async () => {
  const errLogs: Array<{ layerId: string; scriptName: string }> = []
  const scriptChart = makeChartLayer(
    "script-chart",
    "areaStacked",
    [{ name: "Mon", value: 140 }],
    { labelSize: 12, smooth: false, fillOpacity: 20 },
    {
      tBarScripts: [
        {
          id: "s-mounted",
          name: "Mounted修改字号",
          hook: "mounted",
          enabled: true,
          code: `
local Ext = {}
function Ext:mounted()
  local curSize = tonumber(self.element:get_option("labelSize") or 12)
  local rows = self.element:get_full_data() or {}
  self.element:set_option("chart.labelSize", curSize + #rows * 6)
  Extension.set_param("scriptInit", "ok")
end
return Ext
`.trim(),
        },
        {
          id: "s-err",
          name: "故意抛错脚本",
          hook: "mounted",
          enabled: true,
          code: `error("boom in user script")`,
        },
        { ...gradientStackScript, hook: "mounted" },
      ],
    },
  )

  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(
      makeCanvasStub(),
      {
        name: "脚本测试项目",
        boards: [{ id: "b-script", name: "脚本页", scene: { view: "board", cuboids: [scriptChart] } }],
      },
      null,
      {
        luaWorkerFactory: createRealLuaTestWorkerFactory(),
        onScriptError: (_err, info) => {
          errLogs.push(info)
        },
      },
    )

    try {
      await waitForLuaCondition(
        () =>
          errLogs.length >= 1 &&
          player.getParams().some((p) => p.key === "scriptInit" && p.value === "ok") &&
          cap.latestChart("script-chart")?.style?.smooth === true &&
          Math.abs((cap.latestChart("script-chart")?.style?.opacity ?? 0) - 0.72) < 1e-4 &&
          cap.latestChart("script-chart")?.style?.labelFontSize === 18,
      )
      // Throwing script caught without crashing player
      assert.equal(errLogs.length >= 1, true)
      assert.equal(errLogs[0]?.scriptName, "s-err")

      // mounted script updated param & chart option, and gradientStackScript set smooth=true, fillOpacity=72
      assert.equal(player.getParams().find((p) => p.key === "scriptInit")?.value, "ok")
      const snap = cap.latestChart("script-chart")
      assert.ok(snap)
      assert.equal(snap.style?.labelFontSize, 18)
      assert.equal(snap.style?.smooth, true)
      assert.ok(Math.abs((snap.style?.opacity ?? 0) - 0.72) < 1e-4)
    } finally {
      player.dispose()
    }
  })
})

test("a selected chart code file executes after a published project roundtrip", async () => {
  const script = attachChartScriptFile(
    { id: "file-script", name: "配置1", enabled: true, hook: "mounted", code: "" },
    {
      relativePath: "code/chart.lua",
      content: `local M = {}\nfunction M:mounted()\n  self.element:set_option("chart.labelSize", 24)\nend\nreturn M`,
      updatedAtMs: 1,
    },
  )
  const chart = makeChartLayer("file-chart", "line", [{ name: "A", value: 10 }], { labelSize: 12 }, { tBarScripts: [script] })
  const scene = { view: "board" as const, cuboids: [chart] }
  const project = {
    id: "file-project", name: "脚本文件测试", kind: "project" as const, folderId: null,
    tags: [], templateId: null, scene, boards: [{ id: "board", name: "子看板1", scene }],
    draftRevision: null, publishedHash: null, createdAt: "", updatedAt: "", publishedSlug: null,
  }
  const decoded = decodePublishedProject(await compilePublishedProject(project).arrayBuffer())
  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(makeCanvasStub(), decoded, null, {
      luaWorkerFactory: createRealLuaTestWorkerFactory(),
    })
    try {
      await waitForLuaCondition(() => cap.latestChart("file-chart")?.style?.labelFontSize === 24)
      assert.equal(cap.latestChart("file-chart")?.style?.labelFontSize, 24)
    } finally {
      player.dispose()
    }
  })
})

test("M5 5: data-condition edge-trigger, dataConditionId gating, delayMs, clear-payload, control-carousel, control-popup, and guest-logout", async () => {
  const dsToggle: DataSourceDef = {
    id: "ds-edge",
    name: "EdgeSource",
    type: "json",
    endpoint: "",
    refreshSec: 0,
    sampleJson: JSON.stringify([{ metric: 10 }]),
    updatedAt: "",
  }
  const condGt50: ExtendedDataConditionDef = {
    id: "cond-gt-50",
    name: "超过50",
    field: "metric",
    operator: "gt",
    value: "50",
    groups: [
      {
        id: "g1",
        rules: [{ sourceId: "ds-edge", selector: "first", index: 1, field: "metric", operator: "gt", value: "50" }],
      },
    ],
  }

  let logoutCount = 0
  let dataCondRunCount = 0

  const mainChart = makeChartLayer(
    "c-edge",
    "bar",
    [{ name: "A", value: 10 }],
    {},
    { sourceMode: "public", publicSourceId: "ds-edge" },
    [
      {
        id: "r-cond-edge",
        enabled: true,
        trigger: "data-condition",
        dataConditionId: "cond-gt-50",
        action: "run-script",
        target: "__self__",
        actionPayload: `Extension.set_param("edgeFired", tostring(math.floor(tonumber((Extension.get_params().edgeCount or 0)) + 1)))`,
        delayMs: 0,
      },
      {
        id: "r-gated-click",
        enabled: true,
        trigger: "element-click",
        allItems: "all",
        dataConditionId: "cond-gt-50",
        action: "control-carousel",
        target: "__self__",
        actionPayload: "start",
        delayMs: 0,
      },
      {
        id: "r-delay-popup",
        enabled: true,
        trigger: "element-click",
        allItems: "all",
        action: "control-popup",
        target: "popup-box",
        actionPayload: "open",
        delayMs: 15,
      },
      {
        id: "r-clear",
        enabled: true,
        trigger: "dblclick",
        action: "clear-payload",
        target: "ds-edge",
        delayMs: 0,
      },
      {
        id: "r-logout",
        enabled: true,
        trigger: "mouseleave",
        action: "guest-logout",
        target: "__self__",
        delayMs: 0,
      },
    ],
  )
  const popupBox = makeTextLayer("popup-box", "弹窗")
  popupBox.hidden = true

  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(
      makeCanvasStub(),
      {
        name: "边界交互测试",
        boards: [{ id: "b-edge", name: "B1", scene: { view: "board", cuboids: [mainChart, popupBox] } }],
        dataSources: [dsToggle],
        dataConditions: [condGt50],
      },
      null,
      {
        luaWorkerFactory: createRealLuaTestWorkerFactory(),
        onParamsChange: (params) => {
          if (params.some((p) => p.key === "edgeFired")) dataCondRunCount += 1
        },
        onGuestLogout: () => {
          logoutCount += 1
        },
      },
    )

    try {
      // Initially metric=10 <= 50 -> gated click does NOT start rowCarousel
      cap.emitRaw(buildElementClickBytes("c-edge", "A", 0, 0, 10))
      assert.equal(cap.latestChart("c-edge")?.style?.rowCarousel, false)

      // Wait for delayMs=15 popup open
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(cap.latestDoc()?.activeBoard?.layers.find((l) => l.id === "popup-box")?.hidden, false)

      // Flip metric -> 80 via dt:payload-write -> edge-triggered data-condition fires ONCE
      window.dispatchEvent(
        new CustomEvent("dt:payload-write", { detail: { sourceId: "ds-edge", payload: [{ metric: 80 }] } }),
      )
      await waitForLuaCondition(() => player.getParams().some((p) => p.key === "edgeFired" && p.value === "1"))
      assert.equal(player.getParams().find((p) => p.key === "edgeFired")?.value, "1")
      assert.equal(dataCondRunCount, 1)

      // Re-writing metric=90 while already matched should NOT re-fire edge-triggered rule
      window.dispatchEvent(
        new CustomEvent("dt:payload-write", { detail: { sourceId: "ds-edge", payload: [{ metric: 90 }] } }),
      )
      assert.equal(dataCondRunCount, 1)

      // Now condition is matched -> gated click on another element starts rowCarousel
      cap.emitRaw(buildElementClickBytes("c-edge", "B", 0, 1, 90))
      assert.equal(cap.latestChart("c-edge")?.style?.rowCarousel, true)

      // dblclick -> clear-payload empties c-edge rows
      cap.emitRaw(buildWidgetInteractionBytes("c-edge", "layer-dblclick"))
      assert.equal(cap.latestChart("c-edge")?.rows.length ?? 0, 0)

      // mouseleave -> guest-logout invokes onGuestLogout once
      cap.emitRaw(buildWidgetInteractionBytes("c-edge", "layer-mouseleave"))
      assert.equal(logoutCount, 1)
    } finally {
      player.dispose()
    }
  })
})

test("M5 6: Zero React/shadcn/Vite in publish runtime + cache-busters preserved", () => {
  const siteFiles = ["index.html", "style.css", "main.js"]
  for (const name of siteFiles) {
    const content = fs.readFileSync(
      path.resolve(process.cwd(), "backend\u200c/publish/site", name),
      "utf8",
    )
    assert.equal(/\b(react|react-dom|shadcn|radix-ui|vite)\b/i.test(content), false, `Unexpected framework ref in ${name}`)
  }

  const indexHtml = fs.readFileSync(
    path.resolve(process.cwd(), "backend\u200c/publish/site/index.html"),
    "utf8",
  )
  assert.ok(indexHtml.includes("./style.css?v=m5-2"))
  assert.ok(indexHtml.includes("./main.js?v=m5-13"))

  const mainJs = fs.readFileSync(
    path.resolve(process.cwd(), "backend\u200c/publish/site/main.js"),
    "utf8",
  )
  assert.ok(mainJs.includes("./charts.js?v=m5-12"))

  const publishedBoardSrc = fs.readFileSync(
    path.resolve(process.cwd(), "backend\u200c/editor/src/charts/publishedBoard.ts"),
    "utf8",
  )
  assert.equal(/from\s+["']react(-dom)?["']|lucide-react|radix-ui/.test(publishedBoardSrc), false)

  const rendererSrc = fs.readFileSync(
    path.resolve(process.cwd(), "backend\u200c/editor/src/charts/renderer.ts"),
    "utf8",
  )
  assert.equal(rendererSrc.includes("digitaltwin_charts"), false)
  const canvasSrc = fs.readFileSync(
    path.resolve(process.cwd(), "backend\u200c/editor/src/components/SceneCanvas.tsx"),
    "utf8",
  )
  assert.ok(canvasSrc.includes("?wire=3"))
  const twinSrc = fs.readFileSync(
    path.resolve(process.cwd(), "backend\u200c/editor/src/lib/twinRenderer.ts"),
    "utf8",
  )
  assert.ok(twinSrc.includes("?twin=33"))
})

test("M5 7: click tBarScripts (setOption, Element.hide/switchState, cross-layer setOption) & getFullData() on public-source charts", async () => {
  const dsPub: DataSourceDef = {
    id: "ds-pub-self",
    name: "PublicSelf",
    type: "json",
    endpoint: "",
    refreshSec: 0,
    sampleJson: JSON.stringify([
      { name: "R1", value: 10 },
      { name: "R2", value: 20 },
      { name: "R3", value: 30 },
    ]),
    updatedAt: "",
  }

  let clickScriptCount = 0
  const callerChart = makeChartLayer(
    "c-caller",
    "bar",
    [],
    { labelSize: 12 },
    {
      sourceMode: "public",
      publicSourceId: "ds-pub-self",
      tBarScripts: [
        {
          id: "s-mounted-pub",
          name: "MountedPublicData",
          hook: "mounted",
          enabled: true,
          code: `
local M = {}
function M:mounted()
  local rows = self.element:get_full_data()
  if type(rows) == "table" and #rows == 3 then
    self.element:set_option("chart.labelSize", 15)
  else
    self.element:set_option("chart.labelSize", 9)
  end
  self.element:add_event_listener("click", function()
    local cur = tonumber(Extension.get_params().clickRanCount or 0)
    Extension.set_param("clickRanCount", tostring(math.floor(cur + 1)))
    local target = self.project:get_element_by_id("c-target")
    if target then
      target:set_option("chart.labelSize", 28)
    end
    Extension.switch_state("s-clicked")
    self.element:set_option("basic.hidden", true)
  end)
end
return M
`.trim(),
        },
      ],
    },
  )

  const standaloneClickChart = makeChartLayer(
    "c-standalone",
    "bar",
    [{ name: "S", value: 50 }],
    { labelSize: 12 },
    {
      tBarScripts: [
        {
          id: "s-click-self",
          name: "StandaloneClick",
          hook: "mounted",
          enabled: true,
          code: `
local M = {}
function M:mounted()
  self.element:add_event_listener("click", function()
    self.element:set_option("chart.labelSize", 24)
  end)
end
return M
`.trim(),
        },
      ],
    },
  )

  const targetChart = makeChartLayer(
    "c-target",
    "bar",
    [{ name: "T", value: 70 }],
    { labelSize: 14 },
  )

  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(
      makeCanvasStub(),
      {
        name: "ClickScriptAndPublicData",
        boards: [
          {
            id: "b1",
            name: "B1",
            scene: { view: "board", cuboids: [callerChart, standaloneClickChart, targetChart] },
          },
        ],
        dataSources: [dsPub],
        states: [
          { id: "default", name: "默认", builtin: true },
          { id: "s-clicked", name: "点击态" },
        ],
      },
      null,
      {
        luaWorkerFactory: createRealLuaTestWorkerFactory(),
        onParamsChange: (params) => {
          const val = params.find((p) => p.key === "clickRanCount")?.value
          if (val) clickScriptCount = Number(val)
        },
      },
    )

    try {
      await waitForLuaCondition(() => cap.latestChart("c-caller")?.style?.labelFontSize === 15)
      // 1. mounted get_full_data() on sourceMode="public" resolved 3 rows -> labelSize 15
      assert.equal(cap.latestChart("c-caller")?.style?.labelFontSize, 15)

      // 2. Standalone layer-click click listener calling set_option("chart.labelSize", 24) syncs to DTCH
      cap.emitRaw(buildWidgetInteractionBytes("c-standalone", "layer-click"))
      await waitForLuaCondition(() => cap.latestChart("c-standalone")?.style?.labelFontSize === 24)
      assert.equal(cap.latestChart("c-standalone")?.style?.labelFontSize, 24)

      // 3. Bevy click frame emitting BOTH layer-click + ChartElementClicked on c-caller
      cap.emitRaw(buildWidgetInteractionBytes("c-caller", "layer-click"))
      cap.emitRaw(buildElementClickBytes("c-caller", "R1", 0, 0, 10))
      await waitForLuaCondition(
        () =>
          clickScriptCount === 1 &&
          cap.latestDoc()?.activeBoard?.layers.find((l) => l.id === "c-caller")?.hidden === true &&
          player.getEffectiveStateMode() === "s-clicked" &&
          cap.latestChart("c-target")?.style?.labelFontSize === 28,
      )
      await new Promise((r) => setTimeout(r, 15))

      // Executed click script ONCE (no double execution)
      assert.equal(clickScriptCount, 1)
      // Element hide synced to DTCD
      assert.equal(
        cap.latestDoc()?.activeBoard?.layers.find((l) => l.id === "c-caller")?.hidden,
        true,
      )
      // Extension.switch_state("s-clicked") synced
      assert.equal(player.getEffectiveStateMode(), "s-clicked")
      // Cross-layer set_option("chart.labelSize", 28) synced to c-target DTCH
      assert.equal(cap.latestChart("c-target")?.style?.labelFontSize, 28)
    } finally {
      player.dispose()
    }
  })
})

test("M5 8: Stale delayMs timers from Board 1 are cancelled on board switch and never mutate Board 2", async () => {
  await withDomAndTwinHost(async (cap) => {
    const openedUrls: string[] = []
    ;(window as unknown as { open: (url: string) => void }).open = (url: string) => {
      openedUrls.push(url)
    }

    const b1Chart = makeChartLayer(
      "b1-c",
      "bar",
      [{ name: "A", value: 10 }],
      {},
      {},
      [
        {
          id: "r-delay-param",
          enabled: true,
          trigger: "element-click",
          allItems: "all",
          action: "update-param",
          target: "__board__",
          actionPayload: "staleKey=fromBoard1",
          delayMs: 30,
        },
        {
          id: "r-delay-state",
          enabled: true,
          trigger: "element-click",
          allItems: "all",
          action: "switch-state",
          target: "__board__",
          targetStateId: "s-stale",
          delayMs: 30,
        },
        {
          id: "r-delay-url",
          enabled: true,
          trigger: "element-click",
          allItems: "all",
          action: "open-url",
          target: "__board__",
          actionPayload: "https://example.com/stale",
          delayMs: 30,
        },
        {
          id: "r-delay-seq-1",
          enabled: true,
          trigger: "element-click",
          allItems: "all",
          action: "run-script",
          target: "__self__",
          order: "sequential",
          actionPayload: `Extension.set_param("seqLeak", "1")`,
          delayMs: 25,
        },
        {
          id: "r-delay-seq-2",
          enabled: true,
          trigger: "element-click",
          allItems: "all",
          action: "navigate-board",
          target: "b3",
          order: "sequential",
          delayMs: 10,
        },
      ],
    )

    const player = mountPublishedProject(makeCanvasStub(), {
      name: "BoardSwitchDelayGuard",
      boards: [
        { id: "b1", name: "B1", scene: { view: "board", cuboids: [b1Chart] } },
        {
          id: "b2",
          name: "B2",
          scene: { view: "board", cuboids: [makeChartLayer("b2-c", "bar", [{ name: "B", value: 20 }])] },
        },
        {
          id: "b3",
          name: "B3",
          scene: { view: "board", cuboids: [makeChartLayer("b3-c", "bar", [{ name: "C", value: 30 }])] },
        },
      ],
      states: [
        { id: "default", name: "默认", builtin: true },
        { id: "s-stale", name: "过期态" },
      ],
    })

    try {
      cap.emitRaw(buildElementClickBytes("b1-c", "A", 0, 0, 10))
      player.selectBoard("b2")
      assert.equal(player.activeBoardId, "b2")

      await new Promise((r) => setTimeout(r, 70))

      assert.equal(player.activeBoardId, "b2")
      assert.equal(player.getParams().find((p) => p.key === "staleKey"), undefined)
      assert.equal(player.getParams().find((p) => p.key === "seqLeak"), undefined)
      assert.equal(player.getEffectiveStateMode(), "default")
      assert.equal(openedUrls.length, 0)
    } finally {
      player.dispose()
    }
  })
})

test("M5 9: setParam, update-param, and selectionPass synchronize DataRefreshManager projectParams for {{param}} interpolation", async () => {
  const prevFetch = globalThis.fetch
  const requestedUrls: string[] = []
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const raw =
      init?.body instanceof Uint8Array
        ? init.body
        : init?.body instanceof ArrayBuffer
          ? new Uint8Array(init.body)
          : new Uint8Array(0)
    const body = decodeDataProxyRequest(raw)
    const url = body.url ?? ""
    requestedUrls.push(url)
    const city = url.includes("shanghai") ? "shanghai" : url.includes("shenzhen") ? "shenzhen" : "beijing"
    const respBytes = encodeDataProxyResponse({
      status: 200,
      headers: { "content-type": "application/json" },
      bodyJson: [{ name: city, value: city.length }],
      elapsedMs: 2,
    })
    return new Response(respBytes.slice().buffer, {
      status: 200,
      headers: { "Content-Type": "application/x-flatbuffers" },
    })
  }) as typeof fetch

  try {
    const dsParam: DataSourceDef = {
      id: "ds-param",
      name: "ParamAPI",
      type: "api",
      connectorType: "api",
      endpoint: "/metrics/{{city}}",
      refreshSec: 0,
      sampleJson: "[]",
      updatedAt: "",
    }
    const pubChart = makeChartLayer(
      "c-param",
      "bar",
      [],
      {},
      { sourceMode: "public", publicSourceId: "ds-param" },
    )
    const selectorChart = makeChartLayer(
      "c-sel",
      "bar",
      [
        { name: "shenzhen", value: 10 },
        { name: "guangzhou", value: 20 },
      ],
      {},
      { selectionPass: { enabled: true, paramName: "city" } },
      [
        {
          id: "r-refresh-after-sel",
          enabled: true,
          trigger: "element-click",
          allItems: "shenzhen",
          action: "refresh-data",
          target: "ds-param",
          delayMs: 0,
        },
      ],
    )

    await withDomAndTwinHost(async (cap) => {
      const player = mountPublishedProject(makeCanvasStub(), {
        name: "ParamRefreshSync",
        boards: [{ id: "b1", name: "B1", scene: { view: "board", cuboids: [pubChart, selectorChart] } }],
        dataSources: [dsParam],
        projectSettings: {
          params: [{ key: "city", value: "beijing", type: "string" }],
        },
      })

      try {
        await new Promise((r) => setTimeout(r, 25))
        assert.equal(requestedUrls.at(-1), "/metrics/beijing")

        player.setParam("city", "shanghai")
        await player.refreshData()
        assert.equal(requestedUrls.at(-1), "/metrics/shanghai")
        assert.equal(cap.latestChart("c-param")?.rows[0]?.label, "shanghai")

        // selectionPass + refresh-data interaction updates {{city}} to shenzhen
        cap.emitRaw(buildElementClickBytes("c-sel", "shenzhen", 0, 0, 10))
        await new Promise((r) => setTimeout(r, 25))
        assert.equal(requestedUrls.at(-1), "/metrics/shenzhen")
        assert.equal(cap.latestChart("c-param")?.rows[0]?.label, "shenzhen")
      } finally {
        player.dispose()
      }
    })
  } finally {
    globalThis.fetch = prevFetch
  }
})

test("M5 10: mounted tBarScript setOption does NOT clobber later update-setting, and later click setOption overrides cleanly", async () => {
  const chart = makeChartLayer(
    "c-order",
    "line",
    [{ name: "A", value: 10 }],
    { labelSize: 12, smooth: false },
    {
      tBarScripts: [
        {
          id: "s-mount-18",
          name: "Mount18",
          hook: "mounted",
          enabled: true,
          code: `local M = {}\nfunction M:mounted()\n  self.element:set_option("labelSize", 18)\nend\nreturn M`,
        },
        {
          id: "s-click-smooth",
          name: "ClickSmooth",
          hook: "mounted",
          enabled: true,
          code: `local M = {}\nfunction M:mounted()\n  self.element:add_event_listener("click", function()\n    self.element:set_option("smooth", true)\n  end)\nend\nreturn M`,
        },
      ],
    },
    [
      {
        id: "r-upd-26",
        enabled: true,
        trigger: "dblclick",
        action: "update-setting",
        target: "__self__",
        actionPayload: JSON.stringify({ labelSize: 26 }),
        delayMs: 0,
      },
    ],
  )

  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(
      makeCanvasStub(),
      {
        name: "PatchOrderParity",
        boards: [{ id: "b1", name: "B1", scene: { view: "board", cuboids: [chart] } }],
      },
      null,
      { luaWorkerFactory: createRealLuaTestWorkerFactory() },
    )

    try {
      await waitForLuaCondition(() => cap.latestChart("c-order")?.style?.labelFontSize === 18)
      assert.equal(cap.latestChart("c-order")?.style?.labelFontSize, 18)

      // dblclick -> update-setting sets labelSize=26 (must NOT be clobbered back to 18)
      cap.emitRaw(buildWidgetInteractionBytes("c-order", "layer-dblclick"))
      assert.equal(cap.latestChart("c-order")?.style?.labelFontSize, 26)

      // click -> Lua listener sets smooth=true ONLY (must preserve labelSize=26!)
      cap.emitRaw(buildWidgetInteractionBytes("c-order", "layer-click"))
      await waitForLuaCondition(() => cap.latestChart("c-order")?.style?.smooth === true)
      assert.equal(cap.latestChart("c-order")?.style?.labelFontSize, 26)
      assert.equal(cap.latestChart("c-order")?.style?.smooth, true)
    } finally {
      player.dispose()
    }
  })
})

test("M5 11: demoOrder.mode === 'manual' keeps carousel stopped even when board carouselEnabled === true", async () => {
  await withDomAndTwinHost(async () => {
    const player = mountPublishedProject(makeCanvasStub(), {
      name: "ManualDemoOrder",
      boards: [
        {
          id: "b1",
          name: "B1",
          scene: {
            view: "board",
            cuboids: [makeChartLayer("c1", "bar", [{ name: "A", value: 1 }])],
            settings: {
              displayMode: "contain",
              carouselEnabled: true,
              carouselIntervalSec: 1,
              carouselAnimation: "none",
              carouselDurationSec: 1,
            },
          },
        },
        {
          id: "b2",
          name: "B2",
          scene: {
            view: "board",
            cuboids: [makeChartLayer("c2", "bar", [{ name: "B", value: 2 }])],
          },
        },
      ],
      projectSettings: {
        demoOrder: { mode: "manual", boardIds: ["b1", "b2"], intervalSec: 1, loop: true },
      },
    })

    try {
      assert.equal(player.isCarouselPlaying(), false)
      assert.equal(player.activeBoardId, "b1")
      await new Promise((r) => setTimeout(r, 1100))
      assert.equal(player.activeBoardId, "b1")

      // Explicit user toggle starts carousel
      player.setCarouselPlaying(true)
      assert.equal(player.isCarouselPlaying(), true)
      await new Promise((r) => setTimeout(r, 1150))
      assert.equal(player.activeBoardId, "b2")
    } finally {
      player.dispose()
    }
  })
})

test("M5 12: dt:payload-write JSON string parsing & main.js guest-logout fallback status notice", async () => {
  const dsStr: DataSourceDef = {
    id: "ds-str",
    name: "StrSource",
    type: "json",
    endpoint: "",
    refreshSec: 0,
    sampleJson: JSON.stringify([{ name: "Init", value: 1 }]),
    updatedAt: "",
  }
  const chart = makeChartLayer("c-str", "bar", [], {}, { sourceMode: "public", publicSourceId: "ds-str" })

  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(makeCanvasStub(), {
      name: "PayloadWriteJsonString",
      boards: [{ id: "b1", name: "B1", scene: { view: "board", cuboids: [chart] } }],
      dataSources: [dsStr],
    })

    try {
      window.dispatchEvent(
        new CustomEvent("dt:payload-write", {
          detail: { sourceId: "ds-str", payload: JSON.stringify([{ name: "ParsedStr", value: 88 }]) },
        }),
      )
      const snap = cap.latestChart("c-str")
      assert.equal(snap?.rows[0]?.label, "ParsedStr")
      assert.equal(snap?.rows[0]?.values[0], 88)
    } finally {
      player.dispose()
    }
  })

  const mainJs = fs.readFileSync(
    path.resolve(process.cwd(), "backend\u200c/publish/site/main.js"),
    "utf8",
  )
  assert.ok(mainJs.includes("已退出访客会话"))
})

test("M5 13: Script API parity (1% opacity roundtrip, standalone overloads, Element basic.*, array-preserving nested writes)", async () => {
  const layer1 = makeChartLayer(
    "c-api-1",
    "bar",
    [{ name: "A", value: 10 }],
    { legend: true, colors: ["#111111", "#222222"] },
    {
      tBarScripts: [
        {
          id: "s-api-1",
          name: "ScriptParity1",
          hook: "mounted",
          enabled: true,
          code: `
local M = {}
function M:mounted()
  local op = self.element:get_option({ "basic", "opacity" })
  self.element:set_option({ "basic", "opacity" }, op)
  self.element:set_option("legend", false)
  self.element:set_option("xAxisTitle", "custom2")
  self.element:set_option({ "basic", "x" }, 120)
  self.element:set_option({ "basic", "y" }, 45)
  self.element:set_option({ "basic", "width" }, 8)
  self.element:set_option({ "basic", "height" }, 5)
  self.element:set_option("colors.0", "#ff0000")
  self.element:set_option({ "series", 0, "name" }, "自定义二开指标")
  local colors = self.element:get_option("colors")
  if
    type(colors) == "table" and
    colors[1] == "#ff0000" and
    colors[2] == "#222222" and
    self.element:get_option("series.0.name") == "自定义二开指标" and
    self.element:get_option("legend") == false and
    self.element:get_option("xAxisTitle") == "custom2"
  then
    self.element:set_option("labelSize", 21)
  end
end
return M
          `.trim(),
        },
      ],
    },
  )
  layer1.opacity = 0.01

  const layer2 = makeChartLayer(
    "c-api-2",
    "bar",
    [{ name: "B", value: 20 }],
    {},
    {
      tBarScripts: [
        {
          id: "s-api-2",
          name: "ScriptParity2",
          hook: "mounted",
          enabled: true,
          code: `local M = {}\nfunction M:mounted()\n  self.element:set_option({ "basic", "opacity" }, 50)\nend\nreturn M`,
        },
      ],
    },
  )
  layer2.opacity = 0.01

  const layer3 = makeChartLayer(
    "c-api-3",
    "bar",
    [{ name: "C", value: 30 }],
    {},
    {
      tBarScripts: [
        {
          id: "s-api-3",
          name: "ScriptParity3",
          hook: "mounted",
          enabled: true,
          code: `local M = {}\nfunction M:mounted()\n  self.element:set_option({ basic = { opacity = 50 } })\nend\nreturn M`,
        },
      ],
    },
  )
  layer3.opacity = 0.01

  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(
      makeCanvasStub(),
      {
        name: "ScriptApiParity",
        boards: [{ id: "b1", name: "B1", scene: { view: "board", cuboids: [layer1, layer2, layer3] } }],
      },
      null,
      { luaWorkerFactory: createRealLuaTestWorkerFactory() },
    )
    try {
      await waitForLuaCondition(() => cap.latestChart("c-api-1")?.style?.labelFontSize === 21)
      const doc = cap.latestDoc()
      const snap1 = doc?.activeBoard?.layers.find((l) => l.id === "c-api-1")
      const snap2 = doc?.activeBoard?.layers.find((l) => l.id === "c-api-2")
      const snap3 = doc?.activeBoard?.layers.find((l) => l.id === "c-api-3")
      assert.ok(snap1 && snap2 && snap3)
      assert.ok(Math.abs((snap1.style?.opacity ?? 0) - 0.01) < 1e-4)
      assert.equal(snap1.center?.x, 120)
      assert.equal(snap1.center?.z, 45)
      assert.equal(snap1.size?.x, 8)
      assert.equal(snap1.size?.z, 5)
      assert.equal(cap.latestChart("c-api-1")?.style?.labelFontSize, 21)
      assert.ok(Math.abs((snap2.style?.opacity ?? 0) - 0.5) < 1e-4)
      assert.ok(Math.abs((snap3.style?.opacity ?? 0) - 0.5) < 1e-4)
    } finally {
      player.dispose()
    }
  })
})

test("M5 14: cancelTrigger reverts switch-state to default, triggerDataLinkage & rowCarouselTick rotate, and setBasicProp works", async () => {
  const srcChart = makeChartLayer(
    "c-cancel-src",
    "bar",
    [
      { name: "Alpha", value: 10 },
      { name: "Beta", value: 20 },
    ],
    { playAnimation: true, triggerDataLinkage: true, animationDelay: 0.5, animationRowHold: 0.5 },
    {
      linkage: { broadcastEnabled: true },
      tBarScripts: [
        {
          id: "s-basic",
          name: "BasicPropScript",
          hook: "mounted",
          enabled: true,
          code: `local M = {}\nfunction M:mounted()\n  self.element:set_basic_prop("opacity", 65)\nend\nreturn M`,
        },
      ],
    },
    [
      {
        id: "r-switch",
        enabled: true,
        trigger: "element-click",
        allItems: "Alpha",
        cancelTrigger: true,
        action: "switch-state",
        target: "__self__",
        targetStateId: "s1",
        delayMs: 0,
      },
    ],
  )
  const dstChart = makeChartLayer(
    "c-link-dst",
    "pie",
    [
      { name: "Alpha", value: 10 },
      { name: "Beta", value: 20 },
    ],
    {},
    {
      linkage: { receiveEnabled: true, receiveMode: "all" },
      tBarRowCarousel: true,
    },
  )

  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(
      makeCanvasStub(),
      {
        name: "Tier3Parity",
        boards: [{ id: "b1", name: "B1", scene: { view: "board", cuboids: [srcChart, dstChart] } }],
        states: [
          { id: "default", name: "默认状态", builtin: true },
          { id: "s1", name: "状态 1" },
        ],
      },
      null,
      { luaWorkerFactory: createRealLuaTestWorkerFactory() },
    )
    try {
      // 1. set_basic_prop("opacity", 65) applied on mounted
      await waitForLuaCondition(() => {
        const snap = cap.latestDoc()?.activeBoard?.layers.find((l) => l.id === "c-cancel-src")
        return Math.abs((snap?.style?.opacity ?? 0) - 0.65) < 1e-4
      })
      const doc0 = cap.latestDoc()
      const srcSnap0 = doc0?.activeBoard?.layers.find((l) => l.id === "c-cancel-src")
      assert.ok(Math.abs((srcSnap0?.style?.opacity ?? 0) - 0.65) < 1e-4)

      // 2. Click Alpha -> switches to s1; click Alpha again -> cancelTrigger reverts to "default"
      cap.emitRaw(buildElementClickBytes("c-cancel-src", "Alpha", 0, 0, 10))
      assert.equal(player.getEffectiveStateMode(), "s1")
      cap.emitRaw(buildElementClickBytes("c-cancel-src", "Alpha", 0, 0, 10))
      assert.equal(player.getEffectiveStateMode(), "default")

      // 3. Click Alpha -> s1; then click empty canvas (pointerDown + pointerUp without element hit) -> reverts to "default"
      cap.emitRaw(buildElementClickBytes("c-cancel-src", "Alpha", 0, 0, 10))
      assert.equal(player.getEffectiveStateMode(), "s1")
      cap.host.pointerDown(10, 10, 0, false, false, false)
      cap.host.pointerUp(10, 10, true)
      await new Promise((r) => setTimeout(r, 60))
      assert.equal(player.getEffectiveStateMode(), "default")

      // 4. Wait ~1.3s so triggerDataLinkage (500ms) and rowCarouselTick (1200ms) both tick
      await new Promise((r) => setTimeout(r, 1350))
      const dstRows = cap.latestChart("c-link-dst")?.rows ?? []
      assert.equal(dstRows.length, 1, "triggerDataLinkage + rowCarouselTick should narrow/rotate dst rows")
    } finally {
      player.dispose()
    }
  })
})

test("M5 15: PROBE-6 custom demoOrder.boardIds=[b2,b1] + loop=false starts on b2, advances to b1, then stops", async () => {
  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(makeCanvasStub(), {
      name: "CustomDemoOrderParity",
      activeBoardId: "b1",
      boards: [
        {
          id: "b1",
          name: "看板 1",
          scene: {
            view: "board",
            cuboids: [makeChartLayer("c1", "bar", [{ name: "A", value: 1 }])],
            foreboard: {
              view: "board",
              cuboids: [makeChartLayer("fg1", "bar", [{ name: "FG", value: 9 }])],
            },
          },
        },
        {
          id: "b2",
          name: "看板 2",
          scene: {
            view: "board",
            cuboids: [makeChartLayer("c2", "pie", [{ name: "B", value: 2 }])],
          },
        },
      ],
      projectSettings: {
        demoOrder: { mode: "auto", boardIds: ["b2", "b1"], intervalSec: 1, loop: false },
      },
    })

    try {
      assert.equal(player.activeBoardId, "b2", "Should start on demoSequence[0] (b2) even when activeBoardId was b1")
      assert.equal(player.boards.map((b) => b.id).join(","), "b2,b1")
      assert.ok(cap.latestDoc()?.foreboard?.layers.some((l) => l.id === "fg1"), "Foreboard from rawBoards[0] must survive reordering")
      assert.equal(player.isCarouselPlaying(), true)

      await new Promise((r) => setTimeout(r, 1150))
      assert.equal(player.activeBoardId, "b1", "Should advance to demoSequence[1] (b1)")
      await new Promise((r) => setTimeout(r, 1150))
      assert.equal(player.activeBoardId, "b1", "Should stop at b1 when loop=false")
      assert.equal(player.isCarouselPlaying(), false)
    } finally {
      player.dispose()
    }
  })
})

test("M5 16: PROBE-4B & PROBE-4C cancelTrigger handles non-matching intermediate click and sync pointer_up emission + negative rowCarouselTick", async () => {
  const srcChart = makeChartLayer(
    "c-p4-src",
    "bar",
    [
      { name: "East", value: 10 },
      { name: "West", value: 20 },
    ],
    {},
    { linkage: { broadcastEnabled: true } },
    [
      {
        id: "r-east-state",
        enabled: true,
        trigger: "element-click",
        allItems: "East",
        cancelTrigger: true,
        action: "switch-state",
        target: "__self__",
        targetStateId: "s1",
        delayMs: 0,
      },
    ],
  )
  const dstChart = makeChartLayer(
    "c-p4-dst",
    "pie",
    [
      { name: "East", value: 10 },
      { name: "West", value: 20 },
    ],
    {},
    { linkage: { receiveEnabled: true, receiveMode: "all" } },
  )

  // Negative rowCarouselTick wraps cleanly without undefined rows
  const negResolved = resolveLayerChartState(
    makeChartLayer("c-neg", "bar", [{ name: "R0", value: 1 }, { name: "R1", value: 2 }, { name: "R2", value: 3 }], {}, { tBarRowCarousel: true }),
    { dataSources: [], dataConditions: [], projectParams: [], rowCarouselTick: -1 },
  )
  assert.equal(negResolved.resolvedRows.length, 1)
  assert.equal(negResolved.resolvedRows[0]?.name, "R2")

  await withDomAndTwinHost(async (cap) => {
    let emitSyncEast = false
    const player = mountPublishedProject(makeCanvasStub(), {
      name: "Probe4Parity",
      boards: [{ id: "b1", name: "B1", scene: { view: "board", cuboids: [srcChart, dstChart] } }],
      states: [
        { id: "default", name: "默认状态", builtin: true },
        { id: "s1", name: "状态 1" },
      ],
    })
    const origInstance = (cap.host as unknown as { instance: { pointer_up: (...args: unknown[]) => void } }).instance
    const origPointerUp = origInstance.pointer_up.bind(origInstance)
    origInstance.pointer_up = (...args: unknown[]) => {
      origPointerUp(...args)
      if (emitSyncEast) {
        emitSyncEast = false
        cap.emitRaw(buildElementClickBytes("c-p4-src", "East", 0, 0, 10))
      }
    }

    try {
      // PROBE-4C: Synchronous ChartElementClicked inside pointer_up must NOT self-cancel 2 rAFs later
      emitSyncEast = true
      cap.host.pointerDown(10, 10, 0, false, false, false)
      cap.host.pointerUp(10, 10, true)
      assert.equal(player.getEffectiveStateMode(), "s1")
      await new Promise((r) => setTimeout(r, 60))
      assert.equal(player.getEffectiveStateMode(), "s1", "Synchronous click inside pointer_up must stay in s1")

      // PROBE-4B: Click West (non-matching for r-east-state), then click empty canvas -> still cancels r-east-state and preserves linkage
      cap.emitRaw(buildElementClickBytes("c-p4-src", "West", 0, 1, 20))
      assert.equal(player.getEffectiveStateMode(), "s1")
      assert.deepEqual(cap.latestChart("c-p4-dst")?.rows.map((r) => r.label), ["West"])

      cap.host.pointerDown(10, 10, 0, false, false, false)
      cap.host.pointerUp(10, 10, true)
      await new Promise((r) => setTimeout(r, 60))
      assert.equal(player.getEffectiveStateMode(), "default", "Empty-canvas click must revert s1 -> default even after non-matching West click")
      assert.deepEqual(cap.latestChart("c-p4-dst")?.rows.map((r) => r.label), ["West"], "F12-BVA-5 linkage selection must remain preserved")
    } finally {
      player.dispose()
    }
  })
})

test("M5 17: Per-layer switchState(stateId, targetLayerId) non-clobbering against board auto-switch & ECharts setOption color/series[i].name parity", async () => {
  // 1. Direct wire.ts fallback: options.color (when colors absent/empty) & options.series[i].name (when seriesLabels absent/empty)
  const fallbackSnapBytes = encodeChartSnapshot({
    id: "wire-echarts-fallback",
    name: "EChartsFallback",
    color: "#1087e4",
    chart: {
      kind: "line",
      data: {
        rows: [{ name: "A", value: 12, value2: 34 }],
        chart: {
          color: ["#22d3ee", "#a855f7"],
          series: [{ name: "自定义指标1" }, { name: "自定义指标2" }],
        },
      },
    },
  })
  const fallbackSnap = ChartSnapshot.getRootAsChartSnapshot(
    new ByteBuffer(fallbackSnapBytes),
  ).unpack()
  assert.equal(fallbackSnap.palette[0], 0x22d3eeff)
  assert.equal(fallbackSnap.palette[1], 0xa855f7ff)
  assert.equal(fallbackSnap.series[0]?.label, "自定义指标1")
  assert.equal(fallbackSnap.series[1]?.label, "自定义指标2")

  // 2. Runtime per-layer switchState non-clobbering & setOption(["color"]/["series", 0, "name"]) over existing defaults
  const alarmCond: ExtendedDataConditionDef = {
    id: "cond-auto-alarm",
    name: "高负荷告警",
    field: "value",
    operator: "gt",
    value: "50",
    groups: [
      {
        id: "g1",
        rules: [{ sourceId: "$current", selector: "any", index: 1, field: "value", operator: "gt", value: "50" }],
      },
    ],
  }

  const barLayer = makeChartLayer(
    "c-bar-trigger",
    "bar",
    [{ name: "负荷", value: 120 }],
    {
      colors: ["#80ffa5", "#00ddff"],
      seriesLabels: ["Line 1", "Line 2"],
    },
    {
      tBarScripts: [
        {
          id: "s-echarts-override",
          name: "EChartsStyleOverride",
          hook: "mounted",
          enabled: true,
          code: `
local M = {}
function M:mounted()
  self.element:set_option({ "color" }, { "#22d3ee", "#a855f7" })
  self.element:set_option({ "series", 0, "name" }, "自定义二开指标")
end
return M
          `.trim(),
        },
      ],
    },
    [
      {
        id: "r-switch-gauge",
        enabled: true,
        trigger: "element-click",
        allItems: "all",
        cancelTrigger: true,
        action: "switch-state",
        target: "c-gauge-target",
        targetStateId: "state-danger",
        delayMs: 0,
      },
    ],
  )

  const gaugeLayer = makeChartLayer(
    "c-gauge-target",
    "gauge",
    [{ name: "CPU", value: 75 }],
    {},
    {
      stateOverrides: {
        "state-danger": {
          panelBackground: "#7c2d12",
          borderColor: "#ef4444",
        },
      },
    },
  )

  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(
      makeCanvasStub(),
      {
        name: "PerLayerStateAndEChartsTest",
        boards: [{ id: "b1", name: "B1", scene: { view: "board", cuboids: [barLayer, gaugeLayer] } }],
        dataConditions: [alarmCond],
        states: [
          { id: "default", name: "默认状态", builtin: true },
          { id: "state-alarm", name: "告警状态" },
          { id: "state-danger", name: "高危状态" },
        ],
        projectSettings: {
          stateConfigs: {
            "state-alarm": {
              autoSwitchMode: "data-condition",
              conditionId: "cond-auto-alarm",
            },
          },
        },
      },
      null,
      { luaWorkerFactory: createRealLuaTestWorkerFactory() },
    )

    try {
      await waitForLuaCondition(
        () =>
          cap.latestChart("c-bar-trigger")?.palette[0] === 0x22d3eeff &&
          cap.latestChart("c-bar-trigger")?.series[0]?.label === "自定义二开指标",
      )
      // Board auto-switch condition matched -> state-alarm active on load
      assert.equal(player.getEffectiveStateMode(), "state-alarm")

      // ECharts set_option(["color"], ...) & set_option(["series", 0, "name"], ...) overrode existing colors/seriesLabels
      const barSnap = cap.latestChart("c-bar-trigger")
      assert.ok(barSnap)
      assert.equal(barSnap.palette[0], 0x22d3eeff)
      assert.equal(barSnap.palette[1], 0xa855f7ff)
      assert.equal(barSnap.series[0]?.label, "自定义二开指标")

      // Click c-bar-trigger -> switch c-gauge-target to state-danger (NOT clobbered by state-alarm!)
      cap.emitRaw(buildElementClickBytes("c-bar-trigger", "负荷", 0, 0, 120))
      assert.equal(player.getEffectiveStateMode(), "state-alarm")
      assert.equal(player.getEffectiveStateMode("c-gauge-target"), "state-danger")
      const gaugeDanger = cap.latestDoc()?.activeBoard?.layers.find((l) => l.id === "c-gauge-target")
      assert.equal(gaugeDanger?.style?.panelBackground?.r, 124)
      assert.equal(gaugeDanger?.style?.panelBackground?.g, 45)
      assert.equal(gaugeDanger?.style?.panelBackground?.b, 18)

      // Click c-bar-trigger again -> cancelTrigger reverts c-gauge-target to default (panelBackground alpha = 0)
      cap.emitRaw(buildElementClickBytes("c-bar-trigger", "负荷", 0, 0, 120))
      assert.equal(player.getEffectiveStateMode("c-gauge-target"), "default")
      const gaugeReverted = cap.latestDoc()?.activeBoard?.layers.find((l) => l.id === "c-gauge-target")
      assert.equal(gaugeReverted?.style?.panelBackground?.a ?? 0, 0)
    } finally {
      player.dispose()
    }
  })
})

test("M5 18: Challenger Probes 1A/2C/2D — unknown targetLayerId switchState no-op, sparse color[idx] & series[idx].name preservation", async () => {
  // Probe 2C (direct wire.ts): sparse colors array preserves index 0 from options.color or layerColor
  const sparseColorBytes = encodeChartSnapshot({
    id: "wire-sparse-color",
    name: "SparseColor",
    color: "#1087e4",
    chart: {
      kind: "bar",
      data: {
        rows: [{ name: "A", value: 10, value2: 20 }],
        chart: {
          color: ["#111111", "#222222"],
          colors: [undefined, "#abcdef"],
        },
      },
    },
  })
  const sparseColorSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(sparseColorBytes)).unpack()
  assert.equal(sparseColorSnap.palette[0], 0x111111ff)
  assert.equal(sparseColorSnap.palette[1], 0xabcdefff)

  // Probe 2D (direct wire.ts): non-contiguous series[2].name preserves bound chartColumnNames on series 0..1
  const sparseSeriesBytes = encodeChartSnapshot({
    id: "wire-sparse-series",
    name: "SparseSeries",
    color: "#1087e4",
    chart: {
      kind: "line",
      data: {
        rows: [{ name: "A", value: 10, value2: 20, value3: 30 }],
        chartColumnNames: { value: "销售额", value2: "利润" },
        chart: {
          series: [undefined, undefined, { name: "自定义3" }],
        },
      },
    },
  })
  const sparseSeriesSnap = ChartSnapshot.getRootAsChartSnapshot(new ByteBuffer(sparseSeriesBytes)).unpack()
  assert.equal(sparseSeriesSnap.series[0]?.label, "销售额")
  assert.equal(sparseSeriesSnap.series[1]?.label, "利润")
  assert.equal(sparseSeriesSnap.series[2]?.label, "自定义3")

  // Runtime Probes 1A + 2C + 2D via mountPublishedProject
  const chartLayer = makeChartLayer(
    "c-probe-chart",
    "bar",
    [{ name: "负荷", value: 30, value2: 50, value3: 70 }],
    {
      color: ["#111111", "#222222"],
    },
    {
      chartColumnNames: { value: "销售额", value2: "利润" },
      tBarScripts: [
        {
          id: "s-probe-2cd",
          name: "Probe2CD",
          hook: "mounted",
          enabled: true,
          code: `
local M = {}
function M:mounted()
  self.element:set_option({ "color", 1 }, "#abcdef")
  self.element:set_option({ "series", 2, "name" }, "自定义3")
end
return M
          `.trim(),
        },
      ],
    },
  )

  const gaugeLayer = makeChartLayer(
    "c-gauge",
    "gauge",
    [{ name: "CPU", value: 65 }],
    {},
    {
      stateOverrides: {
        "state-danger": {
          panelBackground: "#7c2d12",
        },
      },
    },
  )

  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(
      makeCanvasStub(),
      {
        name: "Probe1A2C2DTest",
        boards: [{ id: "b1", name: "B1", scene: { view: "board", cuboids: [chartLayer, gaugeLayer] } }],
        states: [
          { id: "default", name: "默认状态", builtin: true },
          { id: "state-danger", name: "高危状态" },
          { id: "state-other", name: "其他状态" },
        ],
      },
      null,
      { luaWorkerFactory: createRealLuaTestWorkerFactory() },
    )

    try {
      await waitForLuaCondition(() => cap.latestChart("c-probe-chart")?.palette[1] === 0xabcdefff)
      // Probe 2C + 2D runtime verification after mounted set_option
      const snap = cap.latestChart("c-probe-chart")
      assert.ok(snap)
      assert.equal(snap.palette[0], 0x111111ff)
      assert.equal(snap.palette[1], 0xabcdefff)
      assert.equal(snap.series[0]?.label, "销售额")
      assert.equal(snap.series[1]?.label, "利润")
      assert.equal(snap.series[2]?.label, "自定义3")

      // Probe 1A: switch c-gauge to state-danger, then send unknown targetLayerId -> must be a strict no-op
      window.dispatchEvent(
        new CustomEvent("dt:switch-state", { detail: { stateId: "state-danger", targetId: "c-gauge" } }),
      )
      assert.equal(player.getEffectiveStateMode("c-probe-chart"), "default")
      assert.equal(player.getEffectiveStateMode("c-gauge"), "state-danger")

      window.dispatchEvent(
        new CustomEvent("dt:switch-state", { detail: { stateId: "state-other", targetId: "nonexistent-layer-id" } }),
      )
      assert.equal(player.getEffectiveStateMode("c-probe-chart"), "default")
      assert.equal(player.getEffectiveStateMode("c-gauge"), "state-danger")
      const gaugeDocLayer = cap.latestDoc()?.activeBoard?.layers.find((l) => l.id === "c-gauge")
      assert.equal(gaugeDocLayer?.style?.panelBackground?.r, 124)
      const probeDocLayer = cap.latestDoc()?.activeBoard?.layers.find((l) => l.id === "c-probe-chart")
      assert.equal(probeDocLayer?.style?.panelBackground?.a ?? 0, 0)
    } finally {
      player.dispose()
    }
  })
})

test("M5 19: chartClickObject ('component' vs 'element') isolates container clicks, allItems, cancelTrigger, and zero double-toggle", async () => {
  const chartLayer = makeChartLayer(
    "chart-click-obj",
    "barGrouped",
    [
      { name: "East", value: 100 },
      { name: "West", value: 200 },
    ],
    {},
    {},
    [
      {
        id: "r-comp",
        enabled: true,
        trigger: "click",
        chartClickObject: "component",
        action: "toggle-layer",
        target: "txt-comp",
        delayMs: 0,
      },
      {
        id: "r-elem",
        enabled: true,
        trigger: "click",
        chartClickObject: "element",
        allItems: "East",
        cancelTrigger: true,
        action: "toggle-layer",
        target: "txt-elem",
        delayMs: 0,
      },
    ],
  )
  const txtComp = makeTextLayer("txt-comp", "Comp")
  txtComp.hidden = false
  const txtElem = makeTextLayer("txt-elem", "Elem")
  txtElem.hidden = false

  await withDomAndTwinHost(async (cap) => {
    const player = mountPublishedProject(makeCanvasStub(), {
      name: "ChartClickObjectTest",
      boards: [{ id: "b1", name: "B1", scene: { view: "board", cuboids: [chartLayer, txtComp, txtElem] } }],
    })
    try {
      const hiddenOf = (id: string) => cap.latestDoc()?.activeBoard?.layers.find((l) => l.id === id)?.hidden

      // 1. Click empty chart padding (layer-click only): component rule fires ONCE, element rule does NOT fire
      cap.emitRaw(buildWidgetInteractionBytes("chart-click-obj", "layer-click"))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(hiddenOf("txt-comp"), true, "component rule fires on empty chart click")
      assert.equal(hiddenOf("txt-elem"), false, "element rule must not fire on empty chart click")

      // 2. Click non-matching bar "West" (layer-click + chartElementClicked): component rule toggles ONCE, element rule does NOT fire
      cap.emitRaw(buildWidgetInteractionBytes("chart-click-obj", "layer-click"))
      cap.emitRaw(buildElementClickBytes("chart-click-obj", "West", 0, 1, 200))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(hiddenOf("txt-comp"), false, "component rule must toggle ONCE (no double-toggle) on bar click")
      assert.equal(hiddenOf("txt-elem"), false, "element rule must respect allItems='East' and ignore 'West'")

      // 3. Click matching bar "East" (layer-click + chartElementClicked): BOTH component and element rules fire ONCE
      cap.emitRaw(buildWidgetInteractionBytes("chart-click-obj", "layer-click"))
      cap.emitRaw(buildElementClickBytes("chart-click-obj", "East", 0, 0, 100))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(hiddenOf("txt-comp"), true, "component rule toggles ONCE on East click")
      assert.equal(hiddenOf("txt-elem"), true, "element rule fires on East click despite clickHandledInBatch")

      // 4. Click matching bar "East" again (cancel): BOTH component rule and element cancelTrigger fire ONCE
      cap.emitRaw(buildWidgetInteractionBytes("chart-click-obj", "layer-click"))
      cap.emitRaw(buildElementClickBytes("chart-click-obj", "East", 0, 0, 100))
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(hiddenOf("txt-comp"), false, "component rule toggles ONCE on second East click")
      assert.equal(hiddenOf("txt-elem"), false, "element rule fires on cancel via cancelTrigger=true")
    } finally {
      player.dispose()
    }
  })
})
