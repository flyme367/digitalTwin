import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  InspectorPanel,
  TRIGGER_LABEL_MAP,
  getTwin3dTriggerOptions,
} from "@/components/InspectorPanel"
import { LayerList } from "@/components/LayerList"
import {
  TWIN_DATA_PROP_KEYS,
  applyTwinDataPropsToScene,
  extractTwinDataProps,
  isTwinDataTargetLocked,
} from "@/components/SceneEditor"
import { ModelNodeInspector } from "@/components/inspector/ModelNodeInspector"
import { TwinNodeInspector } from "@/components/inspector/TwinNodeInspector"
import {
  ValidatedNumberInput,
  formatF32DisplayValue,
} from "@/components/inspector/primitives"
import { TooltipProvider } from "@/components/ui/tooltip"
import {
  DEFAULT_BOARD_SETTINGS,
  createDefaultTwinScene,
  type EditableLayer,
  type EditableScene,
  type TwinSelectedTarget,
} from "@/lib/editorTypes"
import { kitPieceOptionDefinitionsFor } from "@/kits/optionSchema"
import {
  extractGlbPbrMaterials,
  registerGlbPbrMaterialsOnScene,
} from "@/lib/glbMaterialExtractor"
import { canDeleteTwinNode } from "@/lib/twinFxSceneAuthoring"
import {
  addLibraryModelPieceAt,
  createLibraryModelFromPreset,
  createLinkedMeshInstance,
  createModelPathChild,
  expandImportedModelManifest,
} from "@/lib/twinModelAuthoring"
import { listNodesUsingMaterial } from "@/lib/twinSurfaceAuthoring"
import { serializeCanvasDocument } from "@/lib/twinRenderer"
import { decodeCanvasDocumentToBoard } from "@/lib/twinSceneWire"
import { isInternalTwinMetaNodeId, type TwinSceneDocument, type TwinSceneNode } from "@/lib/twinSceneTypes"

const noop = () => {}

function buildSyntheticGlbBytes(
  gltfDoc: Record<string, unknown>,
  magicStr: "glTF" | "obj3" = "glTF",
): Uint8Array {
  const jsonText = JSON.stringify(gltfDoc)
  const rawJson = new TextEncoder().encode(jsonText)
  const paddedLen = (rawJson.byteLength + 3) & ~3
  const jsonChunk = new Uint8Array(paddedLen)
  jsonChunk.fill(0x20)
  jsonChunk.set(rawJson, 0)

  const totalLen = 12 + 8 + paddedLen
  const out = new Uint8Array(totalLen)
  const view = new DataView(out.buffer)
  const magic =
    magicStr === "obj3"
      ? 0x336a626f // "obj3"
      : 0x46546c67 // "glTF"
  view.setUint32(0, magic, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, totalLen, true)
  view.setUint32(12, paddedLen, true)
  view.setUint32(16, 0x4e4f534a, true) // "JSON"
  out.set(jsonChunk, 20)
  return out
}

function renderInspectorHtml(params: {
  scene: EditableScene
  tab: "style" | "interaction" | "data" | "code"
  selectedTwinTarget: TwinSelectedTarget
  boardId?: string
}): string {
  return renderToStaticMarkup(
    React.createElement(
      TooltipProvider,
      null,
      React.createElement(InspectorPanel, {
        boardId: params.boardId ?? "board-1::whale-1",
        boardName: "3D空场景",
        scene: params.scene,
        settings: DEFAULT_BOARD_SETTINGS,
        selectedLayer: null,
        activeTab: params.tab,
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
        onUpdateTwinScene: noop,
        selectedTwinTarget: params.selectedTwinTarget,
        isTwinEditMode: true,
      }),
    ),
  )
}

describe("3D空场景 Lighting/Grid Defaults, Layer Restrictions, 4-Tab Parity & GLB PBR Auto-Registration", () => {
  it("disables duplicate engine 3D grid overlay and aligns ShanHaiBi ambient sky colors in 3D空场景", () => {
    const doc = createDefaultTwinScene("3d-whaletwin") as unknown as TwinSceneDocument
    assert.equal(doc.sceneSettings?.grid?.enabled, false)
    assert.equal(doc.sceneSettings?.dayNight?.hour, 8)
    assert.equal(doc.sceneSettings?.postProcess?.toneMapping, "none")
    assert.equal(doc.sky?.ambient?.topColor, "#ffffff")
    assert.equal(doc.sky?.ambient?.bottomColor, "#222222")
    assert.equal(doc.sky?.ambient?.intensity, 0.1)
    assert.equal(doc.sky?.atmosphere?.mieExponent, 1.2)
  })

  it("extracts PBR materials from .glb, ShanHaiBi .obj3, and JSON .gltf, handles invalid bytes, and falls back to __GLTFLoader._default", () => {
    // Edge cases: empty / truncated / corrupt bytes
    assert.equal(extractGlbPbrMaterials(new Uint8Array(0)), null)
    assert.equal(extractGlbPbrMaterials(new Uint8Array([1, 2, 3, 4])), null)
    assert.equal(
      extractGlbPbrMaterials(new TextEncoder().encode("not-a-gltf-document")),
      null,
    )

    const sampleGltf = {
      asset: { version: "2.0" },
      nodes: [
        { name: "BodyMesh", mesh: 0 },
        { name: "GlassMesh", mesh: 1 },
        { name: "UnstyledMesh", mesh: 2 },
      ],
      meshes: [
        { name: "Body", primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
        { name: "Glass", primitives: [{ attributes: { POSITION: 0 }, material: 1 }] },
        { name: "Unstyled", primitives: [{ attributes: { POSITION: 0 } }] },
      ],
      materials: [
        {
          name: "表面",
          pbrMetallicRoughness: {
            baseColorFactor: [0.214, 0.5, 0.8, 1.0],
            metallicFactor: 0.75,
            roughnessFactor: 0.35,
          },
          emissiveFactor: [0.0, 0.5, 1.0],
          extensions: {
            KHR_materials_emissive_strength: { emissiveStrength: 2.5 },
            KHR_materials_ior: { ior: 1.45 },
          },
          doubleSided: true,
        },
        {
          name: "",
          pbrMetallicRoughness: {
            baseColorFactor: [1.0, 1.0, 1.0, 0.4],
            metallicFactor: 0.0,
            roughnessFactor: 0.12,
          },
          alphaMode: "MASK",
          alphaCutoff: 0.3,
        },
      ],
      animations: [{ name: "IdleSpin" }],
    }

    // Binary .glb
    const glbBytes = buildSyntheticGlbBytes(sampleGltf, "glTF")
    const glbRes = extractGlbPbrMaterials(glbBytes)
    assert.ok(glbRes)
    assert.equal(glbRes.materials.length, 3)
    assert.deepEqual(glbRes.animationClips, ["IdleSpin"])
    assert.deepEqual(glbRes.meshNames, ["BodyMesh", "GlassMesh", "UnstyledMesh"])

    const surfaceMat = glbRes.materials[0]!
    assert.equal(surfaceMat.name, "表面")
    assert.equal(surfaceMat.metallic, 0.75)
    assert.equal(surfaceMat.roughness, 0.35)
    assert.equal(surfaceMat.emissiveIntensity, 2.5)
    assert.equal(surfaceMat.ior, 1.45)
    assert.equal(surfaceMat.doubleSided, true)
    assert.equal(surfaceMat.transparencyMode, "opaque")
    assert.deepEqual(surfaceMat.meshNames, ["BodyMesh"])
    // Linear 0.214 -> sRGB ~0.50 -> #80...
    assert.match(surfaceMat.albedoColor, /^#[0-9a-f]{6}$/i)

    const maskMat = glbRes.materials[1]!
    assert.equal(maskMat.name, "材质.002")
    assert.equal(maskMat.transparencyMode, "alphaTest")
    assert.equal(maskMat.alphaCutoff, 0.3)
    assert.equal(maskMat.alpha, 0.4)
    assert.deepEqual(maskMat.meshNames, ["GlassMesh"])

    const fallbackMat = glbRes.materials[2]!
    assert.equal(fallbackMat.name, "__GLTFLoader._default")
    assert.deepEqual(fallbackMat.meshNames, ["UnstyledMesh"])

    // ShanHaiBi .obj3 binary container
    const obj3Bytes = buildSyntheticGlbBytes(sampleGltf, "obj3")
    const obj3Res = extractGlbPbrMaterials(obj3Bytes)
    assert.ok(obj3Res)
    assert.equal(obj3Res.materials.length, 3)
    assert.equal(obj3Res.materials[0]?.name, "表面")

    // Plain JSON .gltf
    const gltfJsonBytes = new TextEncoder().encode(`  \n${JSON.stringify(sampleGltf)}`)
    const gltfRes = extractGlbPbrMaterials(gltfJsonBytes)
    assert.ok(gltfRes)
    assert.equal(gltfRes.materials.length, 3)
  })

  it("auto-registers & deduplicates GLB PBR materials on scene nodes and preserves them across DTCD FlatBuffers roundtrip", () => {
    const baseScene = createDefaultTwinScene("3d-whaletwin") as EditableScene
    const rootNode: TwinSceneNode = {
      id: "model-root-1",
      parentId: "group-models",
      kind: "gltfModel",
      name: "科技风省区",
      props: { modelUrl: "/uploads/demo-scene.glb" },
    }
    const subMeshA: TwinSceneNode = {
      id: "submesh-a",
      parentId: "model-root-1",
      kind: "gltfModel",
      name: "BodyMesh",
      props: { gltfSubMesh: true, gltfRootId: "model-root-1", gltfNodeName: "BodyMesh" },
    }
    const subMeshB: TwinSceneNode = {
      id: "submesh-b",
      parentId: "model-root-1",
      kind: "gltfModel",
      name: "GlassMesh",
      props: { gltfSubMesh: true, gltfRootId: "model-root-1", gltfNodeName: "GlassMesh" },
    }

    const sceneWithModel: EditableScene = {
      ...baseScene,
      nodes: [...(baseScene.nodes ?? []), rootNode, subMeshA, subMeshB],
    }

    const extracted = extractGlbPbrMaterials(
      buildSyntheticGlbBytes({
        asset: { version: "2.0" },
        nodes: [
          { name: "BodyMesh", mesh: 0 },
          { name: "GlassMesh", mesh: 1 },
        ],
        meshes: [
          { name: "BodyMesh", primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
          { name: "GlassMesh", primitives: [{ attributes: { POSITION: 0 }, material: 1 }] },
        ],
        materials: [
          {
            name: "表面",
            pbrMetallicRoughness: { baseColorFactor: [0.1, 0.4, 0.9, 1], metallicFactor: 0.6, roughnessFactor: 0.3 },
          },
          {
            name: "侧边",
            pbrMetallicRoughness: { baseColorFactor: [0.8, 0.8, 0.8, 1], metallicFactor: 0.2, roughnessFactor: 0.5 },
          },
        ],
      }),
    )
    assert.ok(extracted)

    let seq = 0
    const first = registerGlbPbrMaterialsOnScene({
      scene: sceneWithModel,
      targetNodeId: "model-root-1",
      modelUrl: "/uploads/demo-scene.glb",
      extracted,
      makeId: () => `reg-${++seq}`,
    })
    assert.equal(first.createdCount, 2)
    assert.equal(first.registeredMaterialIds.length, 2)

    const updatedSubA = first.nextScene.nodes?.find((n) => n.id === "submesh-a")
    const updatedSubB = first.nextScene.nodes?.find((n) => n.id === "submesh-b")
    assert.equal(updatedSubA?.materialId, first.registeredMaterialIds[0])
    assert.equal(updatedSubB?.materialId, first.registeredMaterialIds[1])
    assert.deepEqual(updatedSubA?.props?.boundMaterialIds, [first.registeredMaterialIds[0]])
    assert.deepEqual(updatedSubB?.props?.boundMaterialIds, [first.registeredMaterialIds[1]])

    // Second registration for same model URL deduplicates cleanly without creating duplicate materials
    const second = registerGlbPbrMaterialsOnScene({
      scene: first.nextScene,
      targetNodeId: "model-root-1",
      modelUrl: "/uploads/demo-scene.glb",
      extracted,
      makeId: () => `dup-${++seq}`,
    })
    assert.equal(second.createdCount, 0)
    assert.deepEqual(second.registeredMaterialIds, first.registeredMaterialIds)

    // FlatBuffers DTCD roundtrip preserves auto-registered PBR materials
    const encoded = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "board-pbr-dtcd",
        name: "PBR自动注册",
        scene: first.nextScene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    const decoded = decodeCanvasDocumentToBoard(encoded.snapshot)
    assert.ok(decoded)
    const decodedSurface = decoded.scene.materials?.find((m) => m.name === "表面")
    assert.ok(decodedSurface)
    assert.equal(decodedSurface.kind, "pbr")
    assert.ok(Math.abs((decodedSurface.pbr?.metallic ?? 0) - 0.6) < 1e-5)
    assert.ok(Math.abs((decodedSurface.pbr?.roughness ?? 0) - 0.3) < 1e-5)

    // expandImportedModelManifest registers `__GLTFLoader._default` when manifest has meshes but empty materials
    const fallbackExpanded = expandImportedModelManifest({
      rootNodeId: "root-nomat",
      rootName: "无材质模型",
      assetUrl: "/uploads/nomat.glb",
      manifest: {
        sourceFormat: "glb",
        outputFormat: "glb",
        nodes: [
          {
            index: 0,
            parentIndex: null,
            name: "Mesh0",
            kind: "mesh",
            position: [0, 0, 0],
            rotationDeg: [0, 0, 0],
            scale: [1, 1, 1],
            meshIndex: 0,
            materialIndex: null,
            vertexCount: 100,
            triangleCount: 50,
            boundsMin: null,
            boundsMax: null,
          },
        ],
        materials: [],
        instanceGroups: [],
        animationClips: [],
        boundsMin: [0, 0, 0],
        boundsMax: [1, 1, 1],
        stats: {
          originalBytes: 100,
          optimizedBytes: 100,
          byteReductionPct: 0,
          originalVertices: 100,
          optimizedVertices: 100,
          originalTriangles: 50,
          optimizedTriangles: 50,
          degenerateRemoved: 0,
          originalMeshCount: 1,
          uniqueMeshCount: 1,
          estimatedDrawCalls: 1,
          originalMaxTexturePx: 0,
          optimizedMaxTexturePx: 0,
          texturesOptimized: 0,
          preservedAnimations: false,
          pointSplatCount: 0,
        },
        warnings: [],
      },
      existingMaterials: [],
      makeId: () => `fb-${++seq}`,
    })
    assert.equal(fallbackExpanded.createdMaterials.length, 1)
    assert.equal(fallbackExpanded.createdMaterials[0]?.name, "__GLTFLoader._default")
    assert.equal(fallbackExpanded.createdMaterials[0]?.pbr?.ior, 1.51)
    // Regression: `__GLTFLoader._default` MUST be bound to unstyled mesh nodes (never orphaned at refCount=0)
    assert.equal(fallbackExpanded.childNodes[0]?.materialId, fallbackExpanded.createdMaterials[0]?.id)

    // Regression: multi-level library hierarchy (model-piece-v2 -> 内联节点 -> hull -> center -> leaf meshes)
    // binds PBR materials ONLY onto leaf meshes (never double-binding model-piece-v2 or intermediate containers)
    const wtPiece: TwinSceneNode = {
      id: "wt-piece-1",
      parentId: "wt-mgr-1",
      kind: "gltfModel",
      name: "风力发电机1",
      props: { kitPieceType: "model-piece-v2", modelUrl: "/kits/modellib/glb/equipment/wind-turbine.glb" },
    }
    const wtMgr: TwinSceneNode = {
      id: "wt-mgr-1",
      parentId: "group-models",
      kind: "transformGroup",
      name: "风力发电机",
      props: {
        kitPieceType: "model-manager-v2",
        presetId: "3d-lib-eq-wind-turbine",
        modellibSlug: "equipment",
        modellibItemId: "wind-turbine",
        modelUrl: "/kits/modellib/glb/equipment/wind-turbine.glb",
      },
    }
    const wtInline: TwinSceneNode = {
      id: "wt-inline",
      parentId: "wt-piece-1",
      kind: "transformGroup",
      name: "内联节点",
      props: { kitPieceType: "piece-group", gltfRootId: "wt-piece-1" },
    }
    const wtHull: TwinSceneNode = {
      id: "wt-hull",
      parentId: "wt-inline",
      kind: "gltfModel",
      name: "hull",
      props: { kitPieceType: "inline-library-mesh", gltfRootId: "wt-piece-1" },
    }
    const wtCenter: TwinSceneNode = {
      id: "wt-center",
      parentId: "wt-hull",
      kind: "gltfModel",
      name: "center",
      props: { kitPieceType: "inline-library-mesh", gltfRootId: "wt-piece-1" },
    }
    const wtLeaf0: TwinSceneNode = {
      id: "wt-leaf-0",
      parentId: "wt-center",
      kind: "gltfModel",
      name: "center_primitive0",
      props: { kitPieceType: "inline-primitive-leaf", gltfRootId: "wt-piece-1", gltfMeshName: "center_primitive0" },
    }
    const wtLeaf1: TwinSceneNode = {
      id: "wt-leaf-1",
      parentId: "wt-center",
      kind: "gltfModel",
      name: "center_primitive1",
      props: { kitPieceType: "inline-primitive-leaf", gltfRootId: "wt-piece-1", gltfMeshName: "center_primitive1" },
    }
    const wtGlb = extractGlbPbrMaterials(
      buildSyntheticGlbBytes({
        asset: { version: "2.0" },
        nodes: [
          { name: "hull" },
          { name: "center" },
          { name: "center_primitive0", mesh: 0 },
          { name: "center_primitive1", mesh: 1 },
        ],
        meshes: [
          { name: "center_primitive0", primitives: [{ attributes: { POSITION: 0 }, material: 0 }] },
          { name: "center_primitive1", primitives: [{ attributes: { POSITION: 0 }, material: 1 }] },
        ],
        materials: [
          { name: "blade_white", pbrMetallicRoughness: { baseColorFactor: [0.9, 0.9, 0.9, 1] } },
          { name: "blade_red", pbrMetallicRoughness: { baseColorFactor: [0.8, 0.05, 0.05, 1] } },
        ],
      }),
    )
    assert.ok(wtGlb)
    const wtReg = registerGlbPbrMaterialsOnScene({
      scene: {
        ...baseScene,
        nodes: [...(baseScene.nodes ?? []), wtMgr, wtPiece, wtInline, wtHull, wtCenter, wtLeaf0, wtLeaf1],
      },
      targetNodeId: "wt-piece-1",
      modelUrl: "/kits/modellib/glb/equipment/wind-turbine.glb",
      presetId: "3d-lib-eq-wind-turbine",
      extracted: wtGlb,
      makeId: () => `wt-${++seq}`,
    })
    assert.equal(wtReg.createdCount, 2)
    const regPiece = wtReg.nextScene.nodes?.find((n) => n.id === "wt-piece-1")
    const regHull = wtReg.nextScene.nodes?.find((n) => n.id === "wt-hull")
    const regCenter = wtReg.nextScene.nodes?.find((n) => n.id === "wt-center")
    const regLeaf0 = wtReg.nextScene.nodes?.find((n) => n.id === "wt-leaf-0")
    const regLeaf1 = wtReg.nextScene.nodes?.find((n) => n.id === "wt-leaf-1")
    assert.equal(regPiece?.materialId, undefined, "model-piece-v2 must not get root materialId when leaf meshes exist")
    assert.equal(regPiece?.props?.boundMaterialIds, undefined, "model-piece-v2 must not inflate refCounts")
    assert.equal(regHull?.materialId, undefined, "intermediate container hull must not get fallback materialId")
    assert.equal(regCenter?.materialId, undefined, "intermediate container center must not get fallback materialId")
    assert.equal(regLeaf0?.materialId, wtReg.registeredMaterialIds[0])
    assert.equal(regLeaf1?.materialId, wtReg.registeredMaterialIds[1])
    assert.equal(listNodesUsingMaterial(wtReg.nextScene.nodes, wtReg.registeredMaterialIds[0]!).length, 1)
    assert.equal(listNodesUsingMaterial(wtReg.nextScene.nodes, wtReg.registeredMaterialIds[1]!).length, 1)

    // Regression: placing a 2nd library instance via addLibraryModelPieceAt reuses hydrated GLB PBR materials
    const secondInstance = addLibraryModelPieceAt({
      scene: wtReg.nextScene,
      managerId: "wt-mgr-1",
      position: [12, 0, 0],
      makeId: () => `wt2-${++seq}`,
    })
    assert.ok(secondInstance.pieceNode)
    assert.equal(
      secondInstance.nextScene.materials?.length,
      wtReg.nextScene.materials?.length,
      "2nd library instance must reuse already-hydrated PBR materials without duplication",
    )
    const secondBoundLeaf = (secondInstance.nextScene.nodes ?? []).find(
      (n) =>
        n.props?.gltfRootId === secondInstance.pieceNode?.id &&
        Boolean(n.materialId),
    )
    assert.ok(secondBoundLeaf, "2nd library instance leaf mesh should inherit hydrated PBR material")

    // Regression: unexpanded direct-uploaded multi-material GLB sets boundMaterialIds without
    // overriding root `materialId` (preserving per-mesh materials & embedded textures in engine-rs)
    const directRoot: TwinSceneNode = {
      id: "direct-multi-1",
      parentId: "group-models",
      kind: "gltfModel",
      name: "aeration-basin",
      props: { modelUrl: "/uploads/aeration-basin.glb" },
    }
    const directReg = registerGlbPbrMaterialsOnScene({
      scene: { ...baseScene, nodes: [...(baseScene.nodes ?? []), directRoot] },
      targetNodeId: "direct-multi-1",
      modelUrl: "/uploads/aeration-basin.glb",
      extracted,
      makeId: () => `dir-${++seq}`,
    })
    const regDirectRoot = directReg.nextScene.nodes?.find((n) => n.id === "direct-multi-1")
    assert.equal(regDirectRoot?.materialId, undefined, "multi-material unexpanded root must leave materialId unset")
    assert.deepEqual(regDirectRoot?.props?.boundMaterialIds, directReg.registeredMaterialIds)
    // Encrypted B8 header safely returns null without throwing
    assert.equal(
      extractGlbPbrMaterials(new Uint8Array([0x42, 0x38, 0x00, 0x01, 0xff, 0xfe, 0x10, 0x20, 0, 0, 0, 0])),
      null,
    )
  })

  it("enforces ShanHaiBi deletion restrictions (including gltfSubMesh & internal metadata) and hides meta nodes in LayerList", () => {
    const rawScene = createDefaultTwinScene("3d-whaletwin") as EditableScene
    const nodes = rawScene.nodes ?? []

    // Built-in folders cannot be deleted
    for (const folderId of ["group-models", "group-shapes", "group-plotting"]) {
      const folder = nodes.find((n) => n.id === folderId)
      assert.ok(folder, `missing built-in folder ${folderId}`)
      assert.equal(canDeleteTwinNode(folder, null, nodes), false)
    }

    // 平面 can be deleted
    const groundPlane = nodes.find((n) => n.id === "node-ground-default")
    assert.ok(groundPlane)
    assert.equal(canDeleteTwinNode(groundPlane, null, nodes), true)

    // GLTF sub-mesh & sub-group & GLTF-owned source-mesh-group cannot be deleted (live ShanHaiBi parity)
    const gltfSubMesh: TwinSceneNode = {
      id: "submesh-jinan",
      parentId: "scene-model-sd",
      kind: "gltfModel",
      name: "山东省_济南市",
      props: { gltfSubMesh: true, gltfRootId: "scene-model-sd", kitPieceType: "mesh" },
    }
    const gltfSubGroup: TwinSceneNode = {
      id: "subgroup-basin",
      parentId: "scene-model-sd",
      kind: "transformGroup",
      name: "曝氧池",
      props: { gltfSubGroup: true, gltfRootId: "scene-model-sd", kitPieceType: "transform-node" },
    }
    const gltfSourceGroup: TwinSceneNode = {
      id: "srcgrp-basin",
      parentId: "scene-model-sd",
      kind: "transformGroup",
      name: "源网格组",
      props: { kitPieceType: "source-mesh-group", gltfRootId: "scene-model-sd" },
    }
    assert.equal(canDeleteTwinNode(gltfSubMesh, null, nodes), false)
    assert.equal(canDeleteTwinNode(gltfSubGroup, null, nodes), false)
    assert.equal(canDeleteTwinNode(gltfSourceGroup, null, nodes), false)

    // User-created linked instance from a GLTF sub-mesh remains deletable
    let linkSeq = 0
    const linked = createLinkedMeshInstance({
      scene: {
        ...(rawScene as unknown as TwinSceneDocument),
        schemaVersion: 2,
        nodes: [...nodes, gltfSubMesh],
      },
      sourceNodeId: gltfSubMesh.id,
      makeId: () => `lnk-${++linkSeq}`,
    })
    const linkedNode = linked.nextScene.nodes?.find((n) => n.id === linked.createdInstanceId)
    assert.ok(linkedNode)
    assert.equal(canDeleteTwinNode(linkedNode, null, linked.nextScene.nodes), true)

    // Internal meta-node filter helper covers __scene_meta__, __sky_meta__, and __cam_meta_*
    assert.equal(isInternalTwinMetaNodeId("__scene_meta__"), true)
    assert.equal(isInternalTwinMetaNodeId("__sky_meta__"), true)
    assert.equal(isInternalTwinMetaNodeId("__cam_meta_cam-main"), true)
    assert.equal(isInternalTwinMetaNodeId("node-ground-default"), false)
    assert.deepEqual(
      listNodesUsingMaterial(
        [
          { id: "__scene_meta__", kind: "transformGroup", name: "__scene_meta__", materialId: "mat-1" },
          { id: "__sky_meta__", kind: "transformGroup", name: "__sky_meta__", materialId: "mat-1" },
          { id: "real-node", kind: "primitive", name: "平面", materialId: "mat-1" },
        ],
        "mat-1",
      ).map((n) => n.id),
      ["real-node"],
    )

    // Internal library sub-nodes & hidden metadata nodes cannot be deleted
    const inlineGroup: TwinSceneNode = {
      id: "inline-grp",
      kind: "transformGroup",
      name: "内联节点",
      props: { kitPieceType: "piece-group" },
    }
    const inlineMesh: TwinSceneNode = {
      id: "inline-mesh",
      kind: "gltfModel",
      name: "曝气池_内联",
      props: { kitPieceType: "inline-library-mesh" },
    }
    const sceneMeta: TwinSceneNode = {
      id: "__scene_meta__",
      kind: "transformGroup",
      name: "__scene_meta__",
      visible: false,
      selectable: false,
    }
    const skyMeta: TwinSceneNode = {
      id: "__sky_meta__",
      kind: "transformGroup",
      name: "__sky_meta__",
      visible: false,
      selectable: false,
    }
    assert.equal(canDeleteTwinNode(inlineGroup, null, nodes), false)
    assert.equal(canDeleteTwinNode(inlineMesh, null, nodes), false)
    assert.equal(canDeleteTwinNode(sceneMeta, null, nodes), false)
    assert.equal(canDeleteTwinNode(skyMeta, null, nodes), false)

    // Hidden metadata nodes never leak into LayerList tree rows
    const sceneWithMeta: TwinSceneDocument = {
      ...(rawScene as unknown as TwinSceneDocument),
      nodes: [...nodes, sceneMeta, skyMeta],
    }
    const layerHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(LayerList, {
          layers: (rawScene.cuboids ?? []) as EditableLayer[],
          selectedId: undefined,
          board: false,
          isTwinEditMode: true,
          twinName: "3D空场景",
          twinScene: sceneWithMeta,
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
    assert.equal(layerHtml.includes("__scene_meta__"), false)
    assert.equal(layerHtml.includes("__sky_meta__"), false)
  })

  it("aligns Style, Interaction, Data & Code panels across 场景, 天空, 鸟瞰相机, 平面, 场景模型, 网格模型, and 模型路径", () => {
    const rawScene = createDefaultTwinScene("3d-whaletwin") as EditableScene
    const sceneModelRoot: TwinSceneNode = {
      id: "scene-model-1",
      parentId: "group-models",
      kind: "gltfModel",
      name: "山东省科技风",
      props: { modelUrl: "/uploads/sd.glb" },
    }
    const subMesh1: TwinSceneNode = {
      id: "submesh-1",
      parentId: "scene-model-1",
      kind: "gltfModel",
      name: "山东省_济南市",
      props: { gltfSubMesh: true, gltfRootId: "scene-model-1", kitPieceType: "mesh" },
    }
    const subMesh2: TwinSceneNode = {
      id: "submesh-2",
      parentId: "scene-model-1",
      kind: "gltfModel",
      name: "山东省_青岛市",
      props: { gltfSubMesh: true, gltfRootId: "scene-model-1", kitPieceType: "mesh" },
    }
    const extendedScene: EditableScene = {
      ...rawScene,
      nodes: [...(rawScene.nodes ?? []), sceneModelRoot, subMesh1, subMesh2],
    }

    // 1. Style panel: 仅使用3D场景 label on 场景
    const sceneModeDef = kitPieceOptionDefinitionsFor("scene").find((d) => d.key === "scene-mode")
    assert.equal(sceneModeDef?.options?.[0]?.label, "仅使用3D场景")
    const sceneStyleHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(TwinNodeInspector, {
          scene: extendedScene as unknown as TwinSceneDocument,
          selectedTarget: { kind: "scene" },
          selectedLayer: null,
          onSelectTarget: noop,
          onUpdateScene: noop,
          onUpdateLayer: noop,
        }),
      ),
    )
    assert.ok(sceneStyleHtml.includes("场景模式"))

    // 2. Interaction panel: 场景 exposes exact 5 live triggers (no sceneReady), built-in folders clean 4-trigger list
    const sceneTriggers = getTwin3dTriggerOptions(null, extendedScene.nodes, { kind: "scene" })
    assert.deepEqual(
      sceneTriggers.map((t) => t.value),
      ["objectClick", "objectHoverEnter", "objectHoverLeave", "light3dMode", "custom-event"],
    )
    assert.ok(sceneTriggers.some((t) => t.value === "light3dMode" && t.label === "是否使用轻3D"))
    assert.ok(sceneTriggers.some((t) => t.value === "objectClick" && t.label === "点击"))
    assert.equal(
      sceneTriggers.some((t) => t.value === "sceneReady"),
      false,
    )
    assert.equal(TRIGGER_LABEL_MAP.light3dMode, "是否使用轻3D")

    const modelsFolder = (extendedScene.nodes ?? []).find((n) => n.id === "group-models")!
    const folderTriggers = getTwin3dTriggerOptions(modelsFolder, extendedScene.nodes, {
      kind: "node",
      id: "group-models",
    })
    assert.deepEqual(
      folderTriggers.map((t) => t.value),
      ["objectClick", "objectHoverEnter", "objectHoverLeave", "custom-event"],
    )

    // 3. Data panel: ALL targets render 数据联动 / 数据筛选 / 数据条件字段 / 看板公共数据 / 组件自有数据
    const dataTargets: TwinSelectedTarget[] = [
      { kind: "scene" },
      { kind: "sky" },
      { kind: "camera", id: "cam-main" },
      { kind: "node", id: "node-ground-default" },
      { kind: "node", id: "scene-model-1" },
      { kind: "node", id: "submesh-1" },
    ]
    for (const target of dataTargets) {
      const dataHtml = renderInspectorHtml({
        scene: extendedScene,
        tab: "data",
        selectedTwinTarget: target,
      })
      for (const expected of [
        "数据联动",
        "联动其他组件",
        "受其他组件联动",
        "数据筛选",
        "数据条件字段",
        "看板公共数据",
        "组件自有数据",
      ]) {
        assert.ok(
          dataHtml.includes(expected),
          `Data tab for ${JSON.stringify(target)} missing "${expected}"`,
        )
      }
    }
    // 联动字段绑定 appears on 平面, 场景模型, 网格模型
    for (const nodeId of ["node-ground-default", "scene-model-1", "submesh-1"]) {
      const html = renderInspectorHtml({
        scene: extendedScene,
        tab: "data",
        selectedTwinTarget: { kind: "node", id: nodeId },
      })
      assert.ok(html.includes("联动字段绑定"), `expected 联动字段绑定 on ${nodeId}`)
      assert.ok(html.includes("联动字段"), `expected 联动字段 on ${nodeId}`)
      assert.ok(html.includes("联动值"), `expected 联动值 on ${nodeId}`)
    }

    // 4. Code panel: elementUID on 场景 + mesh数量 on 鸟瞰相机(0), 平面(0), 网格模型(0), 场景模型(2)
    const sceneCodeHtml = renderInspectorHtml({
      scene: extendedScene,
      tab: "code",
      selectedTwinTarget: { kind: "scene" },
    })
    assert.ok(sceneCodeHtml.includes("[&quot;board-1&quot;,&quot;whale-1&quot;,&quot;scene&quot;]"))

    const camCodeHtml = renderInspectorHtml({
      scene: extendedScene,
      tab: "code",
      selectedTwinTarget: { kind: "camera", id: "cam-main" },
    })
    assert.ok(camCodeHtml.includes("mesh数量"))
    assert.ok(camCodeHtml.includes(">0<"))

    const planeCodeHtml = renderInspectorHtml({
      scene: extendedScene,
      tab: "code",
      selectedTwinTarget: { kind: "node", id: "node-ground-default" },
    })
    assert.ok(planeCodeHtml.includes("mesh数量"))
    assert.ok(planeCodeHtml.includes(">0<"))

    const sceneModelCodeHtml = renderInspectorHtml({
      scene: extendedScene,
      tab: "code",
      selectedTwinTarget: { kind: "node", id: "scene-model-1" },
    })
    assert.ok(sceneModelCodeHtml.includes("mesh数量"))
    assert.ok(sceneModelCodeHtml.includes(">2<"))

    // 5. 模型路径 parameters & Data tab own-data default
    let seq = 0
    const makeId = () => `mp-${++seq}`
    const placed = createLibraryModelFromPreset({
      scene: rawScene,
      preset: {
        id: "3d-lib-eq-aeration-tank",
        name: "曝氧池",
        description: "曝氧池测试模型",
        category: "3d",
        twinCategory: "model",
        subCategory: "设备",
        itemKind: "node",
        nodeKind: "gltfModel",
        nodeProps: { modelUrl: "/kits/modellib/equipment/aeration-tank.glb" },
        defaultSize2D: [4, 0.2, 4],
        defaultSize3D: [4, 2, 4],
        defaultColor: [0.6, 0.6, 0.6],
      },
      center: [0, 0, 0],
      size: [4, 2, 4],
      makeId,
      attachToModelsFolder: (nodes, node) => ({ nodes: [...nodes, node], attachedNode: node }),
    })
    const withPath = createModelPathChild({
      scene: placed.nextScene,
      parentId: placed.managerNode.id,
      initialWaypoints: [
        [0, 0, 0],
        [10, 0, 0],
      ],
      makeId,
    })
    assert.ok(withPath.pathNode)

    const pathStyleHtml = renderToStaticMarkup(
      React.createElement(
        TooltipProvider,
        null,
        React.createElement(ModelNodeInspector, {
          scene: { schemaVersion: 2, ...withPath.nextScene } as TwinSceneDocument,
          node: withPath.pathNode,
          boards: [],
          onSelectTarget: noop,
          onUpdateScene: noop,
        }),
      ),
    )
    assert.ok(pathStyleHtml.includes('aria-label="直线"'))
    assert.ok(pathStyleHtml.includes('aria-label="排列方式（数量/距离）"'))
    assert.ok(pathStyleHtml.includes('aria-label="方向角度"'))
    assert.ok(pathStyleHtml.includes('aria-label="方向 X"'))
    assert.ok(pathStyleHtml.includes('aria-label="方向 Y"'))
    assert.ok(pathStyleHtml.includes('aria-label="方向 Z"'))

    const pathDataHtml = renderInspectorHtml({
      scene: withPath.nextScene,
      tab: "data",
      selectedTwinTarget: { kind: "node", id: withPath.pathNode.id },
    })
    assert.ok(pathDataHtml.includes("开启数据逐条轮播"))
    assert.ok(pathDataHtml.includes('aria-label="组件自有数据"'))
  })

  it("copies & pastes twin data configs cleanly across nodes, cameras, and Map3D menus while clearing stale keys", () => {
    const baseScene = createDefaultTwinScene("3d-whaletwin") as unknown as TwinSceneDocument
    const configuredNode: TwinSceneNode = {
      id: "node-data-src",
      parentId: "group-models",
      kind: "gltfModel",
      name: "源模型",
      props: {
        modelUrl: "/uploads/src.glb",
        linkageBroadcastEnabled: true,
        "linkage-out": true,
        linkageReceiveEnabled: true,
        "linkage-in": true,
        "linkage-advanced": true,
        "linkage-mode": "whitelist",
        "selection-out": true,
        "selection-mode": "whitelist",
        dataFilterEnabled: true,
        filter: true,
        dataFilterMode: "direct-judgment",
        "filter-condition": "direct-judgment",
        "filter-table-field": "status",
        "filter-table-field-condition": "=",
        "filter-table-field-value": "online",
        dataConditionField: "region",
        dataSourceScope: "own",
        rowCarouselEnabled: true,
        ownDataJson: '[{"id":1}]',
        "relationship-field": "deviceId",
        "relationship-value": "dev-01",
      },
    }
    const cleanNode: TwinSceneNode = {
      id: "node-data-clean",
      parentId: "group-models",
      kind: "gltfModel",
      name: "干净模型",
      props: {
        modelUrl: "/uploads/clean.glb",
      },
    }
    const lockedNode: TwinSceneNode = {
      id: "node-data-locked",
      parentId: "group-models",
      kind: "gltfModel",
      name: "锁定模型",
      props: {
        modelUrl: "/uploads/locked.glb",
        locked: true,
        linkageBroadcastEnabled: false,
      },
    }

    const scene: TwinSceneDocument = {
      ...baseScene,
      nodes: [...(baseScene.nodes ?? []), configuredNode, cleanNode, lockedNode],
    }

    // 1. Copy from configured node -> paste onto clean node preserves non-data props and clones data props
    const copiedConfigured = extractTwinDataProps(scene, configuredNode.id)
    assert.equal(copiedConfigured.label, "源模型")
    assert.equal(copiedConfigured.props.modelUrl, undefined, "non-data props must never be captured")
    assert.equal(copiedConfigured.props.linkageBroadcastEnabled, true)
    assert.equal(copiedConfigured.props.dataFilterEnabled, true)
    assert.equal(copiedConfigured.props["selection-out"], true)

    const afterPasteToClean = applyTwinDataPropsToScene(
      scene,
      cleanNode.id,
      copiedConfigured.props,
    )
    const pastedClean = afterPasteToClean.nodes?.find((n) => n.id === cleanNode.id)
    assert.equal(pastedClean?.props?.modelUrl, "/uploads/clean.glb")
    assert.equal(pastedClean?.props?.linkageBroadcastEnabled, true)
    assert.equal(pastedClean?.props?.dataFilterEnabled, true)
    assert.equal(pastedClean?.props?.["selection-out"], true)
    assert.equal(pastedClean?.props?.dataConditionField, "region")
    assert.equal(pastedClean?.props?.ownDataJson, '[{"id":1}]')

    // 2. Copy from clean node (empty data config) -> paste onto configured node CLEARS all stale TWIN_DATA_PROP_KEYS
    const copiedClean = extractTwinDataProps(scene, cleanNode.id)
    assert.deepEqual(copiedClean.props, {})
    const afterOverwriteWithClean = applyTwinDataPropsToScene(
      afterPasteToClean,
      configuredNode.id,
      copiedClean.props,
    )
    const clearedSrc = afterOverwriteWithClean.nodes?.find((n) => n.id === configuredNode.id)
    assert.equal(clearedSrc?.props?.modelUrl, "/uploads/src.glb", "non-data prop must survive clear")
    for (const key of TWIN_DATA_PROP_KEYS) {
      assert.equal(
        clearedSrc?.props?.[key],
        undefined,
        `stale data key "${key}" must be removed when pasting clean config`,
      )
    }

    // 3. Partial data config replaces prior keys rather than merging stale ones
    const afterPartialOverwrite = applyTwinDataPropsToScene(afterPasteToClean, cleanNode.id, {
      linkageReceiveEnabled: true,
      "linkage-in": true,
      injectedNonDataKey: "must-be-ignored",
    })
    const partialClean = afterPartialOverwrite.nodes?.find((n) => n.id === cleanNode.id)
    assert.equal(partialClean?.props?.linkageReceiveEnabled, true)
    assert.equal(partialClean?.props?.linkageBroadcastEnabled, undefined)
    assert.equal(partialClean?.props?.dataFilterEnabled, undefined)
    assert.equal(partialClean?.props?.dataConditionField, undefined)
    assert.equal(partialClean?.props?.injectedNonDataKey, undefined)

    // 4. Camera target (__cam_meta_cam-main): paste, copy back, and clear stale keys while keeping non-data meta props
    const withoutEmptyMeta = applyTwinDataPropsToScene(scene, "cam-main", {})
    assert.equal(
      withoutEmptyMeta.nodes?.some((n) => n.id === "__cam_meta_cam-main"),
      false,
      "pasting empty data onto camera without existing meta node should not create an empty meta node",
    )

    const afterCamPaste = applyTwinDataPropsToScene(scene, "cam-main", copiedConfigured.props)
    const camMeta = afterCamPaste.nodes?.find((n) => n.id === "__cam_meta_cam-main")
    assert.ok(camMeta)
    assert.equal(camMeta.props?.linkageBroadcastEnabled, true)
    assert.equal(camMeta.props?.dataFilterEnabled, true)
    const copiedFromCam = extractTwinDataProps(afterCamPaste, "cam-main")
    assert.equal(copiedFromCam.label, "鸟瞰相机")
    assert.equal(copiedFromCam.props.dataFilterEnabled, true)

    const camWithNonDataProp: TwinSceneDocument = {
      ...afterCamPaste,
      nodes: (afterCamPaste.nodes ?? []).map((n) =>
        n.id === "__cam_meta_cam-main" ? { ...n, props: { ...n.props, customFlag: "keep" } } : n,
      ),
    }
    const afterCamClear = applyTwinDataPropsToScene(camWithNonDataProp, "cam-main", {})
    const clearedCamMeta = afterCamClear.nodes?.find((n) => n.id === "__cam_meta_cam-main")
    assert.equal(clearedCamMeta?.props?.customFlag, "keep")
    assert.equal(clearedCamMeta?.props?.linkageBroadcastEnabled, undefined)
    assert.equal(clearedCamMeta?.props?.dataFilterEnabled, undefined)

    // 5. Map3D root control* keys, legacy dataFilterValue, and path/particle data keys copy & clear cleanly
    const configuredMapRoot: TwinSceneNode = {
      id: "node-map3d-configured",
      parentId: "group-models",
      kind: "transformGroup",
      name: "3D地图源",
      props: {
        map3dPresetId: "3d-map-64",
        map3dRole: "root",
        controlVisibleNameField: "name",
        controlVisibleValueField: "visible",
        controlColorNameField: "name",
        controlColorValueField: "color",
        controlValueNameField: "name",
        controlValueField: "gdp",
        controlValueLabel: "产值",
        controlValueChoroplethEnabled: true,
        controlColorRampPreset: "heat",
        controlColorSteps: 4,
        controlValueColorLow: "#111111",
        controlValueColorMid: "#222222",
        controlValueColorHigh: "#333333",
        controlValueLiftMax: 0.14,
        controlPopupInjectEnabled: false,
        dataFilterValue: 3,
        dataCoordType: "lonLat",
        pathDataKind: "historyTrail",
        dataPosField: "gps",
        dataClosedField: "closed",
        dataNameField: "title",
        dataKeyField: "id",
        linkageBroadcastEnabled: true,
        "selection-out": true,
      },
    }
    const cleanMapRoot: TwinSceneNode = {
      id: "node-map3d-clean",
      parentId: "group-models",
      kind: "transformGroup",
      name: "3D地图目标",
      props: {
        map3dPresetId: "3d-map-50",
        map3dRole: "root",
      },
    }
    const mapScene: TwinSceneDocument = {
      ...scene,
      nodes: [...(scene.nodes ?? []), configuredMapRoot, cleanMapRoot],
    }
    const copiedMapData = extractTwinDataProps(mapScene, configuredMapRoot.id)
    assert.equal(copiedMapData.props.map3dPresetId, undefined)
    assert.equal(copiedMapData.props.controlValueChoroplethEnabled, true)
    assert.equal(copiedMapData.props.controlColorRampPreset, "heat")
    assert.equal(copiedMapData.props.controlValueLiftMax, 0.14)
    assert.equal(copiedMapData.props.dataFilterValue, 3)
    assert.equal(copiedMapData.props.dataCoordType, "lonLat")
    const pastedMapScene = applyTwinDataPropsToScene(mapScene, cleanMapRoot.id, copiedMapData.props)
    const pastedMapTarget = pastedMapScene.nodes?.find((n) => n.id === cleanMapRoot.id)
    assert.equal(pastedMapTarget?.props?.map3dPresetId, "3d-map-50")
    assert.equal(pastedMapTarget?.props?.controlValueChoroplethEnabled, true)
    assert.equal(pastedMapTarget?.props?.controlColorRampPreset, "heat")
    assert.equal(pastedMapTarget?.props?.controlValueField, "gdp")
    assert.equal(pastedMapTarget?.props?.dataFilterValue, 3)
    const clearedMapScene = applyTwinDataPropsToScene(pastedMapScene, cleanMapRoot.id, {})
    const clearedMapTarget = clearedMapScene.nodes?.find((n) => n.id === cleanMapRoot.id)
    assert.equal(clearedMapTarget?.props?.map3dPresetId, "3d-map-50")
    assert.equal(clearedMapTarget?.props?.map3dRole, "root")
    for (const key of TWIN_DATA_PROP_KEYS) {
      assert.equal(
        clearedMapTarget?.props?.[key],
        undefined,
        `Map3D stale data key "${key}" must be removed when pasting clean config`,
      )
    }

    // 6. Locked targets (node self-lock, ancestor group lock, paired cuboid lock, camera folder lock) & internal meta IDs are blocked
    const afterLockedPaste = applyTwinDataPropsToScene(scene, lockedNode.id, copiedConfigured.props)
    assert.equal(afterLockedPaste, scene)
    const afterMissingPaste = applyTwinDataPropsToScene(scene, "nonexistent-id", copiedConfigured.props)
    assert.equal(afterMissingPaste, scene)

    const camFolderLockedScene: TwinSceneDocument = {
      ...scene,
      nodes: [
        ...(scene.nodes ?? []),
        {
          id: "__cam_meta___folder__",
          kind: "transformGroup",
          name: "__cam_meta___folder__",
          visible: false,
          selectable: false,
          props: { locked: true },
        },
      ],
    }
    assert.equal(isTwinDataTargetLocked(camFolderLockedScene, "cam-main"), true)
    assert.equal(
      applyTwinDataPropsToScene(camFolderLockedScene, "cam-main", copiedConfigured.props),
      camFolderLockedScene,
      "locking camera folder must block pasting data onto cameras",
    )

    const ancestorLockedScene: TwinSceneDocument = {
      ...scene,
      nodes: (scene.nodes ?? []).map((n) =>
        n.id === "group-models" ? { ...n, props: { ...n.props, locked: true } } : n,
      ),
    }
    assert.equal(isTwinDataTargetLocked(ancestorLockedScene, cleanNode.id), true)
    assert.equal(
      applyTwinDataPropsToScene(ancestorLockedScene, cleanNode.id, copiedConfigured.props),
      ancestorLockedScene,
      "locking ancestor group must block pasting data onto descendant nodes",
    )

    const pairedLockedScene: TwinSceneDocument = {
      ...scene,
      cuboids: (scene.cuboids ?? []).map((c) =>
        c.id === "layer-ground-default" ? { ...c, locked: true } : c,
      ),
    }
    assert.equal(isTwinDataTargetLocked(pairedLockedScene, "node-ground-default"), true)
    assert.equal(
      applyTwinDataPropsToScene(pairedLockedScene, "node-ground-default", copiedConfigured.props),
      pairedLockedScene,
      "locking paired cuboid layer must block pasting data onto twin node",
    )

    assert.equal(
      applyTwinDataPropsToScene(camFolderLockedScene, "__cam_meta___folder__", copiedConfigured.props),
      camFolderLockedScene,
      "internal meta node IDs must never be directly overwritten",
    )

    // 7. DTCD FlatBuffers roundtrip confirms pasted data persists and cleared stale keys stay absent
    const dtcdPasteEncoded = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "board-data-paste",
        name: "数据粘贴",
        scene: afterCamPaste as unknown as EditableScene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    const dtcdPasteDecoded = decodeCanvasDocumentToBoard(dtcdPasteEncoded.snapshot)
    assert.ok(dtcdPasteDecoded)
    const dtcdCamMeta = dtcdPasteDecoded.scene.nodes?.find((n) => n.id === "__cam_meta_cam-main")
    assert.equal(dtcdCamMeta?.props?.linkageBroadcastEnabled, true)
    assert.equal(dtcdCamMeta?.props?.dataFilterEnabled, true)

    const dtcdClearEncoded = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "board-data-clear",
        name: "数据清空",
        scene: afterCamClear as unknown as EditableScene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    const dtcdClearDecoded = decodeCanvasDocumentToBoard(dtcdClearEncoded.snapshot)
    assert.ok(dtcdClearDecoded)
    const dtcdClearedCamMeta = dtcdClearDecoded.scene.nodes?.find((n) => n.id === "__cam_meta_cam-main")
    assert.equal(dtcdClearedCamMeta?.props?.customFlag, "keep")
    assert.equal(dtcdClearedCamMeta?.props?.linkageBroadcastEnabled, undefined)
    assert.equal(dtcdClearedCamMeta?.props?.dataFilterEnabled, undefined)

    const dtcdMapClearedEncoded = serializeCanvasDocument({
      mode: "preview",
      activeRole: "board",
      activeBoard: {
        id: "board-map-data-clear",
        name: "地图数据清空",
        scene: clearedMapScene as unknown as EditableScene,
        settings: DEFAULT_BOARD_SETTINGS,
      },
    })
    const dtcdMapClearedDecoded = decodeCanvasDocumentToBoard(dtcdMapClearedEncoded.snapshot)
    assert.ok(dtcdMapClearedDecoded)
    const dtcdClearedMapNode = dtcdMapClearedDecoded.scene.nodes?.find((n) => n.id === cleanMapRoot.id)
    assert.equal(dtcdClearedMapNode?.props?.map3dPresetId, "3d-map-50")
    assert.equal(dtcdClearedMapNode?.props?.controlValueChoroplethEnabled, undefined)
    assert.equal(dtcdClearedMapNode?.props?.dataFilterValue, undefined)

    // 8. LayerList context menu parity: every `复制数据` menu branch (camera, Map3D, standard twin node) has a paired `粘贴数据`
    const layerListSrc = fs.readFileSync(
      path.resolve(process.cwd(), "backend\u200c/editor/src/components/LayerList.tsx"),
      "utf8",
    )
    const copyDataMatches = layerListSrc.match(/复制数据/g) ?? []
    const pasteDataMatches = layerListSrc.match(/粘贴数据/g) ?? []
    assert.equal(copyDataMatches.length, 3, "expected 3 复制数据 menu branches (camera, Map3D, twin node)")
    assert.equal(
      pasteDataMatches.length,
      copyDataMatches.length,
      "every 复制数据 menu branch in LayerList.tsx must render a matching 粘贴数据 item",
    )
    assert.ok(
      layerListSrc.includes("{onCopyTwinData && (\n                                <ContextMenuItem onSelect={() => onCopyTwinData(node.id)}>"),
      "Map3D 复制数据 menu item must be guarded by onCopyTwinData rather than rendered unconditionally",
    )
  })

  it("formats FlatBuffers f32-widened numeric values cleanly without altering exact f64 numbers", () => {
    const f32Cases = [
      1.2,
      1.8,
      0.8,
      0.335,
      0.538,
      30.28,
      5.1,
      0.00444,
      0.000005,
      0.1234567,
    ]
    for (const num of f32Cases) {
      assert.equal(
        formatF32DisplayValue(Math.fround(num)),
        num,
        `expected Math.fround(${num}) to normalize back to ${num}`,
      )
    }

    assert.ok(Object.is(formatF32DisplayValue(0), 0))
    assert.ok(Object.is(formatF32DisplayValue(-0), 0))
    assert.ok(Object.is(formatF32DisplayValue(Number.NaN), 0))
    assert.ok(Object.is(formatF32DisplayValue(Number.POSITIVE_INFINITY), 0))
    assert.equal(formatF32DisplayValue(8), 8)
    assert.equal(formatF32DisplayValue(-180), -180)
    assert.equal(formatF32DisplayValue(120.12345678), 120.12345678)

    const renderedInput = renderToStaticMarkup(
      React.createElement(ValidatedNumberInput, {
        id: "mie-test",
        value: Math.fround(1.2),
        min: 0.01,
        max: 12,
        onCommit: noop,
      }),
    )
    assert.ok(renderedInput.includes('value="1.2"'), `expected value="1.2" in ${renderedInput}`)
    assert.equal(renderedInput.includes("1.2000000476837158"), false)
  })
})
