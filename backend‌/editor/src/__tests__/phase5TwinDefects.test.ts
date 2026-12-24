import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"

import { SUPPORTED_3D_ASSET_ACCEPT, validateAssetFileInput } from "@/lib/assetValidator"
import {
  buildAssetProxyFallbackUrl,
  isBinaryAssetUrl,
  isVideoTextureUrl,
} from "@/lib/canvasImages"
import {
  decodeDataFeedPayload,
  decodeDataProxyResponse,
  encodeDataProxyResponse,
} from "@/lib/dataFeedWire"
import {
  evaluateLight3dPolicy,
  normalizeLight3dCacheMb,
  normalizeLight3dMinGpuScore,
  resolveActiveLight3dSnapshot,
} from "@/lib/gpuCapabilities"
import {
  collectDocumentBinaryAssetUrls,
  expandGisTileUrlTemplate,
  inferBinaryAssetMime,
  normalizeGisImageryTemplate,
  normalizeInputLight3d,
  sceneHasValidLight3dSnapshot,
} from "@/lib/twinRenderer"
import {
  generateMaxToPbrMaxScript,
  normalizeMaxDccMaterialDef,
} from "@/lib/twinSpatialMeasurement"
import type { TwinMaterialDef, TwinSceneDocument } from "@/lib/twinSceneTypes"

const EDITOR_ROOT = path.resolve(import.meta.dirname, "../..")

describe("Phase 5 3D场景搭建（鲸孪生）defects regression suite", () => {
  it("DEF-TWIN-01/19/22: classifies FBX, GIS Vector, 3D Tiles, and HTTP-FLV assets accurately", () => {
    for (const ext of [
      "mesh.fbx",
      "roads.shp",
      "tile.mvt",
      "tile.pbf",
      "parcels.gml",
      "parcels.xml",
      "tile.b3dm",
      "cloud.pnts",
      "inst.i3dm",
      "comp.cmpt",
    ]) {
      assert.equal(
        isBinaryAssetUrl(`/api/project-assets/${ext}`),
        true,
        `${ext} must be recognized as a binary asset URL`,
      )
    }

    assert.equal(inferBinaryAssetMime("/assets/mesh.fbx"), "model/fbx")
    assert.equal(inferBinaryAssetMime("/assets/roads.shp"), "application/x-esri-shape")
    assert.equal(inferBinaryAssetMime("/assets/tile.mvt"), "application/vnd.mapbox-vector-tile")
    assert.equal(inferBinaryAssetMime("/assets/tile.pbf"), "application/vnd.mapbox-vector-tile")
    assert.equal(inferBinaryAssetMime("/assets/parcels.gml"), "application/gml+xml")
    assert.equal(inferBinaryAssetMime("/assets/tile.b3dm"), "application/x-3dtiles-b3dm")
    assert.equal(inferBinaryAssetMime("/assets/cloud.pnts"), "application/x-3dtiles-pnts")
    assert.equal(inferBinaryAssetMime("/assets/inst.i3dm"), "application/x-3dtiles-i3dm")
    assert.equal(inferBinaryAssetMime("/assets/comp.cmpt"), "application/x-3dtiles-cmpt")

    assert.equal(isVideoTextureUrl("https://stream.example.com/live/cam01.flv"), true)
    assert.equal(isVideoTextureUrl("/api/project-assets/cam01.flv?mime=video%2Fx-flv"), true)
    assert.equal(isVideoTextureUrl("/api/project-assets/photo.png"), false)

    for (const ext of [".fbx", ".shp", ".mvt", ".pbf", ".gml", ".b3dm", ".pnts", ".i3dm", ".cmpt"]) {
      assert.ok(
        SUPPORTED_3D_ASSET_ACCEPT.includes(ext),
        `SUPPORTED_3D_ASSET_ACCEPT must contain ${ext}`,
      )
    }

    const binFbxHead = new Uint8Array(32)
    binFbxHead.set(new TextEncoder().encode("Kaydara FBX Binary  \0\x1a\0"), 0)
    const okFbx = validateAssetFileInput({ name: "tower.fbx", size: 1024 }, binFbxHead)
    assert.equal(okFbx.ok, true)

    // Large (>64 KB) ASCII FBX where PolygonVertexIndex appears past byte 65,536
    const largeAsciiFbx = new TextEncoder().encode(
      `; FBX 7.4.0 project file\nObjects: {\nGeometry: 1, "G", "Mesh" {\nVertices: *18000 {\na: ${"0,".repeat(35000)}0\n}\nPolygonVertexIndex: *3 {\na: 0,1,-3\n}\n}\n}\n`,
    )
    assert.ok(largeAsciiFbx.byteLength > 64 * 1024)
    const okLargeAscii = validateAssetFileInput(
      { name: "large_ascii.fbx", size: largeAsciiFbx.byteLength },
      largeAsciiFbx,
    )
    assert.equal(okLargeAscii.ok, true, "ASCII FBX >64KB must not be falsely rejected")

    const badGlbx = validateAssetFileInput(
      { name: "secret.glbx", size: 1024 },
      new Uint8Array([0x67, 0x6c, 0x54, 0x46]),
    )
    assert.equal(badGlbx.ok, false)

    const badRvt = validateAssetFileInput(
      { name: "bim.rvt", size: 1024 },
      new Uint8Array([0xd0, 0xcf, 0x11, 0xe0]),
    )
    assert.equal(badRvt.ok, false)
  })

  it("DEF-TWIN-02/03/20: enforces valid Light-3D snapshot gating, heavy mesh skip, and GPU score/cache units", () => {
    const placeholderPng =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="

    const makeScene = (snapshotUrl: string | undefined, light3dMode: "on" | "off"): TwinSceneDocument => ({
      schemaVersion: 2,
      cameras: [
        {
          id: "cam-1",
          name: "主视角",
          kind: "arcRotate",
          pose: { position: [10, 10, 10], target: [0, 0, 0] },
          fov: 45,
          near: 0.1,
          far: 1000,
          fast3dSnapshots: snapshotUrl ? [{ name: "默认截图", images: [snapshotUrl] }] : [],
        },
      ],
      nodes: [
        {
          id: "bldg-1",
          name: "主厂房",
          kind: "gltfModel",
          visible: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: { url: "/api/project-assets/heavy-factory.glb" },
        },
      ],
      materials: [],
      sceneSettings: {
        light3d: { mode: light3dMode, minGpuScore: 50, cacheBytes: 512 },
      },
      cuboids: [],
    })

    // Missing or 1x1 placeholder PNG must NOT count as a valid Light-3D snapshot
    assert.equal(sceneHasValidLight3dSnapshot(makeScene(undefined, "on")), false)
    assert.equal(sceneHasValidLight3dSnapshot(makeScene(placeholderPng, "on")), false)
    assert.equal(
      resolveActiveLight3dSnapshot(makeScene(placeholderPng, "on").cameras?.[0]),
      null,
      "resolveActiveLight3dSnapshot must reject 1x1 placeholder PNG",
    )
    assert.equal(
      sceneHasValidLight3dSnapshot(makeScene("/api/project-assets/snap-real.webp", "on")),
      true,
    )
    assert.equal(
      resolveActiveLight3dSnapshot(makeScene("/api/project-assets/snap-real.webp", "on").cameras?.[0])
        ?.imageUrl,
      "/api/project-assets/snap-real.webp",
    )

    // normalizeInputLight3d must keep "autoByPerformance" when initial GPU score passes so Rust's
    // runtime <24 FPS hysteresis latch stays alive, and flip to "on" when GPU score fails.
    const highGpuCaps = {
      webgpuAvailable: true,
      webgl2Available: true,
      canRender3d: true,
      hardwareAccelerated: true,
      isSoftwareRasterizer: false,
      rendererName: "Apple M3",
      vendorName: "Apple",
      cpuCores: 8,
      deviceMemoryGb: 16,
      gpuScore: 85,
      gpuTier: "discrete-high" as const,
      platform: {
        osKind: "macos" as const,
        browserStatus: "supported" as const,
        isMobileBrowser: false,
        isCompanionApp: false,
        unsupportedMobileEditorControl: false,
      },
      warnings: [],
    }
    const autoScene: TwinSceneDocument = {
      ...makeScene("/api/project-assets/snap-real.webp", "on"),
      sceneSettings: { light3d: { mode: "autoByPerformance", minGpuScore: 50, cacheBytes: 512 } },
    }
    const normalizedAutoPass = normalizeInputLight3d(
      {
        mode: "preview",
        activeBoard: { id: "b-auto", name: "Auto", scene: { ...autoScene, view: "scene", cuboids: [] } },
      },
      highGpuCaps,
    )
    assert.equal(
      normalizedAutoPass.activeBoard.scene.sceneSettings?.light3d?.mode,
      "autoByPerformance",
      "passing GPU score must keep autoByPerformance so Rust <24 FPS latch can still trigger",
    )
    const normalizedAutoFail = normalizeInputLight3d(
      {
        mode: "preview",
        activeBoard: { id: "b-auto", name: "Auto", scene: { ...autoScene, view: "scene", cuboids: [] } },
      },
      { ...highGpuCaps, gpuScore: 25, gpuTier: "low" },
    )
    assert.equal(
      normalizedAutoFail.activeBoard.scene.sceneSettings?.light3d?.mode,
      "on",
      "failing GPU score must immediately activate Light-3D",
    )

    // When Light-3D is ON AND a valid snapshot exists, heavy .glb preload is skipped (DEF-TWIN-03)
    const skippedUrls = collectDocumentBinaryAssetUrls({
      mode: "preview",
      activeBoard: {
        id: "b1",
        name: "B1",
        scene: { ...makeScene("/api/project-assets/snap-real.webp", "on"), view: "scene", cuboids: [] },
      },
    })
    assert.equal(
      Array.from(skippedUrls.values()).some((u) => u.includes("heavy-factory.glb")),
      false,
      "heavy .glb must be skipped when Light-3D is ON with valid snapshot",
    )

    // When Light-3D is ON but snapshot is missing/placeholder, .glb MUST NOT be skipped (DEF-TWIN-02)
    const keptUrls = collectDocumentBinaryAssetUrls({
      mode: "preview",
      activeBoard: {
        id: "b1",
        name: "B1",
        scene: { ...makeScene(placeholderPng, "on"), view: "scene", cuboids: [] },
      },
    })
    assert.equal(
      Array.from(keptUrls.values()).some((u) => u.includes("heavy-factory.glb")),
      true,
      "heavy .glb must remain loaded when Light-3D snapshot is missing or placeholder",
    )

    // DEF-TWIN-20: unit normalization (0..100 score and MB cache budget)
    assert.equal(normalizeLight3dMinGpuScore(50), 50)
    assert.equal(normalizeLight3dMinGpuScore(5000), 50)
    assert.equal(normalizeLight3dCacheMb(512), 512)
    assert.equal(normalizeLight3dCacheMb(512 * 1024 * 1024), 512)

    const policyLowGpu = evaluateLight3dPolicy(
      { mode: "autoByPerformance", minGpuScore: 5000, cacheBytes: 512 },
      {
        webgpuAvailable: false,
        webgl2Available: true,
        canRender3d: true,
        hardwareAccelerated: true,
        isSoftwareRasterizer: false,
        rendererName: "Intel",
        vendorName: "Intel",
        cpuCores: 4,
        deviceMemoryGb: 4,
        gpuScore: 30,
        gpuTier: "low",
        platform: {
          osKind: "macos",
          browserStatus: "supported",
          isMobileBrowser: false,
          isCompanionApp: false,
          unsupportedMobileEditorControl: false,
        },
        warnings: [],
      },
    )
    assert.equal(policyLowGpu.active, true)

    // Verify kitPieceOptionDefinitions.json fixes for DEF-TWIN-20
    const defsPath = path.join(EDITOR_ROOT, "src/kits/data/kitPieceOptionDefinitions.json")
    const defsRaw = JSON.parse(fs.readFileSync(defsPath, "utf8")) as {
      scene?: Record<string, { max?: number; visibleWhen?: { notEquals?: string } }>
    }
    assert.equal(defsRaw.scene?.["gpu-scores"]?.max, 100)
    assert.equal(defsRaw.scene?.["fast3d-cache-bytes"]?.visibleWhen?.notEquals, "never")
  })

  it("DEF-TWIN-04: normalizes WMTS/WMS templates, numeric Tianditu/Autonavi subdomains, and asset-proxy fallback", () => {
    const wmtsNorm = normalizeGisImageryTemplate(
      "https://t0.tianditu.gov.cn/img_w/wmts?tk=DEMO_KEY",
      { provider: "wmts" },
    )
    assert.ok(wmtsNorm.includes("REQUEST=GetTile"))
    assert.ok(wmtsNorm.includes("{z}") && wmtsNorm.includes("{x}") && wmtsNorm.includes("{y}"))

    const wmsNorm = normalizeGisImageryTemplate("https://gis.example.com/wms?LAYERS=base", {
      provider: "wms",
    })
    assert.ok(wmsNorm.includes("REQUEST=GetMap"))
    assert.ok(wmsNorm.includes("{bbox}"))

    const tdtExpanded = expandGisTileUrlTemplate(
      "https://t{s}.tianditu.gov.cn/img_w/wmts?TILEMATRIX={z}&TILEROW={y}&TILECOL={x}",
      10,
      512,
      305,
    )
    assert.match(tdtExpanded, /^https:\/\/t[0-7]\.tianditu\.gov\.cn\//)

    const amapExpanded = expandGisTileUrlTemplate(
      "https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}",
      12,
      3395,
      1677,
    )
    assert.match(amapExpanded, /^https:\/\/webst0[1-4]\.is\.autonavi\.com\//)

    assert.equal(
      buildAssetProxyFallbackUrl("https://tile.example.com/1/2/3.png"),
      `/api/asset-proxy?url=${encodeURIComponent("https://tile.example.com/1/2/3.png")}`,
    )
    assert.equal(buildAssetProxyFallbackUrl("/api/project-assets/local.png"), null)
    assert.equal(buildAssetProxyFallbackUrl("data:image/png;base64,AAAA"), null)
  })

  it("DEF-TWIN-05: round-trips multi-sheet parsedTables through DTDF DataProxyResponse", () => {
    const wire = encodeDataProxyResponse({
      status: 200,
      elapsedMs: 12,
      headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
      bodyText: undefined,
      parsedTable: {
        tableName: "Overview",
        columns: ["site"],
        rows: [{ site: "PlantA" }],
      },
      parsedTables: [
        { tableName: "Overview", columns: ["site"], rows: [{ site: "PlantA" }] },
        { tableName: "Power", columns: ["mw"], rows: [{ mw: 128 }] },
        { tableName: "Alerts", columns: ["level"], rows: [{ level: "warn" }] },
      ],
    })

    const decoded = decodeDataProxyResponse(wire)
    assert.equal(decoded.parsedTables?.length, 3)
    assert.deepEqual(
      decoded.parsedTables?.map((t) => t.tableName),
      ["Overview", "Power", "Alerts"],
    )
    assert.equal(decoded.parsedTables?.[1]?.rows[0]?.mw, 128)

    const envelope = decodeDataFeedPayload(wire)
    const envData = envelope.data as { tables?: Array<{ tableName?: string }> }
    assert.equal(envData.tables?.length, 3)
    assert.deepEqual(
      envData.tables?.map((t) => t.tableName),
      ["Overview", "Power", "Alerts"],
    )

    // Verify remote Excel connector in execution.ts uses xls/xlsx parseFormat instead of json
    const execSrc = fs.readFileSync(path.join(EDITOR_ROOT, "src/lib/data/execution.ts"), "utf8")
    assert.ok(
      execSrc.includes('connector === "excel"') &&
        execSrc.includes('"xls"') &&
        execSrc.includes('"xlsx"'),
      "execution.ts must request xls/xlsx parseFormat for remote excel sources",
    )
  })

  it("DEF-TWIN-13: generates runnable 3ds Max MaxScript and normalizes Corona/VRay PBR properties", () => {
    const script = generateMaxToPbrMaxScript()
    assert.ok(script.includes("PhysicalMaterial"))
    assert.ok(script.includes("VRayMtl"))
    assert.ok(script.includes("CoronaMtl"))
    assert.ok(script.includes("glTF") || script.includes("glb"))

    const rawMat: TwinMaterialDef = {
      id: "mat-corona",
      name: "VRay_Chrome_Wall",
      kind: "pbr",
      pbr: {
        baseColor: "#cccccc",
        roughness: 0.5,
        metallic: 0.0,
        coronaGlossiness: 0.85,
        metalness: 0.9,
        opacity: 0.6,
      } as TwinMaterialDef["pbr"],
    }
    const { material, changed } = normalizeMaxDccMaterialDef(rawMat)
    assert.equal(changed, true)
    assert.ok(material.pbr)
    assert.ok(Math.abs((material.pbr?.roughness ?? 1) - 0.15) < 0.02)
    assert.ok(Math.abs((material.pbr?.metallic ?? 0) - 0.9) < 0.02)
    assert.ok(Math.abs((material.pbr?.alpha ?? 1) - 0.6) < 0.02)
  })

  it("DEF-TWIN-06 & DEF-TWIN-16: verifies InspectorPanel 3D datalist coverage and Walk pointer lock", () => {
    const inspectorSrc = fs.readFileSync(
      path.join(EDITOR_ROOT, "src/components/InspectorPanel.tsx"),
      "utf8",
    )
    const datalistBindings = inspectorSrc.match(/list=\{bindingColumns\.length > 0 \? colsListId : undefined\}/g)
    assert.ok(
      (datalistBindings?.length ?? 0) >= 25,
      `expected >= 25 3D data-binding inputs wired to colsListId, found ${datalistBindings?.length ?? 0}`,
    )

    const rendererSrc = fs.readFileSync(path.join(EDITOR_ROOT, "src/lib/twinRenderer.ts"), "utf8")
    const editorSrc = fs.readFileSync(
      path.join(EDITOR_ROOT, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(
      rendererSrc.includes('kind === "walk"') && editorSrc.includes('kind === "walk"'),
      "both twinRenderer.ts and SceneEditor.tsx must enable pointer lock for walk cameras",
    )
  })
})
