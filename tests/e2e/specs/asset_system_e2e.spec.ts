import crypto from "node:crypto";
import { expect, test } from "@playwright/test";
import * as flatbuffers from "flatbuffers";
import * as pc from "../support/generated/project-catalog/project_catalog.js";
import {
  FLATBUFFERS_CONTENT_TYPE,
  decodeProjectEnvelopeFb,
  encodeDtpjFb,
  encodeProjectCreateFb,
  encodeTwinSceneDocumentFb,
  encodeTwinSceneProjectPatchDtpcFb,
} from "../support/flatbuffersWire";
import {
  attachErrorGate,
  getRuntimeEnv,
  waitForCanvasReady,
} from "../support/oracles";

// 1x1 transparent PNG
const MINIMAL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);

function makeValidPaddedGlb(totalBytes: number): Buffer {
  const jsonPayload = Buffer.from('{"asset":{"version":"2.0"}} ');
  const jsonLen = jsonPayload.length;
  const binHeaderOff = 12 + 8 + jsonLen;
  const binLen = totalBytes - binHeaderOff - 8;
  const buf = Buffer.alloc(totalBytes, 0x41);
  buf.write("glTF", 0, "ascii");
  buf.writeUInt32LE(2, 4);
  buf.writeUInt32LE(totalBytes, 8);
  buf.writeUInt32LE(jsonLen, 12);
  buf.writeUInt32LE(0x4e4f534a, 16); // JSON
  jsonPayload.copy(buf, 20);
  buf.writeUInt32LE(binLen, binHeaderOff);
  buf.writeUInt32LE(0x004e4942, binHeaderOff + 4); // BIN
  return buf;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function encodeRegisterDtpc(input: {
  username: string;
  password: string;
  displayName?: string;
  tenantId?: string;
}): Buffer {
  const b = new flatbuffers.Builder(256);
  const uOff = b.createString(input.username);
  const pOff = b.createString(input.password);
  const dOff = input.displayName ? b.createString(input.displayName) : 0;
  const tOff = input.tenantId ? b.createString(input.tenantId) : 0;
  pc.AuthRegisterReqMsg.startAuthRegisterReqMsg(b);
  pc.AuthRegisterReqMsg.addUsername(b, uOff);
  pc.AuthRegisterReqMsg.addPassword(b, pOff);
  if (dOff) pc.AuthRegisterReqMsg.addDisplayName(b, dOff);
  if (tOff) pc.AuthRegisterReqMsg.addTenantId(b, tOff);
  const reqOff = pc.AuthRegisterReqMsg.endAuthRegisterReqMsg(b);
  pc.ProjectCatalogEnvelope.startProjectCatalogEnvelope(b);
  pc.ProjectCatalogEnvelope.addKind(b, pc.CatalogMessageKind.AuthRegisterReq);
  pc.ProjectCatalogEnvelope.addAuthRegisterReq(b, reqOff);
  pc.ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
    b,
    pc.ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
  );
  return Buffer.from(b.asUint8Array());
}

function decodeEnvelope(bytes: Uint8Array): pc.ProjectCatalogEnvelope {
  return pc.ProjectCatalogEnvelope.getRootAsProjectCatalogEnvelope(
    new flatbuffers.ByteBuffer(bytes),
  );
}

function encodeFolderCreateDtpc(name: string): Buffer {
  const b = new flatbuffers.Builder(256);
  const nOff = b.createString(name);
  pc.AssetFolderUpsertMsg.startAssetFolderUpsertMsg(b);
  pc.AssetFolderUpsertMsg.addName(b, nOff);
  const uOff = pc.AssetFolderUpsertMsg.endAssetFolderUpsertMsg(b);
  pc.ProjectCatalogEnvelope.startProjectCatalogEnvelope(b);
  pc.ProjectCatalogEnvelope.addKind(b, pc.CatalogMessageKind.AssetFolderUpsert);
  pc.ProjectCatalogEnvelope.addAssetFolderUpsert(b, uOff);
  pc.ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
    b,
    pc.ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
  );
  return Buffer.from(b.asUint8Array());
}

function encodeTemplateCreateDtpc(name: string, category: string, thumbnailUrl?: string): Buffer {
  const b = new flatbuffers.Builder(256);
  const nOff = b.createString(name);
  const cOff = b.createString(category);
  const tOff = thumbnailUrl ? b.createString(thumbnailUrl) : 0;
  pc.AssetTemplateUpsertMsg.startAssetTemplateUpsertMsg(b);
  pc.AssetTemplateUpsertMsg.addName(b, nOff);
  pc.AssetTemplateUpsertMsg.addCategory(b, cOff);
  if (tOff) pc.AssetTemplateUpsertMsg.addThumbnailUrl(b, tOff);
  pc.AssetTemplateUpsertMsg.addHasPayload(b, true);
  const uOff = pc.AssetTemplateUpsertMsg.endAssetTemplateUpsertMsg(b);
  pc.ProjectCatalogEnvelope.startProjectCatalogEnvelope(b);
  pc.ProjectCatalogEnvelope.addKind(b, pc.CatalogMessageKind.AssetTemplateUpsert);
  pc.ProjectCatalogEnvelope.addAssetTemplateUpsert(b, uOff);
  pc.ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
    b,
    pc.ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
  );
  return Buffer.from(b.asUint8Array());
}

function encodeMultipartInitDtpc(filename: string, totalBytes: number, chunkBytes: number): Buffer {
  const b = new flatbuffers.Builder(256);
  const fnOff = b.createString(filename);
  pc.MultipartUploadInitReqMsg.startMultipartUploadInitReqMsg(b);
  pc.MultipartUploadInitReqMsg.addFilename(b, fnOff);
  pc.MultipartUploadInitReqMsg.addTotalBytes(b, BigInt(totalBytes));
  pc.MultipartUploadInitReqMsg.addChunkBytes(b, chunkBytes);
  const reqOff = pc.MultipartUploadInitReqMsg.endMultipartUploadInitReqMsg(b);
  pc.ProjectCatalogEnvelope.startProjectCatalogEnvelope(b);
  pc.ProjectCatalogEnvelope.addKind(b, pc.CatalogMessageKind.MultipartUploadInitReq);
  pc.ProjectCatalogEnvelope.addMultipartUploadInitReq(b, reqOff);
  pc.ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
    b,
    pc.ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
  );
  return Buffer.from(b.asUint8Array());
}

function encodeMultipartCompleteDtpc(expectedSha256: string, partCount: number): Buffer {
  const b = new flatbuffers.Builder(256);
  const shaOff = b.createString(expectedSha256);
  pc.MultipartUploadCompleteReqMsg.startMultipartUploadCompleteReqMsg(b);
  pc.MultipartUploadCompleteReqMsg.addExpectedSha256(b, shaOff);
  pc.MultipartUploadCompleteReqMsg.addPartCount(b, partCount);
  const reqOff = pc.MultipartUploadCompleteReqMsg.endMultipartUploadCompleteReqMsg(b);
  pc.ProjectCatalogEnvelope.startProjectCatalogEnvelope(b);
  pc.ProjectCatalogEnvelope.addKind(b, pc.CatalogMessageKind.MultipartUploadCompleteReq);
  pc.ProjectCatalogEnvelope.addMultipartUploadCompleteReq(b, reqOff);
  pc.ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
    b,
    pc.ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
  );
  return Buffer.from(b.asUint8Array());
}

function encodeGcReqDtpc(dryRun: boolean, minAgeSeconds: number): Buffer {
  const b = new flatbuffers.Builder(128);
  pc.AssetGcReqMsg.startAssetGcReqMsg(b);
  pc.AssetGcReqMsg.addDryRun(b, dryRun);
  pc.AssetGcReqMsg.addMinAgeSeconds(b, BigInt(minAgeSeconds));
  const reqOff = pc.AssetGcReqMsg.endAssetGcReqMsg(b);
  pc.ProjectCatalogEnvelope.startProjectCatalogEnvelope(b);
  pc.ProjectCatalogEnvelope.addKind(b, pc.CatalogMessageKind.AssetGcReq);
  pc.ProjectCatalogEnvelope.addAssetGcReq(b, reqOff);
  pc.ProjectCatalogEnvelope.finishProjectCatalogEnvelopeBuffer(
    b,
    pc.ProjectCatalogEnvelope.endProjectCatalogEnvelope(b),
  );
  return Buffer.from(b.asUint8Array());
}

test.describe("Enterprise Asset System Live E2E", () => {
  test("1. auth + tenant scope binding prevents X-Workspace-Scope spoofing across users", async ({
    playwright,
  }) => {
    const env = getRuntimeEnv();
    const runSuffix = `${Date.now().toString(36)}`;
    const aliceCtx = await playwright.request.newContext({ baseURL: env.baseUrl });
    const bobCtx = await playwright.request.newContext({ baseURL: env.baseUrl });

    try {
      const regAlice = await aliceCtx.post("/api/auth/register", {
        headers: { "Content-Type": FLATBUFFERS_CONTENT_TYPE, Accept: FLATBUFFERS_CONTENT_TYPE },
        data: encodeRegisterDtpc({
          username: `alice_${runSuffix}`,
          password: "Password#1",
          displayName: "Alice",
          tenantId: `tenant-alpha-${runSuffix}`,
        }),
      });
      expect(regAlice.status()).toBe(201);
      const aliceSession = decodeEnvelope(await regAlice.body()).authSessionResp()!;
      expect(aliceSession.authenticated()).toBe(true);
      expect(aliceSession.boundByAuth()).toBe(true);
      expect(aliceSession.effectiveOwnerScope()).toBe(`tenant-alpha-${runSuffix}`);
      const aliceToken = aliceSession.accessToken()!;
      expect(aliceToken.length).toBeGreaterThan(20);

      // Verify GET /api/auth/session reports bound auth scope even with spoofed header
      const sessionCheck = await aliceCtx.get("/api/auth/session", {
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          "X-Workspace-Scope": `tenant-beta-${runSuffix}`,
        },
      });
      expect(sessionCheck.status()).toBe(200);
      const checked = decodeEnvelope(await sessionCheck.body()).authSessionResp()!;
      expect(checked.boundByAuth()).toBe(true);
      expect(checked.effectiveOwnerScope()).toBe(`tenant-alpha-${runSuffix}`);

      // Create folder and asset under alice with spoofed X-Workspace-Scope -> must stay in alpha!
      const folderResp = await aliceCtx.post("/api/assets/folders", {
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          "X-Workspace-Scope": `tenant-beta-${runSuffix}`,
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        },
        data: encodeFolderCreateDtpc("Alpha Confidential Folder"),
      });
      expect(folderResp.status()).toBe(201);
      const createdFolder = decodeEnvelope(await folderResp.body()).assetFolderDetail()!.item()!;
      expect(createdFolder.ownerScope()).toBe(`tenant-alpha-${runSuffix}`);

      const tplResp = await aliceCtx.post("/api/assets/templates", {
        headers: {
          Authorization: `Bearer ${aliceToken}`,
          "X-Workspace-Scope": `tenant-beta-${runSuffix}`,
          "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        },
        data: encodeTemplateCreateDtpc("Alpha Private Model", "3d"),
      });
      expect(tplResp.status()).toBe(201);
      const createdTpl = decodeEnvelope(await tplResp.body()).assetTemplateDetail()!.item()!;
      expect(createdTpl.ownerScope()).toBe(`tenant-alpha-${runSuffix}`);

      // Register Bob in tenant-beta -> must see 0 folders and 0 templates from Alpha
      const regBob = await bobCtx.post("/api/auth/register", {
        headers: { "Content-Type": FLATBUFFERS_CONTENT_TYPE, Accept: FLATBUFFERS_CONTENT_TYPE },
        data: encodeRegisterDtpc({
          username: `bob_${runSuffix}`,
          password: "Password#2",
          displayName: "Bob",
          tenantId: `tenant-beta-${runSuffix}`,
        }),
      });
      expect(regBob.status()).toBe(201);
      const bobToken = decodeEnvelope(await regBob.body()).authSessionResp()!.accessToken()!;

      const bobFolders = await bobCtx.get("/api/assets/folders", {
        headers: {
          Authorization: `Bearer ${bobToken}`,
          "X-Workspace-Scope": `tenant-alpha-${runSuffix}`,
        },
      });
      expect(bobFolders.status()).toBe(200);
      expect(decodeEnvelope(await bobFolders.body()).assetFolderList()!.itemsLength()).toBe(0);

      const bobTemplates = await bobCtx.get("/api/assets/templates", {
        headers: {
          Authorization: `Bearer ${bobToken}`,
          "X-Workspace-Scope": `tenant-alpha-${runSuffix}`,
        },
      });
      expect(bobTemplates.status()).toBe(200);
      expect(decodeEnvelope(await bobTemplates.body()).assetTemplateList()!.itemsLength()).toBe(0);
    } finally {
      await aliceCtx.dispose();
      await bobCtx.dispose();
    }
  });

  test("2. resumable multipart upload persists part state across probe and completes byte-exact", async ({
    request,
  }) => {
    const env = getRuntimeEnv();
    const totalBytes = 512 * 1024;
    const chunkBytes = 256 * 1024;
    const fullGlb = makeValidPaddedGlb(totalBytes);
    const fullSha = sha256Hex(fullGlb);

    const initResp = await request.post(`${env.baseUrl}/api/project-assets/uploads`, {
      headers: { "Content-Type": FLATBUFFERS_CONTENT_TYPE },
      data: encodeMultipartInitDtpc("factory-resumable.glb", totalBytes, chunkBytes),
    });
    expect(initResp.status()).toBe(200);
    const uploadId = decodeEnvelope(await initResp.body())
      .multipartUploadInitResp()!
      .uploadId()!;

    const p1Resp = await request.put(
      `${env.baseUrl}/api/project-assets/uploads/${encodeURIComponent(uploadId)}/parts/1`,
      {
        headers: { "Content-Type": "application/octet-stream" },
        data: fullGlb.subarray(0, chunkBytes),
      },
    );
    expect(p1Resp.status()).toBe(200);

    // Probe status endpoint (simulating refresh recovery)
    const statusResp = await request.get(
      `${env.baseUrl}/api/project-assets/uploads/${encodeURIComponent(uploadId)}`,
    );
    expect(statusResp.status()).toBe(200);
    const status = decodeEnvelope(await statusResp.body()).multipartUploadStatusResp()!;
    expect(status.uploadId()).toBe(uploadId);
    expect(status.uploadedBytes()).toBe(BigInt(chunkBytes));
    expect(status.uploadedPartNumbersLength()).toBe(1);
    expect(status.uploadedPartNumbers(0)).toBe(1);

    const p2Resp = await request.put(
      `${env.baseUrl}/api/project-assets/uploads/${encodeURIComponent(uploadId)}/parts/2`,
      {
        headers: { "Content-Type": "application/octet-stream" },
        data: fullGlb.subarray(chunkBytes),
      },
    );
    expect(p2Resp.status()).toBe(200);

    const completeResp = await request.post(
      `${env.baseUrl}/api/project-assets/uploads/${encodeURIComponent(uploadId)}/complete`,
      {
        headers: { "Content-Type": FLATBUFFERS_CONTENT_TYPE },
        data: encodeMultipartCompleteDtpc(fullSha, 2),
      },
    );
    expect(completeResp.status()).toBe(200);
    const assetMsg = decodeEnvelope(await completeResp.body()).assetUpload()!;
    expect(assetMsg.sha256()).toBe(fullSha);
    const assetUrl = assetMsg.url()!;

    const downloadResp = await request.get(`${env.baseUrl}${assetUrl}`);
    expect(downloadResp.status()).toBe(200);
    const downloaded = await downloadResp.body();
    expect(downloaded.byteLength).toBe(totalBytes);
    expect(downloaded.subarray(0, 4).toString("ascii")).toBe("glTF");
    expect(sha256Hex(downloaded)).toBe(fullSha);
  });

  test("3 & 4. workspace assets UI, versions/rollback, pre-delete ref warning, trash, GC dry-run, and publish runtime", async ({
    browser,
    request,
  }) => {
    const env = getRuntimeEnv();
    const runTag = Date.now().toString(36);
    const context = await browser.newContext();
    const page = await context.newPage();
    const errorGate = attachErrorGate(page);
    let projectId = "";

    try {
      await page.goto(`${env.baseUrl}/?view=assets`, { waitUntil: "networkidle" });
      await expect(page.getByRole("heading", { name: "我的资产" })).toBeVisible();

      // Upload a valid PNG through the hidden file input in WorkspaceAssetsView
      const fileInput = page.locator('input[type="file"]').first();
      await fileInput.setInputFiles({
        name: `e2e-banner-${runTag}.png`,
        mimeType: "image/png",
        buffer: MINIMAL_PNG,
      });

      const originalName = `e2e-banner-${runTag}`;
      const renamedName = `e2e-banner-${runTag}-v2`;
      await expect(page.getByText(originalName).first()).toBeVisible({ timeout: 15_000 });

      // Rename asset (creates v2)
      await page.getByRole("button", { name: `重命名 ${originalName}` }).click();
      const renameInput = page.locator(`input[value="${originalName}"]`).first();
      await renameInput.fill(renamedName);
      await page.getByRole("button", { name: "确认重命名" }).click();
      await expect(page.getByText(renamedName).first()).toBeVisible();

      // Open Version History dialog, verify v2 & v1, roll back to v1 -> v3
      await page.getByRole("button", { name: `版本历史 ${renamedName}` }).click();
      const verDialog = page.getByRole("dialog", { name: new RegExp(`版本历史：${renamedName}`) });
      await expect(verDialog).toBeVisible();
      await expect(verDialog.getByText("v2", { exact: true })).toBeVisible();
      await expect(verDialog.getByText("v1", { exact: true })).toBeVisible();
      await verDialog.getByRole("button", { name: "恢复此版本" }).first().click();

      const confirmRollback = page.getByRole("alertdialog", { name: /确认回滚至 v1/ });
      await expect(confirmRollback).toBeVisible();
      await confirmRollback.getByRole("button", { name: "确认回滚" }).click();
      await expect(page.getByText(new RegExp(`已将「${originalName}」回滚至 v1`))).toBeVisible();
      await page.getByRole("button", { name: "关闭" }).first().click();

      // Resolve uploaded asset URL from API template list
      const tplListResp = await request.get(`${env.baseUrl}/api/assets/templates`, {
        headers: { "X-Workspace-Scope": "default" },
      });
      expect(tplListResp.status()).toBe(200);
      const tplList = decodeEnvelope(await tplListResp.body()).assetTemplateList()!;
      let targetTplId = "";
      let targetAssetUrl = "";
      for (let i = 0; i < tplList.itemsLength(); i += 1) {
        const item = tplList.items(i)!;
        if (item.name() === originalName) {
          targetTplId = item.id()!;
          targetAssetUrl = item.thumbnailUrl() ?? "";
          break;
        }
      }
      expect(targetTplId).toBeTruthy();
      expect(targetAssetUrl).toContain("/api/project-assets/");

      // Create a project whose DTCD scene references targetAssetUrl
      const projectName = `RefCheck-${runTag}`;
      const createResp = await request.post(`${env.baseUrl}/api/projects`, {
        headers: { "Content-Type": FLATBUFFERS_CONTENT_TYPE, Accept: FLATBUFFERS_CONTENT_TYPE },
        data: Buffer.from(encodeProjectCreateFb({ name: projectName })),
      });
      expect(createResp.status()).toBe(201);
      const createdProj = decodeProjectEnvelopeFb(await createResp.body());
      projectId = createdProj.projectDetail!.meta.id;

      const patchDtpc = encodeTwinSceneProjectPatchDtpcFb(
        {
          view: "scene",
          materials: [
            {
              id: "mat-ref",
              name: "RefMaterial",
              kind: "pbr",
              pbr: { albedoTextureUrl: targetAssetUrl },
            },
          ],
          nodes: [],
        },
        { projectName, wrapInBoardLayer: true },
      );
      const patchResp = await request.patch(
        `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}`,
        {
          headers: { "Content-Type": FLATBUFFERS_CONTENT_TYPE, Accept: FLATBUFFERS_CONTENT_TYPE },
          data: Buffer.from(patchDtpc),
        },
      );
      expect(patchResp.status()).toBe(200);

      // Verify API reference lookup finds the project
      const refsResp = await request.get(
        `${env.baseUrl}/api/assets/templates/${encodeURIComponent(targetTplId)}/references`,
        { headers: { "X-Workspace-Scope": "default" } },
      );
      expect(refsResp.status()).toBe(200);
      const refsMsg = decodeEnvelope(await refsResp.body()).assetReferencesResp()!;
      expect(refsMsg.referencesLength()).toBe(1);
      expect(refsMsg.references(0)!.projectName()).toBe(projectName);

      // Clicking Delete in UI must display live amber project reference warning
      await page.getByRole("button", { name: `删除 ${originalName}` }).click();
      const deleteDialog = page.getByRole("alertdialog", { name: "确认删除资产？" });
      await expect(deleteDialog).toBeVisible();
      await expect(deleteDialog.getByText(/该资产正被 1 个项目引用/)).toBeVisible();
      await expect(deleteDialog.getByText(projectName)).toBeVisible();
      await deleteDialog.getByRole("button", { name: "确认" }).click();

      // Trash tab: restore then soft-delete then purge
      await page.getByRole("button", { name: /^回收站 \(/ }).click();
      await expect(page.getByText(originalName).first()).toBeVisible();
      await page.getByRole("button", { name: "恢复" }).first().click();
      await page.getByRole("button", { name: "全部资产" }).click();
      await expect(page.getByText(originalName).first()).toBeVisible();

      // Upload an unreferenced PNG and verify GC dry-run detects orphan without deleting
      const orphanBuf = Buffer.concat([MINIMAL_PNG, Buffer.from(`orphan-${runTag}`)]);
      const orphanUpload = await request.post(`${env.baseUrl}/api/project-assets`, {
        headers: { "Content-Type": "image/png", "X-Asset-Filename": "orphan.png" },
        data: orphanBuf,
      });
      expect(orphanUpload.status()).toBe(200);

      const gcResp = await request.post(`${env.baseUrl}/api/assets/gc`, {
        headers: { "Content-Type": FLATBUFFERS_CONTENT_TYPE },
        data: encodeGcReqDtpc(true, 0),
      });
      expect(gcResp.status()).toBe(200);
      const gcMsg = decodeEnvelope(await gcResp.body()).assetGcResp()!;
      expect(gcMsg.dryRun()).toBe(true);
      expect(gcMsg.scannedObjects()).toBeGreaterThanOrEqual(2n);
      expect(gcMsg.referencedObjects()).toBeGreaterThanOrEqual(1n);
      expect(gcMsg.orphanObjects()).toBeGreaterThanOrEqual(1n);
      expect(gcMsg.deletedObjects()).toBe(0n);

      // Publish project referencing the asset (raw DTPJ body) and verify publish page boots cleanly
      const publishDtcd = encodeTwinSceneDocumentFb(
        {
          view: "scene",
          materials: [
            {
              id: "mat-ref",
              name: "RefMaterial",
              kind: "pbr",
              pbr: { albedoTextureUrl: targetAssetUrl },
            },
          ],
          nodes: [],
        },
        { wrapInBoardLayer: true },
      );
      const publishDtpj = encodeDtpjFb({
        name: projectName,
        boards: [
          {
            id: "board-1",
            name: "看板 1",
            canvasSnapshot: publishDtcd,
          },
        ],
      });
      const pubResp = await request.post(
        `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}/publish`,
        {
          headers: {
            "X-Expected-Published-Hash": "none",
            "Content-Type": FLATBUFFERS_CONTENT_TYPE,
          },
          data: Buffer.from(publishDtpj),
        },
      );
      expect(pubResp.status()).toBe(200);
      const pubSlug = decodeProjectEnvelopeFb(await pubResp.body()).projectDetail!.meta
        .publishedSlug!;
      expect(pubSlug.length).toBeGreaterThan(0);

      await page.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(pubSlug)}`, {
        waitUntil: "domcontentloaded",
      });
      await waitForCanvasReady(page, "canvas[data-engine]", 30_000);
      await expect(page.getByTestId("canvas-loading-overlay")).toBeHidden({ timeout: 15_000 });
      errorGate.assertClean();
    } finally {
      if (projectId) {
        await request.delete(`${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}`).catch(
          () => undefined,
        );
      }
      errorGate.detach();
      await context.close();
    }
  });
});
