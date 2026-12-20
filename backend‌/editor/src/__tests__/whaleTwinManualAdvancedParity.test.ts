import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Builder, ByteBuffer } from "flatbuffers"

import { mountPublishedProject } from "@/charts/publishedBoard"
import {
  mergeScopedTwinExtensions,
  scopeTwinExtensionsForTarget,
} from "@/components/InspectorPanel"
import {
  Paths,
  applyTwinExtensionHook,
  createShanhaibiBoardScriptRegistry,
  createShanhaibiFileHandle,
  extractExtensionCustomPropertyDefs,
  parseTwinExtensionSettingsJson,
} from "@/lib/cesiumCompatBridge"
import { LuaExtensionBridge, wrapLuaWorkerHostDispatch } from "@/lib/luaExtensionBridge"
import { LUA_INTERNAL_RPC_EVENT } from "@/lib/luaScriptHost"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import type { LuaScriptCommand } from "@/lib/luaScriptWire"
import type { EditableLayer, InteractionRule } from "@/lib/editorTypes"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import { CanvasEventSnapshot, EventKind } from "@/lib/generated/canvas-event/canvas_event"
import {
  evaluateLight3dPolicy,
  formatLight3dViewpoint,
  matchLight3dSnapshotIndexForPreset,
  parseLight3dViewpoint,
  resolveActiveLight3dSnapshot,
  syncCamerasFast3dSnapshotForPreset,
  type RuntimeCapabilityReport,
} from "@/lib/gpuCapabilities"
import {
  LayerInteractions,
  PLAYABLE_LAYER_ACTIONS,
  TWIN_3D_FX_ACTIONS,
  applyTwin3dFxActionToBoardScene,
  isTwin3dFxAction,
} from "@/lib/layerInteractions"
import type { Scene } from "@/lib/projects"
import { TwinCanvasHost } from "@/lib/twinRenderer"
import type { TwinCameraDef, TwinSceneDocumentFields, TwinSceneNode } from "@/lib/twinSceneTypes"

function buildElementClickBytes(
  layerId: string,
  category: string,
  seriesIndex = 0,
  dataIndex = 0,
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
  const ev = CanvasEventSnapshot.endCanvasEventSnapshot(builder)
  CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(builder, ev)
  return builder.asUint8Array()
}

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

async function withDomAndTwinHost<T>(
  fn: (capture: {
    readonly host: TwinCanvasHost
    snapshots: Uint8Array[]
    flyCalls: Array<{ cameraId: string; presetId: string; durationSec: number }>
    selected3d: Array<{ slotId: string; ids: string[] }>
    latestDoc(): ReturnType<CanvasDocumentSnapshot["unpack"]> | null
    emitRaw(bytes: Uint8Array): void
  }) => Promise<T> | T,
): Promise<T> {
  const prevDocument = (globalThis as { document?: unknown }).document
  const prevWindow = (globalThis as { window?: unknown }).window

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

  ;(globalThis as { document?: unknown }).document = {
    createElement: stubEl,
    documentElement: stubEl(),
    fullscreenElement: null,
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
    location: { origin: "http://localhost:3000", assign() {} },
    open() {},
  }

  const hostProto = TwinCanvasHost.prototype as unknown as {
    init: (initialInput: unknown, publishedWire?: unknown) => Promise<void>
    flyToCameraPreset: (cameraId: string, presetId: string, durationSec: number) => void
    select3dNodes: (slotId: string, ids: readonly string[]) => void
  }
  const origInit = hostProto.init
  const origFly = hostProto.flyToCameraPreset
  const origSelect3d = hostProto.select3dNodes

  const snapshots: Uint8Array[] = []
  const flyCalls: Array<{ cameraId: string; presetId: string; durationSec: number }> = []
  const selected3d: Array<{ slotId: string; ids: string[] }> = []
  let capturedHost: TwinCanvasHost | undefined
  const recordHost = (h: TwinCanvasHost) => {
    capturedHost = h
  }

  hostProto.init = async function (this: TwinCanvasHost, initialInput: unknown) {
    recordHost(this)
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
      trigger_board_transition() {},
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
  hostProto.flyToCameraPreset = function (cameraId: string, presetId: string, durationSec: number) {
    flyCalls.push({ cameraId, presetId, durationSec })
  }
  hostProto.select3dNodes = function (slotId: string, ids: readonly string[]) {
    selected3d.push({ slotId, ids: [...ids] })
  }

  const capture = {
    get host() {
      if (!capturedHost) throw new Error("TwinCanvasHost not initialized")
      return capturedHost
    },
    snapshots,
    flyCalls,
    selected3d,
    latestDoc() {
      const last = snapshots.at(-1)
      if (!last) return null
      return CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(last)).unpack()
    },
    emitRaw(bytes: Uint8Array) {
      ;(this.host as unknown as { handleRawEvent: (b: Uint8Array) => void }).handleRawEvent(bytes)
    },
  }

  try {
    return await fn(capture)
  } finally {
    hostProto.init = origInit
    hostProto.flyToCameraPreset = origFly
    hostProto.select3dNodes = origSelect3d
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

describe("山海鲸《鲸孪生》官方手册子章节进阶能力 1:1 对齐校验", () => {
  it("1. 轻3D (Light-3D / fast3d) 多视角快照编码解析、预设联动匹配与五种降级策略", () => {
    const formatted = formatLight3dViewpoint({
      position: [15.1234, 42.5, -28.9],
      target: [0, 1.25, -2],
      fov: 46.5,
    })
    const parsedFormatted = parseLight3dViewpoint(formatted)
    assert.deepEqual(parsedFormatted, {
      position: [15.123, 42.5, -28.9],
      target: [0, 1.25, -2],
      fov: 46.5,
    })

    const parsedPipe = parseLight3dViewpoint("15.123,42.5,-28.9|0,1.25,-2|46.5")
    assert.deepEqual(parsedPipe, {
      position: [15.123, 42.5, -28.9],
      target: [0, 1.25, -2],
      fov: 46.5,
    })

    const parsedJson = parseLight3dViewpoint(
      JSON.stringify({ position: [120, 95, 80], target: [10, 0, -5], fov: 40 }),
    )
    assert.deepEqual(parsedJson, {
      position: [120, 95, 80],
      target: [10, 0, -5],
      fov: 40,
    })
    assert.equal(parseLight3dViewpoint("5,5,5|5,5,5|45"), null)

    const cam: TwinCameraDef = {
      id: "cam-main",
      name: "主鸟瞰相机",
      kind: "arcRotate",
      pose: { position: [0, 30, 50], target: [0, 0, 0] },
      fov: 45,
      near: 0.1,
      far: 5000,
      fast3dIndex: 0,
      fast3dSnapshots: [
        {
          name: "正门全景",
          images: ["/snap/front.webp"],
          viewpoint: "0,30,50|0,0,0|45",
        },
        {
          name: "楼顶俯视",
          images: ["/snap/roof.webp"],
          viewpoint: "60,110,75|5,10,0|38",
        },
      ],
      presets: [
        {
          id: "preset-front",
          name: "正门全景",
          position: [0, 30, 50],
          target: [0, 0, 0],
          durationSec: 1,
        },
        {
          id: "preset-roof-near",
          name: "高空视角",
          position: [60.3, 110.1, 74.9],
          target: [5.1, 10, 0],
          durationSec: 1.2,
        },
      ],
    }

    assert.equal(matchLight3dSnapshotIndexForPreset(cam, "preset-front"), 0)
    assert.equal(matchLight3dSnapshotIndexForPreset(cam, "preset-roof-near"), 1)

    const syncedCams = syncCamerasFast3dSnapshotForPreset([cam], "cam-main", "preset-roof-near")
    assert.ok(syncedCams)
    assert.equal(syncedCams[0]?.fast3dIndex, 1)
    assert.equal(syncedCams[0]?.light3dPrerenderUrl, "/snap/roof.webp")

    const activeSnap = resolveActiveLight3dSnapshot(syncedCams[0])
    assert.ok(activeSnap)
    assert.equal(activeSnap.imageUrl, "/snap/roof.webp")
    assert.equal(activeSnap.index, 1)
    assert.deepEqual(activeSnap.viewpoint?.position, [60, 110, 75])

    // 5 Light-3D modes: off, on, mobileOnly (excluding companion app), promptBeforeLoad, autoByPerformance
    const makeProbe = (
      gpuScore: number,
      isMobileBrowser: boolean,
      isCompanionApp = false,
    ): RuntimeCapabilityReport => ({
      webgpuAvailable: true,
      webgl2Available: true,
      canRender3d: true,
      hardwareAccelerated: true,
      isSoftwareRasterizer: false,
      rendererName: "Apple M3",
      vendorName: "Apple",
      cpuCores: 8,
      deviceMemoryGb: 16,
      gpuScore,
      gpuTier: gpuScore >= 70 ? "discrete-high" : "low",
      platform: {
        osKind: isMobileBrowser ? "android" : "macos",
        browserStatus: "supported",
        isMobileBrowser,
        isCompanionApp,
        unsupportedMobileEditorControl: false,
      },
      warnings: [],
    })
    const highGpu = makeProbe(90, false)
    const lowGpu = makeProbe(35, false)
    const mobileBrowserGpu = makeProbe(80, true, false)
    const companionAppGpu = makeProbe(80, true, true)

    assert.equal(evaluateLight3dPolicy({ mode: "off" }, lowGpu).active, false)
    assert.equal(evaluateLight3dPolicy({ mode: "on" }, highGpu).active, true)
    assert.equal(evaluateLight3dPolicy({ mode: "mobileOnly" }, mobileBrowserGpu).active, true)
    assert.equal(evaluateLight3dPolicy({ mode: "mobileOnly" }, companionAppGpu).active, false)
    const promptDefault = evaluateLight3dPolicy({ mode: "promptBeforeLoad" }, highGpu)
    assert.equal(promptDefault.promptRequired, true)
    const promptChosen = evaluateLight3dPolicy({ mode: "promptBeforeLoad" }, highGpu, true)
    assert.equal(promptChosen.promptRequired, false)
    assert.equal(promptChosen.active, true)
    assert.equal(evaluateLight3dPolicy({ mode: "autoByPerformance" }, lowGpu).active, true)
    assert.equal(evaluateLight3dPolicy({ mode: "autoByPerformance" }, highGpu).active, false)
  })

  it("2. 2D 控件与 3D 相机、弹窗及全部 9 项 3D 动画/粒子/物理动作跨层联动", async () => {
    assert.equal(TWIN_3D_FX_ACTIONS.length, 9)
    for (const act of TWIN_3D_FX_ACTIONS) {
      assert.ok(isTwin3dFxAction(act))
      assert.ok(
        (PLAYABLE_LAYER_ACTIONS as readonly string[]).includes(act),
        `${act} must be playable`,
      )
    }
    assert.ok((PLAYABLE_LAYER_ACTIONS as readonly string[]).includes("camera-preset-flyto"))
    assert.ok((PLAYABLE_LAYER_ACTIONS as readonly string[]).includes("focus-object-view"))

    const baseNodes: TwinSceneNode[] = [
      { id: "layer-anim-1", name: "1号楼分层", kind: "layerAnimation", props: { enable: false } },
      { id: "boom-anim-1", name: "设备爆炸", kind: "explodeAnimation", props: { enable: false } },
      { id: "gltf-1", name: "巡检机器人", kind: "gltfModel", props: {} },
      { id: "particle-1", name: "喷泉粒子", kind: "particleSystem", props: {} },
      { id: "rigid-1", name: "刚体箱子", kind: "primitive", props: { physicsEnabled: true } },
    ]
    const whaleSlotLayer: EditableLayer = {
      id: "whale-slot-1",
      name: "主鲸孪生",
      center: [0, 0, 0],
      size: [800, 1, 450],
      color: [1, 1, 1],
      twinScene: {
        cuboids: [],
        nodes: baseNodes,
      },
    }
    const boardScene: Scene = {
      view: "board",
      cuboids: [whaleSlotLayer as unknown as NonNullable<Scene["cuboids"]>[number]],
    }

    const cases: Array<{
      action: (typeof TWIN_3D_FX_ACTIONS)[number]
      target: string
      payload?: string
      verify: (nodes: TwinSceneNode[]) => void
    }> = [
      {
        action: "enable-layer-animation",
        target: "whale-slot-1::layer-anim-1",
        verify: (nodes) => {
          const n = nodes.find((x) => x.id === "layer-anim-1")!
          assert.equal(n.props?.enable, true)
          assert.equal(n.props?.fxTriggerAction, "enable-layer-animation")
        },
      },
      {
        action: "recover-layer-animation",
        target: "whale-slot-1::layer-anim-1",
        verify: (nodes) => {
          const n = nodes.find((x) => x.id === "layer-anim-1")!
          assert.equal(n.props?.enable, true)
          assert.equal(n.props?.fxTriggerAction, "recover-layer-animation")
        },
      },
      {
        action: "disable-layer-animation",
        target: "whale-slot-1::layer-anim-1",
        verify: (nodes) => {
          const n = nodes.find((x) => x.id === "layer-anim-1")!
          assert.equal(n.props?.enable, false)
        },
      },
      {
        action: "enable-boom-animation",
        target: "whale-slot-1::boom-anim-1",
        verify: (nodes) => {
          const n = nodes.find((x) => x.id === "boom-anim-1")!
          assert.equal(n.props?.enable, true)
          assert.equal(n.props?.fxTriggerAction, "enable-boom-animation")
        },
      },
      {
        action: "disable-boom-animation",
        target: "whale-slot-1::boom-anim-1",
        verify: (nodes) => {
          const n = nodes.find((x) => x.id === "boom-anim-1")!
          assert.equal(n.props?.enable, false)
          assert.equal(n.props?.fxTriggerAction, "disable-boom-animation")
        },
      },
      {
        action: "animation-play",
        target: "whale-slot-1::gltf-1",
        payload: JSON.stringify({ mode: "play", clip: "Walk", loop: true, speed: 1.5 }),
        verify: (nodes) => {
          const n = nodes.find((x) => x.id === "gltf-1")!
          assert.equal(n.props?.autoPlay, true)
          assert.equal(n.props?.clipName, "Walk")
          assert.equal(n.props?.speed, 1.5)
        },
      },
      {
        action: "animation-go-frame",
        target: "whale-slot-1::gltf-1",
        payload: "48",
        verify: (nodes) => {
          const n = nodes.find((x) => x.id === "gltf-1")!
          assert.equal(n.props?.goFrame, 48)
          assert.equal(n.props?.seekFrame, 48)
        },
      },
      {
        action: "reset-particle",
        target: "whale-slot-1::particle-1",
        verify: (nodes) => {
          const n = nodes.find((x) => x.id === "particle-1")!
          assert.equal(typeof n.props?.particleResetRevision, "number")
          assert.ok((n.props?.particleResetRevision as number) >= 1)
        },
      },
      {
        action: "reset-physics",
        target: "whale-slot-1::rigid-1",
        verify: (nodes) => {
          const n = nodes.find((x) => x.id === "rigid-1")!
          assert.equal(typeof n.props?.physicsResetRevision, "number")
          assert.ok((n.props?.physicsResetRevision as number) >= 1)
        },
      },
    ]

    let curScene = boardScene
    for (const c of cases) {
      const res = applyTwin3dFxActionToBoardScene(curScene, c.action, {
        target: c.target,
        ...(c.payload !== undefined ? { actionPayload: c.payload } : {}),
      })
      assert.equal(res.changed, true, `expected ${c.action} to mutate scene`)
      assert.equal(res.slotId, "whale-slot-1")
      curScene = res.scene
      const updatedWhale = (curScene.cuboids![0] as unknown as EditableLayer).twinScene!
      c.verify(updatedWhale.nodes ?? [])
    }

    // Verify LayerInteractions pure engine also emits twin3dFx + twinNodes patches
    const li = new LayerInteractions()
    const btn2d: EditableLayer = {
      id: "btn-2d",
      name: "爆炸按钮",
      center: [0, 0, 0],
      size: [120, 1, 40],
      color: [1, 1, 1],
    }
    const testRule: InteractionRule = {
      id: "r-boom",
      enabled: true,
      trigger: "click",
      action: "enable-boom-animation",
      target: "whale-slot-1::boom-anim-1",
      order: "parallel",
      delayMs: 0,
    }
    const baseDoc = {
      mode: "preview" as const,
      activeRole: "board" as const,
      activeBoard: {
        id: "b-fx",
        name: "FX看板",
        scene: {
          view: "board" as const,
          cuboids: [btn2d, whaleSlotLayer] as unknown as Scene["cuboids"],
        },
        settings: {
          widthPx: 1920,
          heightPx: 1080,
          displayMode: "contain" as const,
          backgroundColor: "#0b1120",
        },
      },
      foreboard: null,
      backboard: null,
      selectedIds: [],
      showGrid: false,
      showRulers: false,
      zoom: "fit" as const,
    }
    const runOut = li.run(baseDoc as unknown as Parameters<LayerInteractions["run"]>[0], "btn-2d", "click", testRule)
    assert.equal(runOut.changed, true)
    assert.ok(
      runOut.effects.some(
        (e) => e.type === "twin3dFx" && e.action === "enable-boom-animation",
      ),
    )
    const appliedDoc = li.apply(baseDoc as unknown as Parameters<LayerInteractions["apply"]>[0])
    const patchedWhale = (appliedDoc.activeBoard.scene.cuboids ?? []).find(
      (l) => l.id === "whale-slot-1",
    ) as EditableLayer | undefined
    assert.equal(
      patchedWhale?.twinScene?.nodes?.find((n: TwinSceneNode) => n.id === "boom-anim-1")?.props
        ?.enable,
      true,
    )

    // End-to-end mountPublishedProject: 2D chart click triggers switch-camera (syncing fast3dIndex) + enable-boom-animation
    await withDomAndTwinHost(async (cap) => {
      const triggerChart: EditableLayer = {
        id: "chart-trigger",
        name: "联动柱图",
        center: [0, 0, 0],
        size: [300, 1, 200],
        color: [0.2, 0.6, 0.9],
        category: "chart",
        chart: {
          kind: "bar",
          data: { rows: [{ name: "设备A", value: 88 }], chart: {} },
        },
        interactions: [
          {
            id: "r-cam",
            enabled: true,
            trigger: "click",
            action: "switch-camera",
            target: "cam-1::p-2",
            actionPayload: JSON.stringify({ durationSec: 0.6 }),
            delayMs: 0,
          },
          {
            id: "r-fx",
            enabled: true,
            trigger: "click",
            action: "enable-boom-animation",
            target: "whale-slot-1::boom-anim-1",
            delayMs: 0,
          },
        ] as InteractionRule[],
      }
      const whaleLayer: EditableLayer = {
        id: "whale-slot-1",
        name: "园区鲸孪生",
        center: [400, 0, 0],
        size: [800, 1, 500],
        color: [1, 1, 1],
        presetId: "whaletwin-empty-scene",
        twinScene: {
          cuboids: [],
          nodes: baseNodes,
          cameras: [
            {
              id: "cam-1",
              name: "主相机",
              kind: "arcRotate",
              pose: { position: [0, 20, 40], target: [0, 0, 0] },
              fov: 45,
              near: 0.1,
              far: 2000,
              fast3dIndex: 0,
              fast3dSnapshots: [
                { name: "视角1", images: ["/s1.webp"], viewpoint: "0,20,40|0,0,0|45" },
                { name: "视角2", images: ["/s2.webp"], viewpoint: "50,60,50|0,0,0|45" },
              ],
              presets: [
                { id: "p-1", name: "视角1", position: [0, 20, 40], target: [0, 0, 0], durationSec: 1 },
                { id: "p-2", name: "视角2", position: [50, 60, 50], target: [0, 0, 0], durationSec: 1 },
              ],
            },
          ],
        },
      }

      const player = mountPublishedProject(makeCanvasStub(), {
        name: "2DTo3DLinkageTest",
        boards: [
          {
            id: "b-main",
            name: "主看板",
            scene: {
              view: "board",
              cuboids: [triggerChart, whaleLayer] as unknown as Scene["cuboids"],
            },
          },
        ],
      })
      try {
        cap.emitRaw(buildElementClickBytes("chart-trigger", "设备A", 0, 0))
        assert.equal(cap.flyCalls.length, 1)
        assert.deepEqual(cap.flyCalls[0], {
          cameraId: "cam-1",
          presetId: "p-2",
          durationSec: 0.6,
        })
      } finally {
        player.dispose()
      }
    })
  })

  it("3. 鲸孪生二开脚本 API (Extension / Element / Project / 13 类自定义属性描述符与自动面板)", async () => {
    const sampleExtCode = `
local BuildingController = {
  targetChart = Element.empty({ label = "联动图表" }),
  watchGroup = ElementArray.empty({ label = "监控组" }),
  speed = Decimal.default(2.5, { label = "旋转速度", min = 0, max = 10, step = 0.5 }),
  offset = Vector.default({ 1, 2, 3 }, { label = "偏移向量" }),
  mode = Select.default("auto", {
    label = "运行模式",
    options = { { label = "自动", value = "auto" }, { label = "手动", value = "manual" } },
  }),
  tint = Color.default("#22d3ee", { label = "高亮颜色" }),
  notes = Paragraph.default("默认备注", { label = "说明" }),
  labelFont = Font.default({ label = "字体" }),
  configFile = File.default("", { label = "配置文件", accept = ".json" }),
  metricField = Field.default({ label = "指标列", column = "value" }),
  autoStart = true,
  maxRetries = 3,
  tag = "zone-a",
}
return BuildingController
`
    const defs = extractExtensionCustomPropertyDefs(sampleExtCode)
    const kindsByName = Object.fromEntries(defs.map((d) => [d.name, d.kind]))
    assert.deepEqual(kindsByName, {
      targetChart: "element",
      watchGroup: "elementArray",
      speed: "decimal",
      offset: "vector",
      mode: "select",
      tint: "color",
      notes: "paragraph",
      labelFont: "font",
      configFile: "file",
      metricField: "field",
      autoStart: "boolean",
      maxRetries: "number",
      tag: "string",
    })
    assert.equal(defs.find((d) => d.name === "targetChart")?.label, "联动图表")
    assert.equal(defs.find((d) => d.name === "speed")?.min, 0)
    assert.equal(defs.find((d) => d.name === "speed")?.max, 10)
    assert.equal(defs.find((d) => d.name === "mode")?.options?.length, 2)

    // Pragma roundtrip for 3D TwinExtensionScript settingsJson
    const appliedExt = applyTwinExtensionHook(
      {
        id: "ext-0",
        name: "直接钩子编码",
        code: "local A = {}\nreturn A",
        settingsJson: '{"speed":4}',
      },
      "mounted",
    )
    assert.equal(parseTwinExtensionSettingsJson(appliedExt), '{"speed":4}')

    const merged3dExts = mergeScopedTwinExtensions([], "node-pump-1", [
      {
        id: "ext-1",
        name: "水泵控制",
        hook: "mounted",
        enabled: true,
        code: sampleExtCode,
        settingsJson: JSON.stringify({ targetChart: "chart-kpi", speed: 6.5 }),
      },
    ])
    assert.equal(merged3dExts.length, 1)
    assert.equal(
      parseTwinExtensionSettingsJson(merged3dExts[0]!),
      '{"targetChart":"chart-kpi","speed":6.5}',
    )
    const scopedBack = scopeTwinExtensionsForTarget(merged3dExts, "node-pump-1")
    assert.equal(scopedBack.length, 1)
    assert.equal(scopedBack[0]?.settingsJson, '{"targetChart":"chart-kpi","speed":6.5}')

    // Paths.equals & File data-URI handle
    assert.equal(Paths.equals(["series", 0, "name"], "series.0.name"), true)
    assert.equal(Paths.equals(["worldOrigin"], ["origin"]), false)
    const jsonDataUri = `data:application/json;base64,${Buffer.from('{"threshold":95}').toString("base64")}`
    const fileHandle = createShanhaibiFileHandle(jsonDataUri)
    assert.deepEqual(await fileHandle.readAsJson<{ threshold: number }>(), { threshold: 95 })
    assert.equal(await fileHandle.readAsText(), '{"threshold":95}')

    // Full Board Script Registry: Project, Element (2D + 3D), parent/children, clone/remove, readData formats
    const projectVars: Record<string, string> = { region: "滨江区" }
    let standaloneTwin: TwinSceneDocumentFields = {
      sceneSettings: {
        worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
        dayNight: { mode: "manual", hour: 14.0 },
      },
      nodes: [
        {
          id: "grp-floor-1",
          name: "一层设备组",
          kind: "transformGroup",
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          visible: true,
        },
        {
          id: "pump-01",
          name: "主循环泵",
          parentId: "grp-floor-1",
          kind: "gltfModel",
          position: [10, 0, -4],
          rotationDeg: [0, 45, 0],
          scale: [1, 1, 1],
          visible: true,
          props: { rpm: 1450 },
        },
      ],
    }
    const layers: EditableLayer[] = [
      {
        id: "chart-energy",
        name: "能耗统计图",
        center: [0, 0, 0],
        size: [320, 1, 200],
        color: [0.1, 0.5, 0.9],
        chart: {
          kind: "bar",
          data: {
            rows: [
              { month: "1月", kwh: 120 },
              { month: "2月", kwh: 150 },
            ],
            chart: { title: { text: "初始标题" } },
          },
        },
      },
    ]
    const emittedEvents: Array<{ name: string; payload: unknown }> = []
    const clicked3dNodes: Array<{ slotId: string; nodeId: string }> = []
    const mountedByKey = new Map<string, unknown[]>()

    const registry = createShanhaibiBoardScriptRegistry({
      getProjectName: () => "智慧园区孪生工程",
      getProjectVariable: (k) => projectVars[k] ?? "",
      setProjectVariable: (k, v) => {
        projectVars[k] = v
      },
      listLayers: () => layers,
      getStandaloneTwinScene: () => standaloneTwin,
      updateTwinScene: (_slotId, updater) => {
        standaloneTwin = { ...standaloneTwin, ...updater(standaloneTwin) }
      },
      readLayerOption: (layerId, path) => {
        const l = layers.find((x) => x.id === layerId)
        const opt = (l?.chart?.data.chart as Record<string, unknown> | undefined) ?? {}
        if (!path) return structuredClone(opt)
        const segs = Array.isArray(path) ? path.map(String) : String(path).split(".")
        let cur: unknown = opt
        for (const s of segs) {
          cur = (cur as Record<string, unknown> | undefined)?.[s]
        }
        return cur
      },
      writeLayerOption: (layerId, pathOrPatch, value) => {
        const l = layers.find((x) => x.id === layerId)
        if (!l?.chart) return
        const chartObj = (l.chart.data.chart as Record<string, unknown>) ?? {}
        if (typeof pathOrPatch === "string" || Array.isArray(pathOrPatch)) {
          const segs = Array.isArray(pathOrPatch)
            ? pathOrPatch.map(String)
            : pathOrPatch.split(".")
          let cur = chartObj
          for (let i = 0; i < segs.length - 1; i += 1) {
            const k = segs[i]!
            if (!cur[k] || typeof cur[k] !== "object") cur[k] = {}
            cur = cur[k] as Record<string, unknown>
          }
          cur[segs[segs.length - 1]!] = value
        }
      },
      readLayerRows: (layerId) => {
        const l = layers.find((x) => x.id === layerId)
        return ((l?.chart?.data as { rows?: Record<string, unknown>[] } | undefined)?.rows ?? [])
      },
      getMountedInstanceForLayer: () => null,
      getExtensionInstancesForTarget: (k) => mountedByKey.get(k) ?? [],
      onApplySelection: () => {},
      onWithdrawSelection: () => {},
      onEmitCustomEvent: (name, payload) => {
        emittedEvents.push({ name, payload })
      },
      onTrigger3dNodeClick: (slotId, nodeId) => {
        clicked3dNodes.push({ slotId, nodeId })
      },
    })

    // Project API
    assert.equal(registry.project.name, "智慧园区孪生工程")
    assert.equal(registry.project.getVariable("region"), "滨江区")
    registry.project.setVariable("alarmLevel", "P1")
    assert.equal(registry.project.getVariable("alarmLevel"), "P1")

    // 3D Scene worldOrigin & daytime option access (`原点经纬度调整`)
    const sceneElem = registry.getElementForLayer("__scene__")
    assert.deepEqual(sceneElem.getOption(["worldOrigin"]), {
      adaptive: false,
      lon: 120.15,
      lat: 30.28,
      alt: 0,
    })
    let originOptionChanged = 0
    sceneElem.addEventListener("option-changed", (ev) => {
      const paths = (ev as { paths?: string[] }).paths
      if (Paths.equals(paths, ["worldOrigin"])) originOptionChanged += 1
    })
    sceneElem.setOption(["worldOrigin"], [121.47, 31.23])
    assert.equal(standaloneTwin.sceneSettings?.worldOrigin?.lon, 121.47)
    assert.equal(standaloneTwin.sceneSettings?.worldOrigin?.lat, 31.23)
    assert.equal(originOptionChanged, 1)

    // 3D Element parent/children traversal (`获取元素父子节点`) + clone & safe remove (`3D元素的复制和删除`)
    const sceneChildren = sceneElem.getChildren()
    assert.equal(sceneChildren.length, 1)
    assert.equal(sceneChildren[0]?.name, "一层设备组")
    const pumpElem = sceneChildren[0]!.getChildren()[0]!
    assert.equal(pumpElem.name, "主循环泵")
    assert.equal(pumpElem.getParent().name, "一层设备组")

    // Authored (non-cloned) 3D node cannot be deleted by script `remove()`
    pumpElem.remove()
    assert.equal(standaloneTwin.nodes?.length, 2)

    // Dynamic `await pumpElem.clone("备用循环泵")` creates a removable clone
    const clonedPump = await pumpElem.clone("备用循环泵")
    assert.equal(clonedPump.isEmpty(), false)
    assert.equal(clonedPump.name, "备用循环泵")
    assert.equal(standaloneTwin.nodes?.length, 3)
    clonedPump.setOption(["position"], [18, 0, -4])
    assert.deepEqual(clonedPump.getOption(["position"]), [18, 0, -4])

    // Emitting "click" on a 3D node element selects/triggers 3D node click
    clonedPump.emit("click")
    assert.equal(clicked3dNodes.length, 1)
    assert.equal(clicked3dNodes[0]?.nodeId, clonedPump.id)

    clonedPump.remove()
    assert.equal(standaloneTwin.nodes?.length, 2)

    // 2D Chart Element readData / readDataAsync across "row", "column", "object" + callbackOnDataChanged
    const chartElem = registry.getElementForLayer("chart-energy")
    assert.deepEqual(await chartElem.readDataAsync(undefined, { dataFormat: "row" }), [
      ["1月", 120],
      ["2月", 150],
    ])
    assert.deepEqual(await chartElem.readDataAsync(undefined, { dataFormat: "column" }), [
      ["1月", "2月"],
      [120, 150],
    ])
    assert.deepEqual(await chartElem.readDataAsync(["kwh"], { dataFormat: "object" }), [
      { kwh: 120 },
      { kwh: 150 },
    ])
    let dataChangedCount = 0
    chartElem.readData(
      () => {
        dataChangedCount += 1
      },
      { dataFormat: "object", callbackOnDataChanged: true },
    )
    assert.equal(dataChangedCount, 1)
    registry.broadcastDataChanged("chart-energy")
    assert.equal(dataChangedCount, 2)

    // Lua 5.4 Extension lifecycle, custom property hydration, enabled toggle & on_property_changed
    const luaScript = `
local PumpSyncExt = {
  linkedChart = Element.empty({ label = "关联图表" }),
  rpmLimit = Decimal.default(1500, { label = "转速阈值" }),
}
function PumpSyncExt:created()
  self.project:set_variable("hookOrder", "created")
end
function PumpSyncExt:on_enable()
  self.project:set_variable("enabledState", "on")
end
function PumpSyncExt:on_disable()
  self.project:set_variable("enabledState", "off")
end
function PumpSyncExt:mounted()
  self.project:set_variable("hookOrder", (self.project:get_variable("hookOrder") or "") .. "->mounted")
  if not self.linkedChart:is_empty() then
    self.linkedChart:set_option({ "title", "text" }, "转速上限:" .. tostring(self.rpmLimit))
  end
end
function PumpSyncExt:ready()
  self.project:set_variable("hookOrder", (self.project:get_variable("hookOrder") or "") .. "->ready")
end
function PumpSyncExt:update(dt)
  self.project:set_variable("lastDt", tostring(dt))
end
function PumpSyncExt:on_property_changed(prop)
  self.project:set_variable("changedProp", prop)
  self.project:set_variable("changedRpm", tostring(self.rpmLimit))
end
function PumpSyncExt:destroy()
  self.project:set_variable("hookOrder", (self.project:get_variable("hookOrder") or "") .. "->destroy")
end
return PumpSyncExt
`.trim()

    const engine = await LuaScriptSandboxEngine.create()
    try {
      let bridge: LuaExtensionBridge
      const pendingEvents: Array<{ targetNodeId?: string; eventName: string; payloadJson: string }> = []
      let draining = false
      const drainCmds = (cmds: LuaScriptCommand[]) => {
        for (const cmd of cmds) {
          if (cmd.kind === "emitEvent" && cmd.eventName === LUA_INTERNAL_RPC_EVENT) {
            bridge.handleRpc({
              scriptId: cmd.scriptId,
              targetNodeId: cmd.targetNodeId ?? "",
              payloadJson: cmd.payloadJson,
            })
          }
        }
      }
      bridge = new LuaExtensionBridge(
        wrapLuaWorkerHostDispatch({
          dispatchEvent(ev) {
            pendingEvents.push({
              ...(ev.targetNodeId !== undefined ? { targetNodeId: ev.targetNodeId } : {}),
              eventName: ev.eventName,
              payloadJson: ev.payloadJson ?? "{}",
            })
            if (draining) return
            draining = true
            try {
              while (pendingEvents.length > 0) {
                drainCmds(engine.handleInput({ kind: "dispatchEvent", event: pendingEvents.shift()! }))
              }
            } finally {
              draining = false
            }
          },
        }),
        {
          getProjectSnapshot: () => ({
            id: "b1",
            name: "TwinProj",
            title: "TwinProj",
            currentBoardId: "b1",
            variables: { ...projectVars },
          }),
          getSceneNodesSnapshot: () => ({
            "pump-01": { id: "pump-01", key: "pump-01", name: "Pump", type: "node3d", visible: true, childIds: [], options: {} },
            "chart-energy": {
              id: "chart-energy",
              key: "chart-energy",
              name: "能耗图表",
              type: "chart",
              visible: true,
              childIds: [],
              options: {},
            },
          }),
          readLayerOption: (tid, path) => registry.adapter.readLayerOption(tid, path),
          writeLayerOption: (tid, path, val) => registry.adapter.writeLayerOption(tid, path, val),
          setVariable: (k, v) => {
            projectVars[k] = String(v ?? "")
          },
          applyLinkage: () => {},
          withdrawLinkage: () => {},
          readData: () => [],
        },
      )

      const settingsJson = JSON.stringify({ linkedChart: "chart-energy", rpmLimit: 1800 })
      engine.handleInput({
        kind: "loadScripts",
        scripts: [{ id: "pump-ext", name: "PumpSyncExt", targetNodeId: "pump-01", enabled: true, code: luaScript }],
      })
      bridge.syncAll({
        "pump-ext": {
          scriptId: "pump-ext",
          name: "PumpSyncExt",
          isExtension: true,
          enabled: true,
          elementId: "pump-01",
          layerId: "pump-01",
          settingsJson,
        },
      })
      bridge.startLifecycle(["pump-ext"])
      assert.equal(projectVars.hookOrder, "created->mounted->ready")
      assert.equal(chartElem.getOption(["title", "text"]), "转速上限:1800")

      drainCmds(
        engine.handleInput({
          kind: "tickBatch",
          batch: { tickSeq: 1, dtSec: 0.032, elapsedSec: 0.032, nodes: [], telemetry: [], events: [] },
        }),
      )
      assert.equal(projectVars.lastDt, "0.032")

      // Disabling triggers `on_disable()` and suspends `update(dt)`
      bridge.notifyEnabledChanged("pump-ext", false)
      assert.equal(projectVars.enabledState, "off")
      drainCmds(
        engine.handleInput({
          kind: "tickBatch",
          batch: { tickSeq: 2, dtSec: 0.05, elapsedSec: 0.082, nodes: [], telemetry: [], events: [] },
        }),
      )
      assert.equal(projectVars.lastDt, "0.032")

      bridge.notifyEnabledChanged("pump-ext", true)
      assert.equal(projectVars.enabledState, "on")
      bridge.notifyPropertyChanged("pump-ext", "rpmLimit", 2000)
      assert.equal(projectVars.changedProp, "rpmLimit")
      assert.equal(projectVars.changedRpm, "2000")

      bridge.notifyLifecyclePhase("destroy", "pump-ext")
      assert.equal(projectVars.hookOrder, "created->mounted->ready->destroy")
    } finally {
      engine.close()
    }
  })
})
