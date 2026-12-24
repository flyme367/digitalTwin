import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, it } from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  ComponentRail,
  resolveEffectiveTwin3DSubCategory,
} from "@/components/ComponentRail"
import { ModelImportDialogBody } from "@/components/ModelImportDialog"
import { applyImportedModelToScene } from "@/components/SceneEditor"
import { TwinModelViewportToolbar } from "@/components/TwinModelViewportToolbar"
import { TooltipProvider } from "@/components/ui/tooltip"
import type { EditableScene, Twin3DPreset } from "@/lib/editorTypes"
import {
  addLibraryModelPieceAt,
  build3dCrosshairScreenLines,
  buildModelFootprintWorldPoints,
  classify3dDoubleClickAction,
  createLibraryModelFromPreset,
  DEFAULT_LIBRARY_PLACEMENT_OPTIONS,
  isDefaultGroundTargetId,
  normalizePlacementYawDeg,
  removeLastLibraryModelPiece,
  resolveNextLibraryPlacementTransform,
  resolveTwin3dDeleteSelection,
  shouldGuardDuplicatePresetAdd,
  snapWorldPositionToGrid,
} from "@/lib/twinModelAuthoring"
import {
  createDefaultTwinCamera,
  createDefaultTwinSceneSettings,
  createDefaultTwinSkySettings,
} from "@/lib/twinSceneTypes"

const here = path.dirname(fileURLToPath(import.meta.url))
const editorRoot = path.resolve(here, "../..")
const noop = () => {}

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

function makeSampleLibraryPreset(): Twin3DPreset {
  return {
    id: "3d-test-lamp",
    name: "测试路灯",
    category: "3d",
    twinCategory: "model",
    subGroup: "模型库",
    subCategory: "交通设施",
    themes: ["dark", "light", "asset"],
    description: "路灯测试预设",
    defaultSize2D: [100, 100, 1],
    defaultSize3D: [2, 6, 4],
    defaultColor: [0.8, 0.8, 0.8],
    itemKind: "node",
    nodeKind: "gltfModel",
    nodeProps: {
      originAtBase: false,
    },
  }
}

describe("Editor Model Adding UI & Interaction Enhancements", () => {
  it("normalizes yaw angles, snaps XZ grid positions, and computes placement transforms deterministically", () => {
    assert.equal(normalizePlacementYawDeg(0), 0)
    assert.equal(normalizePlacementYawDeg(-45), 315)
    assert.equal(normalizePlacementYawDeg(405.26), 45.3)
    assert.equal(normalizePlacementYawDeg(Number.NaN), 0)

    assert.deepEqual(snapWorldPositionToGrid([3.42, 1.25, -4.78], 1), [3, 1.25, -5])
    assert.deepEqual(snapWorldPositionToGrid([3.42, 0, -4.78], 0.5), [3.5, 0, -5])

    const snapped = resolveNextLibraryPlacementTransform({
      worldPos: [2.4, 1.0, -3.7],
      defaultSize: [2, 4, 2],
      originAtBase: false,
      options: {
        rotationDeg: -90,
        randomRotation: false,
        scale: 1.5,
        gridSnap: true,
        snapStep: 1,
      },
    })
    assert.deepEqual(snapped.position, [2, 3, -4])
    assert.deepEqual(snapped.rotationDeg, [0, 270, 0])
    assert.deepEqual(snapped.scale, [1.5, 1.5, 1.5])

    const originBaseRandom = resolveNextLibraryPlacementTransform({
      worldPos: [5.12, 2.5, 8.88],
      defaultSize: [2, 4, 2],
      originAtBase: true,
      options: {
        ...DEFAULT_LIBRARY_PLACEMENT_OPTIONS,
        randomRotation: true,
      },
      randomSeed: 0.25,
    })
    assert.deepEqual(originBaseRandom.position, [5.12, 2.5, 8.88])
    assert.deepEqual(originBaseRandom.rotationDeg, [0, 90, 0])
    assert.deepEqual(originBaseRandom.scale, [1, 1, 1])
  })

  it("builds a 16-point rotated ground footprint perimeter and +Z forward orientation arrow", () => {
    const fp0 = buildModelFootprintWorldPoints({
      center: [10, 0, -4],
      size: [4, 2, 2],
      rotationDeg: 0,
      scale: 1,
    })
    assert.equal(fp0.corners.length, 16)
    assert.deepEqual(fp0.corners[0], [8, 0.06, -5])
    assert.deepEqual(fp0.forwardBase, [10, 0.06, -4])
    assert.deepEqual(fp0.forwardTip, [10, 0.06, -2.4])

    const fp90 = buildModelFootprintWorldPoints({
      center: [10, 0, -4],
      size: [4, 2, 2],
      rotationDeg: 90,
      scale: 2,
    })
    assert.equal(fp90.corners.length, 16)
    assert.ok(Math.abs(fp90.forwardTip[0] - 12.6) < 0.01)
    assert.ok(Math.abs(fp90.forwardTip[2] - -4) < 0.01)
  })

  it("removes only the last library model piece (and descendants/layer) on undo", () => {
    let seq = 0
    const makeId = () => `id-${++seq}`
    const created = createLibraryModelFromPreset({
      scene: makeEditableScene(),
      preset: makeSampleLibraryPreset(),
      center: [0, 3, 0],
      size: [2, 6, 4],
      makeId,
      attachToModelsFolder: (ns, n) => ({ nodes: [...ns, n], attachedNode: n }),
    })
    const afterSecond = addLibraryModelPieceAt({
      scene: created.nextScene,
      managerId: created.managerNode.id,
      position: [10, 3, 0],
      rotationDeg: [0, 90, 0],
      scale: [1.5, 1.5, 1.5],
      makeId,
    })
    assert.equal(afterSecond.nextScene.cuboids.length, 2)
    assert.deepEqual(afterSecond.pieceLayer?.size, [3, 9, 6])
    assert.equal(afterSecond.pieceLayer?.rotation, 90)

    const undone = removeLastLibraryModelPiece(afterSecond.nextScene, created.managerNode.id)
    assert.equal(undone.removedName, afterSecond.pieceNode?.name)
    assert.equal(undone.nextScene.cuboids.length, 1)
    assert.equal(undone.nextScene.cuboids[0]?.id, created.pieceLayer.id)

    const undoneAgain = removeLastLibraryModelPiece(undone.nextScene, created.managerNode.id)
    assert.equal(undoneAgain.removedName, created.pieceNode.name)
    assert.equal(undoneAgain.nextScene.cuboids.length, 0)

    const emptyUndo = removeLastLibraryModelPiece(undoneAgain.nextScene, created.managerNode.id)
    assert.equal(emptyUndo.removedName, null)
  })

  it("switches 3D search scope to 全部 across 模型 subcategories", () => {
    assert.equal(
      resolveEffectiveTwin3DSubCategory({
        is3DMode: true,
        activeCategory: "model",
        subCategory: "建筑物",
        normalizedQuery: "路灯",
      }),
      "全部",
    )
    assert.equal(
      resolveEffectiveTwin3DSubCategory({
        is3DMode: true,
        activeCategory: "model",
        subCategory: "建筑物",
        normalizedQuery: "",
      }),
      "建筑物",
    )
  })

  it("honors customName and placeAtOrigin when importing a model via applyImportedModelToScene", () => {
    let seq = 0
    const res = applyImportedModelToScene({
      fileName: "raw_mesh_01.glb",
      assetUrl: "/api/project-assets/raw_mesh_01.glb",
      modelId: "imp-custom-1",
      isTwinEditMode: true,
      currentScene: makeEditableScene(),
      customName: "主厂房大楼",
      placeAtOrigin: true,
      makeId: () => `m-${++seq}`,
    })
    assert.equal(res.modelNode.name, "主厂房大楼")
    assert.equal(res.modelLayer.name, "主厂房大楼")
    assert.deepEqual(res.modelNode.position, [0, 0, 0])
    assert.deepEqual(res.modelLayer.center, [0, 0, 0])
  })

  it("renders upgraded TwinModelViewportToolbar, ModelImportDialogBody, and clean ComponentRail (without Figure 2 quick bar)", () => {
    let seq = 0
    const created = createLibraryModelFromPreset({
      scene: makeEditableScene(),
      preset: makeSampleLibraryPreset(),
      center: [0, 3, 0],
      size: [2, 6, 4],
      makeId: () => `tb-${++seq}`,
      attachToModelsFolder: (ns, n) => ({ nodes: [...ns, n], attachedNode: n }),
    })

    const toolbarHtml = renderToStaticMarkup(
      React.createElement(TwinModelViewportToolbar, {
        scene: created.nextScene,
        selectedTwinTarget: { kind: "node", id: created.managerNode.id },
        transformGizmoMode: "translate",
        onTransformGizmoModeChange: noop,
        toolMode: "library-add",
        onToolModeChange: noop,
        activeModelPathId: null,
        onCreateModelPath: noop,
        onPatchModelNodeProps: noop,
        onFinishModelPath: noop,
        libraryPlacementOptions: {
          rotationDeg: 45,
          randomRotation: false,
          scale: 1.5,
          gridSnap: true,
          snapStep: 1,
        },
        onLibraryPlacementOptionsChange: noop,
        onUndoLastLibraryPiece: noop,
      }),
    )
    for (const expected of [
      "测试路灯",
      "1 实例",
      "逆时针旋转90度",
      "放置旋转角度",
      "顺时针旋转90度",
      "放置随机旋转",
      "放置缩放倍率",
      "网格吸附",
      "吸附 1m",
      "撤销上一放置",
      "完成 (Esc)",
      'step="any"',
    ]) {
      assert.ok(toolbarHtml.includes(expected), `TwinModelViewportToolbar missing ${expected}`)
    }

    const importBodyHtml = renderToStaticMarkup(
      React.createElement(ModelImportDialogBody, {
        open: true,
        onOpenChange: noop,
        onImport: async () => null,
      }),
    )
    for (const expected of [
      "model-import-quality-presets",
      "极速轻量",
      "标准均衡",
      "无损原貌",
      "GLB",
      "GLTF",
      "FBX",
      "高斯泼溅",
      "OBJ",
      "点云",
      "STL",
      "GLBX/GLTFX",
      "RVT",
      "点击选择或拖拽模型文件到此区域",
      "noValidate",
    ]) {
      assert.ok(importBodyHtml.includes(expected), `ModelImportDialogBody missing ${expected}`)
    }

    const railHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ComponentRail, {
          mode: "3d",
          onAddPreset: noop,
          onImportModel: noop,
          onImportModelFiles: noop,
        }),
      ),
    )
    assert.ok(railHtml.includes("三维模型分类"))
    assert.equal(railHtml.includes("官方模型类型划分"), false, "Figure 2 quick bar must stay removed")
    assert.equal(railHtml.includes("recent-models-bar"), false, "non-official recent bar must stay removed")
  })

  it("includes viewport placement/drop overlays, clean rail status bar, and stuck-tool guard in sources", () => {
    const viewportSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    for (const token of [
      "model-placement-preview",
      "model-placement-hud",
      "model-drag-drop-preview",
      "model-file-drop-overlay",
    ]) {
      assert.ok(viewportSrc.includes(token), `EditorViewport missing ${token}`)
    }

    const railSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/ComponentRail.tsx"),
      "utf8",
    )
    assert.ok(railSrc.includes("twin3d-catalog-status-bar"), "ComponentRail missing status bar")
    assert.equal(railSrc.includes("ModelCatalogQuickBar"), false, "ModelCatalogQuickBar must stay removed")
    assert.equal(railSrc.includes("recent-models-bar"), false, "recent-models-bar must stay removed")
    assert.equal(railSrc.includes("model-rail-dropzone"), false, "model-rail-dropzone must stay removed")

    const sceneEditorSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(sceneEditorSrc.includes("activeLibraryManagerNode"))
    assert.ok(sceneEditorSrc.includes("removeLastLibraryModelPiece"))
  })

  it("deduplicates rapid double-click model adds and keeps library add out of stray continuous mode by default", () => {
    assert.equal(shouldGuardDuplicatePresetAdd(null, "3d-test-lamp", 1000), false)
    assert.equal(
      shouldGuardDuplicatePresetAdd({ id: "3d-test-lamp", atMs: 1000 }, "3d-test-lamp", 1120),
      true,
    )
    assert.equal(
      shouldGuardDuplicatePresetAdd({ id: "3d-test-lamp", atMs: 1000 }, "3d-other", 1120),
      false,
    )
    assert.equal(
      shouldGuardDuplicatePresetAdd({ id: "3d-test-lamp", atMs: 1000 }, "3d-test-lamp", 1400),
      false,
    )

    const railSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/ComponentRail.tsx"),
      "utf8",
    )
    assert.ok(railSrc.includes("shouldGuardDuplicatePresetAdd"))
    assert.ok(railSrc.includes("ToolbarDraftNumberInput") || fs.readFileSync(
      path.join(editorRoot, "src/components/TwinModelViewportToolbar.tsx"),
      "utf8",
    ).includes("ToolbarDraftNumberInput"))

    const sceneEditorSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(sceneEditorSrc.includes("enterContinuousPlacement"))
    assert.ok(sceneEditorSrc.includes("setSelectedTwinTarget({ kind: \"node\", id: previewRes.pieceNode.id })"))

    const viewportSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    assert.ok(viewportSrc.includes("modelGroundPickRef"))
    assert.ok(viewportSrc.includes("model-placement-crosshair"))
    assert.ok(viewportSrc.includes("model-drag-crosshair"))
  })

  it("resolves 3D keyboard delete cleanly for manager, piece, path, multi-select, camera, material, and protected targets", () => {
    let seq = 0
    const makeId = () => `del-${++seq}`
    const created = createLibraryModelFromPreset({
      scene: makeEditableScene(),
      preset: makeSampleLibraryPreset(),
      center: [0, 3, 0],
      size: [2, 6, 4],
      makeId,
      attachToModelsFolder: (ns, n) => ({ nodes: [...ns, n], attachedNode: n }),
    })
    const sceneWithExtra: EditableScene = {
      ...created.nextScene,
      nodes: [
        ...(created.nextScene.nodes ?? []),
        {
          id: "node-v2-only",
          name: "独立GLB模型",
          kind: "gltfModel",
          visible: true,
          selectable: false,
          position: [4, 0, 2],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: {},
        },
        {
          id: "node-path-1",
          name: "路灯路径",
          kind: "transformGroup",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: { kitPieceType: "model-path" },
        },
        {
          id: "node-locked",
          name: "锁定模型",
          kind: "primitive",
          visible: true,
          selectable: true,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: { locked: true },
        },
        {
          id: "group-models",
          name: "模型层",
          kind: "transformGroup",
          visible: true,
          selectable: false,
          position: [0, 0, 0],
          rotationDeg: [0, 0, 0],
          scale: [1, 1, 1],
          props: { isBuiltinGroup: true },
        },
      ],
    }

    // 1. Selecting model-manager-v2 (with manager ID in selectedIds!) must delete manager (not noop!)
    assert.deepEqual(
      resolveTwin3dDeleteSelection({
        scene: sceneWithExtra,
        selectedIds: [created.managerNode.id],
        selectedTwinTarget: { kind: "node", id: created.managerNode.id },
      }),
      { kind: "targets", nodeIds: [created.managerNode.id], cuboidIds: [] },
    )

    // 2. Selecting paired library piece resolves BOTH nodeId and cuboidId
    assert.deepEqual(
      resolveTwin3dDeleteSelection({
        scene: sceneWithExtra,
        selectedIds: [created.pieceLayer.id],
        selectedTwinTarget: { kind: "node", id: created.pieceNode.id },
      }),
      {
        kind: "targets",
        nodeIds: [created.pieceNode.id],
        cuboidIds: [created.pieceLayer.id],
      },
    )

    // 3. Model path routes to dedicated cascade path delete
    assert.deepEqual(
      resolveTwin3dDeleteSelection({
        scene: sceneWithExtra,
        selectedIds: ["node-path-1"],
        selectedTwinTarget: { kind: "node", id: "node-path-1" },
      }),
      { kind: "model-path", id: "node-path-1" },
    )

    // 4. Multi-select deletes both paired piece and v2-only node atomically
    assert.deepEqual(
      resolveTwin3dDeleteSelection({
        scene: sceneWithExtra,
        selectedIds: [created.pieceLayer.id, "node-v2-only"],
        selectedTwinTarget: { kind: "node", id: created.pieceNode.id },
      }),
      {
        kind: "targets",
        nodeIds: [created.pieceNode.id, "node-v2-only"],
        cuboidIds: [created.pieceLayer.id],
      },
    )

    // 5. Protected targets (scene, sky, locked node, builtin group) are safely ignored
    assert.deepEqual(
      resolveTwin3dDeleteSelection({
        scene: sceneWithExtra,
        selectedIds: [],
        selectedTwinTarget: { kind: "scene" },
      }),
      { kind: "noop" },
    )
    assert.deepEqual(
      resolveTwin3dDeleteSelection({
        scene: sceneWithExtra,
        selectedIds: ["node-locked", "group-models"],
        selectedTwinTarget: { kind: "node", id: "node-locked" },
      }),
      { kind: "noop" },
    )
    assert.deepEqual(
      resolveTwin3dDeleteSelection({
        scene: sceneWithExtra,
        selectedIds: ["node-v2-only"],
        selectedTwinTarget: { kind: "node", id: "node-v2-only" },
        canDeleteNode: () => ({ allowed: false, reason: "绘制期间不可删除" }),
      }),
      { kind: "blocked", reason: "绘制期间不可删除" },
    )
    assert.deepEqual(
      resolveTwin3dDeleteSelection({
        scene: sceneWithExtra,
        selectedIds: [],
        selectedTwinTarget: { kind: "camera", id: "cam-2" },
      }),
      { kind: "camera", id: "cam-2" },
    )
    assert.deepEqual(
      resolveTwin3dDeleteSelection({
        scene: sceneWithExtra,
        selectedIds: [],
        selectedTwinTarget: { kind: "material", id: "mat-2" },
      }),
      { kind: "material", id: "mat-2" },
    )
  })

  it("classifies 3D double-clicks accurately between models, default ground, and blank space, and avoids hardcoded focus offset", () => {
    let seq = 0
    const created = createLibraryModelFromPreset({
      scene: makeEditableScene({
        cuboids: [
          {
            id: "layer-ground-default",
            name: "平面",
            category: "3d",
            presetId: "3d-ground",
            center: [0, 0, 0],
            size: [1000, 0.02, 1000],
            color: [0.5, 0.5, 0.5],
          },
        ],
        nodes: [
          {
            id: "node-ground-default",
            name: "平面",
            kind: "primitive",
            visible: true,
            selectable: false,
            position: [0, 0, 0],
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            props: { sourceLayerId: "layer-ground-default", presetId: "3d-ground" },
          },
        ],
      }),
      preset: makeSampleLibraryPreset(),
      center: [4, 3, -2],
      size: [2, 6, 4],
      makeId: () => `dbl-${++seq}`,
      attachToModelsFolder: (ns, n) => ({ nodes: [...ns, n], attachedNode: n }),
    })

    assert.equal(isDefaultGroundTargetId("node-ground-default", created.nextScene), true)
    assert.equal(isDefaultGroundTargetId("layer-ground-default", created.nextScene), true)
    assert.equal(isDefaultGroundTargetId(created.pieceNode.id, created.nextScene), false)

    // Double-clicking an unselected real 3D model selects + focuses it.
    assert.deepEqual(
      classify3dDoubleClickAction({
        hitId: created.pieceNode.id,
        scene: created.nextScene,
        selectedIds: [],
        hasActiveAuthoringTool: false,
      }),
      { action: "focus", targetId: created.pieceLayer.id, needsSelect: true },
    )

    // Double-clicking an already-selected model focuses without re-selecting.
    assert.deepEqual(
      classify3dDoubleClickAction({
        hitId: created.pieceLayer.id,
        scene: created.nextScene,
        selectedIds: [created.pieceLayer.id],
        hasActiveAuthoringTool: false,
      }),
      { action: "focus", targetId: created.pieceLayer.id, needsSelect: false },
    )

    // Double-clicking default ground when nothing is selected exits 3D cleanly (never focuses ground).
    assert.deepEqual(
      classify3dDoubleClickAction({
        hitId: "node-ground-default",
        scene: created.nextScene,
        selectedIds: [],
        hasActiveAuthoringTool: false,
      }),
      { action: "exit-3d" },
    )

    // Double-clicking default ground when a model is selected clears selection safely.
    assert.deepEqual(
      classify3dDoubleClickAction({
        hitId: "node-ground-default",
        scene: created.nextScene,
        selectedIds: [created.pieceLayer.id],
        hasActiveAuthoringTool: false,
      }),
      { action: "deselect" },
    )

    // Double-clicking default ground while placing/drawing never exits 3D.
    assert.deepEqual(
      classify3dDoubleClickAction({
        hitId: "node-ground-default",
        scene: created.nextScene,
        selectedIds: [],
        hasActiveAuthoringTool: true,
      }),
      { action: "none" },
    )

    // Double-clicking inline sub-mesh / piece-group / child spotlight resolves up to owning model-piece-v2.
    const sceneWithInlineAndLight = {
      ...created.nextScene,
      nodes: [
        ...(created.nextScene.nodes ?? []),
        {
          id: "node-inline-group",
          name: "灯体组",
          parentId: created.pieceNode.id,
          kind: "transformGroup" as const,
          visible: true,
          selectable: false,
          position: [0, 0, 0] as [number, number, number],
          rotationDeg: [0, 0, 0] as [number, number, number],
          scale: [1, 1, 1] as [number, number, number],
          props: { kitPieceType: "piece-group" },
        },
        {
          id: "node-inline-bulb",
          name: "灯罩",
          parentId: "node-inline-group",
          kind: "gltfModel" as const,
          visible: true,
          selectable: false,
          position: [0, 4, 0] as [number, number, number],
          rotationDeg: [0, 0, 0] as [number, number, number],
          scale: [1, 1, 1] as [number, number, number],
          props: { kitPieceType: "inline-library-mesh" },
        },
        {
          id: "node-lamp-spotlight",
          name: "路灯体积光",
          parentId: created.pieceNode.id,
          kind: "spotLight" as const,
          visible: true,
          selectable: false,
          position: [0, 0, 0] as [number, number, number],
          rotationDeg: [0, 0, 0] as [number, number, number],
          scale: [1, 1, 1] as [number, number, number],
          props: {},
        },
      ],
    }
    assert.deepEqual(
      classify3dDoubleClickAction({
        hitId: "node-inline-bulb",
        scene: sceneWithInlineAndLight,
        selectedIds: [],
        hasActiveAuthoringTool: false,
      }),
      { action: "focus", targetId: created.pieceLayer.id, needsSelect: true },
    )
    assert.deepEqual(
      classify3dDoubleClickAction({
        hitId: "node-lamp-spotlight",
        scene: sceneWithInlineAndLight,
        selectedIds: [created.pieceLayer.id],
        hasActiveAuthoringTool: false,
      }),
      { action: "focus", targetId: created.pieceLayer.id, needsSelect: false },
    )
    // Double-clicking a model-manager-v2 container must NOT focus the container.
    assert.deepEqual(
      classify3dDoubleClickAction({
        hitId: created.managerNode.id,
        scene: sceneWithInlineAndLight,
        selectedIds: [created.pieceLayer.id],
        hasActiveAuthoringTool: false,
      }),
      { action: "deselect" },
    )
    // Human-speed double-click on blank space right after click-1 cleared selection must deselect, NOT exit 3D.
    assert.deepEqual(
      classify3dDoubleClickAction({
        hitId: null,
        scene: sceneWithInlineAndLight,
        selectedIds: [],
        hasActiveAuthoringTool: false,
        hadRecentSelection: true,
      }),
      { action: "deselect" },
    )

    const layerListSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/LayerList.tsx"),
      "utf8",
    )
    assert.equal(
      layerListSrc.includes("position: [pos[0] + 8, pos[1] + 6, pos[2] + 10]"),
      false,
      "LayerList focusCameraOnNode must delegate to Rust focus_marker_view instead of hardcoded [+8,+6,+10]",
    )

    const sceneEditorSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/SceneEditor.tsx"),
      "utf8",
    )
    assert.ok(
      sceneEditorSrc.includes("resolveLayerTwinScene(editingTwinLayer) : boardScene),\n    [editingTwinLayer, boardScene]"),
      "SceneEditor must memoize 3D twin scene so LayerTransformPreview does not push stale docs during gizmo drag",
    )
    assert.ok(sceneEditorSrc.includes("lastUiPresetAddRef"))
    assert.ok(sceneEditorSrc.includes("singleNodeOwnsOnlyCuboid"))

    const viewportSrc = fs.readFileSync(
      path.join(editorRoot, "src/components/EditorViewport.tsx"),
      "utf8",
    )
    assert.ok(viewportSrc.includes("prevPointerDown3dSelRef"))
    assert.ok(viewportSrc.includes("Boolean(draggingPresetPreview)"))
  })

  it("projects 3D X/Y/Z sky-blue placement crosshair helper lines with camera near-plane clipping", () => {
    const lines = build3dCrosshairScreenLines({
      center: [0, 0, 0],
      width: 1280,
      height: 720,
      cameraPose: { position: [8, 6, 10], target: [0, 0, 0] },
      fovDeg: 45,
      spanXZ: 120,
      spanY: 40,
    })
    assert.equal(lines.length, 3)
    assert.deepEqual(
      lines.map((l) => l.axis),
      ["x", "z", "y"],
    )
    for (const ln of lines) {
      assert.ok(Number.isFinite(ln.x1) && Number.isFinite(ln.y1))
      assert.ok(Number.isFinite(ln.x2) && Number.isFinite(ln.y2))
      assert.ok(Math.hypot(ln.x2 - ln.x1, ln.y2 - ln.y1) > 10)
    }

    // Degenerate / missing camera returns empty cleanly without throwing.
    assert.deepEqual(
      build3dCrosshairScreenLines({
        center: [0, 0, 0],
        width: 1280,
        height: 720,
        cameraPose: null,
      }),
      [],
    )
    assert.deepEqual(
      build3dCrosshairScreenLines({
        center: [0, 0, 0],
        width: 1280,
        height: 720,
        cameraPose: { position: [0, 0, 0], target: [0, 0, 0] },
      }),
      [],
    )
  })
})
