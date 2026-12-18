import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"

import {
  CanvasDocumentSnapshot,
  TwinEmitterShape,
  TwinGisImageryProvider,
  TwinHeatmapMode,
  TwinPathTrailKind,
  TwinPopupMode,
} from "@/lib/generated/canvas-document/canvas_document"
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

function roundTripDtcd(doc: TwinSceneDocument) {
  const { snapshot } = serializeCanvasDocument({
    mode: "editor",
    activeBoard: {
      id: "board-t4-aliases",
      name: "Tier 4 Aliases",
      scene: {
        ...doc,
        view: "scene",
        cuboids: [],
      },
    },
  })
  const root = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
  const fbsTwin = root.activeBoard()!.twinScene()!
  const unpacked = unpackTwinSceneDocument(fbsTwin)
  const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
  return { snapshot, fbsTwin, unpacked, decodedBoard }
}

describe("M6 Tier-4 pure-FlatBuffers wire aliases (twinSceneWire + twinRenderer)", () => {
  it("keeps twinSceneWire.ts, DTCD serializer in twinRenderer.ts, and this test free of JSON serialization", () => {
    const wireSrc = fs.readFileSync(path.resolve(editorRoot, "src/lib/twinSceneWire.ts"), "utf8")
    const rendererSrc = fs.readFileSync(path.resolve(editorRoot, "src/lib/twinRenderer.ts"), "utf8")
    const testSrc = fs.readFileSync(path.resolve(editorRoot, "src/__tests__/m6_tier4WireAliases.test.ts"), "utf8")
    const serializerEnd = rendererSrc.indexOf("function collectMediaLayers")
    assert.ok(serializerEnd > 0)
    const rendererWireSection = rendererSrc.slice(0, serializerEnd)
    const jsonCallRe = /\bJSON\.(?:stringify|parse)\b/
    assert.equal(jsonCallRe.test(wireSrc), false)
    assert.equal(jsonCallRe.test(rendererWireSection), false)
    assert.equal(jsonCallRe.test(testSrc), false)
  })

  it("round-trips gisImagery.sourceType (lowercased) and bounds fallback in DTCD", () => {
    const { fbsTwin, unpacked } = roundTripDtcd(
      makeTwinDoc({
        nodes: [
          {
            id: "gis-img-wmts",
            name: "WMTS影像",
            kind: "gisImagery",
            visible: true,
            props: {
              sourceType: "WMTS",
              url: "https://example.com/wmts?TileMatrix={TileMatrix}&TileCol={TileCol}&TileRow={TileRow}",
              bounds: { west: 120.1, south: 30.2, east: 120.3, north: 30.4 },
            },
          },
          {
            id: "gis-img-precedence",
            name: "Provider优先",
            kind: "gisImagery",
            visible: true,
            props: {
              provider: "ArcGis",
              sourceType: "wmts",
              westDeg: 110,
              southDeg: 20,
              eastDeg: 112,
              northDeg: 22,
              bounds: { west: 1, south: 2, east: 3, north: 4 },
            },
          },
        ],
      }),
    )

    const rawWmts = fbsTwin.unpack().nodes[0]?.payload as { provider: TwinGisImageryProvider }
    assert.equal(rawWmts.provider, TwinGisImageryProvider.Wmts)

    const wmts = unpacked.nodes?.find((n) => n.id === "gis-img-wmts")
    assert.equal(wmts?.props?.provider, "wmts")
    assert.ok(Math.abs(Number(wmts?.props?.westDeg) - 120.1) < 1e-5)
    assert.ok(Math.abs(Number(wmts?.props?.southDeg) - 30.2) < 1e-5)
    assert.ok(Math.abs(Number(wmts?.props?.eastDeg) - 120.3) < 1e-5)
    assert.ok(Math.abs(Number(wmts?.props?.northDeg) - 30.4) < 1e-5)

    const pref = unpacked.nodes?.find((n) => n.id === "gis-img-precedence")
    assert.equal(pref?.props?.provider, "arcgis")
    assert.equal(pref?.props?.westDeg, 110)
    assert.equal(pref?.props?.southDeg, 20)
    assert.equal(pref?.props?.eastDeg, 112)
    assert.equal(pref?.props?.northDeg, 22)

    const [cesType, cesObj] = encodeTwinNodePayload("gisImagery", { sourceType: "CesiumIon" })
    assert.equal(decodeTwinNodePayload(cesType, cesObj).provider, "cesiumIon")
  })

  it("round-trips gisVector.heightField and showLabels in DTCD", () => {
    const { unpacked } = roundTripDtcd(
      makeTwinDoc({
        nodes: [
          {
            id: "vector-zones",
            name: "矢量分区",
            kind: "gisVector",
            visible: true,
            props: {
              url: "/kits/assets/zones.geojson",
              heightField: "height",
              showLabels: true,
            },
          },
          {
            id: "vector-pref",
            name: "矢量优先",
            kind: "gisVector",
            visible: true,
            props: {
              url: "/kits/assets/zones.geojson",
              heightProperty: "levels",
              heightField: "height",
              showLabel: false,
              showLabels: true,
            },
          },
        ],
      }),
    )

    const vz = unpacked.nodes?.find((n) => n.id === "vector-zones")
    assert.equal(vz?.props?.heightProperty, "height")
    assert.equal(vz?.props?.showLabel, true)

    const vp = unpacked.nodes?.find((n) => n.id === "vector-pref")
    assert.equal(vp?.props?.heightProperty, "levels")
    assert.equal(vp?.props?.showLabel, false)
  })

  it("round-trips shallowWater.foam, single emitter object, and clamped resolution precision in DTCD", () => {
    const { unpacked } = roundTripDtcd(
      makeTwinDoc({
        nodes: [
          {
            id: "flood-shallow",
            name: "浅水淹没",
            kind: "shallowWater",
            visible: true,
            props: {
              simWidth: 64,
              simLength: 64,
              resolution: 64,
              foam: false,
              running: true,
              emitter: { position: [0, 0.8, 0], flowRate: 1.8 },
            },
          },
          {
            id: "flood-clamp-low",
            name: "高精度钳位",
            kind: "shallowWater",
            visible: true,
            props: {
              simWidth: 100,
              resolution: 1000,
              outflowPoints: [],
              emitter: { position: [1, 2, 3], flowRate: 5 },
            },
          },
          {
            id: "flood-clamp-high",
            name: "低精度钳位",
            kind: "shallowWater",
            visible: true,
            props: {
              simWidth: 200,
              resolution: 2,
            },
          },
        ],
      }),
    )

    const flood = unpacked.nodes?.find((n) => n.id === "flood-shallow")
    assert.equal(flood?.props?.foamEnabled, false)
    assert.equal(flood?.props?.precision, 1)
    const outflows = flood?.props?.outflowPoints as Array<{
      position: [number, number, number]
      radius: number
      flowRate: number
    }>
    assert.equal(outflows.length, 1)
    assert.ok(Math.abs(outflows[0]!.position[1] - 0.8) < 1e-5)
    assert.equal(outflows[0]!.radius, 1)
    assert.ok(Math.abs(outflows[0]!.flowRate - 1.8) < 1e-5)

    const lowClamp = unpacked.nodes?.find((n) => n.id === "flood-clamp-low")
    assert.ok(Math.abs(Number(lowClamp?.props?.precision) - 0.15) < 1e-5)
    assert.deepEqual(lowClamp?.props?.outflowPoints, [])

    const highClamp = unpacked.nodes?.find((n) => n.id === "flood-clamp-high")
    assert.equal(highClamp?.props?.precision, 20)

    const [pType, pObj] = encodeTwinNodePayload("shallowWater", {
      simWidth: 64,
      resolution: 64,
      precision: 0.5,
      foamEnabled: false,
      foam: true,
    })
    const decoded = decodeTwinNodePayload(pType, pObj)
    assert.equal(decoded.precision, 0.5)
    assert.equal(decoded.foamEnabled, false)
  })

  it("round-trips heatmap.points[].lon/lat/alt and renderMode=bar3d in DTCD", () => {
    const { fbsTwin, unpacked } = roundTripDtcd(
      makeTwinDoc({
        nodes: [
          {
            id: "rain-heatmap",
            name: "3D柱状热力图",
            kind: "heatmap",
            visible: true,
            props: {
              renderMode: "bar3d",
              points: [
                { lon: 120.15, lat: 30.28, alt: 12.5, value: 88 },
                { lon: 120.152, lat: 30.281, value: 42 },
                { lon: 120.153, lat: 30.282, useGeo: false, position: [3, 4, 5], value: 10 },
              ],
            },
          },
        ],
      }),
    )

    const rawHeatmap = fbsTwin.unpack().nodes[0]?.payload as { mode: TwinHeatmapMode }
    assert.equal(rawHeatmap.mode, TwinHeatmapMode.Bar3d)

    const hm = unpacked.nodes?.find((n) => n.id === "rain-heatmap")
    assert.equal(hm?.props?.mode, "bar3d")
    const pts = hm?.props?.points as Array<{
      position: [number, number, number]
      lonLatAlt: [number, number, number]
      useGeo: boolean
      value: number
    }>
    assert.equal(pts.length, 3)
    assert.equal(pts[0]?.useGeo, true)
    assert.deepEqual(pts[0]?.lonLatAlt, [120.15, 30.28, 12.5])
    assert.equal(pts[0]?.value, 88)
    assert.equal(pts[1]?.useGeo, true)
    assert.deepEqual(pts[1]?.lonLatAlt, [120.152, 30.281, 0])
    assert.equal(pts[2]?.useGeo, false)
    assert.deepEqual(pts[2]?.position, [3, 4, 5])
  })

  it("round-trips pathAnimation.targetId, trail=plane, and loop in DTCD", () => {
    const { fbsTwin, unpacked } = roundTripDtcd(
      makeTwinDoc({
        nodes: [
          {
            id: "park-vehicle-path",
            name: "巡检车路径",
            kind: "pathAnimation",
            visible: true,
            props: {
              targetId: "park-vehicle",
              trail: "plane",
              loop: false,
              waypoints: [
                [0, 0, 0],
                [10, 0, 10],
              ],
            },
          },
          {
            id: "path-pref",
            name: "路径优先",
            kind: "pathAnimation",
            visible: true,
            props: {
              targetNodeId: "agv-1",
              targetId: "agv-ignored",
              trailKind: "pipe",
              trail: "plane",
              loopAnim: true,
              loop: false,
            },
          },
        ],
      }),
    )

    const rawPath = fbsTwin.unpack().nodes[0]?.payload as { trailKind: TwinPathTrailKind }
    assert.equal(rawPath.trailKind, TwinPathTrailKind.Plane)

    const pa = unpacked.nodes?.find((n) => n.id === "park-vehicle-path")
    assert.equal(pa?.props?.targetNodeId, "park-vehicle")
    assert.equal(pa?.props?.trailKind, "plane")
    assert.equal(pa?.props?.loopAnim, false)

    const pref = unpacked.nodes?.find((n) => n.id === "path-pref")
    assert.equal(pref?.props?.targetNodeId, "agv-1")
    assert.equal(pref?.props?.trailKind, "pipe")
    assert.equal(pref?.props?.loopAnim, true)
  })

  it("round-trips particleSystem.emitter=Cone and popup.mode=follow3d in DTCD", () => {
    const { fbsTwin, unpacked, decodedBoard } = roundTripDtcd(
      makeTwinDoc({
        nodes: [
          {
            id: "exhaust-gpu-particles",
            name: "烟囱GPU粒子",
            kind: "particleSystem",
            visible: true,
            props: {
              useGpu: true,
              capacity: 2000,
              emitter: "Cone",
              fluidRender: true,
            },
          },
          {
            id: "park-markers",
            name: "园区点位",
            kind: "marker",
            visible: true,
            popup: {
              enabled: true,
              panelUid: "panel-1",
              mode: "follow3d",
            },
            props: {
              records: [{ id: "mk-1", lon: 120.15, lat: 30.28, alt: 10, status: "normal" }],
            },
          },
        ],
      }),
    )

    const unpackedDoc = fbsTwin.unpack()
    const rawPs = unpackedDoc.nodes[0]?.payload as { emitterShape: TwinEmitterShape }
    assert.equal(rawPs.emitterShape, TwinEmitterShape.Cone)
    assert.equal(unpackedDoc.nodes[1]?.popup?.mode, TwinPopupMode.ThreeDFollow)

    const ps = unpacked.nodes?.find((n) => n.id === "exhaust-gpu-particles")
    assert.equal(ps?.props?.emitterShape, "cone")

    const mk = decodedBoard?.scene.nodes?.find((n) => n.id === "park-markers")
    assert.equal(mk?.popup?.mode, "3dFollow")

    const [prefType, prefObj] = encodeTwinNodePayload("particleSystem", {
      emitterShape: "sphere",
      emitter: "Cone",
    })
    assert.equal(decodeTwinNodePayload(prefType, prefObj).emitterShape, "sphere")
  })
})
