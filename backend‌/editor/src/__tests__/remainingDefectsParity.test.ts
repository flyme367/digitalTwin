import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"

import { COMPONENT_PRESETS, createDefaultTwinScene } from "@/lib/editorTypes"
import { validateAssetFileInput } from "@/lib/assetValidator"
import { createMountedCesiumBridge } from "@/lib/cesiumCompatBridge"
import { DataRefreshManager } from "@/lib/data/execution"
import { isMvtTileResponse } from "@/lib/map2dAssetPump"

const REPO_ROOT = path.resolve(process.cwd(), "backend\u200c")

describe("Remaining defects parity regression suite", () => {
  it("DEF-3D-05: all 9 upgraded 3D > 鲸孪生 presets reference real existing local assets", () => {
    const upgradedIds = [
      "3d-whaletwin-city",
      "3d-whaletwin-product",
      "3d-whaletwin-product-demo",
      "3d-whaletwin-pipeline",
      "3d-whaletwin-undersea",
      "3d-whaletwin-oblique",
      "3d-whaletwin-reservoir",
      "3d-whaletwin-pointcloud",
      "3d-whaletwin-cesium",
    ]
    for (const id of upgradedIds) {
      assert.ok(
        COMPONENT_PRESETS.some((p) => p.id === id),
        `missing preset metadata for ${id}`,
      )
      const scene = createDefaultTwinScene(id)
      const nodes = scene.nodes ?? []
      const assetUrls: string[] = []
      for (const n of nodes) {
        const p = n.props ?? {}
        for (const k of ["modelUrl", "gltfUrl", "tilesetUrl", "splatUrl", "url"]) {
          const val = p[k]
          if (typeof val === "string" && val.startsWith("/kits/")) {
            assetUrls.push(val)
          }
        }
        if (Array.isArray(p.instances) && p.instances.length > 0) {
          assetUrls.push(`__instances__:${p.instances.length}`)
        }
      }
      assert.ok(assetUrls.length > 0, `preset ${id} still has no real 3D asset references`)
      for (const url of assetUrls) {
        if (url.startsWith("__instances__:")) continue
        const diskPath = path.join(REPO_ROOT, url.replace(/^\/kits\//, "kits/"))
        assert.ok(fs.existsSync(diskPath), `preset ${id} references missing asset: ${diskPath}`)
      }
    }
  })

  it("DEF-3D-02: assetValidator accepts valid Binary & ASCII FBX and rejects spoofed FBX", () => {
    const asciiFbx = new TextEncoder().encode(
      '; FBX 7.4.0\nObjects: { Geometry: 1, "G", "Mesh" { Vertices: *9 { a: 0,0,0,1,0,0,0,1,0 } PolygonVertexIndex: *3 { a: 0,1,-3 } } }',
    )
    const okAscii = validateAssetFileInput({ name: "box.fbx", size: asciiFbx.byteLength }, asciiFbx)
    assert.equal(okAscii.ok, true)
    assert.equal(okAscii.format, "fbx")
    assert.equal(okAscii.mimeType, "model/fbx")

    const binHeader = new Uint8Array(32)
    binHeader.set(new TextEncoder().encode("Kaydara FBX Binary  \0\x1a\0"), 0)
    const okBin = validateAssetFileInput({ name: "mesh.fbx", size: binHeader.byteLength }, binHeader)
    assert.equal(okBin.ok, true)
    assert.equal(okBin.format, "fbx")

    const spoof = new TextEncoder().encode("not fbx content")
    const bad = validateAssetFileInput({ name: "fake.fbx", size: spoof.byteLength }, spoof)
    assert.equal(bad.ok, false)

    const osgb = new TextEncoder().encode("OSGB data")
    const badOsgb = validateAssetFileInput({ name: "city.osgb", size: osgb.byteLength }, osgb)
    assert.equal(badOsgb.ok, false)
    assert.ok(badOsgb.error?.includes("GISBox"))
  })

  it("DEF-3D-08: expanded Cesium bridge supports imageryLayers, dataSources, entities, Math, Matrix4 & ScreenSpaceEventHandler", async () => {
    let lastNodes: unknown[] = []
    const { Cesium, viewer } = createMountedCesiumBridge({
      twinScene: { nodes: [] },
      onUpdateTwinScene: (patch) => {
        if (patch.nodes) lastNodes = patch.nodes
      },
    })

    const rect = Cesium.Rectangle.fromDegrees(119, 29, 121, 31)
    assert.ok(rect.east > rect.west)
    const pt = Cesium.Matrix4.multiplyByPoint(
      Cesium.Matrix4.fromTranslation({ x: 1, y: 2, z: 3 }),
      { x: 4, y: 5, z: 6 },
    )
    assert.deepEqual([pt.x, pt.y, pt.z], [5, 7, 9])

    const imgLayer = viewer.imageryLayers.addImageryProvider(
      new Cesium.UrlTemplateImageryProvider({ url: "https://example.com/{z}/{x}/{y}.png" }),
    )
    assert.equal(viewer.imageryLayers.length, 1)
    await viewer.dataSources.add(
      Cesium.GeoJsonDataSource.load({ type: "FeatureCollection", features: [] }, { name: "边界" }),
    )
    assert.equal(viewer.dataSources.length, 1)
    viewer.entities.add({
      id: "poly-1",
      polyline: { positions: [{ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 5 }] },
    })
    assert.ok(lastNodes.length >= 3)

    let clicked = false
    viewer.screenSpaceEventHandler.setInputAction(() => {
      clicked = true
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK)
    viewer.screenSpaceEventHandler.dispatchInputAction(Cesium.ScreenSpaceEventType.LEFT_CLICK, {
      position: { x: 10, y: 20 },
    })
    assert.equal(clicked, true)
    assert.equal(viewer.imageryLayers.remove(imgLayer), true)
  })

  it("DEF-TABS-02: DataRefreshManager skips inactive source IDs when active filter is supplied", async () => {
    const called: string[] = []
    const mgr = new DataRefreshManager(
      (res) => called.push(res.sourceId),
      { getActiveSourceIds: () => new Set(["src-active"]) },
    )
    mgr.syncSources(
      [
        {
          id: "src-active",
          name: "A",
          type: "static",
          endpoint: "",
          refreshSec: 0,
          sampleJson: '[{"v":1}]',
          updatedAt: "",
        },
        {
          id: "src-hidden-tab",
          name: "B",
          type: "static",
          endpoint: "",
          refreshSec: 0,
          sampleJson: '[{"v":2}]',
          updatedAt: "",
        },
      ],
      { autoRefresh: false },
    )
    const results = await mgr.refreshAll()
    assert.deepEqual(results.map((r) => r.sourceId), ["src-active"])
    assert.deepEqual(called, ["src-active"])
    mgr.dispose()
  })

  it("DEF-MAP2D-07: isMvtTileResponse detects proxied .pbf/.mvt tiles even with octet-stream content-type", () => {
    assert.equal(
      isMvtTileResponse(
        "/api/map2d/tile-proxy?url=http%3A%2F%2F127.0.0.1%3A9999%2F5%2F10%2F12.pbf",
        "application/octet-stream",
      ),
      true,
    )
    assert.equal(isMvtTileResponse("/tiles/5/10/12.mvt?v=1", "application/octet-stream"), true)
    assert.equal(
      isMvtTileResponse(
        "/api/map2d/tile-proxy?url=http%3A%2F%2F127.0.0.1%3A9999%2F5%2F10%2F12",
        "application/vnd.mapbox-vector-tile",
      ),
      true,
    )
    assert.equal(
      isMvtTileResponse(
        "/api/map2d/tile-proxy?url=http%3A%2F%2F127.0.0.1%3A9999%2F5%2F10%2F12.png",
        "image/png",
      ),
      false,
    )
    assert.equal(
      isMvtTileResponse(
        "/api/map2d/tile-proxy?url=http%3A%2F%2F127.0.0.1%3A9999%2F5%2F10%2F12.png",
        "application/octet-stream",
      ),
      false,
    )
  })
})
