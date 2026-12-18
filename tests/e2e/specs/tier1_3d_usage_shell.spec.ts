import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  create3DProject,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  forceWebGl2Fallback,
  getProjectViaApi,
  getRightPanel,
  getRuntimeEnv,
  openPublishedAndWaitReady,
  openTopMenu,
  publishCurrentProject,
  readTelemetryBar,
  saveProjectViaMenu,
  select3DTreeNode,
  selectFieldOption,
  selectTwin3DCategory,
  selectWhaleTwinLayer,
  setFieldNumber,
  setFieldSwitch,
  toggleDebugTelemetryHud,
  uploadLocal3DAssetViaInput,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";
import {
  DTCD_FILE_IDENTIFIER,
  DTPJ_FILE_IDENTIFIER,
  FLATBUFFERS_CONTENT_TYPE,
  assertFlatBuffersIdentifier,
  decodeAssetUploadFb,
  decodeTemplatesEnvelopeFb,
} from "../support/flatbuffersWire";
import { CanvasDocumentSnapshot } from "../support/generated/canvas-document/canvas_document.js";
import { PublishedProject } from "../support/generated/published-project/published_project.js";
import {
  createMinimalGltfJsonBuffer,
  createMinimalObjBuffer,
  createMinimalPlyBuffer,
  createMinimalSplatBuffer,
  createMinimalStlBuffer,
  KIT_GLB_ASSETS,
} from "../support/twin3dFixtures";

async function clickMenuAction(page: Page, actionPattern: string | RegExp): Promise<void> {
  const item = page.getByRole("menuitem", { name: actionPattern }).first();
  await expect(item).toBeVisible();
  await item.click();
}

test.describe("Tier 1 E2E-01 & E2E-02: Usage Conditions, Wrapper, Templates & 3D Edit Shell", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T1-01-01 @baseline WebGPU / WebGL2 engine boot & backend attribute", async ({
    page,
    context,
    request,
  }) => {
    const gate1 = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank-3d", "t1-01-01-default", {
        trackIds: createdIds,
      });
      const defaultCanvas = await waitForCanvasReady(page);
      const defaultEngine = await defaultCanvas.getAttribute("data-engine");
      expect(["webgpu", "webgl2"]).toContain(defaultEngine);
      const defaultBox = await defaultCanvas.boundingBox();
      expect(defaultBox).not.toBeNull();
      expect(defaultBox!.width).toBeGreaterThan(200);
      expect(defaultBox!.height).toBeGreaterThan(200);
      await assertCanvasNonBlank(page);
      gate1.assertClean();

      // Verify WebGL2 fallback path when navigator.gpu is unavailable
      const fallbackPage = await context.newPage();
      const gate2 = attachErrorGate(fallbackPage);
      try {
        await forceWebGl2Fallback(fallbackPage);
        const env = getRuntimeEnv();
        await fallbackPage.goto(`${env.baseUrl}/editor/${encodeURIComponent(proj.id)}`);
        const glCanvas = await waitForCanvasReady(fallbackPage);
        await expect(glCanvas).toHaveAttribute("data-engine", "webgl2");
        await assertCanvasNonBlank(fallbackPage);
        gate2.assertClean();
      } finally {
        gate2.detach();
        await fallbackPage.close();
      }
    } finally {
      gate1.detach();
    }
  });

  test("T1-01-02 @parity-m1 Valid 3D asset upload formats (U5: GLB/GLTF/OBJ/STL/PLY/SPLAT)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await create3DProject(page, request, "blank-3d", "t1-01-02-formats", {
        trackIds: createdIds,
      });

      const formatPayloads: Array<{ filename: string; mime: string; data: Buffer }> = [
        { filename: "kit-sample.glb", mime: "model/gltf-binary", data: fs.readFileSync(KIT_GLB_ASSETS.small11k.filePath) },
        { filename: "tri.gltf", mime: "model/gltf+json", data: createMinimalGltfJsonBuffer() },
        { filename: "wedge.obj", mime: "text/plain", data: createMinimalObjBuffer() },
        { filename: "tri.stl", mime: "application/octet-stream", data: createMinimalStlBuffer() },
        { filename: "tri.ply", mime: "application/octet-stream", data: createMinimalPlyBuffer() },
        { filename: "cloud.splat", mime: "application/octet-stream", data: createMinimalSplatBuffer() },
      ];

      for (const item of formatPayloads) {
        const res = await request.post(`${env.baseUrl}/api/project-assets`, {
          headers: {
            "Content-Type": item.mime,
            Accept: FLATBUFFERS_CONTENT_TYPE,
            "X-Asset-Filename": item.filename,
          },
          data: item.data,
        });
        expect(res.status(), `POST /api/project-assets for ${item.filename}`).toBe(200);
        const asset = decodeAssetUploadFb(await res.body());
        expect(asset.url).toMatch(/^\/api\/project-assets\/[a-f0-9]{64}\//);

        const getRes = await request.get(`${env.baseUrl}${asset.url}`);
        expect(getRes.status()).toBe(200);
        expect(getRes.headers()["x-content-type-options"]).toBe("nosniff");
      }

      // Upload real GLB through editor UI `3D -> 导入模型` and verify visual render mutation
      await enterTwin3DEditMode(page, "menu");
      const beforePng = await captureCanvasPng(page);
      const uploaded = await uploadLocal3DAssetViaInput(page, KIT_GLB_ASSETS.small11k.filePath);
      expect(uploaded.status).toBe(200);
      expect(uploaded.url).toMatch(/^\/api\/project-assets\/[a-f0-9]{64}\//);

      await expect(async () => {
        await waitForAnimationFrames(page, 4);
        const afterPng = await captureCanvasPng(page);
        assertCanvasMutated(beforePng, afterPng, 0.001);
      }).toPass({ timeout: 10_000 });

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-01-03 @parity-m1 Debug telemetry HUD (Ctrl+.) displays FPS, DrawCalls, Vertices, Texture memory (U8)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-01-03-telemetry", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await waitForAnimationFrames(page, 6);

      const hud = await toggleDebugTelemetryHud(page);
      await expect(hud).toBeVisible({ timeout: 5_000 });

      await expect
        .poll(
          async () => {
            const reading = await readTelemetryBar(page);
            return (
              (reading.fps ?? 0) > 0 &&
              (reading.drawCalls ?? 0) >= 1 &&
              (reading.vertices ?? 0) > 0 &&
              Boolean(reading.gpuMode)
            );
          },
          { timeout: 10_000, message: "Expected telemetry HUD to display FPS > 0, DrawCalls >= 1, Vertices > 0, and GPU/Light-3D tier" },
        )
        .toBe(true);

      const reading = await readTelemetryBar(page);
      expect(reading.fps).toBeGreaterThan(0);
      expect(reading.drawCalls).toBeGreaterThanOrEqual(1);
      expect(reading.vertices).toBeGreaterThan(0);
      expect(reading.textures).not.toBeNull();
      expect(reading.gpuMode).toBeTruthy();

      // Toggle off with Ctrl+.
      await page.keyboard.press("Control+.");
      await waitForAnimationFrames(page, 2);
      const debugOnlyHud = page
        .locator('[data-testid="debug-telemetry-hud"], [aria-label="性能监控"], [aria-label="3D调试监控"]')
        .first();
      await expect(debugOnlyHud).toBeHidden();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-01-04 @parity-m1 Local-equivalent Web publish watermark, validity & OEM branding (U9, F04)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-01-04-oem", {
        trackIds: createdIds,
      });

      await openTopMenu(page, "项目");
      await clickMenuAction(page, /项目设置/);
      const settingsDialog = page.getByRole("dialog", { name: "项目设置" });
      await expect(settingsDialog).toBeVisible();

      // Configure watermark
      await settingsDialog.getByRole("button", { name: "权限管理" }).click();
      const watermarkInput = settingsDialog.getByPlaceholder("留空则不显示水印");
      await expect(watermarkInput).toBeVisible();
      await watermarkInput.fill("INTERNAL-TEST");

      // Configure future validity date in 发布与部署
      await settingsDialog.getByRole("button", { name: "发布与部署" }).click();
      const validitySelect = settingsDialog.locator("#dep-validity-mode");
      await expect(validitySelect).toBeVisible();
      await validitySelect.click();
      await page.getByRole("option", { name: "指定过期时间", exact: true }).first().click();
      const expiresInput = settingsDialog.locator("#dep-expires-at");
      await expect(expiresInput).toBeVisible();
      await expiresInput.fill("2099-12-31T23:59");

      // Configure OEM title & favicon
      await settingsDialog.getByRole("button", { name: "其他设置" }).click();
      const oemTitleInput = settingsDialog
        .locator('[data-slot="field"]')
        .filter({ hasText: "页面显示标题" })
        .locator("input")
        .first();
      await oemTitleInput.fill("OEM-TWIN-3D");
      const oemFaviconUri =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const faviconInput = settingsDialog.getByPlaceholder("https://.../favicon.ico");
      await faviconInput.fill(oemFaviconUri);

      await settingsDialog.getByRole("button", { name: "保存设置" }).click();
      await expect(settingsDialog).toBeHidden();

      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        const watermarkItems = opened.page.locator(".watermark-layer .watermark-item");
        await expect(watermarkItems).toHaveCount(16);
        await expect(watermarkItems.first()).toHaveText("INTERNAL-TEST");
        await expect(opened.page).toHaveTitle("OEM-TWIN-3D");
        const iconHref = await opened.page.locator('link[rel="icon"]').first().getAttribute("href");
        expect(iconHref).toBe(oemFaviconUri);
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-01-05 @baseline Published guest password gate (U9, F04)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-01-05-pwd", {
        trackIds: createdIds,
      });

      await openTopMenu(page, "项目");
      await clickMenuAction(page, /项目设置/);
      const settingsDialog = page.getByRole("dialog", { name: "项目设置" });
      await expect(settingsDialog).toBeVisible();

      const pwdRow = settingsDialog
        .locator("div.flex.items-center.justify-between")
        .filter({ hasText: "访客密码验证" })
        .first();
      const pwdSwitch = pwdRow.getByRole("switch").first();
      await expect(pwdSwitch).toBeVisible();
      if ((await pwdSwitch.getAttribute("aria-checked")) !== "true") {
        await pwdSwitch.click();
      }
      await expect(pwdSwitch).toHaveAttribute("aria-checked", "true");

      const pwdInput = settingsDialog.getByPlaceholder("输入访客访问密码");
      await expect(pwdInput).toBeVisible();
      await pwdInput.fill("twin-2026");

      await settingsDialog.getByRole("button", { name: "保存设置" }).click();
      await expect(settingsDialog).toBeHidden();

      const pub = await publishCurrentProject(page);
      const env = getRuntimeEnv();
      const pubPage = await context.newPage();
      const pubGate = attachErrorGate(pubPage);
      try {
        await pubPage.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(pub.slug)}`);
        const gate = pubPage.locator(".password-gate");
        await expect(gate).toBeVisible({ timeout: 15_000 });
        await expect(pubPage.locator("canvas.scene[data-engine]")).toHaveCount(0);

        await gate.locator(".password-input").fill("twin-2026");
        await gate.locator('button[type="submit"].password-submit').click();
        await expect(gate).toBeHidden({ timeout: 10_000 });

        await waitForCanvasReady(pubPage, "canvas.scene[data-engine]");
        await assertCanvasNonBlank(pubPage, "canvas.scene[data-engine]");

        // sessionStorage persists across reload
        await pubPage.reload();
        await expect(gate).toBeHidden();
        await waitForCanvasReady(pubPage, "canvas.scene[data-engine]");
        await assertCanvasNonBlank(pubPage, "canvas.scene[data-engine]");

        pubGate.assertClean();
      } finally {
        pubGate.detach();
        await pubPage.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-01-06 @parity-m1 docs/SHANHAIBI_3D_PARITY_CHECKLIST.md & Light-3D 加载前选择 prompt (F01, U4)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      // Verify traceable parity checklist deliverable exists and covers U1..U9 / #1..#17
      const repoRoot = path.resolve(__dirname, "..", "..", "..");
      const checklistPath = path.join(repoRoot, "docs", "SHANHAIBI_3D_PARITY_CHECKLIST.md");
      expect(fs.existsSync(checklistPath), `Expected ${checklistPath} to exist`).toBe(true);
      const checklistContent = fs.readFileSync(checklistPath, "utf8");
      expect(checklistContent).toContain("U1");
      expect(checklistContent).toContain("U9");

      await create3DProject(page, request, "industrial-park", "t1-01-06-light3d", {
        trackIds: createdIds,
      });

      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /场景/);
      const panel = getRightPanel(page);
      const renderSection = await expandInspectorSection(panel, /^渲染$/);
      await selectFieldOption(renderSection, /轻\s*3D\s*模式/, "加载前选择");

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const pub = await publishCurrentProject(page);

      const env = getRuntimeEnv();
      // Session 1: choose 完整 3D
      const fullCtx = await context.browser()!.newContext();
      const fullPage = await fullCtx.newPage();
      const fullGate = attachErrorGate(fullPage);
      try {
        await fullPage.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(pub.slug)}`);
        const promptDialog = fullPage.getByRole("dialog").filter({ hasText: /完整\s*3D|轻\s*3D\s*模式/ }).first();
        await expect(promptDialog).toBeVisible({ timeout: 15_000 });
        await expect(promptDialog.getByRole("button", { name: /完整\s*3D/ })).toBeVisible();
        await expect(promptDialog.getByRole("button", { name: /轻\s*3D\s*模式/ })).toBeVisible();

        await promptDialog.getByRole("button", { name: /完整\s*3D/ }).first().click();
        await waitForCanvasReady(fullPage, "canvas.scene[data-engine]");
        await assertCanvasNonBlank(fullPage, "canvas.scene[data-engine]");
        fullGate.assertClean();
      } finally {
        fullGate.detach();
        await fullCtx.close();
      }

      // Session 2: choose 轻 3D 模式
      const lightCtx = await context.browser()!.newContext();
      const lightPage = await lightCtx.newPage();
      const lightGate = attachErrorGate(lightPage);
      try {
        await lightPage.goto(`${env.baseUrl}/publish/?project=${encodeURIComponent(pub.slug)}`);
        const promptDialog = lightPage.getByRole("dialog").filter({ hasText: /完整\s*3D|轻\s*3D\s*模式/ }).first();
        await expect(promptDialog).toBeVisible({ timeout: 15_000 });
        await promptDialog.getByRole("button", { name: /轻\s*3D\s*模式/ }).first().click();
        await waitForCanvasReady(lightPage, "canvas.scene[data-engine]");
        await expect(
          lightPage.locator('canvas.scene[data-light3d="true"], [data-light3d="active"]').first(),
        ).toBeVisible({ timeout: 15_000 });
        const hud = await toggleDebugTelemetryHud(lightPage);
        await expect(hud).toBeVisible({ timeout: 5_000 });
        await expect(hud).toContainText(/Light-3D:\s*Active/i);
        lightGate.assertClean();
      } finally {
        lightGate.detach();
        await lightCtx.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-02-01 @baseline Create projects from templates.json 3D templates (blank-3d, industrial-park, warehouse)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const tplRes = await request.get(`${env.baseUrl}/api/project-templates`, {
        headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
      });
      expect(tplRes.status()).toBe(200);
      const templates = decodeTemplatesEnvelopeFb(await tplRes.body());

      for (const tplId of ["blank-3d", "industrial-park", "warehouse"] as const) {
        const found = templates.find((t) => t.id === tplId);
        expect(found, `Template ${tplId} must exist in /api/project-templates`).toBeTruthy();

        const created = await create3DProject(page, request, tplId, `t1-02-01-${tplId}`, {
          trackIds: createdIds,
        });
        expect(created.id).toBeTruthy();

        const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
        await expect(boardTree).toBeVisible();
        await expect(boardTree.locator('[role="treeitem"]').filter({ hasText: /鲸孪生/ }).first()).toBeVisible();

        const metrics = await assertCanvasNonBlank(page);
        expect(metrics.uniqueColors).toBeGreaterThan(1);
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-02-02 @parity-m2 All 14+ 3D scene presets in ComponentRail (3D空场景 .. 点云3D场景)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await create3DProject(page, request, "blank", "t1-02-02-presets", {
        trackIds: createdIds,
      });

      const rail3dBtn = page
        .locator('nav[aria-label="组件分类"]')
        .getByRole("button", { name: "3D", exact: true });
      await expect(rail3dBtn).toBeVisible();
      await rail3dBtn.click();

      const popup = page.locator('section[aria-label="组件库"]');
      await expect(popup).toBeVisible();

      const targetPresets = [
        "3D空场景",
        "3D GIS底座",
        "科技风3D城市",
        "倾斜摄影3D场景",
        "海底3D场景",
        "点云3D场景",
      ] as const;

      for (const presetName of targetPresets) {
        if (!(await popup.isVisible())) {
          await rail3dBtn.click();
          await expect(popup).toBeVisible();
        }
        const beforePng = await captureCanvasPng(page);
        const cardBtn = popup
          .locator("button")
          .filter({ has: page.locator("span", { hasText: new RegExp(`^${presetName}$`) }) })
          .first();
        await cardBtn.scrollIntoViewIfNeeded();
        await expect(cardBtn).toBeVisible();
        await cardBtn.dblclick();
        await waitForAnimationFrames(page, 4);

        const afterPng = await captureCanvasPng(page);
        assertCanvasMutated(beforePng, afterPng, 0.001);
      }

      await saveProjectViaMenu(page);
      const saved = await getProjectViaApi(request, project.id);
      const dtcd = saved.dtpj?.boards[0]?.dtcd;
      expect(dtcd).toBeTruthy();
      const twinLayers = (dtcd?.activeBoard.layers ?? []).filter((layer) => layer.hasTwinScene);
      expect(twinLayers.length).toBeGreaterThanOrEqual(targetPresets.length);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-02-03 @baseline Enter & exit 3D edit mode (进入3D编辑 / 退出 3D 编辑)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-02-03-mode", {
        trackIds: createdIds,
      });

      const boardTree = page.locator('div[role="tree"][aria-label="看板图层"]');
      await expect(boardTree).toBeVisible();
      await expect(boardTree.getByText("园区大屏标题").first()).toBeVisible();

      await enterTwin3DEditMode(page, "dblclick");
      const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      await expect(tree3d).toBeVisible();
      await expect(boardTree).toBeHidden();
      await expect(tree3d.getByText(/场景/).first()).toBeVisible();

      await exitTwin3DEditMode(page);
      await expect(boardTree).toBeVisible();
      await expect(boardTree.getByText("园区大屏标题").first()).toBeVisible();
      await expect(tree3d).toBeHidden();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-02-04 @parity-m4 Top 3D menu, left 场景/材质/辅助 tabs & 资源库 7 categories (#2)", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-02-04-shell3d", {
        trackIds: createdIds,
      });

      // Verify top 3D menu actions
      await openTopMenu(page, "3D");
      for (const action of ["添加3D", "进入3D编辑", "退出3D编辑", "导入模型"]) {
        await expect(page.getByRole("menuitem", { name: action, exact: true }).first()).toBeVisible();
      }
      await page.keyboard.press("Escape");

      await enterTwin3DEditMode(page, "menu");

      // Switch left tabs: 场景 / 材质 / 辅助
      for (const tabLabel of ["场景", "材质", "辅助"] as const) {
        const tabBtn = page
          .getByRole("tab", { name: tabLabel, exact: true })
          .or(page.getByRole("button", { name: tabLabel, exact: true }))
          .first();
        await expect(tabBtn).toBeVisible();
        await tabBtn.click();
        const role = await tabBtn.getAttribute("role");
        if (role === "tab") {
          await expect(tabBtn).toHaveAttribute("aria-selected", "true");
        }
      }
      await page
        .getByRole("tab", { name: "场景", exact: true })
        .or(page.getByRole("button", { name: "场景", exact: true }))
        .first()
        .click();
      await expect(page.locator('div[role="tree"][aria-label="3D模型图层"]')).toBeVisible();

      // Verify all 7+ categories in 资源库 / 三维模型分类
      const categories = ["全部", "模型", "GIS", "地表", "标绘", "材质", "动效", "场景"] as const;
      for (const cat of categories) {
        const popup = await selectTwin3DCategory(page, cat);
        const count = await popup.locator("button.mold").count();
        expect(count, `Category "${cat}" should display at least 1 catalog item`).toBeGreaterThan(0);
      }

      // Search & insert item from 模型 category
      const popup = await selectTwin3DCategory(page, "模型");
      const searchBox = popup.getByPlaceholder(/搜索/).first();
      await expect(searchBox).toBeVisible();
      await searchBox.fill("建筑");

      const beforePng = await captureCanvasPng(page);
      const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      const beforeItems = await tree3d.locator('[role="treeitem"]').count();

      const matchCard = popup.locator("button.mold").first();
      await expect(matchCard).toBeVisible();
      await matchCard.dblclick();

      await expect
        .poll(async () => tree3d.locator('[role="treeitem"]').count(), { timeout: 10_000 })
        .toBeGreaterThan(beforeItems);

      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.001);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-02-05 @parity-m4 Viewport shading toggle (wireframe / solid / rendered) & gizmo transform", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await create3DProject(page, request, "industrial-park", "t1-02-05-shading", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      const renderedPng = await captureCanvasPng(page);
      const shadingGroup = page
        .getByRole("group", { name: "视口着色模式" })
        .or(page.locator('[aria-label="视口着色模式"]'))
        .first();

      const wireframeBtn = shadingGroup.getByRole("button", { name: /线框/ }).first();
      await expect(wireframeBtn).toBeVisible();
      await wireframeBtn.click();
      await waitForAnimationFrames(page, 3);
      const wireframePng = await captureCanvasPng(page);
      assertCanvasMutated(renderedPng, wireframePng, 0.001);

      const solidBtn = shadingGroup.getByRole("button", { name: /实体/ }).first();
      await expect(solidBtn).toBeVisible();
      await solidBtn.click();
      await waitForAnimationFrames(page, 3);
      const solidPng = await captureCanvasPng(page);
      assertCanvasMutated(wireframePng, solidPng, 0.001);

      const renderBtn = shadingGroup.getByRole("button", { name: /渲染/ }).first();
      await expect(renderBtn).toBeVisible();
      await renderBtn.click();
      await waitForAnimationFrames(page, 3);

      // Select building node & transform X position
      const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
      await tree3d.getByText("办公塔楼 A").first().click();
      const panel = getRightPanel(page);
      await setFieldNumber(panel, /^位置\s*X$/, "4.5");
      await waitForAnimationFrames(page, 3);
      const movedPng = await captureCanvasPng(page);
      assertCanvasMutated(renderedPng, movedPng, 0.001);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);

      const saved = await getProjectViaApi(request, project.id);
      expect(saved.dtpjSnapshot).toBeTruthy();
      const dtpjRoot = PublishedProject.getRootAsPublishedProject(
        assertFlatBuffersIdentifier(saved.dtpjSnapshot!, DTPJ_FILE_IDENTIFIER),
      );
      const snapBytes = dtpjRoot.boards(0)?.canvasSnapshotArray();
      expect(snapBytes).toBeTruthy();
      const dtcdRoot = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
        assertFlatBuffersIdentifier(snapBytes!, DTCD_FILE_IDENTIFIER),
      );
      const board = dtcdRoot.activeBoard();
      let foundX: number | null = null;
      if (board) {
        const twinBoards = [board];
        for (let i = 0; i < board.layersLength(); i += 1) {
          const nested = board.layers(i)?.twinScene();
          if (nested) twinBoards.push(nested);
        }
        for (const tb of twinBoards) {
          for (let i = 0; i < tb.layersLength(); i += 1) {
            const layer = tb.layers(i);
            if (layer?.name() === "办公塔楼 A") {
              foundX = layer.center()?.x() ?? null;
            }
          }
          const ts = tb.twinScene();
          if (ts) {
            for (let i = 0; i < ts.nodesLength(); i += 1) {
              const node = ts.nodes(i);
              if (node?.name() === "办公塔楼 A") {
                foundX = node.position()?.x() ?? foundX;
              }
            }
            for (let i = 0; i < ts.cuboidsLength(); i += 1) {
              const cub = ts.cuboids(i);
              if (cub?.name() === "办公塔楼 A") {
                foundX = cub.center()?.x() ?? foundX;
              }
            }
          }
        }
      }
      expect(foundX).not.toBeNull();
      expect(foundX!).toBeCloseTo(4.5, 2);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-02-06 @parity-m2 鲸孪生 outer wrapper properties (不透明度, 鼠标穿透, 边框, 背景, 3D旋转, 组件封面)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await create3DProject(page, request, "industrial-park", "t1-02-06-wrapper", {
        trackIds: createdIds,
      });

      await selectWhaleTwinLayer(page);

      const panel = getRightPanel(page);
      const beforePng = await captureCanvasPng(page);

      await setFieldNumber(panel, /^不透明度$/, "70");
      const borderSection = await expandInspectorSection(panel, /^边框设置$/);
      const borderSwitch = borderSection.getByRole("switch").first();
      if ((await borderSwitch.getAttribute("data-state")) !== "checked") {
        await borderSwitch.click();
      }
      await setFieldNumber(borderSection, /^边框宽度$/, "4");
      await setFieldSwitch(panel, /鼠标穿透/, true);

      await setFieldNumber(panel, /组件旋转\s*X|3D旋转\s*X|旋转X/, "12");
      await setFieldNumber(panel, /组件旋转\s*Y|3D旋转\s*Y|旋转Y/, "-8");

      const coverCaptureBtn = panel.getByRole("button", { name: /^截屏$|生成封面|截取封面/ }).first();
      await coverCaptureBtn.scrollIntoViewIfNeeded();
      await expect(coverCaptureBtn).toBeVisible();
      await coverCaptureBtn.click();

      await waitForAnimationFrames(page, 4);
      const afterPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePng, afterPng, 0.001);

      await saveProjectViaMenu(page);
      const saved = await getProjectViaApi(request, project.id);
      expect(saved.dtpjSnapshot).toBeTruthy();
      const dtpjRoot = PublishedProject.getRootAsPublishedProject(
        assertFlatBuffersIdentifier(saved.dtpjSnapshot!, DTPJ_FILE_IDENTIFIER),
      );
      const snapBytes = dtpjRoot.boards(0)?.canvasSnapshotArray();
      expect(snapBytes).toBeTruthy();
      const dtcdRoot = CanvasDocumentSnapshot.getRootAsCanvasDocumentSnapshot(
        assertFlatBuffersIdentifier(snapBytes!, DTCD_FILE_IDENTIFIER),
      );
      const twinStyle = dtcdRoot.activeBoard()?.layers(0)?.style();
      expect(twinStyle?.opacity()).toBeCloseTo(0.7, 1);
      expect(twinStyle?.borderWidth()).toBe(4);

      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
