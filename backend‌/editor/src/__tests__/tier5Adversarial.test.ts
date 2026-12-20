import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { Builder, ByteBuffer } from "flatbuffers"

import { mountPublishedProject } from "@/charts/publishedBoard"
import { DEFAULT_BOARD_SETTINGS } from "@/lib/editorTypes"
import { KitOptValue, KitSnapshot } from "@/kits/protocol/kit"
import { encodeKitSnapshot } from "@/kits/wire"
import {
  CanvasDocumentSnapshot,
  TwinPropValue,
} from "@/lib/generated/canvas-document/canvas_document"
import {
  CatalogMessageKind,
  CatalogValue,
  CatalogValueKind,
  ProjectCatalogEnvelope,
  ProjectTemplateCatalogMsg,
  ProjectTemplateItem,
  TemplateCategoryKind,
  AssetTemplateItem,
  AssetTemplateListMsg,
  CatalogField,
} from "@/lib/generated/project-catalog/project_catalog"
import * as pubGen from "@/lib/generated/published-project/published_project"
import {
  decodeAssetFolderList,
  decodeAssetTemplateList,
  decodeAssetUpload,
  decodeDtpcErrorMessage,
  decodeProjectDetail,
  decodeProjectList,
  decodeTemplateCatalog,
} from "@/lib/projectCatalogWire"
import { decodePublishedProject } from "@/lib/publishedProject"
import type { LuaScriptWorkerLike, LuaWorkerOutboundMessage } from "@/lib/luaScriptHost"
import { LuaScriptSandboxEngine } from "@/lib/luaScriptSandbox"
import { serializeCanvasDocument, TwinCanvasHost } from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import { ganttTicks } from "@/vendor/data-wind/data/chartDataTransforms"

const repoRoot = path.resolve(import.meta.dirname, "../../../..")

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

function withDomStub<T>(fn: () => T): T {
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
    addEventListener() {},
    removeEventListener() {},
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
    location: { origin: "http://localhost:3000", assign() {} },
    open() {},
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
  const cleanup = () => {
    hostProto.init = origInit
    hostProto.update = origUpdate
    hostProto.dispose = origDispose
    ;(globalThis as { document?: unknown }).document = prevDocument
    ;(globalThis as { window?: unknown }).window = prevWindow
  }
  try {
    const res = fn()
    if (res && typeof (res as { then?: unknown }).then === "function") {
      return (res as unknown as Promise<unknown>).finally(cleanup) as T
    }
    cleanup()
    return res
  } catch (err) {
    cleanup()
    throw err
  }
}

function buildDtpjWithRuntimeRoot(runtimeRootOffset: number, fbb: Builder, validDtcd: Uint8Array): ArrayBuffer {
  const idOff = fbb.createString("p-deep")
  const nameOff = fbb.createString("Deep")
  const bIdOff = fbb.createString("b1")
  const bNameOff = fbb.createString("B1")
  const sceneOff = pubGen.PublishedBoard.createCanvasSnapshotVector(fbb, validDtcd)
  pubGen.PublishedBoard.startPublishedBoard(fbb)
  pubGen.PublishedBoard.addId(fbb, bIdOff)
  pubGen.PublishedBoard.addName(fbb, bNameOff)
  pubGen.PublishedBoard.addCanvasSnapshot(fbb, sceneOff)
  const bOff = pubGen.PublishedBoard.endPublishedBoard(fbb)
  const boardsVec = pubGen.PublishedProject.createBoardsVector(fbb, [bOff])

  const cubKey = fbb.createString("cuboids")
  const emptyItems = pubGen.RuntimeValue.createItemsVector(fbb, [])
  const cubVal = pubGen.RuntimeValue.createRuntimeValue(
    fbb,
    pubGen.RuntimeKind.List,
    false,
    0,
    0,
    emptyItems,
    0,
  )
  pubGen.RuntimeField.startRuntimeField(fbb)
  pubGen.RuntimeField.addName(fbb, cubKey)
  pubGen.RuntimeField.addValue(fbb, cubVal)
  const f1 = pubGen.RuntimeField.endRuntimeField(fbb)

  const extraKey = fbb.createString("extra")
  pubGen.RuntimeField.startRuntimeField(fbb)
  pubGen.RuntimeField.addName(fbb, extraKey)
  pubGen.RuntimeField.addValue(fbb, runtimeRootOffset)
  const f2 = pubGen.RuntimeField.endRuntimeField(fbb)

  const fieldsVec = pubGen.RuntimeValue.createFieldsVector(fbb, [f1, f2])
  const sceneRv = pubGen.RuntimeValue.createRuntimeValue(
    fbb,
    pubGen.RuntimeKind.Fields,
    false,
    0,
    0,
    0,
    fieldsVec,
  )
  const rtVec = pubGen.PublishedProject.createRuntimeVector(fbb, [sceneRv])

  pubGen.PublishedProject.startPublishedProject(fbb)
  pubGen.PublishedProject.addProjectId(fbb, idOff)
  pubGen.PublishedProject.addName(fbb, nameOff)
  pubGen.PublishedProject.addBoards(fbb, boardsVec)
  pubGen.PublishedProject.addRuntime(fbb, rtVec)
  const projOff = pubGen.PublishedProject.endPublishedProject(fbb)
  pubGen.PublishedProject.finishPublishedProjectBuffer(fbb, projOff)
  return fbb.asUint8Array().slice().buffer as ArrayBuffer
}

describe("Tier 5 White-Box Adversarial Regression Suite", () => {
  it("T5-01: 2-element numeric extraProps roundtrips with exact length 2 and FloatList parity", () => {
    const { snapshot } = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "b1",
        name: "B1",
        settings: { ...DEFAULT_BOARD_SETTINGS, displayMode: "original", widthPx: 1920, heightPx: 1080 },
        scene: {
          view: "scene",
          camera: { position: [0, 5, 10], target: [0, 0, 0] },
          cuboids: [],
          schemaVersion: 2,
          nodes: [
            {
              id: "m1",
              name: "M1",
              kind: "marker",
              props: {
                "mark-size": [24, 36],
                "map-center": [120.15, 30.28],
                "offset-vec3": [1, 2, 3],
              },
            },
          ],
        },
      },
    })
    const raw = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
    const wireNode = raw.activeBoard()!.twinScene()!.nodes(0)!
    const types = new Map<string, TwinPropValue>()
    for (let i = 0; i < wireNode.extraPropsLength(); i += 1) {
      const entry = wireNode.extraProps(i)
      if (entry?.key()) types.set(entry.key()!, entry.valType())
    }
    assert.equal(types.get("mark-size"), TwinPropValue.TwinPropFloatList)
    assert.equal(types.get("map-center"), TwinPropValue.TwinPropFloatList)
    assert.equal(types.get("offset-vec3"), TwinPropValue.TwinPropVec3)

    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.deepEqual(decoded?.scene.nodes?.[0]?.props?.["mark-size"], [24, 36])
    assert.deepEqual(decoded?.scene.nodes?.[0]?.props?.["map-center"], [120.15, 30.28])
    assert.deepEqual(decoded?.scene.nodes?.[0]?.props?.["offset-vec3"], [1, 2, 3])
  })

  it("T5-02: decodePublishedProject bounds recursion depth, DAG amplification, and truncated DTPJ safely", () => {
    const { snapshot: validDtcd } = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "b1",
        name: "B1",
        settings: { ...DEFAULT_BOARD_SETTINGS, displayMode: "original", widthPx: 1920, heightPx: 1080 },
        scene: { view: "board", camera: { position: [0, 5, 10], target: [0, 0, 0] }, cuboids: [] },
      },
    })

    // 1. Deep linear nesting (1,200 levels > MAX_RUNTIME_DEPTH=56)
    const fbbDeep = new Builder(65536)
    let rvDeep = pubGen.RuntimeValue.createRuntimeValue(
      fbbDeep,
      pubGen.RuntimeKind.Null,
      false,
      0,
      0,
      0,
      0,
    )
    for (let i = 0; i < 1200; i += 1) {
      const vecOff = pubGen.RuntimeValue.createItemsVector(fbbDeep, [rvDeep])
      rvDeep = pubGen.RuntimeValue.createRuntimeValue(
        fbbDeep,
        pubGen.RuntimeKind.List,
        false,
        0,
        0,
        vecOff,
        0,
      )
    }
    const deepBytes = buildDtpjWithRuntimeRoot(rvDeep, fbbDeep, validDtcd)
    assert.throws(
      () => decodePublishedProject(deepBytes),
      (err: unknown) => err instanceof Error && !(err instanceof RangeError),
    )

    // 2. DAG amplification (20 levels x 2 shared child references = >1M nodes in <1KB)
    const fbbDag = new Builder(2048)
    let rvDag = pubGen.RuntimeValue.createRuntimeValue(
      fbbDag,
      pubGen.RuntimeKind.Null,
      false,
      0,
      0,
      0,
      0,
    )
    for (let i = 0; i < 20; i += 1) {
      const vecOff = pubGen.RuntimeValue.createItemsVector(fbbDag, [rvDag, rvDag])
      rvDag = pubGen.RuntimeValue.createRuntimeValue(
        fbbDag,
        pubGen.RuntimeKind.List,
        false,
        0,
        0,
        vecOff,
        0,
      )
    }
    const dagBytes = buildDtpjWithRuntimeRoot(rvDag, fbbDag, validDtcd)
    assert.throws(
      () => decodePublishedProject(dagBytes),
      (err: unknown) => err instanceof Error && !(err instanceof RangeError),
    )

    // 3. Truncated / corrupt DTPJ framing throws clean domain Error (not RangeError)
    const corruptDtpj = new Uint8Array([0x20, 0, 0, 0, 0x44, 0x54, 0x50, 0x4a, 0xff, 0xff, 0xff, 0x7f, 0, 0])
    assert.throws(
      () => decodePublishedProject(corruptDtpj.buffer),
      (err: unknown) => err instanceof Error && !(err instanceof RangeError),
    )
  })

  it("T5-03: KitOptFile with extra metadata preserves KitOptFile without breaking elementPath arrays", () => {
    const res = encodeKitSnapshot({
      id: "l1",
      name: "L1",
      center: [0, 0, 0],
      size: [100, 100, 1],
      color: [1, 1, 1],
      kit: {
        templateId: "city-builder",
        widgetType: "widget.3d.city-builder",
        source: {
          type: "widget.3d.city-builder",
          options: {},
          pieces: [
            {
              uid: "p1",
              type: "gltf-model",
              options: {
                modelUrl: {
                  __opt_type: "file",
                  relativePath: "models/car.glb",
                  sizeBytes: 1234,
                  uid: "asset-1",
                  mimeType: "model/gltf-binary",
                  name: "car.glb",
                },
                altFile: {
                  optType: "file",
                  elementPath: "models/truck.glb",
                  sizeBytes: 4096,
                },
                "panel-uid": {
                  __opt_type: "element",
                  elementPath: ["board-1", "popup-bldg"],
                },
              },
              pieces: [],
            },
          ],
        },
      },
    })
    assert.ok(res)
    const snap = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(res.snapshot)).unpack()
    const opts = snap.scene3d?.pieces?.[0]?.options ?? []
    const modelUrlOpt = opts.find((o) => o.key === "modelUrl")
    const altFileOpt = opts.find((o) => o.key === "altFile")
    const panelUidOpt = opts.find((o) => o.key === "panel-uid")
    assert.equal(modelUrlOpt?.valType, KitOptValue.KitOptFile)
    assert.equal(altFileOpt?.valType, KitOptValue.KitOptFile)
    assert.equal(panelUidOpt?.valType, KitOptValue.KitOptMap)
  })

  it("T5-04: publishedBoard multi-board Lua script revisit re-runs mounted, prunes Extension.on listeners, and fires destroy without double destroy", async () => {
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

    const waitFor = async (cond: () => boolean, timeoutMs = 8_000): Promise<void> => {
      const deadline = Date.now() + timeoutMs
      while (Date.now() < deadline) {
        if (cond()) return
        await new Promise((r) => setTimeout(r, 15))
      }
    }

    let mountCount = 0
    let destroyCount = 0
    let pingCount = 0

    await withDomStub(async () => {
      window.addEventListener("dt:dev-event", (ev) => {
        const name = (ev as CustomEvent<{ eventName?: string }>).detail?.eventName
        if (name === "t5-mounted") mountCount += 1
        else if (name === "t5-destroyed") destroyCount += 1
        else if (name === "t5-pinged") pingCount += 1
      })

      const player = mountPublishedProject(
        buildMockCanvas(),
        {
          id: "proj-t5-lifecycle",
          name: "T5 Lifecycle",
          boards: [
            {
              id: "board-1",
              name: "Board 1",
              scene: {
                view: "board",
                cuboids: [],
                extensions: [
                  {
                    id: "ext-1",
                    name: "Lifecycle",
                    enabled: true,
                    code: `
local Ext = {}
function Ext:mounted()
  Extension.emit("t5-mounted", {})
  Extension.on("t5-ping", function()
    Extension.emit("t5-pinged", {})
  end)
end
function Ext:destroy()
  Extension.emit("t5-destroyed", {})
end
return Ext
                    `.trim(),
                  },
                ],
              },
            },
            {
              id: "board-2",
              name: "Board 2",
              scene: { view: "board", cuboids: [] },
            },
          ],
        },
        null,
        { luaWorkerFactory: createLuaWorker },
      )

      try {
        await waitFor(() => mountCount === 1)
        assert.equal(mountCount, 1)
        assert.equal(destroyCount, 0)

        window.dispatchEvent(new CustomEvent("dt:dev-event", { detail: { eventName: "t5-ping", payload: {} } }))
        await waitFor(() => pingCount === 1)
        assert.equal(pingCount, 1)

        // Switch to board-2 -> board-1 destroys once and its Extension.on listener is pruned
        player.selectBoard("board-2")
        await waitFor(() => destroyCount === 1)
        assert.equal(mountCount, 1)
        assert.equal(destroyCount, 1)

        window.dispatchEvent(new CustomEvent("dt:dev-event", { detail: { eventName: "t5-ping", payload: {} } }))
        await new Promise((r) => setTimeout(r, 30))
        assert.equal(pingCount, 1)

        // Re-visit board-1 -> mounted re-runs cleanly, listener fires once (not duplicated)
        player.selectBoard("board-1")
        await waitFor(() => mountCount === 2)
        assert.equal(mountCount, 2)
        assert.equal(destroyCount, 1)

        window.dispatchEvent(new CustomEvent("dt:dev-event", { detail: { eventName: "t5-ping", payload: {} } }))
        await waitFor(() => pingCount === 2)
        await new Promise((r) => setTimeout(r, 20))
        assert.equal(pingCount, 2)
      } finally {
        player.dispose()
      }
    })
  })

  it("T5-05: projectCatalogWire rejects corrupt/truncated DTPC buffers with domain Error and bounds CatalogValue nesting", () => {
    const corruptDtpc = new Uint8Array([0x20, 0, 0, 0, 0x44, 0x54, 0x50, 0x43, 0xff, 0xff, 0xff, 0x7f, 0, 0])
    assert.equal(decodeDtpcErrorMessage(corruptDtpc.buffer), null)
    for (const fn of [
      decodeProjectList,
      decodeProjectDetail,
      decodeTemplateCatalog,
      decodeAssetUpload,
      decodeAssetFolderList,
      decodeAssetTemplateList,
    ]) {
      assert.throws(
        () => fn(corruptDtpc.buffer),
        (err: unknown) => err instanceof Error && !(err instanceof RangeError),
      )
    }

    // Truncated template snapshot inside otherwise valid DTPC envelope
    const b = new Builder(256)
    const snapVec = ProjectTemplateItem.createDtpjSnapshotVector(
      b,
      new Uint8Array([0x20, 0, 0, 0, 0x44, 0x54, 0x50, 0x4a, 0xff, 0xff, 0xff, 0x7f, 0, 0]),
    )
    const tItem = ProjectTemplateItem.createProjectTemplateItem(
      b,
      b.createString("bad-tpl"),
      TemplateCategoryKind.Twin,
      b.createString("Bad"),
      0,
      0,
      snapVec,
    )
    const tCat = ProjectTemplateCatalogMsg.createProjectTemplateCatalogMsg(
      b,
      ProjectTemplateCatalogMsg.createTemplatesVector(b, [tItem]),
    )
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(b)
    ProjectCatalogEnvelope.addKind(b, CatalogMessageKind.TemplateCatalog)
    ProjectCatalogEnvelope.addTemplateCatalog(b, tCat)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      b,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
    )
    assert.throws(
      () => decodeTemplateCatalog(b.asUint8Array().slice().buffer as ArrayBuffer),
      (err: unknown) => err instanceof Error && !(err instanceof RangeError),
    )

    // Deeply nested CatalogValue (>64) inside AssetTemplateList throws clean Error
    const bDeep = new Builder(4096)
    let cvOff = CatalogValue.createCatalogValue(bDeep, CatalogValueKind.Null, false, 0, 0, 0, 0)
    for (let i = 0; i < 80; i += 1) {
      const vec = CatalogValue.createItemsVector(bDeep, [cvOff])
      cvOff = CatalogValue.createCatalogValue(bDeep, CatalogValueKind.List, false, 0, 0, vec, 0)
    }
    const fKeyOff = bDeep.createString("nested")
    CatalogField.startCatalogField(bDeep)
    CatalogField.addKey(bDeep, fKeyOff)
    CatalogField.addValue(bDeep, cvOff)
    const fOff = CatalogField.endCatalogField(bDeep)
    const pfVec = AssetTemplateItem.createPayloadFieldsVector(bDeep, [fOff])
    const itemOff = AssetTemplateItem.createAssetTemplateItem(
      bDeep,
      bDeep.createString("tpl-deep"),
      0,
      bDeep.createString("Deep"),
      bDeep.createString("chart"),
      0,
      0,
      0,
      0,
      pfVec,
      0n,
      0n,
      0n,
      0,
    )
    const listOff = AssetTemplateListMsg.createAssetTemplateListMsg(
      bDeep,
      AssetTemplateListMsg.createItemsVector(bDeep, [itemOff]),
    )
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(bDeep)
    ProjectCatalogEnvelope.addKind(bDeep, CatalogMessageKind.AssetTemplateList)
    ProjectCatalogEnvelope.addAssetTemplateList(bDeep, listOff)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      bDeep,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(bDeep),
    )
    assert.throws(
      () => decodeAssetTemplateList(bDeep.asUint8Array().slice().buffer as ArrayBuffer),
      (err: unknown) => err instanceof Error && !(err instanceof RangeError),
    )
  })

  it("T5-06: publish/site/main.js Ctrl+Alt+H accepts event.code === KeyH alongside editorShortcuts", () => {
    const mainJs = fs.readFileSync(path.resolve(repoRoot, "backend\u200c/publish/site/main.js"), "utf8")
    assert.match(
      mainJs,
      /\(event\.ctrlKey \|\| event\.metaKey\) && event\.altKey && \(event\.key\.toLowerCase\(\) === "h" \|\| event\.code === "KeyH"\)/,
    )
  })

  it("T5-07: ganttTicks handles invalid, missing, NaN, and Infinity dates without RangeError", () => {
    assert.deepEqual(ganttTicks([{ start: "not-a-date", end: "also-invalid" }]), [])
    assert.deepEqual(ganttTicks([{ name: "missing-dates" }]), [])
    assert.deepEqual(ganttTicks([{ start: Number.NaN, end: Number.POSITIVE_INFINITY }]), [])
    assert.deepEqual(ganttTicks([{ start: 1e20, end: 1e21 }]), [])

    const mixed = ganttTicks([
      { start: "bad-date", end: "2026-01-05" },
      { start: Date.UTC(2026, 0, 1), end: Date.UTC(2026, 0, 3) },
    ])
    assert.ok(mixed.length >= 2)
    assert.equal(mixed[0]?.label, "2026-01-01")
    assert.equal(mixed.at(-1)?.label, "2026-01-03")
  })
})
