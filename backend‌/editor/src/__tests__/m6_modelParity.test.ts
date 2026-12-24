import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "@/components/ui/tooltip"
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from "@/components/ui/context-menu"
import {
  ModelByNameDataControlCard,
  ModelContextMenuItems,
  ModelInspectorHeaderCard,
  ModelMaterialHeaderBar,
  ModelQuickActionsDropdown,
  ModelTransformSection,
} from "@/components/model"
import { TwinNodeInspector } from "@/components/inspector/TwinNodeInspector"
import { TwinModelViewportToolbar } from "@/components/TwinModelViewportToolbar"
import { TwinSurfaceViewportToolbar } from "@/components/TwinSurfaceViewportToolbar"
import {
  applyAltCloneToTwinScene,
  applyImportedModelToScene,
} from "@/components/SceneEditor"
import { splitPrimaryModelAndSidecars } from "@/lib/modelImport"
import type { ModelManifest } from "@/lib/modelImportCore"
import {
  AIModelGenerateDialogBody,
  synthesizeAiModelGlb,
  validateAiModelReferenceImage,
} from "@/components/AIModelGenerateDialog"
import {
  GeoJsonImportDialog,
  GeoJsonImportDialogBody,
  normalizeGeoJsonExtrudeHeight,
} from "@/components/GeoJsonImportDialog"
import {
  addLibraryModelPieceAt,
  applyAllSceneModelNameControls,
  applyVegetationStrokeAction,
  applyVegetationToolAction,
  buildBrushFootprintWorldPoints,
  buildClosedLoopMidpoints,
  buildLodRadiusPropsPatch,
  countModelNodeInstances,
  createLibraryModelFromPreset,
  createLinkedMeshInstance,
  createModelPathChild,
  ensureVegetationSpeciesBrush,
  evaluateSceneModelNameOverrides,
  expandSceneModelSubmeshesWithManifest,
  isModelChildHiddenByShowChildren,
  isTransientModelBrushPropPatch,
  parseLodRadiusLevels,
  projectBrushPointsWithNormalBias,
  replaceSceneModelPreservingChildOverrides,
  resolveModelInspectorRole,
  sampleModelPathCurvePolyline,
  sampleModelPathTransforms,
  syncModelPathChildren,
  syncSharedInstanceMaterial,
} from "@/lib/twinModelAuthoring"
import { isInternalHiddenMaterial } from "@/lib/twinSurfaceAuthoring"
import { canReparentTwinNode } from "@/lib/twinFxSceneAuthoring"
import {
  boardHasTwinBindings,
  resolveSceneWithTwinDataBindings,
} from "@/lib/twinDataBinding"
import {
  applyTwinNodeStateOverridesToScene,
  twinInteractionRuleToLayerRule,
} from "@/lib/layerInteractions"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import { encodeBoardStackWire } from "@/lib/twinRenderer"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
  type TwinSceneDocument,
  type TwinSceneNode,
} from "@/lib/twinSceneTypes"
import {
  MODEL_ROLE_DEFINITIONS,
  OFFICIAL_MODEL_CATEGORIES,
  SCENE_MODEL_PRESET_IDS,
  classifyOfficialModelPreset,
  countPresetsByOfficialModelCategory,
  filterPresetsByOfficialModelCategory,
  getModelRoleDefinition,
  resetModelNodeAllDefaults,
  resetModelNodeSectionDefaults,
  resolveModelContextMenuSpec,
  resolveNodeModelRoleDefinition,
} from "@/lib/twinModelRoleRegistry"
import { type EditableScene, type Twin3DPreset } from "@/lib/editorTypes"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"

const here = path.dirname(fileURLToPath(import.meta.url))
const editorRoot = path.resolve(here, "../..")

function makeEditableScene(partial: Partial<EditableScene> = {}): EditableScene {
  return {
    view: "scene",
    schemaVersion: 2,
    sceneSettings: createDefaultTwinSceneSettings(),
    sky: createDefaultTwinSkySettings(),
    cameras: [createDefaultTwinCamera()],
    materials: [],
    nodes: [],
    interactions: [],
    dataBindings: [],
    extensions: [],
    cuboids: [],
    ...partial,
  }
}

function makeSampleManifest(): ModelManifest {
  return {
    sourceFormat: "obj",
    outputFormat: "glb",
    nodes: [
      {
        index: 0,
        parentIndex: null,
        name: "主建筑组",
        kind: "transformGroup",
        position: [0, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        meshIndex: null,
        materialIndex: null,
        vertexCount: 0,
        triangleCount: 0,
        boundsMin: null,
        boundsMax: null,
      },
      {
        index: 1,
        parentIndex: 0,
        name: "屋顶网格",
        kind: "mesh",
        position: [0, 4, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        meshIndex: 0,
        materialIndex: 0,
        vertexCount: 24,
        triangleCount: 12,
        boundsMin: [-2, 3, -2],
        boundsMax: [2, 5, 2],
      },
      {
        index: 2,
        parentIndex: 0,
        name: "立柱_A",
        kind: "meshInstance",
        position: [-2, 0, 0],
        rotationDeg: [0, 0, 0],
        scale: [1, 1, 1],
        meshIndex: 1,
        materialIndex: 1,
        vertexCount: 16,
        triangleCount: 8,
        boundsMin: [-0.2, 0, -0.2],
        boundsMax: [0.2, 3, 0.2],
      },
      {
        index: 3,
        parentIndex: 0,
        name: "立柱_B",
        kind: "meshInstance",
        position: [2, 0, 0],
        rotationDeg: [0, 90, 0],
        scale: [1, 1, 1],
        meshIndex: 1,
        materialIndex: 1,
        vertexCount: 16,
        triangleCount: 8,
        boundsMin: [-0.2, 0, -0.2],
        boundsMax: [0.2, 3, 0.2],
      },
    ],
    materials: [
      {
        index: 0,
        name: "屋顶瓦片",
        baseColorHex: "#8c4a32",
        alpha: 1,
        metallic: 0.1,
        roughness: 0.75,
        emissiveHex: "#000000",
        doubleSided: false,
        alphaMode: "opaque",
      },
      {
        index: 1,
        name: "混凝土柱",
        baseColorHex: "#cbd5e1",
        alpha: 1,
        metallic: 0,
        roughness: 0.85,
        emissiveHex: "#000000",
        doubleSided: false,
        alphaMode: "opaque",
      },
    ],
    instanceGroups: [
      {
        meshIndex: 1,
        sourceName: "立柱源网格",
        materialIndex: 1,
        nodeIndices: [2, 3],
      },
    ],
    animationClips: ["Idle"],
    boundsMin: [-2.2, 0, -2],
    boundsMax: [2.2, 5, 2],
    stats: {
      originalBytes: 12000,
      optimizedBytes: 4200,
      byteReductionPct: 65,
      originalVertices: 96,
      optimizedVertices: 56,
      originalTriangles: 32,
      optimizedTriangles: 28,
      degenerateRemoved: 4,
      originalMeshCount: 3,
      uniqueMeshCount: 2,
      estimatedDrawCalls: 2,
      originalMaxTexturePx: 0,
      optimizedMaxTexturePx: 0,
      texturesOptimized: 0,
      preservedAnimations: false,
      pointSplatCount: 0,
    },
    warnings: [],
  }
}

function renderNodeInspectorHtml(doc: TwinSceneDocument, nodeId: string): string {
  return renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(TwinNodeInspector, {
        scene: doc,
        selectedTarget: { kind: "node", id: nodeId },
        selectedLayer: null,
        boards: [{ id: "board-popup", name: "详情弹窗" }],
        onSelectTarget: () => {},
        onUpdateScene: () => {},
      }),
    ),
  )
}

describe("1:1 Shanhaibi Model Parity & Standalone WASM Import Pipeline", () => {
  it("enforces zero-JSON guard on ModelNodeInspector, twinModelRoleRegistry, and shared shadcn model components", () => {
    assert.equal(
      fs.existsSync(path.resolve(editorRoot, "src/components/model/ModelCatalogQuickBar.tsx")),
      false,
      "ModelCatalogQuickBar.tsx (Figure 2 red box) must remain removed",
    )
    for (const rel of [
      "src/components/inspector/ModelNodeInspector.tsx",
      "src/lib/twinModelAuthoring.ts",
      "src/lib/twinModelRoleRegistry.ts",
      "src/components/TwinModelViewportToolbar.tsx",
      "src/components/model/ModelActionMenuItems.tsx",
      "src/components/model/ModelInspectorWidgets.tsx",
      "src/components/model/ModelCommonSections.tsx",
      "src/components/model/ModelSpecializedControls.tsx",
      "src/components/model/index.ts",
    ]) {
      const src = fs.readFileSync(path.resolve(editorRoot, rel), "utf8")
      assert.equal(src.includes("JSON.stringify"), false, `${rel} must not call JSON.stringify`)
      assert.equal(src.includes("JSON.parse"), false, `${rel} must not call JSON.parse`)
    }
  })

  it("splits multi-file model uploads into primary model + sidecars and rejects proprietary DCC files", () => {
    const gltf = new File(["{}"], "factory.gltf")
    const bin = new File([new Uint8Array(8)], "factory.bin")
    const tex = new File([new Uint8Array(4)], "albedo.png")
    const split = splitPrimaryModelAndSidecars([tex, bin, gltf])
    assert.equal(split.primaryFile?.name, "factory.gltf")
    assert.equal(split.sidecarFiles.length, 2)

    const fbx = new File([new Uint8Array(32)], "mesh.fbx")
    const acceptedFbx = splitPrimaryModelAndSidecars([fbx])
    assert.equal(acceptedFbx.primaryFile?.name, "mesh.fbx")

    const rvt = new File([new Uint8Array(16)], "legacy.rvt")
    const rejected = splitPrimaryModelAndSidecars([rvt])
    assert.equal(rejected.primaryFile, null)
    assert.ok(rejected.error?.includes(".RVT"))
  })

  it("expands WASM manifest into 场景模型 + 模型组 + 网格模型 + 源网格组 + 网格模型实例 and preserves child overrides on replace", () => {
    let seq = 0
    const makeId = () => `id-${++seq}`
    const imported = applyImportedModelToScene({
      fileName: "pavilion.glb",
      assetUrl: "/api/project-assets/pavilion.glb",
      modelId: "m-root-1",
      isTwinEditMode: true,
      currentScene: makeEditableScene(),
      manifest: makeSampleManifest(),
      makeId,
    })

    const nodes = imported.nextScene.nodes ?? []
    const root = imported.modelNode
    assert.equal(resolveModelInspectorRole(root), "scene-model")
    assert.equal((imported.nextScene.materials ?? []).length, 2)

    const group = nodes.find((n) => n.name === "主建筑组")
    const roof = nodes.find((n) => n.name === "屋顶网格")
    const srcGroup = nodes.find((n) => resolveModelInspectorRole(n) === "source-mesh-group")
    const colA = nodes.find((n) => n.name === "立柱_A")
    const colB = nodes.find((n) => n.name === "立柱_B")

    assert.equal(resolveModelInspectorRole(group), "model-group")
    assert.equal(resolveModelInspectorRole(roof), "mesh")
    assert.ok(srcGroup)
    assert.equal(resolveModelInspectorRole(colA), "mesh-instance")
    assert.equal(resolveModelInspectorRole(colB), "mesh-instance")
    assert.equal(colA?.parentId, srcGroup?.id)
    assert.equal(colB?.parentId, srcGroup?.id)

    // Hiding children via `show-children: false` hides descendants in LayerList
    const hiddenRootNodes = nodes.map((n) =>
      n.id === root.id ? { ...n, props: { ...n.props, "show-children": false } } : n,
    )
    assert.equal(isModelChildHiddenByShowChildren(roof!, hiddenRootNodes), true)

    // Edit roof transform, visibility, room culling, then replace model file
    const customizedScene: EditableScene = {
      ...imported.nextScene,
      nodes: nodes.map((n) =>
        n.id === roof!.id
          ? {
              ...n,
              position: [12, 8, -3],
              visible: false,
              props: { ...n.props, room: true, "room-sky-culling": false },
            }
          : n,
      ),
    }

    const replaced = replaceSceneModelPreservingChildOverrides({
      scene: customizedScene,
      rootNodeId: root.id,
      fileName: "pavilion_v2.glb",
      assetUrl: "/api/project-assets/pavilion_v2.glb",
      manifest: makeSampleManifest(),
      makeId,
    })
    assert.ok(replaced.preservedCount >= 4)
    const replacedRoof = (replaced.nextScene.nodes ?? []).find((n) => n.name === "屋顶网格")
    assert.deepEqual(replacedRoof?.position, [12, 8, -3])
    assert.equal(replacedRoof?.visible, false)
    assert.equal(replacedRoof?.props?.room, true)
    assert.equal(replacedRoof?.props?.["room-sky-culling"], false)

    // Verify `由名称控制` evaluator
    const nameOverrides = evaluateSceneModelNameOverrides(
      {
        ...root,
        props: {
          ...root.props,
          controlVisibleNameField: "part",
          controlVisibleValueField: "show",
          controlColorNameField: "part",
          controlColorValueField: "tint",
        },
      },
      [{ part: "屋顶网格", show: false, tint: "#ff3300" }],
    )
    assert.deepEqual(nameOverrides.get("屋顶网格"), { visible: false, color: "#ff3300" })
  })

  it("creates linked 网格模型实例 under 源网格组 and propagates shared material changes", () => {
    let seq = 0
    const doc: TwinSceneDocument = {
      schemaVersion: 2,
      materials: [
        { id: "mat-a", name: "材质A", kind: "pbr", pbr: { albedoColor: "#ffffff" } },
        { id: "mat-b", name: "材质B", kind: "pbr", pbr: { albedoColor: "#00aaff" } },
      ],
      nodes: [
        {
          id: "mesh-1",
          name: "箱体",
          kind: "primitive",
          visible: true,
          position: [0, 0, 0],
          materialId: "mat-a",
          props: { kitPieceType: "mesh", shape: "box" },
        },
      ],
    }

    const linked = createLinkedMeshInstance({
      scene: doc,
      sourceNodeId: "mesh-1",
      makeId: () => `inst-${++seq}`,
    })
    assert.ok(linked.createdInstanceId)
    assert.ok(linked.sourceGroupId)
    const synced = syncSharedInstanceMaterial(
      linked.nextScene,
      linked.createdInstanceId!,
      "mat-b",
    )
    const allInst = (synced.nodes ?? []).filter((n) => resolveModelInspectorRole(n) === "mesh-instance")
    assert.equal(allInst.length, 2)
    for (const inst of allInst) {
      assert.equal(inst.materialId, "mat-b")
    }
  })

  it("supports 库模型 manager + piece + Alt+drag clone + 模型路径 while blocking Alt+drag on 模型组", () => {
    let seq = 0
    const makeId = () => `lib-${++seq}`
    const preset: Twin3DPreset = {
      id: "3d-building",
      name: "高层建筑",
      category: "3d",
      twinCategory: "model",
      subGroup: "模型库",
      subCategory: "建筑物",
      themes: ["dark"],
      description: "测试建筑",
      defaultSize2D: [200, 200, 1],
      defaultSize3D: [4, 12, 4],
      defaultColor: [0.3, 0.6, 0.9],
      itemKind: "node",
      nodeKind: "primitive",
      nodeProps: { shape: "box" },
    }
    const created = createLibraryModelFromPreset({
      scene: makeEditableScene(),
      preset,
      center: [0, 6, 0],
      size: [4, 12, 4],
      makeId,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    assert.equal(resolveModelInspectorRole(created.managerNode), "library-manager")
    assert.equal(resolveModelInspectorRole(created.pieceNode), "library-piece")
    assert.equal(countModelNodeInstances(created.managerNode, created.nextScene.nodes ?? []), 1)

    // Alt+drag clone MUST succeed on library piece and stay under the same manager
    const altCloned = applyAltCloneToTwinScene(
      created.nextScene,
      {
        id: created.pieceLayer.id,
        startCenter: [0, 6, 0],
        startSize: [4, 12, 4],
        targetCenter: [10, 6, 0],
        targetSize: [4, 12, 4],
      },
      makeId,
    )
    assert.equal(altCloned.blockedReason, null)
    assert.ok(altCloned.clonedId)
    assert.equal(countModelNodeInstances(created.managerNode, altCloned.nextScene.nodes ?? []), 2)

    // Alt+drag clone MUST be blocked on 模型组 (`transform-node`)
    const groupScene = makeEditableScene({
      cuboids: [
        {
          id: "grp-1",
          name: "空模型组",
          category: "3d",
          center: [0, 0, 0],
          size: [2, 2, 2],
          color: [0.5, 0.5, 0.5],
          nodeKind: "transformGroup",
          nodeExt: { kitPieceType: "transform-node" },
        },
      ],
      nodes: [
        {
          id: "node-grp-1",
          name: "空模型组",
          kind: "transformGroup",
          visible: true,
          position: [0, 0, 0],
          props: { kitPieceType: "transform-node", sourceLayerId: "grp-1" },
        },
      ],
    })
    const blockedGrp = applyAltCloneToTwinScene(groupScene, {
      id: "grp-1",
      startCenter: [0, 0, 0],
      startSize: [2, 2, 2],
      targetCenter: [5, 0, 5],
      targetSize: [2, 2, 2],
    })
    assert.equal(blockedGrp.clonedId, null)
    assert.equal(blockedGrp.blockedReason, "gewaktfaernrm9wb")

    // Add `模型路径` to library manager & sample instances along curve
    const withPath = createModelPathChild({
      scene: altCloned.nextScene,
      parentId: created.managerNode.id,
      initialWaypoints: [
        [0, 0, 0],
        [10, 0, 5],
        [20, 0, 0],
      ],
      makeId,
    })
    assert.ok(withPath.pathNode)
    // Live v4.7.14: library manager `[N]` counts both `model-piece-v2` pieces AND `model-path` children:
    // 2 manual pieces + 10 path-generated pieces + 1 model-path child = 13
    assert.equal(countModelNodeInstances(created.managerNode, withPath.nextScene.nodes ?? []), 13)

    // Switch to curve & spacing mode and re-sync
    const curveTransforms = sampleModelPathTransforms({
      closed: false,
      offset: [0, 1, 0],
      lineType: "curve",
      arrangeMode: "spacing",
      count: 5,
      spacing: 4,
      randomSpacing: 0.2,
      directionDeg: 45,
      randomScale: 0.3,
      pathScale: [1, 1, 1],
      waypoints: [
        [0, 0, 0],
        [8, 0, 4],
        [16, 0, 0],
      ],
    })
    assert.ok(curveTransforms.length >= 4)
    assert.equal(curveTransforms[0]?.position[1], 1)
  })

  it("allows multiple 植被笔刷 species under 1 植被 container, handles Add/Brush/Erase/Path, and round-trips through DTCD FlatBuffers", () => {
    let seq = 0
    const makeId = () => `veg-${++seq}`
    const pinePreset: Twin3DPreset = {
      id: "veg-pine",
      name: "鸟瞰松",
      category: "3d",
      twinCategory: "model",
      subGroup: "模型库",
      subCategory: "植被",
      themes: ["dark"],
      description: "鸟瞰松",
      defaultSize2D: [100, 100, 1],
      defaultSize3D: [4, 6, 4],
      defaultColor: [0.2, 0.6, 0.3],
      itemKind: "node",
      nodeKind: "vegetationBrush",
    }
    const willowPreset: Twin3DPreset = {
      ...pinePreset,
      id: "veg-willow",
      name: "垂柳",
    }

    const r1 = ensureVegetationSpeciesBrush({
      scene: makeEditableScene(),
      preset: pinePreset,
      makeId,
      attachContainerToModelsFolder: (nodes, c) => ({ nodes: [...nodes, c], attachedNode: c }),
    })
    const r2 = ensureVegetationSpeciesBrush({
      scene: r1.nextScene,
      preset: willowPreset,
      makeId,
      attachContainerToModelsFolder: (nodes, c) => ({ nodes: [...nodes, c], attachedNode: c }),
    })

    const containers = (r2.nextScene.nodes ?? []).filter(
      (n) => resolveModelInspectorRole(n) === "vegetation-container",
    )
    const brushes = (r2.nextScene.nodes ?? []).filter(
      (n) => resolveModelInspectorRole(n) === "vegetation-brush",
    )
    assert.equal(containers.length, 1)
    assert.equal(brushes.length, 2)

    // Paint via add + brush + erase
    let vegScene = applyVegetationToolAction({
      scene: r2.nextScene,
      brushNodeId: r1.brushNode.id,
      worldPoint: [0, 0, 0],
      overrideMode: "add",
    })
    vegScene = applyVegetationToolAction({
      scene: vegScene,
      brushNodeId: r1.brushNode.id,
      worldPoint: [20, 0, 20],
      overrideMode: "brush",
    })
    const beforeEraseCount = countModelNodeInstances(
      vegScene.nodes!.find((n) => n.id === r1.brushNode.id)!,
      vegScene.nodes!,
    )!
    assert.ok(beforeEraseCount >= 3)

    vegScene = applyVegetationToolAction({
      scene: vegScene,
      brushNodeId: r1.brushNode.id,
      worldPoint: [0, 0, 0],
      overrideMode: "erase",
    })
    const afterEraseCount = countModelNodeInstances(
      vegScene.nodes!.find((n) => n.id === r1.brushNode.id)!,
      vegScene.nodes!,
    )!
    assert.ok(afterEraseCount < beforeEraseCount)

    // Add vegetation path & verify sync
    const withVegPath = createModelPathChild({
      scene: vegScene,
      parentId: r2.brushNode.id,
      initialWaypoints: [
        [-10, 0, 0],
        [10, 0, 0],
      ],
      makeId,
    })
    const willowCount = countModelNodeInstances(
      withVegPath.nextScene.nodes!.find((n) => n.id === r2.brushNode.id)!,
      withVegPath.nextScene.nodes!,
    )
    assert.equal(willowCount, 10)

    // Multi-level LOD距离 round-trip through pure FlatBuffers DTCD
    const lodPatch = buildLodRadiusPropsPatch([25, 450, 5000])
    const sceneWithLod: EditableScene = {
      ...withVegPath.nextScene,
      nodes: withVegPath.nextScene.nodes!.map((n) =>
        n.id === r1.brushNode.id ? { ...n, props: { ...n.props, ...lodPatch } } : n,
      ),
    }
    const { snapshot: bytes } = encodeBoardStackWire({
      id: "board-1",
      name: "模型测试",
      scene: sceneWithLod,
    })
    const decoded = decodeCanvasDocumentToBoard(bytes)
    assert.ok(decoded)
    const decodedPine = decoded!.scene.nodes?.find((n) => n.id === r1.brushNode.id)
    assert.deepEqual(parseLodRadiusLevels(decodedPine?.props), [25, 450, 5000])
    assert.equal(decodedPine?.props?.lodDistance, 25)
    assert.equal(decodedPine?.props?.cullDistance, 5000)
  })

  it("renders 1:1 ModelNodeInspector and TwinModelViewportToolbar for all 6 model categories", () => {
    let seq = 0
    const makeId = () => `ui-${++seq}`
    const imported = applyImportedModelToScene({
      fileName: "campus.glb",
      assetUrl: "/api/project-assets/campus.glb",
      modelId: "campus-root",
      isTwinEditMode: true,
      currentScene: makeEditableScene(),
      manifest: makeSampleManifest(),
      makeId,
    })
    const lib = createLibraryModelFromPreset({
      scene: imported.nextScene,
      preset: {
        id: "3d-building",
        name: "高层建筑",
        category: "3d",
        twinCategory: "model",
        subGroup: "模型库",
        subCategory: "建筑物",
        themes: ["dark"],
        description: "",
        defaultSize2D: [100, 100, 1],
        defaultSize3D: [4, 12, 4],
        defaultColor: [0.3, 0.6, 0.9],
        itemKind: "node",
        nodeKind: "primitive",
      },
      center: [0, 6, 0],
      size: [4, 12, 4],
      makeId,
      attachToModelsFolder: (ns, n) => ({ nodes: [...ns, n], attachedNode: n }),
    })
    const veg = ensureVegetationSpeciesBrush({
      scene: lib.nextScene,
      preset: {
        id: "veg-pine",
        name: "鸟瞰松",
        category: "3d",
        twinCategory: "model",
        subGroup: "模型库",
        subCategory: "植被",
        themes: ["dark"],
        description: "",
        defaultSize2D: [100, 100, 1],
        defaultSize3D: [4, 6, 4],
        defaultColor: [0.2, 0.6, 0.3],
        itemKind: "node",
        nodeKind: "vegetationBrush",
      },
      makeId,
      attachContainerToModelsFolder: (ns, c) => ({ nodes: [...ns, c], attachedNode: c }),
    })

    const doc: TwinSceneDocument = {
      schemaVersion: 2,
      sceneSettings: veg.nextScene.sceneSettings,
      sky: veg.nextScene.sky,
      cameras: veg.nextScene.cameras,
      materials: veg.nextScene.materials,
      nodes: veg.nextScene.nodes,
    }
    const nodes = doc.nodes ?? []

    // 1. 场景模型 (`空间位置检测` defaults collapsed in v4.7.14; header is always visible)
    const sceneHtml = renderNodeInspectorHtml(doc, imported.modelNode.id)
    for (const label of ["场景模型", "模型设置", "显示子元素", "启用预热", "物理仿真", "空间位置检测"]) {
      assert.ok(sceneHtml.includes(label), `scene-model missing ${label}`)
    }

    // 2. 网格模型 (with `frustumCheck: true` to verify expanded 3-group `空间位置检测`)
    const roof = nodes.find((n) => n.name === "屋顶网格")!
    const docWithMeshSpatial: TwinSceneDocument = {
      ...doc,
      nodes: nodes.map((n) => (n.id === roof.id ? { ...n, frustumCheck: true } : n)),
    }
    const meshHtml = renderNodeInspectorHtml(docWithMeshSpatial, roof.id)
    for (const label of [
      "网格模型(Mesh)",
      "材质：",
      "转向相机",
      "不透明度(%)",
      "不参与浅水模拟",
      "VR地面",
      "热扭曲",
      "相机视锥关系",
      "相机位置关系",
      "相机进入检测",
    ]) {
      assert.ok(meshHtml.includes(label), `mesh missing ${label}`)
    }

    // 3. 网格模型实例
    const colA = nodes.find((n) => n.name === "立柱_A")!
    const instHtml = renderNodeInspectorHtml(doc, colA.id)
    for (const label of ["网格模型实例", "共享", "使用顶点颜色", "设置反射厚度"]) {
      assert.ok(instHtml.includes(label), `mesh-instance missing ${label}`)
    }

    // 4. 模型组
    const grp = nodes.find((n) => n.name === "主建筑组")!
    const grpHtml = renderNodeInspectorHtml(doc, grp.id)
    for (const label of ["模型组", "整体垂直面向相机", "子元素选中互斥"]) {
      assert.ok(grpHtml.includes(label), `model-group missing ${label}`)
    }

    // 5. 库模型 (manager + piece + inline)
    const libMgrHtml = renderNodeInspectorHtml(doc, lib.managerNode.id)
    for (const label of ["库模型", "产生SSR反射", "是否接收AO区域"]) {
      assert.ok(libMgrHtml.includes(label), `library-manager missing ${label}`)
    }
    const libPieceHtml = renderNodeInspectorHtml(doc, lib.pieceNode.id)
    for (const label of ["库模型", "跟随物体", "产生阴影", "接受阴影"]) {
      assert.ok(libPieceHtml.includes(label), `library-piece missing ${label}`)
    }
    const farDoc: TwinSceneDocument = {
      ...doc,
      sceneSettings: {
        ...doc.sceneSettings,
        worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
      },
      nodes: nodes.map((n) => (n.id === lib.pieceNode.id ? { ...n, position: [2500, 0, 2500] } : n)),
    }
    assert.ok(
      renderNodeInspectorHtml(farDoc, lib.pieceNode.id).includes("世界坐标偏移超过 1km"),
      "library-piece >1km from origin without independentOrigin/adaptive must show precision warning",
    )
    const adaptiveFarDoc: TwinSceneDocument = {
      ...farDoc,
      sceneSettings: {
        ...farDoc.sceneSettings,
        worldOrigin: { adaptive: true, lon: 120.15, lat: 30.28, alt: 0 },
      },
    }
    assert.equal(
      renderNodeInspectorHtml(adaptiveFarDoc, lib.pieceNode.id).includes("世界坐标偏移超过 1km"),
      false,
      "adaptive worldOrigin must suppress >1km origin risk warning",
    )
    const inlineMesh = nodes.find((n) => resolveModelInspectorRole(n) === "library-inline-mesh")!
    const inlineHtml = renderNodeInspectorHtml(doc, inlineMesh.id)
    assert.ok(inlineHtml.includes("内联库高性能模型"))
    assert.ok(inlineHtml.includes("使用顶点颜色"))

    // 6. 植被笔刷
    const vegHtml = renderNodeInspectorHtml(doc, veg.brushNode.id)
    for (const label of [
      "植被笔刷",
      "LOD距离",
      "Lod0",
      "远离后剔除",
      "摆动频率",
      "使用独立风场",
      "差异化",
      "绘制植被",
      "喷洒植被簇",
    ]) {
      assert.ok(vegHtml.includes(label), `vegetation-brush missing ${label}`)
    }

    // Floating viewport toolbars
    const vegToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinModelViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: veg.brushNode.id },
        transformGizmoMode: "translate",
        onTransformGizmoModeChange: () => {},
        toolMode: "vegetation-add",
        onToolModeChange: () => {},
        activeModelPathId: null,
        onCreateModelPath: () => {},
        onPatchModelNodeProps: () => {},
        onFinishModelPath: () => {},
      }),
    )
    for (const label of ["添加", "笔刷", "路径", "橡皮", "尺寸倍率", "随机尺寸", "随机旋转"]) {
      assert.ok(vegToolbarHtml.includes(label), `veg toolbar missing ${label}`)
    }

    const libToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinModelViewportToolbar, {
        scene: doc,
        selectedTwinTarget: { kind: "node", id: lib.managerNode.id },
        transformGizmoMode: "translate",
        onTransformGizmoModeChange: () => {},
        toolMode: "library-add",
        onToolModeChange: () => {},
        activeModelPathId: null,
        onCreateModelPath: () => {},
        onPatchModelNodeProps: () => {},
        onFinishModelPath: () => {},
      }),
    )
    assert.ok(libToolbarHtml.includes("添加"))
    assert.ok(libToolbarHtml.includes("路径"))

    // Verify `addLibraryModelPieceAt` helper directly
    const placed = addLibraryModelPieceAt({
      scene: veg.nextScene,
      managerId: lib.managerNode.id,
      position: [8, 6, 8],
      makeId,
    })
    assert.ok(placed.pieceNode)
    assert.equal(countModelNodeInstances(lib.managerNode, placed.nextScene.nodes ?? []), 2)

    // Verify `syncModelPathChildren` idempotency on non-path id
    assert.equal(syncModelPathChildren(placed.nextScene, "non-existent", makeId), placed.nextScene)
  })

  it("supports brush footprint geometry, continuous drag paint/erase, curve overlay, and runtime 由名称控制", () => {
    // 1. Brush footprint world perimeter points
    const circleRing = buildBrushFootprintWorldPoints([5, 0, -2], 4, "circle")
    assert.equal(circleRing.length, 32)
    assert.ok(Math.abs(Math.hypot(circleRing[0]![0] - 5, circleRing[0]![2] + 2) - 4) < 0.05)
    const squareRing = buildBrushFootprintWorldPoints([0, 0, 0], 6, "square")
    assert.equal(squareRing.length, 16)
    assert.ok(squareRing.every((pt) => Math.abs(pt[0]) <= 6.01 && Math.abs(pt[2]) <= 6.01))

    // 2. Continuous drag paint & square/circle drag erase along a stroke
    let seq = 0
    const makeId = () => `stroke-${++seq}`
    const pinePreset: Twin3DPreset = {
      id: "preset-pine",
      name: "马尾松",
      category: "3d",
      twinCategory: "model",
      subGroup: "模型库",
      subCategory: "植被",
      themes: ["dark"],
      description: "植被",
      defaultSize2D: [100, 100, 1],
      defaultSize3D: [2, 6, 2],
      defaultColor: [0.2, 0.6, 0.3],
      itemKind: "node",
      nodeKind: "vegetationBrush",
      assetUrl: "/assets/pine.glb",
    }
    const seeded = ensureVegetationSpeciesBrush({
      scene: makeEditableScene(),
      preset: pinePreset,
      makeId,
      attachContainerToModelsFolder: (nodes, c) => ({ nodes: [...nodes, c], attachedNode: c }),
    })
    const configuredScene: EditableScene = {
      ...seeded.nextScene,
      nodes: (seeded.nextScene.nodes ?? []).map((n) =>
        n.id === seeded.brushNode.id
          ? {
              ...n,
              props: {
                ...n.props,
                vegetationToolMode: "brush",
                "brush-radius": 6,
                "brush-shape": "square",
                "paint-density": 48,
              },
            }
          : n,
      ),
    }
    const painted = applyVegetationStrokeAction({
      scene: configuredScene,
      brushNodeId: seeded.brushNode.id,
      strokePoints: [
        [0, 0, 0],
        [4, 0, 0],
        [8, 0, 0],
        [12, 0, 0],
      ],
      overrideMode: "brush",
    })
    const brushAfterPaint = (painted.nodes ?? []).find((n) => n.id === seeded.brushNode.id)!
    const countAfterPaint = countModelNodeInstances(brushAfterPaint, painted.nodes ?? []) ?? 0
    assert.ok(countAfterPaint >= 12, `expected multi-stamp drag paint >= 12, got ${countAfterPaint}`)

    const erased = applyVegetationStrokeAction({
      scene: painted,
      brushNodeId: seeded.brushNode.id,
      strokePoints: [
        [0, 0, 0],
        [6, 0, 0],
        [12, 0, 0],
      ],
      overrideMode: "erase",
    })
    const brushAfterErase = (erased.nodes ?? []).find((n) => n.id === seeded.brushNode.id)!
    assert.equal(countModelNodeInstances(brushAfterErase, erased.nodes ?? []), 0)

    // 3. Model path curve overlay polyline with Catmull-Rom + offset
    const curvePts = sampleModelPathCurvePolyline({
      closed: false,
      offset: [1, 2, -1],
      lineType: "curve",
      arrangeMode: "count",
      count: 6,
      spacing: 4,
      randomSpacing: 0,
      directionDeg: 0,
      randomScale: 0,
      pathScale: [1, 1, 1],
      waypoints: [
        [0, 0, 0],
        [5, 0, 4],
        [10, 0, 0],
      ],
    })
    assert.ok(curvePts.length > 10, "Catmull-Rom curve should densely subdivide segments")
    assert.deepEqual(curvePts[0], [1, 2, -1])
    assert.deepEqual(curvePts[curvePts.length - 1], [11, 2, -1])

    // 4. Runtime `由名称控制` through `boardHasTwinBindings` + `resolveSceneWithTwinDataBindings`
    const imported = applyImportedModelToScene({
      fileName: "pavilion.glb",
      assetUrl: "/api/project-assets/pavilion.glb",
      modelId: "m-root-name-ctrl",
      isTwinEditMode: true,
      currentScene: makeEditableScene(),
      manifest: makeSampleManifest(),
      makeId,
    })
    const rootNodeId = imported.modelNode.id
    const sceneWithControls: EditableScene = {
      ...imported.nextScene,
      nodes: (imported.nextScene.nodes ?? []).map((n) =>
        n.id === rootNodeId
          ? {
              ...n,
              props: {
                ...n.props,
                publicDataSourceId: "ds-parts",
                controlVisibleNameField: "part",
                controlVisibleValueField: "visible",
                controlColorNameField: "part",
                controlColorValueField: "color",
              },
            }
          : n,
      ),
    }
    assert.equal(boardHasTwinBindings(sceneWithControls), true)

    const resolved = resolveSceneWithTwinDataBindings(sceneWithControls, {
      dataSources: [
        {
          id: "ds-parts",
          name: "构件状态表",
          type: "json",
          endpoint: "",
          refreshSec: 0,
          sampleJson: "[]",
          updatedAt: "",
        },
      ],
      resolvedTablesBySourceId: new Map([
        [
          "ds-parts",
          [
            {
              id: "sheet-1",
              name: "Sheet1",
              columns: ["part", "visible", "color"],
              columnTypes: { part: "string", visible: "boolean", color: "string" },
              rows: [
                { part: "屋顶网格", visible: false, color: "#ef4444" },
                { part: "立柱_B", visible: true, color: "#22c55e" },
                { part: "未展开子网", visible: false, color: "#3b82f6" },
              ],
            },
          ],
        ],
      ]),
    })
    const resNodes = resolved.scene.nodes ?? []
    const resRoof = resNodes.find((n) => n.name === "屋顶网格")
    const resColB = resNodes.find((n) => n.name === "立柱_B")
    const resRoot = resNodes.find((n) => n.id === rootNodeId)
    assert.equal(resRoof?.visible, false)
    assert.equal(resRoof?.props?.albedoColorOverride, "#ef4444")
    assert.equal(resRoof?.props?.["vertex-color"], "#ef4444")
    assert.equal(resColB?.visible, true)
    assert.equal(resColB?.props?.albedoColorOverride, "#22c55e")
    assert.equal(resRoot?.props?.["visible-mesh-name"], "未展开子网")
    assert.equal(resRoot?.props?.["visible-mesh-value"], false)
    assert.equal(resRoot?.props?.["color-mesh-name"], "未展开子网")
    assert.equal(resRoot?.props?.["color-mesh-value"], "#3b82f6")

    // Direct helper check without data bindings wrapper
    const direct = applyAllSceneModelNameControls(sceneWithControls.nodes ?? [], [
      { part: "立柱_A", visible: false },
    ])
    assert.equal(direct.find((n) => n.name === "立柱_A")?.visible, false)
  })

  it("classifies all 3D catalog presets across the 6 official Model categories and resets 1:1 section/role defaults", () => {
    // 1. Exact 6 official categories in Figure 1 order
    assert.deepEqual(
      OFFICIAL_MODEL_CATEGORIES.map((c) => c.label),
      ["场景模型", "网格模型", "网格模型实例", "模型组", "库模型", "植被笔刷"],
    )
    assert.equal(Object.keys(MODEL_ROLE_DEFINITIONS).length, 13)
    assert.equal(MODEL_ROLE_DEFINITIONS.enclosure.title, "圈地")
    assert.equal(MODEL_ROLE_DEFINITIONS["enclosure-wall"].title, "围墙")

    // 2. Preset classification across catalog-spawnable official categories
    // (`mesh-instance` & `model-group` are created via context menu / GLB import in v4.7.14, not catalog cards)
    const counts = countPresetsByOfficialModelCategory(TWIN_3D_PRESETS)
    for (const catId of ["scene-model", "mesh", "library-model", "vegetation-brush"] as const) {
      const count = counts.get(catId) ?? 0
      assert.ok(count >= 1, `expected >= 1 preset for official category ${catId}, got ${count}`)
      const filtered = filterPresetsByOfficialModelCategory(TWIN_3D_PRESETS, catId)
      assert.equal(filtered.length, count)
    }

    // Whole-scene GLB presets must classify as `scene-model` (not `library-model`)
    for (const sceneId of SCENE_MODEL_PRESET_IDS) {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === sceneId)
      assert.ok(preset, `missing built-in scene model preset ${sceneId}`)
      assert.equal(classifyOfficialModelPreset(preset), "scene-model")
    }

    // 3D地图, 全景天空, 精灵图 must NOT be polluted into the 6 Model categories
    for (const nonModelSub of ["3D地图", "全景天空", "精灵图"]) {
      const sample = TWIN_3D_PRESETS.find((p) => p.subCategory === nonModelSub)
      assert.ok(sample, `expected sample for ${nonModelSub}`)
      assert.equal(classifyOfficialModelPreset(sample), null)
    }

    // 3. Context menu & default resets across roles
    const mutatedSceneModel = {
      id: "sm-1",
      name: "厂区主模型",
      kind: "gltfModel" as const,
      visible: false,
      nightOnly: true,
      selectable: false,
      position: [42, 18, -9] as [number, number, number],
      rotationDeg: [10, 45, 0] as [number, number, number],
      scale: [2, 2, 2] as [number, number, number],
      popup: { enabled: true, panelUid: "b-1", mode: "3D" as const },
      physics: { enabled: true, dynamic: true, mass: 12 },
      distanceCheck: { enabled: true, nearM: 0, farM: 200 },
      props: {
        kitPieceType: "gltf",
        modelUrl: "/api/project-assets/factory.glb",
        "show-children": false,
        "warmup-enabled": true,
        controlVisibleNameField: "part",
        "visible-mesh-name": "part",
        controlColorValueField: "color",
        "color-mesh-value": "color",
      },
    }
    assert.deepEqual(
      resolveModelContextMenuSpec(mutatedSceneModel).map((a) => a.label),
      ["替换模型文件", "恢复默认配置"],
    )

    const tfReset = resetModelNodeSectionDefaults(mutatedSceneModel, "transform")
    assert.deepEqual(tfReset.position, [0, 0, 0])
    assert.deepEqual(tfReset.rotationDeg, [0, 0, 0])
    assert.deepEqual(tfReset.scale, [1, 1, 1])
    assert.equal(tfReset.visible, false, "transform section reset must not touch basic visibility")

    const fullReset = resetModelNodeAllDefaults(mutatedSceneModel)
    assert.equal(fullReset.visible, true)
    assert.equal(fullReset.nightOnly, false)
    assert.equal(fullReset.selectable, false, "v4.7.14 scene-model pickable defaults OFF")
    assert.deepEqual(fullReset.position, [0, 0, 0])
    assert.equal(fullReset.popup, undefined)
    assert.equal(fullReset.physics, undefined)
    assert.equal(fullReset.distanceCheck, undefined)
    assert.equal(fullReset.props?.["show-children"], true)
    assert.equal(fullReset.props?.["warmup-enabled"], false)
    assert.equal(fullReset.props?.controlVisibleNameField, "")
    assert.equal(fullReset.props?.["visible-mesh-name"], "")
    assert.equal(
      fullReset.props?.modelUrl,
      "/api/project-assets/factory.glb",
      "reset must preserve asset URL",
    )
  })

  it("renders shared shadcn ModelContextMenuItems, ModelQuickActionsDropdown, and verifies v4.7.14 vegetation/material/reparent invariants", () => {
    // Top-level `植被` container mounts directly under `场景`, defaults `差异化` ON, and supports drag initialPoint
    let seq = 0
    const vegRes = ensureVegetationSpeciesBrush({
      scene: makeEditableScene(),
      preset: TWIN_3D_PRESETS.find((p) => p.name === "鸟瞰松")!,
      makeId: () => `v4714-${++seq}`,
      initialPoint: [4, 0.5, -2],
    })
    assert.equal(vegRes.containerNode.parentId, undefined)
    assert.equal(vegRes.containerNode.props?.folderRole, "vegetation")
    assert.equal(vegRes.brushNode.props?.["tree-differentiation"], true)
    assert.equal((vegRes.brushNode.props?.instances as unknown[])?.length, 1)

    // Vegetation path `pathNodeId` survives FlatBuffers DTCD encode/decode round-trip via `instancePathNodeIds`
    const vegWithPath = createModelPathChild({
      scene: vegRes.nextScene,
      parentId: vegRes.brushNode.id,
      initialWaypoints: [
        [0, 0, 0],
        [10, 0, 0],
      ],
      makeId: () => `vp-${++seq}`,
    })
    assert.ok(vegWithPath.pathNode)
    const { snapshot: encodedVeg } = encodeBoardStackWire({
      id: "board-veg-wire",
      name: "3D",
      scene: vegWithPath.nextScene,
    })
    const decodedVeg = decodeCanvasDocumentToBoard(encodedVeg)
    const decodedBrush = decodedVeg?.scene.nodes?.find((n) => n.id === vegRes.brushNode.id)
    const decodedInsts = (decodedBrush?.props?.instances ?? []) as Array<{ pathNodeId?: string }>
    assert.ok(
      decodedInsts.some((inst) => inst.pathNodeId === vegWithPath.pathNode?.id),
      "vegetation instance pathNodeId must persist across FlatBuffers save/reload",
    )

    // Internal library/vegetation materials stay hidden from `材质` tab
    assert.equal(
      isInternalHiddenMaterial({
        id: "m-lib",
        name: "库材质",
        kind: "pbr",
        props: { isLibraryInternalMaterial: true },
      }),
      true,
    )
    assert.equal(
      isInternalHiddenMaterial({
        id: "m-veg",
        name: "植被材质",
        kind: "pbr",
        props: { isVegetationInternalMaterial: true },
      }),
      true,
    )
    assert.equal(isTransientModelBrushPropPatch({ "brush-radius": 18, vegetationToolMode: "brush" }), true)
    assert.equal(isTransientModelBrushPropPatch({ instances: [] }), false)

    // Reparenting into `模型层` (`folderRole: "models"`) is permitted
    const modelsFolder = {
      id: "group-models",
      name: "模型层",
      kind: "transformGroup" as const,
      visible: true,
      props: { folderRole: "models" },
    }
    const childGroup = {
      id: "grp-sub",
      name: "新建模型组",
      kind: "transformGroup" as const,
      visible: true,
      props: { kitPieceType: "transform-node" },
    }
    assert.equal(canReparentTwinNode(childGroup, modelsFolder, [modelsFolder, childGroup]), true)

    const vegNode = {
      id: "veg-brush-1",
      name: "银杏笔刷",
      kind: "vegetationBrush" as const,
      visible: true,
      props: { kitPieceType: "tree-manager" },
    }
    const vegDef = resolveNodeModelRoleDefinition(vegNode)!
    assert.equal(vegDef.role, "vegetation-brush")
    assert.deepEqual(
      resolveModelContextMenuSpec(vegNode).map((a) => a.label),
      ["添加植被路径", "喷洒植被簇", "恢复默认配置"],
    )

    const ctxMenuHtml = renderToStaticMarkup(
      React.createElement(
        ContextMenu,
        null,
        React.createElement(ContextMenuTrigger, null, "节点"),
        React.createElement(
          ContextMenuContent,
          null,
          React.createElement(ModelContextMenuItems, {
            node: vegNode,
            handlers: {
              onCreateModelPath: () => {},
              onSprayVegetationCluster: () => {},
              onResetModelDefaults: () => {},
            },
          }),
        ),
      ),
    )
    assert.ok(ctxMenuHtml.includes("节点"))

    const meshNode = {
      id: "mesh-box-1",
      name: "独立网格",
      kind: "primitive" as const,
      visible: true,
      position: [1, 2, 3] as [number, number, number],
      rotationDeg: [0, 90, 0] as [number, number, number],
      scale: [1, 1, 1] as [number, number, number],
      props: { kitPieceType: "mesh" },
    }
    const meshDef = getModelRoleDefinition("mesh")
    const widgetsHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(
          "div",
          null,
          React.createElement(ModelInspectorHeaderCard, {
            node: meshNode,
            definition: meshDef,
            instanceCount: null,
            actionHandlers: {
              onCreateLinkedInstance: () => {},
              onResetModelDefaults: () => {},
            },
            onDelete: () => {},
          }),
          React.createElement(ModelQuickActionsDropdown, {
            node: meshNode,
            handlers: {
              onCreateLinkedInstance: () => {},
              onResetModelDefaults: () => {},
            },
          }),
          React.createElement(ModelMaterialHeaderBar, {
            definition: meshDef,
            currentMaterial: undefined,
            selectableMaterials: [],
            onAssignMaterial: () => {},
            onCloneIndependentMaterial: () => {},
          }),
          React.createElement(ModelTransformSection, {
            idPrefix: "mesh-box-1",
            open: true,
            onOpenChange: () => {},
            effPos: [1, 2, 3],
            effRot: [0, 90, 0],
            effScale: [1, 1, 1],
            scaleLocked: true,
            onToggleScaleLocked: () => {},
            onCommitPositionAxis: () => {},
            onCommitRotationAxis: () => {},
            onCommitScaleAxis: () => {},
            onResetPosition: () => {},
            onResetRotation: () => {},
            onResetScale: () => {},
            onResetAllTransform: () => {},
          }),
          React.createElement(ModelByNameDataControlCard, {
            open: true,
            controlVisibleNameField: "part",
            controlVisibleValueField: "show",
            controlColorNameField: "part",
            controlColorValueField: "tint",
            onPatchFields: () => {},
            onResetFields: () => {},
          }),
        ),
      ),
    )
    for (const label of [
      "网格模型(Mesh)",
      "模型默认配置菜单",
      "基于当前材质创建独立材质",
      "变换",
      "等比缩放锁定",
      "由名称控制",
      "控制显示-物体名称",
      "控制颜色-物体颜色",
    ]) {
      assert.ok(widgetsHtml.includes(label), `Shared widgets missing ${label}`)
    }
  })

  it("expands unexpanded built-in 场景模型 submeshes via WASM manifest and round-trips multi-row 由名称控制 lists in DTCD", () => {
    let seq = 0
    const makeId = () => `exp-${++seq}`
    const unexpandedRoot = {
      id: "builtin-city-1",
      name: "未来科技城_0620_004",
      kind: "gltfModel" as const,
      visible: true,
      position: [0, 0, 0] as [number, number, number],
      props: {
        kitPieceType: "gltf",
        modelUrl: "/kits/assets/city.glb",
        "show-children": true,
      },
    }
    assert.deepEqual(
      resolveModelContextMenuSpec(unexpandedRoot, { canExpandSubmeshes: true }).map((a) => a.label),
      ["替换模型文件", "解析子网格层级", "恢复默认配置"],
    )

    // Multi-row `由名称控制` on unexpanded GLTF produces native StrList / FloatList props
    // and survives DTCD FlatBuffers round-trip with zero JSON.
    const multiControlled = applyAllSceneModelNameControls(
      [
        {
          ...unexpandedRoot,
          props: {
            ...unexpandedRoot.props,
            controlVisibleNameField: "part",
            controlVisibleValueField: "show",
            controlColorNameField: "part",
            controlColorValueField: "tint",
          },
        },
      ],
      [
        { part: "楼栋_A", show: false, tint: "#ff3300" },
        { part: "楼栋_B", show: true, tint: "#00cc88" },
      ],
    )
    assert.deepEqual(multiControlled[0]?.props?.["visible-mesh-names"], ["楼栋_A", "楼栋_B"])
    assert.deepEqual(multiControlled[0]?.props?.["visible-mesh-values"], [0, 1])
    assert.deepEqual(multiControlled[0]?.props?.["color-mesh-names"], ["楼栋_A", "楼栋_B"])
    assert.deepEqual(multiControlled[0]?.props?.["color-mesh-values"], ["#ff3300", "#00cc88"])

    const { snapshot: wireBytes } = encodeBoardStackWire({
      id: "board-multi-byname",
      name: "多行由名称控制测试",
      scene: makeEditableScene({ nodes: multiControlled }),
    })
    const decodedBoard = decodeCanvasDocumentToBoard(wireBytes)
    const decodedRoot = decodedBoard?.scene.nodes?.find((n) => n.id === "builtin-city-1")
    assert.deepEqual(decodedRoot?.props?.["visible-mesh-names"], ["楼栋_A", "楼栋_B"])
    assert.deepEqual(decodedRoot?.props?.["visible-mesh-values"], [0, 1])
    assert.deepEqual(decodedRoot?.props?.["color-mesh-names"], ["楼栋_A", "楼栋_B"])
    assert.deepEqual(decodedRoot?.props?.["color-mesh-values"], ["#ff3300", "#00cc88"])

    // Resetting `data-by-name` clears both scalar and list keys
    const clearedRoot = resetModelNodeSectionDefaults(decodedRoot!, "data-by-name")
    assert.equal(clearedRoot.props?.["visible-mesh-names"], undefined)
    assert.equal(clearedRoot.props?.["color-mesh-names"], undefined)

    // Expanding WASM manifest under existing unexpanded `场景模型` root populates submeshes & `源网格组 [2]`
    const expandedRes = expandSceneModelSubmeshesWithManifest({
      scene: makeEditableScene({ nodes: [unexpandedRoot] }),
      rootNodeId: unexpandedRoot.id,
      manifest: makeSampleManifest(),
      makeId,
    })
    assert.ok(expandedRes.expandedCount >= 4)
    const expNodes = expandedRes.nextScene.nodes ?? []
    const srcGrp = expNodes.find((n) => resolveModelInspectorRole(n) === "source-mesh-group")
    assert.ok(srcGrp)
    assert.equal(countModelNodeInstances(srcGrp!, expNodes), 2)

    // Calling a second time is strictly idempotent
    const secondExpand = expandSceneModelSubmeshesWithManifest({
      scene: expandedRes.nextScene,
      rootNodeId: unexpandedRoot.id,
      manifest: makeSampleManifest(),
      makeId,
    })
    assert.equal(secondExpand.expandedCount, 0)
  })

  it("renders enhanced 模型路径 viewport toolbar controls (直线/曲线, 闭合, 偏移 X/Y/Z, 撤销点, 取消, 完成)", () => {
    const noop = () => {}
    let seq = 0
    const makeId = () => `mp-${++seq}`
    const lib = createLibraryModelFromPreset({
      scene: makeEditableScene(),
      preset: {
        id: "3d-lamp",
        name: "常规路灯",
        category: "3d",
        twinCategory: "model",
        subGroup: "模型库",
        subCategory: "道路交通",
        themes: ["dark"],
        description: "",
        defaultSize2D: [100, 100, 1],
        defaultSize3D: [1, 5, 1],
        defaultColor: [0.8, 0.8, 0.8],
        itemKind: "node",
        nodeKind: "gltfModel",
      },
      center: [0, 0, 0],
      size: [1, 5, 1],
      makeId,
      attachToModelsFolder: (ns, n) => ({ nodes: [...ns, n], attachedNode: n }),
    })
    const withPath = createModelPathChild({
      scene: lib.nextScene,
      parentId: lib.managerNode.id,
      initialWaypoints: [
        [0, 0, 0],
        [5, 2.5, 0],
        [10, 4.0, 5],
      ],
      makeId,
    })
    assert.ok(withPath.pathNode)
    const idlePathToolbarHtml = renderToStaticMarkup(
      React.createElement(TwinModelViewportToolbar, {
        scene: withPath.nextScene,
        selectedTwinTarget: { kind: "node", id: withPath.pathNode!.id },
        transformGizmoMode: "translate",
        onTransformGizmoModeChange: noop,
        toolMode: "none",
        onToolModeChange: noop,
        activeModelPathId: null,
        onCreateModelPath: noop,
        onStartEditModelPath: noop,
        onPatchModelNodeProps: noop,
        onFinishModelPath: noop,
      }),
    )
    assert.ok(idlePathToolbarHtml.includes('aria-label="编辑模型路径"'))
    assert.equal(idlePathToolbarHtml.includes("模型路径绘制控制"), false)

    const toolbarHtml = renderToStaticMarkup(
      React.createElement(TwinModelViewportToolbar, {
        scene: withPath.nextScene,
        selectedTwinTarget: { kind: "node", id: withPath.pathNode!.id },
        transformGizmoMode: "translate",
        onTransformGizmoModeChange: noop,
        toolMode: "none",
        onToolModeChange: noop,
        activeModelPathId: withPath.pathNode!.id,
        onCreateModelPath: noop,
        onPatchModelNodeProps: noop,
        onFinishModelPath: noop,
      }),
    )
    for (const expected of [
      "模型路径绘制控制",
      "模型路径 (3 点)",
      "直线",
      "曲线",
      "闭合模型路径",
      "模型路径偏移 X",
      "模型路径偏移 Y",
      "模型路径偏移 Z",
      "撤销点",
      "取消",
      "完成",
    ]) {
      assert.ok(toolbarHtml.includes(expected), `path toolbar missing ${expected}`)
    }
  })

  it("drops stale GLTF animation child when replacing with static GLB and conforms vegetation scatter to terrain height", () => {
    let seq = 0
    const makeId = () => `r-${++seq}`
    const animatedImport = applyImportedModelToScene({
      fileName: "animated_pavilion.glb",
      assetUrl: "/api/project-assets/animated_pavilion.glb",
      modelId: "m-anim",
      isTwinEditMode: true,
      currentScene: makeEditableScene(),
      manifest: makeSampleManifest(),
      makeId,
    })
    assert.ok(
      animatedImport.nextScene.nodes?.some(
        (n) => n.parentId === animatedImport.modelNode.id && n.props?.kitPieceType === "animation",
      ),
      "animated GLB should mount GLTF 剪辑动画 child",
    )

    const staticManifest = { ...makeSampleManifest(), animationClips: [] }
    const replacedStatic = replaceSceneModelPreservingChildOverrides({
      scene: animatedImport.nextScene,
      rootNodeId: animatedImport.modelNode.id,
      fileName: "static_pavilion.glb",
      assetUrl: "/api/project-assets/static_pavilion.glb",
      manifest: staticManifest,
      makeId,
    })
    assert.equal(
      replacedStatic.nextScene.nodes?.some(
        (n) => n.parentId === animatedImport.modelNode.id && n.props?.kitPieceType === "animation",
      ),
      false,
      "replacing an animated GLB with a static GLB must drop stale animation child",
    )

    // Vegetation brush scatter conforms each scattered tree to sampleGroundY(x, z)
    const vegPreset = TWIN_3D_PRESETS.find((p) => p.subCategory === "植被")!
    const createdVeg = ensureVegetationSpeciesBrush({
      scene: makeEditableScene(),
      preset: vegPreset,
      makeId,
      attachContainerToModelsFolder: (nodes, c) => ({ nodes: [...nodes, c], attachedNode: c }),
    })
    const sloped = applyVegetationStrokeAction({
      scene: createdVeg.nextScene,
      brushNodeId: createdVeg.brushNode.id,
      strokePoints: [[10, 5, 10]],
      overrideMode: "brush",
      sampleGroundY: (x, z) => Number((0.25 * x + 0.1 * z).toFixed(2)),
    })
    const brushAfter = sloped.nodes?.find((n) => n.id === createdVeg.brushNode.id)
    const instances = (brushAfter?.props?.instances ?? []) as Array<{
      position: [number, number, number]
    }>
    assert.ok(instances.length >= 2)
    for (const inst of instances) {
      const expectedY = Number((0.25 * inst.position[0] + 0.1 * inst.position[2]).toFixed(2))
      assert.ok(
        Math.abs(inst.position[1] - expectedY) < 0.02,
        `tree at (${inst.position[0]}, ${inst.position[2]}) should conform to terrain Y=${expectedY}, got ${inst.position[1]}`,
      )
    }
  })

  it("propagates switch-state actionPayload to targetStateId and persists 3D node state overrides across scene updates", () => {
    const converted = twinInteractionRuleToLayerRule(
      {
        id: "r-sw",
        enabled: true,
        trigger: "custom-event",
        eventName: "cmd-alert",
        action: "switch-state",
        target: "slot-3d::node-box",
        actionPayload: "alert",
        delayMs: 0,
      },
      "slot-3d",
    )
    assert.equal(converted.targetStateId, "alert")
    assert.equal(converted.target, "slot-3d::node-box")

    const boardScene = {
      view: "board" as const,
      cuboids: [
        {
          id: "slot-3d",
          name: "3D Slot",
          category: "3d" as const,
          center: [0, 0, 0] as [number, number, number],
          size: [16, 1, 9] as [number, number, number],
          color: [0.2, 0.4, 0.8] as [number, number, number],
          twinScene: makeEditableScene({
            nodes: [
              {
                id: "node-box",
                name: "Box",
                kind: "primitive",
                visible: true,
                selectable: true,
                opacity: 1,
                props: {
                  shape: "box",
                  "state:alert:color": "#ef4444",
                  "state:alert:opacity": 0.9,
                },
              },
            ],
          }),
        },
      ],
    }
    const applied = applyTwinNodeStateOverridesToScene(boardScene, {
      "slot-3d::node-box": "alert",
    })
    const nodeAfter = applied.cuboids?.[0]?.twinScene?.nodes?.[0]
    assert.equal(nodeAfter?.props?.activeState, "alert")
    assert.equal(nodeAfter?.props?.color, "#ef4444")
    assert.equal(nodeAfter?.opacity, 0.9)
  })

  it("cascades multi-level ancestor 由名称控制 overrides with nearest-first specificity and forwards group targets to unexpanded GLB roots", () => {
    const nodes: TwinSceneNode[] = [
      {
        id: "campus-root",
        name: "园区场景模型",
        kind: "gltfModel",
        visible: true,
        selectable: true,
        props: {
          gltfUrl: "/kits/modellib/glb/buildings/highrise-a.glb",
          publicDataSourceId: "ds-campus",
          controlVisibleNameField: "part",
          controlVisibleValueField: "show",
          controlColorNameField: "part",
          controlColorValueField: "tint",
        },
      },
      {
        id: "grp-bld-a",
        name: "Building_A",
        kind: "transformGroup",
        parentId: "campus-root",
        visible: true,
        selectable: true,
        props: { gltfRootId: "campus-root" },
      },
      {
        id: "grp-floor-2",
        name: "Floor_2",
        kind: "transformGroup",
        parentId: "grp-bld-a",
        visible: true,
        selectable: true,
        props: { gltfRootId: "campus-root" },
      },
      {
        id: "leaf-floor-2-glass",
        name: "Glass_Wall",
        kind: "primitive",
        parentId: "grp-floor-2",
        visible: true,
        selectable: true,
        props: { gltfRootId: "campus-root", isGltfSubMesh: true, gltfMeshName: "Glass_Wall" },
      },
      {
        id: "leaf-floor-1-wall",
        name: "Floor_1_Wall",
        kind: "primitive",
        parentId: "grp-bld-a",
        visible: true,
        selectable: true,
        props: { gltfRootId: "campus-root", isGltfSubMesh: true, gltfMeshName: "Floor_1_Wall" },
      },
    ]

    const rows = [
      { part: "Building_A", show: false, tint: "#ef4444" },
      { part: "Floor_2", show: true, tint: "#22c55e" },
    ]
    const cascaded = applyAllSceneModelNameControls(nodes, (id) => (id === "ds-campus" ? rows : []))
    const byId = new Map(cascaded.map((n) => [n.id, n]))

    // Deep leaf under `Floor_2 -> Building_A` inherits nearer `Floor_2` (visible=true, #22c55e)
    assert.equal(byId.get("leaf-floor-2-glass")?.visible, true)
    assert.equal(byId.get("leaf-floor-2-glass")?.props?.albedoColorOverride, "#22c55e")

    // Sibling leaf directly under `Building_A` inherits `Building_A` (visible=false, #ef4444)
    assert.equal(byId.get("leaf-floor-1-wall")?.visible, false)
    assert.equal(byId.get("leaf-floor-1-wall")?.props?.albedoColorOverride, "#ef4444")

    // Ancestor group names are ALSO forwarded onto root `visible-mesh-names` / `color-mesh-names`
    // so unexpanded Bevy glTF subtrees cascade identically.
    assert.deepEqual(byId.get("campus-root")?.props?.["visible-mesh-names"], [
      "Building_A",
      "Floor_2",
    ])
    assert.deepEqual(byId.get("campus-root")?.props?.["visible-mesh-values"], [0, 1])
    assert.deepEqual(byId.get("campus-root")?.props?.["color-mesh-names"], [
      "Building_A",
      "Floor_2",
    ])
    assert.deepEqual(byId.get("campus-root")?.props?.["color-mesh-values"], [
      "#ef4444",
      "#22c55e",
    ])

    // When visible rows clear out (leaving color-only rows), stale `visible-mesh-*` keys are stripped!
    const colorOnly = applyAllSceneModelNameControls(cascaded, (id) =>
      id === "ds-campus" ? [{ part: "Building_A", tint: "#3b82f6" }] : [],
    )
    const colorOnlyRoot = colorOnly.find((n) => n.id === "campus-root")
    assert.equal(colorOnlyRoot?.props?.["visible-mesh-name"], undefined)
    assert.equal(colorOnlyRoot?.props?.["visible-mesh-names"], undefined)
    assert.deepEqual(colorOnlyRoot?.props?.["color-mesh-names"], ["Building_A"])

    // When all rows become empty `[]`, ALL forwarded `visible-mesh-*` / `color-mesh-*` root props strip cleanly!
    const emptied = applyAllSceneModelNameControls(colorOnly, () => [])
    const emptiedRoot = emptied.find((n) => n.id === "campus-root")
    assert.equal(emptiedRoot?.props?.["visible-mesh-name"], undefined)
    assert.equal(emptiedRoot?.props?.["visible-mesh-names"], undefined)
    assert.equal(emptiedRoot?.props?.["color-mesh-name"], undefined)
    assert.equal(emptiedRoot?.props?.["color-mesh-names"], undefined)
  })

  it("projects steep (>75°) cliff brush footprints along outward surface normals and lifts cliff-lip chord midpoints", () => {
    const denseCircle = buildBrushFootprintWorldPoints([0, 0, 0], 10, "circle", {
      circleSegments: 72,
    })
    const denseSquare = buildBrushFootprintWorldPoints([0, 0, 0], 10, "square", {
      squareEdgeSubdivisions: 16,
    })
    assert.equal(denseCircle.length, 72)
    assert.equal(denseSquare.length, 64)

    // Construct a 3-vertex closed loop straddling an 83° cliff lip at x = 0 (plateau y = 40 -> cliff drop to y = 10):
    const triangleLoop: [number, number, number][] = [
      [-2, 0, 0], // plateau top (y = 40)
      [2, 0, 0], // down 83° cliff face (y = 10, outward normal ~(0.992, 0.124, 0))
      [-2, 0, 4], // plateau top (y = 40)
    ]
    const mids = buildClosedLoopMidpoints(triangleLoop)
    assert.equal(mids.length, 3)
    assert.deepEqual(mids[0], [0, 0, 0])

    const bias = 0.25
    const nx = 8 / Math.sqrt(65)
    const ny = 1 / Math.sqrt(65)
    const samples = new Float32Array([
      // 3 base vertices [px, py, pz, groundY]:
      -2, 40 + bias, 0, 40,
      2 + nx * bias, 10 + ny * bias, 0, 10,
      -2, 40 + bias, 4, 40,
      // 3 edge midpoints — midpoint 0 sits right on the cliff lip (x = 0, groundY = 40)!
      0 + nx * 0.5 * bias, 40 + bias, 0, 40,
      0 + nx * 0.5 * bias, 40 + bias, 2, 40,
      -2, 40 + bias, 2, 40,
    ])
    const projected = projectBrushPointsWithNormalBias({
      points: triangleLoop,
      surfaceSamples: samples,
      pairOffset: 0,
      normalBias: bias,
      closedLoop: true,
      midpointPairOffset: 3,
    })

    // Cliff face vertex shifted outward in +X by ~0.248m rather than only +Y
    const cliffVertex = projected.find((p) => p[0] > 2.2)
    assert.ok(cliffVertex, "83° cliff vertex must offset outward along surface normal +X")
    // Both cliff-straddling chords (edges 0 and 1, chordMidY ≈ 25m vs cliff lip 40.25m) inserted ridge-crest midpoints!
    assert.equal(projected.length, 5)
    assert.ok(projected[1]![1] > 40.2, "inserted cliff-lip midpoint must clear y=40m ridge crest")

    // Verify unsampled convex 83° cliff-lip Minkowski miter protection (`x = -4.0, y = 32.0`)
    // when plateau vertex (`x = -4.2, y = 32.0`) and midpoint (`x = -3.9, y = 31.2`) straddle the lip,
    // while concave valley toe (`x = -0.2 -> x = +0.1, y = 0`) does NOT insert a spurious outward bevel!
    const lipBias = 0.22
    const unsampledLipLoop: [number, number, number][] = [
      [-4.2, 0, 0], // plateau top (y = 32)
      [-3.6, 0, 0], // upper 83° cliff (y = 28.8)
      [-0.2, 0, 1], // lower 83° cliff near valley toe (y = 1.6)
      [0.2, 0, 1], // flat valley floor (y = 0)
    ]
    const unsampledLipSamples = new Float32Array([
      // 4 base vertices:
      -4.2, 32 + lipBias, 0, 32,
      -3.6 + nx * lipBias, 28.8 + ny * lipBias, 0, 28.8,
      -0.2 + nx * lipBias, 1.6 + ny * lipBias, 1, 1.6,
      0.2, 0 + lipBias, 1, 0,
      // 4 midpoints:
      // mid 0 at x = -3.9 (0.1m past the x=-4.0 lip -> already dropped 0.8m to y=31.2!):
      -3.9 + nx * lipBias, 31.2 + ny * lipBias, 0, 31.2,
      // mid 1 at x = -1.9 (mid-cliff y = 15.2):
      -1.9 + nx * lipBias, 15.2 + ny * lipBias, 0.5, 15.2,
      // mid 2 at x = 0.0 (concave valley toe y = 0.0):
      0.0, 0 + lipBias, 1, 0,
      // mid 3 at x = -2.0 (mid-cliff y = 16.0):
      -2.0 + nx * lipBias, 16.0 + ny * lipBias, 0.5, 16.0,
    ])
    const mitered = projectBrushPointsWithNormalBias({
      points: unsampledLipLoop,
      surfaceSamples: unsampledLipSamples,
      pairOffset: 0,
      normalBias: lipBias,
      closedLoop: true,
      midpointPairOffset: 4,
    })
    // Evaluate Y at x = -4.0 along the polyline from `mitered[0]` (`x = -4.2`) to `mitered[1]`:
    const p0 = mitered[0]!
    const p1 = mitered[1]!
    assert.ok(p1[0] > -4.0 && p1[0] < -3.7, `expected Minkowski miter vertex near cliff lip, got ${JSON.stringify(p1)}`)
    const tAtLip = (-4.0 - p0[0]) / (p1[0] - p0[0])
    const yAtLip = p0[1] + tAtLip * (p1[1] - p0[1])
    assert.ok(
      yAtLip >= 32.18,
      `chord across 83° cliff lip x=-4.0 must clear y=32.0m (got yAtLip=${yAtLip})`,
    )
  })

  it("renders ShanHaiBi v4.7.14 AI生成模型 600px dialog, validates reference images, and synthesizes valid binary .glb for 纹理模型 / 低面模型 / 白模", () => {
    const html = renderToStaticMarkup(
      React.createElement(AIModelGenerateDialogBody, {
        open: true,
        onOpenChange: () => {},
        onGenerate: async () => null,
      }),
    )
    for (const expected of [
      "<form",
      'step="any"',
      'type="submit"',
      "上传图片",
      "（仅支持上传一张）",
      "点击上传",
      "或拖拽图片到此区域",
      "- 支持上传png/jpg/jpeg/webp格式，大小不超过6M",
      "- 建议背景简单（尽量纯色），不包含文字，单主体，主体不要过小",
      "模型名称",
      "模型面数",
      "100000",
      "面",
      "生成类型",
      "纹理模型",
      "积分余额: 100",
      "取消",
      "生成",
    ]) {
      assert.ok(html.includes(expected), `AIModelGenerateDialogBody missing label: ${expected}`)
    }
    assert.match(html, /novalidate/i, "AIModelGenerateDialogBody must use <form noValidate>")

    const geoHtml = renderToStaticMarkup(
      React.createElement(GeoJsonImportDialogBody, {
        open: true,
        onOpenChange: () => {},
        onImport: async () => null,
      }),
    )
    for (const expected of [
      "<form",
      'step="any"',
      'type="submit"',
      "高度",
      "500",
      "选择需要导入的GeoJson",
      "拖拽或点击上传文件",
      "导入",
    ]) {
      assert.ok(geoHtml.includes(expected), `GeoJsonImportDialogBody missing label: ${expected}`)
    }
    assert.match(geoHtml, /novalidate/i, "GeoJsonImportDialogBody must use <form noValidate>")

    assert.equal(validateAiModelReferenceImage(null), "请先选择参考图片")
    assert.equal(
      validateAiModelReferenceImage({ name: "bad.gif", size: 1024, type: "image/gif" }),
      "仅支持上传png/jpg/jpeg/webp格式图片",
    )
    assert.equal(
      validateAiModelReferenceImage({
        name: "huge.png",
        size: 7 * 1024 * 1024,
        type: "image/png",
      }),
      "图片大小不能超过6M",
    )
    assert.equal(
      validateAiModelReferenceImage({ name: "cat.webp", size: 4096, type: "image/webp" }),
      null,
    )

    // Minimal 1x1 PNG signature bytes
    const samplePng = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ])
    for (const kind of ["textured", "lowpoly", "clay"] as const) {
      const out = synthesizeAiModelGlb({
        modelName: `AI测试_${kind}`,
        targetFaces: kind === "lowpoly" ? 6000 : 100000,
        generationKind: kind,
        imageBytes: samplePng,
        imageMimeType: "image/png",
      })
      assert.equal(out.format, "glb")
      assert.equal(out.mimeType, "model/gltf-binary")
      assert.match(out.filename, /^[\x20-\x7e]+\.glb$/, "GLB upload filename must be strict ASCII for HTTP Headers")
      assert.ok(out.bytes.byteLength > 200)
      const dv = new DataView(out.bytes.buffer, out.bytes.byteOffset, out.bytes.byteLength)
      assert.equal(dv.getUint32(0, true), 0x46546c67, "GLB magic must be glTF")
      assert.equal(dv.getUint32(4, true), 2, "GLB version must be 2")
      assert.equal(dv.getUint32(8, true), out.bytes.byteLength, "GLB totalLength must match bytes")
      const jsonLen = dv.getUint32(12, true)
      assert.equal(dv.getUint32(16, true), 0x4e4f534a, "Chunk 0 must be JSON")
      const jsonText = new TextDecoder().decode(out.bytes.subarray(20, 20 + jsonLen))
      const parsedGltf = JSON.parse(jsonText) as {
        images?: unknown[]
        textures?: unknown[]
        materials: Array<{ name: string; pbrMetallicRoughness: { baseColorFactor: number[] } }>
      }
      if (kind === "textured") {
        assert.equal(parsedGltf.images?.length, 1, "纹理模型 must embed reference image")
        assert.equal(parsedGltf.textures?.length, 1)
      } else {
        assert.equal(parsedGltf.images, undefined)
      }
      if (kind === "clay") {
        assert.equal(out.manifest.materials[0]?.baseColorHex, "#e5e7eb")
      }
      // Base pedestal rests cleanly on y = 0 (`originAtBase`)
      assert.ok(Math.abs(out.manifest.boundsMin[1]) < 1e-4)
      assert.ok(out.manifest.boundsMax[1] >= 1.9)
    }

    assert.equal(typeof GeoJsonImportDialog, "function")
    assert.equal(normalizeGeoJsonExtrudeHeight(0.01), 0.005)
    assert.ok(
      normalizeGeoJsonExtrudeHeight(49) < normalizeGeoJsonExtrudeHeight(50),
      "GeoJson height scaling must be strictly monotonic across 49 -> 50 with zero discontinuity cliff",
    )
    assert.ok(
      Math.abs(normalizeGeoJsonExtrudeHeight(49) - (49 / 500) * 0.092) < 1e-9 &&
        Math.abs(normalizeGeoJsonExtrudeHeight(50) - (50 / 500) * 0.092) < 1e-9 &&
        Math.abs(normalizeGeoJsonExtrudeHeight(500) - 0.092) < 1e-9,
    )
    assert.ok(
      normalizeGeoJsonExtrudeHeight(500) < normalizeGeoJsonExtrudeHeight(1250.5) &&
        normalizeGeoJsonExtrudeHeight(1250.5) < normalizeGeoJsonExtrudeHeight(99999) &&
        normalizeGeoJsonExtrudeHeight(99999) <= 50,
    )

    // Verify 曲线面片 (`curvedPatch`) draw bar inputs (`#river-point-width` + `#surface-authoring-offset-x/y/z`)
    // use string-draft decimal inputs with `step="any"` (zero `step={0.5}` native validation trap).
    const cpDrawBarHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinSurfaceViewportToolbar, {
          scene: makeEditableScene({
            nodes: [
              {
                id: "node-cp-ssr",
                name: "曲线面片",
                kind: "primitive",
                visible: true,
                props: { shape: "curvedPatch", kitPieceType: "mesh" },
              },
            ],
          }),
          selectedTwinTarget: { kind: "node", id: "node-cp-ssr" },
          surfaceAuthoring: {
            layerId: "layer-cp-ssr",
            nodeId: "node-cp-ssr",
            waterKind: "curvedPatch",
            minPoints: 2,
            draftPoints: [
              [0, 0, 0],
              [6, 0, 4],
            ],
            draftWidths: [3, 5.5],
            offset: [0, 2.5, 0],
            centerMode: "world",
            riverToolMode: "scaling",
            selectedPointIndex: 1,
          },
        }),
      ),
    )
    assert.ok(cpDrawBarHtml.includes('id="river-point-width"'))
    assert.ok(cpDrawBarHtml.includes('id="surface-authoring-offset-y"'))
    assert.equal(
      cpDrawBarHtml.includes('step="0.5"'),
      false,
      "CurvedPatch / ParametricLine draw bar must use step=\"any\" rather than step=\"0.5\"",
    )
    assert.ok(cpDrawBarHtml.includes('step="any"'))
  })
})
