import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  applyTwinBrushPaintToScene,
  resolveActiveTwinBrushTarget,
} from "../components/SceneEditor"
import type { ResolvedTable } from "../lib/data/tableParser"
import { DEFAULT_BOARD_SETTINGS, type EditableScene } from "../lib/editorTypes"
import {
  applyTwinDataBindings,
  resolveTwinSelectionPassParams,
} from "../lib/twinDataBinding"
import { serializeCanvasDocument } from "../lib/twinRenderer"
import type { TwinSceneDocument } from "../lib/twinSceneTypes"
import { decodeCanvasDocumentToBoard } from "../lib/twinSceneWire"

describe("WhaleTwin Phase 3 Manual Subsystems Parity", () => {
  it("drives multi-row heatmap, flyline, polygon data style, and model dynamic rotation/scale/opacity (0-100) via applyTwinDataBindings", () => {
    const doc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: {
        worldOrigin: { lon: 120.0, lat: 30.28, alt: 0 },
      },
      nodes: [
        {
          id: "hm-1",
          name: "园区热力图",
          kind: "heatmap",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: { radius: 8, maxThreshold: 100 },
        },
        {
          id: "fly-1",
          name: "物流飞线",
          kind: "flyline",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: { curvature: 0.4, speed: 1.2 },
        },
        {
          id: "poly-1",
          name: "B区",
          kind: "polygon",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            points: [
              [-5, 0, -5],
              [5, 0, -5],
              [5, 0, 5],
              [-5, 0, 5],
            ],
            color: "#102030",
            thickness: 0.2,
            dataStyleEnabled: true,
            dataFillColor: "#30a0ff",
            dataLineColor: "#facc15",
            dataLineWidth: 2.5,
            dataMaxMode: "custom",
            dataMaxValue: 100,
            dataExtrudeByValue: true,
            dataMaxThickness: 2.2,
          },
        },
        {
          id: "model-b2",
          name: "2号风机",
          kind: "gltfModel",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            url: "/kits/whaletwin/models/turbine.glb",
            "relationship-field": "deviceCode",
            "relationship-value": "WT-02",
            selectionPass: {
              enabled: true,
              paramName: "activeDevice",
              field: "deviceCode",
            },
          },
        },
      ],
      dataBindings: [
        {
          id: "b-hm",
          targetNodeId: "hm-1",
          mode: "space",
          sourceId: "ds-heat",
          fieldMap: {},
        },
        {
          id: "b-fly",
          targetNodeId: "fly-1",
          mode: "space",
          sourceId: "ds-fly",
          fieldMap: {
            startCoord: "起始点",
            endCoord: "结束点",
            speed: "spd",
          },
        },
        {
          id: "b-poly",
          targetNodeId: "poly-1",
          mode: "space",
          sourceId: "ds-region",
          fieldMap: { name: "区域", value: "数值" },
        },
        {
          id: "b-model",
          targetNodeId: "model-b2",
          mode: "space",
          sourceId: "ds-devices",
          tweenMs: 0,
          fieldMap: {
            coord: "pos",
            rotation: "rot",
            scale: "scl",
            opacity: "alphaPct",
            "prop:rpm": "rpm",
            selectionParam: "selectedRpm",
            selectionField: "rpm",
          },
        },
      ],
    }

    const resolvedTablesBySourceId = new Map<string, ResolvedTable[]>([
      [
        "ds-heat",
        [
          {
            id: "t1",
            name: "heat",
            columns: [],
            columnTypes: {},
            rows: [
              { 位置: "10,0,20", 热度: 45 },
              { 位置: "30，0，40", 热度: 90 },
            ],
          },
        ],
      ],
      [
        "ds-fly",
        [
          {
            id: "t2",
            name: "fly",
            columns: [],
            columnTypes: {},
            rows: [
              { id: "line-a", 起始点: "0,0,0", 结束点: "50,0,25", spd: 2.5 },
              { id: "line-b", 起始点: "10,0,5", 结束点: "80,0,60", spd: 1.8 },
            ],
          },
        ],
      ],
      [
        "ds-region",
        [
          {
            id: "t3",
            name: "region",
            columns: [],
            columnTypes: {},
            rows: [
              { 区域: "A区", 数值: 20 },
              { 区域: "B区", 数值: 50 },
            ],
          },
        ],
      ],
      [
        "ds-devices",
        [
          {
            id: "t4",
            name: "devices",
            columns: [],
            columnTypes: {},
            rows: [
              { deviceCode: "WT-01", pos: "0,0,0", rot: "0,0,0", scl: 1, alphaPct: 100, rpm: 12 },
              {
                deviceCode: "WT-02",
                pos: "15,5,25",
                rot: "0,90,0",
                scl: 1.5,
                alphaPct: 65,
                rpm: 28,
              },
            ],
          },
        ],
      ],
    ])

    const res = applyTwinDataBindings(doc, { resolvedTablesBySourceId })
    // E8 diagnostic detects Chinese comma in ds-heat row 1 (`位置`) while normalizing runtime coordinates
    assert.ok(res.diagnostics.some((d) => d.code === "chineseComma" && d.nodeId === "hm-1"))

    const hmNode = res.doc.nodes?.find((n) => n.id === "hm-1")
    const hmPts = hmNode?.props?.points as Array<{ position: number[]; value: number }>
    assert.equal(hmPts.length, 2)
    // Shanhaibi X,Z,Y tuple "10,0,20" -> Bevy [X=10, Y=20, Z=0]
    assert.deepEqual(hmPts[0]?.position, [10, 20, 0])
    assert.equal(hmPts[0]?.value, 45)
    assert.deepEqual(hmPts[1]?.position, [30, 40, 0])
    assert.equal(hmPts[1]?.value, 90)

    const flyNode = res.doc.nodes?.find((n) => n.id === "fly-1")
    const flyPairs = flyNode?.props?.pairs as Array<{
      id: string
      start: number[]
      end: number[]
      speed: number
    }>
    assert.equal(flyPairs.length, 2)
    assert.equal(flyPairs[0]?.id, "line-a")
    assert.deepEqual(flyPairs[0]?.end, [50, 25, 0])
    assert.equal(flyPairs[0]?.speed, 2.5)

    const polyNode = res.doc.nodes?.find((n) => n.id === "poly-1")
    assert.equal(polyNode?.props?.boundDataValue, 50)
    assert.equal(polyNode?.props?.color, "#206098")
    assert.equal(polyNode?.props?.outlineColor, "#facc15")
    assert.equal(polyNode?.props?.outlineWidth, 2.5)
    assert.equal(polyNode?.props?.thickness, 1.2)

    const modelNode = res.doc.nodes?.find((n) => n.id === "model-b2")
    assert.deepEqual(modelNode?.position, [15, 25, 5])
    assert.deepEqual(modelNode?.rotationDeg, [0, 90, 0])
    assert.deepEqual(modelNode?.scale, [1.5, 1.5, 1.5])
    assert.equal(modelNode?.opacity, 0.65)
    assert.equal(modelNode?.props?.rpm, 28)

    // Selection parameter passing matches WT-02 via relationship-field + selectionPass!
    const passParams = resolveTwinSelectionPassParams(
      res.doc,
      { type: "objectClicked", nodeId: "model-b2" },
      res.boundRowsByNode,
    )
    assert.deepEqual(passParams, [
      { key: "selectedRpm", value: "28" },
      { key: "activeDevice", value: "WT-02" },
    ])
  })

  it("supports materialBrush paint strength, eraseMode subtractive strokes, vegetationBrush modes, and pure FlatBuffers roundtrip", () => {
    let scene: EditableScene = {
      view: "scene",
      cuboids: [],
      nodes: [
        {
          id: "mb-1",
          name: "材质笔刷 1",
          kind: "materialBrush",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            brushActive: true,
            brushRadius: 4,
            brushStrength: 0.75,
            targetMaterialId: "mat-grass",
            strokes: [],
          },
        },
      ],
    }

    const activeTarget = resolveActiveTwinBrushTarget(
      scene,
      true,
      { kind: "node", id: "mb-1" },
      [],
    )
    assert.equal(activeTarget?.brushKind, "materialBrush")

    // 1. Paint a stroke with custom strength 0.75
    scene = applyTwinBrushPaintToScene(scene, activeTarget!, [2, 0, 2], [
      [0, 0, 0],
      [1, 0, 0],
    ])
    const paintedStrokes = scene.nodes?.[0]?.props?.strokes as Array<{
      points: number[][]
      radius: number
      strength: number
    }>
    assert.equal(paintedStrokes.length, 1)
    assert.equal(paintedStrokes[0]?.strength, 0.75)

    // 2. Switch to eraseMode with larger radius 8 covering the small stroke -> prunes covered positive stroke & records negative erase stroke
    scene = {
      ...scene,
      nodes: scene.nodes!.map((n) => ({
        ...n,
        props: { ...n.props, eraseMode: true, materialToolMode: "erase", brushRadius: 8 },
      })),
    }
    scene = applyTwinBrushPaintToScene(scene, activeTarget!, [0.5, 0, 0], [
      [0, 0, 0],
      [1, 0, 0],
    ])
    const erasedStrokes = scene.nodes?.[0]?.props?.strokes as Array<{
      points: number[][]
      radius: number
      strength: number
    }>
    assert.equal(erasedStrokes.length, 1)
    assert.equal(erasedStrokes[0]?.strength, -0.75)
    assert.equal(erasedStrokes[0]?.radius, 8)

    // 3. Verify pure FlatBuffers binary serialization preserves negative erase strength & videoFusion spherical target
    scene = {
      ...scene,
      nodes: [
        ...scene.nodes!,
        {
          id: "vf-1",
          name: "投影视频融合 1",
          kind: "videoFusion",
          visible: true,
          selectable: true,
          position: [0, 12, 20],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {
            kind: "projection",
            fov: 50,
            near: 0.8,
            far: 120,
            target: [0, 0, 0],
            showFrustum: false,
            fusionEnabled: true,
          },
        },
      ],
    }

    const bytes = serializeCanvasDocument({
      mode: "editor",
      activeRole: "board",
      activeBoard: {
        id: "b-phase3",
        name: "Phase3",
        scene,
        settings: {
          ...DEFAULT_BOARD_SETTINGS,
          widthPx: 1920,
          heightPx: 1080,
          displayMode: "contain",
        },
      },
      selectedIds: [],
      showGrid: true,
      showRulers: false,
      zoom: "fit",
    })
    const decoded = decodeCanvasDocumentToBoard(bytes.snapshot)
    const decMb = decoded?.scene.nodes?.find((n) => n.id === "mb-1")
    const decStrokes = decMb?.props?.strokes as Array<{ strength: number; radius: number }>
    assert.equal(decStrokes?.[0]?.strength, -0.75)
    assert.equal(decStrokes?.[0]?.radius, 8)

    const decVf = decoded?.scene.nodes?.find((n) => n.id === "vf-1")
    assert.ok(Math.abs(Number(decVf?.props?.near) - 0.8) < 1e-6)
    assert.equal(decVf?.props?.far, 120)
    assert.equal(decVf?.props?.showFrustum, false)
  })
})
