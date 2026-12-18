import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  create3DProject,
  enterTwin3DEditMode,
  expandInspectorSection,
  forceWebGl2Fallback,
  getRightPanel,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectRightPanelTab,
  selectTwin3DCategory,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const BACKEND_DIR = path.join(REPO_ROOT, "backend\u200c");
const SAMPLE_GLB = path.join(BACKEND_DIR, "kits", "modellib", "glb", "buildings", "highrise-a.glb");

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

async function assertAllPopupThumbnailsLoaded(popup: Locator): Promise<number> {
  const imgs = popup.locator("button.mold img");
  const count = await imgs.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i += 1) {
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

async function dragMoldCardToCanvas(
  page: Page,
  subCategory: string,
  cardName: string,
  canvasNormX = 0.56,
  canvasNormY = 0.54,
): Promise<void> {
  const popup = await openModelSubCategory(page, subCategory);
  const card = popup
    .locator("button.mold")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(cardName)}$`) }) })
    .first();
  await card.scrollIntoViewIfNeeded();
  await expect(card).toBeVisible();

  const canvas = page.locator("canvas").first();
  const cbox = await canvas.boundingBox();
  const cardBox = await card.boundingBox();
  expect(cbox).toBeTruthy();
  expect(cardBox).toBeTruthy();

  const startX = cardBox!.x + cardBox!.width / 2;
  const startY = cardBox!.y + cardBox!.height / 2;
  const endX = cbox!.x + cbox!.width * canvasNormX;
  const endY = cbox!.y + cbox!.height * canvasNormY;

  const dt = await page.evaluateHandle(() => new DataTransfer());
  await card.dispatchEvent("dragstart", { dataTransfer: dt });
  await canvas.dispatchEvent("dragenter", {
    dataTransfer: dt,
    clientX: endX,
    clientY: endY,
  });
  await canvas.dispatchEvent("dragover", {
    dataTransfer: dt,
    clientX: endX,
    clientY: endY,
  });
  await canvas.dispatchEvent("drop", {
    dataTransfer: dt,
    clientX: endX,
    clientY: endY,
  });
  await card.dispatchEvent("dragend", { dataTransfer: dt });
  await page.mouse.move(startX, startY);
  await waitForAnimationFrames(page, 6);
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

async function readMaterialTabCount(page: Page): Promise<number> {
  const tabList = page.locator('[role="tablist"][aria-label="3D图层视图"]');
  await tabList.getByRole("tab", { name: "材质", exact: true }).click();
  await waitForAnimationFrames(page, 2);
  const matTree = page.locator('[aria-label="材质列表"], [data-testid="material-list-3d"], aside');
  const count = await matTree.locator('[role="treeitem"], [data-material-id]').count();
  await tabList.getByRole("tab", { name: "场景", exact: true }).click();
  await waitForAnimationFrames(page, 2);
  return count;
}

async function closeCatalogPopup(page: Page): Promise<void> {
  const popup = page.locator('[data-testid="twin3d-catalog-popup"]');
  if (await popup.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await waitForAnimationFrames(page, 2);
  }
}

test.describe("ShanHaiBi v4.7.14 Model Module 1:1 Parity E2E", () => {
  const createdIds: string[] = [];

  test.beforeAll(() => {
    expect(fs.existsSync(SAMPLE_GLB)).toBe(true);
  });

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("Full Model v4.7.14 lifecycle: clean rail, import modal, all 6 model roles, zero-flicker vegetation, Undo/Redo, save/reload, publish & WebGL2", async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.setTimeout(180_000);
    const SHOT_DIR = path.join(testInfo.project.outputDir, "shots-v4714");
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank-3d", "v4714-model-parity", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await waitForCanvasReady(page);
      await assertCanvasNonBlank(page);

      // Record canvas DOM identity to guarantee zero remount during editing
      await page.evaluate(() => {
        const c = document.querySelector("canvas");
        if (c) (window as unknown as Record<string, unknown>).__dtModelCanvasRef = c;
      });

      const panel = getRightPanel(page);

      // ── 1. Left 模型 Library: Figure 2 red box removed, 7 shapes, 3 parametric, Sculta thumbs ──
      const shapesPopup = await selectTwin3DCategory(page, "模型");
      await expect(page.getByText("官方模型类型划分")).toHaveCount(0);
      await expect(page.locator('[data-testid="recent-models-bar"]')).toHaveCount(0);
      await expect(page.locator('[data-testid="model-rail-dropzone"]')).toHaveCount(0);

      // Default sticky subcategory for 模型 must be 形状 with exact 7 cards
      const shapeLabels = await shapesPopup.locator("button.mold span").allTextContents();
      const normalizedShapes = shapeLabels.map((s) => s.trim()).filter(Boolean);
      expect(normalizedShapes).toEqual([
        "正方体",
        "球体",
        "平面",
        "圆柱体",
        "圆锥体",
        "多边形平面",
        "曲线面片",
      ]);
      await assertAllPopupThumbnailsLoaded(shapesPopup);
      await page.screenshot({ path: path.join(SHOT_DIR, "01_rail_shapes.png") });

      // 参数化模型: exact 3 cards
      const paramPopup = await openModelSubCategory(page, "参数化模型");
      const paramLabels = (await paramPopup.locator("button.mold span").allTextContents())
        .map((s) => s.trim())
        .filter(Boolean);
      expect(paramLabels).toEqual(["实线", "虚线", "线段组"]);
      await assertAllPopupThumbnailsLoaded(paramPopup);

      // 植被: first 3 free (`鸟瞰松`, `鸟瞰树`, `鸟瞰树矮`), rest VIP, all Sculta thumbs loaded
      const vegPopup = await openModelSubCategory(page, "植被");
      const vegCards = vegPopup.locator("button.mold");
      expect(await vegCards.count()).toBeGreaterThanOrEqual(10);
      for (const [idx, expectedName] of [
        [0, "鸟瞰松"],
        [1, "鸟瞰树"],
        [2, "鸟瞰树矮"],
      ] as const) {
        const card = vegCards.nth(idx);
        await expect(card).toContainText(expectedName);
        await expect(card.locator('[aria-label="VIP"]')).toHaveCount(0);
      }
      await expect(vegCards.nth(3).locator('[aria-label="VIP"]')).toHaveCount(1);
      await assertAllPopupThumbnailsLoaded(vegPopup);
      await page.screenshot({ path: path.join(SHOT_DIR, "02_rail_vegetation.png") });

      // 建筑物: Sculta GLB buildings loaded
      const bldPopup = await openModelSubCategory(page, "建筑物");
      await expect(bldPopup).toContainText("高层建筑");
      await expect(bldPopup).toContainText("工业厂房");
      await assertAllPopupThumbnailsLoaded(bldPopup);
      await page.screenshot({ path: path.join(SHOT_DIR, "03_rail_buildings.png") });

      // Sticky subcategory memory across category switches
      await selectTwin3DCategory(page, "材质");
      const stickyPopup = await selectTwin3DCategory(page, "模型");
      await expect(stickyPopup).toContainText("高层建筑");

      // ── 2. 导入模型 modal (486px, 8 format badges, Esc cancel zero residue, upload -> 场景模型) ──
      const importPopup = await openModelSubCategory(page, "导入模型");
      const importTile = importPopup.locator("button.add-mold").first();
      await expect(importTile).toBeVisible();
      await importTile.click();

      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      const dialogBox = await dialog.boundingBox();
      expect(dialogBox).toBeTruthy();
      expect(dialogBox!.width).toBeGreaterThanOrEqual(450);
      expect(dialogBox!.width).toBeLessThanOrEqual(520);
      for (const fmt of ["GLB(X)", "GLTF(X)", "FBX", "高斯泼溅", "OBJ", "点云", "STL", "RVT"]) {
        await expect(dialog).toContainText(fmt);
      }
      await expect(dialog).toContainText("点击选择或拖拽模型文件到此区域");
      await page.screenshot({ path: path.join(SHOT_DIR, "04_import_modal.png") });

      // Cancel via Escape -> zero residual nodes & zero Undo pollution
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await closeCatalogPopup(page);
      const treeBeforeImport = await expandAll3DTree(page);
      const countBeforeImport = await treeBeforeImport.locator('[role="treeitem"]').count();

      // Re-open & upload Sculta highrise-a.glb -> 场景模型 + 网格模型(Mesh) + PBR materials
      const importPopup2 = await openModelSubCategory(page, "导入模型");
      await importPopup2.locator("button.add-mold").first().click();
      await expect(dialog).toBeVisible();
      const fileInput = dialog.locator('input[type="file"]').first();
      await fileInput.setInputFiles(SAMPLE_GLB);
      const submitBtn = dialog.getByRole("button", { name: /^导入$/ });
      await expect(submitBtn).toBeEnabled({ timeout: 20_000 });
      await submitBtn.click();
      await expect(dialog).toHaveCount(0, { timeout: 20_000 });
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 6);

      const treeAfterImport = await expandAll3DTree(page);
      const countAfterImport = await treeAfterImport.locator('[role="treeitem"]').count();
      expect(countAfterImport).toBeGreaterThan(countBeforeImport);

      // Select imported 场景模型: verify collapsed 空间位置检测, single 联动字段绑定 + 由名称控制
      await select3DTreeNode(page, /highrise-a/);
      await expect(panel).toContainText("场景模型");
      await expect(panel).toContainText("空间位置检测");
      await selectRightPanelTab(page, "数据");
      await expect(panel).toContainText("由名称控制");
      await expect(panel).toContainText("联动字段绑定");
      await expect(panel.getByText("数据关联")).toHaveCount(0);
      await selectRightPanelTab(page, "样式");

      // Right-click 模型层 -> 新建模型组
      const modelsFolderRow = treeAfterImport
        .locator('[role="treeitem"]')
        .filter({ hasText: /^模型层$/ })
        .first();
      await modelsFolderRow.click({ button: "right" });
      const newGroupItem = page.getByRole("menuitem", { name: "新建模型组" });
      await expect(newGroupItem).toBeVisible();
      await newGroupItem.click();
      await waitForAnimationFrames(page, 4);
      const treeAfterGroup = await expandAll3DTree(page);
      await expect(treeAfterGroup).toContainText("模型组");

      // ── 3. 形状: double-click 正方体, drag 球体, 多边形平面 draw bar cancel zero-residue + commit ──
      await doubleClickMoldCard(page, "形状", "正方体");
      await closeCatalogPopup(page);
      const treeAfterBox = await expandAll3DTree(page);
      await expect(treeAfterBox).toContainText("正方体");

      await dragMoldCardToCanvas(page, "形状", "球体", 0.42, 0.52);
      await closeCatalogPopup(page);
      const treeAfterSphere = await expandAll3DTree(page);
      await expect(treeAfterSphere).toContainText("球体");

      // 多边形平面 draw bar cancel -> zero residual node
      const countBeforePoly = await treeAfterSphere.locator('[role="treeitem"]').count();
      await doubleClickMoldCard(page, "形状", "多边形平面");
      await closeCatalogPopup(page);
      const cancelDrawBtn = page.getByRole("button", { name: /^取消$/ }).first();
      await expect(cancelDrawBtn).toBeVisible();
      await cancelDrawBtn.click();
      await waitForAnimationFrames(page, 4);
      const treeAfterPolyCancel = await expandAll3DTree(page);
      expect(await treeAfterPolyCancel.locator('[role="treeitem"]').count()).toBe(countBeforePoly);

      // ── 4. 库模型: double-click + drag + 模型路径 (<2 pts alert, cancel zero-residue, commit, zero material leak) ──
      const matCountBeforeLib = await readMaterialTabCount(page);
      await doubleClickMoldCard(page, "建筑物", "高层建筑");
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 5);
      const treeAfterLib = await expandAll3DTree(page);
      await expect(treeAfterLib).toContainText(/高层建筑\s*\[1\]/);

      // Drag 别墅A onto canvas
      await dragMoldCardToCanvas(page, "建筑物", "别墅A", 0.62, 0.56);
      await closeCatalogPopup(page);
      const treeAfterVilla = await expandAll3DTree(page);
      await expect(treeAfterVilla).toContainText(/别墅A\s*\[1\]/);

      // Select 高层建筑 manager -> 路径 draw bar (`ToggleGroupItem` has role="radio")
      await select3DTreeNode(page, /高层建筑\s*\[1\]/);
      const pathBtn = page.getByRole("radio", { name: "沿路径放置库模型" }).first();
      await expect(pathBtn).toBeVisible();
      await pathBtn.click();
      await waitForAnimationFrames(page, 3);

      // Click 完成 with < 2 points -> toast 至少需要2个点 & stays open
      const finishPathBtn = page.getByRole("button", { name: /^完成$/ }).first();
      await expect(finishPathBtn).toBeVisible();
      await finishPathBtn.click();
      await expect(page.getByText("至少需要2个点")).toBeVisible();

      // Click 取消 -> zero residual 模型路径
      await page.getByRole("button", { name: /^取消$/ }).first().click();
      await waitForAnimationFrames(page, 3);
      const treeAfterPathCancel = await expandAll3DTree(page);
      await expect(treeAfterPathCancel.getByText(/模型路径/)).toHaveCount(0);

      // Enter 路径 again, click 2 points on canvas, click 完成 -> [N] includes path child
      await select3DTreeNode(page, /高层建筑\s*\[1\]/);
      await page.getByRole("radio", { name: "沿路径放置库模型" }).first().click();
      await waitForAnimationFrames(page, 2);
      await clickCanvasPoint(page, 0.45, 0.58);
      await clickCanvasPoint(page, 0.58, 0.58);
      await page.getByRole("button", { name: /^完成$/ }).first().click();
      await waitForAnimationFrames(page, 5);
      const treeAfterPathCommit = await expandAll3DTree(page);
      await expect(treeAfterPathCommit).toContainText("模型路径");
      // Library materials must NOT leak into 材质 tab
      expect(await readMaterialTabCount(page)).toBe(matCountBeforeLib);

      // ── 5. 植被笔刷: top-level 植被 container, [0] zero phantom, string draft input, paint, zero flicker, atomic Undo ──
      await doubleClickMoldCard(page, "植被", "鸟瞰松");
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 5);

      const treeAfterPine = await expandAll3DTree(page);
      await expect(treeAfterPine).toContainText("植被");
      await expect(treeAfterPine).toContainText(/鸟瞰松\s*\[0\]/);

      // Verify 差异化 defaults ON in right inspector
      await select3DTreeNode(page, /鸟瞰松\s*\[0\]/);
      await expect(panel).toContainText("植被笔刷");
      const diffSection = await expandInspectorSection(panel, /^差异化$/);
      const diffSwitch = diffSection.getByRole("switch").first();
      await expect(diffSwitch).toHaveAttribute("data-state", "checked");

      // Switch to 笔刷 mode & test string-draft input (clear -> "25", NO "025")
      await page.getByRole("radio", { name: "植被笔刷模式" }).first().click();
      await waitForAnimationFrames(page, 2);
      const radiusInput = page.locator('input[aria-label="笔刷半径"]').first();
      await expect(radiusInput).toBeVisible();
      await radiusInput.click();
      await radiusInput.fill("");
      await expect(radiusInput).toHaveValue("");
      await radiusInput.type("25");
      await expect(radiusInput).toHaveValue("25");
      await radiusInput.press("Enter");
      await waitForAnimationFrames(page, 2);

      // Paint trees in 添加 mode & verify canvas mutates with ZERO canvas DOM remount
      await page.getByRole("radio", { name: "植被添加模式" }).first().click();
      await waitForAnimationFrames(page, 2);
      const beforePlantPng = await captureCanvasPng(page);
      await clickCanvasPoint(page, 0.48, 0.48);
      await clickCanvasPoint(page, 0.54, 0.50);
      await waitForAnimationFrames(page, 8);
      const afterPlantPng = await captureCanvasPng(page);
      assertCanvasMutated(beforePlantPng, afterPlantPng, 0.001);
      await expect(await expandAll3DTree(page)).toContainText(/鸟瞰松\s*\[2\]/);

      // Drag 鸟瞰树 onto canvas -> joins SAME single top-level 植被 container with [1] tree
      await dragMoldCardToCanvas(page, "植被", "鸟瞰树", 0.38, 0.50);
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 6);
      const treeAfterSecondVeg = await expandAll3DTree(page);
      expect(
        await treeAfterSecondVeg.locator('[role="treeitem"]').filter({ hasText: /^植被$/ }).count(),
      ).toBe(1);
      await expect(treeAfterSecondVeg).toContainText(/鸟瞰树\s*\[1\]/);
      // Vegetation materials must NOT leak into 材质 tab
      expect(await readMaterialTabCount(page)).toBe(matCountBeforeLib);

      // Confirm zero canvas DOM remount throughout entire session
      const sameCanvas = await page.evaluate(
        () =>
          document.querySelector("canvas") ===
          (window as unknown as Record<string, unknown>).__dtModelCanvasRef,
      );
      expect(sameCanvas).toBe(true);

      await page.screenshot({ path: path.join(SHOT_DIR, "05_editor_3d_all_models.png") });

      // Atomic Undo/Redo test (1 press undoes 鸟瞰树 drag-add cleanly, redo restores it)
      const modKey = process.platform === "darwin" ? "Meta" : "Control";
      await page.keyboard.press(`${modKey}+z`);
      await waitForAnimationFrames(page, 5);
      await expect(await expandAll3DTree(page)).not.toContainText(/鸟瞰树\s*\[1\]/);
      await page.keyboard.press(`${modKey}+Shift+z`);
      await waitForAnimationFrames(page, 5);
      await expect(await expandAll3DTree(page)).toContainText(/鸟瞰树\s*\[1\]/);

      // ── 6. Save & Reload lossless FlatBuffers persistence ──
      await saveProjectViaMenu(page);
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      await waitForCanvasReady(page);
      const treeAfterReload = await expandAll3DTree(page);
      await expect(treeAfterReload).toContainText("模型层");
      await expect(treeAfterReload).toContainText("植被");
      await expect(treeAfterReload).toContainText(/鸟瞰松\s*\[2\]/);
      await expect(treeAfterReload).toContainText(/鸟瞰树\s*\[1\]/);
      await expect(treeAfterReload).toContainText("模型路径");
      await assertCanvasNonBlank(page);
      await page.screenshot({ path: path.join(SHOT_DIR, "06_after_reload.png") });

      // ── 7. Publish (/publish/) WebGPU verification ──
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        await opened.page.screenshot({ path: path.join(SHOT_DIR, "07_publish_webgpu.png") });
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }

      // ── 8. WebGL2 fallback (?renderer=webgl2) verification ──
      const gl2Page = await context.newPage();
      const gl2ErrorGate = attachErrorGate(gl2Page);
      try {
        await forceWebGl2Fallback(gl2Page);
        const editorGl2Url = `/editor/${proj.id}?renderer=webgl2`;
        await gl2Page.goto(editorGl2Url, { waitUntil: "domcontentloaded" });
        await waitForCanvasReady(gl2Page);
        await assertCanvasNonBlank(gl2Page);
        await gl2Page.screenshot({ path: path.join(SHOT_DIR, "08_webgl2_fallback.png") });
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
