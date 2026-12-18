import { expect, test, type Page } from "@playwright/test";
import {
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  create3DProject,
  dolly3DCanvas,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  forceWebGl2Fallback,
  getProjectViaApi,
  getRightPanel,
  insertTwin3DPreset,
  openPublishedAndWaitReady,
  orbit3DCanvas,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectRightPanelTab,
  setFieldSwitch,
  setFieldVec3,
  waitForAnimationFrames,
} from "../support/twin3dOracles";

async function addCameraVerticalFlyToRule(page: Page): Promise<void> {
  const panel = await selectRightPanelTab(page, "交互");
  await panel.getByRole("button", { name: /添加交互/ }).first().click();

  const popover = page
    .locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']")
    .first();
  await expect(popover).toBeVisible();

  await popover.locator("#interact-trigger-select").first().click();
  await page.getByRole("option", { name: "垂直方向靠近焦点时" }).first().click();

  const threshInput = popover.locator("#interact-camera-vertical-threshold").first();
  await expect(threshInput).toBeVisible();
  await threshInput.fill("80");
  await threshInput.press("Enter");

  await popover.locator("#interact-action-select").first().click();
  await page.getByRole("option", { name: "视角变换动画" }).first().click();

  const presetTrigger = popover.locator("#interact-twin-camera-preset").first();
  if (await presetTrigger.isVisible()) {
    await presetTrigger.click();
    await page.getByRole("option", { name: /预设视角 1/ }).first().click();
  }

  const durInput = popover.locator("#interact-flyto-duration").first();
  await expect(durInput).toBeVisible();
  await durInput.fill("0.5");
  await durInput.press("Enter");

  const easingTrigger = popover.locator("#interact-flyto-easing").first();
  await expect(easingTrigger).toBeVisible();
  await easingTrigger.click();
  await page.getByRole("option", { name: "指数进入", exact: true }).first().click();

  const delayInput = popover.locator("#interact-flyto-delay").first();
  await expect(delayInput).toBeVisible();
  await delayInput.fill("50");
  await delayInput.press("Enter");

  await popover.getByRole("button", { name: /确认|确定/ }).first().click();
  await expect(popover).toBeHidden();
}

test.describe("Tier 1 Camera System Full 1:1 Parity (图1 Sections 1–6)", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T1-CAM-FULL-01 ArcRotate clean UI, 预设视角 cluster & fly-to, vertical focus easing/delay rule, and publish", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const proj = await create3DProject(page, request, "blank-3d", "t1-cam-full-01", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /鸟瞰相机/);

      const panel = getRightPanel(page);
      await expect(panel.getByText(/鸟瞰相机 \| v4\.7\.14/)).toBeVisible();
      await expect(panel.getByLabel("相机类型")).toHaveCount(0);
      await expect(panel.getByRole("button", { name: /当前主相机|设为主相机/ })).toHaveCount(0);
      await expect(panel.getByRole("link", { name: /查看官方文档/ })).toHaveCount(0);

      const viewSection = await expandInspectorSection(panel, /^视角设置$/);
      await expect(viewSection.getByText("同步视口角度与目标距离")).toHaveCount(0);
      await expect(viewSection.getByText(/GIS 底图正交俯视配准/)).toHaveCount(0);
      await expect(viewSection.getByText("未设置，请点击右上角加号添加")).toBeVisible();

      const addPresetBtn = viewSection.getByRole("button", { name: "添加预设视角", exact: true });
      await expect(addPresetBtn).toBeVisible();
      await addPresetBtn.click();

      await expect(viewSection.getByRole("button", { name: "预设视角 1", exact: true })).toBeVisible();
      await expect(viewSection.getByLabel("视角名称-预设视角 1")).toBeVisible();
      await expect(viewSection.getByLabel("获取当前视角-预设视角 1")).toBeVisible();
      await expect(viewSection.getByLabel("预设视角 1 位置 X")).toBeVisible();
      await expect(viewSection.getByLabel("预设视角 1 目标 Z")).toBeVisible();

      // Move viewport and capture Preset 2, then click Preset 1 to verify animated fly-to
      await orbit3DCanvas(page, 180, -70);
      await waitForAnimationFrames(page, 4);
      const beforeFlyPng = await captureCanvasPng(page);
      await addPresetBtn.click();
      await expect(viewSection.getByRole("button", { name: "预设视角 2", exact: true })).toBeVisible();

      await viewSection.getByRole("button", { name: "预设视角 1", exact: true }).click();
      await waitForAnimationFrames(page, 25);
      const afterFlyPng = await captureCanvasPng(page);
      assertCanvasMutated(beforeFlyPng, afterFlyPng, 0.0005);

      // Configure Vertical Focus Near -> Preset FlyTo with Easing + Delay
      await addCameraVerticalFlyToRule(page);

      // Re-open the rule to verify saved threshold, easing, and delay persisted in draft state
      const interactPanel = getRightPanel(page);
      const editBtn = interactPanel.getByRole("button", { name: /编辑/ }).first();
      if (await editBtn.isVisible().catch(() => false)) {
        await editBtn.click();
        const popover = page
          .locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']")
          .first();
        await expect(popover.locator("#interact-camera-vertical-threshold")).toHaveValue("80");
        await expect(popover.locator("#interact-flyto-delay")).toHaveValue("50");
        await expect(popover.locator("#interact-flyto-easing")).toContainText("指数进入");
        await popover.getByRole("button", { name: /取消|关闭/ }).first().click().catch(async () => {
          await page.keyboard.press("Escape");
        });
      }

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      const saved = await getProjectViaApi(request, proj.id);
      const savedJson = JSON.stringify(saved);
      expect(savedJson).toContain("cameraFocusNearVertical");
      expect(savedJson).toContain("easeIn");
      expect(savedJson).toContain('"triggerThreshold":80');

      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await waitForAnimationFrames(opened.page, 4);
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

  test("T1-CAM-FULL-02 Follow, Walk + 巡视动画 toolbar play, FPS, and ThirdPerson 模型位置 isolation", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-cam-full-02", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      // 1. Follow Camera
      await insertTwin3DPreset(page, "场景", "跟随相机");
      const panel = getRightPanel(page);
      await expect(panel.getByRole("button", { name: "添加预设视角" })).toHaveCount(0);
      await expect(panel.getByText("目标距离", { exact: true })).toBeVisible();
      await expect(panel.getByText("上下偏移", { exact: true })).toBeVisible();
      await expect(panel.getByLabel("删除相机")).toBeVisible();

      // 2. Walk Camera + add waypoints + attach 路径动画 (creates 巡视动画 child) + TwinFxViewportToolbar
      await insertTwin3DPreset(page, "场景", "漫游相机");
      const patrolSection = await expandInspectorSection(panel, /^巡视路径$/);
      const addWpBtn = patrolSection.getByRole("button", { name: /添加路径点/ });
      await addWpBtn.click();
      await addWpBtn.click();

      await insertTwin3DPreset(page, "动效", "路径动画");
      await page.keyboard.press("Escape");
      await select3DTreeNode(page, /巡视动画/);
      const fxToolbar = page.getByTestId("twin-fx-viewport-toolbar");
      await expect(fxToolbar).toBeVisible();
      await expect(fxToolbar.getByRole("button", { name: /编辑/ })).toBeVisible();
      await expect(fxToolbar.getByText("播放速度")).toBeVisible();
      await expect(fxToolbar.getByText("循环播放")).toBeVisible();
      await expect(fxToolbar.getByText("播放动画")).toBeVisible();

      const playToggle = page.getByTestId("fx-path-trial-play");
      await playToggle.click();
      await waitForAnimationFrames(page, 6);

      // 3. FPS Camera
      await insertTwin3DPreset(page, "场景", "第一人称相机");
      await expect(panel.getByText("空格跳跃")).toBeVisible();
      await expect(panel.getByText("开启重力")).toHaveCount(0);

      // 4. ThirdPerson Avatar Camera: editing 模型位置 leaves 相机位姿 unchanged
      await insertTwin3DPreset(page, "场景", "机器人(第3人称)");
      const poseSection = await expandInspectorSection(panel, /^相机位姿$/);
      const beforePoseCamX = await poseSection.getByLabel("相机位置 X").inputValue();
      const modelSection = await expandInspectorSection(panel, /^模型$/);
      await setFieldVec3(modelSection, /^模型位置|位置$/, [6, 0, -4]);
      const afterPoseCamX = await poseSection.getByLabel("相机位置 X").inputValue();
      expect(afterPoseCamX).toBe(beforePoseCamX);

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-CAM-FULL-03 Distance & Frustum 3-subgroup inspector, Code distance snippet, and WebGL2 publish", async ({
    page,
    context,
    request,
  }) => {
    await forceWebGl2Fallback(page);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-cam-full-03", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "模型", "平面 (Ground)");
      await select3DTreeNode(page, /平面/);

      const panel = getRightPanel(page);
      const spatialSection = await expandInspectorSection(panel, /^空间位置检测$/);
      await expect(spatialSection.getByTestId("spatial-subbox-distance")).toBeVisible();
      await expect(spatialSection.getByTestId("spatial-subbox-frustum")).toBeVisible();
      await expect(spatialSection.getByTestId("spatial-subbox-entry")).toBeVisible();

      await setFieldSwitch(spatialSection.getByTestId("spatial-subbox-distance"), /开启距离检测/, true);
      await setFieldSwitch(spatialSection.getByTestId("spatial-subbox-frustum"), /相机视锥关系/, true);
      await setFieldSwitch(spatialSection.getByTestId("spatial-subbox-entry"), /相机进入检测/, true);
      await setFieldSwitch(spatialSection.getByTestId("spatial-subbox-entry"), /在外隐藏内部/, true);

      // Add distanceNear interaction rule with threshold
      const interactTab = await selectRightPanelTab(page, "交互");
      await interactTab.getByRole("button", { name: /添加交互/ }).first().click();
      const pop = page
        .locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']")
        .first();
      await expect(pop).toBeVisible();
      await pop.locator("#interact-trigger-select").first().click();
      await page.getByRole("option", { name: "距离检测对象靠近时" }).first().click();
      const nearInput = pop.locator("#interact-distance-near").first();
      await expect(nearInput).toBeVisible();
      await nearInput.fill("15");
      await nearInput.press("Enter");
      await pop.getByRole("button", { name: /确认|确定/ }).first().click();
      await expect(pop).toBeHidden();

      // Verify Code tab exposes distance snippet & mesh count without camera doc links
      const codePanel = await selectRightPanelTab(page, "代码");
      await expect(codePanel.getByText(/检测物体距离/)).toBeVisible();
      await expect(codePanel.getByText(/mesh数量/i)).toBeVisible();

      await dolly3DCanvas(page, -400);
      await waitForAnimationFrames(page, 4);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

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
