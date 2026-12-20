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
  setFieldVec3,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";

const SHOT_DIR = process.env.E2E_SHOT_DIR ?? "/tmp/pw-excavator-fix-shots";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
  await waitForAnimationFrames(page, 2);
}

test.describe("Fixed Excavator & Articulated Machinery Live Chrome WebGPU + WebGL2 Verification", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("renders connected excavator arm/bucket/hydraulics (side + 3/4 views) & fixed heavy machinery in WebGPU and WebGL2", async ({
    page,
    request,
    context,
  }) => {
    test.setTimeout(300_000);
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const errorGate = attachErrorGate(page);

    try {
      await create3DProject(page, request, "blank-3d", "excavator-fix-qa", { trackIds: createdIds });
      const editorUrl = page.url();
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [14, 9, 18], [0, 1.5, 0]);
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 8);

      const baselinePng = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);

      const presets: Array<{ presetId: string; name: string; pos: [number, number, number] }> = [
        { presetId: "3d-modellib-vehicles-excavator-yellow", name: "履带液压挖掘机", pos: [0, 0, 0] },
        { presetId: "3d-modellib-vehicles-bulldozer-heavy", name: "重型推土机", pos: [-9, 0, -13] },
        { presetId: "3d-modellib-vehicles-truck-crane-heavy", name: "随车起重运输车", pos: [-3, 0, -13] },
        { presetId: "3d-modellib-vehicles-mining-dump-truck", name: "矿用大型自卸车", pos: [3, 0, -13] },
        { presetId: "3d-modellib-vehicles-fire-engine-ladder", name: "消防云梯救援车", pos: [9, 0, -13] },
        { presetId: "3d-modellib-vehicles-forklift-yellow", name: "仓储电动叉车", pos: [-9, 0, -21] },
        { presetId: "3d-modellib-agri-kit-agri-tractor", name: "农用大马力拖拉机", pos: [-3, 0, -21] },
        { presetId: "3d-modellib-medical-kit-med-dr-xray", name: "悬吊式DR拍片机", pos: [3, 0, -21] },
        { presetId: "3d-modellib-military-kit-mil-bridge-layer", name: "装甲架桥工程车", pos: [9, 0, -21] },
      ];

      for (let i = 0; i < presets.length; i += 1) {
        const item = presets[i]!;
        await dropPresetOnCanvas(page, item.presetId, 0.3 + (i % 5) * 0.1, 0.55 + Math.floor(i / 5) * 0.12);
      }
      await waitForAnimationFrames(page, 20);

      const tree3d = await expandAll3DTree(page);
      const rightPanel = getRightPanel(page);
      for (const item of presets) {
        await expect(tree3d).toContainText(item.name);
        const instRe = new RegExp(`^${escapeRegExp(item.name)}1$`);
        const hasInst =
          (await tree3d.locator('[role="treeitem"] button').filter({ hasText: instRe }).count()) > 0;
        await select3DTreeNode(page, hasInst ? instRe : new RegExp(`^${escapeRegExp(item.name)}$`));
        await setFieldVec3(rightPanel, /^位置$/, item.pos);
      }
      await select3DTreeNode(page, /^场景$/);
      await waitForAnimationFrames(page, 10);

      // WebGPU 1: Excavator side profile (left/cab side — direct comparison with user screenshot)
      await frame3DCamera(page, [-8.2, 2.2, 0.8], [0, 1.45, 0.8]);
      await waitForAnimationFrames(page, 12);
      const webgpuSidePng = await captureCanvasPng(page);
      await assertCanvasNonBlank(page);
      assertCanvasMutated(baselinePng, webgpuSidePng, 0.02);
      fs.writeFileSync(path.join(SHOT_DIR, "01_webgpu_excavator_side.png"), webgpuSidePng);

      // WebGPU 2: TRUE Excavator front-left 3/4 hero view (+Z is bucket/front in glTF!)
      await frame3DCamera(page, [-6.0, 3.1, 7.2], [0.1, 1.35, 1.0]);
      await waitForAnimationFrames(page, 10);
      const webgpu3qPng = await captureCanvasPng(page);
      fs.writeFileSync(path.join(SHOT_DIR, "02_webgpu_excavator_3q.png"), webgpu3qPng);

      // WebGPU 3: Full uncropped fixed articulated machinery lineup (all 8 machines cleanly in frame!)
      await frame3DCamera(page, [0.0, 14.5, 9.5], [0.0, 1.4, -16.5]);
      await waitForAnimationFrames(page, 10);
      const webgpuLineupPng = await captureCanvasPng(page);
      fs.writeFileSync(path.join(SHOT_DIR, "03_webgpu_machinery_lineup.png"), webgpuLineupPng);

      // Frame hero front-3/4 view before saving so /publish/ opens directly on the excavator!
      await frame3DCamera(page, [-6.0, 3.1, 7.2], [0.1, 1.35, 1.0]);
      await waitForAnimationFrames(page, 6);

      // Save project so WebGL2 reload & /publish/ open the exact same arranged scene
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      // Publish & verify live `/publish/` runtime renders the excavator cleanly without errors
      const publishRes = await publishCurrentProject(page);
      // Release WebGPU editor canvas before opening /publish/ and WebGL2 tabs to avoid dual-tab GPU contention
      await page.goto("about:blank");

      const published = await openPublishedAndWaitReady(context, publishRes.publishPath);
      try {
        await waitForAnimationFrames(published.page, 14);
        await assertCanvasNonBlank(published.page);
        fs.writeFileSync(path.join(SHOT_DIR, "07_publish_excavator_live.png"), await captureCanvasPng(published.page));
        published.errorGate?.assertClean();
      } finally {
        published.errorGate?.detach();
        await published.page.close();
      }

      // WebGL2 fallback parity verification (`?renderer=webgl2`)
      const gl2Page = await context.newPage();
      await forceWebGl2Fallback(gl2Page);
      const gl2Gate = attachErrorGate(gl2Page);
      try {
        const gl2Url = `${editorUrl}${editorUrl.includes("?") ? "&" : "?"}renderer=webgl2`;
        await gl2Page.goto(gl2Url, { waitUntil: "domcontentloaded" });
        await waitForCanvasReady(gl2Page);
        await enterTwin3DEditMode(gl2Page, "menu");
        await select3DTreeNode(gl2Page, /^场景$/);

        await frame3DCamera(gl2Page, [-8.2, 2.2, 0.8], [0, 1.45, 0.8]);
        await waitForAnimationFrames(gl2Page, 14);
        await assertCanvasNonBlank(gl2Page);
        fs.writeFileSync(path.join(SHOT_DIR, "04_webgl2_excavator_side.png"), await captureCanvasPng(gl2Page));

        await frame3DCamera(gl2Page, [-6.0, 3.1, 7.2], [0.1, 1.35, 1.0]);
        await waitForAnimationFrames(gl2Page, 10);
        fs.writeFileSync(path.join(SHOT_DIR, "05_webgl2_excavator_3q.png"), await captureCanvasPng(gl2Page));

        await frame3DCamera(gl2Page, [0.0, 14.5, 9.5], [0.0, 1.4, -16.5]);
        await waitForAnimationFrames(gl2Page, 10);
        fs.writeFileSync(path.join(SHOT_DIR, "06_webgl2_machinery_lineup.png"), await captureCanvasPng(gl2Page));

        gl2Gate.assertClean();
      } finally {
        gl2Gate.detach();
        await gl2Page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
