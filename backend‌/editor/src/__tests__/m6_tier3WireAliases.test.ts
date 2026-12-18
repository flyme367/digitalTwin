import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"

import { createMountedCesiumBridge } from "@/lib/cesiumCompatBridge"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import { lonLatAltToEnu } from "@/lib/twinDataBinding"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import {
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"
import {
  decodeCanvasDocumentToBoard,
  decodeTwinNodePayload,
  encodeTwinNodePayload,
  unpackTwinSceneDocument,
} from "@/lib/twinSceneWire"

const editorRoot = path.resolve(import.meta.dirname, "../..")

function makeTwinDoc(overrides: Partial<TwinSceneDocument> = {}): TwinSceneDocument {
  return {
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [],
    materials: [],
    nodes: [],
    interactions: [],
    dataBindings: [],
    extensions: [],
    ...overrides,
  }
}

describe("M6 Tier-3 twinSceneWire prop aliases & cesiumCompatBridge top-level flyTo", () => {
  it("keeps twinSceneWire.ts 100% pure FlatBuffers with zero JSON calls", () => {
    const wireSrc = fs.readFileSync(path.resolve(editorRoot, "src/lib/twinSceneWire.ts"), "utf8")
    assert.equal(wireSrc.includes("JSON.stringify"), false)
    assert.equal(wireSrc.includes("JSON.parse"), false)
  })

  it("encodes gisTerrain flattenPolygons + points (including 2D lon/lat) and preserves flattenZones precedence", () => {
    const [pType, pObj] = encodeTwinNodePayload("gisTerrain", {
      url: "https://example.com/terrain/layer.json",
      flattenPolygons: [
        {
          id: "pad-1",
          heightOffset: 5,
          points: [
            [120.149, 30.279],
            [120.151, 30.279],
            [120.151, 30.281],
            [120.149, 30.281],
          ],
        },
      ],
    })
    const decoded = decodeTwinNodePayload(pType, pObj)
    const zones = decoded.flattenZones as Array<{
      id: string
      polygon: [number, number, number][]
      heightOffset: number
    }>
    assert.equal(zones.length, 1)
    assert.equal(zones[0]?.id, "pad-1")
    assert.equal(zones[0]?.heightOffset, 5)
    assert.deepEqual(zones[0]?.polygon, [
      [120.149, 30.279, 0],
      [120.151, 30.279, 0],
      [120.151, 30.281, 0],
      [120.149, 30.281, 0],
    ])

    const [prefType, prefObj] = encodeTwinNodePayload("gisTerrain", {
      flattenZones: [{ id: "z-pref", polygon: [[1, 2, 3]], heightOffset: 2 }],
      flattenPolygons: [{ id: "z-ignored", points: [[4, 5, 6]], heightOffset: 9 }],
    })
    const prefDecoded = decodeTwinNodePayload(prefType, prefObj)
    assert.equal((prefDecoded.flattenZones as Array<{ id: string }>)[0]?.id, "z-pref")
  })

  it("encodes tiles3d monomerizations (including 2D lon/lat polygons) and preserves monomers precedence", () => {
    const [pType, pObj] = encodeTwinNodePayload("tiles3d", {
      url: "https://example.com/tileset.json",
      monomerizations: [
        {
          id: "mono-bldg-1",
          name: "单体化楼栋A",
          overlayColor: "#00aaff",
          listenHover: true,
          flatten: true,
          polygon: [
            [120.1496, 30.2796],
            [120.1503, 30.2796],
            [120.1503, 30.2802],
            [120.1496, 30.2802],
          ],
        },
      ],
    })
    const decoded = decodeTwinNodePayload(pType, pObj)
    const monomers = decoded.monomers as Array<{
      id: string
      name: string
      overlayColor: string
      flatten: boolean
      polygon: [number, number, number][]
    }>
    assert.equal(monomers.length, 1)
    assert.equal(monomers[0]?.id, "mono-bldg-1")
    assert.equal(monomers[0]?.overlayColor, "#00aaff")
    assert.equal(monomers[0]?.flatten, true)
    assert.deepEqual(monomers[0]?.polygon[0], [120.1496, 30.2796, 0])

    const [prefType, prefObj] = encodeTwinNodePayload("tiles3d", {
      monomers: [{ id: "m-pref", polygon: [[1, 2, 3]] }],
      monomerizations: [{ id: "m-ignored", polygon: [[4, 5, 6]] }],
    })
    const prefDecoded = decodeTwinNodePayload(prefType, prefObj)
    assert.equal((prefDecoded.monomers as Array<{ id: string }>)[0]?.id, "m-pref")
  })

  it("encodes marker records with lon/lat/alt into useGeo + lonLatAlt and preserves items precedence", () => {
    const [pType, pObj] = encodeTwinNodePayload("marker", {
      records: [
        { id: "mk-101", name: "北门哨口", lon: 120.15, lat: 30.28, alt: 10, status: "normal" },
        { id: "mk-102", name: "配电房", lon: 120.152, lat: 30.281, alt: 16.5, status: "warning" },
      ],
    })
    const decoded = decodeTwinNodePayload(pType, pObj)
    const items = decoded.items as Array<{
      key: string
      name: string
      useGeo: boolean
      lonLatAlt: [number, number, number]
      stateId: string
    }>
    assert.equal(items.length, 2)
    assert.equal(items[0]?.key, "mk-101")
    assert.equal(items[0]?.useGeo, true)
    assert.deepEqual(items[0]?.lonLatAlt, [120.15, 30.28, 10])
    assert.equal(items[0]?.stateId, "normal")
    assert.equal(items[1]?.key, "mk-102")
    assert.equal(items[1]?.stateId, "warning")

    const [prefType, prefObj] = encodeTwinNodePayload("marker", {
      items: [{ key: "item-pref", name: "Primary", position: [1, 2, 3] }],
      records: [{ id: "rec-ignored", lon: 120.1, lat: 30.2, alt: 0 }],
    })
    const prefDecoded = decodeTwinNodePayload(prefType, prefObj)
    const prefItems = prefDecoded.items as Array<{ key: string; useGeo: boolean }>
    assert.equal(prefItems[0]?.key, "item-pref")
    assert.equal(prefItems[0]?.useGeo, false)
  })

  it("synthesizes flyline pair from from/to (auto-detecting geodetic vs Cartesian) and defaults uvSpeed to speed", () => {
    const [geoType, geoObj] = encodeTwinNodePayload("flyline", {
      pairs: [],
      from: [120.15, 30.28, 10],
      to: [120.152, 30.281, 16.5],
      curvature: 0.4,
      speed: 2,
    })
    const geoDecoded = decodeTwinNodePayload(geoType, geoObj)
    const geoPairs = geoDecoded.pairs as Array<{
      useGeo: boolean
      startGeo: [number, number, number]
      endGeo: [number, number, number]
      speed: number
      curvature: number
    }>
    assert.equal(geoPairs.length, 1)
    assert.equal(geoPairs[0]?.useGeo, true)
    assert.deepEqual(geoPairs[0]?.startGeo, [120.15, 30.28, 10])
    assert.deepEqual(geoPairs[0]?.endGeo, [120.152, 30.281, 16.5])
    assert.equal(geoPairs[0]?.speed, 2)
    assert.ok(Math.abs((geoPairs[0]?.curvature ?? 0) - 0.4) < 1e-6)
    assert.equal(geoDecoded.uvSpeed, 2)

    const [cartType, cartObj] = encodeTwinNodePayload("flyline", {
      from: [-10, 2, 0],
      to: [15, 8, -5],
      speed: 1.5,
      uvSpeed: 3.5,
    })
    const cartDecoded = decodeTwinNodePayload(cartType, cartObj)
    const cartPairs = cartDecoded.pairs as Array<{
      useGeo: boolean
      start: [number, number, number]
      end: [number, number, number]
    }>
    assert.equal(cartPairs.length, 1)
    assert.equal(cartPairs[0]?.useGeo, false)
    assert.deepEqual(cartPairs[0]?.start, [-10, 2, 0])
    assert.deepEqual(cartPairs[0]?.end, [15, 8, -5])
    assert.equal(cartDecoded.uvSpeed, 3.5)
  })

  it("encodes videoFusion mode=plane, targetId fallback, and synthesizes CameraPoseT from node.position + target across DTCD", () => {
    const [planeType, planeObj] = encodeTwinNodePayload("videoFusion", {
      mode: "plane",
      videoUrl: "/kits/assets/demo.mp4",
    })
    const planeDecoded = decodeTwinNodePayload(planeType, planeObj)
    assert.equal(planeDecoded.kind, "plane")
    assert.equal(planeDecoded.cameraPose, undefined)

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-vf",
        name: "Video Fusion",
        scene: {
          ...makeTwinDoc({
            nodes: [
              {
                id: "video-proj-1",
                name: "监控视频投影",
                kind: "videoFusion",
                visible: true,
                position: [0, 2.0, 6],
                props: {
                  mode: "projection",
                  targetId: "wall-receiver",
                  videoUrl: "/kits/assets/demo.mp4",
                  fov: 45,
                  depthBias: 0.002,
                  target: [0, 1.5, 0],
                },
              },
            ],
          }),
          view: "scene",
          cuboids: [],
        },
      },
    })

    const root = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
    const unpacked = unpackTwinSceneDocument(root.activeBoard()!.twinScene()!)
    const rtVideo = unpacked.nodes?.find((n) => n.id === "video-proj-1")
    assert.ok(rtVideo)
    assert.equal(rtVideo.props?.kind, "projection")
    assert.deepEqual(rtVideo.props?.targetNodeIds, ["wall-receiver"])
    assert.deepEqual(rtVideo.props?.cameraPose, {
      position: [0, 2.0, 6],
      target: [0, 1.5, 0],
    })
  })

  it("encodes layerAnimation targetGroupId/targetId, mode, and liftHeight aliases", () => {
    const [pType, pObj] = encodeTwinNodePayload("layerAnimation", {
      targetGroupId: "bldg-root",
      mode: "drawerPull",
      easing: "exponential",
      liftHeight: 2.5,
    })
    const decoded = decodeTwinNodePayload(pType, pObj)
    assert.equal(decoded.targetBuildingId, "bldg-root")
    assert.equal(decoded.selectMode, "drawerPull")
    assert.equal(decoded.selectDistance, 2.5)
    assert.equal(decoded.selectSpeed, 5)
    assert.equal(decoded.resetSpeed, 5)

    const [fallbackType, fallbackObj] = encodeTwinNodePayload("layerAnimation", {
      targetId: "bldg-fallback",
      mode: "verticalLift",
    })
    const fallbackDecoded = decodeTwinNodePayload(fallbackType, fallbackObj)
    assert.equal(fallbackDecoded.targetBuildingId, "bldg-fallback")
    assert.equal(fallbackDecoded.selectMode, "verticalLift")
  })

  it("encodes spotLight tyndall, range, normalized (target - node.position) direction, and safe zero-length fallback across DTCD", () => {
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "board-spot",
        name: "SpotLight",
        scene: {
          ...makeTwinDoc({
            nodes: [
              {
                id: "spot-angled",
                name: "入口聚光灯",
                kind: "spotLight",
                visible: true,
                position: [0, 5.2, 4.5],
                props: {
                  intensity: 8,
                  tyndall: 0.75,
                  range: 14,
                  target: [0, 0, 3.0],
                },
              },
              {
                id: "spot-zero",
                name: "零向量兜底",
                kind: "spotLight",
                visible: true,
                position: [1, 2, 3],
                props: {
                  volumetricGodRay: false,
                  tyndall: 0.9,
                  target: [1, 2, 3],
                },
              },
            ],
          }),
          view: "scene",
          cuboids: [],
        },
      },
    })

    const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decodedBoard)
    const angled = decodedBoard.scene.nodes?.find((n) => n.id === "spot-angled")
    assert.ok(angled?.props)
    assert.equal(angled.props.volumetricGodRay, true)
    assert.equal(angled.props.rangeM, 14)
    const dir = angled.props.direction as [number, number, number]
    const expectedLen = Math.hypot(0, -5.2, -1.5)
    assert.ok(Math.abs(dir[0]) < 1e-6)
    assert.ok(Math.abs(dir[1] - -5.2 / expectedLen) < 1e-5)
    assert.ok(Math.abs(dir[2] - -1.5 / expectedLen) < 1e-5)

    const zeroSpot = decodedBoard.scene.nodes?.find((n) => n.id === "spot-zero")
    assert.ok(zeroSpot?.props)
    assert.equal(zeroSpot.props.volumetricGodRay, false)
    assert.deepEqual(zeroSpot.props.direction, [0, -1, 0])
  })

  it("exposes top-level bridge.flyTo delegating geo lon/lat to cesiumCamera.flyTo and node/coord targets to viewer.flyTo", async () => {
    const poseCalls: number[][] = []
    const presetCalls: unknown[][] = []
    const worldOrigin = { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 }
    const bridge = createMountedCesiumBridge({
      host: {
        setCesiumCameraPose: (...args) => poseCalls.push(args),
        flyToCameraPreset: (...args) => presetCalls.push(args),
      },
      twinScene: {
        schemaVersion: 2,
        sceneSettings: {
          worldOrigin,
          mainCameraId: "cam-cesium",
          useCesiumCamera: true,
        },
        cameras: [
          {
            id: "cam-cesium",
            name: "Cesium相机",
            kind: "cesium",
            pose: { position: [12, 10, 14], target: [0, 0, 0] },
          },
        ],
        nodes: [{ id: "tower-1", name: "Tower", kind: "gltfModel", position: [20, 5, -10] }],
      },
    })

    assert.equal(typeof bridge.flyTo, "function")
    await bridge.flyTo({ lon: 120.155, lat: 30.285, alt: 350 })
    assert.equal(poseCalls.length, 1)
    const expectedEnu = lonLatAltToEnu(120.155, 30.285, 350, worldOrigin)
    assert.ok(Math.abs(poseCalls[0]![0]! - expectedEnu[0]) < 1e-6)
    assert.ok(Math.abs(poseCalls[0]![1]! - expectedEnu[1]) < 1e-6)
    assert.ok(Math.abs(poseCalls[0]![2]! - expectedEnu[2]) < 1e-6)

    await bridge.flyTo("tower-1")
    assert.equal(poseCalls.length, 2)
    assert.deepEqual(poseCalls[1], [30, 13, 0, 20, 5, -10])

    await bridge.flyTo("preset-overview", { duration: 0.75 })
    assert.deepEqual(presetCalls, [["cam-cesium", "preset-overview", 0.75]])
  })
})
