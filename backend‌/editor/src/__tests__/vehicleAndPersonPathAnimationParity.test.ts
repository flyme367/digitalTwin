import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { TooltipProvider } from "@/components/ui/tooltip"
import { EffectNodeInspector } from "@/components/inspector/EffectNodeInspector"
import { ModelNodeInspector } from "@/components/inspector/ModelNodeInspector"
import { createDefaultTwinScene, type EditableScene } from "@/lib/editorTypes"
import { TWIN_3D_PRESETS } from "@/lib/twin3dCatalog"
import { getLoadedModelLibManifest } from "@/lib/twin3dModelLibCatalog"
import {
  buildTwinFxOrSceneCreationResult,
  canDeleteTwinNode,
  detectWalkAnimationClips,
  isNodeKc,
  resolvePathAnimationTargetNode,
} from "@/lib/twinFxSceneAuthoring"
import { createLibraryModelFromPreset } from "@/lib/twinModelAuthoring"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import type { TwinSceneDocument, TwinSceneNode } from "@/lib/twinSceneTypes"

function attachToModelsFolder(list: TwinSceneNode[], node: TwinSceneNode) {
  const folder = list.find((n) => n.id === "group-models")
  const attachedNode: TwinSceneNode = { ...node, parentId: folder?.id ?? "group-models" }
  const next = list.map((n) =>
    n.id === (folder?.id ?? "group-models")
      ? { ...n, children: [...(n.children ?? []), attachedNode.id] }
      : n,
  )
  return { nodes: [...next, attachedNode], attachedNode }
}

describe("交通工具 & 人物 × 特效 > 路径动画 1:1 全链路联动验收", () => {
  it("allows ALL 52 vehicles and ALL 15 people-animals to link with 特效 > 路径动画, auto-upgrading all 5 humans to walk-animation with blending", () => {
    const pathPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-path-animation")!
    assert.ok(pathPreset, "3d-fx-path-animation preset must exist")

    const vehiclesManifest = getLoadedModelLibManifest("vehicles")
    const peopleManifest = getLoadedModelLibManifest("people-animals")
    assert.ok(vehiclesManifest && vehiclesManifest.items.length === 52)
    assert.ok(peopleManifest && peopleManifest.items.length === 15)

    const humanIds = new Set(["operator", "suit-man", "cleanroom-suit", "male-student", "female-student"])

    let seq = 0
    const nextId = () => `vp-${++seq}`
    const makeLayer = (args: {
      id: string
      name: string
      center: [number, number, number]
      size: [number, number, number]
      nodeExt?: Record<string, unknown>
    }) => ({
      id: args.id,
      name: args.name,
      category: "3d" as const,
      center: args.center,
      size: args.size,
      color: [0.22, 0.78, 0.94] as [number, number, number],
      nodeKind: "pathAnimation" as const,
      nodeExt: args.nodeExt,
    })

    // 1. Every single one of the 52 vehicles links cleanly (selecting piece OR manager OR inline child OR raycast sourceLayerId)
    for (const vItem of vehiclesManifest.items) {
      const preset = TWIN_3D_PRESETS.find(
        (p) =>
          p.id === `3d-modellib-vehicles-${vItem.id}` ||
          p.assetUrl === `/kits/modellib/glb/vehicles/${vItem.id}.glb`,
      )
      assert.ok(preset, `missing catalog preset for vehicle ${vItem.id}`)
      const base = createDefaultTwinScene("3d-whaletwin") as EditableScene
      const placed = createLibraryModelFromPreset({
        scene: base,
        preset,
        center: [2, 0, -3],
        size: preset.defaultSize3D,
        makeId: nextId,
        attachToModelsFolder,
      })
      const nodes = placed.nextScene.nodes ?? []
      assert.equal(isNodeKc(placed.pieceNode, nodes), true, `vehicle piece ${vItem.id} must be Kc`)
      assert.equal(isNodeKc(placed.managerNode, nodes), false, `manager container ${vItem.id} must not be raw Kc`)
      assert.equal(
        resolvePathAnimationTargetNode(placed.managerNode, nodes)?.id,
        placed.pieceNode.id,
        `selecting manager for ${vItem.id} must auto-resolve to pieceNode`,
      )

      // Test interactive creation when manager is selected (must still attach to pieceNode!)
      const resClick = buildTwinFxOrSceneCreationResult({
        scene: placed.nextScene,
        preset: pathPreset,
        selectedTwinTarget: { kind: "node", id: placed.managerNode.id },
        selectedIds: [],
        size: pathPreset.defaultSize3D,
        center: [0, 0, 0],
        interactiveClick: true,
        defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
        makeId: nextId,
        buildLayer: makeLayer,
      })
      assert.equal(resClick.ok, true, `vehicle ${vItem.id} must accept 路径动画 from manager selection`)
      if (resClick.ok) {
        const created = resClick.nextScene.nodes?.find((n) => n.kind === "pathAnimation")
        assert.ok(created, `pathAnimation node created for ${vItem.id}`)
        assert.equal(created.parentId, placed.pieceNode.id)
        assert.equal(created.props?.targetNodeId, placed.pieceNode.id)
        assert.equal(created.props?.kitPieceType, "path-animation-v2")
        assert.equal(resClick.pathAuthoring?.isNewDraft, true)
      }

      // Test drag-drop via sourceLayerId hit (viewport raycast path)
      const resDrop = buildTwinFxOrSceneCreationResult({
        scene: placed.nextScene,
        preset: pathPreset,
        selectedTwinTarget: { kind: "node", id: placed.pieceLayer.id },
        selectedIds: [],
        size: pathPreset.defaultSize3D,
        center: [2, 0, -3],
        interactiveClick: false,
        defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
        makeId: nextId,
        buildLayer: makeLayer,
      })
      assert.equal(resDrop.ok, true, `vehicle ${vItem.id} must accept drag-drop 路径动画 via sourceLayerId`)
      if (resDrop.ok) {
        const created = resDrop.nextScene.nodes?.find((n) => n.kind === "pathAnimation")
        assert.ok(created, `vehicle ${vItem.id} drag-drop must create pathAnimation node`)
        assert.equal(created.props?.targetNodeId, placed.pieceNode.id)
        assert.ok(Array.isArray(created.props?.waypoints) && (created.props.waypoints as unknown[]).length >= 3)
      }
    }

    // 2. Every single one of the 15 people-animals links cleanly; all 5 humans auto-upgrade to walk-animation with auto-bound idle/walk/run
    for (const pItem of peopleManifest.items) {
      const preset = TWIN_3D_PRESETS.find((p) => p.id === `3d-modellib-people-animals-${pItem.id}`)
      assert.ok(preset, `missing catalog preset for people-animals/${pItem.id}`)
      const base = createDefaultTwinScene("3d-whaletwin") as EditableScene
      const placed = createLibraryModelFromPreset({
        scene: base,
        preset,
        center: [-4, 0, 5],
        size: preset.defaultSize3D,
        makeId: nextId,
        attachToModelsFolder,
      })
      const nodes = placed.nextScene.nodes ?? []
      const inlineChild = nodes.find(
        (n) => n.props?.kitPieceType === "inline-library-mesh" && n.props?.gltfRootId === placed.pieceNode.id,
      )
      if (inlineChild) {
        assert.equal(
          resolvePathAnimationTargetNode(inlineChild, nodes)?.id,
          placed.pieceNode.id,
          `selecting inline mesh under ${pItem.id} must resolve up to pieceNode`,
        )
      }

      const res = buildTwinFxOrSceneCreationResult({
        scene: placed.nextScene,
        preset: pathPreset,
        selectedTwinTarget: { kind: "node", id: placed.pieceNode.id },
        selectedIds: [],
        size: pathPreset.defaultSize3D,
        center: [0, 0, 0],
        interactiveClick: false,
        defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
        makeId: nextId,
        buildLayer: makeLayer,
      })
      assert.equal(res.ok, true, `people-animals/${pItem.id} must accept 路径动画`)
      if (!res.ok) continue
      const pathNode = res.nextScene.nodes?.find((n) => n.kind === "pathAnimation")
      assert.ok(pathNode, `people-animals/${pItem.id} must create pathAnimation node`)
      assert.equal(pathNode.parentId, placed.pieceNode.id)
      assert.equal(pathNode.props?.targetNodeId, placed.pieceNode.id)

      if (humanIds.has(pItem.id)) {
        const detected = detectWalkAnimationClips(placed.pieceNode, nodes)
        assert.equal(detected.isWalkCapable, true, `human ${pItem.id} must be walk-capable`)
        assert.ok(detected.idleNode && detected.walkNode && detected.runNode, `human ${pItem.id} must detect idle/walk/run`)
        assert.equal(pathNode.props?.kitPieceType, "walk-animation")
        assert.equal(pathNode.props?.isWalkAnimation, true)
        assert.equal(pathNode.props?.enableAnimationBlending, true)
        assert.equal(pathNode.props?.idleAnimationId, detected.idleNode.id)
        assert.equal(pathNode.props?.walkAnimationId, detected.walkNode.id)
        assert.equal(pathNode.props?.runAnimationId, detected.runNode.id)
        assert.equal(pathNode.props?.walkSwitchSpeed, 1)
        assert.equal(pathNode.props?.runSwitchSpeed, 3)
      }
    }
  })

  it("roundtrips human walk-animation blending & vehicle path-animation across FlatBuffers DTCD and renders clean EffectNodeInspector & ModelNodeInspector UI", () => {
    const pathPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-path-animation")!
    const opPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-people-animals-operator")!
    const carPreset = TWIN_3D_PRESETS.find((p) => p.assetUrl === "/kits/modellib/glb/vehicles/sedan-black.glb")!
    assert.ok(pathPreset && opPreset && carPreset, "required presets must exist in TWIN_3D_PRESETS")
    let seq = 0
    const nextId = () => `rt-${++seq}`
    const makeLayer = (args: {
      id: string
      name: string
      center: [number, number, number]
      size: [number, number, number]
      nodeExt?: Record<string, unknown>
    }) => ({
      id: args.id,
      name: args.name,
      category: "3d" as const,
      center: args.center,
      size: args.size,
      color: [0.22, 0.78, 0.94] as [number, number, number],
      nodeKind: "pathAnimation" as const,
      nodeExt: args.nodeExt,
    })

    let scene = createDefaultTwinScene("3d-whaletwin") as EditableScene
    const opPlaced = createLibraryModelFromPreset({
      scene,
      preset: opPreset,
      center: [0, 0, 0],
      size: opPreset.defaultSize3D,
      makeId: nextId,
      attachToModelsFolder,
    })
    scene = opPlaced.nextScene
    const carPlaced = createLibraryModelFromPreset({
      scene,
      preset: carPreset,
      center: [6, 0, 0],
      size: carPreset.defaultSize3D,
      makeId: nextId,
      attachToModelsFolder,
    })
    scene = carPlaced.nextScene

    const opPathRes = buildTwinFxOrSceneCreationResult({
      scene,
      preset: pathPreset,
      selectedTwinTarget: { kind: "node", id: opPlaced.pieceNode.id },
      selectedIds: [],
      size: pathPreset.defaultSize3D,
      center: [0, 0, 0],
      interactiveClick: false,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId: nextId,
      buildLayer: makeLayer,
    })
    assert.equal(opPathRes.ok, true)
    if (!opPathRes.ok) return
    scene = opPathRes.nextScene

    const carPathRes = buildTwinFxOrSceneCreationResult({
      scene,
      preset: pathPreset,
      selectedTwinTarget: { kind: "node", id: carPlaced.pieceNode.id },
      selectedIds: [],
      size: pathPreset.defaultSize3D,
      center: [6, 0, 0],
      interactiveClick: false,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId: nextId,
      buildLayer: makeLayer,
    })
    assert.equal(carPathRes.ok, true)
    if (!carPathRes.ok) return
    scene = carPathRes.nextScene

    // Roundtrip full scene across Pure FlatBuffers DTCD wire!
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: { id: "b-vp-rt", name: "Vehicle+Person Path RT", scene },
    })
    const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decodedBoard, "DTCD decode must succeed")
    const decNodes = decodedBoard.scene.nodes ?? []
    const decOpPath = decNodes.find(
      (n) => n.kind === "pathAnimation" && n.props?.targetNodeId === opPlaced.pieceNode.id,
    )!
    const decCarPath = decNodes.find(
      (n) => n.kind === "pathAnimation" && n.props?.targetNodeId === carPlaced.pieceNode.id,
    )!
    assert.ok(decOpPath && decCarPath)
    assert.equal(decOpPath.props?.isWalkAnimation, true)
    assert.equal(decOpPath.props?.enableAnimationBlending, true)
    assert.equal(decOpPath.props?.walkSpeedThreshold, 1)
    assert.equal(decOpPath.props?.runSpeedThreshold, 3)

    // Render EffectNodeInspector AFTER DTCD reload: must STILL show 动画融合 + 绑定目标 + 操作员1!
    const opPathHtml = renderToStaticMarkup(
      createElement(
        TooltipProvider,
        null,
        createElement(EffectNodeInspector, {
          node: decOpPath,
          allNodes: decNodes,
          cameras: decodedBoard.scene.cameras ?? [],
          onPatchNode: () => {},
        }),
      ),
    )
    assert.ok(opPathHtml.includes("动画融合"), "decoded human walk-animation inspector must render 动画融合")
    assert.ok(opPathHtml.includes("空闲动画"), "decoded human walk-animation inspector must render 空闲动画")
    assert.ok(opPathHtml.includes("行走动画"), "decoded human walk-animation inspector must render 行走动画")
    assert.ok(opPathHtml.includes("奔跑动画"), "decoded human walk-animation inspector must render 奔跑动画")
    assert.ok(opPathHtml.includes("操作员1"), "relation header must link back to 操作员1")

    // Render ModelNodeInspector for decoded car & person: must show 关联动效 + 跟随路径旋转!
    const decCar = decNodes.find((n) => n.id === carPlaced.pieceNode.id)!
    const carModelHtml = renderToStaticMarkup(
      createElement(
        TooltipProvider,
        null,
        createElement(ModelNodeInspector, {
          scene: { schemaVersion: 2, ...decodedBoard.scene } as TwinSceneDocument,
          node: decCar,
          onSelectTarget: () => {},
          onUpdateScene: () => {},
        }),
      ),
    )
    assert.ok(carModelHtml.includes("关联动效"), "vehicle inspector must show 关联动效")
    assert.ok(carModelHtml.includes(decCarPath.name), "vehicle inspector must link to its 路径动画")
    assert.ok(carModelHtml.includes("跟随路径旋转"), "vehicle inspector must show 跟随路径旋转")
  })

  it("preserves explicit none clip choices across DTCD roundtrip and blocks ancestor deletion during active path drawing", () => {
    const pathPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-fx-path-animation")!
    const opPreset = TWIN_3D_PRESETS.find((p) => p.id === "3d-modellib-people-animals-operator")!
    assert.ok(pathPreset && opPreset)
    let seq = 0
    const nextId = () => `edge-${++seq}`
    const makeLayer = (args: {
      id: string
      name: string
      center: [number, number, number]
      size: [number, number, number]
      nodeExt?: Record<string, unknown>
    }) => ({
      id: args.id,
      name: args.name,
      category: "3d" as const,
      center: args.center,
      size: args.size,
      color: [0.22, 0.78, 0.94] as [number, number, number],
      nodeKind: "pathAnimation" as const,
      nodeExt: args.nodeExt,
    })

    const base = createDefaultTwinScene("3d-whaletwin") as EditableScene
    const opPlaced = createLibraryModelFromPreset({
      scene: base,
      preset: opPreset,
      center: [0, 0, 0],
      size: opPreset.defaultSize3D,
      makeId: nextId,
      attachToModelsFolder,
    })
    const created = buildTwinFxOrSceneCreationResult({
      scene: opPlaced.nextScene,
      preset: pathPreset,
      selectedTwinTarget: { kind: "node", id: opPlaced.pieceNode.id },
      selectedIds: [],
      size: pathPreset.defaultSize3D,
      center: [0, 0, 0],
      interactiveClick: true,
      defaultCameraPose: { position: [10, 8, 12], target: [0, 0, 0] },
      makeId: nextId,
      buildLayer: makeLayer,
    })
    assert.equal(created.ok, true)
    if (!created.ok) return
    const nodes = created.nextScene.nodes ?? []
    const pathNode = nodes.find((n) => n.kind === "pathAnimation")!
    assert.ok(pathNode && created.pathAuthoring)

    // 1. Active path drawing must block deleting the path node, its owning person piece, AND its manager container
    assert.equal(canDeleteTwinNode(pathNode, created.pathAuthoring, nodes), false)
    assert.equal(canDeleteTwinNode(opPlaced.pieceNode, created.pathAuthoring, nodes), false)
    assert.equal(canDeleteTwinNode(opPlaced.managerNode, created.pathAuthoring, nodes), false)
    // Once drawing finishes (`null`), all three become deletable again
    assert.equal(canDeleteTwinNode(pathNode, null, nodes), true)
    assert.equal(canDeleteTwinNode(opPlaced.pieceNode, null, nodes), true)
    assert.equal(canDeleteTwinNode(opPlaced.managerNode, null, nodes), true)

    // 2. Explicit `runAnimation: "none"` must survive FlatBuffers DTCD roundtrip without collapsing to empty string
    const patchedScene: EditableScene = {
      ...created.nextScene,
      nodes: nodes.map((n) =>
        n.id === pathNode.id
          ? {
              ...n,
              props: {
                ...n.props,
                runAnimationId: "none",
                runAnimation: "none",
                "run-animation": "none",
                waypoints: [
                  [0, 0, 0],
                  [6, 0, 0],
                ],
              },
            }
          : n,
      ),
    }
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: { id: "b-none-rt", name: "Explicit None RT", scene: patchedScene },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const decPath = (decoded.scene.nodes ?? []).find((n) => n.id === pathNode.id)!
    assert.equal(decPath.props?.runAnimation, "none")
  })
})
