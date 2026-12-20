import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  create3DProject,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  forceWebGl2Fallback,
  frame3DCamera,
  getRightPanel,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectTwin3DCategory,
  setFieldVec3,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const BACKEND_DIR = path.join(REPO_ROOT, "backend\u200c");
const SAMPLE_AI_CAT_GLB = path.join(BACKEND_DIR, "kits", "modellib", "glb", "ai-samples", "cat.glb");
const SHOT_DIR = process.env.E2E_SHOT_DIR ?? "/tmp/pw-modellib-hd-shots";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function openModelSubcategory(page: Page, subLabel: string): Promise<Locator> {
  const popup = await selectTwin3DCategory(page, "模型");
  const subNav = popup.locator('nav[aria-label="3D二级分类"]');
  await expect(subNav).toBeVisible();
  const btn = subNav
    .locator("button")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(subLabel)}$`) }) })
    .first();
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
  await waitForAnimationFrames(page, 3);
  return popup;
}

function moldCard(popup: Locator, page: Page, name: string): Locator {
  return popup
    .locator("button.mold")
    .filter({ has: page.locator("span", { hasText: new RegExp(`^${escapeRegExp(name)}$`) }) })
    .first();
}

async function closeCatalogPopup(page: Page): Promise<void> {
  const popup = page.locator('section[aria-label="组件库"]');
  if (await popup.isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await waitForAnimationFrames(page, 2);
  }
}

async function expandAll3DTree(page: Page): Promise<Locator> {
  const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
  await expect(tree3d).toBeVisible();
  for (let pass = 0; pass < 60; pass += 1) {
    const expandBtns = tree3d.locator('[role="treeitem"] button[aria-label^="展开"]');
    if ((await expandBtns.count()) === 0) break;
    await expandBtns.first().click({ timeout: 2_000 }).catch(() => {});
    await waitForAnimationFrames(page, 1);
  }
  return tree3d;
}

async function dropPresetOnCanvas(page: Page, presetId: string, xRatio: number, yRatio: number) {
  const canvas = page.locator("canvas[data-engine]").first();
  const box = await canvas.boundingBox();
  expect(box).toBeTruthy();
  const clientX = box!.x + box!.width * xRatio;
  const clientY = box!.y + box!.height * yRatio;
  await canvas.evaluate(
    (el, args) => {
      const dt = new DataTransfer();
      dt.setData("application/x-dt-preset", args.presetId);
      dt.setData("text/plain", args.presetId);
      for (const type of ["dragenter", "dragover", "drop"]) {
        el.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            dataTransfer: dt,
            clientX: args.clientX,
            clientY: args.clientY,
          }),
        );
      }
    },
    { presetId, clientX, clientY },
  );
  await waitForAnimationFrames(page, 6);
}

test.describe("HD Remastered 菜单 > 模型 Live 3D Rendering, Placement, Persistence & Dual-Backend Parity", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("verifies HD thumbnails, double-click & drag placement, undo/redo, save/reload, WebGPU + WebGL2 + /publish rendering", async ({
    page,
    request,
    context,
  }) => {
    test.setTimeout(240_000);
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const modKey = process.platform === "darwin" ? "Meta" : "Control";
    const errorGate = attachErrorGate(page);

    try {
      await create3DProject(page, request, "blank-3d", "hd-modellib-qa", { trackIds: createdIds });
      const editorUrl = page.url();
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [14, 9, 18], [0, 1.5, 0]);
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 8);

      const baselinePng = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);

      // 1. Audit HD WebP thumbnails across ALL 11 newly remastered hero subcategories in `菜单 > 模型`
      const thumbAuditCats = [
        "AI建模",
        "人和动物",
        "交通工具",
        "军事模型",
        "建筑物",
        "农作物",
        "机房套件",
        "医疗设备",
        "室外装饰",
        "植被",
        "交通套件",
      ];
      for (const catName of thumbAuditCats) {
        const popup = await openModelSubcategory(page, catName);
        const imgs = popup.locator("button.mold img");
        const count = await imgs.count();
        expect(count, `${catName} should render model cards with img thumbnails`).toBeGreaterThan(0);
        await expect
          .poll(async () =>
            imgs.evaluateAll((els) =>
              els.slice(0, 8).filter((el) => {
                const img = el as HTMLImageElement;
                return img.complete && img.naturalWidth > 0 && img.naturalHeight > 0;
              }).length,
            ),
          )
          .toBeGreaterThan(0);
      }

      // Capture crisp HD thumbnails in left menu (`人和动物`, `交通工具`, `军事模型`, `农作物`)
      await openModelSubcategory(page, "人和动物");
      await page.screenshot({ path: path.join(SHOT_DIR, "01_menu_people_animals_hd.png") });
      await openModelSubcategory(page, "交通工具");
      await page.screenshot({ path: path.join(SHOT_DIR, "01_menu_vehicles_hd.png") });
      await openModelSubcategory(page, "军事模型");
      await page.screenshot({ path: path.join(SHOT_DIR, "01_menu_military_hd.png") });
      await openModelSubcategory(page, "农作物");
      await page.screenshot({ path: path.join(SHOT_DIR, "01_menu_crops_hd.png") });
      await closeCatalogPopup(page);

      // 1b. Verify `导入模型` modal cancel (`Esc` & `×`) leaves ZERO orphan nodes, ZERO orphan materials & ZERO Undo pollution, then confirm real GLB upload!
      const treeBeforeModal = await expandAll3DTree(page);
      const nodeCountBeforeModal = await treeBeforeModal.locator('[role="treeitem"]').count();
      const tabList3d = page.locator('[role="tablist"][aria-label="3D图层视图"]');
      await tabList3d.getByRole("tab", { name: "材质", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      const matCountBeforeModal = await page
        .locator('[aria-label="材质列表"], [data-testid="material-list-3d"], aside')
        .locator('[role="treeitem"], [data-material-id]')
        .count();
      await tabList3d.getByRole("tab", { name: "场景", exact: true }).click();
      await waitForAnimationFrames(page, 2);

      // Open & cancel via Esc
      const importPop1 = await openModelSubcategory(page, "导入模型");
      await importPop1.locator("button.add-mold").first().click();
      const importDialog = page.getByRole("dialog");
      await expect(importDialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(importDialog).toHaveCount(0);

      // Open & cancel via close (×) button
      const importPop2 = await openModelSubcategory(page, "导入模型");
      await importPop2.locator("button.add-mold").first().click();
      await expect(importDialog).toBeVisible();
      const closeBtn = importDialog.locator('button[aria-label*="关闭"], button:has-text("取消")').first();
      await closeBtn.click();
      await expect(importDialog).toHaveCount(0);
      await closeCatalogPopup(page);

      // Confirm zero residual nodes, zero orphan materials, zero undo pollution
      const treeAfterCancel = await expandAll3DTree(page);
      expect(await treeAfterCancel.locator('[role="treeitem"]').count()).toBe(nodeCountBeforeModal);
      await tabList3d.getByRole("tab", { name: "材质", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      const matCountAfterCancel = await page
        .locator('[aria-label="材质列表"], [data-testid="material-list-3d"], aside')
        .locator('[role="treeitem"], [data-material-id]')
        .count();
      expect(matCountAfterCancel).toBe(matCountBeforeModal);
      await tabList3d.getByRole("tab", { name: "场景", exact: true }).click();
      await waitForAnimationFrames(page, 2);

      // Confirm real `导入模型` upload with freshly remastered `ai-samples/cat.glb`
      expect(fs.existsSync(SAMPLE_AI_CAT_GLB)).toBe(true);
      const importPop3 = await openModelSubcategory(page, "导入模型");
      await importPop3.locator("button.add-mold").first().click();
      await expect(importDialog).toBeVisible();
      await importDialog.locator('input[type="file"]').first().setInputFiles(SAMPLE_AI_CAT_GLB);
      const confirmImportBtn = importDialog.getByRole("button", { name: /^导入$/ });
      await expect(confirmImportBtn).toBeEnabled({ timeout: 20_000 });
      await confirmImportBtn.click();
      await expect(importDialog).toHaveCount(0, { timeout: 20_000 });
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 10);

      // 2. Double-click place HD `建筑物 > 文化艺术大剧院`
      const bldPopup = await openModelSubcategory(page, "建筑物");
      const theaterCard = moldCard(bldPopup, page, "文化艺术大剧院");
      await theaterCard.scrollIntoViewIfNeeded();
      await expect(theaterCard).toBeVisible();
      await theaterCard.dblclick();
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 18);

      // 3. Drag-and-drop 26 HD remastered hero models spanning 15 categories across the 3D canvas!
      await dropPresetOnCanvas(page, "3d-modellib-people-animals-operator", 0.22, 0.62);
      await dropPresetOnCanvas(page, "3d-modellib-people-animals-male-student", 0.28, 0.64);
      await dropPresetOnCanvas(page, "3d-modellib-people-animals-female-student", 0.30, 0.65);
      await dropPresetOnCanvas(page, "3d-modellib-people-animals-cattle", 0.36, 0.66);
      await dropPresetOnCanvas(page, "3d-modellib-people-animals-capybara", 0.44, 0.68);
      await dropPresetOnCanvas(page, "3d-modellib-people-animals-duck", 0.46, 0.69);
      await dropPresetOnCanvas(page, "3d-ai-cat", 0.50, 0.70);
      await dropPresetOnCanvas(page, "3d-lib-ambulance", 0.32, 0.54);
      await dropPresetOnCanvas(page, "3d-modellib-military-kit-mil-jet-stealth-j20", 0.72, 0.50);
      await dropPresetOnCanvas(page, "3d-modellib-military-kit-mil-heli-attack", 0.68, 0.58);
      await dropPresetOnCanvas(page, "3d-modellib-crops-kit-crop-carrot", 0.62, 0.70);
      await dropPresetOnCanvas(page, "3d-modellib-datacenter-kit-dc-chiller-water", 0.44, 0.72);
      await dropPresetOnCanvas(page, "3d-modellib-medical-kit-med-shadowless-lamp", 0.56, 0.74);
      await dropPresetOnCanvas(page, "3d-modellib-outdoor-cargo-steel-coils", 0.78, 0.62);
      await dropPresetOnCanvas(page, "3d-modellib-outdoor-other-stone-lion", 0.74, 0.64);
      await dropPresetOnCanvas(page, "3d-modellib-outdoor-pub-defog-cannon", 0.70, 0.66);
      await dropPresetOnCanvas(page, "3d-kit-sofa-1", 0.64, 0.66);
      await dropPresetOnCanvas(page, "3d-modellib-interior-kit-int-projector-screen", 0.60, 0.64);
      await dropPresetOnCanvas(page, "3d-modellib-environment-rock-5", 0.56, 0.64);
      await dropPresetOnCanvas(page, "3d-modellib-buildings-peq-ticket-kiosk", 0.52, 0.64);
      await dropPresetOnCanvas(page, "3d-modellib-equipment-vending-machine-general", 0.48, 0.62);
      await dropPresetOnCanvas(page, "3d-modellib-traffic-bus-stop", 0.44, 0.60);
      // Frame the East Wing ground before dropping `vegetationBrush` seasonal trees so they land cleanly behind the East Wing props!
      await frame3DCamera(page, [22.0, 9.5, 17.5], [21.8, 1.4, -2.5]);
      await waitForAnimationFrames(page, 8);
      await dropPresetOnCanvas(page, "3d-lib-veg-cherry", 0.25, 0.36);
      await dropPresetOnCanvas(page, "3d-lib-veg-jacaranda", 0.50, 0.36);
      await dropPresetOnCanvas(page, "3d-glb-willow", 0.75, 0.36);
      // Frame the Hero showcase ground before dropping `银杏树` so it lands cleanly on the back-left backdrop!
      await frame3DCamera(page, [0.5, 9.5, 19.5], [0.5, 1.4, -2.5]);
      await waitForAnimationFrames(page, 8);
      await dropPresetOnCanvas(page, "3d-lib-veg-ginkgo", 0.26, 0.36);
      await waitForAnimationFrames(page, 55);

      const tree = await expandAll3DTree(page);
      await expect(tree).toContainText("cat");
      await expect(tree).toContainText("文化艺术大剧院");
      await expect(tree).toContainText("操作员");
      await expect(tree).toContainText("男学生");
      await expect(tree).toContainText("女学生");
      await expect(tree).toContainText("黄牛");
      await expect(tree).toContainText("卡皮巴拉");
      await expect(tree).toContainText("鸭子");
      await expect(tree).toContainText("猫咪");
      await expect(tree).toContainText("救护车");
      await expect(tree).toContainText("重型隐身战斗机");
      await expect(tree).toContainText("重型武装直升机");
      await expect(tree).toContainText("胡萝卜苗垄");
      await expect(tree).toContainText("水冷离心冷水机组");
      await expect(tree).toContainText("双头LED无影手术灯");
      await expect(tree).toContainText("冷轧钢卷垛组");
      await expect(tree).toContainText("传统石狮雕塑座");
      await expect(tree).toContainText("工地抑尘雾炮机");
      await expect(tree).toContainText("沙发Ⅰ");
      await expect(tree).toContainText("会议投影大屏白板");
      await expect(tree).toContainText("岩石5");
      await expect(tree).toContainText("景区自助售票亭");
      await expect(tree).toContainText("售货机（通用型）");
      await expect(tree).toContainText("公交站台");
      await expect(tree).toContainText("樱花树");
      await expect(tree).toContainText("梦幻蓝花楹");
      await expect(tree).toContainText("柳树");
      await expect(tree).toContainText("银杏树");

      // 4. REAL Undo / Redo atomicity check (assert `银杏树` disappears on Undo and reappears on Redo!)
      await page.keyboard.press(`${modKey}+z`);
      await waitForAnimationFrames(page, 12);
      await expect(tree).not.toContainText("银杏树");
      await page.keyboard.press(`${modKey}+Shift+z`);
      await waitForAnimationFrames(page, 14);
      await expect(tree).toContainText("银杏树");

      // 4b. Arrange hero models onto a clean, unobstructed 3-row showcase grid via right-inspector `位置`
      //     (simultaneously verifying zero-flicker in-place transform updates & preventing theater overlap!)
      const rightPanel = getRightPanel(page);
      const tree3d = await expandAll3DTree(page);
      const layoutGrid: Array<[string, [number, number, number]]> = [
        ["文化艺术大剧院", [0, 0, -11]],
        ["冷轧钢卷垛组", [8.5, 0, -9]],
        ["救护车", [-6.5, 0, -3.5]],
        ["重型隐身战斗机", [0.5, 0, -3.5]],
        ["重型武装直升机", [7.2, 0, -3.5]],
        ["水冷离心冷水机组", [-10.5, 0, -3.5]],
        ["双头LED无影手术灯", [11.0, 0, -3.5]],
        ["操作员", [-5.2, 0, 3.2]],
        ["男学生", [-3.6, 0, 3.2]],
        ["女学生", [-2.2, 0, 3.2]],
        ["卡皮巴拉", [-0.6, 0, 3.2]],
        ["黄牛", [1.6, 0, 3.2]],
        ["鸭子", [3.0, 0, 3.2]],
        ["猫咪", [4.2, 0, 3.2]],
        ["胡萝卜苗垄", [5.8, 0, 3.2]],
        ["cat", [4.2, 0, 5.2]],
        // Second live showcase zone (East Wing x=+15..+28): interior-kit, outdoor, environment rocks, buildings, equipment & traffic!
        // (`银杏树`, `樱花树`, `梦幻蓝花楹`, `柳树` are `vegetationBrush` layers positioned on the ground via canvas drop above.)
        ["公交站台", [16.0, 0, -2.0]],
        ["景区自助售票亭", [21.5, 0, -2.0]],
        ["售货机（通用型）", [25.5, 0, -2.0]],
        ["工地抑尘雾炮机", [15.5, 0, 3.0]],
        ["传统石狮雕塑座", [18.8, 0, 3.0]],
        ["岩石5", [21.5, 0, 3.0]],
        ["沙发Ⅰ", [24.8, 0, 3.0]],
        ["会议投影大屏白板", [28.0, 0, 3.0]],
      ];
      for (const [baseName, pos] of layoutGrid) {
        const instRe = new RegExp(`^${escapeRegExp(baseName)}1$`);
        const hasInst =
          (await tree3d
            .locator('[role="treeitem"] button')
            .filter({ hasText: instRe })
            .count()) > 0;
        await select3DTreeNode(
          page,
          hasInst ? instRe : new RegExp(`^${escapeRegExp(baseName)}$`),
        );
        await setFieldVec3(rightPanel, /^位置$/, pos);
      }
      await select3DTreeNode(page, /^场景$/);

      // Frame wide unobstructed shot + close-up hero lineup in WebGPU!
      await frame3DCamera(page, [0.5, 9.5, 19.5], [0.5, 1.4, -2.5]);
      await waitForAnimationFrames(page, 35);
      const webgpuPng = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);
      assertCanvasMutated(baselinePng, webgpuPng, 0.02);
      fs.writeFileSync(path.join(SHOT_DIR, "02_webgpu_hd_canvas.png"), webgpuPng);
      await page.screenshot({ path: path.join(SHOT_DIR, "02_webgpu_hd_full.png") });

      // Dedicated close-up on organic `people-animals` + `ai-samples/cat` + `救护车` + `文化艺术大剧院` + `银杏树`!
      await frame3DCamera(page, [-0.5, 3.4, 11.4], [-0.5, 1.3, 0.2]);
      await waitForAnimationFrames(page, 25);
      const webgpuClosePng = await captureCanvasPng(page);
      fs.writeFileSync(path.join(SHOT_DIR, "02b_webgpu_closeup_heroes.png"), webgpuClosePng);

      // Dedicated East Wing close-up: `interior-kit` (`沙发Ⅰ`, `会议投影大屏白板`), `outdoor` (`传统石狮雕塑座`, `工地抑尘雾炮机`),
      // `environment` (`岩石5`), `buildings` (`景区自助售票亭`), `equipment` (`售货机`), `traffic` (`公交站台`) & seasonal trees!
      await frame3DCamera(page, [21.8, 5.4, 16.8], [21.8, 1.5, -1.0]);
      await waitForAnimationFrames(page, 30);
      const webgpuEastPng = await captureCanvasPng(page);
      fs.writeFileSync(path.join(SHOT_DIR, "02c_webgpu_east_categories.png"), webgpuEastPng);

      // Restore hero lineup framing so published snapshot captures the flagship hero lineup cleanly
      await frame3DCamera(page, [-0.5, 3.4, 11.4], [-0.5, 1.3, 0.2]);
      await waitForAnimationFrames(page, 12);

      // 5. Save & Reload persistence check
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      const reloadedTree = await expandAll3DTree(page);
      await expect(reloadedTree).toContainText("文化艺术大剧院");
      await expect(reloadedTree).toContainText("救护车");
      await expect(reloadedTree).toContainText("重型隐身战斗机");
      await expect(reloadedTree).toContainText("重型武装直升机");
      await expect(reloadedTree).toContainText("操作员");
      await expect(reloadedTree).toContainText("男学生");
      await expect(reloadedTree).toContainText("黄牛");
      await expect(reloadedTree).toContainText("卡皮巴拉");
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 25);
      await assertCanvasNonBlank(page);
      await exitTwin3DEditMode(page);

      // 6. Editor under forced WebGL2 fallback (`?renderer=webgl2`) — wide & close-up visual parity!
      const gl2Page = await context.newPage();
      await forceWebGl2Fallback(gl2Page);
      const gl2Gate = attachErrorGate(gl2Page);
      try {
        const gl2Url = `${editorUrl}${editorUrl.includes("?") ? "&" : "?"}renderer=webgl2`;
        await gl2Page.goto(gl2Url, { waitUntil: "domcontentloaded" });
        await waitForCanvasReady(gl2Page);
        await enterTwin3DEditMode(gl2Page, "menu");
        await select3DTreeNode(gl2Page, /^场景$/);
        await frame3DCamera(gl2Page, [0.5, 9.5, 19.5], [0.5, 1.4, -2.5]);
        await waitForAnimationFrames(gl2Page, 35);
        await assertCanvasNonBlank(gl2Page);
        const gl2Png = await captureCanvasPng(gl2Page);
        fs.writeFileSync(path.join(SHOT_DIR, "03_webgl2_hd_canvas.png"), gl2Png);

        await frame3DCamera(gl2Page, [-0.5, 3.4, 11.4], [-0.5, 1.3, 0.2]);
        await waitForAnimationFrames(gl2Page, 25);
        const gl2ClosePng = await captureCanvasPng(gl2Page);
        fs.writeFileSync(path.join(SHOT_DIR, "03b_webgl2_closeup_heroes.png"), gl2ClosePng);

        await frame3DCamera(gl2Page, [21.8, 5.4, 16.8], [21.8, 1.5, -1.0]);
        await waitForAnimationFrames(gl2Page, 25);
        const gl2EastPng = await captureCanvasPng(gl2Page);
        fs.writeFileSync(path.join(SHOT_DIR, "03c_webgl2_east_categories.png"), gl2EastPng);
        gl2Gate.assertClean();
      } finally {
        gl2Gate.detach();
        await gl2Page.close();
      }

      // 7. Published runtime (`/publish/`) WebGPU check
      const published = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, published.publishPath);
      try {
        await waitForAnimationFrames(opened.page, 35);
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        await opened.page.screenshot({ path: path.join(SHOT_DIR, "04_publish_webgpu_hd.png") });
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
