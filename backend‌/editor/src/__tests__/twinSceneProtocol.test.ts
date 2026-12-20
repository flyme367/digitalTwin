import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"
import { fileURLToPath } from "node:url"
import { Builder, ByteBuffer } from "flatbuffers"

import { normalizeSceneCharts } from "@/lib/chartDocuments"
import { BUILTIN_PRESETS, createDefaultTwinScene, DEFAULT_BOARD_SETTINGS } from "@/lib/editorTypes"
import {
  CanvasBoard,
  CanvasDocumentSnapshot,
  RgbT,
  SceneView,
  type NodeGltfModelPayloadT,
  TwinLegacyCuboidT,
  TwinNodeKind,
  TwinNodePayload,
  type TwinPropStrT,
  TwinPropValue,
  TwinSceneDocumentT,
  Vec3T,
} from "@/lib/generated/canvas-document/canvas_document"
import {
  CanvasEventSnapshot,
  EventKind,
  TelemetryWarningCode,
} from "@/lib/generated/canvas-event/canvas_event"
import { EventVec3 } from "@/lib/generated/canvas-event/event-vec3"
import { PublishedBoard, PublishedProject } from "@/lib/generated/published-project/published_project"
import { kitPiecesToTwinSceneDocument } from "@/lib/kitScene3dBridge"
import { createDefaultTwinSkySettings } from "@/lib/twinSceneTypes"
import { hasTemporaryProjectAssets } from "@/lib/projectAssets"
import type { Project, ProjectBoard, Scene } from "@/lib/projects"
import { compilePublishedProject, decodePublishedProject, encodeRuntimeValue } from "@/lib/publishedProject"
import {
  clampWidgetCropBounds,
  computeWidgetViewportRect,
  decodeCanvasEvent,
  serializeCanvasDocument,
} from "@/lib/twinRenderer"
import {
  decodeCanvasDocumentToBoard,
  decodeTwinNodePayload,
  encodeTwinNodePayload,
} from "@/lib/twinSceneWire"
import {
  decodeDataParseResponse,
  decodeDataProxyRequest,
  decodeDataProxyResponse,
  decodeDataStreamFrame,
  encodeDataParseRequest,
  encodeDataProxyRequest,
  encodeDataProxyResponse,
  encodeDataStreamFrame,
  type DataProxyAuth,
  type ParseFormat,
} from "@/lib/dataFeedWire"
import { createStreamSubscription, executeDataSource } from "@/lib/dataEngine"
import {
  decodeAssetUpload,
  decodeDtpcOk,
  decodeProjectDetail,
  decodeProjectExportResp,
  decodeProjectList,
  decodeTemplateCatalog,
  encodeProjectExportReq,
  encodeProjectImportReq,
  encodeProjectTrashActionReq,
  encodeProjectUpsert,
} from "@/lib/projectCatalogWire"
import {
  CatalogMessageKind,
  ProjectCatalogEnvelope,
  ProjectDetailMsg,
  ProjectEntryKind,
  ProjectExportRespMsg,
  ProjectListMsg,
  ProjectRecordMeta,
  ProjectTemplateCatalogMsg,
  ProjectTemplateItem,
  ProjectTrashAction,
  AssetUploadMsg,
  TemplateCategoryKind,
} from "@/lib/generated/project-catalog/project_catalog"
import {
  DataFeedEnvelope,
  DataFeedEnvelopeT,
  DataFeedKind,
  DataParseResponseMsgT,
  DataParsedTableT,
  DataRowT,
  DataValueKind,
  DataValueT,
} from "@/lib/generated/data-feed/data_feed"
import type { TwinNodeKind as TwinNodeKindName } from "@/lib/twinSceneTypes"
import { kitCatalog } from "@/kits/catalog"
import { importKitToLayers } from "@/kits/importer"
import { KitKind, KitSnapshot } from "@/kits/protocol/kit"
import type { KitCatalogEntry, ReferenceKitWidget } from "@/kits/types"
import { decodeKitScene3dPayload, encodeKitSnapshot } from "@/kits/wire"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../../../..")
const BACKEND_ROOT = path.join(REPO_ROOT, "backend\u200c")
const KITS_ROOT = path.join(BACKEND_ROOT, "kits")

function readTemplateFromDisk(entry: KitCatalogEntry): ReferenceKitWidget {
  const tplPath = path.join(KITS_ROOT, "templates", path.basename(entry.template))
  return JSON.parse(fs.readFileSync(tplPath, "utf8")) as ReferenceKitWidget
}

function mustKit(prefix: string): KitCatalogEntry {
  const entry = kitCatalog.find((item) => item.id === prefix || item.id.startsWith(`${prefix}-`))
  assert.ok(entry, `Expected kit catalog entry ${prefix}`)
  return entry
}

describe("M1.2 Unified 3D Protocol (DTCD / DTEV / DTKT / DTPJ)", () => {
  it("promotes wire-only V1 cuboids to editable V2 nodes before writing a new snapshot", () => {
    const builder = new Builder(256)
    const oldDocument = new TwinSceneDocumentT(1, null, null, [], [], [], [
      new TwinLegacyCuboidT("old-box", "原场景", "3d", "3d-building",
        new Vec3T(1, 2, 3), new Vec3T(4, 5, 6), new RgbT(1, 0, 0), true, 12, true, 0.75),
    ]).pack(builder)
    const id = builder.createString("board-v1")
    CanvasBoard.startCanvasBoard(builder)
    CanvasBoard.addId(builder, id)
    CanvasBoard.addView(builder, SceneView.Scene)
    CanvasBoard.addTwinScene(builder, oldDocument)
    const board = CanvasBoard.endCanvasBoard(builder)
    CanvasDocumentSnapshot.startCanvasDocumentSnapshot(builder)
    CanvasDocumentSnapshot.addActiveBoard(builder, board)
    CanvasDocumentSnapshot.finishCanvasDocumentSnapshotBuffer(builder, CanvasDocumentSnapshot.endCanvasDocumentSnapshot(builder))
    const read = decodeCanvasDocumentToBoard(builder.asUint8Array())!
    assert.equal(read.scene.schemaVersion, 2)
    assert.deepEqual(read.scene.cuboids, [])
    assert.equal(read.scene.nodes?.length, 1)
    const node = read.scene.nodes![0]
    assert.equal(node.id, "old-box")
    assert.deepEqual(node.position, [1, 2, 3])
    assert.deepEqual(node.rotationDeg, [0, -12, 0])
    assert.equal(node.opacity, 0.75)
    assert.equal(node.props?.color, "#ff0000")

    const snapshot = serializeCanvasDocument({ mode: "editor", activeBoard: read })
    const wire = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(new ByteBuffer(snapshot.snapshot))
    assert.equal(wire.activeBoard()?.twinScene()?.schemaVersion(), 2)
    assert.equal(wire.activeBoard()?.twinScene()?.cuboidsLength(), 0)
    assert.equal(wire.activeBoard()?.twinScene()?.nodesLength(), 1)
  })

  it("hydrates default 3D scenes with schemaVersion 2 and preserves legacy cuboids", () => {
    const park = createDefaultTwinScene("3d-whaletwin-park")
    assert.equal(park.schemaVersion, 2)
    assert.ok(park.sceneSettings)
    assert.ok(park.sky)
    assert.ok(Array.isArray(park.cameras) && park.cameras.length > 0)
    assert.ok((park.cuboids?.length ?? 0) > 0)
  })

  it("serializes v2 TwinSceneDocument and TwinNodeExt natively into DTCD FlatBuffers", () => {
    const v2Scene: Scene = {
      view: "scene",
      schemaVersion: 2,
      background: "#131820",
      camera: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
      sceneSettings: {
        worldOrigin: { adaptive: true, lon: 121.47, lat: 31.23, alt: 10 },
        dayNight: { mode: "manual", hour: 15.5, cycleMinutes: 20, timezone: 8 },
        mainCameraId: "cam-main",
        viewportShading: "rendered",
        light3d: { mode: "autoByPerformance", minGpuScore: 60 },
        quality: { aa: "msaa", msaaSamples: 4, resolutionMode: "component", resolutionScale: 1 },
      },
      sky: {
        type: "static",
        hdriUrl: "/kits/assets/sky.hdr",
        sun: { intensity: 1.2, color: "#fff8ea", azimuthDeg: 60, cascades: 3 },
      },
      cameras: [
        {
          id: "cam-main",
          name: "主相机",
          kind: "arcRotate",
          pose: { position: [11, 8.5, 13], target: [0, 0.7, 0] },
          fov: 45,
          near: 0.1,
          far: 5000,
        },
      ],
      materials: [
        {
          id: "mat-1",
          name: "PBR金属",
          kind: "pbr",
          pbr: { albedoColor: "#ffffff", roughness: 0.25, metallic: 0.9, ior: 1.5, alpha: 1 },
        },
      ],
      nodes: [
        {
          id: "node-tower",
          name: "主塔模型",
          kind: "gltfModel",
          materialId: "mat-1",
          position: [0, 0, 0],
          rotationDeg: [0, 90, 0],
          scale: [1, 1, 1],
          props: { gltfUrl: "/api/project-assets/tower.glb" },
        },
      ],
      cuboids: [
        {
          id: "c1",
          name: "主塔",
          center: [0, 1, 0],
          size: [2, 2, 2],
          color: [0.2, 0.6, 1],
          nodeKind: "gltfModel",
          materialId: "mat-1",
          nodeExt: { gltfUrl: "/api/project-assets/tower.glb" },
        },
      ],
      interactions: [
        {
          id: "int-1",
          enabled: true,
          trigger: "objectClick",
          targetNodeId: "node-tower",
          action: "fly-to",
          target: "cam-main",
          delayMs: 0,
        },
      ],
      dataBindings: [
        {
          id: "db-1",
          targetNodeId: "node-tower",
          mode: "lonLatAlt",
          sourceId: "src-1",
          tweenMs: 300,
        },
      ],
      extensions: [
        {
          id: "ext-1",
          targetNodeId: "node-tower",
          name: "onMounted",
          enabled: true,
          code: "return true;",
        },
      ],
    }

    const { snapshot } = serializeCanvasDocument({
      mode: "preview",
      activeBoard: {
        id: "board-v2",
        name: "3D场景",
        scene: v2Scene,
      },
    })

    const bb = new ByteBuffer(snapshot)
    assert.equal(CanvasDocumentSnapshot.bufferHasIdentifier(bb), true)
    const docSnap = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(bb)
    const activeBoard = docSnap.activeBoard()
    assert.ok(activeBoard)
    const twinScene = activeBoard.twinScene()?.unpack()
    assert.ok(twinScene, "Expected native twinScene on CanvasBoard")
    assert.equal(twinScene.schemaVersion, 2)
    assert.equal(twinScene.nodes?.[0]?.id, "node-tower")
    assert.equal(twinScene.materials?.[0]?.id, "mat-1")
    assert.equal(twinScene.nodes?.[0]?.payloadType, TwinNodePayload.NodeGltfModelPayload)
    assert.equal(
      (twinScene.nodes?.[0]?.payload as NodeGltfModelPayloadT | null)?.modelUrl,
      "/api/project-assets/tower.glb",
    )

    const layer = activeBoard.layers(0)
    assert.ok(layer)
    const nodeExt = layer.nodeExt()?.unpack()
    assert.ok(nodeExt, "Expected native nodeExt on CanvasLayer")
    assert.equal(nodeExt.hasNodeKind, true)
    assert.equal(nodeExt.nodeKind, TwinNodeKind.GltfModel)
    assert.equal(nodeExt.materialId, "mat-1")
    assert.equal(nodeExt.payloadType, TwinNodePayload.NodeGltfModelPayload)
    assert.equal(
      (nodeExt.payload as NodeGltfModelPayloadT | null)?.modelUrl,
      "/api/project-assets/tower.glb",
    )
    const gltfProp = nodeExt.extraProps.find((entry) => entry.key === "gltfUrl")
    assert.equal(gltfProp?.valType, TwinPropValue.TwinPropStr)
    assert.equal((gltfProp?.val as TwinPropStrT | null)?.val, "/api/project-assets/tower.glb")
  })

  it("decodes all 12 new DTEV 3D interaction & telemetryUpdated events", () => {
    const buildEvent = (configure: (builder: Builder) => void): Uint8Array => {
      const builder = new Builder(512)
      configure(builder)
      return builder.asUint8Array()
    }

    const bytesList: Uint8Array[] = [
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("n1")
        const idsOff = CanvasEventSnapshot.createIdsVector(b, [b.createString("n1"), b.createString("n2")])
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.LayerSelected)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addIds(b, idsOff)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("n1")
        const mono = b.createString("mono-1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.ObjectClicked)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addCenter(b, EventVec3.createEventVec3(b, 1, 2, 3))
        CanvasEventSnapshot.addHitPoint(b, EventVec3.createEventVec3(b, 1, 2, 3))
        CanvasEventSnapshot.addButton(b, 0)
        CanvasEventSnapshot.addHasButton(b, true)
        CanvasEventSnapshot.addMonomerId(b, mono)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("n1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.ObjectHoverEnter)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("n1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.ObjectHoverLeave)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("mk-mgr")
        const mid = b.createString("mk-1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.MarkerClicked)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addMarkerId(b, mid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("mk-mgr")
        const mid = b.createString("mk-1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.MarkerSelected)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addMarkerId(b, mid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("mk-mgr")
        const mid = b.createString("mk-1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.MarkerDeselected)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addMarkerId(b, mid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("n1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.DistanceNear)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addDistanceM(b, 12.5)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("n1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.DistanceFar)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.addDistanceM(b, 250)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("n1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.FrustumEnter)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const lid = b.createString("twin-1")
        const nid = b.createString("n1")
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.FrustumExit)
        CanvasEventSnapshot.addLayerId(b, lid)
        CanvasEventSnapshot.addNodeId(b, nid)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
      buildEvent((b) => {
        const gpuTier = b.createString("high")
        const warnVec = CanvasEventSnapshot.createWarningsVector(b, [b.createString("draw_calls>1000")])
        const warnCodesVec = CanvasEventSnapshot.createWarningCodesVector(b, [
          TelemetryWarningCode.DrawCallsExceeded,
          TelemetryWarningCode.MercatorClamped,
        ])
        CanvasEventSnapshot.startCanvasEventSnapshot(b)
        CanvasEventSnapshot.addKind(b, EventKind.TelemetryUpdated)
        CanvasEventSnapshot.addFps(b, 60)
        CanvasEventSnapshot.addVisibleLayers(b, 5)
        CanvasEventSnapshot.addTotalLayers(b, 8)
        CanvasEventSnapshot.addDrawCalls(b, 1200)
        CanvasEventSnapshot.addVertices(b, 800_000)
        CanvasEventSnapshot.addMaxTexturePx(b, 2048)
        CanvasEventSnapshot.addGpuTier(b, gpuTier)
        CanvasEventSnapshot.addLight3dActive(b, true)
        CanvasEventSnapshot.addOriginDistanceM(b, 1450)
        CanvasEventSnapshot.addWarnings(b, warnVec)
        CanvasEventSnapshot.addMercatorClamped(b, true)
        CanvasEventSnapshot.addMemoryMb(b, 128.5)
        CanvasEventSnapshot.addWarningCodes(b, warnCodesVec)
        CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b, CanvasEventSnapshot.endCanvasEventSnapshot(b))
      }),
    ]

    const decoded = bytesList.map((bytes) => decodeCanvasEvent(bytes))
    assert.equal(decoded[0]?.type, "layerSelected")
    assert.equal(decoded[1]?.type, "objectClicked")
    if (decoded[1]?.type === "objectClicked") {
      assert.deepEqual(decoded[1].hitPoint, [1, 2, 3])
      assert.equal(decoded[1].button, 0)
      assert.equal(decoded[1].monomerId, "mono-1")
      assert.deepEqual(decoded[1].payload, { button: 0, monomerId: "mono-1" })
    }
    assert.equal(decoded[2]?.type, "objectHoverEnter")
    assert.equal(decoded[3]?.type, "objectHoverLeave")
    assert.equal(decoded[4]?.type, "markerClicked")
    assert.equal(decoded[5]?.type, "markerSelected")
    assert.equal(decoded[6]?.type, "markerDeselected")
    assert.equal(decoded[7]?.type, "distanceNear")
    assert.equal(decoded[8]?.type, "distanceFar")
    assert.equal(decoded[9]?.type, "frustumEnter")
    assert.equal(decoded[10]?.type, "frustumExit")
    assert.equal(decoded[11]?.type, "telemetryUpdated")
    if (decoded[11]?.type === "telemetryUpdated") {
      assert.equal(decoded[11].drawCalls, 1200)
      assert.equal(decoded[11].vertices, 800_000)
      assert.equal(decoded[11].maxTexturePx, 2048)
      assert.equal(decoded[11].gpuTier, "high")
      assert.equal(decoded[11].light3dActive, true)
      assert.equal(decoded[11].mercatorClamped, true)
      assert.equal(decoded[11].memoryMb, 128.5)
      assert.deepEqual(decoded[11].warnings, ["draw_calls>1000"])
      assert.deepEqual(decoded[11].warningCodes, [
        TelemetryWarningCode.DrawCallsExceeded,
        TelemetryWarningCode.MercatorClamped,
      ])
    }
  })

  it("roundtrips KitKind.Scene3D DTKT native scene3d on star-blue-079 and glazed-gold-075 (>4KB)", () => {
    for (const kitId of ["star-blue-079", "glazed-gold-075"]) {
      const entry = mustKit(kitId)
      const tpl = readTemplateFromDisk(entry)
      const layers = importKitToLayers(entry, tpl, { boardWidthPx: 1920, boardHeightPx: 1080 })
      const scene3dLayer = layers.find((l) => l.kit?.widgetType === "widget.3d.city-builder")
      assert.ok(scene3dLayer, `Expected widget.3d.city-builder layer in ${kitId}`)

      const encoded = encodeKitSnapshot(scene3dLayer)
      assert.ok(encoded, `Expected DTKT snapshot for ${kitId}`)
      assert.ok(
        encoded.snapshot.byteLength > 4096,
        `Expected full untruncated DTKT snapshot > 4096 bytes for ${kitId}, got ${encoded.snapshot.byteLength}`,
      )
      const unpacked = KitSnapshot.getRootAsKitSnapshot(new ByteBuffer(encoded.snapshot)).unpack()
      assert.equal(unpacked.kind, KitKind.Scene3D)
      assert.ok(
        typeof unpacked.fill?.bgImageKey === "string" && unpacked.fill.bgImageKey.startsWith("/kits/"),
        `Expected /kits/ bgImageKey for ${kitId}`,
      )
      assert.ok(unpacked.scene3d, `Expected native KitScene3dT for ${kitId}`)
      assert.equal(unpacked.scene3d.widgetType, "widget.3d.city-builder")
      assert.ok(unpacked.scene3d.pieces.length > 0, `Expected native Scene3D pieces for ${kitId}`)
      const parsed = decodeKitScene3dPayload(unpacked.scene3d)
      assert.ok(parsed, `Expected decoded KitScene3dPayload for ${kitId}`)
      assert.equal(parsed.widgetType, "widget.3d.city-builder")
      assert.ok(Array.isArray(parsed.pieces) && parsed.pieces.length > 0)

      const bridged = kitPiecesToTwinSceneDocument({
        options: parsed.options,
        pieces: parsed.pieces,
      })
      assert.equal(bridged.schemaVersion, 2)
      assert.ok((bridged.nodes?.length ?? 0) > 0, `Expected bridged 3D nodes for ${kitId}`)
    }
  })

  it("roundtrips DTPJ compilePublishedProject -> decodePublishedProject with v2 TwinSceneDocument intact", async () => {
    const boardId = "11111111-1111-4111-8111-111111111111"
    const v2 = createDefaultTwinScene("3d-whaletwin-park")
    v2.nodes = [
      {
        id: "n-building",
        name: "办公塔楼",
        kind: "gltfModel",
        props: { gltfUrl: "/api/project-assets/building.glb" },
      },
    ]
    const boards: ProjectBoard[] = [
      {
        id: boardId,
        name: "主看板",
        scene: {
          view: "board",
          background: "#1c222a",
          cuboids: [
            {
              id: "twin-layer",
              name: "鲸孪生",
              category: "3d",
              presetId: "3d-whaletwin-park",
              center: [0, 0, 0],
              size: [16, 1, 9],
              color: [0, 0.54, 1],
              twinScene: v2,
            },
          ],
        },
      },
    ]

    const blob = compilePublishedProject({
      id: boardId,
      name: "V2 孪生发布",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: boards[0].scene,
      boards,
      draftRevision: null,
      publishedHash: null,
      createdAt: "2026-11-30T00:00:00Z",
      updatedAt: "2026-11-30T00:00:00Z",
      publishedSlug: null,
    })
    const decoded = decodePublishedProject(await blob.arrayBuffer())
    const rtTwin = decoded.boards?.[0]?.scene.cuboids?.[0]?.twinScene
    assert.ok(rtTwin)
    assert.equal(rtTwin.schemaVersion, 2)
    assert.equal(rtTwin.nodes?.[0]?.id, "n-building")
    assert.equal(rtTwin.sceneSettings?.mainCameraId, "cam-main")
  })

  it("handles cuboids-omitted v2 nodes-only Scene across normalizeSceneCharts, mapSceneAssets, compilePublishedProject, and decodePublishedProject", async () => {
    const boardId = "22222222-2222-4222-8222-222222222222"
    const nodesOnlyScene: Scene = {
      view: "scene",
      schemaVersion: 2,
      background: "#131820",
      sceneSettings: {
        worldOrigin: { adaptive: false, lon: 120.15, lat: 30.28, alt: 0 },
      },
      nodes: [
        {
          id: "n-only-1",
          name: "主模型",
          kind: "gltfModel",
          props: { gltfUrl: "/api/project-assets/tower.glb" },
        },
      ],
    }

    const normalized = normalizeSceneCharts(nodesOnlyScene)
    assert.ok(Array.isArray(normalized.cuboids))
    assert.equal(normalized.cuboids.length, 0)
    assert.equal(normalized.nodes?.[0]?.id, "n-only-1")

    const projectWithTempAsset: Project = {
      id: boardId,
      name: "V2 Nodes Only",
      kind: "project",
      folderId: null,
      tags: [],
      templateId: null,
      scene: {
        ...nodesOnlyScene,
        nodes: [
          {
            id: "n-temp",
            name: "临时模型",
            kind: "gltfModel",
            props: { gltfUrl: "blob:https://local.test/1234" },
          },
        ],
      },
      draftRevision: null,
      publishedHash: null,
      createdAt: "2026-11-30T00:00:00Z",
      updatedAt: "2026-11-30T00:00:00Z",
      publishedSlug: null,
    }
    assert.equal(hasTemporaryProjectAssets(projectWithTempAsset), true)

    const compiledBlob = compilePublishedProject({
      ...projectWithTempAsset,
      scene: nodesOnlyScene,
      boards: [{ id: boardId, name: "主场景", scene: nodesOnlyScene }],
    })
    const decodedCompiled = decodePublishedProject(await compiledBlob.arrayBuffer())
    assert.equal(decodedCompiled.boards?.[0]?.scene.nodes?.[0]?.id, "n-only-1")
    assert.deepEqual(decodedCompiled.boards?.[0]?.scene.cuboids, [])

    // Also simulate a Rust-built DTPJ whose runtime omits the `cuboids` field entirely
    const builder = new Builder(2048)
    const { snapshot } = serializeCanvasDocument({
      mode: "published",
      activeBoard: { id: boardId, name: "Rust Nodes Only", scene: nodesOnlyScene },
    })
    const bIdOff = builder.createString(boardId)
    const bNameOff = builder.createString("Rust Nodes Only")
    const canvasOff = PublishedBoard.createCanvasSnapshotVector(builder, snapshot)
    const boardOff = PublishedBoard.createPublishedBoard(builder, bIdOff, bNameOff, canvasOff, 0)
    const runtimeOff = encodeRuntimeValue(builder, nodesOnlyScene, 0)
    const pNameOff = builder.createString("Rust DTPJ")
    const boardsVec = PublishedProject.createBoardsVector(builder, [boardOff])
    const runtimeVec = PublishedProject.createRuntimeVector(builder, [runtimeOff])
    PublishedProject.startPublishedProject(builder)
    PublishedProject.addName(builder, pNameOff)
    PublishedProject.addBoards(builder, boardsVec)
    PublishedProject.addRuntime(builder, runtimeVec)
    PublishedProject.finishPublishedProjectBuffer(builder, PublishedProject.endPublishedProject(builder))

    const rawBytes = Uint8Array.from(builder.asUint8Array())
    const decodedRustLike = decodePublishedProject(rawBytes.buffer)
    assert.equal(decodedRustLike.boards?.[0]?.scene.nodes?.[0]?.id, "n-only-1")
    assert.deepEqual(decodedRustLike.boards?.[0]?.scene.cuboids, [])
  })

  it("confirms backend/publish/dist/charts.js excludes React and kit JSON catalogs", () => {
    const chartsJsPath = path.join(BACKEND_ROOT, "publish/dist/charts.js")
    assert.ok(fs.existsSync(chartsJsPath), `Missing built charts.js at ${chartsJsPath}`)
    const bundle = fs.readFileSync(chartsJsPath, "utf8")
    assert.ok(bundle.length > 0, "charts.js should not be empty")
    for (const token of [
      "react-dom",
      "referenceKits",
      "kitOptionDefinitions",
      "kitPieceOptionDefinitions",
      "智慧城市IOC套件",
    ]) {
      assert.equal(bundle.includes(token), false, `charts.js must not include ${token}`)
    }
  })

  it("roundtrips all 30 TwinNodePayload variants and decodes DTCD board without RuntimeValue", () => {
    const kinds: [TwinNodeKindName, Record<string, unknown>][] = [
      ["transformGroup", { kitPieceType: "gate", collapsed: true }],
      ["gltfModel", { modelUrl: "/assets/pump.glb", activeClip: "run" }],
      ["primitive", { shape: "sphere", radius: 2, subdivisions: 24 }],
      ["instancedMesh", { sourceModelUrl: "/assets/tree.glb", lodDistance: 120 }],
      ["parametricLine", { lineKind: "dashed", color: "#00ff88", width: 2 }],
      ["gisImagery", { provider: "wmts", urlTemplate: "https://t.example.com/{z}/{x}/{y}.png" }],
      ["gisTerrain", { provider: "cesiumTerrain", url: "https://terrain.example.com/" }],
      ["tiles3d", { tilesetUrl: "/kits/city/tileset.json", cacheMb: 256 }],
      ["gisVector", { format: "geojson", url: "/assets/roads.geojson" }],
      ["water", { waterKind: "lake", waveKind: "fft", sizeX: 80 }],
      ["shallowWater", { simWidth: 40, simLength: 40, foamEnabled: true }],
      ["terrain", { width: 200, height: 200, heightmapUrl: "/assets/dem.png" }],
      ["vegetationBrush", { brushRadius: 6, density: 1.5 }],
      ["materialBrush", { brushRadius: 3, targetMaterialId: "mat-1" }],
      ["marker", { markerKey: "sensor", carouselIntervalSec: 4 }],
      ["flyline", { straight: true, thickness: 0.3 }],
      ["fence", { height: 5, hasPipe: true }],
      ["pipeline", { radius: 0.4, uvSpeed: 2 }],
      ["streamer", { width: 1.5, direction: "reverse" }],
      ["polygon", { color: "#38bdf8", thickness: 0.5 }],
      ["heatmap", { mode: "bar3d", radius: 8 }],
      ["videoFusion", { kind: "plane", videoUrl: "https://media.example.com/v.m3u8" }],
      ["militaryPlot", { symbolKind: "arrow", animated: true }],
      ["pathAnimation", { targetNodeId: "n1", trailKind: "pipe", speed: 2 }],
      ["layerAnimation", { targetBuildingId: "b1", selectMode: "drawerPull" }],
      ["explodeAnimation", { targetGroupId: "g1", distanceFactor: 2 }],
      ["carouselAnimation", { targetNodeIds: ["n1", "n2"], intervalSec: 5 }],
      ["particleSystem", { emitterShape: "cone", emitRate: 60 }],
      ["spotLight", { intensity: 12, coneRadius: 30 }],
      ["pointLight", { intensity: 8, rangeM: 25 }],
    ]
    assert.equal(kinds.length, 30)

    const nodes = kinds.map(([kind, props], idx) => {
      const [unionType, payloadObj] = encodeTwinNodePayload(kind, props)
      assert.notEqual(unionType, TwinNodePayload.NONE, `Expected non-NONE payload for ${kind}`)
      const decoded = decodeTwinNodePayload(unionType, payloadObj)
      assert.ok(Object.keys(decoded).length > 0, `Expected decoded fields for ${kind}`)
      return {
        id: `n-${idx}`,
        name: kind,
        kind,
        props,
      }
    })

    const { snapshot } = serializeCanvasDocument({
      mode: "published",
      activeBoard: {
        id: "33333333-3333-4333-8333-333333333333",
        name: "30 Payloads",
        scene: {
          view: "scene",
          schemaVersion: 2,
          nodes,
        },
      },
    })
    const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decodedBoard)
    assert.equal(decodedBoard.scene.nodes?.length, 30)
    assert.equal(decodedBoard.scene.nodes?.[1]?.props?.modelUrl, "/assets/pump.glb")
  })

  it("roundtrips DTDF proxy, parse, and stream FlatBuffers envelopes", () => {
    const reqBytes = encodeDataProxyRequest({
      url: "https://api.example.com/telemetry",
      method: "POST",
      headers: { "X-Env": "prod" },
      query: { site: "park" },
      auth: { type: "bearer", token: "tok-123" },
      body: { ping: true },
      parseFormat: "json",
    })
    const decodedReq = decodeDataProxyRequest(reqBytes)
    assert.equal(decodedReq.url, "https://api.example.com/telemetry")
    assert.equal(decodedReq.method, "POST")
    assert.equal(decodedReq.headers?.["X-Env"], "prod")

    const respBytes = encodeDataProxyResponse({
      status: 200,
      headers: { "content-type": "application/json" },
      bodyJson: { rows: [{ name: "CPU", value: 88 }] },
      elapsedMs: 12,
    })
    const decodedResp = decodeDataProxyResponse(respBytes)
    assert.equal(decodedResp.status, 200)
    assert.deepEqual(decodedResp.bodyJson, { rows: [{ name: "CPU", value: 88 }] })

    const parseReqBytes = encodeDataParseRequest({
      format: "csv",
      filename: "data.csv",
      contentText: "a,b\n1,2\n",
      headerRow: true,
    })
    assert.ok(parseReqBytes.byteLength > 8)

    const table = new DataParsedTableT(
      [],
      null,
      ["k", "v"],
      [new DataRowT([new DataValueT(DataValueKind.Text, false, 0n, 0, "ok"), new DataValueT(DataValueKind.Int, false, 7n)])],
    )
    const parseEnv = new DataFeedEnvelopeT(DataFeedKind.ParseResponse, null, null, null, new DataParseResponseMsgT(table))
    const fb = new Builder(256)
    const root = parseEnv.pack(fb)
    DataFeedEnvelope.finishDataFeedEnvelopeBuffer(fb, root)
    const parsedTbl = decodeDataParseResponse(fb.asUint8Array())
    assert.deepEqual(parsedTbl.columns, ["k", "v"])
    assert.equal(parsedTbl.rows[0]?.v, 7)

    const frameBytes = encodeDataStreamFrame({
      sourceId: "feed-ws-1",
      sequence: 9,
      timestampMs: 1_700_000_000_000,
      mode: "append",
      payload: { temp: 36.5 },
    })
    const frame = decodeDataStreamFrame(frameBytes)
    assert.equal(frame.sourceId, "feed-ws-1")
    assert.equal(frame.sequence, 9)
    assert.deepEqual(frame.payload, { temp: 36.5 })
  })

  it("roundtrips DTPC catalog messages and DTPJ DeploymentSettings without JSON", async () => {
    const boardId = "44444444-4444-4444-8444-444444444444"
    const dtpjBlob = compilePublishedProject({
      id: boardId,
      name: "部署测试项目",
      kind: "project",
      folderId: null,
      tags: ["3d"],
      templateId: null,
      scene: { view: "board", cuboids: [] },
      boards: [{ id: boardId, name: "主看板", scene: { view: "board", cuboids: [] } }],
      draftRevision: "rev-1",
      publishedHash: null,
      createdAt: "2026-11-30T00:00:00Z",
      updatedAt: "2026-11-30T00:00:00Z",
      publishedSlug: "slug-deploy",
      exportedAtMs: 1_700_000_123_000,
      deployment: {
        watermarkEnabled: true,
        watermarkText: "保密",
        accessMode: "iframeWhitelist",
        iframeWhitelist: ["https://portal.example.com"],
        cloudRenderEnabled: true,
        cloudMaxConcurrency: 8,
        projectCode: "PRJ-01",
      },
      assets: [{ key: "tex-1", url: "/api/project-assets/abc/image/png", byteLen: 1024 }],
    })
    const dtpjBytes = new Uint8Array(await dtpjBlob.arrayBuffer())
    const decodedDtpj = decodePublishedProject(dtpjBytes.buffer)
    assert.equal(decodedDtpj.projectId, boardId)
    assert.equal(decodedDtpj.publishedSlug, "slug-deploy")
    assert.equal(decodedDtpj.deployment?.watermarkText, "保密")
    assert.equal(decodedDtpj.deployment?.accessMode, "iframeWhitelist")
    assert.equal(decodedDtpj.assets?.[0]?.byteLen, 1024)

    const upsertBytes = encodeProjectUpsert({
      name: "新建项目",
      kind: "project",
      folderId: null,
      tags: ["园区"],
      templateId: "industrial-park",
      dtpjSnapshot: dtpjBytes,
    })
    assert.equal(String.fromCharCode(...upsertBytes.slice(4, 8)), "DTPC")

    const b = new Builder(1024)
    const idOff = b.createString(boardId)
    const nameOff = b.createString("部署测试项目")
    const snapOff = ProjectDetailMsg.createDtpjSnapshotVector(b, dtpjBytes)
    const metaOff = ProjectRecordMeta.createProjectRecordMeta(b, idOff, nameOff, ProjectEntryKind.Project, 0, 0, 0, 0, 0, 0, 0n, 0n, 0, 0n, 0n, 0)
    const detailOff = ProjectDetailMsg.createProjectDetailMsg(b, metaOff, snapOff)
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(b)
    ProjectCatalogEnvelope.addKind(b, CatalogMessageKind.ProjectDetail)
    ProjectCatalogEnvelope.addProjectDetail(b, detailOff)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      b,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
    )
    const detail = decodeProjectDetail(b.asUint8Array().slice().buffer)
    assert.equal(detail.id, boardId)
    assert.equal(detail.boards?.length, 1)

    const bList = new Builder(512)
    const mOff = ProjectRecordMeta.createProjectRecordMeta(bList, bList.createString(boardId), bList.createString("项目A"), ProjectEntryKind.Project, 0, 0, 0, 0, 0, 0, 0n, 0n, 0, 0n, 0n, 0)
    const lOff = ProjectListMsg.createProjectListMsg(bList, ProjectListMsg.createItemsVector(bList, [mOff]))
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(bList)
    ProjectCatalogEnvelope.addKind(bList, CatalogMessageKind.ProjectList)
    ProjectCatalogEnvelope.addProjectList(bList, lOff)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      bList,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(bList),
    )
    assert.equal(decodeProjectList(bList.asUint8Array().slice().buffer)[0]?.name, "项目A")

    const bTpl = new Builder(1024)
    const tSnap = ProjectTemplateItem.createDtpjSnapshotVector(bTpl, dtpjBytes)
    const tItem = ProjectTemplateItem.createProjectTemplateItem(
      bTpl,
      bTpl.createString("industrial-park"),
      TemplateCategoryKind.Twin,
      bTpl.createString("园区沙盘"),
      0,
      0,
      tSnap,
    )
    const tCat = ProjectTemplateCatalogMsg.createProjectTemplateCatalogMsg(
      bTpl,
      ProjectTemplateCatalogMsg.createTemplatesVector(bTpl, [tItem]),
    )
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(bTpl)
    ProjectCatalogEnvelope.addKind(bTpl, CatalogMessageKind.TemplateCatalog)
    ProjectCatalogEnvelope.addTemplateCatalog(bTpl, tCat)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      bTpl,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(bTpl),
    )
    const tpls = decodeTemplateCatalog(bTpl.asUint8Array().slice().buffer)
    assert.equal(tpls[0]?.category, "twin")

    const bAsset = new Builder(256)
    const aMsg = AssetUploadMsg.createAssetUploadMsg(
      bAsset,
      bAsset.createString("/api/project-assets/deadbeef/image/png"),
      bAsset.createString("deadbeef"),
      bAsset.createString("deadbeef"),
      256n,
      bAsset.createString("image/png"),
    )
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(bAsset)
    ProjectCatalogEnvelope.addKind(bAsset, CatalogMessageKind.AssetUpload)
    ProjectCatalogEnvelope.addAssetUpload(bAsset, aMsg)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      bAsset,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(bAsset),
    )
    const assetRes = decodeAssetUpload(bAsset.asUint8Array().slice().buffer)
    assert.equal(assetRes.url, "/api/project-assets/deadbeef/image/png")
    assert.equal(assetRes.byteLen, 256)

    // M2 DTPC extensions: deletedAtMs hydration, 5 TemplateCategoryKind values,
    // ProjectTrashActionReq, ProjectImportReq, ProjectExportReq/Resp, and Ok envelope
    const bTrash = new Builder(512)
    const deletedMs = 1_700_000_000_123n
    const mActive = ProjectRecordMeta.createProjectRecordMeta(
      bTrash,
      bTrash.createString("active-1"),
      bTrash.createString("正常项目"),
      ProjectEntryKind.Project,
      0,
      0,
      0,
      0,
      0,
      0,
      1000n,
      2000n,
      0,
      0n,
      0n,
      0,
    )
    const mDeleted = ProjectRecordMeta.createProjectRecordMeta(
      bTrash,
      bTrash.createString("trash-1"),
      bTrash.createString("回收站项目"),
      ProjectEntryKind.Project,
      0,
      0,
      0,
      0,
      0,
      0,
      1000n,
      2000n,
      0,
      deletedMs,
      0n,
      0,
    )
    const trashListOff = ProjectListMsg.createProjectListMsg(
      bTrash,
      ProjectListMsg.createItemsVector(bTrash, [mActive, mDeleted]),
    )
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(bTrash)
    ProjectCatalogEnvelope.addKind(bTrash, CatalogMessageKind.ProjectList)
    ProjectCatalogEnvelope.addProjectList(bTrash, trashListOff)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      bTrash,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(bTrash),
    )
    const decodedList = decodeProjectList(bTrash.asUint8Array().slice().buffer)
    assert.equal(decodedList[0]?.deletedAt, null)
    assert.equal(decodedList[1]?.deletedAt, new Date(Number(deletedMs)).toISOString())

    const bCats = new Builder(2048)
    const catSnap = ProjectTemplateItem.createDtpjSnapshotVector(bCats, dtpjBytes)
    const catSpecs: Array<[string, TemplateCategoryKind, string]> = [
      ["tpl-vis", TemplateCategoryKind.Visualization, "大屏"],
      ["tpl-twin", TemplateCategoryKind.Twin, "孪生"],
      ["tpl-phys", TemplateCategoryKind.Physics, "物理仿真"],
      ["tpl-gis", TemplateCategoryKind.GisMap, "GIS地图"],
      ["tpl-bi", TemplateCategoryKind.BiReport, "BI报表"],
    ]
    const catItems = catSpecs.map(([id, cat, name]) =>
      ProjectTemplateItem.createProjectTemplateItem(
        bCats,
        bCats.createString(id),
        cat,
        bCats.createString(name),
        0,
        0,
        catSnap,
      ),
    )
    const catMsg = ProjectTemplateCatalogMsg.createProjectTemplateCatalogMsg(
      bCats,
      ProjectTemplateCatalogMsg.createTemplatesVector(bCats, catItems),
    )
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(bCats)
    ProjectCatalogEnvelope.addKind(bCats, CatalogMessageKind.TemplateCatalog)
    ProjectCatalogEnvelope.addTemplateCatalog(bCats, catMsg)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      bCats,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(bCats),
    )
    const decodedCats = decodeTemplateCatalog(bCats.asUint8Array().slice().buffer)
    assert.deepEqual(
      decodedCats.map((t) => t.category),
      ["visualization", "twin", "physics", "gis_map", "bi_report"],
    )

    for (const [action, expectedWire] of [
      ["restore", ProjectTrashAction.Restore],
      ["purge", ProjectTrashAction.Purge],
      ["empty_trash", ProjectTrashAction.EmptyTrash],
    ] as const) {
      const reqBytes = encodeProjectTrashActionReq({ action, projectId: boardId })
      const env = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(new ByteBuffer(reqBytes))
      assert.equal(env.kind(), CatalogMessageKind.ProjectTrashActionReq)
      assert.equal(env.projectTrashActionReq()?.action(), expectedWire)
      assert.equal(env.projectTrashActionReq()?.projectId(), boardId)
    }

    const impReqBytes = encodeProjectImportReq({
      dtpjBytes,
      restoreDynamicSources: false,
      name: "导入验证项目",
    })
    const impEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(new ByteBuffer(impReqBytes))
    assert.equal(impEnv.kind(), CatalogMessageKind.ProjectImportReq)
    assert.equal(impEnv.projectImportReq()?.restoreDynamicSources(), false)
    assert.equal(impEnv.projectImportReq()?.name(), "导入验证项目")
    assert.deepEqual(impEnv.projectImportReq()?.dtpjBytesArray(), dtpjBytes)

    const expReqBytes = encodeProjectExportReq({
      projectId: boardId,
      convertDynamicToStatic: true,
    })
    const expReqEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(new ByteBuffer(expReqBytes))
    assert.equal(expReqEnv.kind(), CatalogMessageKind.ProjectExportReq)
    assert.equal(expReqEnv.projectExportReq()?.projectId(), boardId)
    assert.equal(expReqEnv.projectExportReq()?.convertDynamicToStatic(), true)

    const bExpResp = new Builder(1024)
    const expRespBytesOff = ProjectExportRespMsg.createDtpjBytesVector(bExpResp, dtpjBytes)
    const expRespFileOff = bExpResp.createString("导出验证.dtpj")
    const expRespMsg = ProjectExportRespMsg.createProjectExportRespMsg(
      bExpResp,
      expRespBytesOff,
      expRespFileOff,
    )
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(bExpResp)
    ProjectCatalogEnvelope.addKind(bExpResp, CatalogMessageKind.ProjectExportResp)
    ProjectCatalogEnvelope.addProjectExportResp(bExpResp, expRespMsg)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      bExpResp,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(bExpResp),
    )
    const expResp = decodeProjectExportResp(bExpResp.asUint8Array().slice().buffer)
    assert.equal(expResp.filename, "导出验证.dtpj")
    assert.deepEqual(expResp.dtpjBytes, dtpjBytes)

    const bOk = new Builder(64)
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(bOk)
    ProjectCatalogEnvelope.addKind(bOk, CatalogMessageKind.Ok)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      bOk,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(bOk),
    )
    decodeDtpcOk(bOk.asUint8Array().slice().buffer)

    const bErr = new Builder(128)
    const errOff = bErr.createString("回收站操作失败")
    ProjectCatalogEnvelope.startProjectCatalogEnvelope(bErr)
    ProjectCatalogEnvelope.addKind(bErr, CatalogMessageKind.Error)
    ProjectCatalogEnvelope.addErrorMessage(bErr, errOff)
    ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
      bErr,
      ProjectCatalogEnvelope.endProjectCatalogEnvelope(bErr),
    )
    assert.throws(() => decodeDtpcOk(bErr.asUint8Array().slice().buffer), /回收站操作失败/)
  })

  it("hydrates BoardSettings, background, WidgetStyle, WidgetConfig, parentId, and WidgetCategory.Shape from DTCD and runtime-free DTPJ", async () => {
    const boardId = "55555555-5555-4555-8555-555555555555"
    const richScene: Scene = {
      view: "board",
      background: "#123456",
      settings: {
        widthPx: 2560,
        heightPx: 1440,
        displayMode: "cover",
        layoutMode: "fluid",
        fillColor: "#0a0f1a",
        backgroundEnabled: true,
        backgroundMediaUrl: "/api/project-assets/bg.png",
        backgroundFillMode: "stretch",
        backgroundBlurPx: 12,
        carouselEnabled: true,
        carouselAnimation: "slide-x",
        carouselDurationSec: 2,
        carouselIntervalSec: 8,
        coverEnabled: false,
      },
      cuboids: [
        {
          id: "rich-layer",
          name: "Rich Text",
          category: "text",
          parentId: "group-parent-1",
          center: [1, 2, 0],
          size: [4, 2, 1],
          color: [0.2, 0.4, 0.8],
          rotation: 15,
          opacity: 0.75,
          borderRadius: 12,
          borderWidth: 2,
          borderColor: "#38bdf8",
          borderStyle: "dashed",
          panelBackground: "#0f172a80",
          panelBackgroundImage: "/api/project-assets/panel.png",
          panelBackgroundFillMode: "none",
          panelBackgroundBlur: 6,
          fontSize: 22,
          widgetConfig: {
            title: "标题",
            subtitle: "副标题",
            value: "98.6",
            unit: "%",
            trend: "+4.2%",
            content: "详情说明",
            textAlign: "left",
            options: ["A", "B"],
            activeOption: 1,
            checked: false,
            buttonText: "确认",
            timeFormat: "HH:mm:ss",
            animate: false,
            textColumns: ["列1", "列2"],
            textRows: [["v1", "v2"]],
            textWords: [{ label: "热词", weight: 42 }],
            textShowValue: true,
          },
        },
        {
          id: "shape-layer",
          name: "Shape Box",
          center: [0, 0, 0],
          size: [2, 2, 1],
          color: [1, 1, 1],
        },
      ],
    }

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: { id: boardId, name: "完整看板", scene: richScene },
    })

    const decodedBoard = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decodedBoard)
    assert.equal(decodedBoard.scene.background, "#123456")
    assert.equal(decodedBoard.scene.settings?.widthPx, 2560)
    assert.equal(decodedBoard.scene.settings?.heightPx, 1440)
    assert.equal(decodedBoard.scene.settings?.displayMode, "cover")
    assert.equal(decodedBoard.scene.settings?.layoutMode, "fluid")
    assert.equal(decodedBoard.scene.settings?.fillColor, "#0a0f1a")
    assert.equal(decodedBoard.scene.settings?.backgroundEnabled, true)
    assert.equal(decodedBoard.scene.settings?.backgroundMediaUrl, "/api/project-assets/bg.png")
    assert.equal(decodedBoard.scene.settings?.backgroundFillMode, "stretch")
    assert.equal(decodedBoard.scene.settings?.backgroundBlurPx, 12)
    assert.equal(decodedBoard.scene.settings?.carouselEnabled, true)
    assert.equal(decodedBoard.scene.settings?.carouselAnimation, "slide-x")
    assert.equal(decodedBoard.scene.settings?.carouselDurationSec, 2)
    assert.equal(decodedBoard.scene.settings?.carouselIntervalSec, 8)

    const l0 = decodedBoard.scene.cuboids?.[0]
    assert.ok(l0)
    assert.equal(l0.parentId, "group-parent-1")
    assert.equal(l0.rotation, 15)
    assert.equal(l0.opacity, 0.75)
    assert.equal(l0.borderRadius, 12)
    assert.equal(l0.borderWidth, 2)
    assert.equal(l0.borderColor, "#38bdf8")
    assert.equal(l0.borderStyle, "dashed")
    assert.equal(l0.panelBackground, "#0f172a80")
    assert.equal(l0.panelBackgroundImage, "/api/project-assets/panel.png")
    assert.equal(l0.panelBackgroundFillMode, "none")
    assert.equal(l0.panelBackgroundBlur, 6)
    assert.equal(l0.fontSize, 22)
    assert.deepEqual(l0.widgetConfig, richScene.cuboids?.[0]?.widgetConfig)

    const l1 = decodedBoard.scene.cuboids?.[1]
    assert.ok(l1)
    assert.equal(l1.category, undefined)

    // DTPJ without RuntimeValue falls back to decodeCanvasDocumentToBoard
    const b = new Builder(2048)
    const bOff = PublishedBoard.createPublishedBoard(
      b,
      b.createString(boardId),
      b.createString("完整看板"),
      PublishedBoard.createCanvasSnapshotVector(b, snapshot),
      0,
    )
    const pName = b.createString("Runtime-Free DTPJ")
    const boardsVec = PublishedProject.createBoardsVector(b, [bOff])
    PublishedProject.startPublishedProject(b)
    PublishedProject.addName(b, pName)
    PublishedProject.addBoards(b, boardsVec)
    PublishedProject.finishPublishedProjectBuffer(b, PublishedProject.endPublishedProject(b))
    const rtFree = decodePublishedProject(Uint8Array.from(b.asUint8Array()).buffer)
    assert.equal(rtFree.boards?.[0]?.scene.settings?.widthPx, 2560)
    assert.equal(rtFree.boards?.[0]?.scene.cuboids?.[0]?.parentId, "group-parent-1")
    assert.equal(rtFree.boards?.[0]?.scene.cuboids?.[0]?.widgetConfig?.textShowValue, true)
    assert.equal(rtFree.boards?.[0]?.scene.cuboids?.[0]?.panelBackground, "#0f172a80")

    // Verify background: null preserves scene.background === null
    const nullBg = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: boardId,
        name: "Null BG",
        scene: { view: "board", background: null, cuboids: [] },
      },
    })
    const decodedNull = decodeCanvasDocumentToBoard(nullBg.snapshot)
    assert.equal(decodedNull?.scene.background, null)
  })

  it("roundtrips all 4 PBR transparencyMode and all 10 alphaMode variants without coercion", () => {
    const transparencyModes = [
      "opaque",
      "alphaTest",
      "alphaBlend",
      "alphaTestAndBlend",
    ] as const
    const alphaModes = [
      "combine",
      "oneOne",
      "add",
      "subtract",
      "multiply",
      "maximized",
      "preMultiplied",
      "screenMode",
      "disable",
      "interpolate",
    ] as const

    const materials = alphaModes.map((alphaMode, idx) => ({
      id: `mat-${idx}`,
      name: `Mat ${idx}`,
      kind: "pbr" as const,
      pbr: {
        albedoColor: "#ffffff",
        transparencyMode: transparencyModes[idx % transparencyModes.length],
        alphaMode,
      },
    }))

    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeBoard: {
        id: "66666666-6666-4666-8666-666666666666",
        name: "PBR Modes",
        scene: {
          view: "scene",
          schemaVersion: 2,
          materials,
        },
      },
    })

    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    assert.equal(decoded.scene.materials?.length, alphaModes.length)
    alphaModes.forEach((alphaMode, idx) => {
      const mat = decoded.scene.materials?.[idx]
      assert.equal(mat?.pbr?.transparencyMode, transparencyModes[idx % transparencyModes.length])
      assert.equal(mat?.pbr?.alphaMode, alphaMode)
    })
  })

  it("roundtrips decodeDataProxyRequest auth (4 kinds + undefined) and parseFormat (5 formats + undefined)", () => {
    const authCases: Array<DataProxyAuth | undefined> = [
      undefined,
      { type: "none" },
      { type: "basic", username: "alice", password: "secret" },
      { type: "bearer", token: "tok-xyz" },
      { type: "apiKey", header: "X-API-Key", value: "key-999" },
    ]
    for (const auth of authCases) {
      const bytes = encodeDataProxyRequest({
        url: "https://api.example.com/v1",
        method: "GET",
        auth,
      })
      const decoded = decodeDataProxyRequest(bytes)
      assert.deepEqual(decoded.auth, auth)
      assert.equal(decoded.parseFormat, undefined)
    }

    const formatCases: Array<ParseFormat | undefined> = [
      undefined,
      "json",
      "csv",
      "xlsx",
      "text",
      "geojson",
    ]
    for (const parseFormat of formatCases) {
      const bytes = encodeDataProxyRequest({
        url: "https://api.example.com/v1",
        method: "GET",
        parseFormat,
      })
      const decoded = decodeDataProxyRequest(bytes)
      assert.equal(decoded.parseFormat, parseFormat)
    }
  })

  it("decodes DTDF binary bodyBytes, direct DTDF responses, and binary WebSocket DTDF StreamFrames in dataEngine", async () => {
    const streamPayloadBytes = encodeDataStreamFrame({
      sourceId: "twin-telemetry",
      sequence: 2,
      timestampMs: 1_700_000_000_000,
      mode: "replace",
      payload: {
        markers: [{ id: "mk-01", value: 86 }],
      },
    })

    // 1. Proxy response carrying DTDF bytes in bodyBytes without bodyJson/bodyText
    const prevFetch = globalThis.fetch
    globalThis.fetch = (async () => {
      const respBytes = encodeDataProxyResponse({
        status: 200,
        headers: { "content-type": "application/x-flatbuffers" },
        bodyBytes: streamPayloadBytes,
        elapsedMs: 2,
      })
      return new Response(respBytes.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    try {
      const res = await executeDataSource({
        id: "ds-dtdf-bytes",
        name: "DTDF Bytes",
        type: "api",
        connectorType: "api",
        endpoint: "https://mock.local/api/mock/twin-telemetry",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
      })
      assert.deepEqual(res.rawPayload, { markers: [{ id: "mk-01", value: 86 }] })
    } finally {
      globalThis.fetch = prevFetch
    }

    // 2. Direct local fetch fallback receiving raw DTDF StreamFrame binary
    let callCount = 0
    globalThis.fetch = (async () => {
      callCount += 1
      if (callCount === 1) {
        throw new Error("proxy unavailable")
      }
      return new Response(streamPayloadBytes.slice().buffer, {
        status: 200,
        headers: { "Content-Type": "application/x-flatbuffers" },
      })
    }) as typeof fetch

    try {
      const resDirect = await executeDataSource({
        id: "ds-dtdf-direct",
        name: "DTDF Direct",
        type: "api",
        connectorType: "api",
        endpoint: "http://127.0.0.1:9999/api/mock/twin-telemetry",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
      })
      assert.deepEqual(resDirect.rawPayload, { markers: [{ id: "mk-01", value: 86 }] })
    } finally {
      globalThis.fetch = prevFetch
    }

    // 3. WebSocket executeDataSource & createStreamSubscription with DTDF ArrayBuffer & Blob
    const prevWs = (globalThis as { WebSocket?: unknown }).WebSocket
    const wsFrameBytes = encodeDataStreamFrame({
      sourceId: "ws-stream",
      sequence: 1,
      timestampMs: 1_700_000_000_500,
      mode: "replace",
      payload: {
        items: [{ category: "实时流A", value: 125 }],
      },
    })
    let observedBinaryType = ""
    ;(globalThis as { WebSocket?: unknown }).WebSocket = class MockBinaryWs {
      binaryType = "blob"
      onmessage?: (ev: { data: unknown }) => void
      constructor(_url: string) {
        queueMicrotask(() => {
          observedBinaryType = this.binaryType
          this.onmessage?.({ data: wsFrameBytes.slice().buffer })
        })
      }
      close() {}
    }

    try {
      const wsRes = await executeDataSource({
        id: "ds-ws-dtdf",
        name: "WS DTDF",
        type: "websocket",
        connectorType: "websocket",
        endpoint: "ws://127.0.0.1:9999/ws/stream",
        refreshSec: 0,
        sampleJson: "[]",
        updatedAt: "",
      })
      assert.equal(observedBinaryType, "arraybuffer")
      assert.equal(wsRes.tables[0]?.rows[0]?.category, "实时流A")
      assert.equal(wsRes.tables[0]?.rows[0]?.value, 125)

      let subRows: Record<string, unknown>[] = []
      await new Promise<void>((resolve) => {
        ;(globalThis as { WebSocket?: unknown }).WebSocket = class MockBlobWs {
          binaryType = "blob"
          onmessage?: (ev: { data: unknown }) => void
          constructor(_url: string) {
            queueMicrotask(() => {
              this.onmessage?.({ data: new Blob([wsFrameBytes.slice().buffer]) })
            })
          }
          close() {}
        }
        const sub = createStreamSubscription(
          {
            id: "ds-ws-sub",
            name: "WS Sub",
            type: "websocket",
            connectorType: "websocket",
            endpoint: "ws://127.0.0.1:9999/ws/stream",
            refreshSec: 0,
            sampleJson: "[]",
            updatedAt: "",
          },
          (tables) => {
            subRows = tables[0]?.rows ?? []
            sub.close()
            resolve()
          },
        )
      })
      assert.equal(subRows[0]?.category, "实时流A")
      assert.equal(subRows[0]?.value, 125)
    } finally {
      if (prevWs === undefined) delete (globalThis as { WebSocket?: unknown }).WebSocket
      else (globalThis as { WebSocket?: unknown }).WebSocket = prevWs
    }
  })

  it("roundtrips M2.1 wrapper props, exposure/bloom/compass defaults, volumetricCloud, binaryAssetUrls, and DTEV camera events", () => {
    const whaletwinPresets = BUILTIN_PRESETS.filter((item) => item.id.startsWith("3d-whaletwin"))
    assert.ok(
      whaletwinPresets.length >= 16,
      `expected >= 16 3d-whaletwin presets, got ${whaletwinPresets.length}`,
    )
    for (const item of whaletwinPresets) {
      const twin = createDefaultTwinScene(item.id)
      assert.ok((twin.cuboids?.length ?? 0) >= 1, `${item.id} should have >= 1 cuboids`)
      assert.ok((twin.cameras?.length ?? 0) >= 1, `${item.id} should have cameras`)
    }

    const twinScene = createDefaultTwinScene("3d-whaletwin-pipeline")
    twinScene.sceneSettings = {
      ...twinScene.sceneSettings,
      quality: {
        ...twinScene.sceneSettings?.quality,
        highDepthPrecision: true,
      },
      childSelectionExclusive: true,
      compass: {
        visible: true,
        offset: [20, 20],
        size: [48, 48],
        scaleCompensation: true,
        backgroundImage: "/assets/compass-bg.png",
        needleImage: "/assets/compass-needle.png",
      },
      postProcess: {
        ...twinScene.sceneSettings?.postProcess,
        exposure: {
          mode: "manual",
          value: 42.5,
        },
        bloom: {
          enabled: true,
          weight: 0.45,
          kernel: 64.5,
        },
        colorGrading: {
          enabled: true,
          lutUrl: "/assets/lut/cinema.3dl",
        },
      },
    }
    twinScene.sky = {
      ...twinScene.sky,
      hdriUrl: "/assets/env/noon.hdr",
      clouds: {
        ...twinScene.sky?.clouds,
        densityMapUrl: "/assets/clouds/density.png",
      },
      nightSky: {
        starry: 0.72,
        lunarPhase: 0.5,
        moonScale: 1.2,
      },
    }

    const coverUrl = "data:image/png;base64,iVBORw0KGgo="
    const boardId = "22222222-2222-4222-8222-222222222222"
    const { snapshot, mediaUrls, binaryAssetUrls } = serializeCanvasDocument({
      mode: "preview",
      activeBoard: {
        id: boardId,
        name: "M2.1 看板",
        scene: {
          view: "board",
          cuboids: [
            {
              id: "twin-wrapper-1",
              name: "3D 容器",
              category: "suite",
              presetId: "3d-whaletwin-pipeline",
              center: [0, 0, 0],
              size: [8, 0.2, 5],
              color: [0.1, 0.4, 0.8],
              rotateX: 18,
              rotateY: -24,
              coverDataUrl: coverUrl,
              widgetConfig: {
                shouldLoad: false,
                mouseThrough: true,
                coverDataUrl: coverUrl,
              },
              twinScene,
            },
          ],
        },
      },
    })

    assert.equal(mediaUrls.get(coverUrl), coverUrl)
    assert.equal(mediaUrls.get("/assets/compass-bg.png"), "/assets/compass-bg.png")
    assert.equal(mediaUrls.get("/assets/compass-needle.png"), "/assets/compass-needle.png")
    assert.equal(mediaUrls.get("/assets/clouds/density.png"), "/assets/clouds/density.png")
    assert.equal(binaryAssetUrls.get("/assets/lut/cinema.3dl"), "/assets/lut/cinema.3dl")
    assert.equal(binaryAssetUrls.get("/assets/env/noon.hdr"), "/assets/env/noon.hdr")

    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const layer = decoded.scene.cuboids?.[0]
    assert.ok(layer)
    assert.equal(layer.rotateX, 18)
    assert.equal(layer.rotateY, -24)
    assert.equal(layer.widgetConfig?.shouldLoad, false)
    assert.equal(layer.widgetConfig?.mouseThrough, true)
    assert.equal(layer.widgetConfig?.coverDataUrl, coverUrl)
    assert.equal(layer.twinScene?.sceneSettings?.quality?.highDepthPrecision, true)
    assert.equal(layer.twinScene?.sceneSettings?.childSelectionExclusive, true)
    assert.equal(layer.twinScene?.sceneSettings?.postProcess?.exposure?.value, 42.5)
    assert.equal(layer.twinScene?.sceneSettings?.postProcess?.bloom?.kernel, 64.5)
    assert.deepEqual(layer.twinScene?.sceneSettings?.compass?.offset, [20, 20])
    assert.deepEqual(layer.twinScene?.sceneSettings?.compass?.size, [48, 48])
    assert.equal(layer.twinScene?.sky?.clouds?.densityMapUrl, "/assets/clouds/density.png")
    assert.ok(
      Math.abs((layer.twinScene?.sky?.nightSky?.starry ?? 0) - 0.72) < 1e-5,
      `expected starry ~0.72, got ${layer.twinScene?.sky?.nightSky?.starry}`,
    )

    const bridged = kitPiecesToTwinSceneDocument({
      options: {},
      pieces: [
        {
          uid: "scene-1",
          type: "scene",
          options: { "PrePass-depth-type": "high", exposure: 90 },
          pieces: [],
        },
        {
          uid: "cam-rad",
          type: "follow-camera",
          options: { fov: 0.8, "follow-distance": 14 },
          pieces: [],
        },
        {
          uid: "cloud-1",
          type: "volumetric-cloud",
          options: {
            coverage: 0.45,
            "cloud-speed": 1.25,
            "cloud-density": 0.75,
            "cloud-scale": 5.5,
            "cloud-color": "#99ccff88",
          },
          pieces: [],
        },
      ],
    })
    assert.equal(bridged.sceneSettings?.quality?.highDepthPrecision, true)
    assert.equal(bridged.sceneSettings?.postProcess?.exposure?.value, 90)
    assert.equal(bridged.cameras?.[0]?.kind, "follow")
    assert.ok((bridged.cameras?.[0]?.fov ?? 0) > 40 && (bridged.cameras?.[0]?.fov ?? 0) < 50)
    const vcNode = bridged.nodes?.find((n) => n.kind === "volumetricCloud")
    assert.ok(vcNode)
    const vcWire = serializeCanvasDocument({
      mode: "preview",
      activeBoard: {
        id: "44444444-4444-4444-8444-444444444444",
        name: "VC Roundtrip",
        scene: {
          view: "scene",
          cuboids: [],
          schemaVersion: 2,
          sky: {
            ...createDefaultTwinSkySettings(),
            clouds: { enabled: true, primarySteps: 512 },
            atmosphere: { rayleighExponent: 64, mieExponent: 10 },
            weather: { weatherType: "rain", rainIntensity: 8.5, snowIntensity: 9.2 },
          },
          nodes: [vcNode],
        },
      },
    })
    const vcDecoded = decodeCanvasDocumentToBoard(vcWire.snapshot)
    assert.equal(vcDecoded?.scene.sky?.clouds?.primarySteps, 512)
    assert.equal(vcDecoded?.scene.sky?.atmosphere?.rayleighExponent, 64)
    assert.equal(vcDecoded?.scene.sky?.atmosphere?.mieExponent, 10)
    assert.equal(vcDecoded?.scene.sky?.weather?.rainIntensity, 8.5)
    assert.ok(Math.abs((vcDecoded?.scene.sky?.weather?.snowIntensity ?? 0) - 9.2) < 1e-5)
    assert.equal(vcDecoded?.scene.nodes?.[0]?.props?.cloudSpeed, 1.25)
    assert.equal(vcDecoded?.scene.nodes?.[0]?.props?.cloudDensity, 0.75)
    assert.equal(vcDecoded?.scene.nodes?.[0]?.props?.cloudScale, 5.5)

    const b1 = new Builder(256)
    const camIdOff = b1.createString("cam-main")
    const presetIdOff = b1.createString("preset-aerial")
    CanvasEventSnapshot.startCanvasEventSnapshot(b1)
    CanvasEventSnapshot.addKind(b1, EventKind.PresetViewReached)
    CanvasEventSnapshot.addCameraId(b1, camIdOff)
    CanvasEventSnapshot.addPresetId(b1, presetIdOff)
    CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b1, CanvasEventSnapshot.endCanvasEventSnapshot(b1))
    assert.deepEqual(decodeCanvasEvent(b1.asUint8Array()), {
      type: "presetViewReached",
      cameraId: "cam-main",
      presetId: "preset-aerial",
    })

    const b2 = new Builder(256)
    const camWalkOff = b2.createString("cam-walk")
    CanvasEventSnapshot.startCanvasEventSnapshot(b2)
    CanvasEventSnapshot.addKind(b2, EventKind.WalkPatrolFinished)
    CanvasEventSnapshot.addCameraId(b2, camWalkOff)
    CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b2, CanvasEventSnapshot.endCanvasEventSnapshot(b2))
    assert.deepEqual(decodeCanvasEvent(b2.asUint8Array()), {
      type: "walkPatrolFinished",
      cameraId: "cam-walk",
    })

    const b3 = new Builder(256)
    const camFpsOff = b3.createString("cam-fps")
    CanvasEventSnapshot.startCanvasEventSnapshot(b3)
    CanvasEventSnapshot.addKind(b3, EventKind.PointerLockChanged)
    CanvasEventSnapshot.addCameraId(b3, camFpsOff)
    CanvasEventSnapshot.addPointerLocked(b3, true)
    CanvasEventSnapshot.finishCanvasEventSnapshotBuffer(b3, CanvasEventSnapshot.endCanvasEventSnapshot(b3))
    assert.deepEqual(decodeCanvasEvent(b3.asUint8Array()), {
      type: "pointerLockChanged",
      cameraId: "cam-fps",
      locked: true,
    })

    // M2.1 Iteration 2: widget cover capture 16x9 board-meter -> viewport-pixel conversion & clamping
    const rectFull = computeWidgetViewportRect(
      {
        id: "b1",
        name: "Board",
        settings: { ...DEFAULT_BOARD_SETTINGS, widthPx: 1920, heightPx: 1080 },
        scene: { view: "board", cuboids: [] },
      },
      { center: [0, 0, 0], size: [16, 0.2, 9] },
      {
        originX: 24,
        originY: 151.4,
        scaleX: 882 / 1920,
        scaleY: 496 / 1080,
        fitPercent: 46,
        zoomPercent: 46,
        zoomIsFit: true,
      },
    )
    assert.ok(Math.abs(rectFull.left - 24) < 1e-3)
    assert.ok(Math.abs(rectFull.top - 151.4) < 1e-3)
    assert.equal(rectFull.width, 882)
    assert.equal(rectFull.height, 496)

    const rectSub = computeWidgetViewportRect(
      {
        id: "b2",
        name: "Board",
        settings: { ...DEFAULT_BOARD_SETTINGS, widthPx: 1920, heightPx: 1080 },
        scene: { view: "board", cuboids: [] },
      },
      { center: [2, 0, -1.5], size: [8, 0.2, 4.5] },
      {
        originX: 100,
        originY: 50,
        scaleX: 0.5,
        scaleY: 0.5,
        fitPercent: 50,
        zoomPercent: 50,
        zoomIsFit: true,
      },
    )
    // x = (2 - 4 + 8) * 120 * 0.5 + 100 = 360 + 100 = 460; w = 8 * 120 * 0.5 = 480
    // y = (-1.5 - 2.25 + 4.5) * 120 * 0.5 + 50 = 45 + 50 = 95; h = 4.5 * 120 * 0.5 = 270
    assert.equal(rectSub.left, 460)
    assert.equal(rectSub.top, 95)
    assert.equal(rectSub.width, 480)
    assert.equal(rectSub.height, 270)

    const clampedHiDpi = clampWidgetCropBounds(
      { left: -10, top: 100, width: 500, height: 300 },
      1200,
      800,
      600,
      400,
    )
    assert.deepEqual(clampedHiDpi, {
      sx: 0,
      sy: 200,
      sw: 980,
      sh: 600,
      destWidth: 490,
      destHeight: 300,
    })
  })

  it("clamps orthoWidth=0 above zero, normalizes angular sensibility, and derives near/far from zDistance in DTCD", () => {
    const camDoc: Scene = {
      view: "scene",
      schemaVersion: 2,
      sceneSettings: { mainCameraId: "cam-ortho" },
      cameras: [
        {
          id: "cam-ortho",
          name: "正交相机",
          kind: "arcRotate",
          ortho: true,
          orthoWidth: 0,
          zDistance: [2.5, 4500],
          inertia: {
            customControls: true,
            rotationDampingX: 1000,
            rotationDampingY: 1000,
          },
        },
      ],
      cuboids: [],
    }
    const { snapshot } = serializeCanvasDocument({
      mode: "editor",
      activeRole: "board",
      activeBoard: {
        id: "b-cam",
        name: "Cam",
        settings: DEFAULT_BOARD_SETTINGS,
        scene: camDoc,
      },
    })
    const decoded = decodeCanvasDocumentToBoard(snapshot)
    assert.ok(decoded)
    const cam = decoded.scene.cameras?.[0]
    assert.ok(cam)
    assert.equal(cam.ortho, true)
    assert.ok((cam.orthoWidth ?? 0) >= 0.0099, `orthoWidth=0 must be clamped >= 0.01 (got ${cam.orthoWidth})`)
    assert.ok(Math.abs((cam.near ?? 0) - 2.5) < 1e-4)
    assert.ok(Math.abs((cam.far ?? 0) - 4500) < 1e-3)
    assert.ok((cam.inertia?.rotationDampingX ?? 0) <= 0.99)
    assert.ok((cam.inertia?.rotationDampingX ?? 0) >= 0.85)
  })
})
