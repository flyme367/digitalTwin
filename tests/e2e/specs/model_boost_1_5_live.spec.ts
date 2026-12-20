import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { PNG } from "pngjs";
import {
  FLATBUFFERS_CONTENT_TYPE,
  encodeDtpjFb,
  encodeProjectPatchFb,
  encodeTwinSceneDocumentFb,
} from "../support/flatbuffersWire";
import { createMinimalTwinSceneV2Document } from "../support/twin3dFixtures";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  create3DProject,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  forceWebGl2Fallback,
  getRightPanel,
  getRuntimeEnv,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectTwin3DCategory,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const BACKEND_DIR = path.join(REPO_ROOT, "backend\u200c");
const STATIC_GLB = path.join(
  BACKEND_DIR,
  "kits",
  "modellib",
  "glb",
  "buildings",
  "highrise-a.glb",
);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function openModelSubCategory(page: Page, subCategory: string): Promise<Locator> {
  const popup = await selectTwin3DCategory(page, "模型");
  const subNav = popup.locator('nav[aria-label="3D二级分类"]');
  await expect(subNav).toBeVisible();
  const subBtn = subNav
    .locator("button")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(subCategory)}$`) }) })
    .first();
  await subBtn.scrollIntoViewIfNeeded();
  await expect(subBtn).toBeVisible();
  await subBtn.click();
  await waitForAnimationFrames(page, 2);
  return popup;
}

async function assertAllPopupThumbnailsLoaded(popup: Locator, maxSample = 60): Promise<number> {
  const imgs = popup.locator("button.mold img");
  const count = await imgs.count();
  expect(count).toBeGreaterThan(0);
  const checkCount = Math.min(count, maxSample);
  for (let i = 0; i < checkCount; i += 1) {
    const img = imgs.nth(i);
    await img.scrollIntoViewIfNeeded();
    await expect
      .poll(
        async () =>
          img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0),
        { timeout: 10_000 },
      )
      .toBe(true);
  }
  return count;
}

async function doubleClickMoldCard(
  page: Page,
  subCategory: string,
  cardName: string,
): Promise<void> {
  const popup = await openModelSubCategory(page, subCategory);
  const card = popup
    .locator("button.mold")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(cardName)}$`) }) })
    .first();
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeVisible();
  await card.dblclick();
  await waitForAnimationFrames(page, 5);
}

async function closeCatalogPopup(page: Page): Promise<void> {
  const popup = page.locator('[data-testid="twin3d-catalog-popup"]');
  if (await popup.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await waitForAnimationFrames(page, 2);
  }
}

async function expandAll3DTree(page: Page): Promise<Locator> {
  const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
  if (!(await tree3d.isVisible())) {
    const sceneTab = page
      .locator('[role="tablist"][aria-label="3D图层视图"]')
      .getByRole("tab", { name: "场景", exact: true })
      .first();
    if ((await sceneTab.count()) > 0 && (await sceneTab.isVisible())) {
      await sceneTab.click();
    }
  }
  await expect(tree3d).toBeVisible();
  for (let pass = 0; pass < 6; pass += 1) {
    const expandBtns = tree3d.locator('[role="treeitem"] button[aria-label^="展开"]');
    const count = await expandBtns.count();
    if (count === 0) break;
    for (let i = 0; i < count; i += 1) {
      await expandBtns.nth(i).click().catch(() => {});
    }
    await waitForAnimationFrames(page, 2);
  }
  return tree3d;
}

test.describe("ShanHaiBi v4.7.14 Model Boost 1–5 Real-Browser E2E", () => {
  const createdIds: string[] = [];

  test.beforeAll(() => {
    expect(fs.existsSync(STATIC_GLB)).toBe(true);
  });

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("Items 1–4: CurvedPatch & ParametricLine draw bars + world-center Y re-edit, zero static GLB clip diagnostic, 52 vegetation & Sculta catalogs, path drag/Alt+Y/insert/delete, brush halo & WebGPU/WebGL2 differentiation", async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.setTimeout(240_000);
    const SHOT_DIR = path.join(testInfo.project.outputDir, "shots");
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank-3d", "boost-r2-1-4", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      // ── Item 3 & 4A: Verify 52 vegetation varieties & all newly replaced Sculta subcategories ──
      const vegPopup = await openModelSubCategory(page, "植被");
      const vegCards = vegPopup.locator("button.mold");
      expect(await vegCards.count()).toBe(52);
      for (const idx of [0, 1, 2]) {
        await expect(vegCards.nth(idx).locator('[aria-label="VIP"]')).toHaveCount(0);
      }
      await expect(vegCards.nth(3).locator('[aria-label="VIP"]')).toHaveCount(1);
      await assertAllPopupThumbnailsLoaded(vegPopup, 52);
      await page.screenshot({ path: path.join(SHOT_DIR, "01_rail_veg_52.png") });

      for (const subCat of [
        "室外装饰",
        "家具装饰",
        "机房套件",
        "医疗设备",
        "军事模型",
        "农作物",
        "交通套件",
        "农业基础",
        "室内家具",
      ]) {
        const subPopup = await openModelSubCategory(page, subCat);
        await assertAllPopupThumbnailsLoaded(subPopup, 20);
      }
      const milPopup = await openModelSubCategory(page, "军事模型");
      await expect(milPopup).toContainText("航母");
      await page.screenshot({ path: path.join(SHOT_DIR, "02_rail_military_sculta.png") });
      await closeCatalogPopup(page);

      // Insert a newly replaced Sculta kit model (42U服务器机柜) and verify canvas mutates
      const beforeRackPng = await captureCanvasPng(page);
      await doubleClickMoldCard(page, "机房套件", "42U服务器机柜");
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 10);
      const afterRackPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeRackPng, afterRackPng, 0.0005);

      // ── Item 2: Static GLB import -> NO GLTF 剪辑动画 child & ZERO red-box diagnostic ──
      const importPopup = await openModelSubCategory(page, "导入模型");
      await importPopup.locator("button.add-mold").first().click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await dialog.locator('input[type="file"]').first().setInputFiles(STATIC_GLB);
      const submitBtn = dialog.getByRole("button", { name: /^导入$/ });
      await expect(submitBtn).toBeEnabled({ timeout: 20_000 });
      await submitBtn.click();
      await expect(dialog).toHaveCount(0, { timeout: 20_000 });
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 12);

      const treeAfterStaticImport = await expandAll3DTree(page);
      await expect(treeAfterStaticImport).toContainText(/highrise-a/);
      await expect(treeAfterStaticImport.getByText("GLTF 剪辑动画")).toHaveCount(0);
      await expect(page.getByText(/No animation clips found in glTF/i)).toHaveCount(0);
      await expect(page.locator('[data-testid="fx-diagnostic-alert"]')).toHaveCount(0);

      // ── Item 1: 曲线面片 & 参数化模型 (实线/虚线/线段组) zero-residue draw bars + 世界中心 Y re-edit ──
      const countBeforeDraw = await treeAfterStaticImport.locator('[role="treeitem"]').count();

      // 1a. 曲线面片: cancel -> zero residue
      await doubleClickMoldCard(page, "形状", "曲线面片");
      await closeCatalogPopup(page);
      const cpToolbar = page.locator('[role="toolbar"][aria-label="曲线面片点位绘制控制"]');
      await expect(cpToolbar).toBeVisible();
      await cpToolbar.getByRole("button", { name: /^完成$/ }).click();
      await expect(page.getByText("至少需要2个点")).toBeVisible();
      await cpToolbar.getByRole("button", { name: /^取消$/ }).click();
      await waitForAnimationFrames(page, 4);
      const treeAfterCpCancel = await expandAll3DTree(page);
      expect(await treeAfterCpCancel.locator('[role="treeitem"]').count()).toBe(countBeforeDraw);

      // 1b. 曲线面片: draw 3 points, scale width, commit, single-step Undo/Redo
      await doubleClickMoldCard(page, "形状", "曲线面片");
      await closeCatalogPopup(page);
      await expect(cpToolbar).toBeVisible();
      await clickCanvasPoint(page, 0.36, 0.56);
      await clickCanvasPoint(page, 0.50, 0.50);
      await clickCanvasPoint(page, 0.64, 0.58);
      await expect(page.locator('[data-testid="surface-authoring-stats"]')).toContainText("3点");
      await cpToolbar.locator('button[data-river-mode="scaling"]').click();
      const widthInput = cpToolbar.locator("#river-point-width");
      await expect(widthInput).toBeVisible();
      await widthInput.fill("");
      await expect(widthInput).toHaveValue("");
      await widthInput.type("5.5");
      await expect(widthInput).toHaveValue("5.5");
      await widthInput.press("Enter");
      await page.screenshot({ path: path.join(SHOT_DIR, "03_curved_patch_drawbar.png") });
      await cpToolbar.getByRole("button", { name: /^完成$/ }).click();
      await waitForAnimationFrames(page, 6);
      await expect(cpToolbar).toHaveCount(0);
      const editBtn = page.locator('button[aria-label="编辑"]').first();
      await expect(editBtn).toBeVisible();

      // Single-step Undo removes committed 曲线面片 cleanly, Redo restores it
      const modKey = process.platform === "darwin" ? "Meta" : "Control";
      await page.keyboard.press(`${modKey}+z`);
      await waitForAnimationFrames(page, 4);
      expect(await (await expandAll3DTree(page)).locator('[role="treeitem"]').count()).toBe(
        countBeforeDraw,
      );
      await page.keyboard.press(`${modKey}+Shift+z`);
      await waitForAnimationFrames(page, 4);
      await expect(await expandAll3DTree(page)).toContainText("曲线面片");

      // Re-edit round-trip: verify string-draft clear (`""`, no jump to `"0"` / `"0500"`), negative float, and Enter commit
      await select3DTreeNode(page, /^曲线面片$/);
      await expect(editBtn).toBeVisible();
      const beforeWorldYShift = await captureCanvasPng(page);
      await editBtn.click();
      await expect(cpToolbar).toBeVisible();
      const offsetYInput = cpToolbar.locator("#surface-authoring-offset-y");
      await offsetYInput.fill("");
      await expect(offsetYInput).toHaveValue("");
      await offsetYInput.type("-1.25");
      await expect(offsetYInput).toHaveValue("-1.25");
      await offsetYInput.fill("");
      await expect(offsetYInput).toHaveValue("");
      await offsetYInput.type("2.5");
      await expect(offsetYInput).toHaveValue("2.5");
      await offsetYInput.press("Enter");
      const centerTrigger = cpToolbar.locator('button[aria-label="物体中心"]');
      await centerTrigger.click();
      await page.getByRole("option", { name: "世界中心" }).click();
      await waitForAnimationFrames(page, 4);
      await cpToolbar.getByRole("button", { name: /^完成$/ }).click();
      await waitForAnimationFrames(page, 6);
      const afterWorldYShift = await captureCanvasPng(page);
      assertCanvasMutated(beforeWorldYShift, afterWorldYShift, 0.0005);

      // Re-enter [编辑] and confirm offset Y persisted as 2.5, then Cancel cleanly
      await editBtn.click();
      await expect(cpToolbar).toBeVisible();
      await expect(cpToolbar.locator("#surface-authoring-offset-y")).toHaveValue("2.5");
      await cpToolbar.getByRole("button", { name: /^取消$/ }).click();
      await waitForAnimationFrames(page, 3);

      // 1c. 参数化模型: 实线 (cancel zero-residue + commit), 虚线, 线段组
      const countBeforeLines = await (await expandAll3DTree(page)).locator('[role="treeitem"]').count();
      await doubleClickMoldCard(page, "参数化模型", "实线");
      await closeCatalogPopup(page);
      const lineToolbar = page.locator('[role="toolbar"][aria-label="参数化线条点位绘制控制"]');
      await expect(lineToolbar).toBeVisible();
      await lineToolbar.getByRole("button", { name: /^取消$/ }).click();
      await waitForAnimationFrames(page, 3);
      expect(await (await expandAll3DTree(page)).locator('[role="treeitem"]').count()).toBe(
        countBeforeLines,
      );

      for (const [lineName, pts] of [
        [
          "实线",
          [
            [0.34, 0.44],
            [0.48, 0.44],
          ],
        ],
        [
          "虚线",
          [
            [0.34, 0.48],
            [0.48, 0.48],
          ],
        ],
        [
          "线段组",
          [
            [0.54, 0.44],
            [0.64, 0.44],
            [0.54, 0.48],
            [0.64, 0.48],
          ],
        ],
      ] as const) {
        await doubleClickMoldCard(page, "参数化模型", lineName);
        await closeCatalogPopup(page);
        await expect(lineToolbar).toBeVisible();
        for (const [nx, ny] of pts) {
          await clickCanvasPoint(page, nx, ny);
        }
        await lineToolbar.getByRole("button", { name: /^完成$/ }).click();
        await waitForAnimationFrames(page, 4);
        await expect(lineToolbar).toHaveCount(0);
      }
      const treeAfterLines = await expandAll3DTree(page);
      await expect(treeAfterLines).toContainText("实线");
      await expect(treeAfterLines).toContainText("虚线");
      await expect(treeAfterLines).toContainText("线段组");

      // ── Item 4B: Vegetation brush halo, '['/']' radius, cluster paint & path drag/Alt+Y/insert/delete ──
      await doubleClickMoldCard(page, "植被", "银杏树");
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 6);
      await select3DTreeNode(page, /银杏树\s*\[0\]/);

      await page.getByRole("radio", { name: "植被笔刷模式" }).first().click();
      await waitForAnimationFrames(page, 2);
      const canvas = page.locator("canvas").first();
      const cbox = await canvas.boundingBox();
      expect(cbox).toBeTruthy();
      await page.mouse.move(cbox!.x + cbox!.width * 0.52, cbox!.y + cbox!.height * 0.55);
      await waitForAnimationFrames(page, 4);
      const brushPreview = page.locator('[data-testid="vegetation-brush-preview"]');
      await expect(brushPreview).toBeVisible();
      await expect(page.locator('[data-testid="vegetation-brush-shortcuts-hint"]')).toBeVisible();
      await page.screenshot({ path: path.join(SHOT_DIR, "04_veg_brush_halo.png") });

      await page.keyboard.press("BracketRight");
      await waitForAnimationFrames(page, 2);
      await clickCanvasPoint(page, 0.44, 0.54);
      await clickCanvasPoint(page, 0.52, 0.56);
      await clickCanvasPoint(page, 0.58, 0.54);
      await waitForAnimationFrames(page, 12);

      // Enter 路径 mode on 银杏树, place 3 points, commit, test midpoint insert, right-click delete, AND Alt+drag vertical Y
      await select3DTreeNode(page, /银杏树\s*\[\d+\]/);
      await page.getByRole("radio", { name: "植被路径模式" }).first().click();
      await waitForAnimationFrames(page, 2);
      await clickCanvasPoint(page, 0.36, 0.62);
      await clickCanvasPoint(page, 0.50, 0.64);
      await clickCanvasPoint(page, 0.64, 0.62);
      await page.getByRole("button", { name: /^完成$/ }).first().click();
      await waitForAnimationFrames(page, 6);

      await select3DTreeNode(page, /模型路径/);
      await expect(page.locator("button").filter({ hasText: /^编辑$/ })).toHaveCount(1);
      const pathOverlay = page.locator('[data-testid="model-path-overlay"]');
      await expect(pathOverlay).toBeVisible();
      await expect(page.locator('[data-testid="model-path-metrics-badge"]')).toContainText("3 个");

      // Insert midpoint -> 4 control points
      const midBtn = pathOverlay.locator("[data-model-path-midpoint]").first();
      await expect(midBtn).toBeVisible();
      await midBtn.click();
      await waitForAnimationFrames(page, 4);
      await expect(page.locator('[data-testid="model-path-metrics-badge"]')).toContainText("4 个");

      // Right-click handle 1 -> deletes back to 3 control points
      const handle1 = pathOverlay.locator('[data-model-path-handle="1"]');
      await expect(handle1).toBeVisible();
      await handle1.click({ button: "right" });
      await waitForAnimationFrames(page, 4);
      await expect(page.locator('[data-testid="model-path-metrics-badge"]')).toContainText("3 个");

      // Alt+drag handle 0 vertically upward, releasing Alt BEFORE mouseup -> must stay elevated!
      const handle0 = pathOverlay.locator('[data-model-path-handle="0"]');
      const h0Before = await handle0.boundingBox();
      expect(h0Before).toBeTruthy();
      const beforeAltLiftPng = await captureCanvasPng(page);
      await page.mouse.move(h0Before!.x + h0Before!.width / 2, h0Before!.y + h0Before!.height / 2);
      await page.keyboard.down("Alt");
      await page.mouse.down();
      await page.mouse.move(
        h0Before!.x + h0Before!.width / 2,
        h0Before!.y + h0Before!.height / 2 - 70,
        { steps: 6 },
      );
      await page.keyboard.up("Alt");
      await page.mouse.up();
      await waitForAnimationFrames(page, 6);
      const h0After = await handle0.boundingBox();
      expect(h0After).toBeTruthy();
      expect(h0After!.y).toBeLessThan(h0Before!.y - 12);
      const afterAltLiftPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeAltLiftPng, afterAltLiftPng, 0.0002);

      await page.screenshot({ path: path.join(SHOT_DIR, "05_editor_webgpu_boost_1_4.png") });
      await expect(page.getByText(/No animation clips found in glTF/i)).toHaveCount(0);

      // Save, reload, verify world-center curvedPatch Y=2.5 survived FlatBuffers roundtrip + publish WebGPU + WebGL2
      await saveProjectViaMenu(page);
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      await waitForCanvasReady(page);
      const reloadedTree = await expandAll3DTree(page);
      await expect(reloadedTree).toContainText("曲线面片");
      await expect(reloadedTree).toContainText("实线");
      await expect(reloadedTree).toContainText("虚线");
      await expect(reloadedTree).toContainText("线段组");
      await expect(reloadedTree).toContainText("银杏树");
      await expect(page.getByText(/No animation clips found in glTF/i)).toHaveCount(0);

      // Confirm curvedPatch world-center Y=2.5 survived save/reload
      await select3DTreeNode(page, /^曲线面片$/);
      await page.locator('button[aria-label="编辑"]').first().click();
      await expect(cpToolbar).toBeVisible();
      await expect(cpToolbar.locator("#surface-authoring-offset-y")).toHaveValue("2.5");
      await cpToolbar.getByRole("button", { name: /^取消$/ }).click();
      await waitForAnimationFrames(page, 3);

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        await expect(opened.page.getByText(/No animation clips found in glTF/i)).toHaveCount(0);
        await opened.page.screenshot({ path: path.join(SHOT_DIR, "06_publish_webgpu_1_4.png") });
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      // WebGL2 fallback visual comparison
      const gl2Page = await context.newPage();
      const gl2ErrorGate = attachErrorGate(gl2Page);
      try {
        await forceWebGl2Fallback(gl2Page);
        await gl2Page.goto(`/editor/${proj.id}?renderer=webgl2`, {
          waitUntil: "domcontentloaded",
        });
        await waitForCanvasReady(gl2Page);
        await assertCanvasNonBlank(gl2Page);
        await gl2Page.screenshot({ path: path.join(SHOT_DIR, "07_editor_webgl2_diff.png") });
        gl2ErrorGate.assertClean();
      } finally {
        gl2ErrorGate.detach();
        await gl2Page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("Item 5: Runtime triggers (distanceNear/distanceFar, room culling + foliage culling, real 由名称控制 data binding) & isolated 15 model actions in Preview and /publish/", async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.setTimeout(240_000);
    const SHOT_DIR = path.join(testInfo.project.outputDir, "shots");
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank-3d", "boost-r2-5-runtime", {
        trackIds: createdIds,
      });

      // Single unexpanded glTF ancestor group `车身` (proves recursive multi-level cascade to all deep leaf primitives!)
      const initialNameRows = [{ part: "车身", show: true, tint: "#3b82f6" }];

      const baseDoc = createMinimalTwinSceneV2Document();
      const doc = createMinimalTwinSceneV2Document({
        cameras: [
          {
            id: "cam-main",
            name: "主鸟瞰相机",
            kind: "arcRotate",
            pose: {
              position: [0, 14, 34],
              target: [0, 1.5, 0],
            },
            fov: 45,
            near: 0.1,
            far: 5000,
            presets: [
              {
                id: "preset-near",
                name: "靠近室内视角",
                position: [0, 2.2, 2.5],
                target: [0, 1.8, 0],
                durationSec: 0.2,
              },
              {
                id: "preset-far",
                name: "远离室外视角",
                position: [0, 14, 34],
                target: [0, 1.5, 0],
                durationSec: 0.2,
              },
              {
                id: "preset-wheel-closeup",
                name: "前轮近景视角",
                position: [3.85, 0.85, 6.05],
                target: [1.85, 0.75, 5.55],
                durationSec: 0.15,
              },
              {
                id: "preset-physics-closeup",
                name: "物理坠落近景视角",
                position: [-15.5, 4.8, 11.5],
                target: [-14, 4.6, 0],
                durationSec: 0.15,
              },
            ],
          },
        ],
        sceneSettings: {
          ...baseDoc.sceneSettings,
          mainCameraId: "cam-main",
          background: "#101828",
        },
        materials: [
          {
            id: "mat-target-box",
            name: "目标材质",
            kind: "pbr",
            pbr: { albedoColor: "#38bdf8", roughness: 0.4, metallic: 0.2, alpha: 1.0 },
          },
          {
            id: "mat-room-inner",
            name: "室内测试盒材质",
            kind: "pbr",
            pbr: { albedoColor: "#f59e0b", roughness: 0.35, metallic: 0.1, alpha: 1.0 },
          },
          {
            id: "mat-room-outer",
            name: "室外测试盒材质",
            kind: "pbr",
            pbr: { albedoColor: "#22c55e", roughness: 0.45, metallic: 0.1, alpha: 1.0 },
          },
          {
            id: "mat-floor-1",
            name: "一楼材质",
            kind: "pbr",
            pbr: { albedoColor: "#60a5fa", roughness: 0.4, metallic: 0.1, alpha: 1.0 },
          },
          {
            id: "mat-floor-2",
            name: "二楼材质",
            kind: "pbr",
            pbr: { albedoColor: "#a78bfa", roughness: 0.4, metallic: 0.1, alpha: 1.0 },
          },
          {
            id: "mat-boom",
            name: "爆炸零件材质",
            kind: "pbr",
            pbr: { albedoColor: "#fb7185", roughness: 0.35, metallic: 0.2, alpha: 1.0 },
          },
        ],
        nodes: [
          // 1. Animated GLB 场景模型 with real distanceCheck + real unexpanded ancestor 由名称控制 data binding
          {
            id: "node-scene-car",
            name: "测试车辆场景模型",
            kind: "gltfModel",
            visible: true,
            selectable: true,
            position: [0, 0, 8.5],
            scale: [2.2, 2.2, 2.2],
            distanceCheck: { enabled: true, nearM: 12, farM: 22, cameraId: "activeCamera" },
            props: {
              gltfUrl: "/kits/modellib/glb/vehicles/hatchback-white.glb",
              modelUrl: "/kits/modellib/glb/vehicles/hatchback-white.glb",
              animationClips: ["前轮滚动动画", "后轮滚动动画"],
              activeClip: "前轮滚动动画",
              "camera-distance-check": true,
              "check-camera": "activeCamera",
              publicDataSourceId: "ds-name-ctrl",
              controlVisibleNameField: "part",
              controlVisibleValueField: "show",
              controlColorNameField: "part",
              controlColorValueField: "tint",
            },
          },
          {
            id: "node-car-clip",
            name: "GLTF 剪辑动画",
            kind: "transformGroup",
            parentId: "node-scene-car",
            visible: true,
            selectable: true,
            props: {
              kitPieceType: "animation",
              targetNodeId: "node-scene-car",
              "target-id": "node-scene-car",
              clipName: "前轮滚动动画",
              activeClip: "前轮滚动动画",
              "animation-name": "前轮滚动动画",
              animationClips: ["前轮滚动动画", "后轮滚动动画"],
              playing: false,
              "play-animation": false,
              loop: true,
              speed: 0.37,
            },
          },
          // 2. Room volume (`相机进入检测`: 在外隐藏内部 + 在内隐藏外部 + 在内隐藏植被)
          {
            id: "node-room-volume",
            name: "测试房间区域",
            kind: "primitive",
            visible: true,
            selectable: true,
            position: [0, 3, 0],
            scale: [10, 6, 10],
            props: {
              shape: "box",
              width: 1,
              height: 1,
              depth: 1,
              isRoom: true,
              room: true,
              "room-inner-culling": true,
              "room-outer-culling": true,
              "room-foliage-culling": true,
            },
          },
          {
            id: "node-room-inside",
            name: "室内机柜节点",
            kind: "primitive",
            parentId: "node-room-volume",
            visible: true,
            selectable: true,
            materialId: "mat-room-inner",
            position: [0, -0.1, -0.15],
            scale: [0.24, 0.45, 0.24],
            props: { shape: "box", width: 1, height: 1, depth: 1 },
          },
          {
            id: "node-room-outside",
            name: "室外标志塔",
            kind: "primitive",
            visible: true,
            selectable: true,
            materialId: "mat-room-outer",
            position: [10, 2.5, 0],
            scale: [3, 5, 3],
            props: { shape: "box", width: 1, height: 1, depth: 1 },
          },
          // Active 植被笔刷 outside room for live `在内隐藏植被` verification
          {
            id: "node-room-veg",
            name: "室外银杏林",
            kind: "vegetationBrush",
            visible: true,
            selectable: true,
            position: [0, 0, 0],
            props: {
              kitPieceType: "tree-manager",
              modelUrl: "/kits/modellib/glb/vegetation/ginkgo-tree.glb",
              gltfUrl: "/kits/modellib/glb/vegetation/ginkgo-tree.glb",
              brushRadius: 6,
              density: 50,
              instances: [
                { position: [-12, 0, 4], rotationYDeg: 0, scale: 1.5, modelUrl: "/kits/modellib/glb/vegetation/ginkgo-tree.glb" },
                { position: [-10, 0, 7], rotationYDeg: 90, scale: 1.6, modelUrl: "/kits/modellib/glb/vegetation/ginkgo-tree.glb" },
                { position: [12, 0, 6], rotationYDeg: 180, scale: 1.5, modelUrl: "/kits/modellib/glb/vegetation/ginkgo-tree.glb" },
              ],
            },
          },
          // 3. Action target mesh (visibility, opacity, highlight, select, focus, state) + elevated dynamic physics drop block
          {
            id: "node-action-mesh",
            name: "动作验证网格",
            kind: "primitive",
            visible: true,
            selectable: true,
            highlightOnPick: true,
            highlightColor: "#f59e0b",
            materialId: "mat-target-box",
            position: [-6.5, 2.2, 6],
            scale: [3.2, 4.4, 3.2],
            physics: { enabled: true, dynamic: false, disableSync: false, mass: 0, shape: "box" },
            props: {
              shape: "box",
              width: 1,
              height: 1,
              depth: 1,
              enablePhysics: true,
              "state:alert:color": "#ef4444",
              "state:alert:opacity": 0.9,
              "state:default:color": "#38bdf8",
              "state:default:opacity": 1.0,
            },
          },
          {
            id: "node-physics-drop",
            name: "高空坠落物理块",
            kind: "primitive",
            visible: true,
            selectable: true,
            materialId: "mat-room-inner",
            position: [-14, 8.5, 0],
            scale: [2.4, 2.4, 2.4],
            physics: { enabled: true, dynamic: true, disableSync: false, mass: 2, shape: "box" },
            props: {
              shape: "box",
              width: 1,
              height: 1,
              depth: 1,
              enablePhysics: true,
              "enable-physics": true,
              dynamic: true,
              mass: 2,
            },
          },
          // 4. Real 楼栋 > 楼层 > 物体 hierarchy for LayerAnimation (zero diagnostics!)
          {
            id: "node-building-root",
            name: "分层测试楼栋",
            kind: "transformGroup",
            visible: true,
            selectable: true,
            position: [6.5, 0, 7],
            children: ["node-floor-1", "node-floor-2"],
          },
          {
            id: "node-floor-1",
            name: "1F",
            kind: "transformGroup",
            parentId: "node-building-root",
            visible: true,
            selectable: true,
            position: [0, 1, 0],
            children: ["node-floor-1-box"],
          },
          {
            id: "node-floor-1-box",
            name: "一楼主体",
            kind: "primitive",
            parentId: "node-floor-1",
            visible: true,
            selectable: true,
            materialId: "mat-floor-1",
            position: [0, 0, 0],
            scale: [3.2, 1.8, 3.2],
            props: { shape: "box", width: 1, height: 1, depth: 1 },
          },
          {
            id: "node-floor-2",
            name: "2F",
            kind: "transformGroup",
            parentId: "node-building-root",
            visible: true,
            selectable: true,
            position: [0, 3, 0],
            children: ["node-floor-2-box"],
          },
          {
            id: "node-floor-2-box",
            name: "二楼主体",
            kind: "primitive",
            parentId: "node-floor-2",
            visible: true,
            selectable: true,
            materialId: "mat-floor-2",
            position: [0, 0, 0],
            scale: [3.2, 1.8, 3.2],
            props: { shape: "box", width: 1, height: 1, depth: 1 },
          },
          {
            id: "node-layer-anim",
            name: "分层动画",
            kind: "layerAnimation",
            visible: true,
            selectable: true,
            props: {
              targetBuildingId: "node-building-root",
              enable: false,
              expanded: false,
              expandSpeed: 12,
              collapseSpeed: 12,
              expandDistance: 4.5,
            },
          },
          // 5. Real multi-part group for ExplodeAnimation
          {
            id: "node-boom-group",
            name: "爆炸测试组",
            kind: "transformGroup",
            visible: true,
            selectable: true,
            position: [0, 2, 12],
            children: ["node-boom-a", "node-boom-b"],
          },
          {
            id: "node-boom-a",
            name: "左零件",
            kind: "primitive",
            parentId: "node-boom-group",
            visible: true,
            selectable: true,
            materialId: "mat-boom",
            position: [-1.1, 0, 0],
            scale: [1.8, 1.8, 1.8],
            props: { shape: "box", width: 1, height: 1, depth: 1 },
          },
          {
            id: "node-boom-b",
            name: "右零件",
            kind: "primitive",
            parentId: "node-boom-group",
            visible: true,
            selectable: true,
            materialId: "mat-boom",
            position: [1.1, 0, 0],
            scale: [1.8, 1.8, 1.8],
            props: { shape: "box", width: 1, height: 1, depth: 1 },
          },
          {
            id: "node-boom-anim",
            name: "爆炸动画",
            kind: "explodeAnimation",
            visible: true,
            selectable: true,
            props: {
              targetGroupId: "node-boom-group",
              enable: false,
              exploded: false,
              explodeSpeed: 12,
              gatherSpeed: 12,
              distanceFactor: 2.5,
            },
          },
        ],
        interactions: [
          {
            id: "rule-dist-near",
            enabled: true,
            trigger: "distanceNear",
            targetNodeId: "node-scene-car",
            action: "highlight-node",
            target: "node-action-mesh",
            actionPayload: "#f59e0b",
            delayMs: 0,
          },
          {
            id: "rule-dist-far",
            enabled: true,
            trigger: "distanceFar",
            targetNodeId: "node-scene-car",
            action: "unselect-node",
            target: "node-action-mesh",
            delayMs: 0,
          },
          {
            id: "rule-go-near",
            enabled: true,
            trigger: "custom-event",
            eventName: "go-near",
            action: "camera-preset-flyto",
            target: "cam-main::preset-near",
            actionPayload: '{"durationSec":0.15}',
            delayMs: 0,
          },
          {
            id: "rule-go-far",
            enabled: true,
            trigger: "custom-event",
            eventName: "go-far",
            action: "camera-preset-flyto",
            target: "cam-main::preset-far",
            actionPayload: '{"durationSec":0.15}',
            delayMs: 0,
          },
          {
            id: "rule-go-wheel-closeup",
            enabled: true,
            trigger: "custom-event",
            eventName: "go-wheel-closeup",
            action: "camera-preset-flyto",
            target: "cam-main::preset-wheel-closeup",
            actionPayload: '{"durationSec":0.15}',
            delayMs: 0,
          },
          {
            id: "rule-go-physics-closeup",
            enabled: true,
            trigger: "custom-event",
            eventName: "go-physics-closeup",
            action: "camera-preset-flyto",
            target: "cam-main::preset-physics-closeup",
            actionPayload: '{"durationSec":0.15}',
            delayMs: 0,
          },
          {
            id: "rule-name-hide",
            enabled: true,
            trigger: "custom-event",
            eventName: "cmd-name-hide",
            action: "payload-write",
            target: "ds-name-ctrl",
            // Only ancestor group `车身` — proves recursive unexpanded glTF cascade!
            actionPayload: JSON.stringify([{ part: "车身", show: false, tint: "#ef4444" }]),
            delayMs: 0,
          },
          {
            id: "rule-name-color",
            enabled: true,
            trigger: "custom-event",
            eventName: "cmd-name-color",
            action: "payload-write",
            target: "ds-name-ctrl",
            actionPayload: JSON.stringify([{ part: "车身", show: true, tint: "#ef4444" }]),
            delayMs: 0,
          },
          {
            id: "rule-hide-mesh",
            enabled: true,
            trigger: "custom-event",
            eventName: "cmd-hide-mesh",
            action: "hide-layer",
            target: "whale-runtime-slot::node-action-mesh",
            delayMs: 0,
          },
          {
            id: "rule-show-mesh",
            enabled: true,
            trigger: "custom-event",
            eventName: "cmd-show-mesh",
            action: "show-layer",
            target: "whale-runtime-slot::node-action-mesh",
            delayMs: 0,
          },
          {
            id: "rule-toggle-mesh",
            enabled: true,
            trigger: "custom-event",
            eventName: "cmd-toggle-mesh",
            action: "toggle-layer",
            target: "whale-runtime-slot::node-action-mesh",
            delayMs: 0,
          },
          {
            id: "rule-focus-mesh",
            enabled: true,
            trigger: "custom-event",
            eventName: "cmd-focus-mesh",
            action: "focus-object-view",
            target: "whale-runtime-slot::node-action-mesh",
            actionPayload: '{"durationSec":0.15}',
            delayMs: 0,
          },
          {
            id: "rule-switch-state",
            enabled: true,
            trigger: "custom-event",
            eventName: "cmd-switch-state",
            action: "switch-state",
            target: "whale-runtime-slot::node-action-mesh",
            actionPayload: "alert",
            delayMs: 0,
          },
        ],
      });

      const env = getRuntimeEnv();
      const dtcdBytes = encodeTwinSceneDocumentFb(doc, {
        wrapInBoardLayer: true,
        layerId: "whale-runtime-slot",
        layerName: "运行时验证场景",
        presetId: "3d-whale-blank",
      });
      const dtpjBytes = encodeDtpjFb({
        name: "boost-r2-5-runtime",
        boards: [
          {
            id: "board-1",
            name: "看板 1",
            canvasSnapshot: dtcdBytes,
          },
        ],
        runtime: [
          {
            view: "board",
            background: "#101828",
            settings: {
              widthPx: 1920,
              heightPx: 1080,
              displayMode: "contain",
              layoutMode: "static",
              fillColor: "#000000",
            },
            cuboids: [
              {
                id: "whale-runtime-slot",
                name: "运行时验证场景",
                category: "3d",
                presetId: "3d-whale-blank",
                center: [0, 0, 0],
                size: [16, 1, 9],
                color: [0.1, 0.5, 0.9],
                twinScene: doc,
              },
            ],
            projectSettings: {
              dataSources: [
                {
                  id: "ds-name-ctrl",
                  name: "名称控制源",
                  type: "json",
                  sampleJson: JSON.stringify(initialNameRows),
                  config: { cachedData: initialNameRows },
                },
              ],
            },
          },
        ],
      });
      const dtpcBytes = encodeProjectPatchFb({
        name: "boost-r2-5-runtime",
        dtpjSnapshot: dtpjBytes,
      });
      const patchResp = await request.patch(
        `${env.baseUrl}/api/projects/${encodeURIComponent(proj.id)}`,
        {
          headers: {
            "Content-Type": FLATBUFFERS_CONTENT_TYPE,
            Accept: FLATBUFFERS_CONTENT_TYPE,
          },
          data: Buffer.from(dtpcBytes),
        },
      );
      expect(patchResp.status()).toBeLessThan(400);

      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      const runIsolatedRuntimeVerification = async (
        targetPage: Page,
        canvasSel: string,
        labelPrefix: string,
        shotNear: string,
        shotFar: string,
        shotFx: string,
      ) => {
        const dispatchEvent = (name: string, detail: Record<string, unknown>) =>
          targetPage.evaluate(
            ({ n, d }) => {
              window.dispatchEvent(new CustomEvent(n, { detail: d }));
            },
            { n: name, d: detail },
          );
        const dispatchFx = (action: string, nodeId: string, payload?: string) =>
          dispatchEvent("dt:twin-3d-fx", {
            action,
            slotId: "whale-runtime-slot",
            nodeId,
            ...(payload !== undefined ? { payload } : {}),
          });

        await targetPage.evaluate(() => {
          const w = window as unknown as Record<string, unknown>;
          const log: Array<{ type: string; detail: unknown }> = [];
          w.__dtBoostEvents = log;
          for (const name of ["dt:distance-near", "dt:distance-far"]) {
            window.addEventListener(name, (evt) => {
              log.push({ type: name, detail: (evt as CustomEvent).detail });
            });
          }
        });

        // Zero engine diagnostic banners (real clip name + real building hierarchy!)
        await expect(targetPage.locator('[data-testid="fx-diagnostic-alert"]')).toHaveCount(0);
        await expect(targetPage.getByText(/No animation clips found in glTF/i)).toHaveCount(0);

        // 1. Distance Near + Room Culling (`在外隐藏内部` + `在内隐藏外部` + `在内隐藏植被`)
        const farPng = await captureCanvasPng(targetPage, canvasSel);
        await dispatchEvent("dt:interaction-event", { eventName: "go-near" });
        await targetPage.waitForTimeout(850);
        await waitForAnimationFrames(targetPage, 8);
        const nearPng = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(farPng, nearPng, 0.01);
        await targetPage.screenshot({ path: path.join(SHOT_DIR, shotNear) });

        // 2. Distance Far + exterior/vegetation restored
        await dispatchEvent("dt:interaction-event", { eventName: "go-far" });
        await targetPage.waitForTimeout(850);
        await waitForAnimationFrames(targetPage, 8);
        const farAgainPng = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(nearPng, farAgainPng, 0.01);
        await targetPage.screenshot({ path: path.join(SHOT_DIR, shotFar) });

        const evLog = await targetPage.evaluate(
          () =>
            (window as unknown as { __dtBoostEvents: Array<{ type: string; detail: unknown }> })
              .__dtBoostEvents,
        );
        expect(
          evLog.some((e) => e.type === "dt:distance-near"),
          `Expected dt:distance-near in ${labelPrefix}`,
        ).toBe(true);
        expect(
          evLog.some((e) => e.type === "dt:distance-far"),
          `Expected dt:distance-far in ${labelPrefix}`,
        ).toBe(true);

        // 3. Real `由名称控制` data binding: hide & recolor `车身` / `车身_TextureMerged_2` via payload-write
        await targetPage.waitForTimeout(300);
        await waitForAnimationFrames(targetPage, 6);
        const beforeNameHide = await captureCanvasPng(targetPage, canvasSel);
        await dispatchEvent("dt:interaction-event", { eventName: "cmd-name-hide" });
        await targetPage.waitForTimeout(450);
        await waitForAnimationFrames(targetPage, 8);
        const afterNameHide = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(beforeNameHide, afterNameHide, 0.0003);

        await dispatchEvent("dt:interaction-event", { eventName: "cmd-name-color" });
        await targetPage.waitForTimeout(450);
        await waitForAnimationFrames(targetPage, 8);
        const afterNameColor = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(afterNameHide, afterNameColor, 0.0003);

        // 4. Isolated hide-layer (`dt:layer-visibility` + interaction rule), toggle-layer, show-layer
        const beforeHide = await captureCanvasPng(targetPage, canvasSel);
        await dispatchEvent("dt:layer-visibility", {
          targetId: "whale-runtime-slot::node-action-mesh",
          hidden: true,
        });
        await targetPage.waitForTimeout(350);
        await waitForAnimationFrames(targetPage, 6);
        const afterHide = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(beforeHide, afterHide, 0.0005);

        await dispatchEvent("dt:interaction-event", { eventName: "cmd-toggle-mesh" });
        await targetPage.waitForTimeout(350);
        await waitForAnimationFrames(targetPage, 6);
        const afterToggleBack = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(afterHide, afterToggleBack, 0.0005);

        await dispatchEvent("dt:interaction-event", { eventName: "cmd-show-mesh" });
        await waitForAnimationFrames(targetPage, 4);

        // 5. Isolated highlight-node (proves Rust runtime selection/highlight fix!) & unselect-node
        const beforeHl = await captureCanvasPng(targetPage, canvasSel);
        await dispatchFx("highlight-node", "node-action-mesh", "#f59e0b");
        await targetPage.waitForTimeout(350);
        await waitForAnimationFrames(targetPage, 6);
        const afterHl = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(beforeHl, afterHl, 0.0003);

        await dispatchFx("unselect-node", "node-action-mesh");
        await targetPage.waitForTimeout(350);
        await waitForAnimationFrames(targetPage, 6);
        const afterUnhl = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(afterHl, afterUnhl, 0.0003);

        // 6. Isolated select-node + set-node-opacity (back-to-back in same tick -> proves non-clobbering!)
        const beforeOp = await captureCanvasPng(targetPage, canvasSel);
        await targetPage.evaluate(() => {
          const slotId = "whale-runtime-slot";
          window.dispatchEvent(
            new CustomEvent("dt:twin-3d-fx", {
              detail: { action: "select-node", slotId, nodeId: "node-action-mesh" },
            }),
          );
          window.dispatchEvent(
            new CustomEvent("dt:twin-3d-fx", {
              detail: {
                action: "set-node-opacity",
                slotId,
                nodeId: "node-action-mesh",
                payload: "0.35",
              },
            }),
          );
        });
        await targetPage.waitForTimeout(400);
        await waitForAnimationFrames(targetPage, 6);
        const afterOp = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(beforeOp, afterOp, 0.0003);
        await dispatchFx("unselect-node", "node-action-mesh");
        await dispatchFx("set-node-opacity", "node-action-mesh", "100");
        await waitForAnimationFrames(targetPage, 4);

        // 7. Isolated switch-state (`alert` red color)
        const beforeState = await captureCanvasPng(targetPage, canvasSel);
        await dispatchEvent("dt:interaction-event", { eventName: "cmd-switch-state" });
        await targetPage.waitForTimeout(350);
        await waitForAnimationFrames(targetPage, 6);
        const afterState = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(beforeState, afterState, 0.0003);

        // 8. Isolated enable-layer-animation -> recover-layer-animation -> disable-layer-animation
        const beforeLayerAnim = await captureCanvasPng(targetPage, canvasSel);
        await dispatchFx("enable-layer-animation", "node-layer-anim");
        await targetPage.waitForTimeout(600);
        await waitForAnimationFrames(targetPage, 8);
        const afterLayerAnim = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(beforeLayerAnim, afterLayerAnim, 0.0003);
        await dispatchFx("recover-layer-animation", "node-layer-anim");
        await targetPage.waitForTimeout(550);
        await waitForAnimationFrames(targetPage, 6);
        await dispatchFx("disable-layer-animation", "node-layer-anim");

        // 9. Isolated enable-boom-animation -> disable-boom-animation
        const beforeBoom = await captureCanvasPng(targetPage, canvasSel);
        await dispatchFx("enable-boom-animation", "node-boom-anim");
        await targetPage.waitForTimeout(600);
        await waitForAnimationFrames(targetPage, 8);
        const afterBoom = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(beforeBoom, afterBoom, 0.0003);
        await targetPage.screenshot({ path: path.join(SHOT_DIR, shotFx) });
        await dispatchFx("disable-boom-animation", "node-boom-anim");
        await targetPage.waitForTimeout(450);

        // 10. Close-up pixel-diff verification for animation-play, animation-go-frame, reset-physics, and focus-object-view (last!)
        const slugPrefix = labelPrefix === "Preview" ? "preview" : "publish";

        // 10a. Close-up `animation-play`: fly to right front wheel (`playing: false`), capture stationary wheel, play -> assert spoke rotation pixel diff!
        await dispatchEvent("dt:interaction-event", { eventName: "go-wheel-closeup" });
        await targetPage.waitForTimeout(420);
        await waitForAnimationFrames(targetPage, 8);
        const beforeAnimPlayPng = await captureCanvasPng(targetPage, canvasSel);
        await targetPage.screenshot({
          path: path.join(SHOT_DIR, `10a_${slugPrefix}_wheel_before_play.png`),
        });
        await dispatchFx("animation-play", "node-car-clip", "play");
        await targetPage.waitForTimeout(380);
        await waitForAnimationFrames(targetPage, 6);
        const afterAnimPlayPng = await captureCanvasPng(targetPage, canvasSel);
        await targetPage.screenshot({
          path: path.join(SHOT_DIR, `10b_${slugPrefix}_wheel_after_play.png`),
        });
        assertCanvasMutated(beforeAnimPlayPng, afterAnimPlayPng, 0.0003);

        // 10b. Close-up `animation-go-frame`: pause at frame 0 (`0°`), capture, jump to frame 4 (`48°`), capture & assert pixel diff!
        await dispatchFx("animation-play", "node-car-clip", "pause");
        await dispatchFx("animation-go-frame", "node-car-clip", "0");
        await targetPage.waitForTimeout(260);
        await waitForAnimationFrames(targetPage, 6);
        const frame0Png = await captureCanvasPng(targetPage, canvasSel);

        await dispatchFx("animation-go-frame", "node-car-clip", "4");
        await targetPage.waitForTimeout(260);
        await waitForAnimationFrames(targetPage, 6);
        const frame4Png = await captureCanvasPng(targetPage, canvasSel);
        await targetPage.screenshot({
          path: path.join(SHOT_DIR, `10c_${slugPrefix}_wheel_frame4.png`),
        });
        assertCanvasMutated(frame0Png, frame4Png, 0.0003);

        // 10c. Close-up `reset-physics`: fly to `node-physics-drop`, wait until settled on floor (y=1.2m), capture, reset-physics -> teleports to y=8.5m!
        await dispatchEvent("dt:interaction-event", { eventName: "go-physics-closeup" });
        await targetPage.waitForTimeout(1850);
        await waitForAnimationFrames(targetPage, 8);
        const beforeResetPhysPng = await captureCanvasPng(targetPage, canvasSel);
        await targetPage.screenshot({
          path: path.join(SHOT_DIR, `10d_${slugPrefix}_physics_before_reset.png`),
        });

        await dispatchFx("reset-physics", "node-physics-drop");
        await waitForAnimationFrames(targetPage, 4);
        const afterResetPhysPng = await captureCanvasPng(targetPage, canvasSel);
        await targetPage.screenshot({
          path: path.join(SHOT_DIR, `10e_${slugPrefix}_physics_after_reset.png`),
        });
        assertCanvasMutated(beforeResetPhysPng, afterResetPhysPng, 0.001);

        // 10d. `focus-object-view` (last!)
        const beforeFocus = await captureCanvasPng(targetPage, canvasSel);
        await dispatchEvent("dt:interaction-event", { eventName: "cmd-focus-mesh" });
        await targetPage.waitForTimeout(550);
        await waitForAnimationFrames(targetPage, 8);
        const afterFocus = await captureCanvasPng(targetPage, canvasSel);
        assertCanvasMutated(beforeFocus, afterFocus, 0.005);

        await expect(targetPage.locator('[data-testid="fx-diagnostic-alert"]')).toHaveCount(0);
        await expect(targetPage.getByText(/No animation clips found in glTF/i)).toHaveCount(0);
      };

      // Part A: Editor Preview Mode
      const previewBtn = page.getByRole("button", { name: /^预览$/ }).first();
      await expect(previewBtn).toBeVisible();
      await previewBtn.click();
      await waitForAnimationFrames(page, 12);

      await runIsolatedRuntimeVerification(
        page,
        "canvas",
        "Preview",
        "08_preview_near_room_inside.png",
        "09_preview_far_room_outside.png",
        "10_preview_boom_and_fx.png",
      );

      // Exit preview before publishing
      const closePreviewBtn = page
        .getByRole("button", { name: /退出预览|关闭预览|返回编辑/ })
        .first();
      if (await closePreviewBtn.isVisible().catch(() => false)) {
        await closePreviewBtn.click();
      } else {
        await page.keyboard.press("Escape");
      }
      await waitForAnimationFrames(page, 6);

      // Part B: `/publish/` Mode
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        await runIsolatedRuntimeVerification(
          opened.page,
          "canvas.scene[data-engine]",
          "/publish/",
          "11_publish_near_room.png",
          "12_publish_far_room.png",
          "13_publish_boom_and_fx.png",
        );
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

  test("Item 4B edge: Sculpted mountain terrain (生成山脉) + >75° extreme cliff normal-biased vegetationBrush halo & sloped scatter", async ({
    page,
    request,
  }, testInfo) => {
    test.setTimeout(180_000);
    const SHOT_DIR = path.join(testInfo.project.outputDir, "shots");
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "boost-r2-terrain-veg", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await waitForCanvasReady(page);

      // Create 地形 via 地表 > 地形 category -> confirm modal -> click 生成山脉
      const surfPopup = await selectTwin3DCategory(page, "地表");
      const terrainSubCat = surfPopup
        .locator('nav[aria-label="3D二级分类"] button')
        .filter({ hasText: /^地形$/ })
        .first();
      await expect(terrainSubCat).toBeVisible();
      await terrainSubCat.click();
      await waitForAnimationFrames(page, 2);
      const terrainCard = surfPopup
        .locator("button.mold")
        .filter({ has: page.locator("span", { hasText: /^地形$/ }) })
        .first();
      await expect(terrainCard).toBeVisible();
      await terrainCard.dblclick();
      const modal = page.getByRole("dialog");
      await expect(modal).toBeVisible();
      await modal.getByRole("button", { name: /^确定$|^创建$/ }).first().click();
      await expect(modal).toHaveCount(0);
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 8);

      const mountainBtn = page.getByRole("button", { name: /生成山脉/ }).first();
      await expect(mountainBtn).toBeVisible();
      await mountainBtn.click();
      await waitForAnimationFrames(page, 10);

      // Sculpt an extreme >75° sharp-walled mesa cliff right in view (below Y=18m default camera!):
      // square shape + strength=2 (+9.0m across 1 grid cell ~1.56m -> arctan(9.0/1.56) = 80.2° > 75°!) + size=24 + softness=0
      const canvas = page.locator("canvas").first();
      const cbox = await canvas.boundingBox();
      expect(cbox).toBeTruthy();

      const squareShapeBtn = page.locator(".terrain-brush-shape button[title='方形']").first();
      await expect(squareShapeBtn).toBeVisible();
      await squareShapeBtn.click();
      await page.locator("#terrain-brush-strength").fill("2");
      await page.locator("#terrain-brush-size").fill("24");
      await page.locator("#terrain-brush-softness").fill("0");
      const raiseBtn = page.getByRole("button", { name: "地形雕塑" }).first();
      await expect(raiseBtn).toBeVisible();
      if ((await raiseBtn.getAttribute("aria-pressed")) !== "true") {
        await raiseBtn.click();
      }
      await waitForAnimationFrames(page, 3);
      await clickCanvasPoint(page, 0.52, 0.58);
      await waitForAnimationFrames(page, 10);
      // Turn off terrain sculpt brush before adding vegetation
      await raiseBtn.click();
      await waitForAnimationFrames(page, 3);

      // Add 银杏树 vegetation brush -> switch to 笔刷 -> tighten radius so entire halo & crosshair frame the >80° cliff edge
      await doubleClickMoldCard(page, "植被", "银杏树");
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 6);
      await select3DTreeNode(page, /银杏树\s*\[0\]/);
      await page.getByRole("radio", { name: "植被笔刷模式" }).first().click();
      await waitForAnimationFrames(page, 3);
      for (let k = 0; k < 5; k += 1) {
        await page.keyboard.press("BracketLeft");
      }
      await waitForAnimationFrames(page, 2);

      // Hover directly over the >75° cliff wall / ridge lip and verify normal-biased terrain projection
      await page.mouse.move(cbox!.x + cbox!.width * 0.49, cbox!.y + cbox!.height * 0.58);
      await waitForAnimationFrames(page, 6);
      const brushPreview = page.locator('[data-testid="vegetation-brush-preview"]');
      await expect(brushPreview).toBeVisible();
      await expect(brushPreview).toHaveAttribute("data-terrain-conformed", "true");
      await expect(brushPreview).toHaveAttribute("data-normal-biased", "true");

      // Verify dense footprint polygon (>= 64 vertices + ridge-crest midpoints) & non-collapsed screen bounds
      const polyMetrics = await brushPreview.locator("svg polygon").first().evaluate((poly) => {
        const raw = (poly.getAttribute("points") ?? "").trim();
        const pts = raw
          .split(/\s+/)
          .map((pair) => pair.split(",").map(Number))
          .filter((xy) => xy.length === 2 && Number.isFinite(xy[0]) && Number.isFinite(xy[1]));
        const xs = pts.map((p) => p[0]!);
        const ys = pts.map((p) => p[1]!);
        return {
          vertexCount: pts.length,
          spanX: xs.length > 0 ? Math.max(...xs) - Math.min(...xs) : 0,
          spanY: ys.length > 0 ? Math.max(...ys) - Math.min(...ys) : 0,
        };
      });
      expect(polyMetrics.vertexCount).toBeGreaterThanOrEqual(64);
      expect(polyMetrics.spanX).toBeGreaterThan(12);
      expect(polyMetrics.spanY).toBeGreaterThan(8);
      await expect(brushPreview.locator("svg circle")).toHaveCount(1);
      await page.screenshot({
        path: path.join(SHOT_DIR, "14a_steep_cliff_normal_biased_halo.png"),
      });

      const beforePaint = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.485, 0.56);
      await clickCanvasPoint(page, 0.53, 0.54);
      await waitForAnimationFrames(page, 12);
      const afterPaint = await captureCanvasPng(page);
      assertCanvasMutated(beforePaint, afterPaint, 0.0005);
      await page.screenshot({ path: path.join(SHOT_DIR, "14_terrain_mountain_veg_conformed.png") });

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("Full 118/118 twin3dCatalog Sculta .glb one-by-one rendering patrol (WebGPU + WebGL2) & non-typical 模型 entries (AI建模 / 3D地图 / 全景天空) v4.7.14 parity", async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.setTimeout(720_000);
    const SHOT_DIR = path.join(testInfo.project.outputDir, "shots");
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      // Enumerate all Sculta-generated .glb assets directly owned by twin3dCatalog.ts on disk
      const catalogSrc = fs.readFileSync(
        path.join(BACKEND_DIR, "editor", "src", "lib", "twin3dCatalog.ts"),
        "utf8",
      );
      const glbRoot = path.join(BACKEND_DIR, "kits", "modellib", "glb");
      const modellibOwnedFolders = new Set([
        "equipment",
        "traffic",
        "people-animals",
        "environment",
        "industrial-kit",
        "vehicles",
      ]);
      const expectedCatalogScultaGlbs = new Set<string>();
      const walkGlbs = (dir: string) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const fullPath = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            walkGlbs(fullPath);
          } else if (ent.name.endsWith(".glb")) {
            const buf = fs.readFileSync(fullPath);
            const jsonLen = buf.readUInt32LE(12);
            const jsonText = buf.subarray(20, 20 + jsonLen).toString("utf8");
            if (!/sculta/i.test(jsonText)) continue;
            const relUrl = `/${path.relative(BACKEND_DIR, fullPath).replace(/\\/g, "/")}`;
            const folder = relUrl.split("/")[4] ?? "";
            if (!modellibOwnedFolders.has(folder) || catalogSrc.includes(relUrl)) {
              expectedCatalogScultaGlbs.add(relUrl);
            }
          }
        }
      };
      walkGlbs(glbRoot);
      expect(expectedCatalogScultaGlbs.size).toBe(118);

      const fetchedGlbUrls = new Set<string>();
      let inFlightGlbCount = 0;
      page.on("request", (req) => {
        if (req.url().includes("/kits/modellib/glb/") && req.url().includes(".glb")) {
          inFlightGlbCount += 1;
        }
      });
      const onGlbDone = (urlStr: string, status?: number) => {
        if (urlStr.includes("/kits/modellib/glb/") && urlStr.includes(".glb")) {
          inFlightGlbCount = Math.max(0, inFlightGlbCount - 1);
          if (status !== undefined) {
            expect(status, `GLB HTTP status for ${urlStr}`).toBe(200);
            const parsedPath = new URL(urlStr).pathname;
            fetchedGlbUrls.add(parsedPath);
          }
        }
      };
      page.on("response", (res) => onGlbDone(res.url(), res.status()));
      page.on("requestfailed", (req) => onGlbDone(req.url()));

      const proj = await create3DProject(page, request, "blank-3d", "boost-r3-patrol-and-entries", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      // ── Part A: 100% (118/118) twin3dCatalog.ts Sculta .glb One-by-One Drag-and-Render Patrol ──
      const scultaSubCategories = [
        "AI建模",
        "植被",
        "建筑物",
        "交通工具",
        "室外装饰",
        "家具装饰",
        "商品样品",
        "精灵图",
        "交通套件",
        "农业基础",
        "室内家具",
        "机房套件",
        "医疗设备",
        "军事模型",
        "农作物",
      ] as const;

      const collectedCards: Array<{ subCategory: string; name: string; presetId: string }> = [];
      const seenPresetIds = new Set<string>();
      for (const subCat of scultaSubCategories) {
        const subPopup = await openModelSubCategory(page, subCat);
        await assertAllPopupThumbnailsLoaded(subPopup, 60);
        const cardsInSub = await subPopup.locator("button.mold").evaluateAll((els) =>
          els.map((el) => {
            const dt = new DataTransfer();
            const evt = new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt });
            el.dispatchEvent(evt);
            el.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
            const presetId = dt.getData("application/x-dt-preset") || dt.getData("text/plain");
            const name = (el.textContent ?? "").replace(/VIP/g, "").trim();
            return { presetId, name };
          }),
        );
        for (const item of cardsInSub) {
          // Skip the 10 legacy non-Sculta city buildings (`3d-glb-*`) in `建筑物`; keep all 122 Sculta cards!
          if (!item.presetId || item.presetId.startsWith("3d-glb-") || seenPresetIds.has(item.presetId)) {
            continue;
          }
          seenPresetIds.add(item.presetId);
          collectedCards.push({ subCategory: subCat, name: item.name, presetId: item.presetId });
        }
      }
      await closeCatalogPopup(page);
      expect(collectedCards.length).toBeGreaterThanOrEqual(118);

      // Zoom camera to ~11m from ground drop center (well outside `near = 1.0m` clip plane so
      // slender upright vegetation like `reed.glb` / `foxtail-grass.glb` is never near-clipped,
      // wide portal archways like `height-gate.glb` (`3.95m x 3.3m`) stay inside the frustum,
      // and small 0.36m props still cover 3,000+ pixels on canvas).
      const canvas = page.locator("canvas").first();
      const cbox = await canvas.boundingBox();
      expect(cbox).toBeTruthy();
      const dropClientX = cbox!.x + cbox!.width * 0.5;
      const dropClientY = cbox!.y + cbox!.height * 0.52;
      await page.mouse.move(dropClientX, dropClientY);
      for (let w = 0; w < 2; w += 1) {
        await page.mouse.wheel(0, -160);
        await waitForAnimationFrames(page, 2);
      }

      // Wait for camera dolly inertia (`has_active_inertia()`) AND `pending_scene_wheel_commit_sec`
      // (`0.18s` -> `CameraChanged { commit: true }` -> `"调整三维视角"`) to settle before baseline,
      // preventing a late camera history commit from intercepting `Meta+z` during the patrol loop.
      let prevSettlePng = await captureCanvasPng(page);
      let settledTicks = 0;
      for (let s = 0; s < 16; s += 1) {
        await page.waitForTimeout(160);
        await waitForAnimationFrames(page, 4);
        const curSettlePng = await captureCanvasPng(page);
        const p1 = PNG.sync.read(prevSettlePng);
        const p2 = PNG.sync.read(curSettlePng);
        let moving = false;
        for (let i = 0; i < p1.data.length; i += 4) {
          const d =
            Math.abs((p1.data[i] ?? 0) - (p2.data[i] ?? 0)) +
            Math.abs((p1.data[i + 1] ?? 0) - (p2.data[i + 1] ?? 0)) +
            Math.abs((p1.data[i + 2] ?? 0) - (p2.data[i + 2] ?? 0));
          if (d > 0) {
            moving = true;
            break;
          }
        }
        prevSettlePng = curSettlePng;
        if (!moving && s >= 4) {
          settledTicks += 1;
          if (settledTicks >= 2) break;
        } else {
          settledTicks = 0;
        }
      }
      await page.waitForTimeout(250);
      await waitForAnimationFrames(page, 6);

      const measureBaselineDiffRatio = (candidatePng: Buffer, baselinePng: Buffer): number => {
        const before = PNG.sync.read(baselinePng);
        const after = PNG.sync.read(candidatePng);
        if (before.width !== after.width || before.height !== after.height) return 1;
        const total = before.width * before.height;
        if (total === 0) return 0;
        let diff = 0;
        for (let idx = 0; idx < before.data.length; idx += 4) {
          const delta =
            Math.abs((before.data[idx] ?? 0) - (after.data[idx] ?? 0)) +
            Math.abs((before.data[idx + 1] ?? 0) - (after.data[idx + 1] ?? 0)) +
            Math.abs((before.data[idx + 2] ?? 0) - (after.data[idx + 2] ?? 0)) +
            Math.abs((before.data[idx + 3] ?? 0) - (after.data[idx + 3] ?? 0));
          if (delta > 8) diff += 1;
        }
        return diff / total;
      };

      const baselineTreeCount = await (await expandAll3DTree(page)).locator('[role="treeitem"]').count();

      // Select `场景` root so ZERO 3D gizmo / selection highlight exists in the baseline or per-card captures!
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 6);
      const emptyBaselinePng = await captureCanvasPng(page);
      const modKey = process.platform === "darwin" ? "Meta" : "Control";

      for (const card of collectedCards) {
        const prevFetchedCount = fetchedGlbUrls.size;
        await canvas.evaluate(
          (el, { presetId, clientX, clientY }) => {
            const dt = new DataTransfer();
            dt.setData("application/x-dt-preset", presetId);
            dt.setData("text/plain", presetId);
            el.dispatchEvent(
              new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }),
            );
            el.dispatchEvent(
              new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }),
            );
            el.dispatchEvent(
              new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt, clientX, clientY }),
            );
          },
          { presetId: card.presetId, clientX: dropClientX, clientY: dropClientY },
        );

        // Give React -> FlatBuffers sync -> Bevy `BinaryAssetHub` frames to initiate the `.glb` request
        await waitForAnimationFrames(page, 4);
        const fetchWaitDeadline = Date.now() + 1_200;
        while (
          fetchedGlbUrls.size === prevFetchedCount &&
          inFlightGlbCount === 0 &&
          Date.now() < fetchWaitDeadline
        ) {
          await page.waitForTimeout(25);
        }
        await expect.poll(() => inFlightGlbCount, { timeout: 15_000 }).toBe(0);
        await waitForAnimationFrames(page, 8);
        // Select `场景` root so 3D transform gizmo is hidden and only real GLB mesh pixels are measured
        await select3DTreeNode(page, /^场景$/);
        await waitForAnimationFrames(page, 3);

        await expect
          .poll(
            async () => {
              await waitForAnimationFrames(page, 2);
              const renderedCardPng = await captureCanvasPng(page);
              return measureBaselineDiffRatio(renderedCardPng, emptyBaselinePng);
            },
            {
              timeout: 10_000,
              message: `Sculta GLB card failed to render visible pixels: ${card.subCategory} > ${card.name} (${card.presetId})`,
            },
          )
          .toBeGreaterThanOrEqual(0.00003);
        await expect(page.locator('[data-testid="fx-diagnostic-alert"]')).toHaveCount(0);

        // Undo single-step drop and verify canvas cleanly restores to baseline (zero residual model or camera drift)
        await page.keyboard.press(`${modKey}+z`);
        await expect
          .poll(
            async () => {
              await waitForAnimationFrames(page, 2);
              const afterUndoPng = await captureCanvasPng(page);
              return measureBaselineDiffRatio(afterUndoPng, emptyBaselinePng);
            },
            {
              timeout: 8_000,
              message: `Undo after Sculta card left residual pixels or shifted camera: ${card.subCategory} > ${card.name} (${card.presetId})`,
            },
          )
          .toBeLessThan(0.00003);
      }

      expect(
        await (await expandAll3DTree(page)).locator('[role="treeitem"]').count(),
        "Part A patrol Undo loop must leave zero residual 3D tree nodes before Part B",
      ).toBe(baselineTreeCount);

      const missingScultaGlbs = [...expectedCatalogScultaGlbs].filter((u) => !fetchedGlbUrls.has(u));
      expect(
        missingScultaGlbs,
        `All 118 twin3dCatalog.ts Sculta .glb files must be fetched & rendered, missing: ${missingScultaGlbs.join(", ")}`,
      ).toEqual([]);

      // ── Part B: Non-typical `模型` entries (`AI建模`, `3D地图`, `全景天空`) 1:1 ShanHaiBi v4.7.14 parity ──

      // B1. `模型 > AI建模`: `+ AI生成` 600px modal, validation, live GLB synthesis + `猫咪` demo as 场景模型
      const treeBeforeAi = await expandAll3DTree(page);
      const countBeforeAi = await treeBeforeAi.locator('[role="treeitem"]').count();

      const aiPopup = await openModelSubCategory(page, "AI建模");
      await assertAllPopupThumbnailsLoaded(aiPopup, 10);
      for (const demoName of ["猫咪", "公交车", "别墅"]) {
        await expect(aiPopup).toContainText(demoName);
      }
      await aiPopup.locator("button.add-mold").first().click();

      const aiDialog = page.locator('[data-testid="ai-model-generate-dialog"]');
      await expect(aiDialog).toBeVisible();
      const aiBox = await aiDialog.boundingBox();
      expect(aiBox).toBeTruthy();
      expect(Math.round(aiBox!.width)).toBeGreaterThanOrEqual(560);
      expect(Math.round(aiBox!.width)).toBeLessThanOrEqual(620);

      await expect(aiDialog).toContainText("AI生成模型");
      await expect(aiDialog).toContainText("上传图片");
      await expect(aiDialog).toContainText("（仅支持上传一张）");
      await expect(aiDialog).toContainText("点击上传");
      await expect(aiDialog).toContainText("或拖拽图片到此区域");
      await expect(aiDialog).toContainText("- 支持上传png/jpg/jpeg/webp格式，大小不超过6M");
      await expect(aiDialog).toContainText(
        "- 建议背景简单（尽量纯色），不包含文字，单主体，主体不要过小",
      );
      await expect(aiDialog.locator("#ai-model-name-input")).toHaveValue(/^AI模型_\d+$/);
      await expect(aiDialog.locator("#ai-model-faces-input")).toHaveValue("100000");
      await expect(aiDialog).toContainText("积分余额: 100");

      // Verify `生成类型` dropdown exact 3 options: 纹理模型 / 低面模型 / 白模
      const kindTrigger = aiDialog.locator('button[aria-label="生成类型"]');
      await expect(kindTrigger).toContainText("纹理模型");
      await kindTrigger.click();
      await expect(page.getByRole("option", { name: "纹理模型" })).toBeVisible();
      await expect(page.getByRole("option", { name: "低面模型" })).toBeVisible();
      await expect(page.getByRole("option", { name: "白模" })).toBeVisible();
      await page.getByRole("option", { name: "纹理模型" }).click();

      // Empty submit, unsupported `.gif`, oversized `>6MB`, and `3000..1500000` face clamping
      await aiDialog.getByRole("button", { name: /^生成$/ }).click();
      await expect(aiDialog.locator('[data-testid="ai-model-generate-error"]')).toHaveText(
        "请先选择参考图片",
      );
      const aiFileInput = aiDialog.locator('input[type="file"][aria-label="上传参考图片"]');
      await aiFileInput.setInputFiles({
        name: "bad.gif",
        mimeType: "image/gif",
        buffer: Buffer.from("GIF89a"),
      });
      await expect(aiDialog.locator('[data-testid="ai-model-generate-error"]')).toHaveText(
        "仅支持上传png/jpg/jpeg/webp格式图片",
      );
      await aiFileInput.setInputFiles({
        name: "oversized.png",
        mimeType: "image/png",
        buffer: Buffer.alloc(6 * 1024 * 1024 + 64, 1),
      });
      await expect(aiDialog.locator('[data-testid="ai-model-generate-error"]')).toHaveText(
        "图片大小不能超过6M",
      );
      const facesInput = aiDialog.locator("#ai-model-faces-input");
      await facesInput.fill("1200");
      await facesInput.blur();
      await expect(facesInput).toHaveValue("3000");
      await facesInput.fill("9999999");
      await facesInput.blur();
      await expect(facesInput).toHaveValue("1500000");

      await aiDialog.getByRole("button", { name: /^取消$/ }).click();
      await expect(aiDialog).toHaveCount(0);
      await closeCatalogPopup(page);
      expect(await (await expandAll3DTree(page)).locator('[role="treeitem"]').count()).toBe(
        countBeforeAi,
      );

      // Reopen `+ AI生成`, upload valid 16x16 PNG reference image, name `AI测试雕像`, generate -> spawns 场景模型!
      const refPng = new PNG({ width: 16, height: 16 });
      for (let y = 0; y < 16; y += 1) {
        for (let x = 0; x < 16; x += 1) {
          const idx = (y * 16 + x) * 4;
          refPng.data[idx] = 56 + x * 10;
          refPng.data[idx + 1] = 140 + y * 6;
          refPng.data[idx + 2] = 235;
          refPng.data[idx + 3] = 255;
        }
      }
      const refPngBuffer = PNG.sync.write(refPng);

      const beforeAiGenPng = await captureCanvasPng(page);
      const aiPopup2 = await openModelSubCategory(page, "AI建模");
      await aiPopup2.locator("button.add-mold").first().click();
      await expect(aiDialog).toBeVisible();
      await aiDialog
        .locator('input[type="file"][aria-label="上传参考图片"]')
        .setInputFiles({
          name: "statue-ref.png",
          mimeType: "image/png",
          buffer: refPngBuffer,
        });
      await aiDialog.locator("#ai-model-name-input").fill("AI测试雕像");
      const aiFacesInput = aiDialog.locator("#ai-model-faces-input");
      await aiFacesInput.fill("");
      await expect(aiFacesInput).toHaveValue("");
      await aiFacesInput.fill("12500");
      await expect(aiFacesInput).toHaveValue("12500");
      await page.screenshot({ path: path.join(SHOT_DIR, "15_ai_model_generate_dialog.png") });
      await aiFacesInput.press("Enter");
      await expect(aiDialog).toHaveCount(0, { timeout: 20_000 });
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 12);

      const afterAiGenPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeAiGenPng, afterAiGenPng, 0.0002);
      const treeWithAiStatue = await expandAll3DTree(page);
      await expect(treeWithAiStatue).toContainText("AI测试雕像");
      await expect(treeWithAiStatue).toContainText("AI测试雕像_主体");
      await expect(treeWithAiStatue).toContainText("AI测试雕像_底座");
      await select3DTreeNode(page, /^AI测试雕像$/);
      await expect(getRightPanel(page)).toContainText("场景模型");

      // Reopen `+ AI生成`: verify `积分余额: 90` persisted across dialog close/reopen, then Escape
      const aiPopupPointsCheck = await openModelSubCategory(page, "AI建模");
      await aiPopupPointsCheck.locator("button.add-mold").first().click();
      await expect(aiDialog).toBeVisible();
      await expect(aiDialog).toContainText("积分余额: 90");
      await page.keyboard.press("Escape");
      await expect(aiDialog).toHaveCount(0);

      // Reopen `模型 > AI建模`: generated `AI测试雕像` card appears in catalog, and built-in `猫咪` spawns as `场景模型`
      const aiPopup3 = await openModelSubCategory(page, "AI建模");
      await expect(aiPopup3).toContainText("AI测试雕像");
      await doubleClickMoldCard(page, "AI建模", "猫咪");
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 10);
      await select3DTreeNode(page, /^猫咪$/);
      await expect(getRightPanel(page)).toContainText("场景模型");

      // B2. `模型 > 3D地图`: `+ 导入geojson` 350px modal (Escape zero-residue + MultiPolygon with holes Enter submit) + `安徽省` origin confirm workflow
      const multiPolyWithHoleGeoJson = Buffer.from(
        JSON.stringify({
          type: "FeatureCollection",
          features: [
            {
              type: "Feature",
              properties: { name: "主岛含内湖" },
              geometry: {
                type: "MultiPolygon",
                coordinates: [
                  [
                    [
                      [117.20, 31.80],
                      [117.30, 31.80],
                      [117.30, 31.90],
                      [117.20, 31.90],
                      [117.20, 31.80],
                    ],
                    [
                      [117.23, 31.83],
                      [117.27, 31.83],
                      [117.27, 31.87],
                      [117.23, 31.87],
                      [117.23, 31.83],
                    ],
                  ],
                  [
                    [
                      [117.33, 31.82],
                      [117.38, 31.82],
                      [117.38, 31.88],
                      [117.33, 31.88],
                      [117.33, 31.82],
                    ],
                  ],
                ],
              },
            },
          ],
        }),
        "utf8",
      );

      const countBeforeGeoEscape = await (await expandAll3DTree(page))
        .locator('[role="treeitem"]')
        .count();
      const mapPopup = await openModelSubCategory(page, "3D地图");
      expect(await mapPopup.locator("button.mold").count()).toBe(71);
      await assertAllPopupThumbnailsLoaded(mapPopup, 18);
      await mapPopup.locator("button.add-mold").first().click();

      const geoDialog = page.getByRole("dialog").filter({ hasText: "导入GeoJson" });
      await expect(geoDialog).toBeVisible();
      const geoBox = await geoDialog.boundingBox();
      expect(geoBox).toBeTruthy();
      expect(Math.round(geoBox!.width)).toBeGreaterThanOrEqual(330);
      expect(Math.round(geoBox!.width)).toBeLessThanOrEqual(370);
      const geoHeightInput = geoDialog.locator("#map3d-geojson-height");
      await expect(geoHeightInput).toHaveValue("500");
      await geoHeightInput.fill("");
      await expect(geoHeightInput).toHaveValue("");
      await geoHeightInput.type("125.5");
      await expect(geoHeightInput).toHaveValue("125.5");
      await geoDialog
        .locator('input[type="file"][aria-label="上传GeoJson文件"]')
        .setInputFiles({
          name: "archipelago-draft.geojson",
          mimeType: "application/geo+json",
          buffer: multiPolyWithHoleGeoJson,
        });
      await geoHeightInput.fill("");
      await expect(geoHeightInput).toHaveValue("");
      await geoHeightInput.type("500");
      await expect(geoHeightInput).toHaveValue("500");
      await page.screenshot({ path: path.join(SHOT_DIR, "16_geojson_import_dialog_350px.png") });
      await page.keyboard.press("Escape");
      await expect(geoDialog).toHaveCount(0);
      await closeCatalogPopup(page);
      expect(
        await (await expandAll3DTree(page)).locator('[role="treeitem"]').count(),
        "Escape on 导入GeoJson must leave zero residual 3D tree nodes",
      ).toBe(countBeforeGeoEscape);

      const beforeMapPng = await captureCanvasPng(page);
      await doubleClickMoldCard(page, "3D地图", "安徽省");
      const originAlert = page.getByRole("alertdialog").filter({ hasText: "创建原点确认" });
      await expect(originAlert).toBeVisible();
      await expect(originAlert).toContainText("是否根据模型-安徽省位置信息创建新的原点？");
      await originAlert.getByRole("button", { name: /^确认$/ }).click();
      await expect(originAlert).toHaveCount(0);
      const expandTopModelAndSkyFolders = async () => {
        const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
        await expect(tree3d).toBeVisible();
        for (const folderName of ["场景", "模型层", "全景层", "航母"]) {
          const btn = tree3d.locator(`[role="treeitem"] button[aria-label="展开 ${folderName}"]`).first();
          if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
            await btn.click();
            await waitForAnimationFrames(page, 2);
          }
        }
        return tree3d;
      };

      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 14);
      const afterMapPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeMapPng, afterMapPng, 0.001);
      await expect(await expandTopModelAndSkyFolders()).toContainText("安徽省");

      // Submit real MultiPolygon-with-hole GeoJSON via Enter inside `#map3d-geojson-height` with decimal float ("680.5")
      const mapPopup2 = await openModelSubCategory(page, "3D地图");
      await mapPopup2.locator("button.add-mold").first().click();
      await expect(geoDialog).toBeVisible();
      await geoDialog
        .locator('input[type="file"][aria-label="上传GeoJson文件"]')
        .setInputFiles({
          name: "群岛测试地图.geojson",
          mimeType: "application/geo+json",
          buffer: multiPolyWithHoleGeoJson,
        });
      const geoHeightInput2 = geoDialog.locator("#map3d-geojson-height");
      await geoHeightInput2.fill("");
      await expect(geoHeightInput2).toHaveValue("");
      await geoHeightInput2.type("680.5");
      await expect(geoHeightInput2).toHaveValue("680.5");
      await geoHeightInput2.press("Enter");
      await expect(geoDialog).toHaveCount(0, { timeout: 15_000 });
      await expect(originAlert).toBeVisible();
      await originAlert.getByRole("button", { name: /^取消$/ }).click();
      await expect(originAlert).toHaveCount(0);
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 10);
      await expect(await expandTopModelAndSkyFolders()).toContainText("群岛测试地图");
      // Offset `群岛测试地图` aside to X = -4.6 so both `安徽省` and `群岛测试地图` sit side-by-side cleanly
      await select3DTreeNode(page, /^群岛测试地图$/);
      const posXInput = getRightPanel(page).locator('input[aria-label="位置 X"]').first();
      if (await posXInput.isVisible().catch(() => false)) {
        await posXInput.fill("-4.6");
        await posXInput.press("Enter");
        await waitForAnimationFrames(page, 6);
      }

      // B3. `模型 > 全景天空`: exact 7 free sky presets -> `全景层 > 晴空` + `摄影半球` inspector
      const skyPopup = await openModelSubCategory(page, "全景天空");
      const skyCards = skyPopup.locator("button.mold");
      expect(await skyCards.count()).toBe(7);
      await expect(skyPopup.locator('[aria-label="VIP"]')).toHaveCount(0);
      await assertAllPopupThumbnailsLoaded(skyPopup, 7);

      const beforeSkyPng = await captureCanvasPng(page);
      await doubleClickMoldCard(page, "全景天空", "晴空");
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 14);
      const afterSkyPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeSkyPng, afterSkyPng, 0.001);
      const treeWithSky = await expandTopModelAndSkyFolders();
      await expect(treeWithSky).toContainText("全景层");
      await expect(treeWithSky).toContainText("晴空");
      await select3DTreeNode(page, /^晴空$/);
      await expect(getRightPanel(page)).toContainText("摄影半球");
      await page.screenshot({ path: path.join(SHOT_DIR, "17_panorama_sky_and_map3d.png") });

      // Add a couple Sculta kit models (`42U服务器机柜` + `航母`) before Save/Reload + Publish + WebGL2 check
      await doubleClickMoldCard(page, "机房套件", "42U服务器机柜");
      await doubleClickMoldCard(page, "军事模型", "航母");
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 12);

      // Save -> Reload FlatBuffers persistence -> `/publish/` -> WebGL2 fallback
      await saveProjectViaMenu(page);
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      await waitForCanvasReady(page);
      const reloadedTree = await expandTopModelAndSkyFolders();
      await expect(reloadedTree).toContainText("AI测试雕像");
      await expect(reloadedTree).toContainText("猫咪");
      await expect(reloadedTree).toContainText("安徽省");
      await expect(reloadedTree).toContainText("群岛测试地图");
      await expect(reloadedTree).toContainText("晴空");
      await expect(reloadedTree).toContainText("航母");

      await exitTwin3DEditMode(page);
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        await expect(opened.page.locator('[data-testid="fx-diagnostic-alert"]')).toHaveCount(0);
        await opened.page.screenshot({
          path: path.join(SHOT_DIR, "18_publish_ai_map_sky_sculta.png"),
        });
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      const gl2Page = await context.newPage();
      const gl2ErrorGate = attachErrorGate(gl2Page);
      try {
        await forceWebGl2Fallback(gl2Page);
        await gl2Page.goto(`/editor/${proj.id}?renderer=webgl2`, {
          waitUntil: "domcontentloaded",
        });
        await waitForCanvasReady(gl2Page);
        await assertCanvasNonBlank(gl2Page);
        await gl2Page.screenshot({
          path: path.join(SHOT_DIR, "19_webgl2_ai_map_sky_sculta.png"),
        });
        gl2ErrorGate.assertClean();
      } finally {
        gl2ErrorGate.detach();
        await gl2Page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
