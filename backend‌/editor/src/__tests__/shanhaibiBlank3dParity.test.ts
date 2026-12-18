import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  ComponentRail,
  computeCategoryCounts,
  filterComponentPresets,
} from "@/components/ComponentRail"
import {
  InspectorPanel,
  resolveActiveTwinNodeId,
} from "@/components/InspectorPanel"
import { LayerList } from "@/components/LayerList"
import { syncPairedTwinNodesForLayerPatch } from "@/components/SceneEditor"
import { TwinNodeInspector } from "@/components/inspector/TwinNodeInspector"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  COMPONENT_CATEGORIES,
  COMPONENT_PRESETS,
  DEFAULT_BOARD_SETTINGS,
  createDefaultTwinScene,
  type EditableLayer,
  type EditableScene,
  type TwinSelectedTarget,
} from "@/lib/editorTypes"
import {
  WHALETWIN_OFFICIAL_THUMBNAILS,
  WHALETWIN_OFFICIAL_TUTORIAL_URL,
} from "@/lib/whaleTwinPresets"
import {
  kitOptionGroupsFor,
  kitPieceOptionDefinitionsFor,
  listAll3dPieceSchemaTypes,
  listAllKitWidgetTypes,
} from "@/kits/optionSchema"
import { compilePublishedProjectBytes, decodePublishedProject } from "@/lib/publishedProject"
import { isBuiltinEngineResourceUri, serializeCanvasDocument } from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import {
  createDefaultTwinCamera,
  type TwinCameraKind,
  type TwinMaterialKind,
  type TwinSceneDocument,
} from "@/lib/twinSceneTypes"

const noop = () => {}

describe("Shanhaibi v4.7.14 3D > 鲸孪生 > 3D空场景 1:1 Parity", () => {
  it("matches catalog counts and exact 15-preset ordering under 深色 > 3D > 鲸孪生", () => {
    const darkCounts = computeCategoryCounts(COMPONENT_PRESETS, "dark", "")
    assert.equal(darkCounts.get("3d"), 21)
    assert.equal(darkCounts.get("chart"), 85)
    assert.equal(darkCounts.get("text"), 11)
    assert.equal(darkCounts.get("media"), 7)
    assert.equal(darkCounts.get("control"), 29)
    assert.equal(darkCounts.get("map"), 16)

    const lightCounts = computeCategoryCounts(COMPONENT_PRESETS, "light", "")
    assert.equal(lightCounts.get("3d") ?? 0, 0)

    const whaleTwinPresets = filterComponentPresets({
      is3DMode: false,
      themeTab: "dark",
      activeCategory: "3d",
      subCategory: "鲸孪生",
      normalizedQuery: "",
    })
    assert.equal(whaleTwinPresets.length, 15)
    assert.deepEqual(
      whaleTwinPresets.map((p) => p.name),
      [
        "3D空场景",
        "3D GIS底座",
        "写实风3D地图",
        "科技风3D地图",
        "建筑底座场景A（性能优先）",
        "建筑底座场景B(视觉优先)",
        "产品展示3D场景",
        "管道3D场景",
        "科技风3D城市",
        "产品展示示例",
        "Cesium集成开发",
        "倾斜摄影3D场景",
        "水库河道倾斜摄影",
        "海底3D场景",
        "点云3D场景",
      ],
    )

    const map3dCrossPresets = filterComponentPresets({
      is3DMode: false,
      themeTab: "dark",
      activeCategory: "map",
      subCategory: "三维地图",
      normalizedQuery: "",
    })
    assert.deepEqual(
      map3dCrossPresets.map((p) => p.id),
      ["3d-whaletwin-gis", "3d-whaletwin-tech-map", "3d-whaletwin-realistic-map"],
    )

    const chart3dPresets = filterComponentPresets({
      is3DMode: false,
      themeTab: "dark",
      activeCategory: "3d",
      subCategory: "3D图表",
      normalizedQuery: "",
    })
    assert.equal(chart3dPresets.length, 6)
  })

  it("creates 1:1 default 3D空场景 document, ground PBR grid material, and skips HTTP fetch for virtual engine URIs", () => {
    const doc = createDefaultTwinScene("3d-whaletwin") as unknown as TwinSceneDocument
    assert.equal(doc.sceneSettings?.dayNight?.hour, 8)
    assert.equal(doc.sceneSettings?.axisHelper, false)
    assert.equal(doc.sceneSettings?.compass?.visible, false)
    assert.equal(doc.sceneSettings?.worldOrigin?.lon, 120)
    assert.equal(doc.sceneSettings?.worldOrigin?.lat, 30.28)
    assert.equal(doc.sceneSettings?.worldOrigin?.alt, 5.1)
    assert.equal(doc.sceneSettings?.worldOrigin?.presets?.[0]?.name, "位置1")
    assert.equal(
      doc.sceneSettings?.quality?.warmupFile,
      "resources/warmup-bj4vctz3bxbo.bin",
    )

    const cam = doc.cameras?.[0]
    assert.ok(cam)
    assert.equal(cam.name, "鸟瞰相机")
    assert.deepEqual(cam.pose?.position, [0, 12, 30])
    assert.deepEqual(cam.pose?.target, [0, 0, -16.5])
    assert.equal(cam.near, 1)
    assert.equal(cam.far, 5000)

    const mat = doc.materials?.find((m) => m.id === "mat-ground-default")
    assert.ok(mat)
    assert.equal(mat.name, "平面材质")
    assert.equal(mat.pbr?.ior, 1.51)
    assert.equal(mat.pbr?.albedoTextureUrl, "resources/Group 2.p_13.di")
    assert.deepEqual(mat.pbr?.albedoUvScale, [100, 100])

    assert.equal(isBuiltinEngineResourceUri("resources/Group 2.p_13.di"), true)
    assert.equal(isBuiltinEngineResourceUri("resources/warmup-bj4vctz3bxbo.bin"), true)
    assert.equal(isBuiltinEngineResourceUri("builtin://shanhaibi-ground-grid"), true)
    assert.equal(isBuiltinEngineResourceUri("/kits/assets/albedo.png"), false)

    const nodeNames = (doc.nodes ?? []).map((n) => n.name)
    assert.deepEqual(nodeNames, ["模型层", "形状", "平面", "标绘层"])
    const planeNode = (doc.nodes ?? []).find((n) => n.id === "node-ground-default")
    assert.ok(planeNode)
    assert.equal(planeNode.parentId, "group-shapes")
    assert.equal(planeNode.materialId, "mat-ground-default")
    assert.deepEqual(planeNode.props?.["ground-size"], [1000, 1000])
  })

  it("renders 9-node default 3D LayerList hierarchy and 1:1 outer/inner inspectors", () => {
    const rawScene = createDefaultTwinScene("3d-whaletwin")
    const twinDoc = rawScene as unknown as TwinSceneDocument
    const twinLayers = (rawScene.cuboids ?? []) as EditableLayer[]
    const layerHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(LayerList, {
          layers: twinLayers,
          selectedId: undefined,
          board: false,
          isTwinEditMode: true,
          twinName: "3D空场景",
          twinScene: twinDoc,
          selectedTwinTarget: { kind: "scene" },
          onSelectTwinTarget: noop,
          onSelect: noop,
          onUpdate: noop,
          onDuplicate: noop,
          onRemove: noop,
          onMove: noop,
        }),
      ),
    )

    for (const expectedLabel of [
      "场景",
      "天空",
      "相机",
      "鸟瞰相机",
      "模型层",
      "形状",
      "平面",
      "平面材质",
      "标绘层",
    ]) {
      assert.ok(
        layerHtml.includes(expectedLabel),
        `expected 3D LayerList to include ${expectedLabel}`,
      )
    }

    const outerWrapperLayer: EditableLayer = {
      id: "layer-whaletwin-1",
      name: "3D空场景",
      category: "3d",
      presetId: "3d-whaletwin",
      center: [0, 0, 0],
      size: [19.2, 0.2, 10.8],
      color: [0.16, 0.48, 0.88],
      twinScene: rawScene as EditableScene,
    }

    const outerInspectorHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardId: "board-1",
          boardName: "山海鲸看板",
          scene: {
            view: "board",
            camera: { position: [0, 10, 10], target: [0, 0, 0] },
            cuboids: [outerWrapperLayer],
          },
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: outerWrapperLayer,
          activeTab: "style",
          onTabChange: noop,
          stateMode: "default",
          onStateModeChange: noop,
          grid: false,
          onGridChange: noop,
          rulers: false,
          onRulersChange: noop,
          onSelectBoard: noop,
          onUpdateSettings: noop,
          onBackgroundChange: noop,
          onUpdateLayer: noop,
          onEnterTwin3D: noop,
          onCaptureWidgetCover: async () => undefined,
        }),
      ),
    )

    for (const sectionTitle of [
      "基本设置",
      "大小&amp;位置",
      "响应式布局",
      "边框设置",
      "背景设置",
      "组件封面",
    ]) {
      assert.ok(
        outerInspectorHtml.includes(sectionTitle),
        `expected outer WhaleTwin InspectorPanel to include ${sectionTitle}`,
      )
    }
    assert.equal(outerInspectorHtml.includes("当前处于二维看板图层"), false)
    assert.equal(outerInspectorHtml.includes("进入 3D 模型图层"), false)
    assert.ok(outerInspectorHtml.includes("鲸孪生 | v4.7.14"))
    assert.ok(outerInspectorHtml.includes("查看教程"))
    assert.ok(outerInspectorHtml.includes(WHALETWIN_OFFICIAL_TUTORIAL_URL))

    const groundInspectorHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: twinDoc,
          selectedTarget: { kind: "node", id: "node-ground-default" },
          selectedLayer: twinLayers[0] ?? null,
          onSelectTarget: noop,
          onUpdateScene: noop,
          onUpdateLayer: noop,
        }),
      ),
    )

    assert.ok(groundInspectorHtml.includes("平面 | v4.7.14"))
    assert.ok(groundInspectorHtml.includes("选择设置"))
    assert.ok(groundInspectorHtml.includes("平面材质"))
    assert.ok(groundInspectorHtml.includes("编辑材质"))
    assert.ok(groundInspectorHtml.includes("平面大小"))

    // Verify 交互 / 数据 / 代码 tabs & target scoping across outer 鲸孪生 and inner 3D targets
    const sceneForScope = rawScene as EditableScene
    assert.equal(
      resolveActiveTwinNodeId(sceneForScope, { kind: "scene" }, twinLayers[0] ?? null),
      undefined,
    )
    assert.equal(
      resolveActiveTwinNodeId(sceneForScope, { kind: "sky" }, twinLayers[0] ?? null),
      "__sky__",
    )
    assert.equal(
      resolveActiveTwinNodeId(
        sceneForScope,
        { kind: "camera", id: "cam-main" },
        twinLayers[0] ?? null,
      ),
      "cam-main",
    )
    assert.equal(
      resolveActiveTwinNodeId(
        sceneForScope,
        { kind: "material", id: "mat-ground-default" },
        twinLayers[0] ?? null,
      ),
      "mat-ground-default",
    )

    const outerDataHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardId: "board-1",
          boardName: "山海鲸看板",
          scene: {
            view: "board",
            camera: { position: [0, 10, 10], target: [0, 0, 0] },
            cuboids: [outerWrapperLayer],
          },
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: outerWrapperLayer,
          activeTab: "data",
          onTabChange: noop,
          stateMode: "default",
          onStateModeChange: noop,
          grid: false,
          onGridChange: noop,
          rulers: false,
          onRulersChange: noop,
          onSelectBoard: noop,
          onUpdateSettings: noop,
          onBackgroundChange: noop,
          onUpdateLayer: noop,
        }),
      ),
    )
    for (const sec of ["数据联动", "数据筛选", "数据条件字段", "看板公共数据"]) {
      assert.ok(outerDataHtml.includes(sec), `expected outer WhaleTwin 数据 tab to include ${sec}`)
    }

    const innerNodeDataHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(InspectorPanel, {
          boardId: "board-1::whale-1",
          boardName: "3D空场景",
          scene: sceneForScope,
          settings: DEFAULT_BOARD_SETTINGS,
          selectedLayer: null,
          activeTab: "data",
          onTabChange: noop,
          stateMode: "default",
          onStateModeChange: noop,
          grid: false,
          onGridChange: noop,
          rulers: false,
          onRulersChange: noop,
          onSelectBoard: noop,
          onUpdateSettings: noop,
          onBackgroundChange: noop,
          onUpdateLayer: noop,
          selectedTwinTarget: { kind: "node", id: "node-ground-default" },
          isTwinEditMode: true,
        }),
      ),
    )
    assert.ok(innerNodeDataHtml.includes("数据关联"))
    assert.ok(innerNodeDataHtml.includes("关联字段"))
    assert.ok(innerNodeDataHtml.includes("三维数据绑定"))
  })

  it("syncs paired TwinSceneNode 3-axis rotation, position, size, and visibility in 3D space and omits inline 进入3D button in 2D LayerList", () => {
    const rawScene = createDefaultTwinScene("3d-whaletwin")
    const groundLayer = (rawScene.cuboids ?? [])[0]
    assert.ok(groundLayer)
    const groundId = groundLayer.id ?? "layer-ground-default"

    const rotatedNodes = syncPairedTwinNodesForLayerPatch(
      rawScene.nodes,
      groundId,
      groundLayer as EditableLayer,
      {
        center: [12, 0, -8],
        rotateX: 25,
        rotation: 90,
        rotateY: -15,
        size: [800, 0.02, 600],
        hidden: true,
        locked: true,
        name: "主地面",
      },
    )
    const syncedPlane = rotatedNodes?.find((n) => n.id === "node-ground-default")
    assert.ok(syncedPlane)
    assert.deepEqual(syncedPlane.position, [12, 0, -8])
    assert.deepEqual(syncedPlane.rotationDeg, [25, 90, -15])
    assert.equal(syncedPlane.props?.width, 800)
    assert.equal(syncedPlane.props?.depth, 600)
    assert.equal(syncedPlane.props?.["ground-size"], "800,600")
    assert.equal(syncedPlane.visible, false)
    assert.equal(syncedPlane.props?.locked, true)
    assert.equal(syncedPlane.name, "主地面")

    const boardLayerHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(LayerList, {
          layers: [
            {
              id: "whale-1",
              name: "3D空场景",
              category: "3d",
              presetId: "3d-whaletwin",
              center: [0, 0, 0],
              size: [1920, 0.2, 1080],
              color: [0.16, 0.48, 0.88],
              twinScene: rawScene as EditableScene,
            },
          ],
          selectedId: "whale-1",
          board: true,
          isTwinEditMode: false,
          onEnterTwin3D: noop,
          onSelect: noop,
          onUpdate: noop,
          onDuplicate: noop,
          onRemove: noop,
          onMove: noop,
        }),
      ),
    )
    assert.equal(boardLayerHtml.includes("进入3D"), false)
    assert.ok(boardLayerHtml.includes("展开 3D空场景 3D图层"))
  })

  it("renders complete localized configuration menus across all 15 鲸孪生 presets, 6 3D图表 presets, and all 3D piece schemas", () => {
    const pieceKeys = listAll3dPieceSchemaTypes().filter((k) => k !== "material-ref")
    assert.ok(pieceKeys.length >= 65)

    const allowedGroupAcronyms =
      /^(AO|GIS|WMTS|PBR|HDR|LOD|DOF|SSR|SSAO|IBL|UV|GLTF|FBX|OBJ|3DTiles|3D Tiles|POI)$/i
    const allowedLabelAcronyms =
      /^(X|Y|Z|W|R|G|B|A|FOV|URL|ID|HDR|PBR|AO|LOD|GIS|WMTS|CRS|EPSG|UV|FPS|GLTF|FBX|OBJ|POI|HTML|CSS|ZIndex|Alpha|IOR|LUT)$/i

    for (const pieceKey of pieceKeys) {
      const defs = kitPieceOptionDefinitionsFor(pieceKey)
      assert.ok(defs.length > 0, `expected non-empty option definitions for 3D piece "${pieceKey}"`)
      for (const def of defs) {
        if (def.hidden) continue
        if (def.group && /^[a-z0-9_.\s-]+$/i.test(def.group)) {
          assert.ok(
            allowedGroupAcronyms.test(def.group),
            `unexpected unlocalized ASCII group "${def.group}" on 3D piece "${pieceKey}"`,
          )
        }
        const label = def.label || def.key
        if (/^[a-z0-9_.\s-]+$/i.test(label)) {
          assert.ok(
            allowedLabelAcronyms.test(label),
            `unexpected unlocalized ASCII label "${label}" (${def.key}) on 3D piece "${pieceKey}"`,
          )
        }
        if (def.type === "select") {
          assert.ok(
            Array.isArray(def.options) && def.options.length > 0,
            `expected non-empty select options for "${def.key}" on 3D piece "${pieceKey}"`,
          )
        }
      }
    }

    const presets3d = filterComponentPresets({
      is3DMode: false,
      themeTab: "dark",
      activeCategory: "3d",
      subCategory: "全部",
      normalizedQuery: "",
    })
    assert.equal(presets3d.length, 21)

    for (const preset of presets3d) {
      const isWhaleTwin = preset.subCategory === "鲸孪生"
      const twinScene = isWhaleTwin ? createDefaultTwinScene(preset.id) : undefined
      const layer: EditableLayer = {
        id: `layer-${preset.id}`,
        name: preset.name,
        category: preset.category,
        presetId: preset.id,
        center: [0, 0, 0],
        size: preset.defaultSize2D,
        color: preset.defaultColor,
        chart: preset.chartEntry ? { kind: preset.chartEntry.kind, data: {} } : undefined,
        twinScene: twinScene as EditableScene | undefined,
      }

      for (const tab of ["style", "interaction", "data", "code"] as const) {
        const outerHtml = renderToStaticMarkup(
          React.createElement(
            TooltipProvider,
            null,
            React.createElement(InspectorPanel, {
              boardId: "board-audit",
              boardName: "山海鲸看板",
              scene: {
                view: "board",
                camera: { position: [0, 10, 10], target: [0, 0, 0] },
                cuboids: [layer],
              },
              settings: DEFAULT_BOARD_SETTINGS,
              selectedLayer: layer,
              activeTab: tab,
              onTabChange: noop,
              stateMode: "default",
              onStateModeChange: noop,
              grid: false,
              onGridChange: noop,
              rulers: false,
              onRulersChange: noop,
              onSelectBoard: noop,
              onUpdateSettings: noop,
              onBackgroundChange: noop,
              onUpdateLayer: noop,
            }),
          ),
        )
        assert.ok(
          outerHtml.length > 200,
          `expected outer ${tab} inspector to render for ${preset.id}`,
        )
      }

      if (isWhaleTwin && twinScene) {
        const doc = twinScene as unknown as TwinSceneDocument
        assert.ok((doc.nodes?.length ?? 0) >= 4, `expected >=4 nodes in ${preset.id}`)
        assert.ok((doc.materials?.length ?? 0) >= 1, `expected >=1 material in ${preset.id}`)
        assert.equal(doc.cameras?.[0]?.name, "鸟瞰相机", `expected 鸟瞰相机 in ${preset.id}`)
        const groupNames = new Set(
          (doc.nodes ?? []).filter((n) => n.kind === "transformGroup").map((n) => n.name),
        )
        for (const requiredFolder of ["模型层", "形状", "标绘层"]) {
          assert.ok(
            groupNames.has(requiredFolder),
            `expected folder ${requiredFolder} in ${preset.id}`,
          )
        }

        const targets: TwinSelectedTarget[] = [
          { kind: "scene" },
          { kind: "sky" },
          ...(doc.cameras ?? []).map((c): TwinSelectedTarget => ({ kind: "camera", id: c.id })),
          ...(doc.materials ?? []).map((m): TwinSelectedTarget => ({ kind: "material", id: m.id })),
          ...(doc.nodes ?? []).map((n): TwinSelectedTarget => ({ kind: "node", id: n.id })),
        ]
        for (const target of targets) {
          const innerHtml = renderToStaticMarkup(
            React.createElement(
              TooltipProvider,
              null,
              React.createElement(TwinNodeInspector, {
                scene: doc,
                selectedTarget: target,
                selectedLayer: null,
                onSelectTarget: noop,
                onUpdateScene: noop,
                onUpdateLayer: noop,
              }),
            ),
          )
          assert.ok(
            innerHtml.length > 150,
            `expected TwinNodeInspector to render for ${preset.id} target ${target?.kind}`,
          )
        }
      }
    }

    // Verify all camera kinds and all material kinds render clean configuration menus
    const baseDoc = createDefaultTwinScene("3d-whaletwin") as unknown as TwinSceneDocument
    const cameraKinds: TwinCameraKind[] = [
      "arcRotate",
      "follow",
      "walk",
      "fps",
      "thirdPerson",
      "cesium",
    ]
    const materialKinds: TwinMaterialKind[] = ["pbr", "water", "aoRegion"]
    const richDoc: TwinSceneDocument = {
      ...baseDoc,
      cameras: cameraKinds.map((kind, idx) => ({
        ...createDefaultTwinCamera(),
        id: `cam-${kind}`,
        name: `相机-${kind}`,
        kind,
        fov: 45 + idx,
      })),
      materials: materialKinds.map((kind) => ({
        id: `mat-${kind}`,
        name: `材质-${kind}`,
        kind,
        pbr: kind === "pbr" ? baseDoc.materials?.[0]?.pbr : undefined,
      })),
    }
    for (const cam of richDoc.cameras ?? []) {
      const html = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: richDoc,
            selectedTarget: { kind: "camera", id: cam.id },
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
            onUpdateLayer: noop,
          }),
        ),
      )
      assert.ok(html.length > 200, `expected camera inspector to render for ${cam.kind}`)
    }
    for (const mat of richDoc.materials ?? []) {
      const html = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: richDoc,
            selectedTarget: { kind: "material", id: mat.id },
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
            onUpdateLayer: noop,
          }),
        ),
      )
      assert.ok(html.length > 200, `expected material inspector to render for ${mat.kind}`)
    }
  })

  it("localizes all 2D/3D kit widget option groups, labels, and select options across kitOptionDefinitions.json", () => {
    const widgetTypes = listAllKitWidgetTypes()
    assert.ok(widgetTypes.length > 50, `expected >50 registered kit widgets, got ${widgetTypes.length}`)

    const allowedGroupAcronyms =
      /^(AO|GIS|WMTS|PBR|HDR|LOD|UV|SVG|CSS|API|SQL|JSON|CSV|URL|DOM|HTML|HTTP|ECharts|3D)$/i
    const allowedLabelAcronyms =
      /^(X|Y|Z|W|R|G|B|A|FOV|URL|ID|HDR|PBR|AO|LOD|GIS|WMTS|CRS|EPSG|UV|FPS|POI|HTML|CSS|ZIndex|Alpha|IOR|SVG|API|SQL|JSON|CSV|HTTP|HTTPS|TCP|UDP|WS|MQTT|RGB|RGBA|HEX|HSL|UUID|Token|Key)$/i

    for (const widgetType of widgetTypes) {
      const groups = kitOptionGroupsFor(widgetType)
      for (const group of groups) {
        if (group.group && /^[a-z0-9_.\s-]+$/i.test(group.group)) {
          assert.ok(
            allowedGroupAcronyms.test(group.group),
            `unexpected unlocalized ASCII group "${group.group}" on kit widget "${widgetType}"`,
          )
        }
        for (const def of group.options) {
          const label = def.label || def.key
          if (/^[a-z0-9_.\s-]+$/i.test(label)) {
            assert.ok(
              allowedLabelAcronyms.test(label),
              `unexpected unlocalized ASCII label "${label}" (${def.key}) on kit widget "${widgetType}"`,
            )
          }
          if (def.type === "select") {
            assert.ok(
              Array.isArray(def.options) && def.options.length > 0,
              `expected non-empty select options for "${def.key}" on kit widget "${widgetType}"`,
            )
          }
        }
      }
    }

    const gaugeGroups = kitOptionGroupsFor("widget.echarts.gauge")
    const gaugeBasic = gaugeGroups.find((g) => g.group === "基础设置")
    assert.ok(gaugeBasic, "expected 基础设置 group on widget.echarts.gauge")
    const gaugeLabels = new Set(gaugeBasic.options.map((opt) => opt.label))
    for (const expected of ["最大刻度", "最小刻度", "刻度步长"]) {
      assert.ok(gaugeLabels.has(expected), `expected "${expected}" in gauge 基础设置 group`)
    }
  })

  it("roundtrips all 15 鲸孪生 presets losslessly through DTCD and DTPJ FlatBuffers", () => {
    const whalePresets = filterComponentPresets({
      is3DMode: false,
      themeTab: "dark",
      activeCategory: "3d",
      subCategory: "鲸孪生",
      normalizedQuery: "",
    })
    assert.equal(whalePresets.length, 15)

    for (const preset of whalePresets) {
      const twinScene = createDefaultTwinScene(preset.id)
      const origDoc = twinScene as unknown as TwinSceneDocument
      const wrapperLayer: EditableLayer = {
        id: `wrapper-${preset.id}`,
        name: preset.name,
        category: "3d",
        presetId: preset.id,
        center: [0, 0, 0],
        size: preset.defaultSize2D,
        color: preset.defaultColor,
        twinScene: twinScene as EditableScene,
      }
      const boardScene: EditableScene = {
        view: "board",
        camera: { position: [0, 10, 10], target: [0, 0, 0] },
        cuboids: [wrapperLayer],
      }

      const dtcdWire = serializeCanvasDocument({
        mode: "editor",
        activeRole: "board",
        activeBoard: {
          id: "board-1",
          name: "主看板",
          scene: boardScene,
          settings: DEFAULT_BOARD_SETTINGS,
        },
        selectedIds: [],
        showGrid: true,
        showRulers: true,
        zoom: "fit",
        panOffset: [0, 0],
      })
      const decodedBoard = decodeCanvasDocumentToBoard(dtcdWire.snapshot)
      assert.ok(decodedBoard, `expected DTCD decode for ${preset.id}`)
      const decDtcd = (decodedBoard.scene.cuboids?.[0] as EditableLayer | undefined)?.twinScene as
        | TwinSceneDocument
        | undefined
      assert.ok(decDtcd, `expected twinScene after DTCD decode for ${preset.id}`)
      assert.equal(
        decDtcd.nodes?.length ?? 0,
        origDoc.nodes?.length ?? 0,
        `DTCD nodes length mismatch for ${preset.id}`,
      )
      assert.equal(
        decDtcd.materials?.length ?? 0,
        origDoc.materials?.length ?? 0,
        `DTCD materials length mismatch for ${preset.id}`,
      )
      assert.equal(
        decDtcd.cameras?.length ?? 0,
        origDoc.cameras?.length ?? 0,
        `DTCD cameras length mismatch for ${preset.id}`,
      )
      assert.equal(decDtcd.cameras?.[0]?.name, "鸟瞰相机", `DTCD camera name mismatch for ${preset.id}`)
      assert.equal(
        decDtcd.sceneSettings?.worldOrigin?.presets?.[0]?.name,
        "位置1",
        `DTCD origin preset mismatch for ${preset.id}`,
      )
      const dtcdFolders = new Set(
        (decDtcd.nodes ?? []).filter((n) => n.kind === "transformGroup").map((n) => n.name),
      )
      for (const folder of ["模型层", "形状", "标绘层"]) {
        assert.ok(dtcdFolders.has(folder), `expected DTCD folder ${folder} for ${preset.id}`)
      }

      const dtpjBytes = compilePublishedProjectBytes({
        id: "00000000-0000-0000-0000-000000000001",
        name: preset.name,
        kind: "project",
        folderId: null,
        tags: [],
        templateId: null,
        scene: boardScene,
        boards: [{ id: "board-1", name: "主看板", scene: boardScene }],
        settings: { ...DEFAULT_BOARD_SETTINGS },
        draftRevision: null,
        publishedHash: null,
        createdAt: "",
        updatedAt: "",
        publishedSlug: null,
      })
      const decodedProj = decodePublishedProject(dtpjBytes.slice().buffer as ArrayBuffer)
      const decDtpj = (decodedProj.boards?.[0]?.scene.cuboids?.[0] as EditableLayer | undefined)
        ?.twinScene as TwinSceneDocument | undefined
      assert.ok(decDtpj, `expected twinScene after DTPJ decode for ${preset.id}`)
      assert.equal(
        decDtpj.nodes?.length ?? 0,
        origDoc.nodes?.length ?? 0,
        `DTPJ nodes length mismatch for ${preset.id}`,
      )
      assert.equal(
        decDtpj.materials?.length ?? 0,
        origDoc.materials?.length ?? 0,
        `DTPJ materials length mismatch for ${preset.id}`,
      )
      assert.equal(
        decDtpj.cameras?.length ?? 0,
        origDoc.cameras?.length ?? 0,
        `DTPJ cameras length mismatch for ${preset.id}`,
      )
      assert.equal(decDtpj.cameras?.[0]?.name, "鸟瞰相机", `DTPJ camera name mismatch for ${preset.id}`)
      assert.equal(
        decDtpj.sceneSettings?.worldOrigin?.presets?.[0]?.name,
        "位置1",
        `DTPJ origin preset mismatch for ${preset.id}`,
      )
      const dtpjFolders = new Set(
        (decDtpj.nodes ?? []).filter((n) => n.kind === "transformGroup").map((n) => n.name),
      )
      for (const folder of ["模型层", "形状", "标绘层"]) {
        assert.ok(dtpjFolders.has(folder), `expected DTPJ folder ${folder} for ${preset.id}`)
      }
    }
  })

  it("verifies synced Fig 1 WhaleTwin assets, category icons, and 1:1 scene specs for all 6 Fig 1 presets", () => {
    const kitsRoot = path.resolve(process.cwd(), "backend\u200c/kits")
    for (const [presetId, thumbUrl] of Object.entries(WHALETWIN_OFFICIAL_THUMBNAILS)) {
      const rel = thumbUrl.replace(/^\/kits\//, "")
      const fullPath = path.join(kitsRoot, rel)
      assert.ok(fs.existsSync(fullPath), `missing synced WhaleTwin thumbnail for ${presetId}: ${fullPath}`)
      assert.ok(fs.statSync(fullPath).size > 256, `empty thumbnail file for ${presetId}`)
    }
    for (const cat of COMPONENT_CATEGORIES) {
      const iconPath = path.join(kitsRoot, "whaletwin/icons", `${cat.id}.svg`)
      assert.ok(fs.existsSync(iconPath), `missing synced ShanHaiBi category icon: ${iconPath}`)
    }

    const railHtml = renderToStaticMarkup(
      React.createElement(ComponentRail, {
        mode: "2d",
        onAddPreset: noop,
      }),
    )
    assert.ok(railHtml.includes("/kits/whaletwin/icons/3d.svg"))
    assert.ok(railHtml.includes("/kits/whaletwin/icons/map.svg"))

    // 2. `3D GIS底座`
    const gisDoc = createDefaultTwinScene("3d-whaletwin-gis") as unknown as TwinSceneDocument
    assert.equal(gisDoc.sceneSettings?.dayNight?.hour, 15.37)
    assert.equal(gisDoc.sceneSettings?.grid?.enabled, false)
    assert.equal(gisDoc.sky?.clouds?.coverage, 0.51)
    assert.ok(gisDoc.nodes?.some((n) => n.kind === "gisImagery" && n.name === "ArcGIS影像"))
    assert.ok(gisDoc.nodes?.some((n) => n.kind === "gisTerrain" && n.name === "Cesium全球地形"))

    // 3. `写实风3D地图` (安徽省 340000 + 暗色中国卫星地形底图平面 + 动态刻度圆环平面)
    const realMapDoc = createDefaultTwinScene("3d-whaletwin-realistic-map") as unknown as TwinSceneDocument
    assert.equal(realMapDoc.sceneSettings?.dayNight?.hour, 14.09)
    assert.equal(realMapDoc.sceneSettings?.worldOrigin?.lon, 117.261)
    assert.equal(realMapDoc.sceneSettings?.worldOrigin?.lat, 32.0632)
    assert.equal(realMapDoc.sky?.skyColor, "#374438")
    assert.equal(realMapDoc.sceneSettings?.postProcess?.contrast, 1)
    assert.equal(realMapDoc.sceneSettings?.postProcess?.saturation, -12)
    assert.equal(realMapDoc.sceneSettings?.postProcess?.brightness, 0)
    assert.ok(
      realMapDoc.nodes?.some((n) => n.props?.isMap3d === true && n.props?.map3dAdcode === 340000),
      "expected Anhui 340000 3D map root in 写实风3D地图",
    )
    const terrainPlane = realMapDoc.nodes?.find((n) => n.id === "node-realistic-map-ground")
    const hudPlane = realMapDoc.nodes?.find((n) => n.id === "node-realistic-map-hud")
    assert.ok(terrainPlane, "expected large dark satellite terrain background plane")
    assert.ok(hudPlane, "expected circular HUD ring plane")
    assert.equal(terrainPlane.name, "平面")
    assert.equal(hudPlane.name, "平面")
    assert.deepEqual(terrainPlane.props?.["ground-size"], [46, 46])
    assert.deepEqual(hudPlane.props?.["ground-size"], [12.3, 12.3])
    assert.equal(hudPlane.opacity, 0.48)
    const terrainMat = realMapDoc.materials?.find((m) => m.id === "mat-realistic-map-ground")
    const hudMat = realMapDoc.materials?.find((m) => m.id === "mat-realistic-map-hud")
    assert.equal(terrainMat?.pbr?.albedoTextureUrl, "/kits/whaletwin/assets/map-realistic-ground.webp")
    assert.equal(terrainMat?.pbr?.albedoColor, "#e6c5c6")
    assert.equal(terrainMat?.pbr?.albedoAlphaChannel, true)
    assert.equal(hudMat?.pbr?.albedoTextureUrl, "/kits/whaletwin/assets/map-realistic-hud.webm")
    assert.equal(hudMat?.pbr?.albedoColor, "#fff6da")
    assert.equal(hudMat?.pbr?.albedoAlphaChannel, true)
    assert.ok(fs.existsSync(path.join(kitsRoot, "whaletwin/assets/map-realistic-ground.webp")))
    assert.ok(fs.existsSync(path.join(kitsRoot, "whaletwin/assets/map-realistic-hud.webm")))
    assert.ok(fs.existsSync(path.join(kitsRoot, "whaletwin/assets/map-realistic-hud.webp")))

    // 4. `科技风3D地图` (浙江省_科技风 330000 + 40x40 地面网格径向遮罩 + 动态全息圆环 + 免费标记1 [0])
    const techMapDoc = createDefaultTwinScene("3d-whaletwin-tech-map") as unknown as TwinSceneDocument
    assert.equal(techMapDoc.sceneSettings?.dayNight?.hour, 13.51)
    assert.equal(techMapDoc.sceneSettings?.postProcess?.bloom?.enabled, true)
    assert.equal(techMapDoc.sceneSettings?.postProcess?.contrast, 1)
    assert.equal(techMapDoc.sceneSettings?.postProcess?.brightness, 0)
    assert.equal(techMapDoc.sceneSettings?.worldOrigin?.lon, 120.484)
    assert.equal(techMapDoc.sceneSettings?.worldOrigin?.lat, 29.1336)
    assert.ok(
      techMapDoc.nodes?.some(
        (n) =>
          n.props?.isMap3d === true &&
          n.props?.map3dAdcode === 330000 &&
          n.props?.map3dWhaleTwinTech === true,
      ),
      "expected Zhejiang 330000 tech 3D map root in 科技风3D地图",
    )
    const techGridPlane = techMapDoc.nodes?.find((n) => n.id === "node-tech-map-grid")
    const techHudPlane = techMapDoc.nodes?.find((n) => n.id === "node-tech-map-rings")
    assert.ok(techGridPlane, "expected 40x40 tech grid ground plane")
    assert.ok(techHudPlane, "expected rotating tech HUD ring plane")
    assert.equal(techGridPlane.name, "平面")
    assert.equal(techHudPlane.name, "平面")
    assert.deepEqual(techGridPlane.props?.["ground-size"], [41.69, 41.69])
    assert.deepEqual(techHudPlane.props?.["ground-size"], [14.59, 14.59])
    const techGridMat = techMapDoc.materials?.find((m) => m.id === "mat-tech-map-grid")
    const techHudMat = techMapDoc.materials?.find((m) => m.id === "mat-tech-map-rings")
    assert.equal(techGridMat?.pbr?.albedoTextureUrl, "/kits/whaletwin/assets/map-tech-grid.webp")
    assert.deepEqual(techGridMat?.pbr?.albedoUvScale, [40, 40])
    assert.equal(techGridMat?.pbr?.alphaTextureUrl, "/kits/whaletwin/assets/map-tech-rings.webp")
    assert.equal(techHudMat?.pbr?.albedoTextureUrl, "/kits/whaletwin/assets/map-tech-hud.webp")
    assert.equal(techHudPlane.props?.hudSpinDegPerSec, 12)
    assert.equal(techHudMat?.pbr?.albedoAlphaChannel, true)
    const techSurfaceMat = techMapDoc.materials?.find((m) => m.props?.map3dRole === "surface")
    const techGlowMat = techMapDoc.materials?.find((m) => m.props?.map3dRole === "glow")
    const techBorderMat = techMapDoc.materials?.find((m) => m.props?.map3dRole === "border")
    assert.equal(techSurfaceMat?.pbr?.albedoTextureUrl, "/kits/whaletwin/assets/map-tech-surface.webp")
    assert.equal(techSurfaceMat?.pbr?.normalTextureUrl, "/kits/whaletwin/assets/map-tech-normal.webp")
    assert.equal(techGlowMat?.pbr?.emissiveColor, "#0021ff")
    assert.equal(techGlowMat?.pbr?.alphaMode, "add")
    assert.equal(techBorderMat?.pbr?.emissiveColor, "#005eff")
    const techMarker = techMapDoc.nodes?.find((n) => n.kind === "marker" && n.name === "免费标记1")
    assert.ok(techMarker, "expected 免费标记1 marker cluster in 标绘层")
    assert.deepEqual(techMarker.props?.items, [])
    assert.ok(fs.existsSync(path.join(kitsRoot, "whaletwin/assets/map-tech-hud.webm")))
    assert.ok(fs.existsSync(path.join(kitsRoot, "whaletwin/assets/map-tech-hud.webp")))
    assert.ok(fs.existsSync(path.join(kitsRoot, "whaletwin/assets/map-tech-surface.webp")))
    assert.ok(fs.existsSync(path.join(kitsRoot, "whaletwin/assets/map-tech-normal.webp")))
    assert.ok(fs.existsSync(path.join(kitsRoot, "whaletwin/assets/map-tech-rings.webp")))

    // 5. `建筑底座场景A（性能优先）`
    const bldgADoc = createDefaultTwinScene("3d-whaletwin-building-a") as unknown as TwinSceneDocument
    assert.equal(bldgADoc.sceneSettings?.dayNight?.hour, 15.41)
    assert.equal(bldgADoc.sceneSettings?.light3d?.mode, "autoByPerformance")
    assert.ok(bldgADoc.nodes?.some((n) => n.kind === "gltfModel" && n.name === "医药厂房"))
    assert.ok(bldgADoc.nodes?.some((n) => n.kind === "vegetationBrush" && n.name === "鸟瞰树"))
    assert.ok(bldgADoc.nodes?.some((n) => n.kind === "fence" && n.name === "电子围栏"))
    assert.ok(bldgADoc.nodes?.some((n) => n.kind === "marker" && n.name === "基础标记组"))

    // 6. `建筑底座场景B(视觉优先)`
    const bldgBDoc = createDefaultTwinScene("3d-whaletwin-building-b") as unknown as TwinSceneDocument
    assert.equal(bldgBDoc.sceneSettings?.dayNight?.hour, 16.5)
    assert.equal(bldgBDoc.sky?.clouds?.enabled, true)
    assert.ok(bldgBDoc.nodes?.some((n) => n.kind === "gltfModel" && n.name === "办公楼C"))
    assert.ok(bldgBDoc.nodes?.some((n) => n.kind === "gltfModel" && n.name === "酒店"))
    assert.ok(bldgBDoc.nodes?.some((n) => n.kind === "vegetationBrush" && n.name === "鸟瞰树"))
  })
})
