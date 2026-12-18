import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  compilePublishedProjectBytes,
  decodePublishedProject,
  publishedDocument,
} from "@/lib/publishedProject"
import {
  collectDocumentBinaryAssetUrls,
  TwinCanvasHost,
  type CanvasWire,
} from "@/lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
} from "@/lib/twinSceneTypes"

describe("DTPJ binaryAssetUrls preservation and TwinCanvasHost registration", () => {
  it("preserves .cube and .3dl LUT binaryAssetUrls through compilePublishedProjectBytes -> decodePublishedProject -> TwinCanvasHost", async () => {
    const boardId = "11111111-1111-4111-8111-111111111111"
    const ss = createDefaultTwinSceneSettings()
    ss.postProcess = {
      ...ss.postProcess,
      colorGrading: {
        enabled: true,
        lutUrl: "/assets/lut/cinema.cube",
        intensity: 0.9,
      },
    }
    const sky = createDefaultTwinSkySettings()
    sky.ibl = {
      ...sky.ibl,
      source: "url",
      url: "/assets/env/noon.hdr",
    }

    const bytes = compilePublishedProjectBytes({
      id: "proj-lut",
      name: "LUT Publish Test",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      draftRevision: null,
      publishedHash: null,
      createdAt: "",
      publishedSlug: null,
      updatedAt: "",
      scene: null,
      boards: [
        {
          id: boardId,
          name: "主场景",
          scene: {
            view: "scene",
            cuboids: [],
            schemaVersion: 2,
            sceneSettings: ss,
            sky,
            cameras: [createDefaultTwinCamera()],
            nodes: [
              {
                id: "model-1",
                name: "Building",
                kind: "gltfModel",
                visible: true,
                position: [0, 0, 0],
                rotationDeg: [0, 0, 0],
                scale: [1, 1, 1],
                children: [],
                props: { gltfUrl: "/assets/models/tower.glb" },
              },
            ],
          },
        },
        {
          id: "22222222-2222-4222-8222-222222222222",
          name: "3DL 看板",
          scene: {
            view: "board",
            cuboids: [
              {
                id: "wt-1",
                name: "嵌入3D",
                category: "suite",
                presetId: "3d-whaletwin",
                center: [0, 0, 0],
                size: [8, 0.2, 5],
                color: [0.1, 0.4, 0.8],
                twinScene: {
                  view: "scene",
                  cuboids: [],
                  schemaVersion: 2,
                  sceneSettings: {
                    ...createDefaultTwinSceneSettings(),
                    postProcess: {
                      colorGrading: {
                        enabled: true,
                        lutUrl: "/assets/lut/film.3dl",
                        intensity: 1.0,
                      },
                    },
                  },
                },
              },
            ],
          },
        },
      ],
    })

    const decoded = decodePublishedProject(
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
    )
    const wire1 = decoded.wires?.get(boardId)
    assert.ok(wire1, "Expected decoded wire for scene board")
    assert.equal(wire1.binaryAssetUrls?.get("/assets/lut/cinema.cube"), "/assets/lut/cinema.cube")
    assert.equal(wire1.binaryAssetUrls?.get("/assets/env/noon.hdr"), "/assets/env/noon.hdr")
    assert.equal(wire1.binaryAssetUrls?.get("/assets/models/tower.glb"), "/assets/models/tower.glb")
    assert.equal(wire1.mediaUrls.has("/assets/lut/cinema.cube"), false)

    const board2 = decoded.boards?.[1]
    assert.ok(board2)
    const wire2 = decoded.wires?.get(board2.id)
    assert.ok(wire2, "Expected decoded wire for embedded whaletwin board")
    assert.equal(wire2.binaryAssetUrls?.get("/assets/lut/film.3dl"), "/assets/lut/film.3dl")
    assert.equal(wire2.mediaUrls.has("/assets/lut/film.3dl"), false)

    // Verify TwinCanvasHost fetches and registers .cube LUT from decoded precompiled wire,
    // and also falls back cleanly if a legacy wire omits binaryAssetUrls.
    const prevDocument = (globalThis as { document?: unknown }).document
    const prevWindow = (globalThis as { window?: unknown }).window
    const stubEl = () => ({
      style: {},
      dataset: {} as Record<string, string>,
      className: "",
      append() {},
      after() {},
      replaceChildren() {},
      addEventListener() {},
      removeEventListener() {},
      setAttribute() {},
      remove() {},
    })
    ;(globalThis as { document?: unknown }).document = {
      createElement: stubEl,
      documentElement: stubEl(),
      addEventListener() {},
      removeEventListener() {},
      fullscreenElement: null,
    }
    ;(globalThis as { window?: unknown }).window = {
      addEventListener() {},
      removeEventListener() {},
      location: { origin: "http://localhost:3000", assign() {} },
    }
    const origFetch = globalThis.fetch
    const fetchedUrls: string[] = []
    const registered: Array<{ key: string; mime: string; len: number }> = []
    const hostProto = TwinCanvasHost.prototype as unknown as {
      init: (initialInput: unknown, publishedWire?: CanvasWire) => Promise<void>
    }
    const origInit = hostProto.init
    hostProto.init = async function (
      this: TwinCanvasHost,
      initialInput: unknown,
    ) {
      const mutable = this as unknown as {
        instance?: unknown
        backend?: string
        pendingInput?: unknown
        redraw?: (input: unknown) => void
      }
      mutable.instance = {
        update_document() {},
        update_control() {},
        register_image() {},
        register_binary_asset(key: string, mime: string, payload: Uint8Array) {
          registered.push({ key, mime, len: payload.byteLength })
        },
        free() {},
      }
      mutable.backend = "webgl2"
      mutable.redraw?.(mutable.pendingInput ?? initialInput)
    }

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      fetchedUrls.push(url)
      return new Response(new Uint8Array([65, 66, 67, 68]), {
        status: 200,
        headers: { "content-type": "text/plain" },
      })
    }) as typeof fetch

    try {
      const docInput = publishedDocument(decoded.boards![0], decoded.boards![0], "published")
      const fakeCanvas = stubEl() as unknown as HTMLCanvasElement
      const host = new TwinCanvasHost(fakeCanvas, docInput, () => {}, undefined, undefined, wire1)
      await new Promise((resolve) => setTimeout(resolve, 10))
      host.dispose()

      assert.ok(fetchedUrls.includes("/assets/lut/cinema.cube"))
      assert.ok(fetchedUrls.includes("/assets/env/noon.hdr"))
      assert.ok(fetchedUrls.includes("/assets/models/tower.glb"))
      assert.ok(registered.some((r) => r.key === "/assets/lut/cinema.cube" && r.len === 4))

      // Verify M2.3 cloud densityMapUrl (.hdr/.ktx2) & volumetricCloud densityMapUrl are collected into binaryAssetUrls,
      // while plain keyword ibl.url="sky" is ignored from mediaUrls.
      const m23Sky = createDefaultTwinSkySettings()
      m23Sky.ibl = { source: "sky", url: "sky" }
      m23Sky.clouds = { enabled: true, densityMapUrl: "/kits/assets/cloud_density.hdr" }
      m23Sky.weather = { weatherType: "rain", rainIntensity: 8.5, snowIntensity: 9.2 }
      const m23Urls = collectDocumentBinaryAssetUrls({
        mode: "preview",
        activeBoard: {
          id: "33333333-3333-4333-8333-333333333333",
          name: "M2.3",
          scene: {
            view: "scene",
            cuboids: [],
            schemaVersion: 2,
            sky: m23Sky,
            nodes: [
              {
                id: "vc-1",
                name: "Cloud",
                kind: "volumetricCloud",
                props: { densityMapUrl: "/kits/assets/node_cloud.ktx2" },
              },
            ],
          },
        },
      })
      assert.equal(m23Urls.get("/kits/assets/cloud_density.hdr"), "/kits/assets/cloud_density.hdr")
      assert.equal(m23Urls.get("/kits/assets/node_cloud.ktx2"), "/kits/assets/node_cloud.ktx2")
      assert.equal(m23Urls.has("sky"), false)

      // Legacy wire fallback (binaryAssetUrls omitted)
      fetchedUrls.length = 0
      registered.length = 0
      const doc2Input = publishedDocument(board2, decoded.boards![0], "published")
      const fallbackUrls = collectDocumentBinaryAssetUrls(doc2Input)
      assert.equal(fallbackUrls.get("/assets/lut/film.3dl"), "/assets/lut/film.3dl")

      const legacyWire: CanvasWire = { snapshot: wire2.snapshot, mediaUrls: wire2.mediaUrls }
      const host2 = new TwinCanvasHost(
        fakeCanvas,
        doc2Input,
        () => {},
        undefined,
        undefined,
        legacyWire,
      )
      await new Promise((resolve) => setTimeout(resolve, 10))
      host2.dispose()
      assert.ok(fetchedUrls.includes("/assets/lut/film.3dl"))
      assert.ok(registered.some((r) => r.key === "/assets/lut/film.3dl" && r.len === 4))
    } finally {
      globalThis.fetch = origFetch
      hostProto.init = origInit
      ;(globalThis as { document?: unknown }).document = prevDocument
      ;(globalThis as { window?: unknown }).window = prevWindow
    }
  })

  it("streams binary assets directly into WASM chunks and aborts cleanly on stream failure", async () => {
    const prevDocument = (globalThis as { document?: unknown }).document
    const prevWindow = (globalThis as { window?: unknown }).window
    const origFetch = globalThis.fetch
    const hostProto = TwinCanvasHost.prototype as unknown as {
      init: (this: TwinCanvasHost, initialInput: unknown, publishedWire?: CanvasWire) => Promise<void>
    }
    const origInit = hostProto.init

    try {
      const stubEl = () => ({
        style: {},
        dataset: {} as Record<string, string>,
        className: "",
        append() {},
        after() {},
        replaceChildren() {},
        addEventListener() {},
        removeEventListener() {},
        setAttribute() {},
        remove() {},
      })
      ;(globalThis as { document?: unknown }).document = {
        createElement: stubEl,
        documentElement: stubEl(),
        addEventListener() {},
        removeEventListener() {},
        fullscreenElement: null,
      }
      ;(globalThis as { window?: unknown }).window = {
        location: { origin: "http://localhost", assign() {} },
        addEventListener() {},
        removeEventListener() {},
        requestAnimationFrame: () => 0,
        cancelAnimationFrame() {},
      }

      const bigChunk = new Uint8Array(600 * 1024)
      bigChunk.fill(0x5a)
      const tailChunk = new Uint8Array([1, 2, 3, 4])
      const totalExpected = bigChunk.byteLength + tailChunk.byteLength

      globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
        if (url.includes("broken.glb")) {
          let sent = 0
          const stream = new ReadableStream<Uint8Array>({
            pull(controller) {
              if (sent === 0) {
                sent += 1
                controller.enqueue(new Uint8Array([0x67, 0x6c, 0x54, 0x46]))
              } else {
                controller.error(new Error("simulated network reset"))
              }
            },
          })
          return new Response(stream, {
            status: 200,
            headers: { "content-type": "model/gltf-binary", "content-length": "1024" },
          })
        }
        let step = 0
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (step === 0) {
              step += 1
              controller.enqueue(bigChunk)
            } else if (step === 1) {
              step += 1
              controller.enqueue(tailChunk)
            } else {
              controller.close()
            }
          },
        })
        return new Response(stream, {
          status: 200,
          headers: {
            "content-type": "model/gltf-binary",
            "content-length": String(totalExpected),
          },
        })
      }) as typeof fetch

      let nextId = 1
      const staged = new Map<number, { key: string; expected: number; chunks: number[]; total: number }>()
      const committed: Array<{ key: string; total: number; maxChunk: number; expected: number }> = []
      const aborted: number[] = []
      let legacyFallbackCalls = 0

      hostProto.init = async function initStreamingStub(
        this: TwinCanvasHost,
        _initialInput: unknown,
        publishedWire?: CanvasWire,
      ) {
        const self = this as unknown as {
          instance: Record<string, unknown>
          syncMedia: (m: ReadonlyMap<string, string>, b?: ReadonlyMap<string, string>) => void
        }
        self.instance = {
          register_binary_asset() {
            legacyFallbackCalls += 1
          },
          begin_binary_asset_upload(key: string, _mime: string, expectedBytes: number) {
            const id = nextId++
            staged.set(id, { key, expected: expectedBytes, chunks: [], total: 0 })
            return id
          },
          append_binary_asset_chunk(id: number, chunk: Uint8Array) {
            const entry = staged.get(id)
            if (!entry) throw new Error("missing staged upload")
            entry.chunks.push(chunk.byteLength)
            entry.total += chunk.byteLength
          },
          commit_binary_asset_upload(id: number) {
            const entry = staged.get(id)
            if (!entry) throw new Error("missing staged upload")
            staged.delete(id)
            committed.push({
              key: entry.key,
              total: entry.total,
              maxChunk: Math.max(...entry.chunks),
              expected: entry.expected,
            })
          },
          abort_binary_asset_upload(id: number) {
            staged.delete(id)
            aborted.push(id)
          },
          free() {},
        }
        self.syncMedia(publishedWire?.mediaUrls ?? new Map(), publishedWire?.binaryAssetUrls)
      }

      const fakeCanvas = {
        ...stubEl(),
        parentElement: stubEl(),
        getBoundingClientRect: () => ({ width: 400, height: 300, left: 0, top: 0 }),
      } as unknown as HTMLCanvasElement

      const wire: CanvasWire = {
        snapshot: new Uint8Array([1, 2, 3, 4]),
        mediaUrls: new Map(),
        binaryAssetUrls: new Map([
          ["/assets/models/large.glb", "/assets/models/large.glb"],
          ["/assets/models/broken.glb", "/assets/models/broken.glb"],
        ]),
      }
      const host = new TwinCanvasHost(
        fakeCanvas,
        {
          mode: "preview",
          activeBoard: {
            id: "44444444-4444-4444-8444-444444444444",
            name: "Stream",
            scene: { view: "scene", cuboids: [] },
          },
        },
        () => {},
        undefined,
        undefined,
        wire,
      )
      await new Promise((resolve) => setTimeout(resolve, 40))
      host.dispose()

      assert.equal(legacyFallbackCalls, 0, "streaming-capable WASM surface must not fall back to whole-buffer register_binary_asset")
      assert.equal(committed.length, 1)
      assert.equal(committed[0]?.key, "/assets/models/large.glb")
      assert.equal(committed[0]?.total, totalExpected)
      assert.equal(committed[0]?.expected, totalExpected)
      assert.ok(
        (committed[0]?.maxChunk ?? Infinity) <= 512 * 1024,
        `expected streamed sub-chunks <= 512 KiB, got ${committed[0]?.maxChunk}`,
      )
      assert.equal(aborted.length, 1, "failed stream must invoke abort_binary_asset_upload to free partial WASM buffer")
      assert.equal(staged.size, 0, "no staged uploads may remain leaked after commit/abort")
    } finally {
      globalThis.fetch = origFetch
      hostProto.init = origInit
      ;(globalThis as { document?: unknown }).document = prevDocument
      ;(globalThis as { window?: unknown }).window = prevWindow
    }
  })

  it("never calls abort_binary_asset_upload on a freed TwinCanvas when disposed mid-stream and re-uploads .ktx2 on late linear intent upgrade", async () => {
    const origFetch = globalThis.fetch
    const prevDocument = (globalThis as { document?: unknown }).document
    const prevWindow = (globalThis as { window?: unknown }).window
    const stubEl = () => ({
      style: {},
      className: "",
      dataset: {} as Record<string, string>,
      children: [],
      append() {},
      after() {},
      replaceChildren() {},
      appendChild() {},
      remove() {},
      setAttribute() {},
      addEventListener() {},
      removeEventListener() {},
      querySelectorAll: () => [],
      getBoundingClientRect: () => ({ width: 400, height: 300, left: 0, top: 0 }),
    })
    ;(globalThis as { document?: unknown }).document = {
      createElement: () => stubEl(),
      documentElement: stubEl(),
      addEventListener() {},
      removeEventListener() {},
      fullscreenElement: null,
    }
    ;(globalThis as { window?: unknown }).window = {
      location: { origin: "http://localhost", assign() {} },
      addEventListener() {},
      removeEventListener() {},
      requestAnimationFrame: () => 0,
      cancelAnimationFrame() {},
      devicePixelRatio: 1,
    }

    const hostProto = TwinCanvasHost.prototype as unknown as {
      init: (this: TwinCanvasHost, input: unknown, wire?: CanvasWire) => Promise<void>
    }
    const origInit = hostProto.init

    try {
      // Part 1: Dispose mid-stream must NOT invoke WASM methods on freed TwinCanvas pointer.
      let releaseSecondChunk: (() => void) | undefined
      let chunk1Sent = false
      let disposedAbortCrash = false
      let statusErrors = 0
      globalThis.fetch = (async () => {
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            if (!chunk1Sent) {
              chunk1Sent = true
              controller.enqueue(new Uint8Array([1, 2, 3, 4]))
              return
            }
            await new Promise<void>((resolve) => {
              releaseSecondChunk = resolve
            })
            controller.enqueue(new Uint8Array([5, 6, 7, 8]))
            controller.close()
          },
        })
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "model/gltf-binary", "content-length": "8" },
        })
      }) as typeof fetch

      hostProto.init = async function initDisposeStub(
        this: TwinCanvasHost,
        _initialInput: unknown,
        publishedWire?: CanvasWire,
      ) {
        let freed = false
        const self = this as unknown as {
          instance: Record<string, unknown>
          syncMedia: (m: ReadonlyMap<string, string>, b?: ReadonlyMap<string, string>) => void
        }
        self.instance = {
          begin_binary_asset_upload() {
            return 1
          },
          append_binary_asset_chunk() {
            if (freed) throw new Error("null pointer passed to rust")
          },
          commit_binary_asset_upload() {
            if (freed) throw new Error("null pointer passed to rust")
          },
          abort_binary_asset_upload() {
            if (freed) {
              disposedAbortCrash = true
              throw new Error("null pointer passed to rust")
            }
          },
          free() {
            freed = true
          },
        }
        self.syncMedia(publishedWire?.mediaUrls ?? new Map(), publishedWire?.binaryAssetUrls)
      }

      const fakeCanvas = {
        ...stubEl(),
        parentElement: stubEl(),
        getBoundingClientRect: () => ({ width: 400, height: 300, left: 0, top: 0 }),
      } as unknown as HTMLCanvasElement

      const host1 = new TwinCanvasHost(
        fakeCanvas,
        {
          mode: "preview",
          activeBoard: {
            id: "55555555-5555-4555-8555-555555555555",
            name: "DisposeStream",
            scene: { view: "scene", cuboids: [] },
          },
        },
        () => {},
        (status) => {
          if (status.assetWarning || status.error) statusErrors += 1
        },
        undefined,
        {
          snapshot: new Uint8Array([1, 2, 3, 4]),
          mediaUrls: new Map(),
          binaryAssetUrls: new Map([["/assets/models/in-flight.glb", "/assets/models/in-flight.glb"]]),
        },
      )
      await new Promise((resolve) => setTimeout(resolve, 20))
      host1.dispose()
      releaseSecondChunk?.()
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(disposedAbortCrash, false, "must never call abort_binary_asset_upload after TwinCanvas.free()")
      assert.equal(statusErrors, 0, "disposed stream cancellation must not emit bogus assetWarning")

      // Part 2: Late color-space upgrade of a .ktx2 binary texture (albedo -> normal) triggers re-upload.
      const ktx2Url = "/assets/tex/pbr_map.ktx2"
      let ktx2Uploads = 0
      globalThis.fetch = (async () => {
        return new Response(new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb]), {
          status: 200,
          headers: { "content-type": "image/ktx2", "content-length": "8" },
        })
      }) as typeof fetch

      hostProto.init = async function initKtx2UpgradeStub(
        this: TwinCanvasHost,
        initialInput: unknown,
      ) {
        const self = this as unknown as {
          instance: Record<string, unknown>
          redraw: (input: unknown) => void
        }
        self.instance = {
          update_document() {},
          register_binary_asset() {
            ktx2Uploads += 1
          },
          free() {},
        }
        self.redraw(initialInput)
      }

      const makeInput = (bindNormal: boolean) => ({
        mode: "editor" as const,
        activeBoard: {
          id: "66666666-6666-4666-8666-666666666666",
          name: "Ktx2Upgrade",
          scene: {
            view: "scene" as const,
            cuboids: [],
            schemaVersion: 2 as const,
            nodes: [],
            materials: [
              {
                id: "mat-ktx2",
                name: "Ktx2Mat",
                kind: "pbr" as const,
                pbr: {
                  albedoTextureUrl: ktx2Url,
                  ...(bindNormal ? { normalTextureUrl: ktx2Url } : {}),
                },
              },
            ],
          },
        },
      })

      const host2 = new TwinCanvasHost(fakeCanvas, makeInput(false), () => {})
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(ktx2Uploads, 1, "initial sRGB-only .ktx2 upload should happen once")

      // Same sRGB-only intent on second redraw must NOT re-upload.
      host2.update(makeInput(false))
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(ktx2Uploads, 1, "unchanged .ktx2 intent must not re-upload")

      // Adding normalTextureUrl expands intent to sRGB + linear -> must re-upload so Rust loads linear space.
      host2.update(makeInput(true))
      await new Promise((resolve) => setTimeout(resolve, 30))
      assert.equal(ktx2Uploads, 2, "expanding .ktx2 intent from sRGB to linear must invalidate and re-upload")
      host2.dispose()
    } finally {
      globalThis.fetch = origFetch
      hostProto.init = origInit
      ;(globalThis as { document?: unknown }).document = prevDocument
      ;(globalThis as { window?: unknown }).window = prevWindow
    }
  })
})
