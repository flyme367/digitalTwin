import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import {
  shouldInterceptTwinBrushPointer,
} from "@/components/EditorViewport"
import {
  findSectionHeaderToggle,
} from "@/components/inspector/KitConfigPanel"
import { TwinNodeInspector } from "@/components/inspector/TwinNodeInspector"
import { LayerList } from "@/components/LayerList"
import {
  resolvePreviewMarkerPopupTransition,
} from "@/components/ProjectPreview"
import {
  applyImportedModelToScene,
  applyTwinBrushPaintToScene,
  resolveActiveTwinBrushTarget,
} from "@/components/SceneEditor"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { EditableScene } from "@/lib/editorTypes"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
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

function makeEditableTwinScene(overrides: Partial<EditableScene> = {}): EditableScene {
  return {
    ...makeTwinDoc(),
    view: "scene",
    background: "#131820",
    cuboids: [],
    ...overrides,
  }
}

describe("M6 Round 3 Editor Fixes (T1-06-01/10-01/10-04, T1-07-02, T1-07-06, T1-09-01, T1-08-05/12-02)", () => {
  it("T1-06-01/10-01/10-04: model import selects cuboid target in both 2D & 3D edit modes so TwinNodeInspector shows gltf 模型设置", () => {
    const baseScene = makeEditableTwinScene({
      cuboids: [
        {
          id: "ground-1",
          name: "平面",
          category: "3d",
          presetId: "3d-ground",
          center: [0, 0, 0],
          size: [100, 0.1, 100],
          color: [0.2, 0.2, 0.2],
        },
      ],
    })
    const imported = applyImportedModelToScene({
      fileName: "substation.glb",
      assetUrl: "/api/project-assets/substation.glb",
      modelId: "imp-sub-1",
      isTwinEditMode: true,
      currentScene: baseScene,
    })
    assert.equal(imported.modelLayer.id, "imp-sub-1")
    assert.equal(imported.modelLayer.nodeKind, "gltfModel")
    assert.equal(imported.modelNode.props?.sourceLayerId, "imp-sub-1")

    const inspectorHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: {
            ...imported.nextScene,
            schemaVersion: imported.nextScene.schemaVersion ?? 2,
          },
          selectedTarget: { kind: "cuboid", id: imported.modelLayer.id },
          selectedLayer: imported.modelLayer,
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(inspectorHtml.includes("模型设置"))
    assert.ok(inspectorHtml.includes(">gltf<"))

    const sceneEditorSrc = fs.readFileSync(
      path.resolve(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    const importBlockStart = sceneEditorSrc.indexOf("async function handleModelFileSelected")
    const importBlockEnd = sceneEditorSrc.indexOf("function updateLayer", importBlockStart)
    const importBlock = sceneEditorSrc.slice(importBlockStart, importBlockEnd)
    assert.ok(importBlock.includes("setSelectedIds([previewRes.modelLayer.id])"))
    assert.ok(
      importBlock.includes('setSelectedTwinTarget({ kind: "cuboid", id: previewRes.modelLayer.id })'),
    )
  })

  it("T1-07-02: LayerList material treeitem container handles clicks across the entire row including Badge", () => {
    const layerListSrc = fs.readFileSync(
      path.resolve(editorRoot, "src/components/LayerList.tsx"),
      "utf8",
    )
    const matListStart = layerListSrc.indexOf('aria-label="3D材质列表"')
    const matListEnd = layerListSrc.indexOf('twinSubTab === "helper"', matListStart)
    const matListBlock = layerListSrc.slice(matListStart, matListEnd)

    assert.ok(matListBlock.includes('role="treeitem"'))
    assert.ok(matListBlock.includes("cursor-pointer"))
    // The treeitem container itself must attach onSelectTwinTarget({ kind: "material", id: mat.id })
    const treeitemEnd = matListBlock.indexOf("<button", matListBlock.indexOf('role="treeitem"'))
    const treeitemContainer = matListBlock.slice(
      matListBlock.indexOf('role="treeitem"'),
      treeitemEnd,
    )
    assert.ok(treeitemContainer.includes('onSelectTwinTarget?.({ kind: "material", id: mat.id })'))
    assert.ok(matListBlock.includes("e.stopPropagation()"))

    const twinScene = makeTwinDoc({
      materials: [
        {
          id: "mat-1",
          name: "材质 1",
          kind: "pbr",
          pbr: { albedoColor: "#94a3b8", roughness: 0.5, metallic: 0.1 },
        },
      ],
    })
    const html = renderToStaticMarkup(
      React.createElement(LayerList, {
        layers: [],
        board: false,
        isTwinEditMode: true,
        twinScene,
        selectedTwinTarget: { kind: "material", id: "mat-1" },
        onSelect: noop,
        onUpdate: noop,
        onDuplicate: noop,
        onRemove: noop,
        onMove: noop,
      }),
    )
    assert.ok(html.includes('role="tree"'))
  })

  it("T1-07-06: EditorViewport intercepts primary brush clicks without forwarding to Bevy picking and appends instances/strokes", () => {
    assert.equal(
      shouldInterceptTwinBrushPointer({
        board: false,
        isTwinEditMode: true,
        previewActive: false,
        disabled: false,
        activeBrushMode: "vegetationBrush",
        button: 0,
        spacePressed: false,
        altKey: false,
      }),
      true,
    )
    // Right/middle orbit, Space+pan, Alt, 2D board, and preview mode must NOT be intercepted
    assert.equal(
      shouldInterceptTwinBrushPointer({
        board: false,
        isTwinEditMode: true,
        previewActive: false,
        disabled: false,
        activeBrushMode: "vegetationBrush",
        button: 2,
        spacePressed: false,
        altKey: false,
      }),
      false,
    )
    assert.equal(
      shouldInterceptTwinBrushPointer({
        board: false,
        isTwinEditMode: true,
        previewActive: false,
        disabled: false,
        activeBrushMode: "materialBrush",
        button: 0,
        spacePressed: true,
        altKey: false,
      }),
      false,
    )
    assert.equal(
      shouldInterceptTwinBrushPointer({
        board: true,
        isTwinEditMode: false,
        previewActive: false,
        disabled: false,
        activeBrushMode: "vegetationBrush",
        button: 0,
        spacePressed: false,
        altKey: false,
      }),
      false,
    )

    const vegScene = makeEditableTwinScene({
      cuboids: [
        {
          id: "veg-layer-1",
          name: "植被笔刷",
          category: "3d",
          center: [0, 0, 0],
          size: [10, 1, 10],
          color: [0.2, 0.7, 0.3],
          nodeKind: "vegetationBrush",
          nodeExt: { paintActive: true, instances: [], modelUrl: "/kits/assets/tree.glb" },
        },
      ],
      nodes: [
        {
          id: "node-veg-layer-1",
          name: "植被笔刷",
          kind: "vegetationBrush",
          visible: true,
          position: [0, 0, 0],
          props: {
            sourceLayerId: "veg-layer-1",
            paintActive: true,
            instances: [],
            modelUrl: "/kits/assets/tree.glb",
          },
        },
      ],
    })

    const activeVeg = resolveActiveTwinBrushTarget(
      vegScene,
      true,
      { kind: "cuboid", id: "veg-layer-1" },
      ["veg-layer-1"],
    )
    assert.deepEqual(activeVeg, {
      brushKind: "vegetationBrush",
      nodeId: "node-veg-layer-1",
      layerId: "veg-layer-1",
    })

    const paintedVeg = applyTwinBrushPaintToScene(vegScene, activeVeg!, [12.5, 0, -4.25])
    const vegNodeInst = paintedVeg.nodes?.[0]?.props?.instances as Array<{
      position: [number, number, number]
      modelUrl: string
    }>
    const vegLayerInst = paintedVeg.cuboids[0]?.nodeExt?.instances as Array<{
      position: [number, number, number]
    }>
    assert.equal(vegNodeInst.length, 1)
    assert.equal(vegLayerInst.length, 1)
    assert.deepEqual(vegNodeInst[0]?.position, [12.5, 0, -4.25])
    assert.equal(vegNodeInst[0]?.modelUrl, "/kits/assets/tree.glb")

    // Inactive paintActive must not intercept
    const inactiveVegScene = makeEditableTwinScene({
      nodes: [
        {
          id: "node-veg-off",
          name: "植被笔刷",
          kind: "vegetationBrush",
          visible: true,
          props: { paintActive: false, instances: [] },
        },
      ],
    })
    assert.equal(
      resolveActiveTwinBrushTarget(inactiveVegScene, true, { kind: "node", id: "node-veg-off" }, []),
      null,
    )

    // Material brush stroke appending
    const matBrushScene = makeEditableTwinScene({
      nodes: [
        {
          id: "mb-1",
          name: "材质笔刷",
          kind: "materialBrush",
          visible: true,
          props: { brushActive: true, brushRadius: 3.5, strokes: [] },
        },
      ],
    })
    const activeMb = resolveActiveTwinBrushTarget(
      matBrushScene,
      true,
      { kind: "node", id: "mb-1" },
      [],
    )
    assert.equal(activeMb?.brushKind, "materialBrush")
    const paintedMb = applyTwinBrushPaintToScene(matBrushScene, activeMb!, [1, 0, 2], [
      [1, 0, 2],
      [4, 0, 5],
    ])
    const strokes = paintedMb.nodes?.[0]?.props?.strokes as Array<{
      points: [number, number, number][]
      radius: number
    }>
    assert.equal(strokes.length, 1)
    assert.equal(strokes[0]?.radius, 3.5)
    assert.deepEqual(strokes[0]?.points, [
      [1, 0, 2],
      [4, 0, 5],
    ])
  })

  it("T1-09-01: ProjectPreview resolves markerClicked/Selected/Deselected popups even when panelUid is unset, and supports linked panelUid", () => {
    const openMap = new Map<string, boolean>()
    const activeByPanel = new Map<string, string>()

    const nodesWithoutPanelUid: TwinSceneDocument["nodes"] = [
      {
        id: "marker-1",
        name: "巡检点位",
        kind: "marker",
        popup: {
          enabled: true,
          mode: "3dFollow",
          showMode: "click",
          size: [260, 140],
          offset: [0, 1.5, 0],
        },
        props: {
          items: [
            {
              key: "gate-north",
              name: "北门哨口",
              position: [10, 0, -5],
              stateId: "alarm",
            },
            {
              key: "power-room",
              name: "配电房",
              position: [-8, 0, 4],
              stateId: "default",
            },
          ],
        },
      },
    ]

    const clickedCard = resolvePreviewMarkerPopupTransition(
      nodesWithoutPanelUid,
      {
        type: "markerClicked",
        layerId: "twin-1",
        nodeId: "marker-1",
        markerId: "gate-north",
        markerKey: "gate-north",
        markerState: "alarm",
      },
      openMap,
      activeByPanel,
    )
    assert.ok(clickedCard)
    assert.equal(clickedCard.open, true)
    assert.equal(clickedCard.isLinkedPanel, false)
    assert.equal(clickedCard.title, "北门哨口")
    assert.equal(clickedCard.mode, "3dFollow")
    assert.ok(clickedCard.fields.some((f) => f.value === "alarm"))

    // Selecting a second marker must NOT be closed by stale markerDeselected of first marker
    const selectedSecond = resolvePreviewMarkerPopupTransition(
      nodesWithoutPanelUid,
      {
        type: "markerSelected",
        layerId: "twin-1",
        nodeId: "marker-1",
        markerId: "power-room",
        markerKey: "power-room",
      },
      openMap,
      activeByPanel,
    )
    assert.equal(selectedSecond?.open, true)
    assert.equal(selectedSecond?.title, "配电房")

    const staleDeselect = resolvePreviewMarkerPopupTransition(
      nodesWithoutPanelUid,
      {
        type: "markerDeselected",
        layerId: "twin-1",
        nodeId: "marker-1",
        markerId: "gate-north",
        markerKey: "gate-north",
      },
      openMap,
      activeByPanel,
    )
    assert.equal(staleDeselect, null)

    const currentDeselect = resolvePreviewMarkerPopupTransition(
      nodesWithoutPanelUid,
      {
        type: "markerDeselected",
        layerId: "twin-1",
        nodeId: "marker-1",
        markerId: "power-room",
        markerKey: "power-room",
      },
      openMap,
      activeByPanel,
    )
    assert.equal(currentDeselect?.open, false)

    // Disabled popup must stay closed
    const disabledNode = [
      {
        ...nodesWithoutPanelUid[0]!,
        popup: { enabled: false },
      },
    ]
    assert.equal(
      resolvePreviewMarkerPopupTransition(
        disabledNode,
        {
          type: "markerClicked",
          layerId: "twin-1",
          nodeId: "marker-1",
          markerId: "gate-north",
          markerKey: "gate-north",
        },
        new Map(),
      ),
      null,
    )

    // Linked panelUid delegates to resolveTwinPopupTransition
    const linkedNodes = [
      {
        ...nodesWithoutPanelUid[0]!,
        popup: {
          enabled: true,
          panelUid: "popup-layer-9",
          mode: "2dFixed" as const,
          showMode: "click" as const,
        },
      },
    ]
    const linkedCard = resolvePreviewMarkerPopupTransition(
      linkedNodes,
      {
        type: "markerSelected",
        layerId: "twin-1",
        nodeId: "marker-1",
        markerId: "gate-north",
        markerKey: "gate-north",
      },
      new Map(),
      new Map(),
      "告警详情弹窗",
    )
    assert.equal(linkedCard?.isLinkedPanel, true)
    assert.equal(linkedCard?.panelUid, "popup-layer-9")
    assert.equal(linkedCard?.linkedLayerName, "告警详情弹窗")

    const previewSrc = fs.readFileSync(
      path.resolve(editorRoot, "src/components/ProjectPreview.tsx"),
      "utf8",
    )
    assert.ok(previewSrc.includes("data-marker-popup"))
    assert.ok(previewSrc.includes("resolveTwinPopupTransition"))
  })

  it("T1-08-05 & T1-12-02: findSectionHeaderToggle never teleports visibleWhen controller switches between body and header mid-toggle", () => {
    // Unit check on findSectionHeaderToggle with visibleWhen children hidden vs visible
    const monoOffGroup = {
      group: "单体化",
      tab: "style" as const,
      options: [
        { key: "monomerEnabled", label: "开启单体化区块", group: "单体化", tab: "style" as const, type: "boolean" as const, defaultValue: false },
      ],
    }
    const monoOnGroup = {
      group: "单体化",
      tab: "style" as const,
      options: [
        { key: "monomerEnabled", label: "开启单体化区块", group: "单体化", tab: "style" as const, type: "boolean" as const, defaultValue: false },
        { key: "monomerHighlightColor", label: "单体化高亮色", group: "单体化", tab: "style" as const, type: "color" as const, defaultValue: "#38bdf888", visibleWhen: { key: "monomerEnabled", equals: true } },
      ],
    }
    assert.equal(findSectionHeaderToggle(monoOffGroup), undefined)
    assert.equal(findSectionHeaderToggle(monoOnGroup), undefined)

    // Exact-label header toggles and animation-display still hoist deterministically
    const exactGroup = {
      group: "泛光",
      tab: "style" as const,
      options: [
        { key: "bloom", label: "泛光", group: "泛光", tab: "style" as const, type: "boolean" as const, defaultValue: false },
        { key: "bloom-weight", label: "泛光强度", group: "泛光", tab: "style" as const, type: "number" as const, defaultValue: 1, visibleWhen: { key: "bloom", equals: true } },
      ],
    }
    assert.equal(findSectionHeaderToggle(exactGroup)?.key, "bloom")

    const animGroup = {
      group: "展示设置",
      tab: "style" as const,
      options: [
        { key: "animation-display", label: "播放动画", group: "展示设置", tab: "style" as const, type: "boolean" as const, defaultValue: false },
      ],
    }
    assert.equal(findSectionHeaderToggle(animGroup)?.key, "animation-display")

    // Full TwinNodeInspector render check for tiles3d (T1-08-05) & primitive distanceCheck (T1-12-02)
    for (const enabled of [false, true]) {
      const doc = makeTwinDoc({
        nodes: [
          {
            id: "t3d-1",
            name: "倾斜摄影",
            kind: "tiles3d",
            visible: true,
            props: { monomerEnabled: enabled },
          },
          {
            id: "box-1",
            name: "测试立方体",
            kind: "primitive",
            visible: true,
            distanceCheck: { enabled, nearM: 5, farM: 50, cameraId: "cam-main" },
          },
        ],
      })
      const t3dHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: doc,
            selectedTarget: { kind: "node", id: "t3d-1" },
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
          }),
        ),
      )
      assert.ok(t3dHtml.includes("开启单体化区块"), `Expected body switch when enabled=${enabled}`)
      assert.equal(t3dHtml.includes("单体化开关"), false, `Header switch must not appear when enabled=${enabled}`)

      const boxHtml = renderToStaticMarkup(
        React.createElement(
          TooltipProvider,
          null,
          React.createElement(TwinNodeInspector, {
            scene: doc,
            selectedTarget: { kind: "node", id: "box-1" },
            selectedLayer: null,
            onSelectTarget: noop,
            onUpdateScene: noop,
          }),
        ),
      )
      assert.ok(boxHtml.includes("开启距离检测"), `Expected body switch when enabled=${enabled}`)
      assert.equal(boxHtml.includes("空间位置检测开关"), false, `Header switch must not appear when enabled=${enabled}`)
    }
  })
})
