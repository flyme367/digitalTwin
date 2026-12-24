import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { Builder } from "flatbuffers"

import { EditorViewport, applySessionLight3dChoiceToScene } from "@/components/EditorViewport"
import { scanProjectAssets } from "@/components/modals/AssetCheckModal"
import {
  MAX_ASSET_UPLOAD_BYTES,
  checkImageDimensionsWarning,
  normalizeObj3ToGlb,
  validateAssetFileInput,
} from "@/lib/assetValidator"
import { EDITOR_SHORTCUTS, matchEditorShortcut } from "@/lib/editorShortcuts"
import { createDefaultTwinScene, type EditableBoard } from "@/lib/editorTypes"
import { CanvasEventSnapshot, EventKind, TelemetryWarningCode } from "@/lib/generated/canvas-event/canvas_event"
import {
  ENU_ORIGIN_WARN_DISTANCE_M,
  WEB_MERCATOR_MAX_LAT_DEG,
  clampWebMercatorLat,
  enuOriginDistanceM,
  localOriginDistanceM,
} from "@/lib/gisGuards"
import {
  detectPlatformProfile,
  detectSoftwareRasterizer,
  evaluateLight3dPolicy,
  probeRuntimeCapabilities,
} from "@/lib/gpuCapabilities"
import {
  decodeDtpcErrorMessage,
  encodeAssetFolderUpsert,
  encodeAssetTemplateUpsert,
} from "@/lib/projectCatalogWire"
import {
  CatalogMessageKind,
  ProjectCatalogEnvelope,
} from "@/lib/generated/project-catalog/project_catalog"
import { evaluateTelemetryThresholds } from "@/lib/telemetryDiagnostics"
import { decodeCanvasEvent, normalizeInputLight3d, serializeCanvasDocument } from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"

const encoder = new TextEncoder()

function makeGlbBytes(magic = "glTF"): Uint8Array {
  const jsonChunk = encoder.encode('{"asset":{"version":"2.0"}} ') // 28 bytes (4-byte aligned)
  const totalLen = 12 + 8 + jsonChunk.length
  const bytes = new Uint8Array(totalLen)
  bytes.set(encoder.encode(magic), 0)
  const dv = new DataView(bytes.buffer)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, totalLen, true)
  dv.setUint32(12, jsonChunk.length, true)
  dv.setUint32(16, 0x4e4f534a, true) // "JSON"
  bytes.set(jsonChunk, 20)
  return bytes
}

describe("F02: U1–U4 runtime capability probing & Light-3D policy", () => {
  it("blocks 3D rendering when neither WebGPU nor WebGL2 is available", async () => {
    const report = await probeRuntimeCapabilities({
      userAgent: "Mozilla/5.0 Chrome/130.0.0.0",
      hardwareConcurrency: 8,
      deviceMemory: 16,
      webgpuAdapter: null,
      webgl2Info: { available: false },
    })
    assert.equal(report.canRender3d, false)
    assert.equal(report.gpuTier, "unavailable")
    assert.equal(report.gpuScore, 0)
    assert.ok(report.warnings.some((w) => w.code === "no-3d-api" && w.severity === "blocking"))
  })

  it("detects software rasterizers and scores discrete/integrated/low GPUs accurately", async () => {
    for (const swName of [
      "SwiftShader",
      "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)))",
      "llvmpipe (LLVM 15.0.0, 256 bits)",
      "softpipe",
      "Mesa OffScreen",
      "Microsoft Basic Render Driver",
    ]) {
      assert.equal(detectSoftwareRasterizer(swName), true, swName)
      const swReport = await probeRuntimeCapabilities({
        userAgent: "Mozilla/5.0 Chrome/130.0.0.0",
        hardwareConcurrency: 8,
        deviceMemory: 8,
        webgpuAdapter: null,
        webgl2Info: { available: true, hardwareAccelerated: false, renderer: swName },
      })
      assert.equal(swReport.isSoftwareRasterizer, true)
      assert.equal(swReport.gpuTier, "software")
      assert.ok(swReport.warnings.some((w) => w.code === "software-rasterizer"))
    }

    const discrete = await probeRuntimeCapabilities({
      userAgent: "Mozilla/5.0 Chrome/130.0.0.0",
      hardwareConcurrency: 12,
      deviceMemory: 16,
      webgpuAdapter: { info: { description: "NVIDIA GeForce RTX 4070" } },
      webgl2Info: { available: true, hardwareAccelerated: true, renderer: "NVIDIA GeForce RTX 4070" },
    })
    assert.equal(discrete.gpuTier, "discrete-high")
    assert.ok(discrete.gpuScore >= 85)
    assert.equal(
      discrete.warnings.some((w) => w.code === "below-recommended-large-scene"),
      false,
    )

    const lowSpec = await probeRuntimeCapabilities({
      userAgent: "Mozilla/5.0 Safari/605.1.15",
      hardwareConcurrency: 1,
      deviceMemory: 2,
      webgpuAdapter: null,
      webgl2Info: { available: true, hardwareAccelerated: true, renderer: "Generic GPU" },
    })
    assert.equal(lowSpec.platform.browserStatus, "unverified")
    assert.ok(lowSpec.warnings.some((w) => w.code === "unverified-browser"))
    assert.ok(lowSpec.warnings.some((w) => w.code === "below-min-hardware"))

    // Generic WebGL2 renderer string must NEVER mask WebGPU software rasterizer
    const maskedWebGpuSw = await probeRuntimeCapabilities({
      userAgent: "Mozilla/5.0 Chrome/130.0.0.0",
      hardwareConcurrency: 8,
      deviceMemory: 16,
      webgpuAdapter: { isFallbackAdapter: false, info: { description: "SwiftShader Device" } },
      webgl2Info: { available: true, hardwareAccelerated: true, renderer: "ANGLE (Generic GPU)" },
    })
    assert.equal(maskedWebGpuSw.isSoftwareRasterizer, true)
    assert.equal(maskedWebGpuSw.gpuTier, "software")
    assert.match(maskedWebGpuSw.rendererName, /SwiftShader/i)
  })

  it("distinguishes mobile browser vs companion app for mobileOnly and flags iOS/HarmonyOS", async () => {
    const mobileBrowser = detectPlatformProfile({
      userAgent: "Mozilla/5.0 (Linux; Android 14; Mobile) Chrome/130.0.0.0",
    })
    assert.equal(mobileBrowser.isMobileBrowser, true)
    assert.equal(mobileBrowser.isCompanionApp, false)

    const companionApp = detectPlatformProfile({
      userAgent: "Mozilla/5.0 (Linux; Android 14; Mobile) Chrome/130.0.0.0",
      search: "?companionApp=1",
    })
    assert.equal(companionApp.isCompanionApp, true)
    assert.equal(companionApp.isMobileBrowser, false)

    const harmony = detectPlatformProfile({
      userAgent: "Mozilla/5.0 (Phone; HarmonyOS 4.2; OpenHarmony) Chrome/114.0",
    })
    assert.equal(harmony.osKind, "harmonyos")
    assert.equal(harmony.unsupportedMobileEditorControl, true)

    const ios = detectPlatformProfile({
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1",
    })
    assert.equal(ios.osKind, "ios")
    assert.equal(ios.unsupportedMobileEditorControl, true)

    const mobileProbe = await probeRuntimeCapabilities({
      userAgent: "Mozilla/5.0 (Linux; Android 14; Mobile) Chrome/130.0.0.0",
      hardwareConcurrency: 8,
      deviceMemory: 8,
      webgpuAdapter: null,
      webgl2Info: { available: true, hardwareAccelerated: true, renderer: "Adreno 740" },
    })
    const companionProbe = await probeRuntimeCapabilities({
      userAgent: "Mozilla/5.0 (Linux; Android 14; Mobile) Chrome/130.0.0.0",
      search: "?companionApp=1",
      hardwareConcurrency: 8,
      deviceMemory: 8,
      webgpuAdapter: null,
      webgl2Info: { available: true, hardwareAccelerated: true, renderer: "Adreno 740" },
    })

    // U4.3 / E10: mobileOnly activates ONLY in mobile web browser, NOT companion app!
    assert.equal(
      evaluateLight3dPolicy({ mode: "mobileOnly", minGpuScore: 50, cacheBytes: 0 }, mobileProbe).active,
      true,
    )
    assert.equal(
      evaluateLight3dPolicy({ mode: "mobileOnly", minGpuScore: 50, cacheBytes: 0 }, companionProbe).active,
      false,
    )

    // promptBeforeLoad & autoByPerformance
    const promptInit = evaluateLight3dPolicy(
      { mode: "promptBeforeLoad", minGpuScore: 50, cacheBytes: 0 },
      mobileProbe,
    )
    assert.equal(promptInit.promptRequired, true)
    const promptAccepted = evaluateLight3dPolicy(
      { mode: "promptBeforeLoad", minGpuScore: 50, cacheBytes: 0 },
      mobileProbe,
      true,
    )
    assert.equal(promptAccepted.promptRequired, false)
    assert.equal(promptAccepted.active, true)

    const autoPolicy = evaluateLight3dPolicy(
      { mode: "autoByPerformance", minGpuScore: 80, cacheBytes: 0 },
      mobileProbe,
    )
    assert.equal(autoPolicy.active, true)
  })
})

describe("F03: U5–U7 asset format validation & 30 MiB guard", () => {
  it("enforces the exact 30 MiB boundary with /kits/assets/ guidance", () => {
    const passBuf = new Uint8Array(MAX_ASSET_UPLOAD_BYTES)
    assert.equal(validateAssetFileInput({ name: "cloud.splat", size: passBuf.length }, passBuf).ok, true)

    const overBuf = new Uint8Array(16)
    const overRes = validateAssetFileInput(
      { name: "huge.glb", size: MAX_ASSET_UPLOAD_BYTES + 1 },
      overBuf,
    )
    assert.equal(overRes.ok, false)
    assert.match(overRes.error ?? "", /\/kits\/assets\//)
  })

  it("validates supported 3D/texture/GIS formats and converts .obj3 magic header", () => {
    const validGlb = makeGlbBytes()
    assert.equal(validateAssetFileInput({ name: "tower.glb", size: validGlb.length }, validGlb).ok, true)
    assert.equal(
      validateAssetFileInput({ name: "corrupt.glb", size: 20 }, encoder.encode("not-a-glb")).ok,
      false,
    )

    const obj3 = makeGlbBytes("obj3")
    const obj3Res = validateAssetFileInput({ name: "mesh.obj3", size: obj3.length }, obj3)
    assert.equal(obj3Res.ok, true)
    assert.equal(obj3Res.mimeType, "model/gltf-binary")
    assert.equal(obj3Res.normalizedFileName, "mesh.glb")
    assert.ok(obj3Res.normalizedBytes)
    assert.equal(new TextDecoder().decode(obj3Res.normalizedBytes!.subarray(0, 4)), "glTF")
    assert.equal(
      validateAssetFileInput(
        { name: obj3Res.normalizedFileName!, size: obj3Res.normalizedBytes!.length },
        obj3Res.normalizedBytes!,
      ).ok,
      true,
    )
    assert.ok(normalizeObj3ToGlb(obj3))

    assert.equal(
      validateAssetFileInput(
        { name: "scene.gltf", size: 28 },
        encoder.encode('{"asset":{"version":"2.0"}}'),
      ).ok,
      true,
    )
    assert.equal(
      validateAssetFileInput({ name: "mesh.obj", size: 16 }, encoder.encode("v 0 0 0\nf 1 1 1\n")).ok,
      true,
    )
    const binStl = new Uint8Array(84 + 50)
    new DataView(binStl.buffer).setUint32(80, 1, true)
    assert.equal(validateAssetFileInput({ name: "part.stl", size: binStl.length }, binStl).ok, true)
    assert.equal(
      validateAssetFileInput(
        { name: "part.stl", size: 40 },
        encoder.encode("solid s\nfacet normal 0 0 1\nendsolid s\n"),
      ).ok,
      true,
    )
    assert.equal(
      validateAssetFileInput(
        { name: "cloud.ply", size: 32 },
        encoder.encode("ply\nformat ascii 1.0\nend_header\n"),
      ).ok,
      true,
    )
    assert.equal(
      validateAssetFileInput({ name: "gs.splat", size: 32 }, new Uint8Array(32)).ok,
      true,
    )
    assert.equal(
      validateAssetFileInput({ name: "sky.hdr", size: 20 }, encoder.encode("#?RADIANCE\n")).ok,
      true,
    )
    const ktx2 = new Uint8Array(80)
    ktx2.set([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    assert.equal(validateAssetFileInput({ name: "env.ktx2", size: ktx2.length }, ktx2).ok, true)
    const dds = new Uint8Array(128)
    dds.set(encoder.encode("DDS "), 0)
    new DataView(dds.buffer).setUint32(4, 124, true)
    assert.equal(validateAssetFileInput({ name: "tex.dds", size: dds.length }, dds).ok, true)
    assert.equal(
      validateAssetFileInput(
        { name: "zone.geojson", size: 28 },
        encoder.encode('{"type":"FeatureCollection"}'),
      ).ok,
      true,
    )
    assert.equal(
      validateAssetFileInput(
        { name: "grade.cube", size: 20 },
        encoder.encode("LUT_3D_SIZE 2\n0 0 0\n"),
      ).ok,
      true,
    )
  })

  it("rejects malformed GLB chunks, truncated KTX2, non-finite multi-record SPLAT, invalid JSON, bad DDS, and garbage LUT", () => {
    const badChunkGlb = makeGlbBytes()
    new DataView(badChunkGlb.buffer).setUint32(12, 999_999, true)
    assert.equal(validateAssetFileInput({ name: "bad_chunk.glb", size: badChunkGlb.length }, badChunkGlb).ok, false)

    const badTypeGlb = makeGlbBytes()
    badTypeGlb.set(encoder.encode("BIN\x00"), 16)
    assert.equal(validateAssetFileInput({ name: "bad_type.glb", size: badTypeGlb.length }, badTypeGlb).ok, false)

    assert.equal(
      validateAssetFileInput(
        { name: "short.ktx2", size: 16 },
        new Uint8Array([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
      ).ok,
      false,
    )

    const badSplat = new Uint8Array(64)
    new DataView(badSplat.buffer).setFloat32(32, Number.POSITIVE_INFINITY, true)
    assert.equal(validateAssetFileInput({ name: "inf2.splat", size: 64 }, badSplat).ok, false)

    assert.equal(
      validateAssetFileInput(
        { name: "bad.gltf", size: 42 },
        encoder.encode('{invalid json, "asset": 1, "version": "2.0"}'),
      ).ok,
      false,
    )
    assert.equal(
      validateAssetFileInput({ name: "bad.geojson", size: 16 }, encoder.encode("{not: valid json}")).ok,
      false,
    )
    assert.equal(
      validateAssetFileInput({ name: "arr.geojson", size: 9 }, encoder.encode("[1, 2, 3]")).ok,
      false,
    )
    assert.equal(
      validateAssetFileInput({ name: "notype.geojson", size: 13 }, encoder.encode('{"foo":"bar"}')).ok,
      false,
    )
    assert.equal(
      validateAssetFileInput({ name: "arr.json", size: 9 }, encoder.encode("[1, 2, 3]")).ok,
      false,
    )

    const badDds = new Uint8Array(128)
    badDds.set(encoder.encode("DDS "), 0)
    assert.equal(validateAssetFileInput({ name: "bad.dds", size: 128 }, badDds).ok, false)

    assert.equal(
      validateAssetFileInput({ name: "garbage.cube", size: 24 }, encoder.encode("hello world not a lut")).ok,
      false,
    )
  })

  it("rejects executables and proprietary DCC/GIS formats with conversion instructions", () => {
    const exe = validateAssetFileInput({ name: "bad.exe", size: 4 }, new Uint8Array([0x4d, 0x5a, 0x90, 0x00]))
    assert.equal(exe.ok, false)

    const osgb = validateAssetFileInput({ name: "tile.osgb", size: 8 }, encoder.encode("OSGB0001"))
    assert.equal(osgb.ok, false)
    assert.match(osgb.error ?? "", /GISBox/)

    const fbx = validateAssetFileInput(
      { name: "model.fbx", size: 24 },
      encoder.encode("Kaydara FBX Binary  \x00"),
    )
    assert.equal(fbx.ok, false)
    assert.match(fbx.error ?? "", /\.glb/)

    assert.equal(validateAssetFileInput({ name: "bim.rvt", size: 8 }, encoder.encode("rvt")).ok, false)
    assert.equal(validateAssetFileInput({ name: "sec.glbx", size: 8 }, encoder.encode("glbx")).ok, false)
    assert.equal(checkImageDimensionsWarning(1024, 1024), null)
    assert.ok(checkImageDimensionsWarning(2048, 1024))
  })
})

describe("F03: U7–U8 GIS guards, telemetry diagnostics, shortcuts & DTPC wire", () => {
  it("clamps Web Mercator latitudes to ±85° and computes WGS84 ENU origin distance", () => {
    assert.deepEqual(clampWebMercatorLat(90), { lat: WEB_MERCATOR_MAX_LAT_DEG, clamped: true })
    assert.deepEqual(clampWebMercatorLat(-89.5), { lat: -WEB_MERCATOR_MAX_LAT_DEG, clamped: true })
    assert.deepEqual(clampWebMercatorLat(30.28), { lat: 30.28, clamped: false })
    assert.deepEqual(clampWebMercatorLat(Number.NaN), { lat: 0, clamped: true })

    assert.equal(enuOriginDistanceM(120, 30.28, 0, 120, 30.28, 0), 0)
    const dNorth = enuOriginDistanceM(120, 30.29, 0, 120, 30.28, 0)
    assert.ok(dNorth > ENU_ORIGIN_WARN_DISTANCE_M && dNorth < 1200)
    assert.equal(localOriginDistanceM([3, 4, 0]), 5)

    const twinScene = createDefaultTwinScene()
    twinScene.nodes = [
      {
        id: "img-1",
        name: "影像",
        kind: "gisImagery",
        props: { projection: "webMercator", southDeg: -89.9, northDeg: 89.9 },
      },
    ]
    const wire = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b1",
        name: "3D",
        scene: { view: "scene", ...twinScene, cuboids: [] },
      },
    })
    const decoded = decodeCanvasDocumentToBoard(wire.snapshot)
    const decodedNode = decoded?.scene?.nodes?.[0]
    assert.equal(decodedNode?.props?.southDeg, -85)
    assert.equal(decodedNode?.props?.northDeg, 85)
  })

  it("decodes extended DTEV TelemetryUpdated and evaluates all threshold warnings", async () => {
    const fbb = new Builder(256)
    const gpuOff = fbb.createString("software (webgl2: SwiftShader)")
    const warnOff = CanvasEventSnapshot.createWarningsVector(fbb, [
      fbb.createString("DrawCall 过高"),
    ])
    const codeOff = CanvasEventSnapshot.createWarningCodesVector(fbb, [
      TelemetryWarningCode.DrawCallsExceeded,
      TelemetryWarningCode.VerticesExceeded,
      TelemetryWarningCode.TextureSizeExceeded,
      TelemetryWarningCode.LowFps,
      TelemetryWarningCode.OriginDistanceExceeded,
      TelemetryWarningCode.MercatorClamped,
      TelemetryWarningCode.PrepassDisabled,
      TelemetryWarningCode.Light3dActive,
      TelemetryWarningCode.SoftwareRasterizer,
    ])
    CanvasEventSnapshot.startCanvasEventSnapshot(fbb)
    CanvasEventSnapshot.addKind(fbb, EventKind.TelemetryUpdated)
    CanvasEventSnapshot.addFps(fbb, 21.5)
    CanvasEventSnapshot.addVisibleLayers(fbb, 4)
    CanvasEventSnapshot.addTotalLayers(fbb, 5)
    CanvasEventSnapshot.addDrawCalls(fbb, 1450)
    CanvasEventSnapshot.addVertices(fbb, 1_500_000)
    CanvasEventSnapshot.addMaxTexturePx(fbb, 2048)
    CanvasEventSnapshot.addGpuTier(fbb, gpuOff)
    CanvasEventSnapshot.addLight3dActive(fbb, true)
    CanvasEventSnapshot.addOriginDistanceM(fbb, 1500)
    CanvasEventSnapshot.addMercatorClamped(fbb, true)
    CanvasEventSnapshot.addMemoryMb(fbb, 256.5)
    CanvasEventSnapshot.addWarnings(fbb, warnOff)
    CanvasEventSnapshot.addWarningCodes(fbb, codeOff)
    CanvasEventSnapshot.addPrepassActive(fbb, false)
    CanvasEventSnapshot.addHighCostFxCount(fbb, 3)
    const root = CanvasEventSnapshot.endCanvasEventSnapshot(fbb)
    CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(fbb, root)

    const evt = decodeCanvasEvent(fbb.asUint8Array())
    assert.ok(evt && evt.type === "telemetryUpdated")
    assert.equal(evt.drawCalls, 1450)
    assert.equal(evt.vertices, 1_500_000)
    assert.equal(evt.maxTexturePx, 2048)
    assert.equal(evt.originDistanceM, 1500)
    assert.equal(evt.mercatorClamped, true)
    assert.equal(evt.prepassActive, false)
    assert.equal(evt.highCostFxCount, 3)

    const evalRes = evaluateTelemetryThresholds(evt)
    assert.equal(evalRes.pipeline, "forward")
    assert.equal(evalRes.highCostFxCount, 3)
    assert.equal(evalRes.light3dActive, true)
    assert.ok(evalRes.warnings.length >= 9)

    // Policy-driven Light-3D (mobileOnly on mobile browser, autoByPerformance on low-tier GPU)
    const policyOverrideEval = evaluateTelemetryThresholds(
      { fps: 60, visibleLayers: 1, totalLayers: 1, light3dActive: false },
      null,
      null,
      true,
    )
    assert.equal(policyOverrideEval.light3dActive, true)
    assert.ok(
      policyOverrideEval.warnings.some((w) => w.code === TelemetryWarningCode.Light3dActive),
    )

    // Authoritative empty warningCodes suppresses false-positive LowFps during idle Reactive pacing
    const idleThrottledEval = evaluateTelemetryThresholds({
      fps: 4.5,
      visibleLayers: 1,
      totalLayers: 1,
      warningCodes: [],
    })
    assert.equal(
      idleThrottledEval.warnings.some((w) => w.code === TelemetryWarningCode.LowFps),
      false,
    )
    const activeLowFpsEval = evaluateTelemetryThresholds({
      fps: 4.5,
      visibleLayers: 1,
      totalLayers: 1,
      warningCodes: [TelemetryWarningCode.LowFps],
    })
    assert.equal(
      activeLowFpsEval.warnings.some((w) => w.code === TelemetryWarningCode.LowFps),
      true,
    )

    // normalizeInputLight3d aligns mobileOnly & low-tier autoByPerformance to TwinLight3dMode::On in DTCD
    const mobileProbe = await probeRuntimeCapabilities({
      userAgent: "Mozilla/5.0 (Linux; Android 14; Mobile) Chrome/130.0.0.0",
      hardwareConcurrency: 4,
      deviceMemory: 4,
      webgpuAdapter: null,
      webgl2Info: { available: true, hardwareAccelerated: true, renderer: "Generic Mobile GPU" },
    })
    const mobileTwin = createDefaultTwinScene()
    mobileTwin.sceneSettings!.light3d = { mode: "mobileOnly", minGpuScore: 50, cacheBytes: 0 }
    const rawDocInput = {
      mode: "editor" as const,
      activeBoard: {
        id: "b-mob",
        name: "3D",
        scene: { view: "scene" as const, ...mobileTwin, cuboids: [] },
      },
    }
    const normalizedMobileDoc = normalizeInputLight3d(rawDocInput, mobileProbe)
    assert.equal(normalizedMobileDoc.activeBoard.scene.sceneSettings?.light3d?.mode, "on")
    assert.equal(rawDocInput.activeBoard.scene.sceneSettings?.light3d?.mode, "mobileOnly")
    const decodedMobile = decodeCanvasDocumentToBoard(serializeCanvasDocument(normalizedMobileDoc).snapshot)
    assert.equal(decodedMobile?.scene?.sceneSettings?.light3d?.mode, "on")
  })

  it("verifies publish/site/main.js clears project.wires on Light-3D override, caches telemetry, and matches 3d-whaletwin*", () => {
    const mainJs = fs.readFileSync(
      path.resolve(process.cwd(), "backend\u200c/publish/site/main.js"),
      "utf8",
    )
    assert.match(mainJs, /delete project\.wires/)
    assert.match(mainJs, /startsWith\("3d-whaletwin"\)/)
    assert.match(mainJs, /let latestTelemetry = null/)
    assert.match(mainJs, /renderDebugHud\(latestTelemetry,\s*capabilities,\s*effectiveLight3dActive\)/)

    const applyMatch = mainJs.match(/function applyLight3dOverride[\s\S]*?\n\}/)
    const has3dMatch = mainJs.match(/function has3dSceneContent[\s\S]*?\n\}/)
    assert.ok(applyMatch && has3dMatch)

    const runHelpers = new Function(
      `${has3dMatch[0]}\n${applyMatch[0]}\nreturn { has3dSceneContent, applyLight3dOverride };`,
    ) as () => {
      has3dSceneContent: (p: unknown) => boolean
      applyLight3dOverride: (p: Record<string, unknown>, enable: boolean) => void
    }
    const { has3dSceneContent, applyLight3dOverride } = runHelpers()

    const mockProject: Record<string, unknown> = {
      wires: new Map([["b1", { snapshot: new Uint8Array([1, 2, 3]), mediaUrls: new Map() }]]),
      boards: [
        {
          id: "b1",
          scene: {
            view: "board",
            cuboids: [
              {
                id: "wt",
                presetId: "3d-whaletwin-park",
                twinScene: { sceneSettings: { light3d: { mode: "promptBeforeLoad" } } },
              },
            ],
          },
        },
      ],
    }
    assert.equal(has3dSceneContent(mockProject), true)
    applyLight3dOverride(mockProject, true)
    assert.equal("wires" in mockProject, false)
    assert.equal(
      (mockProject.boards as Array<{ scene: { cuboids: Array<{ twinScene: { sceneSettings: { light3d: { mode: string } } } }> } }>)[0]!.scene.cuboids[0]!.twinScene.sceneSettings.light3d.mode,
      "on",
    )
  })

  it("keeps Editor promptBeforeLoad choice session-local without mutating persisted scene", () => {
    assert.equal(typeof EditorViewport, "function")
    const twin = createDefaultTwinScene()
    twin.sceneSettings!.light3d = { mode: "promptBeforeLoad", minGpuScore: 50, cacheBytes: 0 }
    const originalScene = { view: "scene" as const, ...twin, cuboids: [] }
    const sessionScene = applySessionLight3dChoiceToScene(originalScene, true)
    assert.equal(sessionScene.sceneSettings?.light3d?.mode, "on")
    assert.equal(originalScene.sceneSettings?.light3d?.mode, "promptBeforeLoad")
  })

  it("maps Ctrl+. / Cmd+. to toggle-3d-debug-hud while keeping EDITOR_SHORTCUTS === 23", () => {
    assert.equal(EDITOR_SHORTCUTS.length, 23)
    assert.equal(matchEditorShortcut({ key: ".", ctrlKey: true }), "toggle-3d-debug-hud")
    assert.equal(matchEditorShortcut({ key: ">", code: "Period", metaKey: true }), "toggle-3d-debug-hud")
  })

  it("scans U7/U8 3D asset issues in AssetCheckModal", () => {
    const twin = createDefaultTwinScene()
    twin.nodes = [
      {
        id: "t1",
        name: "倾斜模型",
        kind: "tiles3d",
        position: [1500, 0, 0],
        props: { tilesetUrl: "/uploads/city.osgb" },
      },
      {
        id: "g1",
        name: "测试影像",
        kind: "gisImagery",
        props: { projection: "webMercator", isTestImagery: true, northDeg: 89.2, southDeg: -85 },
      },
    ]
    const boards: EditableBoard[] = [
      {
        id: "b-1",
        name: "主看板",
        scene: {
          view: "board",
          cuboids: [
            {
              id: "wt-1",
              name: "鲸孪生",
              category: "3d",
              presetId: "3d-whaletwin",
              center: [0, 0, 0],
              size: [8, 1, 5],
              color: [0.2, 0.5, 0.8],
              twinScene: { view: "scene", ...twin, cuboids: [] },
            },
          ],
        },
      },
    ]
    const issues = scanProjectAssets(boards)
    assert.ok(issues.some((i) => i.severity === "error" && i.message.includes(".osgb")))
    assert.ok(issues.some((i) => i.category === "GIS底图"))
    assert.ok(issues.some((i) => i.category === "GIS坐标"))
    assert.ok(issues.some((i) => i.category === "站心坐标"))

    // Top-level Scene board (view === "scene") & worldOrigin.presets > 1000m
    const topScene = createDefaultTwinScene()
    topScene.sceneSettings!.worldOrigin = {
      adaptive: false,
      lon: 120.0,
      lat: 30.28,
      alt: 0,
      presets: [{ name: "远端站点", lon: 120.05, lat: 30.28, alt: 0 }],
    }
    const topSceneIssues = scanProjectAssets([
      {
        id: "b-scene",
        name: "顶层 3D 场景",
        scene: { view: "scene", ...topScene, cuboids: [] },
      },
    ])
    assert.ok(
      topSceneIssues.some(
        (i) => i.boardId === "b-scene" && i.category === "站心坐标" && i.message.includes("远端站点"),
      ),
    )
  })

  it("encodes DTPC AssetFolderUpsert, AssetTemplateUpsert, and decodes DTPC Error without JSON", () => {
    const folderBytes = encodeAssetFolderUpsert({ name: "园区资产", parentId: null })
    assert.equal(new TextDecoder().decode(folderBytes.subarray(4, 8)), "DTPC")

    const tplBytes = encodeAssetTemplateUpsert({
      name: "智慧灯杆",
      category: "3d",
      payload: {
        center: [0, 0, 0],
        size: [1, 3, 1],
        color: [0.2, 0.6, 1.0],
        nested: { enabled: true, tags: ["light", "iot"] },
      },
    })
    assert.equal(new TextDecoder().decode(tplBytes.subarray(4, 8)), "DTPC")

    const fbb = new Builder(128)
    const msgOff = fbb.createString("FBX 格式不受支持")
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(fbb)
    ProjectCatalogEnvelope.addKind(fbb, CatalogMessageKind.Error)
    ProjectCatalogEnvelope.addErrorMessage(fbb, msgOff)
    const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(fbb)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(fbb, root)

    const errBytes = fbb.asUint8Array()
    const errBuf = errBytes.buffer.slice(errBytes.byteOffset, errBytes.byteOffset + errBytes.byteLength)
    assert.equal(decodeDtpcErrorMessage(errBuf as ArrayBuffer), "FBX 格式不受支持")
  })
})
