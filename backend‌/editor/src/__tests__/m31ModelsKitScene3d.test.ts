import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { ByteBuffer } from "flatbuffers"

import { applyImportedModelToScene, createImportedModelLayerAndNode } from "@/components/SceneEditor"
import { KitKind, KitSnapshot } from "@/kits/protocol/kit"
import { encodeKitSnapshot } from "@/kits/wire"
import { DEFAULT_BOARD_SETTINGS, type EditableLayer, type EditableScene } from "@/lib/editorTypes"
import {
  CanvasDocumentSnapshot,
  NodeGltfModelPayload,
  TwinNodePayload,
} from "@/lib/generated/canvas-document/canvas_document"
import { collectDocumentBinaryAssetUrls, serializeCanvasDocument } from "@/lib/twinRenderer"

const MODEL_FORMATS = [
  { fileName: "factory.glb", assetUrl: "/api/project-assets/deadbeef0001/model/gltf-binary" },
  { fileName: "sensor.gltf", assetUrl: "/api/project-assets/deadbeef0002/model/gltf+json" },
  { fileName: "turbine.obj", assetUrl: "/api/project-assets/deadbeef0003/model/obj" },
  { fileName: "bracket.stl", assetUrl: "/api/project-assets/deadbeef0004/model/stl" },
  { fileName: "scan.ply", assetUrl: "/api/project-assets/deadbeef0005/model/ply" },
  { fileName: "gauss.splat", assetUrl: "/api/project-assets/deadbeef0006/application/octet-stream" },
  { fileName: "kit_tree.obj3", assetUrl: "/api/project-assets/deadbeef0007/model/gltf-binary" },
] as const

describe("M3.1 (F10) Editor Model Import & KitKind::Scene3D Pure-FlatBuffers Wire", () => {
  it("emits both 3d-equipment EditableLayer and gltfModel TwinSceneNode across all 3 import branches and 7 formats", () => {
    for (const fmt of MODEL_FORMATS) {
      const { modelLayer, modelNode } = createImportedModelLayerAndNode({
        fileName: fmt.fileName,
        assetUrl: fmt.assetUrl,
        modelId: `id-${fmt.fileName}`,
        existingCuboids: [],
      })
      assert.equal(modelLayer.presetId, "3d-equipment")
      assert.equal(modelLayer.widgetConfig?.content, fmt.assetUrl)
      assert.equal(modelLayer.nodeKind, "gltfModel")
      assert.equal(modelLayer.nodeExt?.modelUrl, fmt.assetUrl)
      assert.equal(modelNode.kind, "gltfModel")
      assert.equal(modelNode.props?.modelUrl, fmt.assetUrl)
      assert.equal(modelNode.props?.gltfUrl, fmt.assetUrl)
      assert.equal(modelNode.props?.fileName, fmt.fileName)
      assert.equal(modelNode.props?.sourceLayerId, modelLayer.id)

      const isGltf = /\.(glb|gltf)$/i.test(fmt.fileName) || /gltf/i.test(fmt.assetUrl)

      // Branch 1: isTwinEditMode = true (static GLB does NOT mount phantom GLTF 剪辑动画 child)
      const twinEditRes = applyImportedModelToScene({
        fileName: fmt.fileName,
        assetUrl: fmt.assetUrl,
        modelId: `twin-${fmt.fileName}`,
        isTwinEditMode: true,
        currentScene: { view: "scene", cuboids: [], nodes: [] },
      })
      assert.equal(twinEditRes.createdNewWhaleTwin, false)
      assert.equal(twinEditRes.nextScene.cuboids.length, 1)
      assert.equal(twinEditRes.nextScene.nodes?.length, 1)
      assert.equal(twinEditRes.nextScene.nodes?.[0]?.kind, "gltfModel")
      assert.equal(twinEditRes.nextScene.nodes?.[0]?.props?.modelUrl, fmt.assetUrl)
      if (isGltf) {
        const animRes = applyImportedModelToScene({
          fileName: fmt.fileName,
          assetUrl: fmt.assetUrl,
          modelId: `twin-anim-${fmt.fileName}`,
          isTwinEditMode: true,
          currentScene: { view: "scene", cuboids: [], nodes: [] },
          extractedGlb: {
            materials: [],
            meshNames: [],
            animationClips: ["Idle"],
          },
        })
        assert.equal(animRes.nextScene.nodes?.length, 2)
        assert.equal(animRes.nextScene.nodes?.[1]?.props?.kitPieceType, "animation")
      }

      // Branch 2: existing 3d-whaletwin on board
      const existingWhale: EditableLayer = {
        id: "whale-existing",
        name: "3D场景",
        category: "3d",
        presetId: "3d-whaletwin",
        center: [0, 0, 0],
        size: [1920, 1, 1080],
        color: [0, 0.54, 1],
        twinScene: { view: "scene", cuboids: [], nodes: [] },
      }
      const existingRes = applyImportedModelToScene({
        fileName: fmt.fileName,
        assetUrl: fmt.assetUrl,
        modelId: `ex-${fmt.fileName}`,
        isTwinEditMode: false,
        currentScene: { view: "board", cuboids: [existingWhale] },
        existingTwin: existingWhale,
      })
      assert.equal(existingRes.createdNewWhaleTwin, false)
      assert.equal(existingRes.editingTwinId, "whale-existing")
      const updatedWhale = existingRes.nextScene.cuboids[0]
      assert.equal(updatedWhale?.twinScene?.cuboids.length, 1)
      assert.equal(updatedWhale?.twinScene?.nodes?.length, 1)
      assert.equal(updatedWhale?.twinScene?.nodes?.[0]?.props?.modelUrl, fmt.assetUrl)

      // Branch 3: fresh board creates new 3d-whaletwin wrapper with both layer & node
      const freshBoard: EditableScene = { view: "board", cuboids: [] }
      const freshRes = applyImportedModelToScene({
        fileName: fmt.fileName,
        assetUrl: fmt.assetUrl,
        modelId: `fresh-${fmt.fileName}`,
        isTwinEditMode: false,
        currentScene: freshBoard,
      })
      assert.equal(freshRes.createdNewWhaleTwin, true)
      assert.equal(freshRes.nextScene.cuboids.length, 1)
      const createdWhale = freshRes.nextScene.cuboids[0]
      assert.equal(createdWhale?.presetId, "3d-whaletwin")
      assert.ok(createdWhale?.twinScene?.cuboids.some((c) => c.id === freshRes.modelLayer.id && c.presetId === "3d-equipment"))
      const importedGltfNode = createdWhale?.twinScene?.nodes?.find((n) => n.id === freshRes.modelNode.id)
      assert.ok(importedGltfNode)
      assert.equal(importedGltfNode.kind, "gltfModel")
      assert.equal(importedGltfNode.props?.modelUrl, fmt.assetUrl)
    }
  })

  it("round-trips imported gltfModel TwinSceneNode and extensionless project-assets URLs through FlatBuffers DTCD", () => {
    const extensionlessCases = [
      {
        fileName: "turbine.obj",
        assetUrl: "/api/project-assets/sha256obj/model/obj",
      },
      {
        fileName: "bracket.stl",
        assetUrl: "/api/project-assets/sha256stl/model/stl",
      },
      {
        fileName: "scan.ply",
        assetUrl: "/api/project-assets/sha256ply/model/ply",
      },
      {
        fileName: "substation.splat",
        assetUrl: "/api/project-assets/sha256splat/application/octet-stream",
      },
    ]

    for (const tc of extensionlessCases) {
      const imported = applyImportedModelToScene({
        fileName: tc.fileName,
        assetUrl: tc.assetUrl,
        modelId: `equip-${tc.fileName}`,
        isTwinEditMode: false,
        currentScene: { view: "board", cuboids: [] },
      })

      const docInput = {
        mode: "preview" as const,
        activeRole: "board" as const,
        activeBoard: {
          id: "board-main",
          name: "Board",
          scene: imported.nextScene,
          settings: DEFAULT_BOARD_SETTINGS,
        },
      }

      const collected = collectDocumentBinaryAssetUrls(docInput)
      assert.equal(collected.get(tc.assetUrl), tc.assetUrl)

      const { snapshot, binaryAssetUrls } = serializeCanvasDocument(docInput)
      assert.equal(binaryAssetUrls.get(tc.assetUrl), tc.assetUrl)

      const snap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot))
      const whaleLayer = snap.activeBoard()?.layers(0)
      assert.ok(whaleLayer)
      const twinDoc = whaleLayer.twinScene()?.twinScene()
      assert.ok(twinDoc)
      assert.ok(twinDoc.nodesLength() >= 1)
      let matchedGltfUrl: string | null = null
      for (let ni = 0; ni < twinDoc.nodesLength(); ni += 1) {
        const fbNode = twinDoc.nodes(ni)
        if (fbNode?.payloadType() === TwinNodePayload.NodeGltfModelPayload) {
          const gltfPayload = fbNode.payload(new NodeGltfModelPayload())
          matchedGltfUrl = gltfPayload?.modelUrl() ?? null
        }
      }
      assert.equal(matchedGltfUrl, tc.assetUrl)
    }
  })

  it("encodes KitKind::Scene3D DTKT snapshot natively without JSON fallback", () => {
    const kitLayer = {
      id: "city-builder-1",
      name: "智慧园区",
      category: "3d",
      presetId: "kit-3d",
      center: [0, 0, 0],
      size: [1280, 1, 720],
      color: [0, 0.54, 1],
      kit: {
        widgetType: "widget.3d.city-builder",
        source: {
          type: "widget.3d.city-builder",
          options: {
            shouldLoad: true,
            "cover-path": "./kits/assets/cover.webp",
          },
          pieces: [
            {
              uid: "cam-1",
              type: "arc-rotate-camera",
              name: "MainCam",
              options: { alpha: 1.0, beta: 1.1, radius: 42 },
              pieces: [],
            },
            {
              uid: "bldg-1",
              type: "gltf",
              name: "Factory",
              options: {
                model: { __opt_type: "file", relativePath: "./kits/assets/factory.glb" },
                "ssr-enabled": true,
              },
              pieces: [],
            },
            {
              uid: "ground-1",
              type: "ground",
              name: "Ground",
              options: {
                clip: true,
                "affect-targets": [{ elementPath: ["bldg-1"] }],
              },
              pieces: [],
            },
          ],
        },
      },
    } as unknown as EditableLayer

    const encoded = encodeKitSnapshot(kitLayer)
    assert.ok(encoded)
    assert.equal(
      encoded.binaryAssetUrls.get("/kits/assets/factory.glb"),
      "/kits/assets/factory.glb",
    )

    const kitSnap = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encoded.snapshot))
    assert.equal(kitSnap.kind(), KitKind.Scene3D)
    const s3d = kitSnap.scene3d()
    assert.ok(s3d)
    assert.equal(s3d.widgetType(), "widget.3d.city-builder")
    assert.equal(s3d.piecesLength(), 3)
    assert.equal(s3d.pieces(1)?.pieceType(), "gltf")
    assert.equal(s3d.pieces(2)?.pieceType(), "ground")
  })
})
