import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { Builder, ByteBuffer } from "flatbuffers"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { AuthAccountDialog } from "@/components/AuthAccountDialog"
import { CanvasLoadingOverlay } from "@/components/CanvasLoadingOverlay"
import { Workspace } from "@/components/Workspace"
import { WorkspaceAssetsView } from "@/components/WorkspaceAssetsView"
import { WorkspaceSettingsView } from "@/components/WorkspaceSettingsView"
import type { AssetFolder, AssetTemplate } from "@/lib/api"
import {
  authHeaders,
  clearAuthToken,
  loadAuthToken,
  saveAuthToken,
} from "@/lib/authSession"
import {
  buildAssetFolderTree,
  buildUploadedAssetTemplateInput,
  collectDescendantFolderIds,
  filterAssetTemplatesByFolder,
  prepareAssetFileForUpload,
} from "@/lib/assetFolderTree"
import {
  MAX_ASSET_UPLOAD_BYTES,
  MAX_MULTIPART_ASSET_UPLOAD_BYTES,
  validateAssetFileInput,
} from "@/lib/assetValidator"
import {
  AssetFolderItem,
  AssetGcReqMsg,
  AssetGcRespMsg,
  AssetProjectRefItem,
  AssetReferencesRespMsg,
  AssetTemplateItem,
  AssetTrashAction,
  AssetTrashListMsg,
  AssetUploadMsg,
  AssetVersionItem,
  AssetVersionListMsg,
  AuthSessionRespMsg,
  CatalogMessageKind,
  MultipartUploadCompleteReqMsg,
  MultipartUploadInitReqMsg,
  MultipartUploadInitRespMsg,
  MultipartUploadPartRespMsg,
  MultipartUploadStatusRespMsg,
  ProjectCatalogEnvelope,
} from "@/lib/generated/project-catalog/project_catalog"
import {
  hasTemporaryProjectAssets,
  persistCuboidAssets,
  persistTwinNodeAssets,
} from "@/lib/projectAssets"
import { formatAssetProgressBytes } from "@/lib/loaderLocale"
import {
  decodeAssetGcResp,
  decodeAssetReferencesResp,
  decodeAssetTrashList,
  decodeAssetVersionList,
  decodeAuthSessionResp,
  decodeMultipartUploadInitResp,
  decodeMultipartUploadPartResp,
  decodeMultipartUploadStatusResp,
  decodeProjectListAsync,
  encodeAssetGcReq,
  encodeAssetTemplateUpsert,
  encodeAssetTrashActionReq,
  encodeAuthLoginReq,
  encodeAuthRegisterReq,
  encodeMultipartUploadCompleteReq,
  encodeMultipartUploadInitReq,
} from "@/lib/projectCatalogWire"
import {
  buildUploadFingerprint,
  clearResumableUploadEntry,
  listResumableUploads,
  loadResumableUploadEntry,
  projectsApi,
  saveResumableUploadEntry,
  type AssetUploadProgress,
} from "@/lib/projects"
import {
  TwinCanvasHost,
  computeBatchAssetProgress,
  readResponseBytesBounded,
  type TwinAssetFetchEntry,
  type TwinHostStatus,
} from "@/lib/twinRenderer"
import type { Cuboid } from "@/lib/projects"
import type { TwinSceneNode } from "@/lib/twinSceneTypes"

function toExactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer
}

function makeFolder(id: string, name: string, parentId: string | null = null): AssetFolder {
  return {
    id,
    name,
    parentId,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }
}

function makeTemplate(id: string, name: string, folderId: string | null = null): AssetTemplate {
  return {
    id,
    name,
    folderId,
    presetId: null,
    thumbnailUrl: null,
    category: "3d",
    subCategory: "导入模型",
    description: "",
    payload: {},
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  }
}

function makeMinimalGlb(magic = "glTF", version = 2): Uint8Array {
  const json = new TextEncoder().encode('{"asset":{"version":"2.0"}} ')
  const paddedLen = Math.ceil(json.byteLength / 4) * 4
  const totalLen = 12 + 8 + paddedLen
  const buf = new ArrayBuffer(totalLen)
  const view = new DataView(buf)
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < 4; i += 1) bytes[i] = magic.charCodeAt(i)
  view.setUint32(4, version, true)
  view.setUint32(8, totalLen, true)
  view.setUint32(12, paddedLen, true)
  view.setUint32(16, 0x4e4f534a, true) // JSON
  bytes.fill(0x20, 20)
  bytes.set(json, 20)
  return bytes
}

describe("Asset system upgrade", () => {
  describe("assetFolderTree", () => {
    it("builds nested 3-level trees, tracks descendants, filters templates, and handles cycles safely", () => {
      const folders = [
        makeFolder("f-root", "工厂", null),
        makeFolder("f-child", "车间A", "f-root"),
        makeFolder("f-leaf", "设备组", "f-child"),
        makeFolder("f-other", "园区", null),
      ]
      const tree = buildAssetFolderTree(folders)
      assert.equal(tree.length, 4)
      const rootRow = tree.find((r) => r.folder.id === "f-root")!
      const childRow = tree.find((r) => r.folder.id === "f-child")!
      const leafRow = tree.find((r) => r.folder.id === "f-leaf")!
      assert.equal(rootRow.depth, 0)
      assert.equal(rootRow.hasChildren, true)
      assert.equal(childRow.depth, 1)
      assert.equal(childRow.pathLabel, "工厂 / 车间A")
      assert.equal(leafRow.depth, 2)
      assert.equal(leafRow.pathLabel, "工厂 / 车间A / 设备组")

      const descendants = collectDescendantFolderIds(folders, "f-root")
      assert.deepEqual([...descendants].sort(), ["f-child", "f-leaf", "f-root"])

      const templates = [
        makeTemplate("t-root-level", "根资产", null),
        makeTemplate("t-in-root", "工厂资产", "f-root"),
        makeTemplate("t-in-leaf", "设备资产", "f-leaf"),
        makeTemplate("t-in-other", "园区资产", "f-other"),
      ]
      assert.equal(filterAssetTemplatesByFolder(templates, folders, "all").length, 4)
      assert.deepEqual(
        filterAssetTemplatesByFolder(templates, folders, "root").map((t) => t.id),
        ["t-root-level"],
      )
      assert.deepEqual(
        filterAssetTemplatesByFolder(templates, folders, "f-root", true)
          .map((t) => t.id)
          .sort(),
        ["t-in-leaf", "t-in-root"],
      )
      assert.deepEqual(
        filterAssetTemplatesByFolder(templates, folders, "f-root", false).map((t) => t.id),
        ["t-in-root"],
      )

      // Cycle safety: A <-> B must terminate and retain both folders.
      const cyclic = [makeFolder("a", "A", "b"), makeFolder("b", "B", "a")]
      const cyclicTree = buildAssetFolderTree(cyclic)
      assert.equal(cyclicTree.length, 2)
      assert.deepEqual([...collectDescendantFolderIds(cyclic, "a")].sort(), ["a", "b"])
    })

    it("builds uploaded template inputs for 3D models, HDR, GeoJSON, and images", () => {
      const glb = buildUploadedAssetTemplateInput(
        { name: "robot.glb", size: 2048 },
        "/api/project-assets/robot.glb",
        "f-1",
      )
      assert.equal(glb.category, "3d")
      assert.equal(glb.folderId, "f-1")
      assert.equal(glb.subCategory, "导入模型")

      const hdr = buildUploadedAssetTemplateInput(
        { name: "sky.hdr", size: 1024 * 1024 },
        "/api/project-assets/sky.hdr",
        "root",
      )
      assert.equal(hdr.category, "3d")
      assert.equal(hdr.folderId, undefined)
      assert.equal(hdr.subCategory, "全景天空")

      const geo = buildUploadedAssetTemplateInput(
        { name: "zone.geojson", size: 512 },
        "/api/project-assets/zone.geojson",
        null,
      )
      assert.equal(geo.category, "3d")
      assert.equal(geo.subCategory, "GIS 矢量")

      const img = buildUploadedAssetTemplateInput(
        { name: "banner.png", type: "image/png", size: 4096 },
        "/api/project-assets/banner.png",
        "f-2",
      )
      assert.equal(img.category, "media")
      assert.equal(img.thumbnailUrl, "/api/project-assets/banner.png")
    })

    it("validates 3D uploads, normalizes valid .obj3 to .glb, and passes through non-3D files", async () => {
      const fbx = new File([new TextEncoder().encode("Kaydara FBX Binary")], "bad.fbx")
      await assert.rejects(() => prepareAssetFileForUpload(fbx), /FBX/)

      const badGlb = new File([new Uint8Array([1, 2, 3, 4])], "corrupt.glb")
      await assert.rejects(() => prepareAssetFileForUpload(badGlb), /glb/i)

      const obj3Bytes = makeMinimalGlb("obj3", 2)
      const obj3File = new File([toExactArrayBuffer(obj3Bytes)], "turbine.obj3")
      const preparedObj3 = await prepareAssetFileForUpload(obj3File)
      assert.equal(preparedObj3.fileName, "turbine.glb")
      assert.equal(preparedObj3.templateFile.name, "turbine.glb")
      assert.equal(preparedObj3.templateFile.type, "model/gltf-binary")
      const normalizedHeader = new TextDecoder().decode(
        new Uint8Array(await preparedObj3.blob.arrayBuffer()).subarray(0, 4),
      )
      assert.equal(normalizedHeader, "glTF")

      const png = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "icon.png", {
        type: "image/png",
      })
      const preparedPng = await prepareAssetFileForUpload(png)
      assert.equal(preparedPng.fileName, "icon.png")
      assert.equal(preparedPng.blob, png)
    })
  })

  describe("projectAssets", () => {
    it("detects temporary panelBackgroundImage assets and persists cuboid/node structures", async () => {
      const tempCuboid = {
        id: "c-1",
        name: "Panel",
        category: "media",
        center: [0, 0, 0],
        size: [2, 1, 2],
        color: [1, 1, 1],
        panelBackgroundImage: "dt-media://panel-bg-1",
      } as unknown as Cuboid
      assert.equal(
        hasTemporaryProjectAssets({
          id: "p-1",
          name: "Test",
          kind: "project",
          folderId: null,
          tags: [],
          templateId: null,
          scene: { cuboids: [tempCuboid] },
          draftRevision: null,
          publishedHash: null,
          publishedSlug: null,
          createdAt: "",
          updatedAt: "",
        }),
        true,
      )

      const uploaded = new Map<string, string>([
        ["dt-media://panel-bg-1", "/api/project-assets/panel-bg.png"],
      ])
      const persistedCuboid = await persistCuboidAssets(tempCuboid, uploaded)
      assert.equal(persistedCuboid.panelBackgroundImage, "/api/project-assets/panel-bg.png")

      const node = {
        id: "n-1",
        name: "Model",
        kind: "model",
        visible: true,
        selectable: true,
        props: { gltfUrl: "dt-media://model-1" },
      } as unknown as TwinSceneNode
      uploaded.set("dt-media://model-1", "/api/project-assets/model.glb")
      const persistedNode = await persistTwinNodeAssets(node, uploaded)
      assert.equal(persistedNode.props?.gltfUrl, "/api/project-assets/model.glb")
    })
  })

  describe("projectCatalogWire DTPC asset messages", () => {
    it("decodes AssetTrashList with ownerScope and deletedAt timestamps", () => {
      const builder = new Builder(512)
      const fId = builder.createString("folder-1")
      const fName = builder.createString("Deleted Folder")
      const fScope = builder.createString("team-alpha")
      AssetFolderItem.startAssetFolderItem(builder)
      AssetFolderItem.addId(builder, fId)
      AssetFolderItem.addName(builder, fName)
      AssetFolderItem.addCreatedAtMs(builder, 1700000000000n)
      AssetFolderItem.addUpdatedAtMs(builder, 1700000001000n)
      AssetFolderItem.addDeletedAtMs(builder, 1700000002000n)
      AssetFolderItem.addOwnerScope(builder, fScope)
      const folderOff = AssetFolderItem.endAssetFolderItem(builder)

      const tId = builder.createString("tpl-1")
      const tName = builder.createString("Deleted Asset")
      const tCat = builder.createString("3d")
      const tScope = builder.createString("team-alpha")
      AssetTemplateItem.startAssetTemplateItem(builder)
      AssetTemplateItem.addId(builder, tId)
      AssetTemplateItem.addName(builder, tName)
      AssetTemplateItem.addCategory(builder, tCat)
      AssetTemplateItem.addCreatedAtMs(builder, 1700000000000n)
      AssetTemplateItem.addUpdatedAtMs(builder, 1700000001000n)
      AssetTemplateItem.addDeletedAtMs(builder, 1700000003000n)
      AssetTemplateItem.addOwnerScope(builder, tScope)
      const tplOff = AssetTemplateItem.endAssetTemplateItem(builder)

      const foldersVec = AssetTrashListMsg.createFoldersVector(builder, [folderOff])
      const templatesVec = AssetTrashListMsg.createTemplatesVector(builder, [tplOff])
      const trashOff = AssetTrashListMsg.createAssetTrashListMsg(builder, foldersVec, templatesVec)

      ProjectCatalogEnvelope.startProjectCatalogEnvelope(builder)
      ProjectCatalogEnvelope.addKind(builder, CatalogMessageKind.AssetTrashList)
      ProjectCatalogEnvelope.addAssetTrashList(builder, trashOff)
      const root = ProjectCatalogEnvelope.endProjectCatalogEnvelope(builder)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(builder, root)

      const decoded = decodeAssetTrashList(toExactArrayBuffer(builder.asUint8Array()))
      assert.equal(decoded.folders.length, 1)
      assert.equal(decoded.folders[0]?.ownerScope, "team-alpha")
      assert.equal(decoded.folders[0]?.deletedAt, new Date(1700000002000).toISOString())
      assert.equal(decoded.templates.length, 1)
      assert.equal(decoded.templates[0]?.ownerScope, "team-alpha")
      assert.equal(decoded.templates[0]?.deletedAt, new Date(1700000003000).toISOString())
    })

    it("encodes trash action, multipart upload requests, and GC requests; decodes responses", () => {
      const trashBytes = encodeAssetTrashActionReq({ action: "purge", targetId: "tpl-9" })
      const trashEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(new ByteBuffer(trashBytes))
      assert.equal(trashEnv.kind(), CatalogMessageKind.AssetTrashActionReq)
      assert.equal(trashEnv.assetTrashActionReq()?.action(), AssetTrashAction.Purge)
      assert.equal(trashEnv.assetTrashActionReq()?.targetId(), "tpl-9")

      const initReqBytes = encodeMultipartUploadInitReq({
        filename: "factory.glb",
        mimeType: "model/gltf-binary",
        totalBytes: 64 * 1024 * 1024,
        chunkBytes: 8 * 1024 * 1024,
      })
      const initReqEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(
        new ByteBuffer(initReqBytes),
      )
      assert.equal(initReqEnv.kind(), CatalogMessageKind.MultipartUploadInitReq)
      const initReq = MultipartUploadInitReqMsg.getRootAsMultipartUploadInitReqMsg(
        new ByteBuffer(new Uint8Array(0)),
      )
      void initReq
      assert.equal(initReqEnv.multipartUploadInitReq()?.filename(), "factory.glb")
      assert.equal(initReqEnv.multipartUploadInitReq()?.totalBytes(), BigInt(64 * 1024 * 1024))

      const initRespBuilder = new Builder(256)
      const uploadIdOff = initRespBuilder.createString("up-123")
      const initRespOff = MultipartUploadInitRespMsg.createMultipartUploadInitRespMsg(
        initRespBuilder,
        uploadIdOff,
        8 * 1024 * 1024,
        BigInt(MAX_MULTIPART_ASSET_UPLOAD_BYTES),
      )
      ProjectCatalogEnvelope.startProjectCatalogEnvelope(initRespBuilder)
      ProjectCatalogEnvelope.addKind(initRespBuilder, CatalogMessageKind.MultipartUploadInitResp)
      ProjectCatalogEnvelope.addMultipartUploadInitResp(initRespBuilder, initRespOff)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
        initRespBuilder,
        ProjectCatalogEnvelope.endProjectCatalogEnvelope(initRespBuilder),
      )
      const initResp = decodeMultipartUploadInitResp(
        toExactArrayBuffer(initRespBuilder.asUint8Array()),
      )
      assert.equal(initResp.uploadId, "up-123")
      assert.equal(initResp.chunkBytes, 8 * 1024 * 1024)
      assert.equal(initResp.maxFileBytes, MAX_MULTIPART_ASSET_UPLOAD_BYTES)

      const partRespBuilder = new Builder(128)
      const shaOff = partRespBuilder.createString("deadbeef")
      const partRespOff = MultipartUploadPartRespMsg.createMultipartUploadPartRespMsg(
        partRespBuilder,
        2,
        1024n,
        shaOff,
      )
      ProjectCatalogEnvelope.startProjectCatalogEnvelope(partRespBuilder)
      ProjectCatalogEnvelope.addKind(partRespBuilder, CatalogMessageKind.MultipartUploadPartResp)
      ProjectCatalogEnvelope.addMultipartUploadPartResp(partRespBuilder, partRespOff)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
        partRespBuilder,
        ProjectCatalogEnvelope.endProjectCatalogEnvelope(partRespBuilder),
      )
      const partResp = decodeMultipartUploadPartResp(
        toExactArrayBuffer(partRespBuilder.asUint8Array()),
      )
      assert.equal(partResp.partNumber, 2)
      assert.equal(partResp.byteLen, 1024)
      assert.equal(partResp.sha256, "deadbeef")

      const completeReqBytes = encodeMultipartUploadCompleteReq({
        expectedSha256: "abc123",
        partCount: 8,
      })
      const completeEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(
        new ByteBuffer(completeReqBytes),
      )
      assert.equal(completeEnv.kind(), CatalogMessageKind.MultipartUploadCompleteReq)
      assert.equal(completeEnv.multipartUploadCompleteReq()?.partCount(), 8)
      assert.equal(completeEnv.multipartUploadCompleteReq()?.expectedSha256(), "abc123")
      void MultipartUploadCompleteReqMsg

      const gcReqBytes = encodeAssetGcReq({ dryRun: true, minAgeSeconds: 1800 })
      const gcReqEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(
        new ByteBuffer(gcReqBytes),
      )
      assert.equal(gcReqEnv.kind(), CatalogMessageKind.AssetGcReq)
      assert.equal(gcReqEnv.assetGcReq()?.dryRun(), true)
      assert.equal(gcReqEnv.assetGcReq()?.minAgeSeconds(), 1800n)
      void AssetGcReqMsg

      const gcRespBuilder = new Builder(256)
      const orphanKeyOff = gcRespBuilder.createString("project-assets/orphan.glb")
      const keysVec = AssetGcRespMsg.createSampleOrphanKeysVector(gcRespBuilder, [orphanKeyOff])
      const gcRespOff = AssetGcRespMsg.createAssetGcRespMsg(
        gcRespBuilder,
        true,
        10n,
        8n,
        2n,
        0n,
        1n,
        4096n,
        keysVec,
      )
      ProjectCatalogEnvelope.startProjectCatalogEnvelope(gcRespBuilder)
      ProjectCatalogEnvelope.addKind(gcRespBuilder, CatalogMessageKind.AssetGcResp)
      ProjectCatalogEnvelope.addAssetGcResp(gcRespBuilder, gcRespOff)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
        gcRespBuilder,
        ProjectCatalogEnvelope.endProjectCatalogEnvelope(gcRespBuilder),
      )
      const gcResp = decodeAssetGcResp(toExactArrayBuffer(gcRespBuilder.asUint8Array()))
      assert.equal(gcResp.dryRun, true)
      assert.equal(gcResp.scannedObjects, 10)
      assert.equal(gcResp.orphanObjects, 2)
      assert.equal(gcResp.reclaimedBytes, 4096)
      assert.deepEqual(gcResp.sampleOrphanKeys, ["project-assets/orphan.glb"])
    })
  })

  describe("assetValidator multipart limit", () => {
    it("enforces 30 MiB default and allows multipart up to 512 MiB with warning", () => {
      const sample = makeMinimalGlb()
      const over30MiB = MAX_ASSET_UPLOAD_BYTES + 1
      const rejected = validateAssetFileInput({ name: "huge.glb", size: over30MiB }, sample)
      assert.equal(rejected.ok, false)
      assert.equal(rejected.format, "oversized")

      const allowed = validateAssetFileInput({ name: "huge.glb", size: over30MiB }, sample, {
        allowMultipart: true,
      })
      assert.equal(allowed.ok, true)
      assert.ok(allowed.warnings.includes("文件超过 30 MB，将自动使用分片上传"))

      const over512MiB = validateAssetFileInput(
        { name: "too-huge.glb", size: MAX_MULTIPART_ASSET_UPLOAD_BYTES + 1 },
        sample,
        { allowMultipart: true },
      )
      assert.equal(over512MiB.ok, false)
      assert.equal(over512MiB.format, "oversized")
    })
  })

  describe("twinRenderer computeBatchAssetProgress", () => {
    it("gates completion on Rust decode state, stays monotonic, and settles 404/failed assets", () => {
      const empty = computeBatchAssetProgress([], new Map())
      assert.equal(empty.total, 0)
      assert.equal(empty.percent, 100)
      assert.equal(empty.allReady, true)

      const fetchStates = new Map<string, TwinAssetFetchEntry>([
        ["a.glb", { state: "registered", bytesLoaded: 100, bytesTotal: 100 }],
        ["b.glb", { state: "registered", bytesLoaded: 100, bytesTotal: 100 }],
      ])
      const queued = computeBatchAssetProgress(["a.glb", "b.glb"], fetchStates, () => 0)
      assert.equal(queued.allReady, false)
      assert.ok(queued.percent < 100)

      const decoding = computeBatchAssetProgress(
        ["a.glb", "b.glb"],
        fetchStates,
        (k) => (k === "a.glb" ? 2 : 1),
        queued.percent,
      )
      assert.equal(decoding.decoded, 1)
      assert.equal(decoding.allReady, false)
      assert.ok(decoding.percent >= queued.percent && decoding.percent < 100)

      // Monotonic guard: regression in raw progress must not drop percentage.
      const clamped = computeBatchAssetProgress(["a.glb", "b.glb"], fetchStates, () => 0, 80)
      assert.equal(clamped.percent, 80)
      assert.equal(clamped.allReady, false)

      // 404 fetch_failed + Rust decode state 3 settle cleanly so allReady becomes true.
      const faultStates = new Map<string, TwinAssetFetchEntry>([
        ["ok.glb", { state: "registered" }],
        ["missing.glb", { state: "fetch_failed" }],
        ["corrupt.glb", { state: "registered" }],
      ])
      const settled = computeBatchAssetProgress(
        ["ok.glb", "missing.glb", "corrupt.glb"],
        faultStates,
        (k) => (k === "corrupt.glb" ? 3 : 2),
      )
      assert.equal(settled.decoded, 1)
      assert.equal(settled.failed, 2)
      assert.equal(settled.settled, 3)
      assert.equal(settled.percent, 100)
      assert.equal(settled.allReady, true)
    })

    it("does not fabricate bytesTotal when Content-Length is unknown or mixed", () => {
      const unknownOnly = new Map<string, TwinAssetFetchEntry>([
        ["stream-a.glb", { state: "fetching", bytesLoaded: 512 * 1024, bytesTotal: 0 }],
        ["stream-b.glb", { state: "registered", bytesLoaded: 1024 * 1024 }],
      ])
      const resUnknown = computeBatchAssetProgress(
        ["stream-a.glb", "stream-b.glb"],
        unknownOnly,
        () => 1,
      )
      assert.equal(resUnknown.bytesLoaded, 1536 * 1024)
      assert.equal(resUnknown.bytesTotal, 0)

      const mixed = new Map<string, TwinAssetFetchEntry>([
        ["known.glb", { state: "registered", bytesLoaded: 100, bytesTotal: 100 }],
        ["unknown.glb", { state: "fetching", bytesLoaded: 500, bytesTotal: 0 }],
      ])
      const resMixed = computeBatchAssetProgress(["known.glb", "unknown.glb"], mixed, () => 2)
      assert.equal(resMixed.bytesLoaded, 600)
      assert.equal(resMixed.bytesTotal, 0)

      const knownPlusEmptyFail = new Map<string, TwinAssetFetchEntry>([
        ["ok.glb", { state: "registered", bytesLoaded: 1024, bytesTotal: 1024 }],
        ["missing.glb", { state: "fetch_failed", bytesLoaded: 0, bytesTotal: 0 }],
      ])
      const resKnownFail = computeBatchAssetProgress(
        ["ok.glb", "missing.glb"],
        knownPlusEmptyFail,
        () => 2,
      )
      assert.equal(resKnownFail.bytesLoaded, 1024)
      assert.equal(resKnownFail.bytesTotal, 1024)

      const knownPlusPartialFail = new Map<string, TwinAssetFetchEntry>([
        ["ok.glb", { state: "registered", bytesLoaded: 100, bytesTotal: 100 }],
        ["aborted.glb", { state: "fetch_failed", bytesLoaded: 256, bytesTotal: 0 }],
      ])
      const resPartialFail = computeBatchAssetProgress(
        ["ok.glb", "aborted.glb"],
        knownPlusPartialFail,
        () => 2,
      )
      assert.equal(resPartialFail.bytesLoaded, 356)
      assert.equal(resPartialFail.bytesTotal, 0)

      const loaderUnknown = renderToStaticMarkup(
        React.createElement(CanvasLoadingOverlay, {
          locale: "zh",
          stage: "downloading",
          assetProgress: {
            total: 2,
            fetched: 1,
            decoded: 0,
            failed: 0,
            loading: 2,
            settled: 0,
            percent: 40,
            allReady: false,
            bytesLoaded: 2 * 1024 * 1024,
            bytesTotal: 0,
          },
        }),
      )
      assert.ok(loaderUnknown.includes("40% (0/2) · 2.0 MiB"))
      assert.equal(loaderUnknown.includes("2.0/2.0 MiB"), false)

      // Compressed Content-Length smaller than decoded bytes must fall back to unknown total.
      const compressed = new Map<string, TwinAssetFetchEntry>([
        ["gz.glb", { state: "fetching", bytesLoaded: 12 * 1024 * 1024, bytesTotal: 4 * 1024 * 1024 }],
      ])
      const resCompressed = computeBatchAssetProgress(["gz.glb"], compressed, () => 0)
      assert.equal(resCompressed.bytesLoaded, 12 * 1024 * 1024)
      assert.equal(resCompressed.bytesTotal, 0)

      // NaN / Infinity / negative byte values must never poison totals or percent.
      const badNums = new Map<string, TwinAssetFetchEntry>([
        ["nan.glb", { state: "fetching", bytesLoaded: Number.NaN, bytesTotal: Number.POSITIVE_INFINITY }],
        ["neg.glb", { state: "fetching", bytesLoaded: -10, bytesTotal: -5 }],
      ])
      const resBadNums = computeBatchAssetProgress(["nan.glb", "neg.glb"], badNums, () => 0)
      assert.equal(resBadNums.bytesLoaded, 0)
      assert.equal(resBadNums.bytesTotal, 0)
      assert.equal(Number.isFinite(resBadNums.percent), true)

      assert.equal(formatAssetProgressBytes(0, 0), "")
      assert.equal(formatAssetProgressBytes(32 * 1024, 0), " · <0.1 MiB")
      assert.equal(formatAssetProgressBytes(512, 1024), " · <0.1 MiB")
      assert.equal(formatAssetProgressBytes(0, 1024), "")
      assert.equal(formatAssetProgressBytes(2 * 1024 * 1024, 0), " · 2.0 MiB")
      assert.equal(formatAssetProgressBytes(1024 * 1024, 2 * 1024 * 1024), " · 1.0/2.0 MiB")
      assert.equal(formatAssetProgressBytes(12 * 1024 * 1024, 4 * 1024 * 1024), " · 12.0 MiB")
      assert.equal(formatAssetProgressBytes(Number.NaN, 1024), "")

      const loaderTiny = renderToStaticMarkup(
        React.createElement(CanvasLoadingOverlay, {
          locale: "zh",
          stage: "downloading",
          assetProgress: {
            total: 1,
            fetched: 0,
            decoded: 0,
            failed: 0,
            loading: 1,
            settled: 0,
            percent: 15,
            allReady: false,
            bytesLoaded: 32 * 1024,
            bytesTotal: 0,
          },
        }),
      )
      assert.ok(loaderTiny.includes("15% (0/1) · &lt;0.1 MiB"))
    })

    it("emits live byte updates for unknown Content-Length and records exact final bytes on registration", async () => {
      // Fallback arrayBuffer path with compressed Content-Length reports decoded length as total.
      const fakeBytes = new Uint8Array(256).fill(7)
      let reportedLoaded = 0
      let reportedTotal = 0
      const fakeResp = {
        headers: new Headers({ "content-length": "64" }),
        body: null,
        arrayBuffer: async () => fakeBytes.slice().buffer,
      } as unknown as Response
      const read = await readResponseBytesBounded(fakeResp, 1024, (loaded, total) => {
        reportedLoaded = loaded
        reportedTotal = total
      })
      assert.equal(read?.byteLength, 256)
      assert.equal(reportedLoaded, 256)
      assert.equal(reportedTotal, 256)

      // Host recomputeAssetProgress must emit on 0.1 MiB steps when percent stays pinned at 15%
      // and when bytesTotal switches between known and unknown.
      const statuses: TwinHostStatus[] = []
      const host = Object.create(TwinCanvasHost.prototype) as {
        disposed: boolean
        onStatus: (s: TwinHostStatus) => void
        instance: { binary_asset_decode_state: () => number }
        suppressInitialAssetStatus: boolean
        activeAssetBatchKeys: string[]
        assetBatchEpoch: number
        assetBatchReadyEmittedEpoch: number
        assetFetchStates: Map<string, TwinAssetFetchEntry>
        allAssetReadyWaiters: Array<(ok: boolean) => void>
        recomputeAssetProgress: (forceEmit?: boolean) => void
      }
      host.disposed = false
      host.onStatus = (s) => statuses.push(s)
      host.instance = { binary_asset_decode_state: () => 0 }
      host.suppressInitialAssetStatus = false
      host.activeAssetBatchKeys = ["stream.glb", "known.glb"]
      host.assetBatchEpoch = 1
      host.assetBatchReadyEmittedEpoch = 0
      host.assetFetchStates = new Map()
      host.allAssetReadyWaiters = []
      host.assetFetchStates.set("known.glb", {
        state: "fetching",
        bytesLoaded: 512 * 1024,
        bytesTotal: 1024 * 1024,
      })
      host.assetFetchStates.set("stream.glb", {
        state: "fetching",
        bytesLoaded: 64 * 1024,
        bytesTotal: 0,
      })
      host.recomputeAssetProgress()
      const initialCount = statuses.length
      assert.equal(statuses.at(-1)?.assetProgress?.bytesTotal, 0)

      host.assetFetchStates.set("stream.glb", {
        state: "fetching",
        bytesLoaded: 512 * 1024,
        bytesTotal: 0,
      })
      host.recomputeAssetProgress()
      assert.ok(statuses.length > initialCount, "expected status emit as unknown-length bytes grew")
      assert.equal(statuses.at(-1)?.assetProgress?.bytesLoaded, 1024 * 1024)
      assert.equal(statuses.at(-1)?.assetProgress?.bytesTotal, 0)

      // Once the streamed asset finishes with its exact final length, known total recovers.
      host.assetFetchStates.set("stream.glb", {
        state: "registered",
        bytesLoaded: 512 * 1024,
        bytesTotal: 512 * 1024,
      })
      host.recomputeAssetProgress()
      assert.equal(statuses.at(-1)?.assetProgress?.bytesTotal, 1536 * 1024)

      await assert.rejects(() => decodeProjectListAsync(new ArrayBuffer(4)))
    })
  })

  describe("SSR smoke tests", () => {
    it("renders WorkspaceAssetsView, Workspace assets nav, WorkspaceSettingsView cards, and CanvasLoadingOverlay", () => {
      const assetsHtml = renderToStaticMarkup(React.createElement(WorkspaceAssetsView))
      assert.ok(assetsHtml.includes("我的资产"))
      assert.ok(assetsHtml.includes("空间："))
      assert.ok(assetsHtml.includes("上传资产"))
      assert.ok(assetsHtml.includes("回收站"))

      const workspaceHtml = renderToStaticMarkup(
        React.createElement(Workspace, {
          view: "assets",
          onViewChange: () => {},
          items: [],
          trashItems: [],
          templates: [],
          folderId: null,
          error: "",
          pending: false,
          onReload: () => {},
          onAction: async () => {},
          onCloneTemplate: async () => {},
        }),
      )
      assert.ok(workspaceHtml.includes("我的资产"))
      assert.ok(workspaceHtml.includes("登录 / 注册账号"))

      const authDialogHtml = renderToStaticMarkup(
        React.createElement(AuthAccountDialog, {
          open: false,
          onOpenChange: () => {},
        }),
      )
      assert.equal(typeof authDialogHtml, "string")

      const settingsHtml = renderToStaticMarkup(React.createElement(WorkspaceSettingsView))
      assert.ok(settingsHtml.includes("资产工作空间隔离（Scope）"))
      assert.ok(settingsHtml.includes("对象存储孤儿资产维护（GC）"))

      const loaderIdle = renderToStaticMarkup(
        React.createElement(CanvasLoadingOverlay, { locale: "zh", stage: "building" }),
      )
      assert.ok(loaderIdle.includes("cp-icon-loader__sweep"))
      assert.equal(loaderIdle.includes("cp-icon-loader__bar"), false)
      assert.equal(loaderIdle.includes("cp-icon-loader__progress"), false)

      const loaderProgress = renderToStaticMarkup(
        React.createElement(CanvasLoadingOverlay, {
          locale: "zh",
          stage: "building",
          assetProgress: {
            total: 4,
            fetched: 3,
            decoded: 2,
            failed: 0,
            loading: 2,
            settled: 2,
            percent: 50,
            allReady: false,
            bytesLoaded: 512,
            bytesTotal: 1024,
          },
        }),
      )
      assert.ok(loaderProgress.includes("cp-icon-loader__bar"))
      assert.ok(loaderProgress.includes("50% (2/4)"))
    })
  })

  describe("auth, resumable uploads, references, and versions", () => {
    function createMemoryStorage(): Storage {
      const store = new Map<string, string>()
      return {
        get length() {
          return store.size
        },
        clear() {
          store.clear()
        },
        getItem(k: string) {
          return store.has(k) ? store.get(k)! : null
        },
        key(i: number) {
          return [...store.keys()][i] ?? null
        },
        removeItem(k: string) {
          store.delete(k)
        },
        setItem(k: string, v: string) {
          store.set(k, v)
        },
      }
    }

    it("round-trips DTPC auth, references, multipart status, version list, and changeNote", () => {
      const regBytes = encodeAuthRegisterReq({
        username: "alice",
        password: "password123",
        displayName: "Alice",
        tenantId: "tenant-alpha",
      })
      const regEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(new ByteBuffer(regBytes))
      assert.equal(regEnv.kind(), CatalogMessageKind.AuthRegisterReq)
      assert.equal(regEnv.authRegisterReq()?.username(), "alice")
      assert.equal(regEnv.authRegisterReq()?.tenantId(), "tenant-alpha")

      const loginBytes = encodeAuthLoginReq({ username: "alice", password: "password123" })
      const loginEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(
        new ByteBuffer(loginBytes),
      )
      assert.equal(loginEnv.kind(), CatalogMessageKind.AuthLoginReq)
      assert.equal(loginEnv.authLoginReq()?.username(), "alice")

      const upsertBytes = encodeAssetTemplateUpsert({
        name: "Pump",
        category: "3d",
        changeNote: "调整材质",
      })
      const upsertEnv = ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(
        new ByteBuffer(upsertBytes),
      )
      assert.equal(upsertEnv.assetTemplateUpsert()?.changeNote(), "调整材质")

      const sB = new Builder(256)
      const uId = sB.createString("u-1")
      const uName = sB.createString("alice")
      const uDisp = sB.createString("Alice")
      const uTen = sB.createString("tenant-alpha")
      const uRole = sB.createString("member")
      const uEff = sB.createString("tenant-alpha")
      const uTok = sB.createString("tok.sig")
      AuthSessionRespMsg.startAuthSessionRespMsg(sB)
      AuthSessionRespMsg.addAuthenticated(sB, true)
      AuthSessionRespMsg.addAuthRequired(sB, false)
      AuthSessionRespMsg.addUserId(sB, uId)
      AuthSessionRespMsg.addUsername(sB, uName)
      AuthSessionRespMsg.addDisplayName(sB, uDisp)
      AuthSessionRespMsg.addTenantId(sB, uTen)
      AuthSessionRespMsg.addRole(sB, uRole)
      AuthSessionRespMsg.addEffectiveOwnerScope(sB, uEff)
      AuthSessionRespMsg.addBoundByAuth(sB, true)
      AuthSessionRespMsg.addExpiresAtMs(sB, 1790000000000n)
      AuthSessionRespMsg.addAccessToken(sB, uTok)
      const sOff = AuthSessionRespMsg.endAuthSessionRespMsg(sB)
      ProjectCatalogEnvelope.startProjectCatalogEnvelope(sB)
      ProjectCatalogEnvelope.addKind(sB, CatalogMessageKind.AuthSessionResp)
      ProjectCatalogEnvelope.addAuthSessionResp(sB, sOff)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
        sB,
        ProjectCatalogEnvelope.endProjectCatalogEnvelope(sB),
      )
      const decodedSession = decodeAuthSessionResp(toExactArrayBuffer(sB.asUint8Array()))
      assert.equal(decodedSession.authenticated, true)
      assert.equal(decodedSession.boundByAuth, true)
      assert.equal(decodedSession.tenantId, "tenant-alpha")
      assert.equal(decodedSession.accessToken, "tok.sig")

      const rB = new Builder(256)
      const tIdOff = rB.createString("tpl-1")
      const hOff = rB.createString("a".repeat(64))
      const hashesVec = AssetReferencesRespMsg.createAssetHashesVector(rB, [hOff])
      const pIdOff = rB.createString("proj-1")
      const pNameOff = rB.createString("智慧工厂")
      const mHashOff = rB.createString("a".repeat(64))
      const mVec = AssetProjectRefItem.createMatchedHashesVector(rB, [mHashOff])
      const refItemOff = AssetProjectRefItem.createAssetProjectRefItem(
        rB,
        pIdOff,
        pNameOff,
        false,
        true,
        true,
        mVec,
      )
      const refsVec = AssetReferencesRespMsg.createReferencesVector(rB, [refItemOff])
      const rOff = AssetReferencesRespMsg.createAssetReferencesRespMsg(rB, tIdOff, hashesVec, refsVec)
      ProjectCatalogEnvelope.startProjectCatalogEnvelope(rB)
      ProjectCatalogEnvelope.addKind(rB, CatalogMessageKind.AssetReferencesResp)
      ProjectCatalogEnvelope.addAssetReferencesResp(rB, rOff)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
        rB,
        ProjectCatalogEnvelope.endProjectCatalogEnvelope(rB),
      )
      const decodedRefs = decodeAssetReferencesResp(toExactArrayBuffer(rB.asUint8Array()))
      assert.equal(decodedRefs.targetId, "tpl-1")
      assert.equal(decodedRefs.references[0]?.projectName, "智慧工厂")
      assert.equal(decodedRefs.references[0]?.inPublished, true)

      const mB = new Builder(256)
      const mUpId = mB.createString("up-99")
      const mFn = mB.createString("huge.glb")
      const mPartsVec = MultipartUploadStatusRespMsg.createUploadedPartNumbersVector(mB, [1, 3])
      MultipartUploadStatusRespMsg.startMultipartUploadStatusRespMsg(mB)
      MultipartUploadStatusRespMsg.addUploadId(mB, mUpId)
      MultipartUploadStatusRespMsg.addFilename(mB, mFn)
      MultipartUploadStatusRespMsg.addTotalBytes(mB, 1024n)
      MultipartUploadStatusRespMsg.addChunkBytes(mB, 256)
      MultipartUploadStatusRespMsg.addUploadedPartNumbers(mB, mPartsVec)
      MultipartUploadStatusRespMsg.addUploadedBytes(mB, 512n)
      MultipartUploadStatusRespMsg.addExpiresAtMs(mB, 1790000000000n)
      const mOff = MultipartUploadStatusRespMsg.endMultipartUploadStatusRespMsg(mB)
      ProjectCatalogEnvelope.startProjectCatalogEnvelope(mB)
      ProjectCatalogEnvelope.addKind(mB, CatalogMessageKind.MultipartUploadStatusResp)
      ProjectCatalogEnvelope.addMultipartUploadStatusResp(mB, mOff)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
        mB,
        ProjectCatalogEnvelope.endProjectCatalogEnvelope(mB),
      )
      const decodedStatus = decodeMultipartUploadStatusResp(toExactArrayBuffer(mB.asUint8Array()))
      assert.equal(decodedStatus.uploadId, "up-99")
      assert.deepEqual(decodedStatus.uploadedPartNumbers, [1, 3])
      assert.equal(decodedStatus.uploadedBytes, 512)

      const vB = new Builder(256)
      const vId = vB.createString("ver-2")
      const vTpl = vB.createString("tpl-1")
      const vName = vB.createString("Pump v2")
      const vCat = vB.createString("3d")
      const vNote = vB.createString("回滚至 v1")
      const vActor = vB.createString("alice")
      AssetVersionItem.startAssetVersionItem(vB)
      AssetVersionItem.addId(vB, vId)
      AssetVersionItem.addTemplateId(vB, vTpl)
      AssetVersionItem.addVersionNumber(vB, 2)
      AssetVersionItem.addName(vB, vName)
      AssetVersionItem.addCategory(vB, vCat)
      AssetVersionItem.addChangeNote(vB, vNote)
      AssetVersionItem.addCreatedBy(vB, vActor)
      AssetVersionItem.addCreatedAtMs(vB, 1700000000000n)
      AssetVersionItem.addPayloadByteLen(vB, 128)
      const vItemOff = AssetVersionItem.endAssetVersionItem(vB)
      const vVec = AssetVersionListMsg.createItemsVector(vB, [vItemOff])
      const vListOff = AssetVersionListMsg.createAssetVersionListMsg(vB, vVec)
      ProjectCatalogEnvelope.startProjectCatalogEnvelope(vB)
      ProjectCatalogEnvelope.addKind(vB, CatalogMessageKind.AssetVersionList)
      ProjectCatalogEnvelope.addAssetVersionList(vB, vListOff)
      ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
        vB,
        ProjectCatalogEnvelope.endProjectCatalogEnvelope(vB),
      )
      const decodedVersions = decodeAssetVersionList(toExactArrayBuffer(vB.asUint8Array()))
      assert.equal(decodedVersions.length, 1)
      assert.equal(decodedVersions[0]?.versionNumber, 2)
      assert.equal(decodedVersions[0]?.changeNote, "回滚至 v1")
      assert.equal(decodedVersions[0]?.createdBy, "alice")
      assert.equal(decodedVersions[0]?.payloadByteLen, 128)
    })

    it("persists auth tokens and resumes multipart uploads skipping already-uploaded parts", async () => {
      const hadWindow = "window" in globalThis
      const prevWindow = (globalThis as Record<string, unknown>).window
      const prevFetch = globalThis.fetch
      const storage = createMemoryStorage()
      ;(globalThis as Record<string, unknown>).window = { localStorage: storage }

      try {
        assert.equal(loadAuthToken(), null)
        saveAuthToken("jwt.demo.token")
        assert.equal(loadAuthToken(), "jwt.demo.token")
        assert.deepEqual(authHeaders(), { Authorization: "Bearer jwt.demo.token" })
        clearAuthToken()
        assert.equal(loadAuthToken(), null)

        const chunkBytes = 256 * 1024
        const totalBytes = 512 * 1024
        const blob = new Blob([new Uint8Array(totalBytes)], { type: "model/gltf-binary" })
        const fp = buildUploadFingerprint(blob, "resume-test.glb")
        saveResumableUploadEntry({
          fingerprint: fp,
          uploadId: "resume-up-1",
          filename: "resume-test.glb",
          totalBytes,
          chunkBytes,
          partCount: 2,
          updatedAt: Date.now(),
        })
        assert.equal(listResumableUploads().length, 1)
        assert.equal(loadResumableUploadEntry(fp)?.uploadId, "resume-up-1")

        const calls: string[] = []
        globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
          const url = String(input)
          const method = init?.method ?? "GET"
          calls.push(`${method} ${url}`)

          if (method === "GET" && url.endsWith("/api/project-assets/uploads/resume-up-1")) {
            const b = new Builder(256)
            const idOff = b.createString("resume-up-1")
            const vec = MultipartUploadStatusRespMsg.createUploadedPartNumbersVector(b, [1])
            MultipartUploadStatusRespMsg.startMultipartUploadStatusRespMsg(b)
            MultipartUploadStatusRespMsg.addUploadId(b, idOff)
            MultipartUploadStatusRespMsg.addTotalBytes(b, BigInt(totalBytes))
            MultipartUploadStatusRespMsg.addChunkBytes(b, chunkBytes)
            MultipartUploadStatusRespMsg.addUploadedPartNumbers(b, vec)
            MultipartUploadStatusRespMsg.addUploadedBytes(b, BigInt(chunkBytes))
            const off = MultipartUploadStatusRespMsg.endMultipartUploadStatusRespMsg(b)
            ProjectCatalogEnvelope.startProjectCatalogEnvelope(b)
            ProjectCatalogEnvelope.addKind(b, CatalogMessageKind.MultipartUploadStatusResp)
            ProjectCatalogEnvelope.addMultipartUploadStatusResp(b, off)
            ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
              b,
              ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
            )
            return new Response(toExactArrayBuffer(b.asUint8Array()), {
              status: 200,
              headers: { "Content-Type": "application/x-flatbuffers" },
            })
          }
          if (method === "PUT" && url.endsWith("/parts/2")) {
            const b = new Builder(128)
            const sha = b.createString("b".repeat(64))
            const off = MultipartUploadPartRespMsg.createMultipartUploadPartRespMsg(
              b,
              2,
              BigInt(chunkBytes),
              sha,
            )
            ProjectCatalogEnvelope.startProjectCatalogEnvelope(b)
            ProjectCatalogEnvelope.addKind(b, CatalogMessageKind.MultipartUploadPartResp)
            ProjectCatalogEnvelope.addMultipartUploadPartResp(b, off)
            ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
              b,
              ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
            )
            return new Response(toExactArrayBuffer(b.asUint8Array()), {
              status: 200,
              headers: { "Content-Type": "application/x-flatbuffers" },
            })
          }
          if (method === "POST" && url.endsWith("/complete")) {
            const b = new Builder(256)
            const urlOff = b.createString(`/api/project-assets/${"c".repeat(64)}/model/gltf-binary`)
            const keyOff = b.createString("c".repeat(64))
            const shaOff = b.createString("c".repeat(64))
            const mimeOff = b.createString("model/gltf-binary")
            const off = AssetUploadMsg.createAssetUploadMsg(
              b,
              urlOff,
              keyOff,
              shaOff,
              BigInt(totalBytes),
              mimeOff,
            )
            ProjectCatalogEnvelope.startProjectCatalogEnvelope(b)
            ProjectCatalogEnvelope.addKind(b, CatalogMessageKind.AssetUpload)
            ProjectCatalogEnvelope.addAssetUpload(b, off)
            ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
              b,
              ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
            )
            return new Response(toExactArrayBuffer(b.asUint8Array()), {
              status: 200,
              headers: { "Content-Type": "application/x-flatbuffers" },
            })
          }
          throw new Error(`Unexpected fetch: ${method} ${url}`)
        }) as typeof fetch

        const progressEvents: AssetUploadProgress[] = []
        const result = await projectsApi.uploadAsset(blob, "resume-test.glb", {
          forceMultipart: true,
          chunkBytes,
          onProgress: (p) => progressEvents.push(p),
        })
        assert.equal(result.url, `/api/project-assets/${"c".repeat(64)}/model/gltf-binary`)
        assert.deepEqual(calls, [
          "GET /api/project-assets/uploads/resume-up-1",
          "PUT /api/project-assets/uploads/resume-up-1/parts/2",
          "POST /api/project-assets/uploads/resume-up-1/complete",
        ])
        assert.ok(progressEvents.some((p) => p.resumed === true && p.skippedParts === 1))
        assert.equal(loadResumableUploadEntry(fp), null)
        clearResumableUploadEntry(fp)
      } finally {
        globalThis.fetch = prevFetch
        if (hadWindow) {
          ;(globalThis as Record<string, unknown>).window = prevWindow
        } else {
          delete (globalThis as Record<string, unknown>).window
        }
      }
    })
  })
})
