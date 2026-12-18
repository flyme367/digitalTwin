import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { ByteBuffer } from "flatbuffers"

import { InspectorPanel } from "@/components/InspectorPanel"
import {
  TwinNodeInspector,
  applyCameraOptionPatch,
  applyNodeSchemaOptionPatch,
  applyP02OptionPatch,
  parseHeatmapCsvLines,
  parseWalkPathCsvLines,
  twinCameraToOptions,
  twinNodeToSchemaOptions,
} from "@/components/inspector/TwinNodeInspector"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  kitPieceOptionDefinitionsFor,
  resolve3dNodeSchemaType,
} from "@/kits/optionSchema"
import { CanvasDocumentSnapshot } from "@/lib/generated/canvas-document/canvas_document"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import {
  decodeTwinNodePayload,
  encodeTwinNodePayload,
  unpackTwinSceneDocument,
} from "@/lib/twinSceneWire"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"

const noop = () => {}
const editorRoot = path.resolve(import.meta.dirname, "../..")

function makeTwinDoc(overrides: Partial<TwinSceneDocument> = {}): TwinSceneDocument {
  return {
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [createDefaultTwinCamera()],
    materials: [],
    nodes: [],
    cuboids: [],
    ...overrides,
  }
}

function renderInspector(
  doc: TwinSceneDocument,
  target: Parameters<typeof TwinNodeInspector>[0]["selectedTarget"],
  extraProps: Partial<Parameters<typeof TwinNodeInspector>[0]> = {},
): string {
  return renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(TwinNodeInspector, {
        scene: doc,
        selectedTarget: target,
        selectedLayer: null,
        onSelectTarget: noop,
        onUpdateScene: noop,
        ...extraProps,
      }),
    ),
  )
}

describe("M6 Round 3B: Tier-1 Inspector, Schema & Wire Fixes", () => {
  it("obeys zero-JSON discipline in TwinNodeInspector.tsx and twinSceneWire.ts", () => {
    const inspectorSrc = fs.readFileSync(
      path.resolve(editorRoot, "src/components/inspector/TwinNodeInspector.tsx"),
      "utf8",
    )
    const wireSrc = fs.readFileSync(
      path.resolve(editorRoot, "src/lib/twinSceneWire.ts"),
      "utf8",
    )
    assert.equal(inspectorSrc.includes("JSON.stringify"), false)
    assert.equal(inspectorSrc.includes("JSON.parse"), false)
    assert.equal(wireSrc.includes("JSON.stringify"), false)
    assert.equal(wireSrc.includes("JSON.parse"), false)
  })

  it("T1-04-04: cloud-wind-speed > 0 auto-enables independentWind unless explicitly disabled", () => {
    const base = makeTwinDoc({
      sky: {
        ...createDefaultTwinSkySettings(),
        clouds: { enabled: true, independentWind: false, windSpeedKmh: 0 },
      },
    })
    const autoEnabled = applyP02OptionPatch(base, "cloud-wind-speed", 120)
    assert.equal(autoEnabled.sky?.clouds?.windSpeedKmh, 120)
    assert.equal(autoEnabled.sky?.clouds?.independentWind, true)

    const explicitlyDisabled = applyP02OptionPatch(base, "cloud-wind-speed", 120, {
      explicitCloudWindOff: true,
    })
    assert.equal(explicitlyDisabled.sky?.clouds?.windSpeedKmh, 120)
    assert.equal(explicitlyDisabled.sky?.clouds?.independentWind, false)
  })

  it("T1-05-03: wires preset-perspectives <-> cam.presets and renders capture/fly-to buttons", () => {
    const cam = createDefaultTwinCamera({
      position: [12, 6, 14],
      target: [1, 0, -2],
    })
    const patched = applyCameraOptionPatch(cam, "preset-perspectives", {
      indexes: ["preset-1"],
      "preset-1": {
        "preset-perspective-name": "预设视角 1",
        "preset-perspective": [12, 6, 14, 1, 0, -2, 50],
      },
    })
    assert.equal(patched.presets?.length, 1)
    assert.equal(patched.presets?.[0]?.name, "预设视角 1")
    assert.deepEqual(patched.presets?.[0]?.position, [12, 6, 14])
    assert.deepEqual(patched.presets?.[0]?.target, [1, 0, -2])
    assert.equal(patched.presets?.[0]?.fov, 50)

    const opts = twinCameraToOptions(patched)
    const cluster = opts["preset-perspectives"] as Record<string, unknown>
    assert.deepEqual(cluster.indexes, ["preset-1"])

    const doc = makeTwinDoc({ cameras: [patched] })
    const html = renderInspector(doc, { kind: "camera", id: patched.id })
    assert.ok(html.includes("添加预设视角"))
    assert.ok(html.includes("预设视角 1"))
  })

  it("T1-05-05: exposes walk-camera walkPath waypoints and patrol controls", () => {
    const walkDefs = kitPieceOptionDefinitionsFor("walk-camera")
    const keys = walkDefs.map((d) => d.key)
    assert.ok(keys.includes("walk-path"))
    assert.ok(keys.includes("patrol-playing"))
    assert.ok(keys.includes("patrol-speed"))
    assert.ok(keys.includes("patrol-loop"))

    const parsed = parseWalkPathCsvLines("x,y,z\n-8,3,8\n0,4,0\n8,3,-6")
    assert.deepEqual(parsed, [
      [-8, 3, 8],
      [0, 4, 0],
      [8, 3, -6],
    ])

    const walkCam = {
      ...createDefaultTwinCamera(),
      id: "cam-walk",
      name: "漫游相机",
      kind: "walk" as const,
    }
    const patched = applyCameraOptionPatch(walkCam, "walk-path", "x,y,z\n-8,3,8\n0,4,0\n8,3,-6")
    assert.deepEqual(patched.walkPath, parsed)

    const doc = makeTwinDoc({ cameras: [patched] })
    const html = renderInspector(doc, { kind: "camera", id: "cam-walk" })
    assert.ok(html.includes("巡视路径"))
    assert.ok(html.includes("播放巡视动画"))
    assert.ok(html.includes("循环巡视"))
  })

  it("T1-08-01 & T1-08-02: gis-imagery schema, inspector patch, and FlatBuffers roundtrip", () => {
    assert.equal(resolve3dNodeSchemaType("gisImagery"), "gis-imagery")
    const defs = kitPieceOptionDefinitionsFor("gis-imagery")
    const keys = defs.map((d) => d.key)
    for (const k of [
      "provider",
      "urlTemplate",
      "projection",
      "maxLod",
      "opacity",
      "brightness",
      "contrast",
      "saturation",
    ]) {
      assert.ok(keys.includes(k), `gis-imagery missing ${k}`)
    }
    const projOpts = defs.find((d) => d.key === "projection")?.options ?? []
    assert.ok(projOpts.some((o) => o.label === "Web墨卡托投影" && o.value === "webMercator"))
    assert.ok(projOpts.some((o) => o.label === "平面Carree投影" && o.value === "plateCarree"))

    let node: TwinSceneNode = {
      id: "gis-img-1",
      name: "URL 模板影像",
      kind: "gisImagery" as const,
      visible: true,
      position: [0, 0, 0] as [number, number, number],
      props: {},
    }
    node = applyNodeSchemaOptionPatch(node, "provider", "wmts")
    node = applyNodeSchemaOptionPatch(node, "urlTemplate", "https://tiles.example.com/{z}/{x}/{y}.png")
    node = applyNodeSchemaOptionPatch(node, "projection", "plateCarree")
    node = applyNodeSchemaOptionPatch(node, "maxLod", 18)
    node = applyNodeSchemaOptionPatch(node, "opacity", 0.6)
    node = applyNodeSchemaOptionPatch(node, "brightness", 1.4)

    const schemaOpts = twinNodeToSchemaOptions(node)
    assert.equal(schemaOpts.provider, "wmts")
    assert.equal(schemaOpts.projection, "plateCarree")
    assert.equal(schemaOpts.maxLod, 18)
    assert.equal(schemaOpts.opacity, 0.6)
    assert.equal(schemaOpts.brightness, 1.4)

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "b-gis",
        name: "GIS Board",
        scene: {
          ...makeTwinDoc({ nodes: [node] }),
          view: "scene",
          cuboids: [],
        },
      },
    })
    const root = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
    const unpacked = unpackTwinSceneDocument(root.activeBoard()!.twinScene()!)
    const rtNode = unpacked.nodes?.find((n) => n.id === "gis-img-1")
    assert.ok(rtNode)
    assert.equal(rtNode.props?.provider, "wmts")
    assert.equal(rtNode.props?.urlTemplate, "https://tiles.example.com/{z}/{x}/{y}.png")
    assert.equal(rtNode.props?.projection, "plateCarree")
    assert.equal(rtNode.props?.maxLod, 18)
    assert.ok(Math.abs((rtNode.props?.opacity as number) - 0.6) < 1e-5)
    assert.ok(Math.abs((rtNode.props?.brightness as number) - 1.4) < 1e-4)

    const html = renderInspector(makeTwinDoc({ nodes: [node] }), { kind: "node", id: "gis-img-1" })
    assert.ok(html.includes("服务类型"))
    assert.ok(html.includes("地图投影"))
    assert.equal(html.includes("twin-node-opacity"), false)
  })

  it("T1-07-06: tree-manager exposes scalar LOD距离 and updates vegetationBrush lodDistance/cullDistance", () => {
    const defs = kitPieceOptionDefinitionsFor("tree-manager")
    const lodDef = defs.find((d) => d.key === "lod-radius")
    assert.equal(lodDef?.type, "number")
    assert.equal(lodDef?.label, "LOD距离")

    let vegNode: TwinSceneNode = {
      id: "veg-1",
      name: "植被笔刷",
      kind: "vegetationBrush" as const,
      visible: true,
      position: [0, 0, 0] as [number, number, number],
      props: {},
    }
    vegNode = applyNodeSchemaOptionPatch(vegNode, "lod-radius", 15)
    vegNode = applyNodeSchemaOptionPatch(vegNode, "tree-sway-frequency", 2)
    vegNode = applyNodeSchemaOptionPatch(vegNode, "tree-wind-speed", 8)
    vegNode = applyNodeSchemaOptionPatch(vegNode, "tree-standalone-wind-control", true)
    assert.equal(vegNode.props?.lodDistance, 15)
    assert.equal(vegNode.props?.cullDistance, 15)
    assert.equal(vegNode.props?.swayFrequency, 2)
    assert.equal(vegNode.props?.windSpeed, 8)
    assert.equal(vegNode.props?.standaloneWind, true)
  })

  it("T1-09-05: heatmap wires render-mode bar -> bar3d, props, and geo CSV useGeo: true roundtrip", () => {
    const geoPoints = parseHeatmapCsvLines(
      "lon,lat,alt,value\n120.148,30.278,0,20\n120.1492,30.2791,2,54",
    )
    assert.equal(geoPoints.length, 2)
    assert.equal(geoPoints[0]?.useGeo, true)
    assert.deepEqual(geoPoints[0]?.lonLatAlt, [120.148, 30.278, 0])
    assert.equal(geoPoints[0]?.value, 20)

    const cartesianPoints = parseHeatmapCsvLines("0,0,0,80\n2,0,3,90")
    assert.equal(cartesianPoints[0]?.useGeo, false)
    assert.deepEqual(cartesianPoints[0]?.position, [0, 0, 0])

    let hmNode: TwinSceneNode = {
      id: "hm-1",
      name: "3D 热力图",
      kind: "heatmap" as const,
      visible: true,
      position: [0, 0, 0] as [number, number, number],
      props: { points: geoPoints },
    }
    hmNode = applyNodeSchemaOptionPatch(hmNode, "render-mode", "bar")
    hmNode = applyNodeSchemaOptionPatch(hmNode, "heatmap-max-height", 12)
    hmNode = applyNodeSchemaOptionPatch(hmNode, "heatmap-circle-size", 25)
    hmNode = applyNodeSchemaOptionPatch(hmNode, "heatmap-level", 1.5)
    hmNode = applyNodeSchemaOptionPatch(hmNode, "heatmap-divisions", 48)
    assert.equal(hmNode.props?.mode, "bar3d")
    assert.equal(hmNode.props?.maxHeight, 12)
    assert.equal(twinNodeToSchemaOptions(hmNode)["render-mode"], "bar")

    const [pType, pObj] = encodeTwinNodePayload("heatmap", hmNode.props)
    const decoded = decodeTwinNodePayload(pType, pObj)
    assert.equal(decoded.mode, "bar3d")
    assert.equal(decoded.maxHeight, 12)
    assert.equal((decoded.points as Array<{ useGeo: boolean }>)[0]?.useGeo, true)
  })

  it("T1-10-05: particleSystem wires all 6 emitter-types, capacity, use-gpu, and enable-fluid-renderer", () => {
    const expectedMap: Record<string, string> = {
      Cone: "cone",
      Sphere: "sphere",
      Hemispheric: "hemisphere",
      Box: "box",
      Cylinder: "cylinder",
      Point: "point",
    }
    for (const [schemaVal, wireVal] of Object.entries(expectedMap)) {
      let psNode: TwinSceneNode = {
        id: "ps-1",
        name: "粒子",
        kind: "particleSystem" as const,
        visible: true,
        position: [0, 0, 0] as [number, number, number],
        props: {},
      }
      psNode = applyNodeSchemaOptionPatch(psNode, "emitter-type", schemaVal)
      psNode = applyNodeSchemaOptionPatch(psNode, "capacity", 2000)
      psNode = applyNodeSchemaOptionPatch(psNode, "use-gpu", true)
      psNode = applyNodeSchemaOptionPatch(psNode, "enable-fluid-renderer", true)

      assert.equal(psNode.props?.emitterShape, wireVal)
      assert.equal(psNode.props?.capacity, 2000)
      assert.equal(psNode.props?.useGpu, true)
      assert.equal(psNode.props?.fluidRender, true)

      const [pType, pObj] = encodeTwinNodePayload("particleSystem", psNode.props)
      const decoded = decodeTwinNodePayload(pType, pObj)
      assert.equal(decoded.emitterShape, wireVal)
      assert.equal(decoded.capacity, 2000)
      assert.equal(decoded.useGpu, true)
      assert.equal(decoded.fluidRender, true)
    }
  })

  it("T1-12-01 & T1-12-04: InspectorPanel renders #interact-state-select as <Select> in isTwin3dMode and TwinNodeInspector supports per-state overrides", () => {
    const doc = makeTwinDoc({
      nodes: [
        {
          id: "tower-b",
          name: "办公塔楼 B",
          kind: "primitive",
          visible: true,
          position: [0, 0, 0],
          props: {
            "state:state-1:label": "状态 1",
            "state:state-1:color": "#ff9900",
          },
        },
      ],
    })

    const inspectorHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardId: "board-1",
          boardName: "未来园区",
          scene: { ...doc, view: "scene", cuboids: [] },
          settings: {
            widthPx: 1920,
            heightPx: 1080,
            displayMode: "contain",
            layoutMode: "static",
            fillColor: "#11161f",
            backgroundEnabled: true,
            backgroundMediaUrl: "",
            backgroundFillMode: "tile",
            backgroundBlurPx: 0,
            carouselEnabled: false,
            carouselAnimation: "none",
            carouselDurationSec: 0.4,
            carouselIntervalSec: 5,
            coverEnabled: false,
          },
          selectedLayer: null,
          activeTab: "interaction",
          onTabChange: noop,
          stateMode: "default",
          onStateModeChange: noop,
          states: [
            { id: "default", name: "默认状态", builtin: true },
            { id: "state-1", name: "状态 1", builtin: false },
          ],
          grid: false,
          onGridChange: noop,
          rulers: false,
          onRulersChange: noop,
          onSelectBoard: noop,
          onUpdateSettings: noop,
          onBackgroundChange: noop,
          onUpdateLayer: noop,
          selectedTwinTarget: { kind: "node", id: "tower-b" },
          isTwinEditMode: true,
        }),
      ),
    )
    assert.ok(inspectorHtml.includes("状态管理"))

    // Verify TwinNodeInspector displays state-overridden color when activeStateId is non-default
    const nodeInspectorDefault = renderInspector(
      {
        ...doc,
        cuboids: [
          {
            id: "tower-b",
            name: "办公塔楼 B",
            center: [0, 0, 0],
            size: [1, 2, 1],
            color: [0.3, 0.53, 0.97],
          },
        ],
      },
      { kind: "node", id: "tower-b" },
      { activeStateId: "default" },
    )
    const nodeInspectorState1 = renderInspector(
      {
        ...doc,
        cuboids: [
          {
            id: "tower-b",
            name: "办公塔楼 B",
            center: [0, 0, 0],
            size: [1, 2, 1],
            color: [0.3, 0.53, 0.97],
          },
        ],
      },
      { kind: "node", id: "tower-b" },
      { activeStateId: "state-1" },
    )
    assert.equal(nodeInspectorDefault.toLowerCase().includes("#ff9900"), false)
    assert.ok(nodeInspectorState1.toLowerCase().includes("#ff9900"))
  })
})
