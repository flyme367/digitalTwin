import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"
import { countChinaAdminNodes } from "@/lib/chinaAdminCatalog"
import {
  CHINA_ADMIN_TOTAL_NODE_COUNT,
  computeLayerTreeChildCount,
  createDefaultWhaleMap2dConfig,
  resolveWhaleMap2dTargetMeta,
} from "@/lib/whaleMap2dRuntime"
import { computeLayerTreeChildCount as reExportedChildCount } from "@/components/map2d/WhaleMap2dLayerTree"
import { resolveWhaleMap2dTargetMeta as reExportedTargetMeta } from "@/components/inspector/WhaleMap2dInspectorSection"
import {
  decodeGeoAssetInWorker,
  gradeTileRgbaInWorker,
  isMap2dGisWorkerActive,
  resetMap2dGisWorkerForTests,
  tileKeyNeedsWorkerGrading,
} from "@/lib/map2dGisWorkerClient"
import {
  clearMap2dGeoCachesForTests,
  getMap2dGeoCacheStats,
  Map2dAssetPump,
  type Map2dWasmBridge,
} from "@/lib/map2dAssetPump"
import {
  computeGeoStats,
  decodeGeoAsset,
  gradeTileRgba,
  initSync,
} from "@/vendor/wasm-map2d-gis/map2d_gis_worker.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const srcRoot = path.resolve(__dirname, "..")
const editorRoot = path.resolve(srcRoot, "..")
const kitsGeoRoot = path.resolve(editorRoot, "../kits/map2d/geo")

describe("Map2D Lazy UI Split, Standalone GIS Worker WASM, and Subset Font", () => {
  it("keeps CHINA_ADMIN_TOTAL_NODE_COUNT and extracted pure helpers in exact parity", () => {
    const counts = countChinaAdminNodes()
    assert.equal(CHINA_ADMIN_TOTAL_NODE_COUNT, counts.total)

    const cfg = createDefaultWhaleMap2dConfig("map-gis-darkblue")
    const base = computeLayerTreeChildCount({
      cfg,
      adminTotal: CHINA_ADMIN_TOTAL_NODE_COUNT,
      loadedDistrictsByCity: {},
    })
    assert.equal(
      reExportedChildCount({
        cfg,
        adminTotal: counts.total,
        loadedDistrictsByCity: {},
      }),
      base,
    )
    const withDistricts = computeLayerTreeChildCount({
      cfg,
      adminTotal: CHINA_ADMIN_TOTAL_NODE_COUNT,
      loadedDistrictsByCity: {
        "330100": [
          { adcode: "330106", name: "西湖区" },
          { adcode: "330108", name: "滨江区" },
        ],
      },
    })
    assert.equal(withDistricts, base + 2)

    assert.deepEqual(
      resolveWhaleMap2dTargetMeta({ kind: "marker", id: "m1" }, [{ id: "m1", name: "总控中心" }]),
      { label: "总控中心", kindTag: "自由标记 | v4.7.14" },
    )
    assert.deepEqual(
      reExportedTargetMeta({ kind: "marker", id: "missing" }, []),
      { label: "标记", kindTag: "自由标记 | v4.7.14" },
    )
    assert.deepEqual(resolveWhaleMap2dTargetMeta(null), {
      label: "场景",
      kindTag: "场景 | v4.7.14",
    })
  })

  it("classifies tile cache keys accurately for Worker grading bypass vs offload", () => {
    assert.equal(tileKeyNeedsWorkerGrading("map2d:icon:pin-01"), false)
    assert.equal(tileKeyNeedsWorkerGrading("map2d:satellite:f0:4/12/6"), false)
    assert.equal(tileKeyNeedsWorkerGrading("map2d:map-gis-satellite:f0:4/12/6"), false)
    assert.equal(tileKeyNeedsWorkerGrading("map2d:satellite:f1_2:4/12/6"), false)
    assert.equal(tileKeyNeedsWorkerGrading("map2d:ext:satellite:f0:0123456789abcdef"), false)
    assert.equal(
      tileKeyNeedsWorkerGrading("map2d:satellite:f100_0_0_0_100_100_100:4/12/6"),
      true,
    )
    assert.equal(
      tileKeyNeedsWorkerGrading("map2d:ext:map-gis-satellite:f0_0_0_0_100_120_100:abcdef01"),
      true,
    )
    assert.equal(tileKeyNeedsWorkerGrading("map2d:darkblue:f0:4/12/6"), true)
    assert.equal(tileKeyNeedsWorkerGrading("map2d:blackgold:f0:4/12/6"), true)
    assert.equal(tileKeyNeedsWorkerGrading("map2d:ext:basic:f0:abcdef01"), true)
  })

  it("handles worker fatal errors, onmessageerror, poisoned HTTP 200 geo JSON, LRU cap, and dispose races cleanly", async () => {
    resetMap2dGisWorkerForTests()
    clearMap2dGeoCachesForTests()

    const origWorker = globalThis.Worker
    const origFetch = globalThis.fetch
    let terminatedCount = 0
    const mockWorkers: Array<{
      onmessage: ((ev: MessageEvent) => void) | null
      onerror: ((ev: Event) => void) | null
      onmessageerror: ((ev: MessageEvent) => void) | null
      postMessage: (msg: { id: number; kind: string; scope?: string; json?: string }) => void
      terminate: () => void
    }> = []

    class FakeWorker {
      onmessage: ((ev: MessageEvent) => void) | null = null
      onerror: ((ev: Event) => void) | null = null
      onmessageerror: ((ev: MessageEvent) => void) | null = null
      constructor() {
        mockWorkers.push(this)
      }
      postMessage(msg: { id: number; kind: string; scope?: string; json?: string }) {
        queueMicrotask(() => {
          if (msg.scope === "bad-json") {
            this.onmessage?.({
              data: { id: msg.id, ok: false, fatal: false, error: "invalid geojson" },
            } as MessageEvent)
          } else if (msg.scope === "fatal-wasm") {
            this.onmessage?.({
              data: { id: msg.id, ok: false, fatal: true, error: "404 wasm" },
            } as MessageEvent)
          } else {
            const payload = new Uint8Array([0x44, 0x54, 0x47, 0x31, 0x01])
            this.onmessage?.({
              data: { id: msg.id, ok: true, kind: msg.kind, buffer: payload.buffer },
            } as MessageEvent)
          }
        })
      }
      terminate() {
        terminatedCount += 1
      }
    }

    try {
      ;(globalThis as unknown as { Worker: unknown }).Worker = FakeWorker

      // 1. Non-fatal error (bad JSON) returns null but keeps worker active.
      assert.equal(await decodeGeoAssetInWorker("bad-json", "not-json"), null)
      assert.equal(isMap2dGisWorkerActive(), true)

      // 2. Valid decode returns binary bytes & caches cleanly without retaining raw JSON duplicate.
      let pendingGeo: string[] = []
      let geoFailedCalls = 0
      let tileFailedCalls = 0
      let binRegistrations = 0
      const bridge: Map2dWasmBridge = {
        map2d_drain_geo_requests: () => {
          const out = JSON.stringify(pendingGeo)
          pendingGeo = []
          return out
        },
        map2d_drain_tile_requests: () => "[]",
        map2d_register_geo_binary: () => {
          binRegistrations += 1
          return 1
        },
        map2d_register_geojson: (_scope, json) => {
          if (json === "<html>bad</html>") throw new Error("invalid geojson")
          return 1
        },
        map2d_mark_geo_failed: () => {
          geoFailedCalls += 1
        },
        map2d_mark_tile_failed: () => {
          tileFailedCalls += 1
        },
      }

      ;(globalThis as unknown as { fetch: unknown }).fetch = async (url: string) => {
        if (url.includes("bad-json")) {
          return new Response("<html>bad</html>", { status: 200 })
        }
        return new Response('{"type":"FeatureCollection","features":[]}', { status: 200 })
      }

      const pump = new Map2dAssetPump(() => bridge)

      // Poisoned HTTP 200 invalid JSON must NOT poison cache or trigger mark_geo_failed infinite retry.
      pendingGeo = ["bad-json"]
      pump.poll()
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(geoFailedCalls, 0)
      assert.deepEqual(getMap2dGeoCacheStats(), { jsonEntries: 0, binaryEntries: 0 })

      // 30 distinct valid scopes must be capped by LRU (<= 24 binary entries, 0 duplicate JSON entries).
      for (let i = 0; i < 30; i += 1) {
        pendingGeo = [`scope-${i}`]
        pump.poll()
      }
      await new Promise((r) => setTimeout(r, 50))
      assert.equal(binRegistrations, 30)
      const stats = getMap2dGeoCacheStats()
      assert.ok(stats.binaryEntries <= 24, `expected <=24 binary cache entries, got ${stats.binaryEntries}`)
      assert.equal(stats.jsonEntries, 0, "binary cache must not retain duplicate raw JSON strings")

      // Dispose while fetch is pending must NEVER invoke mark_geo_failed / mark_tile_failed.
      let resolveSlow!: (r: Response) => void
      ;(globalThis as unknown as { fetch: unknown }).fetch = () =>
        new Promise<Response>((resolve) => {
          resolveSlow = resolve
        })
      pendingGeo = ["in-flight-dispose"]
      pump.poll()
      pump.dispose()
      resolveSlow(new Response("", { status: 500 }))
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(geoFailedCalls, 0)
      assert.equal(tileFailedCalls, 0)

      // 3. Fatal WASM init error terminates & disables worker immediately so subsequent calls fall back.
      assert.equal(await decodeGeoAssetInWorker("fatal-wasm", "{}"), null)
      assert.equal(isMap2dGisWorkerActive(), false)
      assert.ok(terminatedCount >= 1)

      // 4. onmessageerror terminates & rejects pending task cleanly without hanging.
      resetMap2dGisWorkerForTests()
      assert.ok(await decodeGeoAssetInWorker("ok-init", "{}"))
      const activeMock = mockWorkers.at(-1)
      assert.ok(activeMock !== undefined)
      const pendingBeforeErr = new Promise<Uint8Array<ArrayBuffer> | null>((resolve) => {
        // Trigger messageerror synchronously right after posting
        const p = decodeGeoAssetInWorker("hang-test", "{}")
        activeMock.onmessageerror?.(new MessageEvent("messageerror"))
        void p.then(resolve)
      })
      assert.equal(await pendingBeforeErr, null)
      assert.equal(isMap2dGisWorkerActive(), false)
    } finally {
      ;(globalThis as unknown as { Worker: unknown }).Worker = origWorker
      ;(globalThis as unknown as { fetch: unknown }).fetch = origFetch
      resetMap2dGisWorkerForTests()
      clearMap2dGeoCachesForTests()
    }
  })

  it("never spawns the GIS Worker when idle or on map-free WASM builds and falls back cleanly", async () => {
    resetMap2dGisWorkerForTests()
    assert.equal(isMap2dGisWorkerActive(), false)

    // 1. Map-free WASM build (no map2d_* exports on bridge): poll() is a safe no-op.
    const mapFreeBridge: Map2dWasmBridge = {}
    const pumpFree = new Map2dAssetPump(() => mapFreeBridge)
    pumpFree.poll()
    assert.equal(isMap2dGisWorkerActive(), false)
    pumpFree.dispose()

    // 2. Map-enabled bridge with empty request queues: Worker still NOT spawned.
    const idleBridge: Map2dWasmBridge = {
      map2d_drain_geo_requests: () => "[]",
      map2d_drain_tile_requests: () => "[]",
      map2d_register_geo_binary: () => 0,
      map2d_register_tile_rgba_pregraded: () => {},
    }
    const pumpIdle = new Map2dAssetPump(() => idleBridge)
    pumpIdle.poll()
    assert.equal(isMap2dGisWorkerActive(), false)
    pumpIdle.dispose()

    // 3. In Node (no Web Worker), worker client returns null cleanly without throwing.
    assert.equal(await decodeGeoAssetInWorker("china", "{}"), null)
    assert.equal(await gradeTileRgbaInWorker("map2d:darkblue:f0:1/0/0", new Uint8Array(4)), null)
  })

  it("executes the compiled standalone map2d_gis_worker_bg.wasm on real GIS datasets and edge cases", () => {
    const wasmPath = path.join(srcRoot, "vendor/wasm-map2d-gis/map2d_gis_worker_bg.wasm")
    assert.ok(fs.existsSync(wasmPath), "map2d_gis_worker_bg.wasm must exist")
    const wasmBytes = fs.readFileSync(wasmPath)
    // Must stay lightweight (no Bevy/wgpu/egui): < 512 KB uncompressed
    assert.ok(
      wasmBytes.byteLength < 512 * 1024,
      `expected lightweight map2d_gis_worker_bg.wasm (<512KB), got ${wasmBytes.byteLength} B`,
    )
    initSync({ module: wasmBytes })

    // 1. Real GeoJSON -> DTG1 binary
    const chinaPath = path.join(kitsGeoRoot, "china-provinces.geojson")
    if (fs.existsSync(chinaPath)) {
      const chinaJson = fs.readFileSync(chinaPath, "utf8")
      const dtg1 = decodeGeoAsset("china", chinaJson)
      assert.equal(String.fromCharCode(...dtg1.slice(0, 4)), "DTG1")
      assert.equal(dtg1[4], 1)
      assert.ok(dtg1.byteLength > 10_000)

      const stats = JSON.parse(computeGeoStats(chinaJson)) as {
        featureCount: number
        polygonCount: number
        triangleCount: number
        dissolvedRingCount: number
      }
      assert.ok(stats.featureCount >= 34)
      assert.ok(stats.triangleCount > 1000)
      assert.ok(stats.dissolvedRingCount >= 1)
    }

    // 2. Real basemap-vectors.json -> DTV1 binary
    const vecPath = path.join(kitsGeoRoot, "basemap-vectors.json")
    if (fs.existsSync(vecPath)) {
      const vecJson = fs.readFileSync(vecPath, "utf8")
      const dtv1 = decodeGeoAsset("basemap-vectors", vecJson)
      assert.equal(String.fromCharCode(...dtv1.slice(0, 4)), "DTV1")
      assert.equal(dtv1[4], 1)
    }

    // 3. Real basemap-labels.json -> DTL1 binary
    const lblPath = path.join(kitsGeoRoot, "basemap-labels.json")
    if (fs.existsSync(lblPath)) {
      const lblJson = fs.readFileSync(lblPath, "utf8")
      const dtl1 = decodeGeoAsset("basemap-labels", lblJson)
      assert.equal(String.fromCharCode(...dtl1.slice(0, 4)), "DTL1")
      assert.equal(dtl1[4], 1)
    }

    // 4. Malformed / empty JSON rejects cleanly without crashing WASM
    assert.throws(() => decodeGeoAsset("china", ""))
    assert.throws(() => decodeGeoAsset("china", "{}"))
    assert.throws(() => computeGeoStats("not-json"))

    // 5. Tile RGBA color grading preserves alpha, darkens darkblue, and skips icons
    const srcRgba = new Uint8Array([220, 230, 240, 255, 240, 210, 140, 180])
    const iconOut = gradeTileRgba("map2d:icon:marker-1", srcRgba)
    assert.deepEqual([...iconOut], [...srcRgba])

    const satOut = gradeTileRgba("map2d:satellite:f0:4/12/6", srcRgba)
    assert.deepEqual([...satOut], [...srcRgba])

    const darkOut = gradeTileRgba("map2d:darkblue:f0:4/12/6", srcRgba)
    assert.equal(darkOut[3], 255)
    assert.equal(darkOut[7], 180)
    assert.ok(darkOut[0]! < 160 && darkOut[1]! < 200, "darkblue theme must darken bright land tile")
  })

  it("enforces zero eager static imports of Map2D UI/catalogs/worker and uses subsetted CJK font", () => {
    const staticChecks: Array<[string, RegExp[]]> = [
      ["components/LayerList.tsx", [/from\s+["']@\/components\/map2d\/WhaleMap2dLayerTree["']/]],
      ["components/ComponentRail.tsx", [/from\s+["']@\/components\/map2d\/WhaleMap2dResourceRail["']/]],
      [
        "components/InspectorPanel.tsx",
        [
          /from\s+["']@\/components\/inspector\/WhaleMap2dInspectorSection["']/,
          /from\s+["']@\/components\/map2d\/WhaleMap2dLayerTree["']/,
          /from\s+["']@\/lib\/chinaAdminCatalog["']/,
          /from\s+["']@\/components\/inspector\/LuaCodeMirrorEditor["']/,
          /from\s+["']@\/components\/modals\/ScriptCodeEditorModal["']/,
        ],
      ],
      [
        "components/EditorViewport.tsx",
        [
          /^import\s+(?!type\b).*WhaleMap2dEditHud/m,
          /^import\s+(?!type\b).*WhaleMap2dViewportOverlay/m,
        ],
      ],
      [
        "components/SceneEditor.tsx",
        [
          /^import\s+(?!type\b).*Map2dImageryImportDialog/m,
          /^import\s+(?!type\b).*inspectModelManifestFromUrl/m,
        ],
      ],
      [
        "lib/map2dAssetPump.ts",
        [/from\s+["'][^"']*(map2dGisCore|map2d_gis_worker)[^"']*["']/],
      ],
      [
        "lib/map2dGisWorkerClient.ts",
        [/from\s+["'][^"']*(map2dGisCore|map2d_gis_worker)[^"']*["']/],
      ],
    ]
    for (const [relPath, forbidden] of staticChecks) {
      const content = fs.readFileSync(path.join(srcRoot, relPath), "utf8")
      for (const pattern of forbidden) {
        assert.ok(
          !pattern.test(content),
          `${relPath} must not statically import matching ${pattern}`,
        )
      }
    }

    // Verify subsetted CJK font is valid OpenType, compact, and wired in both renderers.
    const subsetFontPath = path.join(srcRoot, "vendor/data-wind/fonts/NotoSansSC-Subset.otf")
    assert.ok(fs.existsSync(subsetFontPath), "NotoSansSC-Subset.otf must exist")
    const fontBuf = fs.readFileSync(subsetFontPath)
    assert.equal(fontBuf.subarray(0, 4).toString("ascii"), "OTTO")
    assert.ok(fontBuf.byteLength < 2.5 * 1024 * 1024)

    const twinSrc = fs.readFileSync(path.join(srcRoot, "lib/twinRenderer.ts"), "utf8")
    const chartSrc = fs.readFileSync(path.join(srcRoot, "charts/renderer.ts"), "utf8")
    assert.ok(twinSrc.includes("NotoSansSC-Subset.otf?url"))
    assert.ok(chartSrc.includes("NotoSansSC-Subset.otf?url"))

    // If dist/index.html has been built, verify lazy chunks are NOT eagerly modulepreloaded.
    const distHtmlPath = path.join(editorRoot, "dist/index.html")
    if (fs.existsSync(distHtmlPath)) {
      const html = fs.readFileSync(distHtmlPath, "utf8")
      for (const lazyChunk of [
        "WhaleMap2d",
        "chinaAdminCatalog",
        "map2dGis",
        "map2d_gis_worker",
        "vendor-codemirror",
        "LuaCodeMirrorEditor",
        "SceneEditor",
      ]) {
        assert.ok(
          !html.includes(lazyChunk),
          `dist/index.html must not eagerly preload lazy chunk ${lazyChunk}`,
        )
      }

      // Verify dist/assets/*.js has ZERO circular static ES module import cycles (prevents TDZ crashes).
      const assetsDir = path.join(editorRoot, "dist/assets")
      if (fs.existsSync(assetsDir)) {
        const jsFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith(".js"))
        const adj = new Map<string, Set<string>>()
        for (const f of jsFiles) {
          const text = fs.readFileSync(path.join(assetsDir, f), "utf8")
          const imps = new Set<string>()
          for (const m of text.matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g)) {
            if (m[1]) imps.add(m[1])
          }
          adj.set(f, imps)
        }
        const color = new Map<string, 0 | 1 | 2>()
        const stack: string[] = []
        const cycles: string[] = []
        const visit = (node: string) => {
          color.set(node, 1)
          stack.push(node)
          for (const next of adj.get(node) ?? []) {
            if (!adj.has(next)) continue
            const c = color.get(next) ?? 0
            if (c === 1) {
              cycles.push([...stack.slice(stack.indexOf(next)), next].join(" -> "))
            } else if (c === 0) {
              visit(next)
            }
          }
          stack.pop()
          color.set(node, 2)
        }
        for (const f of jsFiles) {
          if ((color.get(f) ?? 0) === 0) visit(f)
        }
        assert.deepEqual(cycles, [], `dist/assets/*.js must have zero circular ES module imports`)
      }
    }
  })
})
