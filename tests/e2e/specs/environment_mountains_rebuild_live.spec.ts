import fs from "node:fs";
import path from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { PNG } from "pngjs";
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
  frame3DCamera,
  getRightPanel,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectTwin3DCategory,
  setFieldColor,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

// Rebuilt 1:1 `模型 > 环境 > 地形 > 山体A / 山体B` terrain (eroded heightfield + embedded
// satellite albedo / detail normal textures). Screenshots go to E2E_SHOT_DIR (default /tmp).
const SHOT_DIR = process.env.E2E_SHOT_DIR ?? "/tmp/pw-mountains-shots";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

async function openEnvironmentTerrainTag(page: Page): Promise<Locator> {
  const popup = await selectTwin3DCategory(page, "模型");
  const subNav = popup.locator('nav[aria-label="3D二级分类"]');
  await expect(subNav).toBeVisible();
  const envBtn = subNav
    .locator("button")
    .filter({ has: page.locator("span", { hasText: /^环境$/ }) })
    .first();
  await envBtn.scrollIntoViewIfNeeded();
  await envBtn.click();
  const terrainTag = popup.locator("button.category-tag").filter({ hasText: /^地形$/ }).first();
  await expect(terrainTag).toBeVisible();
  await terrainTag.click();
  await waitForAnimationFrames(page, 2);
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
  for (let pass = 0; pass < 24; pass += 1) {
    const expandBtns = tree3d.locator('[role="treeitem"] button[aria-label^="展开"]');
    if ((await expandBtns.count()) === 0) break;
    await expandBtns.first().click({ timeout: 2_000 }).catch(() => {});
    await waitForAnimationFrames(page, 1);
  }
  return tree3d;
}

function treeItemByExactLabel(page: Page, tree: Locator, label: string): Locator {
  return tree.locator('[role="treeitem"]').filter({
    has: page.locator("button span.truncate", { hasText: new RegExp(`^${escapeRegExp(label)}$`) }),
  });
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
  await waitForAnimationFrames(page, 4);
}

/** Pixel statistics inside a canvas region (ratios) to verify textured terrain rendering. */
function regionStats(pngBuf: Buffer, region: { x0: number; y0: number; x1: number; y1: number }) {
  const img = PNG.sync.read(pngBuf);
  const xs = Math.floor(img.width * region.x0);
  const xe = Math.ceil(img.width * region.x1);
  const ys = Math.floor(img.height * region.y0);
  const ye = Math.ceil(img.height * region.y1);
  let n = 0;
  let green = 0;
  let sumL = 0;
  let sumL2 = 0;
  let edges = 0;
  for (let y = ys; y < ye; y += 1) {
    for (let x = xs; x < xe; x += 1) {
      const i = (y * img.width + x) * 4;
      const r = img.data[i] ?? 0;
      const g = img.data[i + 1] ?? 0;
      const b = img.data[i + 2] ?? 0;
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      n += 1;
      sumL += l;
      sumL2 += l * l;
      if (g > r + 4 && g >= b - 12) green += 1;
      if (x + 1 < xe) {
        const j = i + 4;
        const l2 = 0.299 * (img.data[j] ?? 0) + 0.587 * (img.data[j + 1] ?? 0) + 0.114 * (img.data[j + 2] ?? 0);
        if (Math.abs(l2 - l) > 6) edges += 1;
      }
    }
  }
  const mean = sumL / n;
  return {
    greenRatio: green / n,
    lumaStd: Math.sqrt(Math.max(0, sumL2 / n - mean * mean)),
    edgeRatio: edges / n,
    meanLuma: mean,
  };
}

test.describe("环境 > 地形 山体A / 山体B rebuilt 1:1 terrain (live)", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("MTN-01 dblclick + drag creation, zero dialog, undo/redo atomicity, textured render, save/reload, publish WebGPU + WebGL2", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(300_000);
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const modKey = process.platform === "darwin" ? "Meta" : "Control";
    const errorGate = attachErrorGate(page);
    const glbResponses = new Map<string, { status: number; bytes: number }>();
    page.on("response", (res) => {
      const m = /\/kits\/modellib\/glb\/environment\/(mountain-[ab])\.glb/.exec(res.url());
      if (!m) return;
      void res
        .body()
        .then((body) => glbResponses.set(m[1]!, { status: res.status(), bytes: body.length }))
        .catch(() => glbResponses.set(m[1]!, { status: res.status(), bytes: 0 }));
    });
    try {
      await create3DProject(page, request, "blank-3d", "mtn-rebuild", { trackIds: createdIds });
      const editorUrl = page.url();
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [17, 12, 22], [0, 1.2, 0]);
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 6);
      const emptyPng = await captureCanvasPng(page);

      // 1. Catalog: 环境 > 地形 lists exactly 山体A / 山体B with VIP crown + loaded thumbnails.
      let popup = await openEnvironmentTerrainTag(page);
      await expect(popup.locator("button.mold")).toHaveCount(2);
      for (const name of ["山体A", "山体B"]) {
        const card = moldCard(popup, page, name);
        await expect(card).toBeVisible();
        await expect(card.locator('[aria-label="VIP"]')).toBeVisible();
        const img = card.locator("img").first();
        await expect
          .poll(async () => img.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
          .toBe(true);
      }
      await page.screenshot({ path: path.join(SHOT_DIR, "01_catalog_terrain_tag.png") });
      const presetIdB = await moldCard(popup, page, "山体B").evaluate((el) => {
        const dt = new DataTransfer();
        el.dispatchEvent(new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: dt }));
        el.dispatchEvent(new DragEvent("dragend", { bubbles: true, dataTransfer: dt }));
        return dt.getData("application/x-dt-preset") || dt.getData("text/plain");
      });
      expect(presetIdB).toBe("3d-modellib-environment-mountain-b");
      // A synthetic dragstart collapses the catalog popup (drop-to-canvas mode); reopen it.
      await closeCatalogPopup(page);
      popup = await openEnvironmentTerrainTag(page);

      // 2. Double-click 山体A: places directly (no pre-create dialog), auto-frames km-scale camera, library tree wrapped 1:1.
      await moldCard(popup, page, "山体A").dblclick();
      await waitForAnimationFrames(page, 4);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await closeCatalogPopup(page);
      let tree = await expandAll3DTree(page);
      for (const label of ["山体A1", "内联节点", "山", "山_primitive0", "山_primitive1"]) {
        await expect(treeItemByExactLabel(page, tree, label).first()).toBeVisible();
      }
      await expect.poll(() => glbResponses.get("mountain-a")?.status, { timeout: 20_000 }).toBe(200);
      expect(glbResponses.get("mountain-a")!.bytes).toBeGreaterThan(3_000_000);

      await select3DTreeNode(page, /^场景$/);
      await expect
        .poll(
          async () => {
            const png = await captureCanvasPng(page);
            return regionStats(png, { x0: 0.3, y0: 0.35, x1: 0.7, y1: 0.65 }).greenRatio;
          },
          { timeout: 30_000, message: "textured green km-scale terrain should appear in the canvas centre" },
        )
        .toBeGreaterThan(0.2);
      await waitForAnimationFrames(page, 20);
      const mountainAPng = await captureCanvasPng(page);
      assertCanvasMutated(emptyPng, mountainAPng, 0.05);
      const statsA = regionStats(mountainAPng, { x0: 0.3, y0: 0.35, x1: 0.7, y1: 0.65 });
      console.log("[MTN-01] 山体A centre stats", statsA);
      // Satellite-textured, eroded surface: strong local contrast instead of flat shading.
      expect(statsA.lumaStd).toBeGreaterThan(9);
      expect(statsA.edgeRatio).toBeGreaterThan(0.03);
      fs.writeFileSync(path.join(SHOT_DIR, "02_mountain_a_webgpu_canvas.png"), mountainAPng);
      await page.screenshot({ path: path.join(SHOT_DIR, "02_mountain_a_webgpu_full.png") });

      // 3. Undo removes the whole library group atomically, redo restores it.
      await page.keyboard.press(`${modKey}+z`);
      await waitForAnimationFrames(page, 8);
      tree = await expandAll3DTree(page);
      await expect(treeItemByExactLabel(page, tree, "山体A1")).toHaveCount(0);
      await expect(treeItemByExactLabel(page, tree, "山_primitive0")).toHaveCount(0);
      await page.keyboard.press(`${modKey}+Shift+z`);
      await waitForAnimationFrames(page, 8);
      tree = await expandAll3DTree(page);
      await expect(treeItemByExactLabel(page, tree, "山体A1").first()).toBeVisible();
      await expect(treeItemByExactLabel(page, tree, "山_primitive1").first()).toBeVisible();

      // 3b. Live recolour of the primitive's library material tints the baked texture (texture x
      //     colour) instead of replacing it with a flat colour.
      const panelA = getRightPanel(page);
      await treeItemByExactLabel(page, tree, "山_primitive1")
        .first()
        .locator("button span.truncate")
        .first()
        .evaluate((el) => (el.closest("button") as HTMLElement).click());
      await waitForAnimationFrames(page, 4);
      await expect(panelA).toContainText("forest_ridge");
      await panelA.getByRole("button", { name: "编辑材质" }).first().click();
      await waitForAnimationFrames(page, 4);
      const beforeTintPng = await captureCanvasPng(page);
      let colorSec = await expandInspectorSection(panelA, /^基础色$/);
      await setFieldColor(colorSec, /^颜色$/, "#ff8800");
      await waitForAnimationFrames(page, 12);
      const tintPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeTintPng, tintPng, 0.05);
      const tintStats = regionStats(tintPng, { x0: 0.3, y0: 0.35, x1: 0.7, y1: 0.65 });
      console.log("[MTN-01] tinted forest_ridge stats", tintStats);
      expect(tintStats.greenRatio).toBeLessThan(statsA.greenRatio);
      expect(tintStats.lumaStd).toBeGreaterThan(9);
      expect(tintStats.edgeRatio).toBeGreaterThan(0.03);
      colorSec = await expandInspectorSection(panelA, /^基础色$/);
      await setFieldColor(colorSec, /^颜色$/, "#ffffff");
      await waitForAnimationFrames(page, 8);
      await page
        .locator('[role="tablist"][aria-label="3D图层视图"]')
        .getByRole("tab", { name: "场景", exact: true })
        .click();
      tree = await expandAll3DTree(page);

      // 4. Drag 山体B onto the canvas: no dialog, exact live Rectangle_#1_高程_Level.001 leaf, XZ drop point retained.
      await select3DTreeNode(page, /^场景$/);
      const beforeDropPng = await captureCanvasPng(page);
      await dropPresetOnCanvas(page, presetIdB, 0.76, 0.7);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      tree = await expandAll3DTree(page);
      for (const label of ["山体B1", "Rectangle_#1_高程_Level.001"]) {
        await expect(treeItemByExactLabel(page, tree, label).first()).toBeVisible();
      }
      await expect.poll(() => glbResponses.get("mountain-b")?.status, { timeout: 20_000 }).toBe(200);
      const panel = getRightPanel(page);
      await treeItemByExactLabel(page, tree, "山体B1")
        .first()
        .locator("button span.truncate")
        .first()
        .click();
      await waitForAnimationFrames(page, 3);
      const posX = Number(await panel.getByRole("spinbutton", { name: /^位置\s*X$/ }).first().inputValue());
      const posZ = Number(await panel.getByRole("spinbutton", { name: /^位置\s*Z$/ }).first().inputValue());
      console.log("[MTN-01] 山体B1 drop position", posX, posZ);
      expect(Math.hypot(posX, posZ)).toBeGreaterThan(1);
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 30);
      const bothPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeDropPng, bothPng, 0.01);
      fs.writeFileSync(path.join(SHOT_DIR, "03_mountain_ab_webgpu_canvas.png"), bothPng);

      // Close-up ridge inspection (~1 km aerial closeup matching ShanHaiBi `steps/1372/media_0.png`).
      await frame3DCamera(page, [650, 720, 950], [0, 180, 0]);
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 20);
      const closePng = await captureCanvasPng(page);
      const closeStats = regionStats(closePng, { x0: 0.2, y0: 0.3, x1: 0.8, y1: 0.8 });
      console.log("[MTN-01] close-up stats", closeStats);
      expect(closeStats.greenRatio).toBeGreaterThan(0.2);
      fs.writeFileSync(path.join(SHOT_DIR, "04_mountain_a_closeup_webgpu.png"), closePng);

      // Ultra-close cliff & canopy shot (~500 m range looking across craggy cliff wall & ridge crowns).
      await frame3DCamera(page, [360, 480, 540], [-40, 260, 20]);
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 20);
      const ultraClosePng = await captureCanvasPng(page);
      const ultraStats = regionStats(ultraClosePng, { x0: 0.2, y0: 0.25, x1: 0.8, y1: 0.85 });
      console.log("[MTN-01] ultra-close 4K cliff/canopy stats", ultraStats);
      expect(ultraStats.lumaStd).toBeGreaterThan(8);
      expect(ultraStats.edgeRatio).toBeGreaterThan(0.01);
      fs.writeFileSync(path.join(SHOT_DIR, "04b_mountain_a_ultraclose_4k_webgpu.png"), ultraClosePng);

      await frame3DCamera(page, [1850, 2600, 3900], [0, 140, 0]);

      // 5. Save -> reload -> tree + render persist.
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);
      await enterTwin3DEditMode(page, "menu");
      tree = await expandAll3DTree(page);
      for (const label of ["山体A1", "山_primitive0", "山体B1", "Rectangle_#1_高程_Level.001"]) {
        await expect(treeItemByExactLabel(page, tree, label).first()).toBeVisible();
      }
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 30);
      await assertCanvasNonBlank(page);
      const reloadedPng = await captureCanvasPng(page);
      expect(regionStats(reloadedPng, { x0: 0.25, y0: 0.3, x1: 0.75, y1: 0.7 }).greenRatio).toBeGreaterThan(0.2);
      fs.writeFileSync(path.join(SHOT_DIR, "05_reloaded_webgpu_canvas.png"), reloadedPng);
      await exitTwin3DEditMode(page);
      errorGate.assertClean();

      // 6. Editor under forced WebGL2 fallback.
      const gl2Page = await context.newPage();
      await forceWebGl2Fallback(gl2Page);
      const gl2Gate = attachErrorGate(gl2Page);
      try {
        const gl2Url = `${editorUrl}${editorUrl.includes("?") ? "&" : "?"}renderer=webgl2`;
        await gl2Page.goto(gl2Url, { waitUntil: "domcontentloaded" });
        await waitForCanvasReady(gl2Page);
        await enterTwin3DEditMode(gl2Page, "menu");
        await select3DTreeNode(gl2Page, /^场景$/);
        await waitForAnimationFrames(gl2Page, 40);
        await assertCanvasNonBlank(gl2Page);
        const gl2Png = await captureCanvasPng(gl2Page);
        const gl2Stats = regionStats(gl2Png, { x0: 0.25, y0: 0.3, x1: 0.75, y1: 0.7 });
        console.log("[MTN-01] WebGL2 editor stats", gl2Stats);
        expect(gl2Stats.greenRatio).toBeGreaterThan(0.2);
        fs.writeFileSync(path.join(SHOT_DIR, "06_editor_webgl2_canvas.png"), gl2Png);
        gl2Gate.assertClean();
      } finally {
        gl2Gate.detach();
        await gl2Page.close();
      }

      // 7. Publish: WebGPU + WebGL2 runtime.
      const published = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, published.publishPath);
      try {
        await waitForAnimationFrames(opened.page, 40);
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        await opened.page.screenshot({ path: path.join(SHOT_DIR, "07_publish_webgpu.png") });
        opened.errorGate?.assertClean();
      } finally {
        opened.errorGate?.detach();
        await opened.page.close();
      }
      const gl2PubPath = `${published.publishPath}${published.publishPath.includes("?") ? "&" : "?"}renderer=webgl2`;
      const gl2Pub = await context.newPage();
      await forceWebGl2Fallback(gl2Pub);
      const gl2PubGate = attachErrorGate(gl2Pub);
      try {
        await gl2Pub.goto(gl2PubPath, { waitUntil: "domcontentloaded" });
        await waitForCanvasReady(gl2Pub, "canvas.scene[data-engine]");
        await waitForAnimationFrames(gl2Pub, 40);
        await assertCanvasNonBlank(gl2Pub, "canvas.scene[data-engine]");
        await gl2Pub.screenshot({ path: path.join(SHOT_DIR, "08_publish_webgl2.png") });
        gl2PubGate.assertClean();
      } finally {
        gl2PubGate.detach();
        await gl2Pub.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
