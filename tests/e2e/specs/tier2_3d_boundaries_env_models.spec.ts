import { randomUUID } from "node:crypto";
import * as flatbuffers from "flatbuffers";
import { expect, test, type APIResponse, type Page } from "@playwright/test";
import {
  KIT_GLB_ASSETS,
  KIT_HDR_ASSETS,
  createFakeExeBuffer,
  createFakeOsgbBuffer,
  createMinimalGltfJsonBuffer,
  createMinimalTwinSceneV2Document,
  createTruncatedCorruptGlbBuffer,
} from "../support/twin3dFixtures";
import {
  DTCD_FILE_IDENTIFIER,
  FLATBUFFERS_CONTENT_TYPE,
  decodeProjectEnvelopeFb,
  encodeDtpjFb,
  encodeKitScene3DFb,
  encodeProjectPatchFb,
  encodeTwinSceneProjectPatchDtpcFb,
  type TwinSceneDocumentInput,
} from "../support/flatbuffersWire";
import * as cd from "../support/generated/canvas-document/canvas_document.js";
import {
  assertCanvasGrayscale,
  assertCanvasMutated,
  assertCanvasNonBlank,
  assertCanvasRegionMutated,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  computeCanvasMeanLuminance,
  create3DProject,
  createNew3DMaterial,
  createProjectViaApi,
  dolly3DCanvas,
  enterTwin3DEditMode,
  expandInspectorSection,
  expandSkySubbox,
  forceWebGl2Fallback,
  frame3DCamera,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  insertTwin3DPreset,
  mockMobileBrowserUA,
  openPublishedAndWaitReady,
  orbit3DCanvas,
  publishCurrentProject,
  readTelemetryBar,
  select3DMaterial,
  select3DTreeNode,
  selectFieldOption,
  selectRightPanelTab,
  selectTwin3DCategory,
  selectWhaleTwinLayer,
  setFieldNumber,
  setFieldRange,
  setFieldSwitch,
  setFieldText,
  setFieldVec3,
  setSkyTextureUrl,
  toggleDebugTelemetryHud,
  tryUploadLocal3DAssetViaInput,
  uploadLocal3DAssetViaInput,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const createdIds: string[] = [];

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test.afterEach(async ({ request }) => {
  await cleanupProjects(request, createdIds);
  createdIds.length = 0;
});

async function readApiErrorMessage(resp: APIResponse): Promise<string> {
  const bytes = await resp.body();
  if (
    bytes.byteLength >= 12 &&
    bytes[4] === 0x44 &&
    bytes[5] === 0x54 &&
    bytes[6] === 0x50 &&
    bytes[7] === 0x43
  ) {
    const env = decodeProjectEnvelopeFb(bytes);
    return env.errorMessage ?? "";
  }
  return new TextDecoder().decode(bytes);
}

function packDtcd(snapshot: cd.CanvasDocumentSnapshotT): Uint8Array {
  const builder = new flatbuffers.Builder(2048);
  const offset = snapshot.pack(builder);
  builder.finish(offset, DTCD_FILE_IDENTIFIER);
  return builder.asUint8Array();
}

async function patchDtcdViaApi(
  page: Page,
  projectId: string,
  dtcdBytes: Uint8Array,
  boardName = "看板 1",
): Promise<{ status: number; errorMessage: string }> {
  const env = getRuntimeEnv();
  const dtpjBytes = encodeDtpjFb({
    name: "3D场景项目",
    boards: [
      {
        id: randomUUID(),
        name: boardName,
        canvasSnapshot: dtcdBytes,
        runtime: { view: "board", cuboids: [] },
      },
    ],
  });
  const dtpcBytes = encodeProjectPatchFb({ dtpjSnapshot: dtpjBytes });
  const resp = await page.request.patch(
    `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}`,
    {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.from(dtpcBytes),
    },
  );
  const status = resp.status();
  const errorMessage = status >= 400 ? await readApiErrorMessage(resp) : "";
  return { status, errorMessage };
}

async function patchTwinSceneViaApi(
  page: Page,
  projectId: string,
  doc: TwinSceneDocumentInput,
  options: {
    layerId?: string;
    layerName?: string;
    presetId?: string;
    wrapInBoardLayer?: boolean;
  } = {},
): Promise<{ status: number; errorMessage: string }> {
  const env = getRuntimeEnv();
  const dtpcBytes = encodeTwinSceneProjectPatchDtpcFb(doc, {
    wrapInBoardLayer: options.wrapInBoardLayer ?? true,
    layerId: options.layerId,
    layerName: options.layerName,
    presetId: options.presetId,
  });
  const resp = await page.request.patch(
    `${env.baseUrl}/api/projects/${encodeURIComponent(projectId)}`,
    {
      headers: {
        "Content-Type": FLATBUFFERS_CONTENT_TYPE,
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.from(dtpcBytes),
    },
  );
  const status = resp.status();
  const errorMessage = status >= 400 ? await readApiErrorMessage(resp) : "";
  return { status, errorMessage };
}

async function addBoardLayerPreset(page: Page, category: string, presetName: string): Promise<void> {
  const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
  await expect(boardTree).toBeVisible();
  const beforeCount = await boardTree.locator('[role="treeitem"]').count();
  const nav = page.locator('nav[aria-label="组件分类"]');
  await expect(nav).toBeVisible();
  await nav.getByRole("button", { name: category, exact: true }).first().click();
  const popup = page.locator('section[aria-label="组件库"]');
  await expect(popup).toBeVisible();
  const card = popup
    .locator("button")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${presetName}$`) }) })
    .first();
  await expect(card).toBeAttached();
  await card.scrollIntoViewIfNeeded();
  await card.dblclick();
  await expect
    .poll(async () => boardTree.locator('[role="treeitem"]').count(), { timeout: 10_000 })
    .toBeGreaterThan(beforeCount);
  await waitForAnimationFrames(page, 3);
}

// ============================================================================
// E2E-01 Boundaries: Usage Conditions & Local-Deploy Boundaries (T2-01-01..T2-01-06)
// ============================================================================
test.describe("Tier 2 E2E-01 — Usage Conditions & Local-Deploy Boundaries", () => {
  test("T2-01-01 @parity-m1 Unsupported executable & raw .osgb upload rejection (U5, U7, E7)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/400|415|Bad Request|Unsupported Media Type|Failed to load resource/i],
    });
    try {
      const env = getRuntimeEnv();
      await create3DProject(page, request, "blank-3d", "t2-01-01", { trackIds: createdIds });
      await enterTwin3DEditMode(page, "menu");

      // 1. Direct API upload of executable (.exe) -> 400 or 415 citing supported formats
      const exeRes = await request.post(`${env.baseUrl}/api/project-assets`, {
        headers: {
          "Content-Type": "application/x-msdownload",
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "X-Asset-Filename": "malware.exe",
        },
        data: createFakeExeBuffer(),
      });
      expect([400, 415]).toContain(exeRes.status());
      const exeText = await readApiErrorMessage(exeRes);
      expect(exeText).toMatch(/glb|gltf|obj|stl|ply|splat|不支持|格式/i);

      // 2. Direct API upload of raw .osgb -> 400 or 415 with GISBox / 3D Tiles hint
      const osgbRes = await request.post(`${env.baseUrl}/api/project-assets`, {
        headers: {
          "Content-Type": "application/octet-stream",
          Accept: FLATBUFFERS_CONTENT_TYPE,
          "X-Asset-Filename": "tile_0_0.osgb",
        },
        data: createFakeOsgbBuffer(),
      });
      expect([400, 415]).toContain(osgbRes.status());
      const osgbText = await readApiErrorMessage(osgbRes);
      expect(osgbText).toMatch(/osgb|GISBox|3D\s*Tiles|倾斜摄影|不支持/i);

      // 3. UI 导入模型 flow with raw .osgb surfaces clean alert without crashing editor
      const uiUpload = await tryUploadLocal3DAssetViaInput(page, {
        name: "tile_0_0.osgb",
        mimeType: "application/octet-stream",
        buffer: createFakeOsgbBuffer(),
      });
      expect([400, 415]).toContain(uiUpload.status);
      if (uiUpload.clientRejected) {
        expect(uiUpload.message ?? "").toMatch(/GISBox|3D\s*Tiles|osgb|不支持/i);
      }
      await expect(page.getByText(/GISBox|3D\s*Tiles|osgb|不支持/i).first()).toBeVisible();
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-01-02 @baseline Empty (0-byte) & Oversize (> 30 MiB) upload rejection (MAX_FILE_BYTES)", async ({
    request,
  }) => {
    const env = getRuntimeEnv();

    // 0-byte upload must return 400 with localized error
    const emptyRes = await request.post(`${env.baseUrl}/api/project-assets`, {
      headers: {
        "Content-Type": "application/octet-stream",
        Accept: FLATBUFFERS_CONTENT_TYPE,
      },
      data: Buffer.alloc(0),
    });
    expect(emptyRes.status()).toBe(400);
    const emptyBody = await readApiErrorMessage(emptyRes);
    expect(emptyBody).toContain("素材文件为空");

    // 31 MiB (> MAX_FILE_BYTES = 30 MiB) must return 413 Payload Too Large cleanly
    const oversizeBytes = Buffer.alloc(31 * 1024 * 1024, 0x41);
    const oversizeRes = await request.post(`${env.baseUrl}/api/project-assets`, {
      headers: { "Content-Type": "application/octet-stream" },
      data: oversizeBytes,
    });
    expect(oversizeRes.status()).toBe(413);

    // Server remains healthy after rejecting oversize payload
    const healthRes = await request.get(`${env.baseUrl}/api/health`);
    expect(healthRes.status()).toBe(200);
  });

  test("T2-01-03 @parity-m3 Corrupt / truncated .glb binary handling", async ({ page, request }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/glb|gltf|asset|parse|corrupt|invalid|400|422/i],
    });
    try {
      const proj = await create3DProject(page, request, "blank-3d", "t2-01-03", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const upload = await tryUploadLocal3DAssetViaInput(page, {
        name: "corrupt_model.glb",
        mimeType: "model/gltf-binary",
        buffer: createTruncatedCorruptGlbBuffer(),
      });

      if (upload.status === 200) {
        expect(upload.url).toContain("/api/project-assets/");
        // If server accepts raw bytes, engine/editor load must surface structured asset error without Wasm panic
        await expect(page.getByText(/解析失败|模型加载失败|损坏|格式|错误/).first()).toBeVisible({
          timeout: 15_000,
        });
      } else {
        expect([400, 415, 422]).toContain(upload.status);
        if (upload.clientRejected) {
          expect(upload.message ?? "").toMatch(/损坏|无效|格式|失败|GLB/i);
        }
        await expect(page.getByText(/损坏|无效|格式|失败/).first()).toBeVisible();
      }

      // Canvas and project API stay alive with zero uncaught pageerror
      await waitForCanvasReady(page);
      const savedProj = await getProjectViaApi(request, proj.id);
      expect(savedProj.meta.id).toBe(proj.id);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-01-04 @baseline SwiftShader software WebGL2 fallback (U2, U3)", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      // Force WebGL2 fallback path even when WebGPU is available in host Chrome
      await forceWebGl2Fallback(page);
      await create3DProject(page, request, "industrial-park", "t2-01-04", {
        trackIds: createdIds,
      });

      const canvas = await waitForCanvasReady(page);
      await expect(canvas).toHaveAttribute("data-engine", "webgl2");
      const metrics = await assertCanvasNonBlank(page);
      expect(metrics.uniqueColors).toBeGreaterThan(2);

      // Enter 3D edit mode and verify orbit interaction renders cleanly on WebGL2 fallback
      await enterTwin3DEditMode(page, "menu");
      const before = await captureCanvasPng(page);
      await orbit3DCanvas(page, 120, 40);
      const after = await captureCanvasPng(page);
      assertCanvasMutated(before, after, 0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-01-05 @parity-m1 Light-3D 仅移动端生效 mobile browser UA vs desktop/remote-control mode (U4, E10)", async ({
    browser,
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    let mobileContext: Awaited<ReturnType<typeof browser.newContext>> | null = null;
    let desktopPubPage: Page | null = null;
    let remotePubPage: Page | null = null;
    try {
      const proj = await create3DProject(page, request, "industrial-park", "t2-01-05", {
        trackIds: createdIds,
      });

      const baseDoc = createMinimalTwinSceneV2Document();
      const doc = createMinimalTwinSceneV2Document({
        sceneSettings: {
          ...baseDoc.sceneSettings,
          light3d: { mode: "mobileOnly", minGpuScore: 30, cacheBytes: 0 },
        },
        nodes: [
          ...baseDoc.nodes,
          {
            id: "mk-e10",
            name: "标绘点位E10",
            kind: "marker",
            independentOrigin: { enabled: true, lon: 120.15, lat: 30.28, alt: 5 },
            props: { lon: 120.15, lat: 30.28, alt: 5 },
          },
        ],
      });

      const { status } = await patchTwinSceneViaApi(page, proj.id, doc, {
        layerId: "whaletwin-main",
        layerName: "鲸孪生场景",
        presetId: "3d-whaletwin-park",
      });
      expect(status).toBe(200);
      await page.reload();
      await waitForCanvasReady(page);
      const { publishPath } = await publishCurrentProject(page);

      // 1. Mobile browser UA -> activates Light-3D (hides 模型层/植被, keeps 标绘层 interactive)
      mobileContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
      await mockMobileBrowserUA(mobileContext);
      const mobilePub = await openPublishedAndWaitReady(mobileContext, publishPath, {
        checkNonBlank: true,
      });
      await expect(
        mobilePub.page
          .locator('[data-light3d="active"], canvas.scene[data-light3d="true"], [data-render-mode="light3d"]')
          .first(),
      ).toBeVisible({ timeout: 15_000 });
      await expect(
        mobilePub.page
          .locator('.light3d-plotting-overlay [data-layer-kind="plotting"], .light3d-plotting-overlay .twin-plotting-layer, [data-layer-kind="plotting"], .twin-plotting-layer')
          .first(),
      ).toBeVisible({ timeout: 15_000 });
      mobilePub.errorGate?.assertClean();
      mobilePub.errorGate?.detach();
      await mobilePub.page.close();

      // 2. Desktop UA -> stays full 3D
      const desktopOpened = await openPublishedAndWaitReady(page.context(), publishPath);
      desktopPubPage = desktopOpened.page;
      await expect(desktopPubPage.locator('[data-light3d="active"], canvas.scene[data-light3d="true"]')).toHaveCount(0);
      desktopOpened.errorGate?.assertClean();
      desktopOpened.errorGate?.detach();
      await desktopPubPage.close();
      desktopPubPage = null;

      // 3. Mobile UA + remoteApp=1 -> remote-control companion app keeps full 3D
      const sep = publishPath.includes("?") ? "&" : "?";
      const remoteOpened = await openPublishedAndWaitReady(mobileContext, `${publishPath}${sep}remoteApp=1`);
      remotePubPage = remoteOpened.page;
      await expect(remotePubPage.locator('[data-light3d="active"], canvas.scene[data-light3d="true"]')).toHaveCount(0);
      remoteOpened.errorGate?.assertClean();
      remoteOpened.errorGate?.detach();

      errorGate.assertClean();
    } finally {
      await desktopPubPage?.close();
      await remotePubPage?.close();
      await mobileContext?.close();
      errorGate.detach();
    }
  });

  test("T2-01-06 @parity-m1 DrawCall > 1,000, Vertices > 1,000,000 & Texture > 1K telemetry warnings (U8)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank-3d", "t2-01-06", {
        trackIds: createdIds,
      });

      const unmergedMaterials = Array.from({ length: 34 }, (_, idx) => ({
        id: `mat-unmerged-${idx}`,
        name: `独立材质-${idx}`,
        kind: "pbr" as const,
        pbr: {
          albedoColor: `#${((idx * 2654435761) >>> 8).toString(16).padStart(6, "0").slice(0, 6)}`,
          roughness: 0.5,
          metallic: 0.1,
        },
      }));
      const unmergedNodes = Array.from({ length: 1050 }, (_, idx) => ({
        id: `unmerged-mesh-${idx}`,
        name: `独立网格-${idx}`,
        kind: "primitive" as const,
        position: [(idx % 35) * 1.4 - 24, 0.5, Math.floor(idx / 35) * 1.4 - 20] as [number, number, number],
        scale: [0.8, 0.8, 0.8] as [number, number, number],
        materialId: `mat-unmerged-${idx % 34}`,
        props: { shape: "box" },
      }));
      const doc = createMinimalTwinSceneV2Document({
        materials: unmergedMaterials,
        nodes: unmergedNodes,
      });
      const { status } = await patchTwinSceneViaApi(page, proj.id, doc, {
        layerId: "whaletwin-dense",
        layerName: "高DrawCall场景",
        presetId: "3d-whaletwin",
      });
      expect(status).toBe(200);

      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");

      const hud = await toggleDebugTelemetryHud(page);
      await expect(hud).toBeVisible();
      await expect
        .poll(async () => (await readTelemetryBar(page)).drawCalls ?? 0, {
          timeout: 10_000,
          message: "Expected DrawCalls > 1000 for 1,050 unmerged meshes",
        })
        .toBeGreaterThan(1000);
      await expect(hud).toContainText(/DrawCall|MeshInstance|合并|性能告警|警告/i);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// E2E-02 Boundaries: Wrapper, Templates & 3D Edit Shell (T2-02-01..T2-02-06)
// ============================================================================
test.describe("Tier 2 E2E-02 — Wrapper, Templates & 3D Edit Shell Boundaries", () => {
  test("T2-02-01 @baseline Nested twinScene rejection in scene.rs", async ({ page, request }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await createProjectViaApi(request, "t2-02-01-nested");
      createdIds.push(proj.id);

      // Save valid initial 3D scene via pure FlatBuffers DTCD -> DTPJ -> DTPC
      const validDoc = createMinimalTwinSceneV2Document({
        cuboids: [
          {
            id: "valid-cube",
            name: "合法立方体",
            category: "3d",
            presetId: "3d-building",
            center: [0, 0.5, 0],
            size: [1, 1, 1],
            color: [0.2, 0.6, 0.9],
          },
        ],
      });
      const okPatch = await patchTwinSceneViaApi(page, proj.id, validDoc, {
        layerId: "outer-twin",
        layerName: "外层鲸孪生",
        presetId: "3d-whaletwin",
      });
      expect(okPatch.status).toBe(200);

      // Attempt deeply nested twinScene (> MAX_EMBEDDED_DEPTH = 4) -> HTTP 400
      let nestedBoard = new cd.CanvasBoardT(
        "leaf-twin",
        "深层嵌套",
        cd.SceneView.Scene,
        new cd.CameraPoseT(new cd.Vec3T(10, 8, 12), new cd.Vec3T(0, 0, 0)),
        new cd.BoardSettingsT(),
        [],
        null,
      );
      for (let depth = 5; depth >= 1; depth -= 1) {
        const layer = new cd.CanvasLayerT(
          `nested-layer-${depth}`,
          `嵌套层-${depth}`,
          null,
          cd.WidgetCategory.ThreeD,
          "3d-whaletwin",
          new cd.Vec3T(0, 0, 0),
          new cd.Vec3T(12, 1, 7),
          new cd.RgbT(0, 0.54, 1),
          false,
          false,
          new cd.WidgetStyleT(),
          new cd.WidgetConfigT(),
          false,
          [],
          [],
          [],
          nestedBoard,
        );
        nestedBoard = new cd.CanvasBoardT(
          `board-depth-${depth}`,
          `看板-${depth}`,
          depth === 1 ? cd.SceneView.Board : cd.SceneView.Scene,
          new cd.CameraPoseT(new cd.Vec3T(10, 8, 12), new cd.Vec3T(0, 0, 0)),
          new cd.BoardSettingsT(),
          [layer],
          null,
        );
      }
      const nestedSnap = new cd.CanvasDocumentSnapshotT(
        cd.RenderMode.Editor,
        cd.ActiveRole.Board,
        nestedBoard,
      );
      const nestedTwinRes = await patchDtcdViaApi(page, proj.id, packDtcd(nestedSnap));
      expect(nestedTwinRes.status).toBe(400);
      expect(nestedTwinRes.errorMessage).toMatch(/embedded twin_scene nesting depth exceeded limit|嵌套/i);

      // Attempt invalid nested foreboard (> MAX_EMBEDDED_DEPTH) -> HTTP 400
      const validOuterLayer = new cd.CanvasLayerT(
        "outer-twin",
        "外层鲸孪生",
        null,
        cd.WidgetCategory.ThreeD,
        "3d-whaletwin",
        new cd.Vec3T(0, 0, 0),
        new cd.Vec3T(12, 1, 7),
        new cd.RgbT(0, 0.54, 1),
        false,
        false,
        new cd.WidgetStyleT(),
        new cd.WidgetConfigT(),
      );
      const validActive = new cd.CanvasBoardT(
        "board-1",
        "看板 1",
        cd.SceneView.Board,
        new cd.CameraPoseT(new cd.Vec3T(10, 8, 12), new cd.Vec3T(0, 0, 0)),
        new cd.BoardSettingsT(),
        [validOuterLayer],
        null,
      );
      const badForeSnap = new cd.CanvasDocumentSnapshotT(
        cd.RenderMode.Editor,
        cd.ActiveRole.Board,
        validActive,
        nestedBoard,
      );
      const nestedBoardRes = await patchDtcdViaApi(page, proj.id, packDtcd(badForeSnap));
      expect(nestedBoardRes.status).toBe(400);
      expect(nestedBoardRes.errorMessage).toMatch(/embedded twin_scene nesting depth exceeded limit|嵌套/i);

      // Verify prior valid scene remained intact
      const latest = await getProjectViaApi(request, proj.id);
      const outerTwinScene = latest.dtpj?.boards[0]?.dtcd?.activeBoard.layers[0]?.twinScene;
      expect(outerTwinScene?.nodesCount ?? outerTwinScene?.cuboidsCount ?? 0).toBeGreaterThanOrEqual(1);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-02-02 @parity-m2 Double-clicking 2D popup overlay does NOT enter 3D edit mode (#1)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-02-02", {
        trackIds: createdIds,
      });

      // Add an overlapping 2D group panel / popup over the canvas center
      await addBoardLayerPreset(page, "控件", "弹窗");
      const panel = getRightPanel(page);
      const posSection = await expandInspectorSection(panel, /^大小&位置$/);
      await setFieldNumber(posSection, /^组件位置\s*X$/, "0");
      await setFieldNumber(posSection, /^组件位置\s*Y$/, "0");
      await waitForAnimationFrames(page, 3);
      const canvas = page.locator("canvas[data-engine]").first();
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      await page.mouse.dblclick((box?.x ?? 0) + (box?.width ?? 600) * 0.5, (box?.y ?? 0) + (box?.height ?? 400) * 0.5);
      await waitForAnimationFrames(page, 3);

      // Must remain in 2D 看板图层 mode
      await expect(page.locator('div[role="tree"][aria-label="看板图层"]')).toBeVisible();
      await expect(page.locator('div[role="tree"][aria-label="3D模型图层"]')).toBeHidden();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-02-03 @parity-m2 是否加载=false (lazy/disabled load) & 鼠标穿透=true outer props (#1)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-02-03", {
        trackIds: createdIds,
      });

      await selectWhaleTwinLayer(page);

      const panel = getRightPanel(page);
      // 1. Disable 是否加载 -> 3D scene should not mount
      await setFieldSwitch(panel, /是否加载/, false);
      await waitForAnimationFrames(page, 4);
      await expect(page.locator('[data-twin-mounted="false"], [data-twin-lazy-placeholder="true"]').first()).toBeVisible();

      // 2. Re-enable 是否加载=true and enable 鼠标穿透=true
      await setFieldSwitch(panel, /是否加载/, true);
      await waitForCanvasReady(page);
      await setFieldSwitch(panel, /鼠标穿透/, true);

      const beforeOrbit = await captureCanvasPng(page);
      await orbit3DCanvas(page, 140, 60);
      const afterOrbit = await captureCanvasPng(page);
      // With pointer pass-through enabled on outer wrapper, 3D camera must not orbit
      expect(beforeOrbit.equals(afterOrbit)).toBe(true);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-02-04 @parity-m4 Alt+drag clone on 模型库 item vs imported 模型组 (#2, #9)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-02-04", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      const popup = await selectTwin3DCategory(page, "模型");
      const card = popup.locator("button.mold").first();
      await expect(card).toBeVisible();
      const cardBox = await card.boundingBox();
      const canvasBox = await page.locator("canvas[data-engine]").first().boundingBox();
      expect(cardBox && canvasBox).toBeTruthy();

      const countBefore = await tree3d.locator('[role="treeitem"]').count();
      // Alt+drag 模型库 item to canvas
      await page.keyboard.down("Alt");
      await page.mouse.move((cardBox?.x ?? 0) + 20, (cardBox?.y ?? 0) + 20);
      await page.mouse.down();
      await page.mouse.move(
        (canvasBox?.x ?? 0) + (canvasBox?.width ?? 400) * 0.55,
        (canvasBox?.y ?? 0) + (canvasBox?.height ?? 300) * 0.55,
        { steps: 8 },
      );
      await page.mouse.up();
      await page.keyboard.up("Alt");
      await waitForAnimationFrames(page, 3);
      expect(await tree3d.locator('[role="treeitem"]').count()).toBeGreaterThan(countBefore);

      // Import GLB model group and Alt+drag -> warns or safely prevents broken partial clone
      const uploadRes = await uploadLocal3DAssetViaInput(page, KIT_GLB_ASSETS.small11k.filePath);
      expect(uploadRes.status).toBe(200);
      const countWithGlb = await tree3d.locator('[role="treeitem"]').count();
      await page.keyboard.down("Alt");
      await page.mouse.move(
        (canvasBox?.x ?? 0) + (canvasBox?.width ?? 400) * 0.5,
        (canvasBox?.y ?? 0) + (canvasBox?.height ?? 300) * 0.5,
      );
      await page.mouse.down();
      await page.mouse.move(
        (canvasBox?.x ?? 0) + (canvasBox?.width ?? 400) * 0.65,
        (canvasBox?.y ?? 0) + (canvasBox?.height ?? 300) * 0.65,
        { steps: 6 },
      );
      await page.mouse.up();
      await page.keyboard.up("Alt");
      await waitForAnimationFrames(page, 3);

      // Tree remains valid and non-corrupted
      expect(await tree3d.locator('[role="treeitem"]').count()).toBeGreaterThanOrEqual(countWithGlb);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-02-05 @parity-m4 资源库 search empty-result & special regex characters ([test]*?)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-02-05", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const popup = await selectTwin3DCategory(page, "全部");
      const searchBox = popup.getByRole("searchbox", { name: /搜索/ }).first();
      await expect(searchBox).toBeVisible();

      await searchBox.fill("zzzz_nonexistent_999");
      await expect(popup.getByText(/暂无匹配|没有匹配|未找到/).first()).toBeVisible();

      // Unbalanced regex metacharacters must not throw uncaught SyntaxError
      await searchBox.fill("[test]*?(");
      await expect(popup.getByText(/暂无匹配|没有匹配|未找到/).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-02-06 @baseline Legacy cuboids > 512 limit vs v2 nodes[] capacity (scene.rs)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await createProjectViaApi(request, "t2-02-06-cuboids");
      createdIds.push(proj.id);

      const buildBoardDtcdWithLayers = (count: number): Uint8Array => {
        const layers = Array.from({ length: count }, (_, idx) => {
          return new cd.CanvasLayerT(
            `c-${idx}`,
            `立方体-${idx}`,
            null,
            cd.WidgetCategory.Shape,
            "shape-box",
            new cd.Vec3T((idx % 16) - 8, 0.5, Math.floor(idx / 16) - 16),
            new cd.Vec3T(0.5, 0.5, 0.5),
            new cd.RgbT(0.2, 0.6, 0.9),
            false,
            false,
            new cd.WidgetStyleT(),
            new cd.WidgetConfigT(),
          );
        });
        const board = new cd.CanvasBoardT(
          "board-limit",
          "看板 1",
          cd.SceneView.Board,
          new cd.CameraPoseT(new cd.Vec3T(12, 9, 14), new cd.Vec3T(0, 0, 0)),
          new cd.BoardSettingsT(),
          layers,
          null,
        );
        return packDtcd(new cd.CanvasDocumentSnapshotT(cd.RenderMode.Editor, cd.ActiveRole.Board, board));
      };

      // 513 CanvasLayers -> rejected with HTTP 400
      const res513 = await patchDtcdViaApi(page, proj.id, buildBoardDtcdWithLayers(513));
      expect(res513.status).toBe(400);
      expect(res513.errorMessage).toContain("512");

      // Exact boundary 512 CanvasLayers -> accepted with HTTP 200
      const res512 = await patchDtcdViaApi(page, proj.id, buildBoardDtcdWithLayers(512));
      expect(res512.status).toBe(200);

      // v2 TwinSceneDocument using nodes[] (>512 entries) inside twinScene persists cleanly with HTTP 200
      const v2Nodes = Array.from({ length: 600 }, (_, idx) => ({
        id: `v2-node-${idx}`,
        name: `V2节点-${idx}`,
        kind: "instancedMesh" as const,
        position: [idx % 25, 0, Math.floor(idx / 25)] as [number, number, number],
      }));
      const resV2 = await patchTwinSceneViaApi(
        page,
        proj.id,
        createMinimalTwinSceneV2Document({ nodes: v2Nodes, cuboids: [] }),
        {
          layerId: "whaletwin-v2",
          layerName: "V2大容量场景",
          presetId: "3d-whaletwin",
        },
      );
      expect(resV2.status).toBe(200);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// E2E-03 Boundaries: Scene Origin, Day/Night, Quality & Post-FX (T2-03-01..T2-03-06)
// ============================================================================
test.describe("Tier 2 E2E-03 — Scene Origin, Day/Night, Quality & Post-FX Boundaries", () => {
  test("T2-03-01 @parity-m2 场景 root node cannot be deleted & >1km origin offset warning (#3)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-03-01", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const sceneNode = await select3DTreeNode(page, /^场景$/);
      await page.keyboard.press("Delete");
      await expect(sceneNode).toBeVisible();

      // Context menu Delete must be disabled/absent on 场景 root
      await sceneNode.click({ button: "right" });
      const delItem = page.getByRole("menuitem", { name: /删除/ }).first();
      if ((await delItem.count()) > 0 && (await delItem.isVisible())) {
        await expect(delItem).toBeDisabled();
      }
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toBeHidden();
      await expect(page.locator('div[role="tree"][aria-label="3D模型图层"]')).toBeVisible();

      // Place mesh >1km away at (2500, 0, 2500) without independent origin -> precision warning
      await insertTwin3DPreset(page, "模型", "数字建筑体块");
      const panel = getRightPanel(page);
      await setFieldNumber(panel, /^位置\s*X$/, "2500");
      await setFieldNumber(panel, /^位置\s*Z$/, "2500");
      await expect(page.getByText(/原点|1\s*km|1000\s*m|精度|抖动/i).first()).toBeVisible();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-03-02 @parity-m2 Auto-Exposure E2 dark failure at sun=5 vs calibrated at sun=10000", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-03-02", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /^场景$/);
      const exposureSection = await expandInspectorSection(panel, /^曝光$/);
      await selectFieldOption(exposureSection, /^曝光模式$/, /基本自动曝光/);

      await select3DTreeNode(page, /^天空$/);
      const giSection = await expandInspectorSection(panel, /^全局光照$/);
      await setFieldNumber(giSection, /^太阳光强度$/, "5");
      await setFieldSwitch(giSection, /^天空受太阳光影响$/, false);
      await waitForAnimationFrames(page, 4);

      const darkPng = await captureCanvasPng(page);
      const darkStats = computeCanvasMeanLuminance(darkPng);
      expect(darkStats.meanLuminance).toBeLessThan(65);
      await expect(page.getByText(/太阳光强度|10000|自动曝光/).first()).toBeVisible();

      // Calibrate per E2
      await setFieldNumber(giSection, /^太阳光强度$/, "10000");
      await setFieldSwitch(giSection, /^天空受太阳光影响$/, true);
      const iblBtn = giSection.getByRole("button", { name: /^环境贴图$/ }).first();
      await expect(iblBtn).toBeVisible();
      if ((await iblBtn.getAttribute("aria-expanded")) !== "true") {
        await iblBtn.click();
      }
      await expect(giSection.getByRole("button", { name: /^贴图材质：天空$/ }).first()).toBeVisible();
      await select3DTreeNode(page, /^场景$/);
      const renderSection = await expandInspectorSection(panel, /^渲染$/);
      await selectFieldOption(renderSection, /^颜色精度$/, /High|高/);
      await waitForAnimationFrames(page, 5);

      const brightPng = await captureCanvasPng(page);
      const brightStats = computeCanvasMeanLuminance(brightPng);
      assertCanvasMutated(darkPng, brightPng, 0.05);
      expect(brightStats.meanLuminance).toBeGreaterThan(darkStats.meanLuminance * 1.4);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-03-03 @parity-m2 SSR E3 scene-only no-op vs material SSR + roughness/metallic > 0", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-03-03", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      const basePng = await captureCanvasPng(page);

      // Scene SSR ON, but ground material has SSR OFF & roughness=0, metallic=0
      await select3DTreeNode(page, /^场景$/);
      const ssrSection = await expandInspectorSection(panel, /^屏幕空间反射$/);
      await setFieldSwitch(ssrSection, /屏幕空间反射开关/, true);

      // Create & bind PBR material in 3D材质列表 to 场地
      const mat1Name = await createNew3DMaterial(page);
      const mat1ExactRe = new RegExp(`^${escapeRegExp(mat1Name)}$`);
      const mat1OptionRe = new RegExp(`^${escapeRegExp(mat1Name)}(?:\\s|$|\\()`);
      await select3DTreeNode(page, /场地/);
      await selectFieldOption(panel, /^绑定材质$/, mat1OptionRe);

      await select3DMaterial(page, mat1ExactRe);
      const reflSection = await expandInspectorSection(panel, /^反射$/);
      const roughSection = await expandInspectorSection(panel, /^粗糙\/金属$/);
      await setFieldSwitch(reflSection, /^屏幕空间反射$/, false);
      await setFieldNumber(roughSection, /^粗糙度$/, "0");
      await setFieldNumber(roughSection, /^金属度$/, "0");
      await waitForAnimationFrames(page, 4);

      const sceneOnlyPng = await captureCanvasPng(page);
      // Enable material SSR + roughness/metallic > 0 -> visible reflection on ground
      await setFieldSwitch(reflSection, /^屏幕空间反射$/, true);
      await setFieldNumber(roughSection, /^粗糙度$/, "0.1");
      await setFieldNumber(roughSection, /^金属度$/, "0.9");
      await waitForAnimationFrames(page, 5);

      const fullSsrPng = await captureCanvasPng(page);
      assertCanvasRegionMutated(
        sceneOnlyPng,
        fullSsrPng,
        { xRatio: 0.15, yRatio: 0.55, wRatio: 0.7, hRatio: 0.35 },
        0.005,
      );
      assertCanvasMutated(basePng, fullSsrPng, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-03-04 @parity-m2 完全禁用 PrePassRenderer overrides SSR/GTAO/ContactShadow (#4)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-03-04", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /^场景$/);
      const ssrSection = await expandInspectorSection(panel, /^屏幕空间反射$/);
      await setFieldSwitch(ssrSection, /屏幕空间反射开关/, true);
      const aoSection = await expandInspectorSection(panel, /^环境光遮蔽$/);
      await setFieldSwitch(aoSection, /环境光遮蔽开关/, true);
      await selectFieldOption(aoSection, /^遮蔽模式$/, /GTAO/);
      await waitForAnimationFrames(page, 3);
      const withPrepass = await captureCanvasPng(page);

      const fxSection = await expandInspectorSection(panel, /^场景效果$/);
      await setFieldSwitch(fxSection, /完全禁用\s*PrePassRenderer/, true);
      await waitForAnimationFrames(page, 4);
      const withoutPrepass = await captureCanvasPng(page);

      assertCanvasMutated(withPrepass, withoutPrepass, 0.001);
      await expect(page.getByText(/PrePass|SSR|GTAO|禁用/i).first()).toBeVisible();
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-03-05 @parity-m2 Day/Night extreme boundaries (00:00, 23:59, negative/out-of-range clamp)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-03-05", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /^场景$/);
      const dnSection = await expandInspectorSection(panel, /^昼夜切换$/);
      await selectFieldOption(dnSection, /^昼夜切换模式$/, /手动设置/);

      const hourInput = dnSection
        .locator('input[type="number"], input[type="text"], input:not([type])')
        .and(dnSection.getByLabel(/一天时间/))
        .first();
      await expect(hourInput).toBeVisible();
      await hourInput.fill("-5");
      await hourInput.press("Enter");
      await hourInput.blur();
      expect(Number.parseFloat(await hourInput.inputValue())).toBeGreaterThanOrEqual(0);

      await hourInput.fill("29");
      await hourInput.press("Enter");
      await hourInput.blur();
      expect(Number.parseFloat(await hourInput.inputValue())).toBeLessThanOrEqual(24);

      await setFieldNumber(dnSection, /一天时间/, "0");
      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);

      await setFieldNumber(dnSection, /一天时间/, "23.99");
      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-03-06 @parity-m2 Post-FX parameter extremes (对比度=0 & 5, 饱和度=-100 & +100, bloom=0 & max)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-03-06", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /^场景$/);
      const postSection = await expandInspectorSection(panel, /^后期$/);

      // Saturation = -100 -> strictly grayscale canvas
      await setFieldNumber(postSection, /^饱和度$/, "-100");
      await waitForAnimationFrames(page, 3);
      const grayPng = await captureCanvasPng(page);
      assertCanvasGrayscale(grayPng, 12);

      // Saturation = +100 -> vivid chromatic mutation
      await setFieldNumber(postSection, /^饱和度$/, "100");
      await waitForAnimationFrames(page, 3);
      const vividPng = await captureCanvasPng(page);
      assertCanvasMutated(grayPng, vividPng, 0.02);

      // Contrast extremes 0 and 5
      await setFieldNumber(postSection, /^对比度$/, "0");
      await waitForAnimationFrames(page, 3);
      const flatPng = await captureCanvasPng(page);
      await setFieldNumber(postSection, /^对比度$/, "5");
      await waitForAnimationFrames(page, 3);
      const highContrastPng = await captureCanvasPng(page);
      assertCanvasMutated(flatPng, highContrastPng, 0.02);

      // Bloom extremes 0 and max (5)
      const bloomSection = await expandInspectorSection(panel, /^泛光$/);
      await setFieldSwitch(bloomSection, /泛光开关/, true);
      await setFieldNumber(bloomSection, /^泛光强度$/, "0");
      await waitForAnimationFrames(page, 3);
      await setFieldNumber(bloomSection, /^泛光强度$/, "5");
      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// E2E-04 Boundaries: Sky, Sun/Shadows, IBL, Clouds, Fog & Weather (T2-04-01..T2-04-06)
// ============================================================================
test.describe("Tier 2 E2E-04 — Sky, Sun/Shadows, Clouds, Fog & Weather Boundaries", () => {
  test("T2-04-01 @parity-m2 天空 non-deletable & missing/404 custom .hdr URL fallback", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/404|missing\.hdr|Failed to load resource/i],
    });
    try {
      await create3DProject(page, request, "industrial-park", "t2-04-01", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const skyNode = await select3DTreeNode(page, /^天空$/);
      await page.keyboard.press("Delete");
      await expect(skyNode).toBeVisible();

      const panel = getRightPanel(page);
      await selectFieldOption(panel, /^天空类型$/, /静态天空/);
      await setSkyTextureUrl(panel, "天空贴图", "/kits/assets/missing.hdr");
      await waitForAnimationFrames(page, 4);

      await expect(page.getByText(/加载失败|回退|missing\.hdr/i).first()).toBeVisible();
      await assertCanvasNonBlank(page);

      // Restore valid verified HDR asset
      await setSkyTextureUrl(panel, "天空贴图", KIT_HDR_ASSETS.small7k.publicUrl);
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-04-02 @parity-m2 Sun & Ground Alignment E1: Y != 0 & ground 产生阴影=ON self-shadow moire", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-04-02", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /场地/);
      await setFieldNumber(panel, /^位置\s*Y$/, "-5");
      const basicSection = await expandInspectorSection(panel, /^(?:基础设置|基础|basic)$/);
      await setFieldSwitch(basicSection, /产生阴影|castShadows/, true);

      await select3DTreeNode(page, /^天空$/);
      const giSection = await expandInspectorSection(panel, /^全局光照$/);
      await selectFieldOption(giSection, /^类型$/, /普通阴影/);
      await waitForAnimationFrames(page, 4);

      const degradedPng = await captureCanvasPng(page);
      await expect(page.getByText(/自阴影|Y\s*=\s*0|地面|级联阴影|产生阴影/i).first()).toBeVisible();

      // Apply E1 fix: restore ground Y=0, disable ground cast shadows, enable Cascaded Shadows
      await select3DTreeNode(page, /场地/);
      await setFieldNumber(panel, /^位置\s*Y$/, "0");
      const basicSectionFix = await expandInspectorSection(panel, /^(?:基础设置|基础|basic)$/);
      await setFieldSwitch(basicSectionFix, /产生阴影|castShadows/, false);
      await select3DTreeNode(page, /^天空$/);
      const giSectionFix = await expandInspectorSection(panel, /^全局光照$/);
      await selectFieldOption(giSectionFix, /^类型$/, /级联阴影/);
      await waitForAnimationFrames(page, 4);

      const cleanPng = await captureCanvasPng(page);
      assertCanvasMutated(degradedPng, cleanPng, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-04-03 @parity-m2 Volumetric Cloud quality tiers (低 1/16 vs 高 1/1) & 云层覆盖=0 vs 1", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-04-03", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /^天空$/);
      const cloudSection = await expandInspectorSection(panel, /^云$/);
      // Tilt industrial-park camera upward so sky clouds (ray_dir.y > 0.015) occupy top (0,0,1x0.45) region
      await orbit3DCanvas(page, 0, -140);
      await setFieldSwitch(cloudSection, /云开关/, true);
      const cumulusBox = await expandSkySubbox(cloudSection, "cumulus");
      await selectFieldOption(cumulusBox, /^云层控制$/, /^高级$/);

      await setFieldNumber(cumulusBox, /^云层覆盖$/, "0");
      await waitForAnimationFrames(page, 4);
      const clearSkyPng = await captureCanvasPng(page);

      await setFieldNumber(cumulusBox, /^云层覆盖$/, "1");
      await selectFieldOption(cloudSection, /^渲染质量$/, /^高$/);
      await waitForAnimationFrames(page, 4);
      const overcastPng = await captureCanvasPng(page);

      assertCanvasRegionMutated(clearSkyPng, overcastPng, { xRatio: 0, yRatio: 0, wRatio: 1, hRatio: 0.45 }, 0.01);

      await selectFieldOption(cloudSection, /^渲染质量$/, /^低$/);
      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-04-04 @parity-m2 Fog zero-range / inversion (开始距离 > 消失距离, 密度=0.05 max)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-04-04", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /^天空$/);
      const fogSection = await expandInspectorSection(panel, /^雾$/);
      await setFieldNumber(fogSection, /^密度$/, "0.05");
      await setFieldNumber(fogSection, /^开始距离$/, "100");
      await setFieldNumber(fogSection, /^消失距离$/, "50");
      await waitForAnimationFrames(page, 4);

      const startVal = Number.parseFloat(
        await fogSection.getByRole("spinbutton", { name: /^开始距离$/ }).first().inputValue(),
      );
      const endVal = Number.parseFloat(
        await fogSection.getByRole("spinbutton", { name: /^消失距离$/ }).first().inputValue(),
      );
      expect(endVal).toBeGreaterThanOrEqual(startVal);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-04-05 @parity-m2 Rain 积水=1 & Snow 积雪=1 on materials with 接收积水=OFF / 接收积雪=OFF", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-04-05", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      // Create two PBR materials in 3D材质列表: mat1 (receivers ON) & mat2 (receivers OFF)
      const mat1Name = await createNew3DMaterial(page);
      const mat2Name = await createNew3DMaterial(page);
      const mat1ExactRe = new RegExp(`^${escapeRegExp(mat1Name)}$`);
      const mat2ExactRe = new RegExp(`^${escapeRegExp(mat2Name)}$`);
      const mat1OptionRe = new RegExp(`^${escapeRegExp(mat1Name)}(?:\\s|$|\\()`);
      const mat2OptionRe = new RegExp(`^${escapeRegExp(mat2Name)}(?:\\s|$|\\()`);

      await select3DMaterial(page, mat1ExactRe);
      const mat1Base = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldSwitch(mat1Base, /^接收积水$/, true);
      await setFieldSwitch(mat1Base, /^接收积雪$/, true);

      await select3DMaterial(page, mat2ExactRe);
      const mat2Base = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldSwitch(mat2Base, /^接收积水$/, false);
      await setFieldSwitch(mat2Base, /^接收积雪$/, false);

      await select3DTreeNode(page, /办公塔楼 A/);
      await selectFieldOption(panel, /^绑定材质$/, mat1OptionRe);
      await select3DTreeNode(page, /办公塔楼 C/);
      await selectFieldOption(panel, /^绑定材质$/, mat2OptionRe);

      const dryPng = await captureCanvasPng(page);
      await select3DTreeNode(page, /^天空$/);
      const weatherSection = await expandInspectorSection(panel, /^天气$/);
      await selectFieldOption(weatherSection, /^天气选择$/, /下雨/);
      await setFieldNumber(weatherSection, /^积水大小$/, "1");
      await waitForAnimationFrames(page, 4);
      const rainPng = await captureCanvasPng(page);
      assertCanvasMutated(dryPng, rainPng, 0.003);

      await selectFieldOption(weatherSection, /^天气选择$/, /下雪/);
      await setFieldNumber(weatherSection, /^积雪大小$/, "1");
      await waitForAnimationFrames(page, 4);
      const snowPng = await captureCanvasPng(page);
      assertCanvasMutated(rainPng, snowPng, 0.005);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-04-06 @parity-m2 Boid Birds extreme counts (数量=0 and 数量=500)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-04-06", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const panel = getRightPanel(page);
      await select3DTreeNode(page, /^天空$/);
      const birdsSection = await expandInspectorSection(panel, /^鸟$/);
      await setFieldSwitch(birdsSection, /鸟开关/, true);
      await setFieldNumber(birdsSection, /^数量$/, "0");
      await waitForAnimationFrames(page, 3);
      await assertCanvasNonBlank(page);

      await setFieldNumber(birdsSection, /^数量$/, "500");
      await setFieldVec3(birdsSection, /^移动范围$/, [0, 0, 0]);
      await waitForAnimationFrames(page, 5);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// E2E-05 Boundaries: Multi-Camera System & Transitions (T2-05-01..T2-05-06)
// ============================================================================
test.describe("Tier 2 E2E-05 — Multi-Camera System & Transitions Boundaries", () => {
  test("T2-05-01 @baseline Camera position == target (distance < 0.001) rejection (scene.rs)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await createProjectViaApi(request, "t2-05-01-cam");
      createdIds.push(proj.id);

      // Exact same position and target on board camera -> HTTP 400
      const samePoseBoard = new cd.CanvasBoardT(
        "board-cam",
        "看板 1",
        cd.SceneView.Scene,
        new cd.CameraPoseT(new cd.Vec3T(1, 2, 3), new cd.Vec3T(1, 2, 3)),
        new cd.BoardSettingsT(),
        [],
        null,
      );
      const sameRes = await patchDtcdViaApi(
        page,
        proj.id,
        packDtcd(new cd.CanvasDocumentSnapshotT(cd.RenderMode.Editor, cd.ActiveRole.Board, samePoseBoard)),
      );
      expect(sameRes.status).toBe(400);
      expect(sameRes.errorMessage).toMatch(/camera position and target must be finite and distinct|相机坐标/i);

      // Out-of-bounds camera pose (> MAX_CAMERA_POS) in TwinSceneDocument -> HTTP 400
      const oobDoc = createMinimalTwinSceneV2Document({
        cameras: [
          {
            id: "cam-oob",
            name: "越界相机",
            kind: "arcRotate",
            pose: { position: [2_000_000, 0, 0], target: [0, 0, 0] },
            fov: 45,
            near: 0.1,
            far: 5000,
          },
        ],
      });
      const oobRes = await patchTwinSceneViaApi(page, proj.id, oobDoc, {
        layerId: "wt-cam-oob",
        layerName: "越界相机测试",
      });
      expect(oobRes.status).toBe(400);
      expect(oobRes.errorMessage).toMatch(/invalid pose|相机/i);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-05-02 @parity-m2 ArcRotate vertical angle (beta 1°..85°) & zoom (缩放限制) clamping", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "industrial-park", "t2-05-02", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await select3DTreeNode(page, /鸟瞰相机/);
      const panel = getRightPanel(page);
      const baseSection = await expandInspectorSection(panel, /^基础设置$/);
      await setFieldRange(baseSection, /^垂直角度限制$/, 15, 60);
      await setFieldRange(baseSection, /^缩放限制$/, 5, 25);

      // Aggressive upward & downward orbit + extreme wheel zoom
      await orbit3DCanvas(page, 0, -450);
      await orbit3DCanvas(page, 0, 450);
      await dolly3DCanvas(page, -2000);
      await dolly3DCanvas(page, 2000);

      // Verify project remains readable via DTPC and canvas remains non-blank
      const savedProj = await getProjectViaApi(request, proj.id);
      expect(savedProj.meta.id).toBe(proj.id);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-05-03 @parity-m2 CesiumJS E4 camera guard (主相机=鸟瞰相机 vs Cesium相机)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/Cesium相机|主相机/i],
    });
    try {
      await create3DProject(page, request, "industrial-park", "t2-05-03", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      // Attach Lua 5.4 extension calling Cesium camera API while 主相机 = 鸟瞰相机
      const panel = getRightPanel(page);
      await select3DTreeNode(page, /^场景$/);
      const codePanel = await selectRightPanelTab(page, "代码");
      const addScriptBtn = codePanel.getByRole("button", { name: "添加脚本", exact: true }).first();
      if ((await codePanel.locator("textarea").count()) === 0 && (await addScriptBtn.isVisible())) {
        await addScriptBtn.click();
      }
      const editor = codePanel.locator("textarea").first();
      await expect(editor).toBeVisible();
      await editor.fill(
        `-- @lang: lua54
local CesiumGuardExt = {}
function CesiumGuardExt:mounted()
  local inst = self.element:get_mounted_instance()
  if inst ~= nil and inst.cesiumCamera ~= nil and type(inst.cesiumCamera.flyTo) == "function" then
    inst.cesiumCamera.flyTo({ lon = 120.15, lat = 30.28, alt = 500 })
  end
end
return CesiumGuardExt`,
      );
      await editor.blur();
      await waitForAnimationFrames(page, 3);

      await expect(page.getByText(/Cesium相机|主相机/).first()).toBeVisible();

      // Switch 主相机 = Cesium相机 + 原点自适应=ON
      await select3DTreeNode(page, /^场景$/);
      await selectRightPanelTab(page, "样式");
      const originSection = await expandInspectorSection(panel, /^世界原点$/);
      await setFieldSwitch(originSection, /^原点自适应$/, true);
      const baseSection = await expandInspectorSection(panel, /^基础设置$/);
      await selectFieldOption(baseSection, /^主相机$/, /Cesium\s*相机/);
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-05-04 @parity-m2 Follow Camera with deleted/missing target node", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-05-04", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await select3DTreeNode(page, /办公塔楼 A/);
      const codePanel = await selectRightPanelTab(page, "代码");
      await expandInspectorSection(codePanel, /^更多$/);
      const uidRaw = await codePanel.locator('span[title^="["]').first().getAttribute("title");
      const towerId = (uidRaw ?? "").replace(/^\["|"\]$/g, "");
      await selectRightPanelTab(page, "样式");

      await insertTwin3DPreset(page, "场景", "跟随相机 (Follow)");
      await select3DTreeNode(page, /跟随相机/);
      const panel = getRightPanel(page);
      const followSection = await expandInspectorSection(panel, /^视角设置|跟随控制$/);
      if ((await followSection.getByRole("combobox", { name: /跟随目标/ }).count()) > 0) {
        await selectFieldOption(followSection, /跟随目标/, /办公塔楼 A/);
      } else {
        await setFieldText(followSection, /^跟随目标节点$/, towerId || "办公塔楼 A");
      }
      await select3DTreeNode(page, /^场景$/);
      await selectFieldOption(panel, /^主相机$/, /跟随相机/);

      // Delete target node 办公塔楼 A cleanly via ContextMenu or delete button
      const targetNode = await select3DTreeNode(page, /办公塔楼 A/);
      await targetNode.click({ button: "right" });
      const delMenuItem = page.getByRole("menuitem", { name: /删除/ }).first();
      if ((await delMenuItem.count()) > 0 && (await delMenuItem.isVisible())) {
        await delMenuItem.click();
      } else {
        const deleteBtn = targetNode.getByRole("button", { name: /^删除/ }).first();
        if ((await deleteBtn.count()) > 0) {
          await deleteBtn.click({ force: true });
        } else {
          await panel.getByRole("button", { name: "删除节点", exact: true }).first().click();
        }
      }
      const delModal = page.getByRole("alertdialog", { name: /删除提醒/ }).first();
      await delModal.waitFor({ state: "visible", timeout: 2_000 }).catch(() => {});
      if (await delModal.isVisible().catch(() => false)) {
        await delModal.getByRole("button", { name: /^确定$/ }).first().click();
        await expect(delModal).toBeHidden();
      }
      await expect(
        page.locator('div[role="tree"][aria-label="3D模型图层"] [role="treeitem"]').filter({ hasText: /办公塔楼 A/ }),
      ).toHaveCount(0);
      await waitForAnimationFrames(page, 4);

      // Must fall back cleanly without pageerror or NaN matrix
      await assertCanvasNonBlank(page);
      await expect(panel).not.toContainText("NaN");

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-05-05 @parity-m2 Walk Camera empty or single-point patrol path (< 2 waypoints)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-05-05", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "场景", "漫游相机 (Walk)");
      await select3DTreeNode(page, /漫游相机/);
      const panel = getRightPanel(page);
      const patrolSection = await expandInspectorSection(panel, /^巡视路径$/);
      const playBtn = patrolSection.getByRole("button", { name: /播放巡视动画|巡视动画|播放/ }).first();
      await playBtn.scrollIntoViewIfNeeded();
      await expect(playBtn).toBeVisible();

      if (await playBtn.isEnabled()) {
        await playBtn.click();
        await expect(page.getByText(/至少需要\s*2\s*个路径点|路径点不足/).first()).toBeVisible();
      } else {
        await expect(playBtn).toBeDisabled();
      }
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-05-06 @parity-m2 FPS Camera 限制向上移动=ON, 碰撞检测=ON corner trap & Esc pointer unlock", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t2-05-06", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "场景", "第一人称相机 (FPS)");
      await select3DTreeNode(page, /第一人称相机/);
      const panel = getRightPanel(page);
      const physicsSection = await expandInspectorSection(panel, /^基础设置|物理仿真$/);
      await setFieldSwitch(physicsSection, /移动锁定鼠标|锁定指针/, true);
      const limitUpSwitch = physicsSection.getByRole("switch", { name: /限制向上移动/ }).first();
      if ((await limitUpSwitch.count()) > 0 && (await limitUpSwitch.isVisible())) {
        await setFieldSwitch(physicsSection, /限制向上移动/, true);
      }
      await setFieldSwitch(physicsSection, /碰撞检测|物理仿真开关|开启碰撞/, true);

      await select3DTreeNode(page, /^场景$/);
      await selectFieldOption(panel, /^主相机$/, /第一人称相机/);

      const canvas = page.locator("canvas[data-engine]").first();
      await canvas.click();
      await page.keyboard.press("Space");
      await page.keyboard.down("KeyW");
      await page.keyboard.down("KeyD");
      await page.waitForTimeout(450);
      await page.keyboard.up("KeyW");
      await page.keyboard.up("KeyD");
      await page.keyboard.press("Escape");
      await waitForAnimationFrames(page, 3);

      const pointerLocked = await page.evaluate(() => Boolean(document.pointerLockElement));
      expect(pointerLocked).toBe(false);
      await expect(page.locator('div[role="tree"][aria-label="3D模型图层"]')).toBeVisible();
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});

// ============================================================================
// E2E-06 Boundaries: Models, GLTF, Primitives, Instancing & Kit3D (T2-06-01..T2-06-06)
// ============================================================================
test.describe("Tier 2 E2E-06 — Models, Primitives, Instancing & Kit3D Boundaries", () => {
  test("T2-06-01 @parity-m3 Clipping Plane E5: targeting 模型组 vs leaf 网格模型 & cutter opacity=0", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-06-01", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [8, 5, 10], [0, 0.7, 0]);

      await insertTwin3DPreset(page, "模型", "变换组 (TransformGroup)");
      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await insertTwin3DPreset(page, "模型", "平面");

      await select3DTreeNode(page, /^平面$/);
      const panel = getRightPanel(page);
      const beforeClip = await captureCanvasPng(page);

      const clipSection = await expandInspectorSection(panel, /^裁切平面$/);
      await setFieldSwitch(clipSection, /裁切平面开关|^裁切平面$/, true);

      // Targeting 变换组 / 模型组 triggers E5 warning and leaves mesh unclipped
      await selectFieldOption(clipSection, /^裁切对象$/, /变换组|模型组/);
      await expect(page.getByText(/裁切目标必须为网格模型|模型组|变换组/).first()).toBeVisible();
      const groupTargetPng = await captureCanvasPng(page);
      expect(beforeClip.equals(groupTargetPng)).toBe(true);

      // Re-target leaf 网格模型 + cutter opacity=0 -> clips cleanly
      await selectFieldOption(clipSection, /^裁切对象$/, /正方体|立方体/);
      await setFieldNumber(panel, /^不透明度$/, "0");
      await waitForAnimationFrames(page, 4);
      const leafClippedPng = await captureCanvasPng(page);
      assertCanvasMutated(groupTargetPng, leafClippedPng, 0.002);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-06-02 @parity-m3 模型文件 replace when new GLB has different node names vs matching names", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-06-02", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const firstUpload = await uploadLocal3DAssetViaInput(page, KIT_GLB_ASSETS.small11k.filePath);
      expect(firstUpload.status).toBe(200);
      await waitForAnimationFrames(page, 6);

      const secondUpload = await uploadLocal3DAssetViaInput(page, {
        name: "mismatched_node.gltf",
        mimeType: "model/gltf+json",
        buffer: createMinimalGltfJsonBuffer(),
      });
      expect(secondUpload.status).toBe(200);

      await select3DTreeNode(page, /238e34b77b6781b897c95bc16d40c9e2/);
      const beforeReplace = await captureCanvasPng(page);
      const panel = getRightPanel(page);
      const modelSection = await expandInspectorSection(panel, /^模型设置$/);
      await modelSection.getByRole("button", { name: "替换模型文件" }).first().click();
      const replaceDialog = page.getByRole("dialog", { name: /替换场景模型|导入模型/ }).first();
      await expect(replaceDialog).toBeVisible();
      const [replaceChooser] = await Promise.all([
        page.waitForEvent("filechooser"),
        replaceDialog.getByRole("button", { name: /选择模型文件/ }).first().click(),
      ]);
      await replaceChooser.setFiles({
        name: "mismatched_node.gltf",
        mimeType: "model/gltf+json",
        buffer: createMinimalGltfJsonBuffer(),
      });
      await replaceDialog.getByRole("button", { name: "确认替换", exact: true }).click();
      await expect(replaceDialog).toBeHidden();
      await waitForAnimationFrames(page, 6);

      const afterReplace = await captureCanvasPng(page);
      assertCanvasMutated(beforeReplace, afterReplace, 0.001);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-06-03 @parity-m3 Invalid/zero-size primitive (size=[0,0,0] or radius<=0) rejection", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank-3d", "t2-06-03", {
        trackIds: createdIds,
      });

      // API DTCD validation rejects zero/negative layer size with 400
      const buildLayerSizeDtcd = (id: string, name: string, size: [number, number, number]): Uint8Array => {
        const layer = new cd.CanvasLayerT(
          id,
          name,
          null,
          cd.WidgetCategory.Shape,
          "shape-box",
          new cd.Vec3T(0, 0, 0),
          new cd.Vec3T(size[0], size[1], size[2]),
          new cd.RgbT(1, 0, 0),
          false,
          false,
          new cd.WidgetStyleT(),
          new cd.WidgetConfigT(),
        );
        const board = new cd.CanvasBoardT(
          "board-size-check",
          "看板 1",
          cd.SceneView.Board,
          new cd.CameraPoseT(new cd.Vec3T(10, 8, 12), new cd.Vec3T(0, 0, 0)),
          new cd.BoardSettingsT(),
          [layer],
          null,
        );
        return packDtcd(new cd.CanvasDocumentSnapshotT(cd.RenderMode.Editor, cd.ActiveRole.Board, board));
      };

      const zeroRes = await patchDtcdViaApi(page, proj.id, buildLayerSizeDtcd("bad-zero", "零尺寸", [0, 0, 0]));
      expect(zeroRes.status).toBe(400);
      expect(zeroRes.errorMessage).toMatch(/geometry|out of bounds|尺寸/i);

      const negRes = await patchDtcdViaApi(page, proj.id, buildLayerSizeDtcd("bad-neg", "负尺寸", [-1, 2, 2]));
      expect(negRes.status).toBe(400);
      expect(negRes.errorMessage).toMatch(/geometry|out of bounds|尺寸/i);

      // UI clamps size input to positive minimum (>0)
      await enterTwin3DEditMode(page, "menu");
      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      const panel = getRightPanel(page);
      const sizeX = panel
        .locator("#twin-node-size-0")
        .or(panel.getByRole("spinbutton", { name: /尺寸\s*W|尺寸\s*SX/ }))
        .first();
      await expect(sizeX).toBeVisible();
      await sizeX.fill("0");
      await sizeX.press("Enter");
      await sizeX.blur();
      expect(Number.parseFloat(await sizeX.inputValue())).toBeGreaterThan(0);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-06-04 @parity-m3 thin-instance with 0 instances vs 5,000 instances stress", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank-3d", "t2-06-04", {
        trackIds: createdIds,
      });

      // 0 instances
      const emptyDoc = createMinimalTwinSceneV2Document({
        nodes: [{ id: "ti-empty", name: "空实例", kind: "instancedMesh", props: { instances: [] } }],
      });
      const emptyPatch = await patchTwinSceneViaApi(page, proj.id, emptyDoc, {
        layerId: "wt-1",
        layerName: "实例场景",
        presetId: "3d-whaletwin",
      });
      expect(emptyPatch.status).toBe(200);

      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      const emptyPng = await captureCanvasPng(page);

      // 5,000 valid transform instances -> single instanced draw call
      const instances5k = Array.from({ length: 5000 }, (_, idx) => {
        const x = (idx % 100) * 1.2 - 60;
        const z = Math.floor(idx / 100) * 1.2 - 30;
        return {
          position: [x, 0.5, z] as [number, number, number],
          rotationDeg: [0, 0, 0] as [number, number, number],
          scale: [1, 1, 1] as [number, number, number],
        };
      });
      const denseDoc = createMinimalTwinSceneV2Document({
        nodes: [{ id: "ti-5k", name: "5000实例", kind: "instancedMesh", props: { instances: instances5k } }],
      });
      const densePatch = await patchTwinSceneViaApi(page, proj.id, denseDoc, {
        layerId: "wt-1",
        layerName: "实例场景",
        presetId: "3d-whaletwin",
      });
      expect(densePatch.status).toBe(200);

      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      const densePng = await captureCanvasPng(page);
      assertCanvasMutated(emptyPng, densePng, 0.005);

      await toggleDebugTelemetryHud(page);
      await expect
        .poll(async () => (await readTelemetryBar(page)).drawCalls ?? -1, {
          timeout: 10_000,
          message: "Expected telemetry DrawCalls > 0 for 5,000 instanced meshes",
        })
        .toBeGreaterThan(0);
      const reading = await readTelemetryBar(page);
      expect(reading.drawCalls ?? 999).toBeLessThan(100);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T2-06-05 @parity-m3 KitKind::Scene3D unknown piece option key / corrupt kit JSON fallback", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page, {
      allowedConsolePatterns: [/404|nonexistent-hash|Failed to load resource/i],
    });
    let pubPage: Page | null = null;
    try {
      const proj = await create3DProject(page, request, "blank", "t2-06-05", {
        trackIds: createdIds,
      });

      const kitDtkt = encodeKitScene3DFb({
        widgetType: "widget.3d.city-builder",
        options: {
          unknownParityOptionKey: "invalid-value-999",
          textureUrl: "/kits/assets/nonexistent-hash-999999.webp",
        },
        pieces: [],
      });
      const kitLayer = new cd.CanvasLayerT(
        "kit3d-fallback",
        "容错城市套件",
        null,
        cd.WidgetCategory.Suite,
        "kit-city-builder",
        new cd.Vec3T(0, 0, 0),
        new cd.Vec3T(14, 1, 8),
        new cd.RgbT(0.2, 0.6, 0.9),
        false,
        false,
        new cd.WidgetStyleT(),
        new cd.WidgetConfigT(),
        false,
        [],
        [],
        [],
        null,
        [...kitDtkt],
      );
      const kitBoard = new cd.CanvasBoardT(
        "board-kit3d",
        "看板 1",
        cd.SceneView.Board,
        new cd.CameraPoseT(new cd.Vec3T(12, 9, 14), new cd.Vec3T(0, 0, 0)),
        new cd.BoardSettingsT(),
        [kitLayer],
        null,
      );
      const { status } = await patchDtcdViaApi(
        page,
        proj.id,
        packDtcd(new cd.CanvasDocumentSnapshotT(cd.RenderMode.Editor, cd.ActiveRole.Board, kitBoard)),
      );
      expect(status).toBe(200);

      await page.reload();
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      const { publishPath } = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(page.context(), publishPath);
      pubPage = opened.page;
      opened.errorGate?.assertClean();
      opened.errorGate?.detach();

      errorGate.assertClean();
    } finally {
      await pubPage?.close();
      errorGate.detach();
    }
  });

  test("T2-06-06 @parity-m3 多边形平面 self-intersecting / < 3 vertices validation", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t2-06-06", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "模型", "多边形平面");
      await select3DTreeNode(page, /多边形平面/);
      const panel = getRightPanel(page);
      const geomSection = await expandInspectorSection(panel, /^几何参数$/);
      const verticesInput = geomSection
        .locator('input[type="text"], input:not([type]), textarea')
        .and(geomSection.getByLabel(/顶点列表|多边形顶点/))
        .first();
      await expect(verticesInput).toBeVisible();

      // < 3 vertices rejected
      await verticesInput.fill("[[0,0],[1,0]]");
      await verticesInput.press("Enter");
      await verticesInput.blur();
      await expect(page.getByText(/至少需要\s*3\s*个顶点/).first()).toBeVisible();

      // Self-intersecting bowtie 4 vertices handled safely without Wasm panic
      await verticesInput.fill("[[0,0],[2,2],[2,0],[0,2]]");
      await verticesInput.press("Enter");
      await verticesInput.blur();
      await waitForAnimationFrames(page, 4);
      await assertCanvasNonBlank(page);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
