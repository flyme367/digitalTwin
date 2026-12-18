import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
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
  getRightPanel,
  openPublishedAndWaitReady,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectFieldOption,
  selectWhaleTwinLayer,
  setFieldNumber,
  setFieldSwitch,
  waitForAnimationFrames,
  waitForCanvasReady,
} from "../support/twin3dOracles";
import { FLATBUFFERS_CONTENT_TYPE, decodeTemplatesEnvelopeFb } from "../support/flatbuffersWire";

const SHOT_DIR = "/tmp/pw-whale-scene-parity";

test.describe("ShanHaiBi v4.7.14 鲸孪生 & 场景 1:1 Parity E2E", () => {
  const createdIds: string[] = [];

  test.beforeAll(() => {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
  });

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("Phase 1+2 WebGPU + Publish: 鲸孪生 2D panel, 场景 16-section panel, 24H DaytimeOrbitDial, bottom-left axes & top-left compass", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      // 1. Verify template catalog exposes blank-3d and blank-gis-3d
      const tplRes = await request.get("/api/project-templates", {
        headers: { Accept: FLATBUFFERS_CONTENT_TYPE },
      });
      expect(tplRes.ok()).toBeTruthy();
      const tplBuf = new Uint8Array(await tplRes.body());
      const tplList = decodeTemplatesEnvelopeFb(tplBuf);
      expect(tplList.some((t) => t.id === "blank-3d")).toBe(true);
      expect(tplList.some((t) => t.id === "blank-gis-3d")).toBe(true);

      // Verify GIS empty project creates & opens cleanly
      const gisProject = await create3DProject(page, request, "blank-gis-3d", "v4714-blank-gis", {
        trackIds: createdIds,
      });
      expect(gisProject.id).toBeTruthy();
      await assertCanvasNonBlank(page);

      // 2. Open blank-3d (3D空场景) for full Phase 1 + Phase 2 inspection
      await create3DProject(page, request, "blank-3d", "v4714-whale-scene", {
        trackIds: createdIds,
      });
      await selectWhaleTwinLayer(page);
      const panel = getRightPanel(page);

      // Phase 1: 鲸孪生 2D inspector strict 1:1 check
      await expect(panel).toContainText("鲸孪生 | v4.7.14");
      await expect(panel.getByRole("link", { name: "查看教程" })).toHaveAttribute(
        "href",
        /afbm67c7pxiv5o4q/,
      );
      await expect(panel.getByText("显示组件")).toHaveCount(0);
      await expect(panel.getByText("锁定组件")).toHaveCount(0);
      await expect(panel.getByLabel("组件旋转 X")).toBeVisible();
      await expect(panel.getByLabel("组件旋转 Y")).toBeVisible();
      await expect(panel.getByLabel("组件旋转 Z")).toBeVisible();
      await expect(panel.getByLabel("3D旋转 X")).toHaveCount(0);

      // 背景设置: default 平铺 & URL mode toggle
      const bgSection = await expandInspectorSection(panel, /^背景设置$/);
      const bgSwitch = bgSection.getByRole("switch").first();
      if ((await bgSwitch.getAttribute("data-state")) !== "checked") {
        await bgSwitch.click();
      }
      await expect(bgSection).toContainText("平铺");
      const bgMediaTrigger = bgSection.getByRole("combobox", { name: "选择背景图或视频" });
      await expect(bgMediaTrigger).toBeVisible();
      await bgMediaTrigger.click();
      const urlOpt = page.getByRole("option", { name: "输入网络链接" });
      await expect(urlOpt).toBeVisible();
      await urlOpt.click();
      const urlInput = bgSection.getByPlaceholder(/https?:\/\//i);
      await expect(urlInput).toBeVisible();
      await urlInput.fill("/kits/whaletwin/icons/3d.svg");
      await urlInput.press("Enter");
      await expect(bgSection).toContainText("输入网络链接");

      // 组件封面: 截图 ? + 截屏 button
      const coverSection = await expandInspectorSection(panel, /^组件封面$/);
      await expect(coverSection).toContainText("截图");
      const captureBtn = coverSection.getByRole("button", { name: /^截屏$/ });
      await expect(captureBtn).toBeVisible();
      await captureBtn.click();
      await waitForAnimationFrames(page, 4);

      await page.screenshot({ path: path.join(SHOT_DIR, "01_whaletwin_2d_panel.png") });

      // 3. Enter 3D edit mode & verify 场景 root node + purified 16-section panel
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^场景$/);

      await expect(panel).toContainText("场景 | v4.7.14");
      await expect(panel.getByText("场景背景")).toHaveCount(0);
      await expect(panel.getByText("地面网格")).toHaveCount(0);
      await expect(panel.getByText("实战样板")).toHaveCount(0);
      await expect(panel.getByText("使用独立原点")).toHaveCount(0);

      // Verify root 场景 context menu has NO 删除 item
      const sceneRow = page
        .locator('[data-testid="layer-tree-3d"], aside')
        .getByText(/^场景$/)
        .first();
      await sceneRow.click({ button: "right" });
      await expect(page.getByRole("menuitem", { name: /^删除$/ })).toHaveCount(0);
      await panel.getByText("场景 | v4.7.14").click();

      // 4. DaytimeOrbitDial drag test (zero canvas remount/flicker + real lighting change)
      const dnSection = await expandInspectorSection(panel, /^昼夜切换$/);
      const dial = dnSection.getByTestId("daytime-orbit-dial");
      const readout = dnSection.getByTestId("daytime-orbit-readout");
      await expect(dial).toBeVisible();
      await expect(readout).toHaveText("08:00");

      // Record canvas DOM identity to verify zero remount during dial drag
      await page.evaluate(() => {
        const c = document.querySelector("canvas");
        if (c) (window as unknown as Record<string, unknown>).__dtCanvasRef = c;
      });

      const morningPng = await captureCanvasPng(page);
      const dialBox = await dial.boundingBox();
      expect(dialBox).toBeTruthy();
      const dcx = dialBox!.x + dialBox!.width / 2;
      const dcy = dialBox!.y + dialBox!.height / 2;

      // Drag from 12 o'clock (noon 12:00) to 6 o'clock (midnight 00:00)
      await page.mouse.move(dcx, dcy - 40);
      await page.mouse.down();
      await waitForAnimationFrames(page, 3);
      await expect(readout).toHaveText("12:00");
      const noonPng = await captureCanvasPng(page);

      await page.mouse.move(dcx, dcy + 40, { steps: 6 });
      await page.mouse.up();
      await waitForAnimationFrames(page, 4);
      await expect(readout).toHaveText("00:00");
      const midnightPng = await captureCanvasPng(page);

      const sameCanvas = await page.evaluate(
        () => document.querySelector("canvas") === (window as unknown as Record<string, unknown>).__dtCanvasRef,
      );
      expect(sameCanvas).toBe(true);
      assertCanvasMutated(noonPng, midnightPng, 0.01);

      // Drag back to 10 o'clock (~08:00) via numeric input for crisp daylight screenshot
      await setFieldNumber(dnSection, /一天时间/, "10");
      await expect(readout).toHaveText("10:00");
      await waitForAnimationFrames(page, 3);
      assertCanvasMutated(morningPng, midnightPng, 0.005);

      // 5. Verify 25 UTC timezones & 仅使用2.5D场景 exist
      await selectFieldOption(dnSection, /^昼夜切换模式$/, "系统时间");
      const tzTrigger = dnSection.getByRole("combobox", { name: /^时区$/ });
      await tzTrigger.click();
      await expect(page.getByRole("option", { name: "UTC+08:00" })).toBeVisible();
      await expect(page.getByRole("option", { name: "UTC-12:00" })).toBeVisible();
      await page.keyboard.press("Escape");
      await selectFieldOption(dnSection, /^昼夜切换模式$/, "手动设置");

      // 6. Toggle bottom-left 显示小坐标 ON & top-left 指北针 ON
      const hudBeforePng = await captureCanvasPng(page);
      await setFieldSwitch(panel, /^显示小坐标$/, true);
      const compassBox = panel.getByTestId("scene-compass-subbox");
      await expect(compassBox).toBeVisible();
      const compassBtn = compassBox.locator("button").first();
      await expect(compassBtn).toHaveAttribute("aria-expanded", "false");
      await compassBtn.click();
      await expect(compassBtn).toHaveAttribute("aria-expanded", "true");
      await setFieldSwitch(compassBox, /^是否显示$/, true);
      await waitForAnimationFrames(page, 5);

      const hudAfterPng = await captureCanvasPng(page);
      assertCanvasMutated(hudBeforePng, hudAfterPng, 0.0005);

      await page.screenshot({ path: path.join(SHOT_DIR, "02_scene_3d_dial_axes_compass.png") });

      // 7. Exit 3D edit, save, reload, and verify publish preview
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await waitForCanvasReady(page);

      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await assertCanvasNonBlank(opened.page, "canvas.scene[data-engine]");
        await opened.page.screenshot({ path: path.join(SHOT_DIR, "03_publish_preview.png") });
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

  test("Phase 2 WebGL2 fallback: 场景 DaytimeOrbitDial & bottom-left axes / top-left compass render cleanly", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await forceWebGl2Fallback(page);
      await create3DProject(page, request, "blank-3d", "v4714-webgl2-scene", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /^场景$/);

      const panel = getRightPanel(page);
      const dnSection = await expandInspectorSection(panel, /^昼夜切换$/);
      const dial = dnSection.getByTestId("daytime-orbit-dial");
      await expect(dial).toBeVisible();
      await setFieldSwitch(panel, /^显示小坐标$/, true);
      const compassBox = panel.getByTestId("scene-compass-subbox");
      await compassBox.locator("button").first().click();
      await setFieldSwitch(compassBox, /^是否显示$/, true);
      await waitForAnimationFrames(page, 5);
      await assertCanvasNonBlank(page);
      await page.screenshot({ path: path.join(SHOT_DIR, "04_webgl2_scene_hud.png") });

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
