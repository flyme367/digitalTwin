import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  assertCanvasAnimating,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  create3DProject,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  forceWebGl2Fallback,
  frame3DCamera,
  getRightPanel,
  insertTwin3DPreset,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectTwin3DCategory,
  setFieldNumber,
  setFieldVec3,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const SHOT_DIR = process.env.E2E_SHOT_DIR ?? "/tmp/pw-vehicle-person-path-shots";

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

async function selectExact3DTreeNode(page: Page, exactName: string): Promise<Locator> {
  const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
  await expect(tree3d).toBeVisible();
  const exactRe = new RegExp(`^${escapeRegExp(exactName)}$`);
  const row = tree3d
    .locator('[role="treeitem"]')
    .filter({ has: page.locator("button").filter({ hasText: exactRe }) })
    .first();
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeVisible();
  const selectBtn = row
    .locator(
      'button:not([aria-label^="展开"]):not([aria-label^="收起"]):not([aria-label^="隐藏"]):not([aria-label^="显示"]):not([aria-label^="锁定"]):not([aria-label^="解锁"]):not([aria-label^="删除"])',
    )
    .first();
  await selectBtn.click();
  await waitForAnimationFrames(page, 3);
  return row;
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
  await waitForAnimationFrames(page, 8);
}

test.describe("交通工具 & 人物 × 特效 > 路径动画 Live Chrome E2E Acceptance", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("verifies cancel zero-residue, manager resolution, atomic undo/redo, walk-animation blending, save/reload, preview, WebGPU+WebGL2 & /publish", async ({
    page,
    request,
    context,
  }) => {
    test.setTimeout(240_000);
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const modKey = process.platform === "darwin" ? "Meta" : "Control";
    const errorGate = attachErrorGate(page);

    try {
      await create3DProject(page, request, "blank-3d", "veh-person-path-qa", {
        trackIds: createdIds,
      });
      const editorUrl = page.url();
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0, 8.5, 16.5], [0, 1.0, 0]);
      await waitForAnimationFrames(page, 8);
      await assertCanvasNonBlank(page);

      // 1. Place remastered vehicles (`黑色轿车` via menu double-click, `救护车` via drop)
      //    and remastered humans (`操作员` via menu double-click, `西装男` via drop)
      const vehPopup = await openModelSubcategory(page, "交通工具");
      const sedanCard = moldCard(vehPopup, page, "黑色轿车");
      await sedanCard.scrollIntoViewIfNeeded();
      await expect(sedanCard).toBeVisible();
      await sedanCard.dblclick();
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 12);

      const peoplePopup = await openModelSubcategory(page, "人和动物");
      const opCard = moldCard(peoplePopup, page, "操作员");
      await opCard.scrollIntoViewIfNeeded();
      await expect(opCard).toBeVisible();
      await opCard.dblclick();
      await closeCatalogPopup(page);
      await waitForAnimationFrames(page, 12);

      await dropPresetOnCanvas(page, "3d-lib-ambulance", 0.72, 0.45);
      await dropPresetOnCanvas(page, "3d-modellib-people-animals-suit-man", 0.28, 0.68);
      await waitForAnimationFrames(page, 25);

      const panel = getRightPanel(page);
      const tree = await expandAll3DTree(page);
      await expect(tree).toContainText("黑色轿车1");
      await expect(tree).toContainText("救护车1");
      await expect(tree).toContainText("操作员1");
      await expect(tree).toContainText("西装男1");

      // Arrange models on distinct lanes so they never overlap
      await select3DTreeNode(page, /^黑色轿车1$/);
      await setFieldVec3(panel, /^位置$/, [-6, 0, -2.5]);
      await select3DTreeNode(page, /^救护车1$/);
      await setFieldVec3(panel, /^位置$/, [6.5, 0, -5.5]);
      await select3DTreeNode(page, /^操作员1$/);
      await setFieldVec3(panel, /^位置$/, [-5.5, 0, 2.8]);
      await select3DTreeNode(page, /^西装男1$/);
      await setFieldVec3(panel, /^位置$/, [5.0, 0, 4.0]);
      await waitForAnimationFrames(page, 10);

      // Cancel via `取消` button AFTER mid-draft right-inspector `添加路径点` -> zero residual nodes AND zero Undo pollution!
      await select3DTreeNode(page, /^黑色轿车\s*\[\d+\]$/);
      await insertTwin3DPreset(page, "动效", "路径动画");
      const editBar = page.locator('[data-testid="twin-fx-viewport-toolbar"][data-fx-path-editing="true"]');
      await expect(editBar).toBeVisible();
      await clickCanvasPoint(page, 0.35, 0.48, "left");
      await waitForAnimationFrames(page, 3);
      // Click right-inspector `添加路径点` mid-draft (previously polluted Undo stack & desynced waypoints!)
      const addWpBtn = panel.getByRole("button", { name: "添加路径点", exact: true });
      await addWpBtn.scrollIntoViewIfNeeded();
      await addWpBtn.click();
      await waitForAnimationFrames(page, 3);
      await page.getByTestId("fx-path-edit-cancel").click();
      await expect(editBar).toBeHidden();
      await waitForAnimationFrames(page, 4);
      const treeAfterCancel1 = await expandAll3DTree(page);
      await expect(treeAfterCancel1).not.toContainText("路径动画");
      // Undo + Redo after cancel must NOT resurrect the cancelled draft `路径动画`!
      await page.keyboard.press(`${modKey}+z`);
      await waitForAnimationFrames(page, 4);
      await expect(treeAfterCancel1).not.toContainText("路径动画");
      await page.keyboard.press(`${modKey}+Shift+z`);
      await waitForAnimationFrames(page, 4);
      await expect(treeAfterCancel1).not.toContainText("路径动画");

      // Cancel via Esc on human `操作员1`
      await select3DTreeNode(page, /^操作员1$/);
      await insertTwin3DPreset(page, "动效", "路径动画");
      await expect(editBar).toBeVisible();
      await clickCanvasPoint(page, 0.42, 0.65, "left");
      await waitForAnimationFrames(page, 3);
      await page.keyboard.press("Escape");
      await expect(editBar).toBeHidden();
      await waitForAnimationFrames(page, 4);
      const treeAfterCancel2 = await expandAll3DTree(page);
      await expect(treeAfterCancel2).not.toContainText("路径动画");

      // 3. Author Vehicle Path Animation from manager selection (`黑色轿车 [1]`), verify atomic Undo/Redo
      await select3DTreeNode(page, /^黑色轿车\s*\[\d+\]$/);
      await insertTwin3DPreset(page, "动效", "路径动画");
      await expect(editBar).toBeVisible();
      await clickCanvasPoint(page, 0.24, 0.46, "left");
      await waitForAnimationFrames(page, 3);
      await clickCanvasPoint(page, 0.50, 0.44, "left");
      await waitForAnimationFrames(page, 3);
      await clickCanvasPoint(page, 0.78, 0.46, "left");
      await waitForAnimationFrames(page, 3);
      await page.getByTestId("fx-path-edit-finish").click();
      await expect(editBar).toBeHidden();
      await waitForAnimationFrames(page, 6);

      const treeAfterCarPath = await expandAll3DTree(page);
      await expect(treeAfterCarPath).toContainText("路径动画1");

      // Single-step atomic Undo removes `路径动画1` + all waypoints; Redo restores cleanly!
      await page.keyboard.press(`${modKey}+z`);
      await waitForAnimationFrames(page, 8);
      await expect(treeAfterCarPath).not.toContainText("路径动画1");
      await page.keyboard.press(`${modKey}+Shift+z`);
      await waitForAnimationFrames(page, 10);
      await expandAll3DTree(page);
      await expect(treeAfterCarPath).toContainText("路径动画1");

      // Configure visible ribbon (`平面`) trail + speed on vehicle path animation
      await selectExact3DTreeNode(page, "路径动画1");
      const pathInspector = panel.locator('[data-testid="path-anim-inspector"]').first();
      await expect(pathInspector).toBeVisible();
      await expect(pathInspector).toContainText("黑色轿车1");
      // Confirm 绑定目标 dropdown is present
      const targetSelect = pathInspector.locator('select, button[role="combobox"]').first();
      await expect(targetSelect).toBeVisible();
      const trailSectionCar = await expandInspectorSection(panel, /^轨迹$/);
      const trailShape = pathInspector.locator('fieldset[aria-label="轨迹形状"]').first();
      await trailShape.scrollIntoViewIfNeeded();
      await trailShape.getByRole("button", { name: "平面", exact: true }).click();
      await setFieldNumber(trailSectionCar, /^轨迹大小$/, "0.75");
      const historySectionCar = await expandInspectorSection(panel, /^历史轨迹动画$/);
      // Verify floating toolbar <-> right inspector `播放速度` stay 100% in sync!
      const toolbarSpeedInput = page
        .locator('[data-testid="twin-fx-viewport-toolbar"] input[id^="fx-path-speed-"]')
        .first();
      await expect(toolbarSpeedInput).toBeVisible();
      await toolbarSpeedInput.fill("6");
      await toolbarSpeedInput.press("Enter");
      await waitForAnimationFrames(page, 4);
      await setFieldNumber(historySectionCar, /^播放速度$/, "3.5");
      await waitForAnimationFrames(page, 6);
      await expect(toolbarSpeedInput).toHaveValue("3.5");

      // Verify in-place `绑定目标` switch from `黑色轿车1` to `救护车1` and back without errors
      const targetCombo = pathInspector.locator('button[aria-label="绑定节点ID"]').first();
      await targetCombo.scrollIntoViewIfNeeded();
      await targetCombo.click();
      await page.getByRole("option", { name: "救护车1", exact: true }).click();
      await waitForAnimationFrames(page, 8);
      await select3DTreeNode(page, /^救护车1$/);
      const ambulanceFxRelations = panel.locator('[data-testid="model-attached-fx-relations"]');
      await expect(ambulanceFxRelations).toContainText("关联动效");
      await expect(ambulanceFxRelations).toContainText("路径动画1");
      // Click the `关联动效` jump button to return directly to `路径动画1`
      await ambulanceFxRelations.getByRole("button", { name: "路径动画1", exact: true }).click();
      await waitForAnimationFrames(page, 4);
      await targetCombo.scrollIntoViewIfNeeded();
      await targetCombo.click();
      await page.getByRole("option", { name: "黑色轿车1", exact: true }).click();
      await waitForAnimationFrames(page, 8);

      // Verify `黑色轿车1` ModelNodeInspector links back to `路径动画1` and shows `跟随路径旋转`
      await select3DTreeNode(page, /^黑色轿车1$/);
      await expect(panel).toContainText("关联动效");
      await expect(panel).toContainText("路径动画1");
      await expect(panel).toContainText("跟随路径旋转");

      // 4. Author Person Walk-Animation on `操作员1`
      await select3DTreeNode(page, /^操作员1$/);
      await insertTwin3DPreset(page, "动效", "路径动画");
      await expect(editBar).toBeVisible();
      await clickCanvasPoint(page, 0.25, 0.66, "left");
      await waitForAnimationFrames(page, 3);
      await clickCanvasPoint(page, 0.50, 0.63, "left");
      await waitForAnimationFrames(page, 3);
      await clickCanvasPoint(page, 0.76, 0.66, "left");
      await waitForAnimationFrames(page, 3);
      await page.getByTestId("fx-path-edit-finish").click();
      await expect(editBar).toBeHidden();
      await waitForAnimationFrames(page, 8);

      await expandAll3DTree(page);
      await selectExact3DTreeNode(page, "路径动画2");
      await expect(pathInspector).toBeVisible();
      await expect(pathInspector).toContainText("操作员1");

      // Verify auto-upgraded `动画融合` section & auto-bound idle/walk/run clips!
      const blendSection = await expandInspectorSection(panel, /^动画融合$/);
      await expect(blendSection).toContainText("空闲动画");
      await expect(blendSection).toContainText("行走动画");
      await expect(blendSection).toContainText("奔跑动画");
      await expect(blendSection).toContainText("idle");
      await expect(blendSection).toContainText("walk");
      await expect(blendSection).toContainText("run");
      await expect(blendSection.locator('button[role="switch"]').first()).toHaveAttribute(
        "aria-checked",
        "true",
      );
      const blendNums = blendSection.locator('input[type="number"], input[role="spinbutton"]');
      await expect(blendNums.nth(0)).toHaveValue("1");
      await expect(blendNums.nth(1)).toHaveValue("3");
      // None of idle/walk/run should be left as "none" / "无"
      const blendSelectValues = await blendSection
        .locator('select, button[role="combobox"]')
        .evaluateAll((els) =>
          els.map((el) =>
            el.tagName === "SELECT"
              ? (el as HTMLSelectElement).value
              : (el.textContent ?? "").trim(),
          ),
        );
      expect(blendSelectValues.length).toBeGreaterThanOrEqual(3);
      for (const val of blendSelectValues.slice(0, 3)) {
        expect(val).not.toBe("none");
        expect(val).not.toBe("无");
      }

      // Enable slim pipe trail on person path + set walk speed = 1.8
      const trailSectionOp = await expandInspectorSection(panel, /^轨迹$/);
      const trailShapeOp = pathInspector.locator('fieldset[aria-label="轨迹形状"]').first();
      await trailShapeOp.scrollIntoViewIfNeeded();
      await trailShapeOp.getByRole("button", { name: "管道", exact: true }).click();
      await setFieldNumber(trailSectionOp, /^轨迹大小$/, "0.12");
      const historySectionOp = await expandInspectorSection(panel, /^历史轨迹动画$/);
      await setFieldNumber(historySectionOp, /^播放速度$/, "1.8");

      // Frame clean mid-close view showing both moving car + walking operator + trails unobstructed
      await frame3DCamera(page, [0.0, 4.8, 12.6], [0.0, 0.9, -0.4]);
      await waitForAnimationFrames(page, 25);
      await assertCanvasAnimating(page, 450, 0.001);

      // Capture two frames during Walk speed (1.8) + full editor screenshot
      const walkPngA = await captureCanvasPng(page);
      fs.writeFileSync(path.join(SHOT_DIR, "01a_webgpu_editor_walk_t0.png"), walkPngA);
      await page.screenshot({ path: path.join(SHOT_DIR, "01_webgpu_editor_full_walk.png") });
      await page.waitForTimeout(400);
      await waitForAnimationFrames(page, 4);
      const walkPngB = await captureCanvasPng(page);
      fs.writeFileSync(path.join(SHOT_DIR, "01b_webgpu_editor_walk_t1.png"), walkPngB);

      // Re-select `路径动画2` (frame3DCamera selects the camera node) & switch `操作员1` to Run speed (4.5)
      await selectExact3DTreeNode(page, "路径动画2");
      const historySectionRun = await expandInspectorSection(panel, /^历史轨迹动画$/);
      await setFieldNumber(historySectionRun, /^播放速度$/, "4.5");
      await waitForAnimationFrames(page, 18);
      const runPngA = await captureCanvasPng(page);
      fs.writeFileSync(path.join(SHOT_DIR, "02a_webgpu_editor_run_t0.png"), runPngA);
      await page.waitForTimeout(350);
      await waitForAnimationFrames(page, 4);
      const runPngB = await captureCanvasPng(page);
      fs.writeFileSync(path.join(SHOT_DIR, "02b_webgpu_editor_run_t1.png"), runPngB);

      // 5. Save & Reload FlatBuffers DTCD persistence check
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      const reloadedTree = await expandAll3DTree(page);
      await expect(reloadedTree).toContainText("黑色轿车1");
      await expect(reloadedTree).toContainText("路径动画1");
      await expect(reloadedTree).toContainText("操作员1");
      await expect(reloadedTree).toContainText("路径动画2");

      // Re-select `路径动画2` after reload -> verify `动画融合` & clip bindings survived losslessly!
      await selectExact3DTreeNode(page, "路径动画2");
      const reloadedBlend = await expandInspectorSection(panel, /^动画融合$/);
      await expect(reloadedBlend).toContainText("idle");
      await expect(reloadedBlend).toContainText("walk");
      await expect(reloadedBlend).toContainText("run");
      await expect(reloadedBlend.locator('button[role="switch"]').first()).toHaveAttribute(
        "aria-checked",
        "true",
      );
      const reloadedBlendNums = reloadedBlend.locator('input[type="number"], input[role="spinbutton"]');
      await expect(reloadedBlendNums.nth(0)).toHaveValue("1");
      await expect(reloadedBlendNums.nth(1)).toHaveValue("3");
      const reloadedSelectVals = await reloadedBlend
        .locator('select, button[role="combobox"]')
        .evaluateAll((els) =>
          els.map((el) =>
            el.tagName === "SELECT"
              ? (el as HTMLSelectElement).value
              : (el.textContent ?? "").trim(),
          ),
        );
      for (const val of reloadedSelectVals.slice(0, 3)) {
        expect(val).not.toBe("none");
        expect(val).not.toBe("无");
      }

      await frame3DCamera(page, [0.0, 4.8, 12.6], [0.0, 0.9, -0.4]);
      await waitForAnimationFrames(page, 20);
      await assertCanvasAnimating(page, 450, 0.001);
      await page.screenshot({ path: path.join(SHOT_DIR, "03_webgpu_after_reload.png") });
      await exitTwin3DEditMode(page);

      // 6. Editor Standalone Preview (`?preview=standalone`)
      const previewPage = await context.newPage();
      const previewGate = attachErrorGate(previewPage);
      try {
        const previewUrl = `${editorUrl}${editorUrl.includes("?") ? "&" : "?"}preview=standalone`;
        await previewPage.goto(previewUrl, { waitUntil: "domcontentloaded" });
        await waitForCanvasReady(previewPage);
        await waitForAnimationFrames(previewPage, 25);
        await assertCanvasNonBlank(previewPage);
        await assertCanvasAnimating(previewPage, 450, 0.001);
        await previewPage.screenshot({ path: path.join(SHOT_DIR, "04_editor_preview.png") });
        previewGate.assertClean();
      } finally {
        previewGate.detach();
        await previewPage.close();
      }

      // 7. Editor under forced WebGL2 fallback (`?renderer=webgl2`)
      const gl2Page = await context.newPage();
      await forceWebGl2Fallback(gl2Page);
      const gl2Gate = attachErrorGate(gl2Page);
      try {
        const gl2Url = `${editorUrl}${editorUrl.includes("?") ? "&" : "?"}renderer=webgl2`;
        await gl2Page.goto(gl2Url, { waitUntil: "domcontentloaded" });
        const gl2Canvas = await waitForCanvasReady(gl2Page);
        await expect(gl2Canvas).toHaveAttribute("data-engine", "webgl2");
        await enterTwin3DEditMode(gl2Page, "menu");
        await frame3DCamera(gl2Page, [0.0, 4.8, 12.6], [0.0, 0.9, -0.4]);
        await waitForAnimationFrames(gl2Page, 28);
        await assertCanvasNonBlank(gl2Page);
        await assertCanvasAnimating(gl2Page, 450, 0.001);
        const gl2Png = await captureCanvasPng(gl2Page);
        fs.writeFileSync(path.join(SHOT_DIR, "05_webgl2_editor_canvas.png"), gl2Png);
        gl2Gate.assertClean();
      } finally {
        gl2Gate.detach();
        await gl2Page.close();
      }

      // 8. Published runtime (`/publish/`) — BOTH WebGPU AND `?renderer=webgl2`
      const published = await publishCurrentProject(page);
      const pubWebgpu = await openPublishedAndWaitReady(context, published.publishPath);
      try {
        await waitForAnimationFrames(pubWebgpu.page, 28);
        await assertCanvasNonBlank(pubWebgpu.page, "canvas.scene[data-engine]");
        await assertCanvasAnimating(pubWebgpu.page, 450, 0.001, "canvas.scene[data-engine]");
        await pubWebgpu.page.screenshot({ path: path.join(SHOT_DIR, "06_publish_webgpu.png") });
        pubWebgpu.errorGate?.assertClean();
      } finally {
        pubWebgpu.errorGate?.detach();
        await pubWebgpu.page.close();
      }

      const pubGl2Page = await context.newPage();
      await forceWebGl2Fallback(pubGl2Page);
      const pubGl2Gate = attachErrorGate(pubGl2Page);
      try {
        const pubBase = published.publishPath.startsWith("http")
          ? published.publishPath
          : `${new URL(editorUrl).origin}${published.publishPath.startsWith("/") ? "" : "/"}${published.publishPath}`;
        const pubGl2Url = `${pubBase}${pubBase.includes("?") ? "&" : "?"}renderer=webgl2`;
        await pubGl2Page.goto(pubGl2Url, { waitUntil: "domcontentloaded" });
        const pubGl2Canvas = await waitForCanvasReady(pubGl2Page, "canvas.scene[data-engine]");
        await expect(pubGl2Canvas).toHaveAttribute("data-engine", "webgl2");
        await waitForAnimationFrames(pubGl2Page, 28);
        await assertCanvasNonBlank(pubGl2Page, "canvas.scene[data-engine]");
        await assertCanvasAnimating(pubGl2Page, 450, 0.001, "canvas.scene[data-engine]");
        await pubGl2Page.screenshot({ path: path.join(SHOT_DIR, "07_publish_webgl2.png") });
        pubGl2Gate.assertClean();
      } finally {
        pubGl2Gate.detach();
        await pubGl2Page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("visually verifies all 4 remaining humans at Run speed and diverse non-car vehicles (bulldozer, helicopter, suv-green, ship, hatchback-white) on paths", async ({
    page,
    request,
  }) => {
    test.setTimeout(240_000);
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const errorGate = attachErrorGate(page);

    try {
      // Scene A: Remaining 4 humans (`西装男`, `女学生`, `男学生`, `洁净服`) all running on parallel paths
      await create3DProject(page, request, "blank-3d", "four-humans-run-qa", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0.0, 2.2, 6.2], [0.0, 0.95, 0.0]);
      await waitForAnimationFrames(page, 8);

      const humanSpecs: Array<{
        presetId: string;
        nodeName: string;
        pathName: string;
        startPos: [number, number, number];
        endPos: [number, number, number];
      }> = [
        {
          presetId: "3d-modellib-people-animals-suit-man",
          nodeName: "西装男1",
          pathName: "路径动画1",
          startPos: [-2.6, 0, 1.0],
          endPos: [-2.6, 0, -3.0],
        },
        {
          presetId: "3d-modellib-people-animals-female-student",
          nodeName: "女学生1",
          pathName: "路径动画2",
          startPos: [-0.9, 0, 1.0],
          endPos: [-0.9, 0, -3.0],
        },
        {
          presetId: "3d-modellib-people-animals-male-student",
          nodeName: "男学生1",
          pathName: "路径动画3",
          startPos: [0.9, 0, 1.0],
          endPos: [0.9, 0, -3.0],
        },
        {
          presetId: "3d-modellib-people-animals-cleanroom-suit",
          nodeName: "洁净服1",
          pathName: "路径动画4",
          startPos: [2.6, 0, 1.0],
          endPos: [2.6, 0, -3.0],
        },
      ];

      for (const h of humanSpecs) {
        await dropPresetOnCanvas(page, h.presetId, 0.5, 0.5);
      }
      await waitForAnimationFrames(page, 25);

      const panel = getRightPanel(page);
      await expandAll3DTree(page);
      for (const h of humanSpecs) {
        await select3DTreeNode(page, new RegExp(`^${escapeRegExp(h.nodeName)}$`));
        await setFieldVec3(panel, /^位置$/, h.startPos);
        await insertTwin3DPreset(page, "动效", "路径动画");
        const addWpBtn = panel.getByRole("button", { name: "添加路径点", exact: true });
        await addWpBtn.scrollIntoViewIfNeeded();
        await addWpBtn.click();
        await waitForAnimationFrames(page, 2);
        await page.getByTestId("fx-path-edit-finish").click();
        await waitForAnimationFrames(page, 4);
        await expandAll3DTree(page);
        await selectExact3DTreeNode(page, h.pathName);
        // Set clean forward Z path so all 4 humans run cleanly in view
        const wp2X = panel.locator('input[aria-label="路径点 2 X"]').first();
        const wp2Z = panel.locator('input[aria-label="路径点 2 Z"]').first();
        await wp2X.scrollIntoViewIfNeeded();
        await wp2X.fill(String(h.endPos[0]));
        await wp2X.press("Enter");
        await wp2Z.fill(String(h.endPos[2]));
        await wp2Z.press("Enter");
        const blendSec = await expandInspectorSection(panel, /^动画融合$/);
        await expect(blendSec.locator('button[role="switch"]').first()).toHaveAttribute(
          "aria-checked",
          "true",
        );
        const histSec = await expandInspectorSection(panel, /^历史轨迹动画$/);
        await setFieldNumber(histSec, /^播放速度$/, "4.2");
        await waitForAnimationFrames(page, 4);
      }

      // Frame 3/4 side-front angle showing all 4 humans cleanly in view mid-stride at Run speed (4.2)
      await frame3DCamera(page, [5.4, 2.2, 4.8], [0.2, 0.9, -0.4]);
      await waitForAnimationFrames(page, 24);
      await assertCanvasAnimating(page, 400, 0.001);
      fs.writeFileSync(
        path.join(SHOT_DIR, "08a_four_humans_run_t0.png"),
        await captureCanvasPng(page),
      );
      await page.waitForTimeout(300);
      await waitForAnimationFrames(page, 4);
      fs.writeFileSync(
        path.join(SHOT_DIR, "08b_four_humans_run_t1.png"),
        await captureCanvasPng(page),
      );

      // Scene B: Diverse vehicles (`重型推土机`, `警用巡逻直升机`, `墨绿越野SUV`, `货轮船舶`, `俩厢车白`) on paths
      await create3DProject(page, request, "blank-3d", "diverse-vehicles-path-qa", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0.0, 9.0, 18.0], [0.0, 1.0, 0.0]);
      await waitForAnimationFrames(page, 8);

      const vehicleSpecs: Array<{
        presetId: string;
        nodeName: string;
        pathName: string;
        startPos: [number, number, number];
        endPos: [number, number, number];
      }> = [
        {
          presetId: "3d-modellib-vehicles-bulldozer-heavy",
          nodeName: "重型推土机1",
          pathName: "路径动画1",
          startPos: [-8.0, 0, -5.0],
          endPos: [8.0, 0, -5.0],
        },
        {
          presetId: "3d-modellib-vehicles-heli-police",
          nodeName: "警用巡逻直升机1",
          pathName: "路径动画2",
          startPos: [-8.0, 3.2, -1.5],
          endPos: [8.0, 3.2, -1.5],
        },
        {
          presetId: "3d-modellib-vehicles-suv-green",
          nodeName: "墨绿越野SUV1",
          pathName: "路径动画3",
          startPos: [-8.0, 0, 1.5],
          endPos: [8.0, 0, 1.5],
        },
        {
          presetId: "3d-lib-ship",
          nodeName: "货轮船舶1",
          pathName: "路径动画4",
          startPos: [-8.0, 0, 5.2],
          endPos: [8.0, 0, 5.2],
        },
        {
          presetId: "3d-modellib-vehicles-hatchback-white",
          nodeName: "俩厢车白1",
          pathName: "路径动画5",
          startPos: [-8.0, 0, -8.8],
          endPos: [8.0, 0, -8.8],
        },
      ];

      for (const v of vehicleSpecs) {
        await dropPresetOnCanvas(page, v.presetId, 0.5, 0.5);
      }
      await waitForAnimationFrames(page, 30);

      const panelB = getRightPanel(page);
      await expandAll3DTree(page);
      for (const v of vehicleSpecs) {
        await select3DTreeNode(page, new RegExp(`^${escapeRegExp(v.nodeName)}$`));
        await setFieldVec3(panelB, /^位置$/, v.startPos);
        await insertTwin3DPreset(page, "动效", "路径动画");
        const addWpBtn = panelB.getByRole("button", { name: "添加路径点", exact: true });
        await addWpBtn.scrollIntoViewIfNeeded();
        await addWpBtn.click();
        await waitForAnimationFrames(page, 2);
        await page.getByTestId("fx-path-edit-finish").click();
        await waitForAnimationFrames(page, 4);
        await expandAll3DTree(page);
        await selectExact3DTreeNode(page, v.pathName);
        const wp2X = panelB.locator('input[aria-label="路径点 2 X"]').first();
        const wp2Y = panelB.locator('input[aria-label="路径点 2 Y"]').first();
        const wp2Z = panelB.locator('input[aria-label="路径点 2 Z"]').first();
        await wp2X.scrollIntoViewIfNeeded();
        await wp2X.fill(String(v.endPos[0]));
        await wp2X.press("Enter");
        await wp2Y.fill(String(v.endPos[1]));
        await wp2Y.press("Enter");
        await wp2Z.fill(String(v.endPos[2]));
        await wp2Z.press("Enter");
        const histSec = await expandInspectorSection(panelB, /^历史轨迹动画$/);
        await setFieldNumber(histSec, /^播放速度$/, "3.0");
        await waitForAnimationFrames(page, 4);
      }

      await frame3DCamera(page, [9.5, 7.2, 14.5], [-1.0, 1.0, -1.0]);
      await waitForAnimationFrames(page, 28);
      await assertCanvasAnimating(page, 450, 0.001);
      fs.writeFileSync(
        path.join(SHOT_DIR, "09a_diverse_vehicles_t0.png"),
        await captureCanvasPng(page),
      );
      await page.waitForTimeout(450);
      await waitForAnimationFrames(page, 4);
      fs.writeFileSync(
        path.join(SHOT_DIR, "09b_diverse_vehicles_t1.png"),
        await captureCanvasPng(page),
      );

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
