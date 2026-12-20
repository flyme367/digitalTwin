import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { newControl } from "../controls/catalog"
import {
  OFFICIAL_LUA54_SCRIPT_TEMPLATES,
  createMountedCesiumBridge,
  createShanhaibiBoardScriptRegistry,
  ecefToLonLatAlt,
  extractScriptOriginSuggestion,
  validateExtensionScriptSyntax,
} from "../lib/cesiumCompatBridge"
import type { EditableLayer } from "../lib/editorTypes"
import {
  PRACTICE_BUILDING_ROOT_ID,
  PRACTICE_FREIGHT_CAB_ID,
  PRACTICE_LAYER_ANIM_ID,
  PRACTICE_PASSENGER_CAB_ID,
  PRACTICE_PASSENGER_LINE_ID,
  applyZaoXingJiaOriginToScene,
  computeElevatorFloorStops,
  hasPracticeBuildingElevatorTemplate,
  injectBuildingFloorAndElevatorTemplate,
  parseZaoXingJiaOriginCoord,
  resolveElevatorStatusMeta,
} from "../lib/twinPracticeTemplates"
import type { TwinSceneDocumentFields, TwinSceneNode } from "../lib/twinSceneTypes"
import {
  buildWhaleMapImageryServiceUrl,
  computeWhaleMapGeoArea,
  computeWhaleMapGeoDistance,
  formatWhaleMapLonLat,
  readWhaleMap2dConfig,
  resolveSearchToMapLinkage,
  writeWhaleMap2dConfigPatch,
} from "../lib/whaleMap2dRuntime"

describe("WhaleTwin Phase 6 Practice Templates, WhaleMap 2D & Cesium/Clone Deep Parity", () => {
  it("Item 1: parses ZaoXingJia origin coordinates and builds floor-layer + dual-elevator practice template", () => {
    const zxj2 = parseZaoXingJiaOriginCoord("120.1551, 30.2741")
    assert.deepEqual(zxj2, { lon: 120.1551, lat: 30.2741 })
    const zxj3 = parseZaoXingJiaOriginCoord("116.391935，39.907123，18.5")
    assert.deepEqual(zxj3, { lon: 116.391935, lat: 39.907123, alt: 18.5 })

    const originScene = applyZaoXingJiaOriginToScene({ nodes: [] } as TwinSceneDocumentFields, zxj3!)
    assert.equal(originScene.sceneSettings?.worldOrigin?.lon, 116.391935)
    assert.equal(originScene.sceneSettings?.worldOrigin?.lat, 39.907123)
    assert.equal(originScene.sceneSettings?.worldOrigin?.alt, 18.5)

    // Official manual `kaxr3tebzpomrv9n` Section 1.4 exact example: 01F=1663, 16F=868 -> 15 intervals of -53
    const stops2d = computeElevatorFloorStops({ bottomY: 1663, topY: 868, floorCount: 16 })
    assert.equal(stops2d.length, 16)
    assert.equal(stops2d[0]?.label, "01F")
    assert.equal(stops2d[0]?.y, 1663)
    assert.equal(stops2d[1]?.y, 1610)
    assert.equal(stops2d[15]?.label, "16F")
    assert.equal(stops2d[15]?.y, 868)

    const pMeta = resolveElevatorStatusMeta("up", "passenger")
    const fMeta = resolveElevatorStatusMeta("stopped", "freight")
    assert.equal(pMeta.cabColorHex, "#a855f7")
    assert.equal(fMeta.cabColorHex, "#22c55e")
    assert.equal(pMeta.microFormula3d, "[{:value}, {:data}, {:value}]")

    const injectedLift = injectBuildingFloorAndElevatorTemplate(
      { nodes: [] } as TwinSceneDocumentFields,
      { floorCount: 4, animationStyle: "lift", expanded: true, activeFloor: 3, passengerStatus: "up" },
    )
    assert.equal(hasPracticeBuildingElevatorTemplate(injectedLift.nodes), true)
    assert.ok(injectedLift.nodes?.some((n) => n.id === PRACTICE_BUILDING_ROOT_ID))
    assert.ok(injectedLift.nodes?.some((n) => n.id === PRACTICE_LAYER_ANIM_ID))
    const pCab = injectedLift.nodes?.find((n) => n.id === PRACTICE_PASSENGER_CAB_ID)
    const fCab = injectedLift.nodes?.find((n) => n.id === PRACTICE_FREIGHT_CAB_ID)
    const pLine = injectedLift.nodes?.find((n) => n.id === PRACTICE_PASSENGER_LINE_ID)
    assert.ok(pCab && fCab && pLine)
    assert.equal((pLine.props?.points as unknown[])?.length, 2, "Elevator solid line must have exactly 2 vertices")

    // Switch to drawer pull-out mode idempotently
    const injectedDrawer = injectBuildingFloorAndElevatorTemplate(injectedLift, {
      floorCount: 4,
      animationStyle: "drawer",
      expanded: true,
      activeFloor: 2,
      passengerStatus: "down",
    })
    const f2 = injectedDrawer.nodes?.find((n) => n.id === "practice-bldg-1-f2")
    assert.ok((f2?.position?.[2] ?? 0) > 0, "Selected floor should pull out along +Z in drawer mode")
  })

  it("Item 2: round-trips WhaleMap 2D services, computes geo distance/area/coords, and links Search Box to Map markers & popups", () => {
    const mapLayer: EditableLayer = {
      id: "map-layer-1",
      name: "GIS电子地图（基础）",
      category: "map",
      presetId: "map-gis",
      center: [0, 0, 0],
      size: [640, 420, 1],
      color: [0.12, 0.42, 0.62],
    }

    const baseCfg = readWhaleMap2dConfig(mapLayer)
    assert.equal(baseCfg.markers.length, 4)
    const customCfg = {
      ...baseCfg,
      imageryProtocol: "tianditu-wmts" as const,
      tiandituLayer: "vec_w" as const,
      tiandituKey: "tk_demo_123",
      windFieldEnabled: true,
      markers: baseCfg.markers.map((m) =>
        m.name === "北京中心" ? { ...m, popupLayerId: "popup-bj" } : m,
      ),
    }
    const tiandituUrl = buildWhaleMapImageryServiceUrl(customCfg)
    assert.ok(tiandituUrl.includes("t0.tianditu.gov.cn/vec_w/wmts"))
    assert.ok(tiandituUrl.includes("LAYER=vec"))
    assert.ok(tiandituUrl.includes("tk=tk_demo_123"))

    const mapboxUrl = buildWhaleMapImageryServiceUrl({
      ...customCfg,
      imageryProtocol: "mapbox-mvt",
      mapboxAccessToken: "pk.test_999",
      mapboxStyleUrl: "mapbox://styles/mapbox/navigation-night-v1",
    })
    assert.ok(mapboxUrl.includes("api.mapbox.com/styles/v1/mapbox/navigation-night-v1/tiles"))
    assert.ok(mapboxUrl.includes("access_token=pk.test_999"))

    mapLayer.widgetConfig = writeWhaleMap2dConfigPatch(mapLayer.widgetConfig, customCfg)
    const roundTripped = readWhaleMap2dConfig(mapLayer)
    assert.equal(roundTripped.imageryProtocol, "tianditu-wmts")
    assert.equal(roundTripped.tiandituKey, "tk_demo_123")
    assert.equal(roundTripped.windFieldEnabled, true)

    // Geodetic multi-point distance (Hangzhou -> Shanghai -> Beijing) & spherical polygon area
    const dist = computeWhaleMapGeoDistance([
      [120.1551, 30.2741],
      [121.4737, 31.2304],
      [116.3919, 39.9071],
    ])
    assert.ok(dist.totalMeters > 1_100_000 && dist.totalMeters < 1_500_000)
    assert.equal(dist.fromOriginMeters.length, 3)
    assert.ok((dist.fromOriginMeters[2] ?? 0) > 1_000_000)

    const area = computeWhaleMapGeoArea([
      [120.0, 30.0],
      [121.0, 30.0],
      [121.0, 31.0],
      [120.0, 31.0],
    ])
    assert.ok(area.sqKilometers > 9_000 && area.sqKilometers < 12_500)
    assert.equal(formatWhaleMapLonLat(120.1551, 30.2741), "120.1551°E, 30.2741°N")

    // Search Box -> 2D WhaleMap marker + bound popup + 3D WhaleTwin marker linkage (`288_whalemap_search_link`)
    const searchLayer: EditableLayer = {
      id: "search-1",
      name: "搜索框",
      category: "control",
      presetId: "control-search",
      center: [0, 0, 0],
      size: [280, 44, 1],
      color: [0.2, 0.6, 0.9],
      control: newControl("search"),
      chart: {
        kind: "bar",
        data: {
          selectionPass: { enabled: true, paramName: "selectedStation" },
        },
      },
    }
    const twinLayer: EditableLayer = {
      id: "twin-1",
      name: "鲸孪生",
      category: "3d",
      presetId: "3d-whaletwin",
      center: [0, 0, 0],
      size: [1920, 1080, 1],
      color: [0, 0.5, 1],
      twinScene: {
        cuboids: [],
        nodes: [
          {
            id: "mk-3d-bj",
            name: "北京中心基站",
            kind: "marker",
            visible: true,
            position: [12, 2, -8],
          },
        ],
      },
    }

    const linked = resolveSearchToMapLinkage({
      searchLayer,
      rawQuery: "北京",
      boardLayers: [searchLayer, mapLayer, twinLayer],
    })
    assert.deepEqual(linked.paramUpdate, { key: "selectedStation", value: "北京" })
    assert.equal(linked.updatedMapConfigs.length, 1)
    assert.equal(linked.updatedMapConfigs[0]?.matchedMarker?.name, "北京中心")
    assert.deepEqual(linked.popupLayerIdsToOpen, ["popup-bj"])
    assert.equal(linked.matched3dTargets.length, 1)
    assert.equal(linked.matched3dTargets[0]?.nodeId, "mk-3d-bj")
  })

  it("Item 3: supports CesiumJS ECEF + 3DTiles + entities.add + zoomTo, origin suggestion, and async-batched 3D clone()/remove()", async () => {
    for (const tpl of OFFICIAL_LUA54_SCRIPT_TEMPLATES) {
      assert.equal(validateExtensionScriptSyntax(tpl.code), null, `Syntax error in template ${tpl.id}`)
    }

    // Verify ECEF conversion & `extractScriptOriginSuggestion`
    const ecefLlh = ecefToLonLatAlt(4401744.644145314, 225051.41078911052, 4595420.374784433)
    assert.ok(ecefLlh.lat > 45 && ecefLlh.lat < 47)
    assert.ok(ecefLlh.lon > 2 && ecefLlh.lon < 4)

    const sugDeg = extractScriptOriginSuggestion(
      OFFICIAL_LUA54_SCRIPT_TEMPLATES[0]!.code,
    )
    assert.deepEqual(sugDeg, { lon: 116.3974, lat: 39.9087, alt: 350, source: "fromDegrees" })
    const sugEcef = extractScriptOriginSuggestion(
      `local p = Cesium.Cartesian3(4401744.644145314, 225051.41078911052, 4595420.374784433)`,
    )
    assert.equal(sugEcef?.source, "ecef")

    // Execute CesiumJS bridge APIs from official chapters 373 & 374
    let currentTwin: TwinSceneDocumentFields = {
      sceneSettings: {
        mainCameraId: "cam-cesium",
        useCesiumCamera: true,
        worldOrigin: {
          adaptive: true,
          lon: 116.391935,
          lat: 39.907123,
          alt: 0,
          activePresetIndex: 0,
          presets: [{ name: "位置1", lon: 116.391935, lat: 39.907123, alt: 0 }],
        },
      },
      cameras: [
        {
          id: "cam-cesium",
          name: "Cesium相机",
          kind: "cesium",
          pose: { position: [10, 10, 10], target: [0, 0, 0] },
        },
      ],
      nodes: [
        {
          id: "gis-root",
          name: "GIS层",
          kind: "transformGroup",
          visible: true,
          position: [0, 0, 0],
        },
        {
          id: "tpl-device",
          name: "传感器模板",
          kind: "primitive",
          visible: true,
          position: [1, 0.5, 2],
        },
      ],
    }

    let lastPose: number[] | null = null as number[] | null
    const buildBridge = () =>
      createMountedCesiumBridge({
        host: {
          setCesiumCameraPose: (...coords) => {
            lastPose = coords
          },
        },
        twinScene: currentTwin,
        onUpdateTwinScene: (patch) => {
          currentTwin = { ...currentTwin, ...patch }
        },
      })

    const { Cesium, viewer } = buildBridge()
    assert.equal(Cesium.VERSION, "1.114.0")
    viewer.scene.camera.setView({
      destination: new Cesium.Cartesian3(
        4401744.644145314,
        225051.41078911052,
        4595420.374784433,
      ),
      orientation: new Cesium.HeadingPitchRoll(5.6467, -0.2766, 6.2811),
    })
    assert.ok(lastPose && lastPose.every((n: number) => Number.isFinite(n)))

    const tileset = await Cesium.Cesium3DTileset.fromIonAssetId(16421)
    viewer.scene.primitives.add(tileset)
    assert.equal(viewer.scene.primitives.length, 1)
    assert.ok(currentTwin.nodes?.some((n) => n.kind === "tiles3d" && n.props?.ionAssetId === 16421))

    const entity = viewer.entities.add({
      position: Cesium.Cartesian3.fromDegrees(116.391935, 39.907123),
      point: { color: Cesium.Color.YELLOW, pixelSize: 10 },
    })
    assert.ok(currentTwin.nodes?.some((n) => n.id === entity.id))
    const zoomed = await viewer.zoomTo(
      entity,
      new Cesium.HeadingPitchRange(Cesium.Math.toRadians(30), -Cesium.Math.toRadians(45), 500),
    )
    assert.equal(zoomed, true)
    assert.equal(viewer.entities.remove(entity), true)
    assert.equal(currentTwin.nodes?.some((n) => n.id === entity.id), false)

    // Test async-batched React-like `updateTwinScene` with rapid `clone()` -> `setOption()` -> `clone()` -> `remove()`
    // AND GIS-node `getMountedInstance()` returning `{ Cesium, viewer, node }`
    let reactFlushedTwin: TwinSceneDocumentFields = structuredClone(currentTwin)
    const pendingUpdaters: Array<(prev: TwinSceneDocumentFields) => TwinSceneDocumentFields> = []
    const flushReactBatch = () => {
      while (pendingUpdaters.length > 0) {
        const fn = pendingUpdaters.shift()!
        reactFlushedTwin = fn(reactFlushedTwin)
      }
    }

    const twinLayer: EditableLayer = {
      id: "twin-slot-1",
      name: "鲸孪生",
      category: "3d",
      presetId: "3d-whaletwin",
      center: [0, 0, 0],
      size: [1920, 1080, 1],
      color: [0, 0.5, 1],
      get twinScene() {
        return reactFlushedTwin as EditableLayer["twinScene"]
      },
    }

    const registry = createShanhaibiBoardScriptRegistry({
      getProjectName: () => "Phase6Project",
      getProjectVariable: () => "",
      setProjectVariable: () => {},
      listLayers: () => [twinLayer],
      getStandaloneTwinScene: () => null,
      readLayerOption: () => undefined,
      writeLayerOption: () => {},
      readLayerRows: () => [],
      updateTwinScene: (_slotId, updater) => {
        // Simulate React async state queueing (NOT applied synchronously to `reactFlushedTwin`!)
        pendingUpdaters.push(updater)
      },
      getMountedInstanceForLayer: () => buildBridge(),
      getExtensionInstancesForTarget: () => [],
      onApplySelection: () => {},
      onWithdrawSelection: () => {},
    })

    // 1) `getMountedInstance()` on 3D `gis-root` node exposes `{ Cesium, viewer, node }`
    const gisElem = registry.resolveElementByTarget("twin-slot-1::gis-root")
    const mountedInst = gisElem.getMountedInstance() as {
      Cesium?: unknown
      viewer?: unknown
      node?: TwinSceneNode
    }
    assert.ok(mountedInst?.Cesium && mountedInst?.viewer)
    assert.equal(mountedInst?.node?.id, "gis-root")

    // 2) Sequential `clone()` + `setOption()` before React flushes `pendingUpdaters`
    const templateElem = registry.resolveElementByTarget("twin-slot-1::tpl-device")
    templateElem.remove() // Non-cloned authored node MUST NOT be deleted
    assert.equal(templateElem.isEmpty(), false)

    const c1 = await templateElem.clone("传感器_A")
    c1.setOption(["position"], [5, 0.5, 2])
    const c2 = await templateElem.clone("传感器_B")
    c2.setOption(["position"], [9, 0.5, 2])

    assert.equal(c1.name, "传感器_A")
    assert.deepEqual(c1.getOption(["position"]), [5, 0.5, 2])
    assert.equal(c2.name, "传感器_B")
    assert.deepEqual(c2.getOption(["position"]), [9, 0.5, 2])

    flushReactBatch()
    assert.ok(reactFlushedTwin.nodes?.some((n) => n.name === "传感器_A" && n.position?.[0] === 5))
    assert.ok(reactFlushedTwin.nodes?.some((n) => n.name === "传感器_B" && n.position?.[0] === 9))

    // Deleting cloned c1 removes ONLY c1 and marks c1.isEmpty() === true immediately
    c1.remove()
    assert.equal(c1.isEmpty(), true)
    assert.equal(c2.isEmpty(), false)
    flushReactBatch()
    assert.equal(reactFlushedTwin.nodes?.some((n) => n.name === "传感器_A"), false)
    assert.equal(reactFlushedTwin.nodes?.some((n) => n.name === "传感器_B"), true)
  })
})
