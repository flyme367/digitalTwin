import assert from "node:assert/strict"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import { GisImportDialog } from "@/components/GisImportDialog"
import { TwinFxViewportToolbar } from "@/components/TwinFxViewportToolbar"
import { PlottingNodeInspector } from "@/components/inspector/PlottingNodeInspector"
import { TooltipProvider } from "@/components/ui/tooltip"
import { kitPieceOptionDefinitionsFor } from "@/kits/optionSchema"
import { isVideoTextureUrl } from "@/lib/canvasImages"
import { createDefaultTwinScene, type EditableScene } from "@/lib/editorTypes"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import { createLinkedMeshInstance } from "@/lib/twinModelAuthoring"
import { syncPlottingManagerPayloads } from "@/lib/twinPlottingAuthoring"
import {
  cameraAltitudeToGisZoom,
  computeDynamicGisCameraTileUrls,
  enuToLonLat,
  serializeCanvasDocument,
} from "@/lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"

function makeBaseEditableScene(nodes: TwinSceneNode[] = []): EditableScene {
  const base = createDefaultTwinScene("3d-whaletwin")
  return {
    schemaVersion: 2,
    view: "scene",
    background: "#131820",
    cuboids: [],
    cameras: base.cameras ?? [createDefaultTwinCamera()],
    materials: base.materials ?? [],
    nodes,
    sceneSettings: base.sceneSettings ?? createDefaultTwinSceneSettings(),
    sky: base.sky ?? createDefaultTwinSkySettings(),
  }
}

describe("All-Modules 3D Digital Twin Upgrades (GIS / Surface / Plotting / FX / Models)", () => {
  it("maps GIS tiles3d, gisTerrain (arcgis + boolean flattenPolygons), gisVector, and regional imagery tile pyramids", () => {
    const vectorDefs = kitPieceOptionDefinitionsFor("gis-vector")
    assert.ok(vectorDefs.some((d) => d.key === "showLabel"), "gis-vector schema must expose showLabel")
    const formatDef = vectorDefs.find((d) => d.key === "format")
    assert.ok(
      formatDef?.options?.some((o) => o.value === "shapefile"),
      "gis-vector format options must include shapefile",
    )

    for (const presetId of [
      "3d-gis-hangzhou",
      "3d-gis-xian",
      "3d-gis-ninghai",
    ]) {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === presetId)
      assert.ok(preset, `Preset ${presetId} must exist`)
      assert.ok(Array.isArray(preset.nodeProps?.mapCenter), `${presetId} must define regional mapCenter`)
      assert.equal(typeof preset.nodeProps?.westDeg, "number")
      assert.equal(typeof preset.nodeProps?.northDeg, "number")
    }

    const tilesNode: TwinSceneNode = {
      id: "gis-tiles-1",
      name: "倾斜摄影",
      kind: "tiles3d",
      visible: true,
      position: [0, 0, 0],
      props: {
        tilesetUrl: "/kits/assets/tileset.json",
        maximumScreenSpaceError: 8,
        skipLevelOfDetail: true,
        lightingOverride: true,
      },
    }
    const terrainNode: TwinSceneNode = {
      id: "gis-terrain-1",
      name: "ArcGIS地形",
      kind: "gisTerrain",
      visible: true,
      position: [0, 0, 0],
      props: {
        provider: "arcgis",
        exaggeration: 2.2,
        flattenPolygons: true,
        flattenHeight: 14.5,
      },
    }
    const vectorNode: TwinSceneNode = {
      id: "gis-vec-1",
      name: "矢量边界",
      kind: "gisVector",
      visible: true,
      position: [0, 0, 0],
      props: {
        url: "/kits/assets/vector.geojson",
        format: "shapefile",
        color: "#22d3ee",
        extrudeField: "height_m",
        showLabel: true,
      },
    }
    const hangzhouPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-gis-hangzhou")!
    const imageryNode: TwinSceneNode = {
      id: "gis-hz-1",
      name: "杭州影像",
      kind: "gisImagery",
      visible: true,
      position: [0, 0, 0],
      props: {
        ...hangzhouPreset.nodeProps,
        urlTemplate: "/kits/gis/hangzhou/{z}/{x}/{y}.png",
        isTestImagery: false,
      },
    }

    const scene = makeBaseEditableScene([tilesNode, terrainNode, vectorNode, imageryNode])
    const { snapshot, mediaUrls } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-gis-upgrade",
        name: "GIS升级验证",
        scene,
      },
    })
    assert.ok(
      Array.from(mediaUrls.values()).some((u) => /\/12\/\d+\/\d+\.png$/.test(u)),
      "Regional GIS imagery must prefetch zoom-12 focus tile neighborhood",
    )

    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const decTiles = decoded.scene.nodes?.find((n) => n.id === "gis-tiles-1")
    assert.equal(decTiles?.props?.exposure, 1, "tiles3d default exposure must be 1 (not pitch-black 0.2)")
    assert.equal(decTiles?.props?.brightness, 1, "tiles3d default brightness must be 1")
    assert.equal(decTiles?.props?.independentLighting, true)
    assert.equal(decTiles?.props?.skipLevels, true)

    const decTerrain = decoded.scene.nodes?.find((n) => n.id === "gis-terrain-1")
    assert.equal(decTerrain?.props?.provider, "arcgisTerrain")
    const flattenZones = decTerrain?.props?.flattenZones
    assert.ok(
      Array.isArray(flattenZones) && flattenZones.length === 1,
      "boolean flattenPolygons + flattenHeight must synthesize a flatten pad zone",
    )

    const decVec = decoded.scene.nodes?.find((n) => n.id === "gis-vec-1")
    assert.equal(decVec?.props?.overlayColor, "#22d3ee")
    assert.equal(decVec?.props?.heightProperty, "height_m")
    assert.equal(decVec?.props?.format, "shapefile")

    const dialogHtml = renderToStaticMarkup(
      React.createElement(GisImportDialog, {
        open: true,
        initialKind: "imagery",
        currentOrigin: { lon: 120.15, lat: 30.28, alt: 0 },
        onOpenChange: () => {},
        onSubmit: () => {},
      }),
    )
    assert.ok(dialogHtml.length >= 0)
  })

  it("round-trips Surface terrain sculptStamps as native FloatList and recognizes .m3u8 streaming video URLs", () => {
    assert.equal(isVideoTextureUrl("https://stream.example.com/live/cam01.m3u8?token=abc"), true)
    assert.equal(isVideoTextureUrl("/assets/demo.mp4"), true)
    assert.equal(isVideoTextureUrl("/assets/albedo.webp"), false)

    const stamps = [12.5, -8.25, 6.0, 2.4, 0.5, 0, -4.0, 5.5, 4.5, -1.8, 0.75, 1]
    const sculptedTerrain: TwinSceneNode = {
      id: "terrain-sculpt-1",
      name: "雕塑地形",
      kind: "terrain",
      visible: true,
      position: [0, 0, 0],
      props: {
        width: 120,
        depth: 120,
        subdivisions: 64,
        sculptStamps: stamps,
      },
    }
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-terrain-sculpt",
        name: "地形雕塑测试",
        scene: makeBaseEditableScene([sculptedTerrain]),
      },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    const decNode = decoded?.scene.nodes?.find((n) => n.id === "terrain-sculpt-1")
    const decStamps = decNode?.props?.sculptStamps
    assert.ok(Array.isArray(decStamps))
    assert.equal(decStamps.length, 12)
    assert.ok(Math.abs(Number(decStamps[3]) - 2.4) < 1e-3)
  })

  it("propagates multi-child plotting manager style edits to all child pieces without overwriting per-child endpoints", () => {
    const manager: TwinSceneNode = {
      id: "fly-mgr",
      name: "飞线组",
      kind: "flyline",
      visible: true,
      position: [0, 0, 0],
      children: ["fly-c1", "fly-c2"],
      props: {
        kitPieceType: "flyline-manager",
        "flyline-size": 1.8,
        "albedo-color": "#f97316",
        "animation-speed": 2.4,
      },
    }
    const child1: TwinSceneNode = {
      id: "fly-c1",
      name: "飞线1",
      parentId: "fly-mgr",
      kind: "transformGroup",
      visible: true,
      position: [0, 0, 0],
      props: {
        kitPieceType: "flyline",
        "flyline-size": 0.4,
        "albedo-color": "#38bdf8",
        "start-position": [-10, 0, 0],
        "end-position": [10, 0, 5],
        curvature: 0.3,
      },
    }
    const child2: TwinSceneNode = {
      id: "fly-c2",
      name: "飞线2",
      parentId: "fly-mgr",
      kind: "transformGroup",
      visible: true,
      position: [0, 0, 0],
      props: {
        kitPieceType: "flyline",
        "flyline-size": 0.4,
        "albedo-color": "#38bdf8",
        "start-position": [0, 0, -12],
        "end-position": [15, 0, 12],
        curvature: 0.55,
      },
    }

    const synced = syncPlottingManagerPayloads({
      nodes: [manager, child1, child2],
    })
    const sc1 = synced.nodes?.find((n) => n.id === "fly-c1")
    const sc2 = synced.nodes?.find((n) => n.id === "fly-c2")
    assert.equal(sc1?.props?.["flyline-size"], 1.8)
    assert.equal(sc2?.props?.["flyline-size"], 1.8)
    assert.equal(sc1?.props?.["albedo-color"], "#f97316")
    assert.equal(sc2?.props?.["albedo-color"], "#f97316")
    assert.deepEqual(sc1?.props?.["start-position"], [-10, 0, 0])
    assert.deepEqual(sc2?.props?.["end-position"], [15, 0, 12])
    assert.equal(sc2?.props?.curvature, 0.55)
  })

  it("preserves primitive shape and thin-instance metadata across createLinkedMeshInstance and DTCD FlatBuffers", () => {
    let seq = 1
    const sourceSphere: TwinSceneNode = {
      id: "sphere-src",
      name: "球体1",
      kind: "primitive",
      visible: true,
      position: [1, 2, 3],
      scale: [2, 2, 2],
      props: {
        kitPieceType: "mesh",
        shape: "sphere",
      },
    }
    const doc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: createDefaultTwinSceneSettings(),
      sky: createDefaultTwinSkySettings(),
      cameras: [createDefaultTwinCamera()],
      materials: [],
      nodes: [sourceSphere],
    }
    const linked = createLinkedMeshInstance({
      scene: doc,
      sourceNodeId: "sphere-src",
      makeId: () => `ln-${seq++}`,
      offset: [4, 0, 0],
    })
    assert.ok(linked.createdInstanceId)
    assert.ok(linked.sourceGroupId)

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-linked-thin",
        name: "关联实例验证",
        scene: makeBaseEditableScene(linked.nextScene.nodes ?? []),
      },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    const decSrc = decoded?.scene.nodes?.find((n) => n.id === "sphere-src")
    const decInst = decoded?.scene.nodes?.find((n) => n.id === linked.createdInstanceId)
    assert.equal(decSrc?.kind, "instancedMesh")
    assert.equal(decInst?.kind, "instancedMesh")
    assert.equal(decSrc?.props?.kitPieceType, "thin-instance")
    assert.equal(decInst?.props?.kitPieceType, "thin-instance")
    assert.equal(decSrc?.props?.shape, "sphere")
    assert.equal(decInst?.props?.sourceMeshGroupId, linked.sourceGroupId)
  })

  it("supports camera-frustum dynamic GIS tile streaming, bound 2D popup preview card, and 3D FX viewport progress sliders", () => {
    // 1. Dynamic GIS camera frustum ENU -> WGS84 & altitude -> zoom tile streaming
    const [lon, lat] = enuToLonLat(1200, -850, { lon: 120.15, lat: 30.28 })
    assert.ok(lon > 120.15, "East offset must increase longitude")
    assert.ok(lat > 30.28, "North (-south) offset must increase latitude")
    assert.equal(cameraAltitudeToGisZoom(180, 17), 17)
    assert.ok(cameraAltitudeToGisZoom(25_000, 17) < cameraAltitudeToGisZoom(400, 17))

    const gisNode: TwinSceneNode = {
      id: "gis-dyn-1",
      name: "动态瓦片影像",
      kind: "gisImagery",
      visible: true,
      position: [0, 0, 0],
      props: {
        urlTemplate: "/kits/gis/dyn/{z}/{x}/{y}.png",
        maxLod: 17,
      },
    }
    const gisScene = makeBaseEditableScene([gisNode])
    const lowAltUrls = computeDynamicGisCameraTileUrls(
      {
        mode: "editor",
        activeBoard: { id: "b-dyn", name: "动态GIS", scene: gisScene },
      },
      [350, 220, -280],
      [350, 0, -280],
    )
    assert.ok(
      Array.from(lowAltUrls.values()).some((u) => /\/16\/\d+\/\d+\.png$|\/17\/\d+\/\d+\.png$/.test(u)),
      "Low-altitude camera frustum must dynamically synthesize zoom 16–17 tile neighborhood",
    )

    // 2. Bound 2D popup panel live 3D editor preview card + DTCD popup roundtrip
    const markerMgr: TwinSceneNode = {
      id: "mk-mgr-1",
      name: "告警地标组",
      kind: "marker",
      visible: true,
      position: [0, 0, 0],
      popup: {
        enabled: true,
        panelUid: "panel-2d-alarm",
        mode: "3d",
        offset: [0, 18, 0],
        size: [320, 180],
        autoScale: true,
      },
      props: {
        kitPieceType: "marker-manager-v2",
        "mark-enable-panel": true,
        "mark-panel": "panel-2d-alarm",
        "mark-panel-mode": "3d",
        "mark-panel-size-3D": [320, 180],
        "mark-panel-offset": [0, 18],
      },
    }
    const popupInspectorHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(PlottingNodeInspector, {
          scene: { nodes: [markerMgr] },
          node: markerMgr,
          boards: [
            {
              id: "b-fore",
              name: "前景面板看板",
              scene: {
                cuboids: [
                  {
                    id: "panel-2d-alarm",
                    name: "设备告警详情面板",
                    size: [320, 180, 1],
                    category: "2d",
                  },
                ],
              },
            },
          ],
          onPatchNode: () => {},
        }),
      ),
    )
    assert.ok(
      popupInspectorHtml.includes('data-testid="plotting-bound-panel-preview-card"'),
      `PlottingNodeInspector must render bound 2D panel live 3D viewport preview card (got: ${popupInspectorHtml.slice(Math.max(0, popupInspectorHtml.indexOf("弹窗与交互状态联动") - 40), popupInspectorHtml.indexOf("弹窗与交互状态联动") + 400)})`,
    )
    assert.ok(popupInspectorHtml.includes("设备告警详情面板"))

    // 3. 3D FX viewport live 0%-100% progress sliders + 1-click trial playback buttons
    const fxNodes: TwinSceneNode[] = [
      {
        id: "fx-p1",
        name: "巡检路径",
        kind: "pathAnimation",
        visible: true,
        props: { waypoints: [[0, 0, 0], [10, 0, 10]], previewProgress: 0.42, playing: false },
      },
      {
        id: "fx-l1",
        name: "楼宇分层",
        kind: "layerAnimation",
        visible: true,
        props: { previewProgress: 0.65, previewFloorIndex: 2 },
      },
      {
        id: "fx-e1",
        name: "设备拆解",
        kind: "explodeAnimation",
        visible: true,
        props: { previewProgress: 0.8, distanceFactor: 1.5 },
      },
    ]
    const fxScene = makeBaseEditableScene(fxNodes)
    for (const [id, sliderTestId, trialTestId, pctText] of [
      ["fx-p1", "fx-path-progress-slider", "fx-path-trial-play", "42%"],
      ["fx-l1", "fx-layer-progress-slider", "fx-layer-trial-play", "65%"],
      ["fx-e1", "fx-explode-progress-slider", "fx-explode-trial-play", "80%"],
    ] as const) {
      const toolbarHtml = renderToStaticMarkup(
        React.createElement(TwinFxViewportToolbar, {
          scene: fxScene,
          selectedTwinTarget: { kind: "node", id },
          pathAuthoring: null,
          onChangePathAuthoring: () => {},
        }),
      )
      assert.ok(toolbarHtml.includes(sliderTestId), `${id} toolbar must render ${sliderTestId}`)
      assert.ok(toolbarHtml.includes(trialTestId), `${id} toolbar must render ${trialTestId}`)
      assert.ok(toolbarHtml.includes(pctText), `${id} toolbar must show ${pctText}`)
    }

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-fx-progress",
        name: "动效进度测试",
        scene: makeBaseEditableScene([markerMgr, ...fxNodes]),
      },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.equal(decoded?.scene.nodes?.find((n) => n.id === "mk-mgr-1")?.popup?.panelUid, "panel-2d-alarm")
    assert.ok(
      Math.abs(Number(decoded?.scene.nodes?.find((n) => n.id === "fx-e1")?.props?.previewProgress) - 0.8) < 1e-3,
    )
    assert.equal(decoded?.scene.nodes?.find((n) => n.id === "fx-l1")?.props?.previewFloorIndex, 2)
  })
})
