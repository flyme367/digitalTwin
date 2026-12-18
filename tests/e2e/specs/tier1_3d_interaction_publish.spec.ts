import { expect, test, type Page } from "@playwright/test";
import {
  addChartByName,
  assertCanvasMutated,
  assertCanvasNonBlank,
  attachErrorGate,
  captureCanvasPng,
  cleanupProjects,
  clickCanvasPoint,
  create3DProject,
  dolly3DCanvas,
  enterTwin3DEditMode,
  exitTwin3DEditMode,
  expandInspectorSection,
  exportAndLoadOfflineDeployment,
  getRightPanel,
  getRuntimeEnv,
  insertTwin3DPreset,
  openPublishedAndWaitReady,
  openTopMenu,
  pan3DCanvas,
  publishCurrentProject,
  saveProjectViaMenu,
  select3DTreeNode,
  selectBoardLayer,
  selectChartCategory,
  selectFieldOption,
  selectRightPanelTab,
  setFieldColor,
  setFieldNumber,
  setFieldSwitch,
  setFieldText,
  waitForAnimationFrames,
} from "../support/twin3dOracles";
import { setSourceRefreshInDetail } from "../support/dataSourceModalHelpers";
import { VALID_JS_EXTENSION_SCRIPT } from "../support/twin3dFixtures";
import { setProjectParamsAndConcurrency } from "../support/dataConnectionOracles";

async function add3DInteractionRule(
  page: Page,
  triggerName: string | RegExp,
  actionName: string | RegExp,
  extra?: {
    targetState?: string | RegExp;
    eventName?: string;
    paramKey?: string;
    paramValue?: string;
    popupTarget?: string;
    popupMode?: "open" | "close" | "toggle";
  },
): Promise<void> {
  const panel = await selectRightPanelTab(page, "交互");
  await panel.getByRole("button", { name: /添加交互/ }).first().click();

  const popover = page.locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']").first();
  await expect(popover).toBeVisible();

  await popover.locator("#interact-trigger-select").first().click();
  await page.getByRole("option", { name: triggerName }).first().click();

  if (extra?.eventName) {
    const evtInput = popover.getByPlaceholder(/事件名/).first();
    if (await evtInput.isVisible()) {
      await evtInput.fill(extra.eventName);
    }
  }

  await popover.locator("#interact-action-select").first().click();
  await page.getByRole("option", { name: actionName }).first().click();

  if (extra?.targetState) {
    const stateSelect = popover.locator("#interact-state-select").first();
    if (await stateSelect.isVisible()) {
      await stateSelect.click();
      await page.getByRole("option", { name: extra.targetState }).first().click();
    }
  }

  if (extra?.popupTarget !== undefined) {
    const popupInput = popover.locator("#interact-twin-popup-uid").first();
    if (await popupInput.isVisible()) {
      await popupInput.fill(extra.popupTarget);
    }
  }

  if (extra?.popupMode !== undefined) {
    const popupModeSelect = popover.locator("#interact-twin-popup-mode").first();
    if (await popupModeSelect.isVisible()) {
      await popupModeSelect.click();
      const modeOptionRe =
        extra.popupMode === "open"
          ? /打开弹窗/
          : extra.popupMode === "close"
            ? /关闭弹窗/
            : /切换弹窗/;
      await page.getByRole("option", { name: modeOptionRe }).first().click();
    }
  }

  if (extra?.paramKey && extra?.paramValue) {
    const payloadInput = popover
      .locator("#interact-action-payload")
      .or(popover.locator("input, textarea").last())
      .first();
    await payloadInput.fill(`${extra.paramKey}=${extra.paramValue}`);
  }

  await popover.getByRole("button", { name: /确认|确定/ }).first().click();
  await expect(popover).toBeHidden();
}

test.describe("Tier 1 E2E-12: 3D Interactions, Data Binding, JS Extension & Publish/Deploy", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("T1-12-01 @parity-m4 3D Click / Hover In / Hover Out triggers -> State & Popup actions (#16)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-12-01-interact", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /办公塔楼 B/);

      // Create highlight state & bind hover/click triggers
      const panel = getRightPanel(page);
      const stateBtn = panel.getByRole("button", { name: "状态管理", exact: true }).first();
      await expect(stateBtn).toBeVisible();
      await stateBtn.click();
      await page.getByRole("button", { name: /新建状态/ }).first().click();
      const stateModal = page.getByRole("dialog", { name: /看板状态|组件状态/ }).first();
      await expect(stateModal).toBeVisible();
      await stateModal.getByRole("button", { name: "确定", exact: true }).click();
      await expect(stateModal).toBeHidden();
      await setFieldColor(panel, /^基础色$/, "#ff9900");
      await stateBtn.click();
      await page.locator("[data-slot='popover-content']").getByRole("button", { name: /默认状态/ }).first().click();

      await add3DInteractionRule(page, /鼠标移入时/, /切换状态/, { targetState: /新建状态/ });
      await add3DInteractionRule(page, /鼠标移出时/, /切换状态/, { targetState: /默认状态/ });
      await add3DInteractionRule(page, /^点击$/, /控制弹窗/);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);

      // Verify in Preview
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      const canvas = page.locator("canvas[data-engine]").first();
      const box = await canvas.boundingBox();
      expect(box).not.toBeNull();
      const restPng = await captureCanvasPng(page);

      await page.mouse.move(box!.x + box!.width * 0.52, box!.y + box!.height * 0.38);
      await waitForAnimationFrames(page, 4);
      const hoverPng = await captureCanvasPng(page);
      assertCanvasMutated(restPng, hoverPng, 0.0005);

      await clickCanvasPoint(page, 0.52, 0.38);
      await waitForAnimationFrames(page, 4);
      await expect(previewDialog.locator('[data-popup-open="true"], .twin-popup, [role="dialog"]').first()).toBeVisible({
        timeout: 5_000,
      });

      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      // Verify in Published runtime
      const pub = await publishCurrentProject(page);
      const opened = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await clickCanvasPoint(opened.page, 0.52, 0.38);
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

  test("T1-12-02 @parity-m4 Distance (检测对象靠近时/远离时) & Frustum (进入/离开相机可视范围) triggers", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "t1-12-02-dist-frustum", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      await insertTwin3DPreset(page, "模型", "立方体 (Box)");
      await select3DTreeNode(page, /立方体/);

      const panel = getRightPanel(page);
      const distSection = await expandInspectorSection(panel, /^空间位置检测$/);
      await setFieldSwitch(distSection, /空间位置检测开关|开启距离检测/, true);
      await setFieldSwitch(distSection, /视锥内外检测|相机视锥关系/, true);

      // Create triggered state
      const stateBtn = panel.getByRole("button", { name: "状态管理", exact: true }).first();
      await expect(stateBtn).toBeVisible();
      await stateBtn.click();
      await page.getByRole("button", { name: /新建状态/ }).first().click();
      const stateModal = page.getByRole("dialog", { name: /看板状态|组件状态/ }).first();
      await expect(stateModal).toBeVisible();
      await stateModal.getByRole("button", { name: "确定", exact: true }).click();
      await expect(stateModal).toBeHidden();
      await setFieldColor(panel, /^基础色$/, "#22c55e");
      await stateBtn.click();
      await page.locator("[data-slot='popover-content']").getByRole("button", { name: /默认状态/ }).first().click();

      await add3DInteractionRule(page, /检测对象靠近时/, /切换状态/, { targetState: /新建状态/ });
      await add3DInteractionRule(page, /检测对象远离时/, /切换状态/, { targetState: /默认状态/ });
      await add3DInteractionRule(page, /离开相机可视范围/, /切换状态/, { targetState: /默认状态/ });

      await exitTwin3DEditMode(page);
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      const farPng = await captureCanvasPng(page);
      // Move camera within 3m (<5m threshold) to trigger near callback
      await dolly3DCanvas(page, -850);
      await waitForAnimationFrames(page, 5);
      const nearPng = await captureCanvasPng(page);
      assertCanvasMutated(farPng, nearPng, 0.002);

      // Pan cube out of frustum to trigger FrustumExit
      await pan3DCanvas(page, 420, 0);
      await waitForAnimationFrames(page, 5);
      const pannedPng = await captureCanvasPng(page);
      assertCanvasMutated(nearPng, pannedPng, 0.002);

      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-12-03 @parity-m4 Spatial/LonLat Data Binding + 补间动画 + 数据微处理 ({:data}, {:value}) + 修改项目参数", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      await request.post(`${env.mockUrl}/api/mock/tick/reset`);

      await create3DProject(page, request, "industrial-park", "t1-12-03-binding", {
        trackIds: createdIds,
      });

      // Add a 2D chart on board placed away from the center 3D towers and bound to projectParams.building
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");
      await selectBoardLayer(page, /基础3D分组柱状图/);
      const boardPanel = getRightPanel(page);
      const posSection = await expandInspectorSection(boardPanel, /^大小&位置$/);
      await setFieldNumber(posSection, /^组件位置 X$/, "-680");
      await setFieldNumber(posSection, /^组件位置 Y$/, "-340");

      // Define project param `building` and data condition (`building === "tower-a"`), then bind chart conditional style
      await setProjectParamsAndConcurrency(page, {
        params: [{ name: "building", defaultValue: "" }],
      });
      await openTopMenu(page, "数据");
      await page.getByRole("menuitem", { name: /数据条件/ }).first().click();
      const condDialog = page.getByRole("dialog").filter({ hasText: /数据条件/ }).first();
      await expect(condDialog).toBeVisible();
      await condDialog.getByRole("button", { name: /添加条件/ }).first().click();
      await condDialog.getByLabel("条件名称").first().fill("塔楼参数条件");
      await condDialog.getByRole("button", { name: "新建条件", exact: true }).first().click();
      await condDialog.getByRole("combobox", { name: "数据来源" }).first().click();
      await page.getByRole("option", { name: "项目参数", exact: true }).first().click();
      await condDialog.getByRole("combobox", { name: "条件字段" }).first().click();
      await page.getByRole("option", { name: "building", exact: true }).first().click();
      await condDialog.getByRole("combobox", { name: "比较运算符" }).first().click();
      await page.getByRole("option", { name: "等于", exact: true }).first().click();
      await condDialog.getByLabel("条件阈值").first().fill("tower-a");
      await condDialog.getByRole("button", { name: /保存条件|确认/ }).first().click();
      await expect(condDialog).toBeHidden();

      await selectBoardLayer(page, /基础3D分组柱状图/);
      const stylePanel = await selectRightPanelTab(page, "样式");
      const colorSection = await expandInspectorSection(stylePanel, /^颜色$/);
      const condStyleSwitch = colorSection.getByRole("switch", { name: "条件样式" }).first();
      await expect(condStyleSwitch).toBeVisible();
      if ((await condStyleSwitch.getAttribute("aria-checked")) !== "true") {
        await condStyleSwitch.click();
      }
      await colorSection.getByRole("combobox", { name: "判断方式" }).first().click();
      await page.getByRole("option", { name: "数据条件", exact: true }).first().click();
      await colorSection.getByRole("combobox", { name: "选择条件" }).first().click();
      await page.getByRole("option", { name: "塔楼参数条件", exact: true }).first().click();

      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /塔楼信号站/);

      const panel = await selectRightPanelTab(page, "数据");
      await panel.getByRole("button", { name: "添加三维数据绑定", exact: true }).click();
      await panel.getByRole("button", { name: "连接数据", exact: true }).click();
      const modal = page.getByRole("dialog").filter({ hasText: /数据连接|连接数据|添加新数据/ }).first();
      await expect(modal).toBeVisible();
      await modal.getByText("API", { exact: true }).first().click();
      const apiDialog = page.getByRole("dialog", { name: "连接API" }).first();
      await expect(apiDialog).toBeVisible();
      await apiDialog.getByLabel("API地址").fill(`${env.mockUrl}/api/mock/tick`);
      await apiDialog.getByRole("button", { name: "发送", exact: true }).first().click();
      await expect(apiDialog.getByText(/200|tick/i).first()).toBeVisible({ timeout: 10_000 });
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiDialog.getByRole("button", { name: "下一步", exact: true }).first().click();
      await apiDialog.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(apiDialog).toBeHidden();
      await setSourceRefreshInDetail(modal, "1s");
      await modal.getByRole("button", { name: "确定", exact: true }).first().click();
      await expect(modal).toBeHidden();

      await selectFieldOption(panel, /^三维绑定数据源$/, /.+/);
      await setFieldNumber(panel, /补间动画时长/, "500");
      await setFieldText(
        panel,
        /^微处理脚本$/,
        "[{:value}[0] + ({:data}.tick || 0) * 1.4, {:value}[2], {:value}[1]]",
      );

      // Bind 点击 -> 修改项目参数 (building=tower-a) on large foreground node 办公塔楼 A
      await select3DTreeNode(page, /办公塔楼 A/);
      await add3DInteractionRule(page, /^点击$/, /修改项目参数/, {
        paramKey: "building",
        paramValue: "tower-a",
      });

      await exitTwin3DEditMode(page);
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      const previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 4);

      const t0Png = await captureCanvasPng(page);
      await page.waitForTimeout(1800);
      await waitForAnimationFrames(page, 4);
      const t1Png = await captureCanvasPng(page);
      assertCanvasMutated(t0Png, t1Png, 0.0002);

      // Click foreground 办公塔楼 A (xRatio=0.454, yRatio=0.39) to update building=tower-a and recolor chart
      await clickCanvasPoint(page, 0.454, 0.39);
      await waitForAnimationFrames(page, 4);
      const afterClickPng = await captureCanvasPng(page);
      assertCanvasMutated(t1Png, afterClickPng, 0.0002);

      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-12-04 @parity-m4 JS Extension lifecycle (mounted, ready, update, destroy) & 接收到二次开发中的事件", async ({
    page,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-12-04-jsext", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /办公塔楼 A/);

      const panel = getRightPanel(page);
      const stateBtn = panel.getByRole("button", { name: "状态管理", exact: true }).first();
      await expect(stateBtn).toBeVisible();
      await stateBtn.click();
      await page.getByRole("button", { name: /新建状态/ }).first().click();
      const stateModal = page.getByRole("dialog", { name: /看板状态|组件状态/ }).first();
      await expect(stateModal).toBeVisible();
      await stateModal.getByRole("button", { name: "确定", exact: true }).click();
      await expect(stateModal).toBeHidden();
      await setFieldColor(panel, /^基础色$/, "#00ffaa");
      await stateBtn.click();
      await page.locator("[data-slot='popover-content']").getByRole("button", { name: /默认状态/ }).first().click();

      await add3DInteractionRule(page, /接收到二次开发中的事件/, /切换状态/, {
        eventName: "e2eReadyEvent",
        targetState: /新建状态/,
      });

      // Capture baseline Preview before adding the JS extension script (默认状态)
      await exitTwin3DEditMode(page);
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      let previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 6);
      await assertCanvasNonBlank(page);
      const baselinePreviewPng = await captureCanvasPng(page);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      await expect(previewDialog).toBeHidden();

      // Attach executable JS Extension lifecycle script that emits e2eReadyEvent on mount/ready
      await enterTwin3DEditMode(page, "menu");
      await select3DTreeNode(page, /办公塔楼 A/);
      const codePanel = await selectRightPanelTab(page, "代码");
      const addScriptBtn = codePanel.getByRole("button", { name: "添加脚本", exact: true }).first();
      if ((await codePanel.locator("textarea").count()) === 0 && (await addScriptBtn.isVisible())) {
        await addScriptBtn.click();
      }
      const scriptWithEmit = `
${VALID_JS_EXTENSION_SCRIPT}
const __inst = typeof ctx?.getMountedInstance === "function" ? ctx.getMountedInstance() : null;
if (typeof ctx?.emit === "function") {
  ctx.emit("e2eReadyEvent", { ready: true, hasInstance: Boolean(__inst) });
} else if (typeof Extension?.emit === "function") {
  Extension.emit("e2eReadyEvent", { ready: true, hasInstance: Boolean(__inst) });
}
`.trim();
      const editorArea = codePanel.locator("textarea").first();
      await expect(editorArea).toBeVisible();
      await editorArea.fill(scriptWithEmit);
      await editorArea.blur();
      await expect(editorArea).toHaveValue(scriptWithEmit);
      await waitForAnimationFrames(page, 2);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await waitForAnimationFrames(page, 6);

      await assertCanvasNonBlank(page);
      const afterExtPreviewPng = await captureCanvasPng(page);
      assertCanvasMutated(baselinePreviewPng, afterExtPreviewPng, 0.0005);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      await expect(previewDialog).toBeHidden();

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-12-05 @baseline Preview (当前看板 vs 从头开始) & Publish Web Link (发布Web链接 / 更新发布)", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(120_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "industrial-park", "t1-12-05-preview-pub", {
        trackIds: createdIds,
      });

      // Preview current board via main button
      await page.getByRole("button", { name: "预览", exact: true }).first().click();
      let previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await assertCanvasNonBlank(page);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();
      await expect(previewDialog).toBeHidden();

      // Preview from start via dropdown menu
      await page.getByRole("button", { name: "更多预览选项", exact: true }).first().click();
      await page.getByRole("menuitem", { name: "从头开始", exact: true }).first().click();
      previewDialog = page.getByRole("dialog").filter({ hasText: "退出预览" }).first();
      await expect(previewDialog).toBeVisible();
      await assertCanvasNonBlank(page);
      await previewDialog.getByRole("button", { name: "退出预览" }).click();

      // Publish initial version
      const pub1 = await publishCurrentProject(page);
      const opened1 = await openPublishedAndWaitReady(context, pub1.publishPath);
      let pub1Png: Buffer;
      try {
        pub1Png = await captureCanvasPng(opened1.page, "canvas.scene[data-engine]");
        opened1.errorGate?.assertClean();
      } finally {
        opened1.errorGate?.detach();
        await opened1.page.close();
      }

      // Mutate scene with a 3D chart and republish (更新发布)
      await selectChartCategory(page, "3D图表");
      await addChartByName(page, "基础3D分组柱状图");
      await waitForAnimationFrames(page, 5);
      await saveProjectViaMenu(page);

      const pub2 = await publishCurrentProject(page);
      expect(pub2.slug).toBe(pub1.slug);
      expect(pub2.hash).not.toBe(pub1.hash);

      const opened2 = await openPublishedAndWaitReady(context, pub2.publishPath);
      try {
        const pub2Png = await captureCanvasPng(opened2.page, "canvas.scene[data-engine]");
        assertCanvasMutated(pub1Png, pub2Png, 0.001);
        opened2.errorGate?.assertClean();
      } finally {
        opened2.errorGate?.detach();
        await opened2.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("T1-12-06 @baseline Export Deployment Package (导出部署文件) & Standalone Offline Import (publish/?deployment= & file drop)", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      const env = getRuntimeEnv();
      const project = await create3DProject(page, request, "industrial-park", "t1-12-06-offline", {
        trackIds: createdIds,
      });

      // Trigger UI download via 项目 -> 项目部署 -> 导出部署文件
      await openTopMenu(page, "项目");
      await page.getByRole("menuitem", { name: "项目部署" }).first().hover();
      const downloadPromise = page.waitForEvent("download");
      await page.getByRole("menuitem", { name: /导出部署文件/ }).first().click();
      const download = await downloadPromise;
      expect(download.suggestedFilename()).toContain(".dtpj");

      // Load exported deployment FlatBuffers (.dtpj) into standalone /publish/ offline-loader
      const offline = await exportAndLoadOfflineDeployment(page, context, project.id);
      const offlineGate = attachErrorGate(offline.page);
      try {
        await assertCanvasNonBlank(offline.page, "canvas.scene[data-engine]");
        const hasReactRoot = await offline.page.evaluate(() => Boolean(document.getElementById("root")));
        expect(hasReactRoot).toBe(false);
        expect(await offline.page.locator(".project-editor-menu").count()).toBe(0);

        // Also verify ?deployment=<projectId> direct query launch
        await offline.page.goto(`${env.baseUrl}/publish/?deployment=${encodeURIComponent(project.id)}`);
        await assertCanvasNonBlank(offline.page, "canvas.scene[data-engine]");
        offlineGate.assertClean();
      } finally {
        offlineGate.detach();
        await offline.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
