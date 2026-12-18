import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { buildTiandituWmtsUrl } from "@/components/GisImportDialog"
import {
  applyWhaleTwinOneClickPerfOptimization,
  diagnoseWhaleTwinPerformanceBottlenecks,
} from "@/lib/telemetryDiagnostics"
import { applyTwinDataBindings, lonLatAltToEnu } from "@/lib/twinDataBinding"
import {
  decodeTwinNodePayload,
  encodeTwinNodePayload,
} from "@/lib/twinSceneWire"
import {
  alignModelNodeToGisLonLat,
  applyGisBasemapOrthoRegistrationScene,
  computeCoordinateMeasurement,
  computePolygonAreaMeasurement,
  computePolylineDistanceMeasurement,
  convertDuplicateModelsToInstancedMesh,
  convertMaxOrDccMaterialsToStandardPbr,
  enuToLonLatAlt,
} from "@/lib/twinSpatialMeasurement"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"

describe("WhaleTwin Phase 4 Full Manual Parity (Blocks 1–4)", () => {
  it("Block 1: builds Tianditu WMTS URLs, round-trips GIS wire payloads, and performs WGS84 <-> ENU + ortho basemap registration", () => {
    const wmtsUrl = buildTiandituWmtsUrl("img", "default", "w", "demo_tk_123")
    assert.ok(wmtsUrl.includes("https://t0.tianditu.gov.cn/img_w/wmts"))
    assert.ok(wmtsUrl.includes("LAYER=img&STYLE=default&TILEMATRIXSET=w"))
    assert.ok(wmtsUrl.includes("TILEMATRIX={z}&TILEROW={y}&TILECOL={x}&tk=demo_tk_123"))

    const origin = { adaptive: false, lon: 120.1551, lat: 30.2741, alt: 12.5 }
    const targetLlh: [number, number, number] = [120.1625, 30.2812, 48.0]
    const enu = lonLatAltToEnu(targetLlh[0], targetLlh[1], targetLlh[2], origin)
    const recovered = enuToLonLatAlt(enu, origin)
    assert.ok(Math.abs(recovered[0] - targetLlh[0]) < 1e-7)
    assert.ok(Math.abs(recovered[1] - targetLlh[1]) < 1e-7)
    assert.ok(Math.abs(recovered[2] - targetLlh[2]) < 1e-3)

    const baseDoc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: {
        ...createDefaultTwinSceneSettings(),
        worldOrigin: origin,
        mainCameraId: "cam-main",
      },
      sky: {
        clouds: { enabled: true },
        fog: { enabled: true, density: 0.002 },
      },
      cameras: [createDefaultTwinCamera()],
      nodes: [
        {
          id: "bim-tower",
          name: "主楼模型",
          kind: "gltfModel",
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          props: { modelUrl: "/kits/tower.glb" },
        },
        {
          id: "gis-ion-img",
          name: "Cesium Ion 影像",
          kind: "gisImagery",
          props: {
            provider: "cesiumIon",
            assetId: "3954",
            projection: "plateCarree",
            maxLod: 20,
          },
        },
        {
          id: "gis-vec",
          name: "园区矢量边界",
          kind: "gisVector",
          props: {
            format: "geojson",
            url: "/kits/park.geojson",
            disableDepthTest: true,
            extrudeScale: 2.5,
            decimalPrecision: 5,
            selectedColor: "#facc15",
          },
        },
      ],
    }

    const orthoScene = applyGisBasemapOrthoRegistrationScene(baseDoc, {
      orthoWidthM: 3840,
      clearCloudsAndFog: true,
    })
    const cam = orthoScene.cameras![0]!
    assert.equal(cam.ortho, true)
    assert.equal(cam.orthoWidth, 3840)
    assert.deepEqual(cam.pose?.target, [0, 0, 0])
    assert.ok((cam.pose?.position[1] ?? 0) >= 3840)
    assert.equal(orthoScene.sky?.clouds?.enabled, false)
    assert.equal(orthoScene.sky?.fog?.enabled, false)

    const alignedTower = alignModelNodeToGisLonLat(
      baseDoc.nodes![0]!,
      { lon: targetLlh[0], lat: targetLlh[1], alt: targetLlh[2], headingDeg: 35 },
      origin,
    )
    assert.ok(Math.abs((alignedTower.position?.[0] ?? 0) - enu[0]) < 1e-2)
    assert.ok(Math.abs((alignedTower.position?.[1] ?? 0) - enu[1]) < 1e-2)
    assert.ok(Math.abs((alignedTower.position?.[2] ?? 0) - enu[2]) < 1e-2)
    assert.equal(alignedTower.rotationDeg?.[1], 35)

    const [imgType, imgObj] = encodeTwinNodePayload("gisImagery", baseDoc.nodes![1]!.props ?? {})
    const decImgProps = decodeTwinNodePayload(imgType, imgObj)
    assert.equal(decImgProps.provider, "cesiumIon")
    assert.equal(decImgProps.assetId, "3954")
    assert.equal(decImgProps.projection, "plateCarree")

    const [vecType, vecObj] = encodeTwinNodePayload("gisVector", baseDoc.nodes![2]!.props ?? {})
    const decVecProps = decodeTwinNodePayload(vecType, vecObj)
    assert.equal(decVecProps.disableDepthTest, true)
    assert.ok(Math.abs(Number(decVecProps.extrudeScale) - 2.5) < 1e-5)
  })

  it("Block 3: binds multi-row trajectory data tables to pathAnimation in both lonLat and Shanhaibi space (X,Z,Y) coordinates", () => {
    const origin = { adaptive: false, lon: 120.0, lat: 30.0, alt: 0 }
    const doc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: {
        ...createDefaultTwinSceneSettings(),
        worldOrigin: origin,
      },
      nodes: [
        {
          id: "patrol-anim-geo",
          name: "巡检车GPS轨迹回放",
          kind: "pathAnimation",
          position: [0, 0, 0],
          props: {
            targetNodeId: "car-1",
            dataCoordType: "lonLat",
            pathDataKind: "historyTrail",
            dataPosField: "gps",
            dataClosedField: "loopClosed",
          },
        },
        {
          id: "patrol-anim-space",
          name: "室内AGV空间路径回放",
          kind: "pathAnimation",
          position: [0, 0, 0],
          props: {
            targetNodeId: "agv-1",
            dataCoordType: "space",
            pathDataKind: "historyPos",
            dataPosField: "pos",
          },
        },
      ],
      dataBindings: [
        {
          id: "bind-geo",
          targetNodeId: "patrol-anim-geo",
          mode: "lonLatAlt",
          sourceId: "src-gps",
          fieldMap: {},
        },
        {
          id: "bind-space",
          targetNodeId: "patrol-anim-space",
          mode: "space",
          sourceId: "src-agv",
          fieldMap: { axisOrder: "xzy" },
        },
      ],
    }

    const res = applyTwinDataBindings(doc, {
      resolvedTablesBySourceId: new Map([
        [
          "src-gps",
          [
            {
              id: "t-gps",
              name: "t-gps",
              columns: [],
              columnTypes: {},
              rows: [
                { gps: "120.0,30.0,0", loopClosed: "true" },
                { gps: "120.005,30.0,10", loopClosed: "true" },
                { gps: "120.005,30.005,10", loopClosed: "true" },
              ],
            },
          ],
        ],
        [
          "src-agv",
          [
            {
              id: "t-agv",
              name: "t-agv",
              columns: [],
              columnTypes: {},
              rows: [
                { pos: "10,20,5" },
                { pos: "30,45,5" },
              ],
            },
          ],
        ],
      ]),
    })

    const geoNode = res.doc.nodes?.find((n) => n.id === "patrol-anim-geo")
    assert.deepEqual(geoNode?.position, [0, 0, 0])
    const geoWaypoints = geoNode?.props?.waypoints as number[][]
    assert.equal(geoWaypoints.length, 3)
    assert.deepEqual(geoWaypoints[0], [0, 0, 0])
    assert.ok(geoWaypoints[1]![0]! > 400)
    assert.ok(Math.abs(geoWaypoints[1]![1]! - 10) < 0.1)
    assert.equal(geoNode?.props?.movementTracksType, "trail")
    assert.equal(geoNode?.props?.showTrail, true)
    assert.equal(geoNode?.props?.closed, true)

    const spaceNode = res.doc.nodes?.find((n) => n.id === "patrol-anim-space")
    const spaceWaypoints = spaceNode?.props?.waypoints as number[][]
    assert.deepEqual(spaceWaypoints, [
      [10, 5, 20],
      [30, 5, 45],
    ])
    assert.equal(spaceNode?.props?.movementTracksType, "history")
  })

  it("Block 4: computes 3D distance, polygon area, and dual XYZ/WGS84 coordinates accurately", () => {
    const dist = computePolylineDistanceMeasurement([
      [0, 0, 0],
      [30, 0, 40],
      [30, 0, 1040],
    ])
    assert.equal(dist.vertices.length, 3)
    assert.equal(dist.vertices[0]?.cumulativeLabel, "起点 0 m")
    assert.equal(dist.vertices[1]?.cumulativeMeters, 50)
    assert.equal(dist.totalMeters, 1050)
    assert.equal(dist.totalLabel, "1.050 km")

    const area = computePolygonAreaMeasurement([
      [0, 0, 0],
      [100, 0, 0],
      [100, 0, 120],
      [0, 0, 120],
    ])
    assert.equal(area.planarAreaSqM, 12_000)
    assert.equal(area.perimeterMeters, 440)
    assert.ok(area.areaLabel.includes("1.20 公顷"))
    assert.deepEqual(area.centroid, [50, 0, 60])

    const origin = { adaptive: false, lon: 120.1551, lat: 30.2741, alt: 5 }
    const sampleEnu = lonLatAltToEnu(120.158, 30.276, 18, origin)
    const coord = computeCoordinateMeasurement(sampleEnu, origin)
    assert.deepEqual(coord.shanhaibiSpaceXzy, [sampleEnu[0], sampleEnu[2], sampleEnu[1]])
    assert.ok(Math.abs(coord.lonLatAlt[0] - 120.158) < 1e-6)
    assert.ok(Math.abs(coord.lonLatAlt[1] - 30.276) < 1e-6)
    assert.ok(Math.abs(coord.lonLatAlt[2] - 18) < 1e-3)
  })

  it("Block 4: normalizes MAX/V-Ray materials to PBR, batches duplicate GLTFs into instancedMesh, and resolves lag bottlenecks in one click", () => {
    const heavyDoc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: {
        ...createDefaultTwinSceneSettings(),
        quality: { disablePrepass: false },
        postProcess: {
          ssr: { enabled: true },
          dof: { enabled: true },
          ao: { enabled: true, mode: "ssao" },
        },
      },
      sky: {
        clouds: { enabled: true },
        fog: { enabled: true, volumetricEnabled: true },
        sun: {
          shadowsEnabled: true,
          cascades: 4,
          shadowResolution: 2048,
          contactShadows: { enabled: true },
        },
      },
      materials: [
        {
          id: "mat-max-ground",
          name: "3dsMax园区地面材质",
          kind: "pbr",
          pbr: {
            lit: false,
            unlit: true,
            ior: 8.5,
            backfaceCulling: true,
            ...( { glossiness: 80, specularLevel: 50 } as Record<string, unknown> ),
          },
        },
      ],
      nodes: [
        {
          id: "park-ground",
          name: "园区地面",
          kind: "gltfModel",
          position: [0, 0, 0],
          materialId: "mat-max-ground",
          castShadows: true,
          props: { modelUrl: "/kits/ground.glb" },
        },
        {
          id: "lamp-1",
          name: "路灯A",
          kind: "gltfModel",
          position: [10, 0, 0],
          materialId: "mat-lamp",
          props: { modelUrl: "/kits/lamp.glb" },
        },
        {
          id: "lamp-2",
          name: "路灯B",
          kind: "gltfModel",
          position: [20, 0, 0],
          materialId: "mat-lamp",
          props: { modelUrl: "/kits/lamp.glb" },
        },
        {
          id: "lamp-3",
          name: "路灯C",
          kind: "gltfModel",
          position: [30, 0, 0],
          materialId: "mat-lamp",
          props: { modelUrl: "/kits/lamp.glb" },
        },
        {
          id: "city-oblique",
          name: "倾斜摄影实景",
          kind: "tiles3d",
          props: {
            tilesetUrl: "/kits/tileset.json",
            maximumScreenSpaceError: 8,
            skipLevelOfDetail: false,
          },
        },
      ],
    }

    const pbrConv = convertMaxOrDccMaterialsToStandardPbr(heavyDoc)
    assert.equal(pbrConv.normalizedMaterialCount, 1)
    assert.equal(pbrConv.groundDoubleSidedFixedCount, 1)
    const normMat = pbrConv.scene.materials![0]!
    assert.equal(normMat.pbr?.ior, 1.5)
    assert.equal(normMat.pbr?.roughness, 0.2)
    assert.equal(normMat.pbr?.lit, true)
    assert.equal(normMat.pbr?.unlit, false)
    assert.equal(normMat.pbr?.backfaceCulling, false)

    const beforeBottlenecks = diagnoseWhaleTwinPerformanceBottlenecks(pbrConv.scene)
    assert.equal(beforeBottlenecks.length, 5)

    const instOnly = convertDuplicateModelsToInstancedMesh(pbrConv.scene)
    assert.equal(instOnly.mergedGroupCount, 1)
    assert.equal(instOnly.collapsedNodeCount, 2)
    const instNode = instOnly.scene.nodes?.find((n) => n.kind === "instancedMesh")
    assert.ok(instNode)
    assert.equal(((instNode.props?.instances ?? []) as unknown[]).length, 3)

    const opt = applyWhaleTwinOneClickPerfOptimization(pbrConv.scene)
    assert.equal(opt.collapsedInstances, 2)
    assert.ok(opt.appliedActions.length >= 4)
    const afterBottlenecks = diagnoseWhaleTwinPerformanceBottlenecks(opt.scene)
    assert.equal(afterBottlenecks.length, 0)
  })
})
