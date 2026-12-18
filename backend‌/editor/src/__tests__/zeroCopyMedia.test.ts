import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  CanvasVideoTextures,
  invalidateStaticImageUpload,
  needsStaticImageUpload,
  requiresCpuImageDecode,
  syncCanvasImages,
  uploadStaticImageToSurface,
  type ImageSurface,
  type StaticImageUploadMode,
} from "@/lib/canvasImages"
import {
  collectDocumentCpuRequiredImageKeys,
  collectDocumentImageUploadHints,
  collectDynamicGisCameraTilesWithCpuHints,
  normalizeObj3Header,
  TwinCanvasHost,
  type TwinBoardInput,
  type TwinDocumentInput,
} from "@/lib/twinRenderer"
import { MEDIA_SAMPLE_PATHS } from "@/media/mediaSamples"
import { MediaRuntimeManager, type MediaRuntimeHost } from "@/media/mediaRuntime"

describe("zero-copy media and binary upload paths", () => {
  it("normalizes obj3 magic bytes in-place without cloning the model buffer", () => {
    const obj3Buf = new Uint8Array([
      0x6f, 0x62, 0x6a, 0x33, 0x02, 0x00, 0x00, 0x00,
      0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x41, 0x42,
    ])
    const res = normalizeObj3Header(obj3Buf)
    assert.equal(res.normalized, true)
    assert.strictEqual(res.bytes, obj3Buf, "obj3 normalization must mutate owned buffer in place")
    assert.deepEqual(Array.from(obj3Buf.slice(0, 4)), [0x67, 0x6c, 0x54, 0x46])
    assert.deepEqual(Array.from(obj3Buf.slice(20)), [0x41, 0x42])

    const glbBuf = new Uint8Array(20)
    glbBuf.set([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00], 0)
    const passthrough = normalizeObj3Header(glbBuf)
    assert.equal(passthrough.normalized, false)
    assert.strictEqual(passthrough.bytes, glbBuf)
  })

  it("MediaRuntimeManager skips getImageData via registerExternalCanvas for opaque canvas frames and falls back for transparentBlack", async () => {
    const prevDoc = globalThis.document
    const prevRaf = globalThis.requestAnimationFrame
    const prevCancelRaf = globalThis.cancelAnimationFrame
    let rafId = 1
    let rafQueue: Array<FrameRequestCallback> = []
    let getImageDataCalls = 0
    const mockCtx = {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      filter: "none",
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      arc() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      stroke() {},
      fill() {},
      fillText() {},
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      drawImage() {},
      createLinearGradient() {
        return { addColorStop() {} }
      },
      createRadialGradient() {
        return { addColorStop() {} }
      },
      getImageData(_x: number, _y: number, w: number, h: number) {
        getImageDataCalls += 1
        return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }
      },
    }
    ;(globalThis as Record<string, unknown>).document = {
      createElement(tag: string) {
        assert.equal(tag, "canvas")
        return {
          width: 0,
          height: 0,
          getContext() {
            return mockCtx
          },
        }
      },
    }
    ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafId++
    }
    ;(globalThis as Record<string, unknown>).cancelAnimationFrame = () => {
      rafQueue = []
    }

    try {
      const externalCanvases: string[] = []
      const cpuImages: string[] = []
      const hostOpaque: MediaRuntimeHost = {
        registerImage(key) {
          cpuImages.push(key)
        },
        registerExternalCanvas(key, canvas, premultiplied) {
          assert.equal(premultiplied, true)
          assert.ok(canvas.width > 0 && canvas.height > 0)
          externalCanvases.push(key)
        },
        updateMediaRuntime() {},
      }
      const mgrOpaque = new MediaRuntimeManager(
        () => hostOpaque,
        () => {},
      )
      mgrOpaque.sync(
        [
          {
            id: "video-zero-copy",
            media: {
              kind: "video",
              srcs: [MEDIA_SAMPLE_PATHS.video],
              transparentBlack: false,
            } as NonNullable<Parameters<MediaRuntimeManager["sync"]>[0][number]["media"]>,
          },
        ],
        true,
      )
      assert.ok(rafQueue.length > 0, "procedural video must schedule rAF tick")
      rafQueue.shift()!(100)
      assert.deepEqual(externalCanvases, ["video-zero-copy"])
      assert.equal(cpuImages.length, 0)
      assert.equal(getImageDataCalls, 0)
      mgrOpaque.dispose()

      const mgrFallback = new MediaRuntimeManager(
        () => hostOpaque,
        () => {},
      )
      mgrFallback.sync(
        [
          {
            id: "video-transparent-black",
            media: {
              kind: "video",
              srcs: [MEDIA_SAMPLE_PATHS.video],
              transparentBlack: true,
            } as NonNullable<Parameters<MediaRuntimeManager["sync"]>[0][number]["media"]>,
          },
        ],
        true,
      )
      assert.ok(rafQueue.length > 0)
      rafQueue.shift()!(200)
      assert.deepEqual(cpuImages, ["video-transparent-black"])
      assert.equal(getImageDataCalls, 1)
      mgrFallback.dispose()
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf
      ;(globalThis as Record<string, unknown>).cancelAnimationFrame = prevCancelRaf
    }
  })

  it("CanvasVideoTextures prefers register_external_video without getImageData when poster fallback is absent", () => {
    const prevDoc = globalThis.document
    const prevRaf = globalThis.requestAnimationFrame
    const prevCancelRaf = globalThis.cancelAnimationFrame
    let scheduledCb: FrameRequestCallback | undefined
    let getImageDataCalls = 0
    const mockCtx = {
      clearRect() {},
      drawImage() {},
      getImageData(_x: number, _y: number, w: number, h: number) {
        getImageDataCalls += 1
        return { data: new Uint8ClampedArray(w * h * 4) }
      },
    }
    ;(globalThis as Record<string, unknown>).document = {
      createElement(tag: string) {
        if (tag === "video") {
          return {
            muted: false,
            defaultMuted: false,
            loop: false,
            playsInline: false,
            autoplay: false,
            preload: "",
            paused: false,
            ended: false,
            readyState: 4,
            videoWidth: 640,
            videoHeight: 360,
            currentTime: 0.25,
            src: "",
            setAttribute() {},
            addEventListener() {},
            removeEventListener() {},
            removeAttribute() {},
            pause() {},
            load() {},
            play: () => Promise.resolve(),
          }
        }
        return {
          width: 0,
          height: 0,
          getContext() {
            return mockCtx
          },
        }
      },
    }
    ;(globalThis as Record<string, unknown>).requestAnimationFrame = (cb: FrameRequestCallback) => {
      scheduledCb = cb
      return 1
    }
    ;(globalThis as Record<string, unknown>).cancelAnimationFrame = () => {
      scheduledCb = undefined
    }

    try {
      const externalVideoKeys: string[] = []
      const cpuVideoKeys: string[] = []
      const surface: ImageSurface = {
        register_image(key) {
          cpuVideoKeys.push(key)
        },
        register_external_video(key, video, premultiplied) {
          assert.equal(premultiplied, true)
          assert.equal(video.videoWidth, 640)
          externalVideoKeys.push(key)
        },
      }
      const registry = new CanvasVideoTextures()
      registry.sync(
        new Map([
          ["video://live", "/assets/live.mp4"],
          ["/kits/whaletwin/assets/map-realistic-hud.webm", "/kits/whaletwin/assets/map-realistic-hud.webm"],
        ]),
        () => surface,
      )
      const runScheduled = scheduledCb as FrameRequestCallback | undefined
      assert.ok(runScheduled)
      runScheduled(100)
      assert.deepEqual(externalVideoKeys, ["video://live"])
      assert.deepEqual(cpuVideoKeys, ["/kits/whaletwin/assets/map-realistic-hud.webm"])
      assert.equal(getImageDataCalls, 1, "only poster-fallback transparent WebM should fall back to 2D getImageData")
      registry.dispose()
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).requestAnimationFrame = prevRaf
      ;(globalThis as Record<string, unknown>).cancelAnimationFrame = prevCancelRaf
    }
  })

  it("syncCanvasImages prefers createImageBitmap -> register_external_bitmap and routes CPU-required 3D/SVG textures to CPU fallback", async () => {
    const prevDoc = globalThis.document
    const prevImage = globalThis.Image
    const prevFetch = globalThis.fetch
    const prevCreateBitmap = globalThis.createImageBitmap

    let imageCtorCalls = 0
    let getImageDataCalls = 0
    const createdBitmaps: Array<{ width: number; height: number; closed: boolean; source?: unknown }> = []

    const mockCtx = {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      drawImage() {},
      getImageData(_x: number, _y: number, w: number, h: number) {
        getImageDataCalls += 1
        return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }
      },
    }
    ;(globalThis as Record<string, unknown>).document = {
      createElement(tag: string) {
        assert.equal(tag, "canvas")
        return { width: 0, height: 0, getContext: () => mockCtx }
      },
    }
    ;(globalThis as Record<string, unknown>).Image = class MockImage {
      crossOrigin = ""
      naturalWidth = 64
      naturalHeight = 32
      width = 64
      height = 32
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        imageCtorCalls += 1
      }
      set src(_val: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    ;(globalThis as Record<string, unknown>).fetch = async (input: unknown) => {
      const url = String(input)
      if (url.includes("server-svg")) {
        return {
          ok: true,
          status: 200,
          headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "image/svg+xml" : null) },
          blob: async () => ({ type: "image/svg+xml" }),
        }
      }
      if (url.includes("fetch-fail")) {
        return { ok: false, status: 500, headers: { get: () => null }, blob: async () => ({ type: "image/png" }) }
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (k: string) => (k.toLowerCase() === "content-type" ? "image/webp" : null) },
        blob: async () => ({ type: "image/webp", url }),
      }
    }
    ;(globalThis as Record<string, unknown>).createImageBitmap = async (
      source: unknown,
      opts?: { resizeWidth?: number; resizeHeight?: number },
    ) => {
      if (opts?.resizeWidth && opts?.resizeHeight) {
        const resized = {
          width: opts.resizeWidth,
          height: opts.resizeHeight,
          closed: false,
          source,
          close() {
            this.closed = true
          },
        }
        createdBitmaps.push(resized)
        return resized
      }
      const url = String((source as { url?: string })?.url ?? "")
      const dims = url.includes("huge-8k") ? { w: 8192, h: 4096 } : { w: 512, h: 256 }
      const bmp = {
        width: dims.w,
        height: dims.h,
        closed: false,
        source,
        close() {
          this.closed = true
        },
      }
      createdBitmaps.push(bmp)
      return bmp
    }

    try {
      const bitmapUploads: Array<{ key: string; w: number; h: number; premultiplied: boolean }> = []
      const cpuUploads: string[] = []
      const surface: ImageSurface = {
        register_image(key) {
          cpuUploads.push(key)
        },
        register_external_bitmap(key, bitmap, premultiplied) {
          if (key === "/assets/throw-external.png") {
            throw new Error("simulated gpu copy rejection")
          }
          bitmapUploads.push({ key, w: bitmap.width, h: bitmap.height, premultiplied })
        },
      }

      const uploaded = new Set<string>()
      const urls = new Map<string, string>([
        ["/assets/dashboard/hero.webp", "/assets/dashboard/hero.webp"],
        ["/assets/huge-8k.webp", "/assets/huge-8k.webp"],
        ["/kits/map3d/textures/110000/dem.png", "/kits/map3d/textures/110000/dem.png"],
        ["/kits/materials/textures/brick_n.webp", "/kits/materials/textures/brick_n.webp"],
        ["/kits/panorama/clear.webp", "/kits/panorama/clear.webp"],
        ["/assets/logo.svg", "/assets/logo.svg"],
        ["/assets/server-svg-opaque", "/assets/server-svg-opaque"],
        ["/assets/fetch-fail.png", "/assets/fetch-fail.png"],
        ["/assets/throw-external.png", "/assets/throw-external.png"],
        ["/api/project-assets/opaque-pbr-normal", "/api/project-assets/opaque-pbr-normal"],
      ])
      const cpuRequired = new Set<string>(["/api/project-assets/opaque-pbr-normal"])

      syncCanvasImages(urls, uploaded, () => surface, cpuRequired)
      await new Promise((r) => setTimeout(r, 30))

      assert.deepEqual(bitmapUploads, [
        { key: "/assets/dashboard/hero.webp", w: 512, h: 256, premultiplied: true },
        { key: "/assets/huge-8k.webp", w: 4096, h: 2048, premultiplied: true },
      ])
      // Oversized 8192x4096 intermediate bitmap must be closed after resizing to 4096x2048.
      const hugeIntermediate = createdBitmaps.find((b) => b.width === 8192)
      assert.ok(hugeIntermediate?.closed, "oversized intermediate ImageBitmap must be closed")

      // Rejected register_external_bitmap must close its bitmap and fall back to CPU.
      const thrownBmp = createdBitmaps.find(
        (b) => String((b.source as { url?: string })?.url ?? "").includes("throw-external"),
      )
      assert.ok(thrownBmp?.closed, "bitmap rejected by register_external_bitmap must be closed")

      const expectedCpu = [
        "/kits/map3d/textures/110000/dem.png",
        "/kits/materials/textures/brick_n.webp",
        "/kits/panorama/clear.webp",
        "/assets/logo.svg",
        "/assets/server-svg-opaque",
        "/assets/fetch-fail.png",
        "/assets/throw-external.png",
        "/api/project-assets/opaque-pbr-normal",
      ].sort()
      assert.deepEqual([...cpuUploads].sort(), expectedCpu)
      assert.equal(getImageDataCalls, expectedCpu.length)
      assert.equal(imageCtorCalls, expectedCpu.length)

      // Pure zero-copy upload must not construct HTMLImageElement or call getImageData.
      const beforeImages = imageCtorCalls
      const beforeGetData = getImageDataCalls
      const cleanUploaded = new Set<string>()
      uploadStaticImageToSurface(
        "https://tiles.example.com/{z}/{x}/{y}.png",
        "https://tiles.example.com/4/13/6.png",
        cleanUploaded,
        () => surface,
      )
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(imageCtorCalls, beforeImages)
      assert.equal(getImageDataCalls, beforeGetData)
      assert.ok(
        bitmapUploads.some((u) => u.key === "https://tiles.example.com/{z}/{x}/{y}.png"),
        "GIS template alias should upload via zero-copy ImageBitmap",
      )

      // Mid-flight surface swap/dispose must close the decoded bitmap without leaking or falling back.
      let activeSurface: ImageSurface | undefined = surface
      const swapUploaded = new Set<string>()
      let resolveDelayedFetch: ((v: unknown) => void) | undefined
      ;(globalThis as Record<string, unknown>).fetch = () =>
        new Promise((resolve) => {
          resolveDelayedFetch = resolve
        })
      uploadStaticImageToSurface("/assets/midflight.webp", "/assets/midflight.webp", swapUploaded, () => activeSurface)
      activeSurface = undefined
      resolveDelayedFetch?.({
        ok: true,
        status: 200,
        headers: { get: () => "image/webp" },
        blob: async () => ({ type: "image/webp", url: "/assets/midflight.webp" }),
      })
      await new Promise((r) => setTimeout(r, 20))
      const midflightBmp = createdBitmaps.find(
        (b) => String((b.source as { url?: string })?.url ?? "").includes("midflight"),
      )
      assert.ok(midflightBmp?.closed, "mid-flight disposed surface must close decoded ImageBitmap")
      assert.equal(swapUploaded.has("/assets/midflight.webp"), false)
      assert.equal(imageCtorCalls, beforeImages, "disposed surface must not trigger CPU fallback")
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).Image = prevImage
      ;(globalThis as Record<string, unknown>).fetch = prevFetch
      ;(globalThis as Record<string, unknown>).createImageBitmap = prevCreateBitmap
    }
  })

  it("collectDocumentCpuRequiredImageKeys marks PBR/terrain/panorama/graded-GIS as CPU and leaves identity GIS & 2D images zero-copy", () => {
    assert.equal(requiresCpuImageDecode("/assets/photo.webp", "/assets/photo.webp"), false)
    assert.equal(requiresCpuImageDecode("/kits/map3d/textures/100000/albedo.webp", "/kits/map3d/textures/100000/albedo.webp"), true)
    assert.equal(requiresCpuImageDecode("/assets/terrain_heightmap.png", "/assets/terrain_heightmap.png"), true)
    assert.equal(requiresCpuImageDecode("/api/project-assets/id1/image/svg+xml", "/api/project-assets/id1/image/svg+xml"), true)

    const board: TwinBoardInput = {
      id: "board-1",
      name: "Test",
      scene: {
        schemaVersion: 2,
        view: "scene",
        sky: {
          hdriUrl: "/api/project-assets/sky-pano",
          clouds: { densityMapUrl: "/api/project-assets/cloud-density" },
        },
        materials: [
          {
            id: "mat-1",
            name: "Brick",
            kind: "pbr",
            pbr: {
              albedoTextureUrl: "/api/project-assets/pbr-albedo",
              normalTextureUrl: "/api/project-assets/pbr-normal",
            },
          },
        ],
        nodes: [
          {
            id: "n-terrain",
            name: "Terrain",
            kind: "terrain",
            props: { heightmapUrl: "/api/project-assets/hm-opaque" },
          },
          {
            id: "n-gis-id",
            name: "Identity GIS",
            kind: "gisImagery",
            props: {
              urlTemplate: "https://identity.tiles.test/{z}/{x}/{y}.png",
              brightness: 1,
              contrast: 1,
              hue: 0,
              saturation: 1,
            },
          },
          {
            id: "n-gis-graded",
            name: "Graded GIS",
            kind: "gisImagery",
            props: {
              urlTemplate: "https://graded.tiles.test/{z}/{x}/{y}.png",
              brightness: 1.4,
            },
          },
        ],
        cuboids: [],
      } as TwinBoardInput["scene"],
    }

    const cpuKeys = collectDocumentCpuRequiredImageKeys({ activeBoard: board })
    assert.equal(cpuKeys.has("/api/project-assets/sky-pano"), true)
    assert.equal(cpuKeys.has("/api/project-assets/pbr-albedo"), true)
    assert.equal(cpuKeys.has("/api/project-assets/pbr-normal"), true)
    assert.equal(cpuKeys.has("/api/project-assets/hm-opaque"), true)
    assert.equal(cpuKeys.has("https://graded.tiles.test/{z}/{x}/{y}.png"), true)
    assert.equal(
      [...cpuKeys].some((k) => k.startsWith("https://graded.tiles.test/") && !k.includes("{z}")),
      true,
      "non-identity graded GIS concrete tiles must require CPU pixels",
    )

    assert.equal(cpuKeys.has("/api/project-assets/cloud-density"), false)
    assert.equal(cpuKeys.has("https://identity.tiles.test/{z}/{x}/{y}.png"), false)
    assert.equal(
      [...cpuKeys].some((k) => k.startsWith("https://identity.tiles.test/")),
      false,
      "identity GIS imagery tiles must stay eligible for zero-copy ImageBitmap GPU upload",
    )
  })

  it("uses straight-alpha ImageBitmap for 3D-only markers/GIS, premultiplied for 2D, catches extra_props, and live-upgrades bitmap keys to CPU", async () => {
    const prevDoc = globalThis.document
    const prevImage = globalThis.Image
    const prevFetch = globalThis.fetch
    const prevCreateBitmap = globalThis.createImageBitmap

    const mockCtx = {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      drawImage() {},
      getImageData(_x: number, _y: number, w: number, h: number) {
        return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }
      },
    }
    ;(globalThis as Record<string, unknown>).document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => mockCtx }),
    }
    ;(globalThis as Record<string, unknown>).Image = class MockImage {
      crossOrigin = ""
      naturalWidth = 64
      naturalHeight = 64
      width = 64
      height = 64
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_val: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    ;(globalThis as Record<string, unknown>).fetch = async (input: unknown) => ({
      ok: true,
      status: 200,
      headers: { get: () => "image/png" },
      blob: async () => ({ type: "image/png", url: String(input) }),
    })
    const createBitmapOpts: Array<{ url: string; premultiplyAlpha?: string }> = []
    ;(globalThis as Record<string, unknown>).createImageBitmap = async (
      source: unknown,
      opts?: { premultiplyAlpha?: string },
    ) => {
      createBitmapOpts.push({
        url: String((source as { url?: string })?.url ?? ""),
        premultiplyAlpha: opts?.premultiplyAlpha,
      })
      return { width: 256, height: 256, close() {} }
    }

    try {
      // 1. Verify document upload hints for extra_props, 3D-only straight alpha, and 2D+3D overlap.
      const board: TwinBoardInput = {
        id: "board-hints",
        name: "Hints",
        settings: {
          widthPx: 1920,
          heightPx: 1080,
          backgroundEnabled: true,
          backgroundMediaUrl: "/api/project-assets/shared-2d-3d-icon",
        } as TwinBoardInput["settings"],
        scene: {
          schemaVersion: 2,
          view: "scene",
          nodes: [
            {
              id: "n-prim-decal",
              name: "Decal",
              kind: "primitive",
              props: {
                decalTextureUrl: "/api/project-assets/decal-albedo",
                decalNormalTextureUrl: "/api/project-assets/decal-normal",
                mapDemUrl: "/api/project-assets/custom-dem",
              },
            },
            {
              id: "n-marker-only3d",
              name: "3D Marker",
              kind: "marker",
              props: {
                states: [
                  { stateId: "default", bodyUrl: "/api/project-assets/marker-3d-only" },
                  { stateId: "shared", bodyUrl: "/api/project-assets/shared-2d-3d-icon" },
                ],
              },
            },
            {
              id: "n-gis-id",
              name: "Identity GIS",
              kind: "gisImagery",
              props: {
                urlTemplate: "https://straight.tiles.test/{z}/{x}/{y}.png",
                brightness: 1,
                contrast: 1,
                hue: 0,
                saturation: 1,
              },
            },
          ],
          cuboids: [],
        } as TwinBoardInput["scene"],
      }

      const hints = collectDocumentImageUploadHints({ activeBoard: board })
      assert.equal(hints.cpuRequiredKeys.has("/api/project-assets/decal-normal"), true)
      assert.equal(hints.cpuRequiredKeys.has("/api/project-assets/custom-dem"), true)
      assert.equal(
        hints.cpuRequiredKeys.has("/api/project-assets/shared-2d-3d-icon"),
        true,
        "URL shared between 2D egui and 3D marker must promote to CPU decode",
      )
      assert.equal(hints.straightAlphaKeys.has("/api/project-assets/shared-2d-3d-icon"), false)
      assert.equal(hints.straightAlphaKeys.has("/api/project-assets/marker-3d-only"), true)
      assert.equal(hints.straightAlphaKeys.has("/api/project-assets/decal-albedo"), true)
      assert.equal(hints.straightAlphaKeys.has("https://straight.tiles.test/{z}/{x}/{y}.png"), true)

      // 2. Verify premultiplyAlpha option & live GPU->CPU upgrade via uploadedCpuKeys.
      const bitmapCalls: Array<{ key: string; premultiplied: boolean }> = []
      const cpuCalls: string[] = []
      const surface: ImageSurface = {
        register_image(key) {
          cpuCalls.push(key)
        },
        register_external_bitmap(key, _bitmap, premultiplied) {
          bitmapCalls.push({ key, premultiplied })
        },
      }
      const uploaded = new Set<string>()
      const uploadedCpu = new Set<string>()
      const tileUrl = "https://live.tiles.test/4/10/5.png"
      const twoDUrl = "/assets/2d-overlay.png"
      const urls = new Map<string, string>([
        [twoDUrl, twoDUrl],
        [tileUrl, tileUrl],
      ])

      // First pass: identity GIS tile uploads as straight-alpha zero-copy ImageBitmap, 2D as premultiplied.
      syncCanvasImages(urls, uploaded, () => surface, undefined, {
        straightAlphaKeys: new Set([tileUrl]),
        uploadedCpuKeys: uploadedCpu,
      })
      await new Promise((r) => setTimeout(r, 25))

      assert.deepEqual(bitmapCalls, [
        { key: twoDUrl, premultiplied: true },
        { key: tileUrl, premultiplied: false },
      ])
      assert.deepEqual(createBitmapOpts, [
        { url: twoDUrl, premultiplyAlpha: "premultiply" },
        { url: tileUrl, premultiplyAlpha: "none" },
      ])
      assert.deepEqual(cpuCalls, [])

      // Second pass: live-toggle GIS brightness -> tile enters cpuRequiredKeys and upgrades to CPU!
      syncCanvasImages(urls, uploaded, () => surface, new Set([tileUrl]), {
        straightAlphaKeys: new Set(),
        uploadedCpuKeys: uploadedCpu,
      })
      await new Promise((r) => setTimeout(r, 25))
      assert.deepEqual(cpuCalls, [tileUrl])

      // Third pass: already upgraded to CPU -> must NOT re-upload redundantly.
      syncCanvasImages(urls, uploaded, () => surface, new Set([tileUrl]), {
        straightAlphaKeys: new Set(),
        uploadedCpuKeys: uploadedCpu,
      })
      await new Promise((r) => setTimeout(r, 25))
      assert.deepEqual(cpuCalls, [tileUrl])
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).Image = prevImage
      ;(globalThis as Record<string, unknown>).fetch = prevFetch
      ;(globalThis as Record<string, unknown>).createImageBitmap = prevCreateBitmap
    }
  })

  it("cancels stale async ImageBitmap uploads and rejections when superseded by live CPU upgrade, and records CPU fallback", async () => {
    const prevDoc = globalThis.document
    const prevImage = globalThis.Image
    const prevFetch = globalThis.fetch
    const prevCreateBitmap = globalThis.createImageBitmap

    const mockCtx = {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      drawImage() {},
      getImageData(_x: number, _y: number, w: number, h: number) {
        return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }
      },
    }
    ;(globalThis as Record<string, unknown>).document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => mockCtx }),
    }

    let triggerPendingImageLoad: (() => void) | undefined
    let deferNextImage = false
    let failNextImage = false
    let imageCtorCalls = 0
    ;(globalThis as Record<string, unknown>).Image = class MockImage {
      crossOrigin = ""
      naturalWidth = 64
      naturalHeight = 64
      width = 64
      height = 64
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor() {
        imageCtorCalls += 1
      }
      set src(_val: string) {
        if (deferNextImage) {
          deferNextImage = false
          triggerPendingImageLoad = () => this.onload?.()
          return
        }
        if (failNextImage) {
          failNextImage = false
          queueMicrotask(() => this.onerror?.())
          return
        }
        queueMicrotask(() => this.onload?.())
      }
    }

    const fetchResolvers = new Map<
      string,
      Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }>
    >()
    let fetchCalls = 0
    ;(globalThis as Record<string, unknown>).fetch = (input: unknown) => {
      const url = String(input)
      fetchCalls += 1
      if (url.includes("fallback-500")) {
        return Promise.resolve({
          ok: false,
          status: 500,
          headers: { get: () => null },
          blob: async () => ({ type: "image/png", url }),
        })
      }
      if (url.includes("deferred")) {
        return new Promise((resolve, reject) => {
          const list = fetchResolvers.get(url) ?? []
          list.push({ resolve, reject })
          fetchResolvers.set(url, list)
        })
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => "image/png" },
        blob: async () => ({ type: "image/png", url }),
      })
    }

    const createdBitmaps: Array<{ url: string; premultiplyAlpha?: string; closed: boolean }> = []
    ;(globalThis as Record<string, unknown>).createImageBitmap = async (
      source: unknown,
      opts?: { premultiplyAlpha?: string },
    ) => {
      const entry = {
        url: String((source as { url?: string })?.url ?? ""),
        premultiplyAlpha: opts?.premultiplyAlpha,
        closed: false,
      }
      createdBitmaps.push(entry)
      return {
        width: 128,
        height: 128,
        close() {
          entry.closed = true
        },
      }
    }

    try {
      const bitmapCalls: Array<{ key: string; premultiplied: boolean }> = []
      const cpuCalls: string[] = []
      const surface: ImageSurface = {
        register_image(key) {
          cpuCalls.push(key)
        },
        register_external_bitmap(key, _bmp, premultiplied) {
          bitmapCalls.push({ key, premultiplied })
        },
      }

      // Case 1: In-flight GPU-only bitmap is superseded by a live CPU upgrade that finishes first;
      // late resolution of the stale bitmap MUST close it and NOT call register_external_bitmap.
      const uploaded = new Set<string>()
      const uploadedCpu = new Set<string>()
      const uploadedModes = new Map<string, StaticImageUploadMode>()
      const raceUrl = "/assets/deferred-race-upgrade.png"

      uploadStaticImageToSurface(raceUrl, raceUrl, uploaded, () => surface, {
        straightAlphaKeys: new Set([raceUrl]),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      assert.equal(uploadedModes.get(raceUrl), "gpu-straight")

      // Live upgrade arrives while GPU bitmap fetch is still pending.
      uploadStaticImageToSurface(raceUrl, raceUrl, uploaded, () => surface, {
        cpuRequiredKeys: new Set([raceUrl]),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(cpuCalls, [raceUrl])
      assert.equal(uploadedCpu.has(raceUrl), true)
      assert.equal(uploadedModes.get(raceUrl), "cpu")

      // Now resolve the stale GPU bitmap fetch: must close bitmap without calling register_external_bitmap.
      fetchResolvers.get(raceUrl)?.shift()?.resolve({
        ok: true,
        status: 200,
        headers: { get: () => "image/png" },
        blob: async () => ({ type: "image/png", url: raceUrl }),
      })
      await new Promise((r) => setTimeout(r, 20))

      assert.deepEqual(bitmapCalls, [], "stale bitmap must never clobber completed CPU upgrade")
      const staleBmp = createdBitmaps.find((b) => b.url === raceUrl)
      assert.ok(staleBmp?.closed, "superseded stale ImageBitmap must be closed to avoid GPU leak")
      assert.equal(uploadedCpu.has(raceUrl), true)
      assert.equal(uploadedModes.get(raceUrl), "cpu")

      // Case 2: Older GPU fetch rejects while newer CPU upgrade is still in-flight;
      // stale rejection must NOT roll back state or spawn a duplicate CPU fallback.
      const rejectRaceUrl = "/assets/deferred-reject-race.png"
      uploadStaticImageToSurface(rejectRaceUrl, rejectRaceUrl, uploaded, () => surface, {
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      const imagesBeforeUpgrade = imageCtorCalls
      deferNextImage = true
      uploadStaticImageToSurface(rejectRaceUrl, rejectRaceUrl, uploaded, () => surface, {
        cpuRequiredKeys: new Set([rejectRaceUrl]),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      assert.equal(imageCtorCalls, imagesBeforeUpgrade + 1)

      // Reject stale GPU fetch while CPU decode is still pending.
      fetchResolvers.get(rejectRaceUrl)?.shift()?.reject(new Error("network aborted"))
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(uploaded.has(rejectRaceUrl), true, "stale rejection must not remove active key")
      assert.equal(uploadedCpu.has(rejectRaceUrl), true, "stale rejection must not clear newer CPU flag")
      assert.equal(uploadedModes.get(rejectRaceUrl), "cpu")
      assert.equal(imageCtorCalls, imagesBeforeUpgrade + 1, "stale rejection must not spawn duplicate CPU fallback")

      // Finish newer CPU upgrade.
      triggerPendingImageLoad?.()
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(cpuCalls, [raceUrl, rejectRaceUrl])
      assert.equal(uploadedCpu.has(rejectRaceUrl), true)
      assert.equal(uploadedModes.get(rejectRaceUrl), "cpu")

      // Case 3: GPU decode fails and succeeds via CPU fallback -> must record key as CPU-uploaded
      // so later CPU/GPU requests skip redundant fetches/uploads.
      const fallbackUrl = "/assets/fallback-500.png"
      uploadStaticImageToSurface(fallbackUrl, fallbackUrl, uploaded, () => surface, {
        straightAlphaKeys: new Set([fallbackUrl]),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(cpuCalls, [raceUrl, rejectRaceUrl, fallbackUrl])
      assert.equal(uploadedCpu.has(fallbackUrl), true, "successful CPU fallback must record key in uploadedCpuKeys")
      assert.equal(uploadedModes.get(fallbackUrl), "cpu", "successful CPU fallback must record cpu mode")
      assert.equal(
        needsStaticImageUpload(
          fallbackUrl,
          fallbackUrl,
          uploaded,
          { cpuRequiredKeys: new Set([fallbackUrl]), uploadedCpuKeys: uploadedCpu, uploadedModes },
          surface,
        ),
        false,
      )
      const fetchesAfterFallback = fetchCalls
      uploadStaticImageToSurface(fallbackUrl, fallbackUrl, uploaded, () => surface, {
        cpuRequiredKeys: new Set([fallbackUrl]),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      uploadStaticImageToSurface(fallbackUrl, fallbackUrl, uploaded, () => surface, {
        straightAlphaKeys: new Set(),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(fetchCalls, fetchesAfterFallback, "CPU-fallback key must not retry zero-copy fetch")
      assert.deepEqual(cpuCalls, [raceUrl, rejectRaceUrl, fallbackUrl])

      // Case 4: Failed CPU upgrade from committed gpu-straight rolls back to gpu-straight and allows retry.
      const rollbackUrl = "/assets/rollback-upgrade.png"
      uploadStaticImageToSurface(rollbackUrl, rollbackUrl, uploaded, () => surface, {
        straightAlphaKeys: new Set([rollbackUrl]),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(uploadedModes.get(rollbackUrl), "gpu-straight")
      failNextImage = true
      uploadStaticImageToSurface(rollbackUrl, rollbackUrl, uploaded, () => surface, {
        cpuRequiredKeys: new Set([rollbackUrl]),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(uploaded.has(rollbackUrl), true, "failed upgrade must preserve prior committed GPU upload")
      assert.equal(uploadedCpu.has(rollbackUrl), false, "failed CPU upgrade must clear uploadedCpuKeys")
      assert.equal(uploadedModes.get(rollbackUrl), "gpu-straight", "failed upgrade must restore committed mode")
      assert.equal(
        needsStaticImageUpload(
          rollbackUrl,
          rollbackUrl,
          uploaded,
          { cpuRequiredKeys: new Set([rollbackUrl]), uploadedCpuKeys: uploadedCpu, uploadedModes },
          surface,
        ),
        true,
        "failed CPU upgrade must remain eligible for retry",
      )
      // Retrying the CPU upgrade now succeeds cleanly.
      uploadStaticImageToSurface(rollbackUrl, rollbackUrl, uploaded, () => surface, {
        cpuRequiredKeys: new Set([rollbackUrl]),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(cpuCalls, [raceUrl, rejectRaceUrl, fallbackUrl, rollbackUrl])
      assert.equal(uploadedCpu.has(rollbackUrl), true)
      assert.equal(uploadedModes.get(rollbackUrl), "cpu")
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).Image = prevImage
      ;(globalThis as Record<string, unknown>).fetch = prevFetch
      ;(globalThis as Record<string, unknown>).createImageBitmap = prevCreateBitmap
    }
  })

  it("re-uploads static images on gpu-straight <-> gpu-premul alpha transitions and cancels superseded in-flight flips", async () => {
    const prevFetch = globalThis.fetch
    const prevCreateBitmap = globalThis.createImageBitmap

    const deferredFetches = new Map<string, Array<(v: unknown) => void>>()
    const createBitmapOpts: Array<{ url: string; premultiplyAlpha?: string; closed: boolean }> = []
    ;(globalThis as Record<string, unknown>).fetch = (input: unknown) => {
      const url = String(input)
      if (url.includes("slow-flip")) {
        return new Promise((resolve) => {
          const list = deferredFetches.get(url) ?? []
          list.push(resolve)
          deferredFetches.set(url, list)
        })
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => "image/png" },
        blob: async () => ({ type: "image/png", url }),
      })
    }
    ;(globalThis as Record<string, unknown>).createImageBitmap = async (
      source: unknown,
      opts?: { premultiplyAlpha?: string },
    ) => {
      const rec = {
        url: String((source as { url?: string })?.url ?? ""),
        premultiplyAlpha: opts?.premultiplyAlpha,
        closed: false,
      }
      createBitmapOpts.push(rec)
      return {
        width: 256,
        height: 256,
        close() {
          rec.closed = true
        },
      }
    }

    try {
      const bitmapCalls: Array<{ key: string; premultiplied: boolean }> = []
      const surface: ImageSurface = {
        register_image() {},
        register_external_bitmap(key, _bmp, premultiplied) {
          bitmapCalls.push({ key, premultiplied })
        },
      }

      const url = "/assets/switchable-icon.png"
      const urls = new Map([[url, url]])
      const uploaded = new Set<string>()
      const uploadedCpu = new Set<string>()
      const uploadedModes = new Map<string, StaticImageUploadMode>()

      // 1. Starts as 3D-only straight alpha (`bind_egui = false`).
      syncCanvasImages(urls, uploaded, () => surface, undefined, {
        straightAlphaKeys: new Set([url]),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(bitmapCalls, [{ key: url, premultiplied: false }])
      assert.equal(uploadedModes.get(url), "gpu-straight")

      // 2. Switches to 2D-only premultiplied alpha (`bind_egui = true`) -> MUST re-upload!
      assert.equal(
        needsStaticImageUpload(
          url,
          url,
          uploaded,
          { straightAlphaKeys: new Set(), uploadedCpuKeys: uploadedCpu, uploadedModes },
          surface,
        ),
        true,
      )
      syncCanvasImages(urls, uploaded, () => surface, undefined, {
        straightAlphaKeys: new Set(),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(bitmapCalls, [
        { key: url, premultiplied: false },
        { key: url, premultiplied: true },
      ])
      assert.equal(uploadedModes.get(url), "gpu-premul")

      // 3. Repeated 2D-only sync -> must NOT re-upload redundantly.
      assert.equal(
        needsStaticImageUpload(
          url,
          url,
          uploaded,
          { straightAlphaKeys: new Set(), uploadedCpuKeys: uploadedCpu, uploadedModes },
          surface,
        ),
        false,
      )
      syncCanvasImages(urls, uploaded, () => surface, undefined, {
        straightAlphaKeys: new Set(),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(bitmapCalls.length, 2)

      // 4. Switches back to 3D-only straight alpha -> MUST re-upload straight alpha!
      syncCanvasImages(urls, uploaded, () => surface, undefined, {
        straightAlphaKeys: new Set([url]),
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(bitmapCalls, [
        { key: url, premultiplied: false },
        { key: url, premultiplied: true },
        { key: url, premultiplied: false },
      ])
      assert.equal(uploadedModes.get(url), "gpu-straight")
      assert.deepEqual(
        createBitmapOpts.map((o) => o.premultiplyAlpha),
        ["none", "premultiply", "none"],
      )

      // 5. Works even when caller passes only `uploaded` (no `uploadedModes` / `uploadedCpuKeys`).
      const minimalUploaded = new Set<string>()
      const minimalUrl = "/assets/minimal-switch.png"
      uploadStaticImageToSurface(minimalUrl, minimalUrl, minimalUploaded, () => surface, {
        straightAlphaKeys: new Set([minimalUrl]),
      })
      await new Promise((r) => setTimeout(r, 20))
      uploadStaticImageToSurface(minimalUrl, minimalUrl, minimalUploaded, () => surface, {
        straightAlphaKeys: new Set(),
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(
        bitmapCalls.filter((c) => c.key === minimalUrl),
        [
          { key: minimalUrl, premultiplied: false },
          { key: minimalUrl, premultiplied: true },
        ],
      )

      // 6. In-flight gpu-straight -> gpu-premul flip cancels stale slow straight bitmap,
      // and reverting an in-flight flip back to the already-committed mode cancels without re-uploading.
      const slowUrl = "/assets/slow-flip.png"
      const slowUploaded = new Set<string>()
      const slowModes = new Map<string, StaticImageUploadMode>()
      uploadStaticImageToSurface(slowUrl, slowUrl, slowUploaded, () => surface, {
        straightAlphaKeys: new Set([slowUrl]),
        uploadedModes: slowModes,
      })
      // Supersede with gpu-premul before slow straight fetch completes.
      uploadStaticImageToSurface(slowUrl, slowUrl, slowUploaded, () => surface, {
        straightAlphaKeys: new Set(),
        uploadedModes: slowModes,
      })
      const resolvers = deferredFetches.get(slowUrl) ?? []
      assert.equal(resolvers.length, 2)
      // Resolve newer premul first, then stale straight second.
      resolvers[1]!({
        ok: true,
        status: 200,
        headers: { get: () => "image/png" },
        blob: async () => ({ type: "image/png", url: slowUrl }),
      })
      await new Promise((r) => setTimeout(r, 20))
      resolvers[0]!({
        ok: true,
        status: 200,
        headers: { get: () => "image/png" },
        blob: async () => ({ type: "image/png", url: slowUrl }),
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(
        bitmapCalls.filter((c) => c.key === slowUrl),
        [{ key: slowUrl, premultiplied: true }],
      )
      const slowStraightBmp = createBitmapOpts.find(
        (b) => b.url === slowUrl && b.premultiplyAlpha === "none",
      )
      assert.ok(slowStraightBmp?.closed, "superseded slow straight-alpha bitmap must be closed")
      assert.equal(slowModes.get(slowUrl), "gpu-premul")

      // Start flipping back to straight, then revert to committed gpu-premul before fetch completes.
      uploadStaticImageToSurface(slowUrl, slowUrl, slowUploaded, () => surface, {
        straightAlphaKeys: new Set([slowUrl]),
        uploadedModes: slowModes,
      })
      uploadStaticImageToSurface(slowUrl, slowUrl, slowUploaded, () => surface, {
        straightAlphaKeys: new Set(),
        uploadedModes: slowModes,
      })
      assert.equal(slowModes.get(slowUrl), "gpu-premul")
      const cancelledFlipResolver = (deferredFetches.get(slowUrl) ?? [])[2]
      assert.ok(cancelledFlipResolver)
      cancelledFlipResolver({
        ok: true,
        status: 200,
        headers: { get: () => "image/png" },
        blob: async () => ({ type: "image/png", url: slowUrl }),
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(
        bitmapCalls.filter((c) => c.key === slowUrl),
        [{ key: slowUrl, premultiplied: true }],
        "reverted in-flight alpha flip must not upload after cancellation",
      )

      // 7. Verify collectDocumentImageUploadHints supports extraBoards overlap (board transition).
      const prev2dBoard: TwinBoardInput = {
        id: "board-prev-2d",
        name: "Prev2D",
        settings: {
          widthPx: 1920,
          heightPx: 1080,
          backgroundEnabled: true,
          backgroundMediaUrl: "/api/project-assets/transition-shared",
        } as TwinBoardInput["settings"],
        scene: { schemaVersion: 2, view: "board", cuboids: [] } as TwinBoardInput["scene"],
      }
      const next3dBoard: TwinBoardInput = {
        id: "board-next-3d",
        name: "Next3D",
        scene: {
          schemaVersion: 2,
          view: "scene",
          nodes: [
            {
              id: "n-m",
              name: "Marker",
              kind: "marker",
              props: { states: [{ stateId: "default", bodyUrl: "/api/project-assets/transition-shared" }] },
            },
          ],
          cuboids: [],
        } as TwinBoardInput["scene"],
      }
      const transitionHints = collectDocumentImageUploadHints({
        activeBoard: prev2dBoard,
        extraBoards: [next3dBoard],
      })
      assert.equal(transitionHints.cpuRequiredKeys.has("/api/project-assets/transition-shared"), true)
      assert.equal(transitionHints.straightAlphaKeys.has("/api/project-assets/transition-shared"), false)
    } finally {
      ;(globalThis as Record<string, unknown>).fetch = prevFetch
      ;(globalThis as Record<string, unknown>).createImageBitmap = prevCreateBitmap
    }
  })

  it("keeps 2D media slot keys premultiplied when sharing URLs with 3D straight-alpha nodes, tracks per-key URL changes, and reconciles dynamic GIS collisions", async () => {
    const prevDoc = globalThis.document
    const prevImage = globalThis.Image
    const prevFetch = globalThis.fetch
    const prevCreateBitmap = globalThis.createImageBitmap

    const mockCtx = {
      imageSmoothingEnabled: true,
      imageSmoothingQuality: "high",
      drawImage() {},
      getImageData(_x: number, _y: number, w: number, h: number) {
        return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }
      },
    }
    ;(globalThis as Record<string, unknown>).document = {
      createElement: () => ({ width: 0, height: 0, getContext: () => mockCtx }),
    }
    ;(globalThis as Record<string, unknown>).Image = class MockImage {
      crossOrigin = ""
      naturalWidth = 32
      naturalHeight = 32
      width = 32
      height = 32
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_val: string) {
        queueMicrotask(() => this.onload?.())
      }
    }

    const deferredFetches = new Map<string, Array<(v: unknown) => void>>()
    ;(globalThis as Record<string, unknown>).fetch = (input: unknown) => {
      const url = String(input)
      if (url.includes("slow-url-change")) {
        return new Promise((resolve) => {
          const list = deferredFetches.get(url) ?? []
          list.push(resolve)
          deferredFetches.set(url, list)
        })
      }
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: { get: () => "image/png" },
        blob: async () => ({ type: "image/png", url }),
      })
    }

    const createdBitmaps: Array<{ url: string; premultiplyAlpha?: string; closed: boolean }> = []
    ;(globalThis as Record<string, unknown>).createImageBitmap = async (
      source: unknown,
      opts?: { premultiplyAlpha?: string },
    ) => {
      const rec = {
        url: String((source as { url?: string })?.url ?? ""),
        premultiplyAlpha: opts?.premultiplyAlpha,
        closed: false,
      }
      createdBitmaps.push(rec)
      return {
        width: 128,
        height: 128,
        close() {
          rec.closed = true
        },
      }
    }

    try {
      const bitmapCalls: Array<{ key: string; urlHint?: string; premultiplied: boolean }> = []
      const cpuCalls: string[] = []
      const surface: ImageSurface = {
        register_image(key) {
          cpuCalls.push(key)
        },
        register_external_bitmap(key, _bmp, premultiplied) {
          bitmapCalls.push({ key, premultiplied })
        },
      }

      // 1. 2D media slot key (`img-1`) sharing a URL with a 3D marker straight-alpha key MUST
      // remain `gpu-premul` (`bind_egui = true`), while the 3D marker key stays `gpu-straight`.
      const sharedUrl = "/api/project-assets/shared-slot-icon"
      const mediaBgUrl = "/api/project-assets/media-bg-shared"
      const slotBoard: TwinBoardInput = {
        id: "board-media-slot",
        name: "MediaSlot",
        scene: {
          schemaVersion: 2,
          view: "scene",
          nodes: [
            {
              id: "n-m1",
              name: "Marker1",
              kind: "marker",
              props: {
                states: [
                  { stateId: "default", bodyUrl: sharedUrl },
                  { stateId: "bg", bodyUrl: mediaBgUrl },
                ],
              },
            },
          ],
          cuboids: [
            {
              id: "img-layer-1",
              name: "ImageWidget",
              center: [0, 0, 0],
              size: [100, 1, 100],
              color: [1, 1, 1],
              media: {
                kind: "image",
                srcs: [sharedUrl],
                backgroundSrc: mediaBgUrl,
              },
            } as unknown as NonNullable<TwinBoardInput["scene"]["cuboids"]>[number],
          ],
        } as TwinBoardInput["scene"],
      }
      const hints = collectDocumentImageUploadHints({ activeBoard: slotBoard })
      assert.equal(hints.straightAlphaKeys.has(sharedUrl), true)
      assert.equal(
        hints.cpuRequiredKeys.has(mediaBgUrl),
        true,
        "media.backgroundSrc (keyed by URL) shared with 3D marker must promote to CPU",
      )
      assert.equal(hints.straightAlphaKeys.has(mediaBgUrl), false)

      const uploaded = new Set<string>()
      const uploadedCpu = new Set<string>()
      const uploadedModes = new Map<string, StaticImageUploadMode>()
      const mediaMap = new Map<string, string>([
        ["img-layer-1", sharedUrl],
        [sharedUrl, sharedUrl],
      ])
      syncCanvasImages(mediaMap, uploaded, () => surface, hints.cpuRequiredKeys, {
        straightAlphaKeys: hints.straightAlphaKeys,
        uploadedCpuKeys: uploadedCpu,
        uploadedModes,
      })
      await new Promise((r) => setTimeout(r, 20))

      assert.deepEqual(bitmapCalls, [
        { key: "img-layer-1", premultiplied: true },
        { key: sharedUrl, premultiplied: false },
      ])
      assert.equal(uploadedModes.get("img-layer-1"), "gpu-premul")
      assert.equal(uploadedModes.get(sharedUrl), "gpu-straight")

      // 2. Changing `url` for the same slot key MUST trigger re-upload and cancel stale in-flight decodes,
      // and reverting back to a committed CPU URL MUST cancel the newer in-flight GPU URL.
      const urlUploaded = new Set<string>()
      const urlCpu = new Set<string>()
      const urlModes = new Map<string, StaticImageUploadMode>()
      uploadStaticImageToSurface("slot-a", "/assets/v1.png", urlUploaded, () => surface, {
        uploadedCpuKeys: urlCpu,
        uploadedModes: urlModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(needsStaticImageUpload("slot-a", "/assets/v1.png", urlUploaded, { uploadedModes: urlModes }, surface), false)
      assert.equal(needsStaticImageUpload("slot-a", "/assets/v2.png", urlUploaded, { uploadedModes: urlModes }, surface), true)

      uploadStaticImageToSurface("slot-a", "/assets/v2.png", urlUploaded, () => surface, {
        uploadedCpuKeys: urlCpu,
        uploadedModes: urlModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        bitmapCalls.filter((c) => c.key === "slot-a").length,
        2,
        "changing URL on the same slot key must re-upload",
      )

      // Commit SVG (CPU), start switching to slow PNG, then revert to committed SVG before PNG finishes.
      uploadStaticImageToSurface("slot-cpu", "/assets/icon-v1.svg", urlUploaded, () => surface, {
        uploadedCpuKeys: urlCpu,
        uploadedModes: urlModes,
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(cpuCalls, ["slot-cpu"])
      assert.equal(urlModes.get("slot-cpu"), "cpu")

      const slowNext = "/assets/slow-url-change-v2.png"
      uploadStaticImageToSurface("slot-cpu", slowNext, urlUploaded, () => surface, {
        uploadedCpuKeys: urlCpu,
        uploadedModes: urlModes,
      })
      assert.equal(urlModes.get("slot-cpu"), "gpu-premul")
      assert.equal(
        needsStaticImageUpload("slot-cpu", "/assets/icon-v1.svg", urlUploaded, { uploadedCpuKeys: urlCpu, uploadedModes: urlModes }, surface),
        true,
        "reverting from in-flight new URL back to committed CPU URL must be detected",
      )
      uploadStaticImageToSurface("slot-cpu", "/assets/icon-v1.svg", urlUploaded, () => surface, {
        uploadedCpuKeys: urlCpu,
        uploadedModes: urlModes,
      })
      assert.equal(urlModes.get("slot-cpu"), "cpu")
      deferredFetches.get(slowNext)?.shift()?.({
        ok: true,
        status: 200,
        headers: { get: () => "image/png" },
        blob: async () => ({ type: "image/png", url: slowNext }),
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(
        bitmapCalls.filter((c) => c.key === "slot-cpu").length,
        0,
        "reverted in-flight URL switch must not upload stale bitmap over committed CPU URL",
      )
      const cancelledSlowBmp = createdBitmaps.find((b) => b.url === slowNext)
      assert.ok(cancelledSlowBmp?.closed, "cancelled slow URL-change bitmap must be closed")
      assert.deepEqual(cpuCalls, ["slot-cpu"], "reverting to already-committed CPU URL must not re-upload")

      // invalidateStaticImageUpload cancels an in-flight upload cleanly.
      const invUrl = "/assets/slow-url-change-inv.png"
      uploadStaticImageToSurface("slot-inv", invUrl, urlUploaded, () => surface, {
        uploadedCpuKeys: urlCpu,
        uploadedModes: urlModes,
      })
      invalidateStaticImageUpload("slot-inv", urlUploaded, {
        uploadedCpuKeys: urlCpu,
        uploadedModes: urlModes,
      })
      deferredFetches.get(invUrl)?.shift()?.({
        ok: true,
        status: 200,
        headers: { get: () => "image/png" },
        blob: async () => ({ type: "image/png", url: invUrl }),
      })
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(bitmapCalls.filter((c) => c.key === "slot-inv").length, 0)
      assert.equal(urlUploaded.has("slot-inv"), false)
      assert.ok(createdBitmaps.find((b) => b.url === invUrl)?.closed)

      // 3. Dynamic GIS camera tile stream colliding with an active 2D background image promotes to CPU.
      const gisTemplate = "https://collide.tiles.test/{z}/{x}/{y}.png"
      const probeInput: TwinDocumentInput = {
        mode: "preview",
        activeBoard: {
          id: "board-gis-collide",
          name: "GisCollide",
          scene: {
            schemaVersion: 2,
            view: "scene",
            sceneSettings: { worldOrigin: { lon: 120, lat: 30, alt: 0 } },
            nodes: [
              {
                id: "n-gis",
                name: "GIS",
                kind: "gisImagery",
                props: { urlTemplate: gisTemplate, brightness: 1, contrast: 1, hue: 0, saturation: 1 },
              },
            ],
            cuboids: [],
          } as TwinBoardInput["scene"],
        },
      }
      const initialDyn = collectDynamicGisCameraTilesWithCpuHints(probeInput, [0, 8000, 0], [0, 0, 0])
      const zoomedTile = [...initialDyn.tiles.keys()].find((k) => !k.endsWith("/0/0/0.png"))
      assert.ok(zoomedTile, "expected zoomed dynamic GIS tile URL")
      assert.equal(initialDyn.straightAlphaKeys.has(zoomedTile), true)

      const collidingInput: TwinDocumentInput = {
        ...probeInput,
        activeBoard: {
          ...probeInput.activeBoard,
          settings: {
            widthPx: 1920,
            heightPx: 1080,
            backgroundEnabled: true,
            backgroundMediaUrl: zoomedTile,
          } as TwinBoardInput["settings"],
        },
      }
      const collidedDyn = collectDynamicGisCameraTilesWithCpuHints(collidingInput, [0, 8000, 0], [0, 0, 0])
      assert.equal(
        collidedDyn.cpuRequiredKeys.has(zoomedTile),
        true,
        "dynamic GIS tile colliding with active 2D background must promote to CPU",
      )
      assert.equal(collidedDyn.straightAlphaKeys.has(zoomedTile), false)
    } finally {
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).Image = prevImage
      ;(globalThis as Record<string, unknown>).fetch = prevFetch
      ;(globalThis as Record<string, unknown>).createImageBitmap = prevCreateBitmap
    }
  })

  it("TwinCanvasHost integrates gpu-straight <-> gpu-premul, linear->sRGB reassignment, fallback->readback upgrade, dynamic GIS collision, and triggerTransition", async () => {
    const prevDoc = globalThis.document
    const prevWin = (globalThis as Record<string, unknown>).window
    const prevImage = globalThis.Image
    const prevFetch = globalThis.fetch
    const prevCreateBitmap = globalThis.createImageBitmap
    const hostProto = TwinCanvasHost.prototype as unknown as {
      init: (initialInput: unknown, publishedWire?: unknown) => Promise<void>
      scheduleDynamicGisCameraTileStream: (
        pos: readonly number[],
        target: readonly number[],
        commit: boolean,
      ) => void
    }
    const origInit = hostProto.init

    const stubEl = () => ({
      id: "mock-canvas",
      style: {},
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      setAttribute() {},
      removeAttribute() {},
      append() {},
      appendChild() {},
      after() {},
      replaceChildren() {},
      remove() {},
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
      clientWidth: 800,
      clientHeight: 600,
      width: 800,
      height: 600,
      parentElement: {
        style: {},
        append() {},
        appendChild() {},
        replaceChildren() {},
        querySelector: () => null,
        querySelectorAll: () => [],
      },
      getContext: () => ({
        imageSmoothingEnabled: true,
        imageSmoothingQuality: "high",
        drawImage() {},
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
        }),
      }),
    })

    ;(globalThis as Record<string, unknown>).document = {
      createElement: () => stubEl(),
      addEventListener() {},
      removeEventListener() {},
      pointerLockElement: null,
    }
    ;(globalThis as Record<string, unknown>).window = {
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {},
      location: { origin: "http://localhost:3000", assign() {}, search: "" },
    }
    ;(globalThis as Record<string, unknown>).Image = class MockImage {
      crossOrigin = ""
      naturalWidth = 64
      naturalHeight = 64
      width = 64
      height = 64
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      set src(_val: string) {
        queueMicrotask(() => this.onload?.())
      }
    }
    ;(globalThis as Record<string, unknown>).fetch = async (input: unknown) => {
      const url = String(input)
      if (url.includes("fallback-gis")) {
        return { ok: false, status: 500, headers: { get: () => null }, blob: async () => ({ type: "image/png", url }) }
      }
      return {
        ok: true,
        status: 200,
        headers: { get: () => "image/png" },
        blob: async () => ({ type: "image/png", url }),
      }
    }
    ;(globalThis as Record<string, unknown>).createImageBitmap = async (source: unknown) => ({
      width: 128,
      height: 128,
      source,
      close() {},
    })

    const bitmapCalls: Array<{ key: string; premultiplied: boolean }> = []
    const cpuCalls: string[] = []
    let transitionsTriggered = 0

    hostProto.init = async function (this: TwinCanvasHost, initialInput: unknown) {
      const mutable = this as unknown as {
        instance?: unknown
        backend?: string
        pendingInput?: unknown
        redraw?: (input: unknown) => void
      }
      mutable.instance = {
        update_document() {},
        update_control() {},
        register_image(key: string) {
          cpuCalls.push(key)
        },
        register_external_bitmap(key: string, _bmp: ImageBitmap, premultiplied: boolean) {
          bitmapCalls.push({ key, premultiplied })
        },
        trigger_board_transition() {
          transitionsTriggered += 1
        },
        free() {},
      }
      mutable.backend = "webgpu"
      mutable.redraw?.(mutable.pendingInput ?? initialInput)
    }

    try {
      const switchUrl = "/api/project-assets/host-switchable"
      const normalToMarkerUrl = "/api/project-assets/host-normal-to-marker"
      const fallbackGisTemplate = "https://fallback-gis.tiles.test/{z}/{x}/{y}.png"

      // Step A & B & C initial board:
      // - `switchUrl` starts as 3D-only marker (`gpu-straight`)
      // - `normalToMarkerUrl` starts as linear-only PBR `normalTextureUrl` (`cpu`, `CPU_INTENT_LINEAR`)
      // - `fallbackGisTemplate` starts as identity GIS whose fetch fails -> falls back to CPU (`RENDER_WORLD`)
      const board1: TwinBoardInput = {
        id: "host-b1",
        name: "B1",
        scene: {
          schemaVersion: 2,
          view: "scene",
          materials: [
            {
              id: "m1",
              name: "Mat",
              kind: "pbr",
              pbr: { normalTextureUrl: normalToMarkerUrl },
            },
          ],
          nodes: [
            {
              id: "n-marker",
              name: "Marker",
              kind: "marker",
              props: { states: [{ stateId: "default", bodyUrl: switchUrl }] },
            },
            {
              id: "n-gis",
              name: "GIS",
              kind: "gisImagery",
              props: {
                urlTemplate: fallbackGisTemplate,
                brightness: 1,
                contrast: 1,
                hue: 0,
                saturation: 1,
              },
            },
          ],
          cuboids: [],
        } as TwinBoardInput["scene"],
      }

      const host = new TwinCanvasHost(
        stubEl() as unknown as HTMLCanvasElement,
        { mode: "preview", activeBoard: board1 },
        () => {},
      )
      await new Promise((r) => setTimeout(r, 40))

      assert.deepEqual(
        bitmapCalls.filter((c) => c.key === switchUrl),
        [{ key: switchUrl, premultiplied: false }],
        "initial 3D marker must upload as gpu-straight",
      )
      assert.equal(cpuCalls.filter((k) => k === normalToMarkerUrl).length, 1)
      const fallbackCpuCountBefore = cpuCalls.filter((k) => k === fallbackGisTemplate).length
      assert.equal(fallbackCpuCountBefore, 1, "failing GIS fetch must fall back to CPU upload")

      // Step 2: Live update:
      // - `switchUrl` moves to 2D-only background -> MUST re-upload as `gpu-premul`!
      // - `normalToMarkerUrl` moves from linear-only normal map to 3D marker -> MUST invalidate and upload sRGB `gpu-straight`!
      // - `fallbackGisTemplate` switches to brightness=1.6 (`CPU_INTENT_READBACK`) -> MUST invalidate and re-upload CPU for MAIN_WORLD!
      const board2: TwinBoardInput = {
        id: "host-b1",
        name: "B1",
        settings: {
          widthPx: 1920,
          heightPx: 1080,
          backgroundEnabled: true,
          backgroundMediaUrl: switchUrl,
        } as TwinBoardInput["settings"],
        scene: {
          schemaVersion: 2,
          view: "scene",
          nodes: [
            {
              id: "n-marker-reassigned",
              name: "ReassignedMarker",
              kind: "marker",
              props: { states: [{ stateId: "default", bodyUrl: normalToMarkerUrl }] },
            },
            {
              id: "n-gis",
              name: "GIS",
              kind: "gisImagery",
              props: {
                urlTemplate: fallbackGisTemplate,
                brightness: 1.6,
                contrast: 1,
                hue: 0,
                saturation: 1,
              },
            },
          ],
          cuboids: [],
        } as TwinBoardInput["scene"],
      }
      host.update({ mode: "preview", activeBoard: board2 })
      await new Promise((r) => setTimeout(r, 40))

      assert.deepEqual(
        bitmapCalls.filter((c) => c.key === switchUrl),
        [
          { key: switchUrl, premultiplied: false },
          { key: switchUrl, premultiplied: true },
        ],
        "TwinCanvasHost must re-upload gpu-straight -> gpu-premul on live update",
      )
      assert.deepEqual(
        bitmapCalls.filter((c) => c.key === normalToMarkerUrl),
        [{ key: normalToMarkerUrl, premultiplied: false }],
        "linear-only CPU normal map reassigned to 3D sRGB marker must re-upload sRGB texture",
      )
      assert.equal(
        cpuCalls.filter((k) => k === fallbackGisTemplate).length,
        2,
        "CPU-fallback identity GIS upgraded to non-identity brightness must re-upload for MAIN_WORLD readback",
      )

      // Step 3: triggerTransition with a 2D outgoing board sharing `normalToMarkerUrl` promotes it to CPU!
      const prev2dOutgoing: TwinBoardInput = {
        id: "host-prev-2d",
        name: "Prev2D",
        settings: {
          widthPx: 1920,
          heightPx: 1080,
          backgroundEnabled: true,
          backgroundMediaUrl: normalToMarkerUrl,
        } as TwinBoardInput["settings"],
        scene: { schemaVersion: 2, view: "board", cuboids: [] } as TwinBoardInput["scene"],
      }
      host.triggerTransition(prev2dOutgoing, "fade", 0.4)
      await new Promise((r) => setTimeout(r, 40))
      assert.equal(transitionsTriggered, 1)
      assert.equal(
        cpuCalls.filter((k) => k === normalToMarkerUrl).length,
        2,
        "triggerTransition with 2D outgoing board overlapping 3D active marker must promote to CPU",
      )

      // Step 4: Dynamic camera tile stream colliding with an active 2D background image promotes
      // that tile to CPU instead of flipping `gpu-premul` -> `gpu-straight`.
      const dynGisTemplate = "https://host-dyn.tiles.test/{z}/{x}/{y}.png"
      const probeDynBoard: TwinBoardInput = {
        id: "host-dyn-b",
        name: "DynB",
        scene: {
          schemaVersion: 2,
          view: "scene",
          sceneSettings: { worldOrigin: { lon: 120, lat: 30, alt: 0 } },
          nodes: [
            {
              id: "n-dyn-gis",
              name: "DynGIS",
              kind: "gisImagery",
              props: { urlTemplate: dynGisTemplate, brightness: 1, contrast: 1, hue: 0, saturation: 1 },
            },
          ],
          cuboids: [],
        } as TwinBoardInput["scene"],
      }
      const probeDyn = collectDynamicGisCameraTilesWithCpuHints(
        { mode: "preview", activeBoard: probeDynBoard },
        [0, 6000, 0],
        [0, 0, 0],
      )
      const zoomedCollisionTile = [...probeDyn.tiles.keys()].find(
        (k) => !k.includes("/0/") && !k.includes("/1/") && !k.includes("/4/") && !k.includes("/8/") && !k.includes("/12/"),
      )
      assert.ok(zoomedCollisionTile, "expected zoomed dynamic tile not in initial static ladder")
      host.update({
        mode: "preview",
        activeBoard: {
          ...probeDynBoard,
          settings: {
            widthPx: 1920,
            heightPx: 1080,
            backgroundEnabled: true,
            backgroundMediaUrl: zoomedCollisionTile,
          } as TwinBoardInput["settings"],
        },
      })
      await new Promise((r) => setTimeout(r, 40))
      assert.deepEqual(
        bitmapCalls.filter((c) => c.key === zoomedCollisionTile),
        [{ key: zoomedCollisionTile, premultiplied: true }],
        "initial 2D background tile must upload as gpu-premul",
      )
      // Trigger dynamic camera tile stream at the zoomed altitude: must promote colliding tile to CPU,
      // NOT re-upload as gpu-straight!
      hostProto.scheduleDynamicGisCameraTileStream.call(host, [0, 6000, 0], [0, 0, 0], true)
      await new Promise((r) => setTimeout(r, 40))
      assert.deepEqual(
        bitmapCalls.filter((c) => c.key === zoomedCollisionTile),
        [{ key: zoomedCollisionTile, premultiplied: true }],
        "dynamic GIS stream must NOT overwrite active 2D tile with gpu-straight",
      )
      assert.equal(
        cpuCalls.filter((k) => k === zoomedCollisionTile).length,
        1,
        "dynamic GIS stream must promote colliding 2D+3D tile to CPU",
      )

      host.dispose()
    } finally {
      hostProto.init = origInit
      ;(globalThis as Record<string, unknown>).document = prevDoc
      ;(globalThis as Record<string, unknown>).window = prevWin
      ;(globalThis as Record<string, unknown>).Image = prevImage
      ;(globalThis as Record<string, unknown>).fetch = prevFetch
      ;(globalThis as Record<string, unknown>).createImageBitmap = prevCreateBitmap
    }
  })
})
