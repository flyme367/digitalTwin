import { expect, test, type Locator, type Page } from "@playwright/test";
import { captureCanvasPng } from "../support/oracles";
import {
  assertCanvasAnimating,
  assertCanvasNonBlank,
  attachErrorGate,
  clickCanvasPoint,
  cleanupProjects,
  computePngDiffRatio,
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
  selectFieldOption,
  selectRightPanelTab,
  selectTwin3DCategory,
  setFieldNumber,
  setFieldSwitch,
  setFieldVec3,
  waitForAnimationFrames,
} from "../support/twin3dOracles";

async function ensure3DTreeExpanded(page: Page): Promise<Locator> {
  const tree3d = page.locator('div[role="tree"][aria-label="3D模型图层"]');
  await expect(tree3d).toBeVisible();
  for (let pass = 0; pass < 4; pass += 1) {
    const expandBtns = tree3d.locator('[role="treeitem"] button[aria-label^="展开"]');
    const n = await expandBtns.count();
    if (n === 0) break;
    for (let i = 0; i < n; i += 1) {
      await expandBtns.nth(i).click().catch(() => {});
    }
    await waitForAnimationFrames(page, 1);
  }
  return tree3d;
}

test.describe("ShanHaiBi v4.7.14 Particle System (粒子) 1:1 Parity E2E", () => {
  const createdIds: string[] = [];

  test.afterEach(async ({ request }) => {
    await cleanupProjects(request, createdIds);
    createdIds.length = 0;
  });

  test("WebGPU + /publish/: 18 catalog presets, 自定义粒子组 search, SceneEditModeControl placement, ClusterToolbar list/copy, gradient/sprite/noise/fluid zero-flicker, 跟随物体 & 重置粒子动画", async ({
    page,
    context,
    request,
  }) => {
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "particle-parity-webgpu", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");

      // 1. Catalog: 动效 > 粒子 shows exact 18 presets + search "自定义粒子组"
      const popup = await selectTwin3DCategory(page, "动效");
      const subNav = popup.locator('nav[aria-label="3D二级分类"]');
      await expect(subNav).toBeVisible();
      await subNav.getByRole("button", { name: "粒子", exact: true }).click();
      const presetCards = popup.locator("button.mold");
      await expect(presetCards).toHaveCount(18);

      const searchInput = popup
        .locator('input[type="search"], input[placeholder*="搜索"]')
        .first();
      await expect(searchInput).toBeVisible();
      await searchInput.fill("自定义粒子组");
      await expect
        .poll(async () => presetCards.count(), { timeout: 5_000 })
        .toBe(18);
      await searchInput.fill("");
      await expect(presetCards).toHaveCount(18);

      // Insert a box mesh for 跟随物体, then insert 火焰 (3-body preset)
      await insertTwin3DPreset(page, "模型", "正方体");
      await insertTwin3DPreset(page, "动效", "火焰");

      const tree3d = await ensure3DTreeExpanded(page);
      await expect(tree3d.locator('[role="treeitem"]').filter({ hasText: /粒子特效/ }).first()).toBeVisible();
      await expect(
        tree3d.locator('[role="treeitem"]').filter({ hasText: /^火焰(?:\s*粒子组)?$/ }).first(),
      ).toBeVisible();

      // 2. Inserting 火焰 activates top-left SceneEditModeControl placement (`添加`);
      //    place 自由粒子1, press Esc -> toggle `添加` back on -> place 自由粒子2 -> Esc
      const toolbar = page.getByTestId("twin-fx-viewport-toolbar");
      await expect(toolbar).toBeVisible();
      await expect(toolbar).toHaveAttribute("data-scene-edit-mode-control", "particle");
      const addBtn = page.getByTestId("fx-particle-place-btn");
      await expect(addBtn).toHaveAttribute("aria-pressed", "true");

      await clickCanvasPoint(page, 0.45, 0.56);
      await waitForAnimationFrames(page, 3);
      await page.keyboard.press("Escape");
      await expect(addBtn).toHaveCount(0);

      await select3DTreeNode(page, /^火焰(?:\s*粒子组)?$/);
      await expect(addBtn).toHaveAttribute("aria-pressed", "false");
      await addBtn.click();
      await expect(addBtn).toHaveAttribute("aria-pressed", "true");
      await clickCanvasPoint(page, 0.58, 0.52);
      await waitForAnimationFrames(page, 3);
      await page.keyboard.press("Escape");
      await expect(addBtn).toHaveCount(0);

      await ensure3DTreeExpanded(page);
      await expect(
        tree3d.locator('[role="treeitem"]').filter({ hasText: /^自由粒子1(?:\s*自由粒子)?$/ }).first(),
      ).toBeVisible();
      await expect(
        tree3d.locator('[role="treeitem"]').filter({ hasText: /^自由粒子2(?:\s*自由粒子)?$/ }).first(),
      ).toBeVisible();

      // 3. Zero-flicker baseline animation on WebGPU canvas
      await assertCanvasNonBlank(page);
      await assertCanvasAnimating(page, 450, 0.001);

      // 4. Right panel 样式 on 火焰 粒子组: ClusterToolbar copy/list/delete, CPU 发射模式, 梯度渐变, 精灵图, 程序噪点, 流体渲染
      await select3DTreeNode(page, /^火焰(?:\s*粒子组)?$/);
      const panel = getRightPanel(page);
      await expect(panel.getByTestId("particle-group-inspector")).toBeVisible();

      const bodiesSection = await expandInspectorSection(panel, /^粒子主体$/);
      await bodiesSection.getByRole("button", { name: "复制", exact: true }).click();
      await waitForAnimationFrames(page, 2);
      await expect(bodiesSection.getByRole("button", { name: "主体 4", exact: true })).toBeVisible();

      await bodiesSection.getByRole("radio", { name: "列表布局" }).or(
        bodiesSection.getByRole("button", { name: "列表布局" }),
      ).first().click();
      await expect(bodiesSection.getByRole("button", { name: "复制 主体 1" })).toBeVisible();
      await expect(bodiesSection.getByRole("button", { name: "删除 主体 4" })).toBeVisible();
      await bodiesSection.getByRole("button", { name: "删除 主体 4" }).click();
      await expect(bodiesSection.getByRole("button", { name: "删除 主体 4" })).toBeHidden();

      await bodiesSection.getByRole("radio", { name: "选项卡布局" }).or(
        bodiesSection.getByRole("button", { name: "选项卡布局" }),
      ).first().click();

      // Toggle 是否使用GPU OFF -> reveals 发射模式 + 单次发射数量
      await setFieldSwitch(bodiesSection, /^是否使用GPU$/, false);
      await selectFieldOption(bodiesSection, /^发射模式$/, /^发射一次$/);
      await setFieldNumber(bodiesSection, /^单次发射数量$/, "120");
      await selectFieldOption(bodiesSection, /^发射模式$/, /^持续发射$/);

      // 梯度渐变 + 精灵图 + 程序噪点 + 开启流体渲染
      await setFieldSwitch(bodiesSection, /^使用颜色渐变$/, true);
      await setFieldSwitch(bodiesSection, /^使用梯度渐变$/, true);
      await expect(bodiesSection.getByText("梯度渐变", { exact: true }).first()).toBeVisible();
      await setFieldSwitch(bodiesSection, /^使用精灵图动画$/, true);
      await expect(bodiesSection.getByText("起始图像序号", { exact: true }).first()).toBeVisible();
      await setFieldSwitch(bodiesSection, /^使用精灵图动画$/, false);

      await selectFieldOption(bodiesSection, /^噪点贴图类型$/, /^程序噪点$/);
      await expect(bodiesSection.getByText("八度", { exact: true }).first()).toBeVisible();
      await setFieldNumber(bodiesSection, /^八度$/, "5");
      await setFieldSwitch(bodiesSection, /^开启流体渲染$/, true);
      await setFieldSwitch(bodiesSection, /^开启流体渲染$/, false);

      // Canvas keeps animating smoothly without flicker after live slider/switch edits
      await assertCanvasAnimating(page, 450, 0.001);

      // 5. Select 自由粒子1: verify 子组件 | v4.7.14 badge, 跟随物体, 位置/旋转 & 交互 > 重置粒子动画
      await select3DTreeNode(page, /^自由粒子1(?:\s*自由粒子)?$/);
      const childInspector = panel.getByTestId("particle-child-inspector");
      await expect(childInspector).toBeVisible();
      await expect(childInspector.getByText(/子组件/)).toBeVisible();
      await expect(childInspector.getByText(/v4\.7\.14/)).toBeVisible();
      await selectFieldOption(childInspector, /^跟随物体$/, /正方体/);
      await setFieldVec3(childInspector, /^旋转$/, [0, 45, 0]);

      // Bind 点击 -> 重置粒子动画
      await selectRightPanelTab(page, "交互");
      await panel.getByRole("button", { name: /添加交互/ }).first().click();
      const interactPopover = page.locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']").first();
      await expect(interactPopover).toBeVisible();
      await interactPopover.locator("#interact-trigger-select").first().click();
      await page.getByRole("option", { name: /^点击$/ }).first().click();
      await interactPopover.locator("#interact-action-select").first().click();
      await page.getByRole("option", { name: /^重置粒子动画$/ }).first().click();
      await interactPopover.getByRole("button", { name: /确认|确定/ }).first().click();
      await expect(interactPopover).toBeHidden();
      await expect(panel.getByText("重置粒子动画").first()).toBeVisible();

      // 6. DTCD save, reload persistence, and /publish/ verification
      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await enterTwin3DEditMode(page, "menu");
      await ensure3DTreeExpanded(page);
      await select3DTreeNode(page, /^自由粒子1(?:\s*自由粒子)?$/);
      await selectRightPanelTab(page, "交互");
      await expect(getRightPanel(page).getByText("重置粒子动画").first()).toBeVisible();
      await exitTwin3DEditMode(page);

      const pub = await publishCurrentProject(page);
      const pubRes = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await assertCanvasAnimating(pubRes.page, 450, 0.001, "canvas.scene[data-engine]");
        pubRes.errorGate?.assertClean();
      } finally {
        await pubRes.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("WebGL2 fallback: 数据粒子层 (空间坐标 + 直接判断过滤 + 组件自有数据) generates undeletable particle-data children & renders animated smoke", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(120_000);
    await forceWebGl2Fallback(page);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "particle-parity-webgl2", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await insertTwin3DPreset(page, "动效", "烟雾");
      await page.keyboard.press("Escape");

      const engineAttr = await page.locator("canvas[data-engine]").first().getAttribute("data-engine");
      expect(engineAttr?.toLowerCase() ?? "").toContain("webgl");

      // Configure 数据粒子层 on 烟雾 粒子组
      await select3DTreeNode(page, /^烟雾(?:\s*粒子组)?$/);
      const panel = await selectRightPanelTab(page, "数据");
      const dataSection = await expandInspectorSection(panel, /^数据粒子层$/);
      await selectFieldOption(dataSection, /^坐标类型$/, /^空间坐标$/);
      await dataSection.getByLabel("位置").fill("pos");
      await dataSection.getByLabel("粒子名字").fill("name");
      await dataSection.getByLabel("粒子key").fill("key");

      const filterSection = await expandInspectorSection(panel, /^数据筛选$/);
      await selectFieldOption(filterSection, /^筛选条件$/, /^直接判断$/);
      await filterSection.getByLabel("直接判断字段").fill("visible");
      await filterSection.getByLabel("直接判断值").fill("true");

      await panel.getByRole("button", { name: "组件自有数据", exact: true }).click();
      const jsonArea = panel.getByLabel("组件自有数据");
      await expect(jsonArea).toBeVisible();
      await jsonArea.fill(
        JSON.stringify([
          { pos: "2,1,0", name: "点Alpha", key: "k-alpha", visible: "true" },
          { pos: "-4,1,0", name: "点Hidden", key: "k-hidden", visible: "false" },
          { pos: "-2,2,1", name: "点Beta", key: "k-beta", visible: "true" },
        ]),
      );
      await waitForAnimationFrames(page, 6);

      // Verify virtual `particle-data` children appear in tree (except filtered 点Hidden) without delete button
      const tree3d = await ensure3DTreeExpanded(page);
      const alphaItem = tree3d
        .locator('[role="treeitem"]')
        .filter({ hasText: /^点Alpha(?:\s*数据粒子)?$/ })
        .first();
      const betaItem = tree3d
        .locator('[role="treeitem"]')
        .filter({ hasText: /^点Beta(?:\s*数据粒子)?$/ })
        .first();
      await expect(alphaItem).toBeVisible();
      await expect(betaItem).toBeVisible();
      await expect(tree3d.locator('[role="treeitem"]').filter({ hasText: /^点Hidden\b/ })).toHaveCount(0);
      await expect(alphaItem.locator('button[aria-label^="删除"]')).toHaveCount(0);

      // Select 点Alpha: child inspector has 位置 disabled, 旋转 editable, and hides 数据粒子层 in 数据 tab
      await select3DTreeNode(page, /^点Alpha(?:\s*数据粒子)?$/);
      await selectRightPanelTab(page, "样式");
      const childStyle = panel.getByTestId("particle-child-inspector");
      await expect(childStyle).toBeVisible();
      await expect(childStyle.getByText(/子组件/)).toBeVisible();
      const posXInput = childStyle.locator('input[id^="pt-pos-"]').first();
      const rotYInput = childStyle.locator('input[id^="pt-rot-"]').nth(1);
      await expect(posXInput).toBeDisabled();
      await expect(rotYInput).toBeEnabled();
      await setFieldVec3(childStyle, /^旋转$/, [0, 60, 0]);

      await selectRightPanelTab(page, "数据");
      await expect(panel.getByText("数据粒子层", { exact: true })).toHaveCount(0);

      // Verify live smoke rendering & animation on WebGL2 before & after save/reload + publish
      await assertCanvasNonBlank(page);
      await assertCanvasAnimating(page, 500, 0.001);

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      await page.reload();
      await enterTwin3DEditMode(page, "menu");
      await ensure3DTreeExpanded(page);
      await expect(
        page
          .locator('div[role="tree"][aria-label="3D模型图层"] [role="treeitem"]')
          .filter({ hasText: /^点Alpha(?:\s*数据粒子)?$/ }),
      ).toBeVisible();
      // Verify `dataChildOverrides` (点Alpha 旋转 Y = 60) survived DTCD save/reload
      await select3DTreeNode(page, /^点Alpha(?:\s*数据粒子)?$/);
      await selectRightPanelTab(page, "样式");
      await expect(
        panel.getByTestId("particle-child-inspector").locator('input[id^="pt-rot-"]').nth(1),
      ).toHaveValue("60");
      await assertCanvasAnimating(page, 500, 0.001);

      // Verify `经纬度坐标` (`lonLat`) binding generates live WGS84 data-particle child
      await select3DTreeNode(page, /^烟雾(?:\s*粒子组)?$/);
      await selectRightPanelTab(page, "数据");
      const lonLatSec = await expandInspectorSection(panel, /^数据粒子层$/);
      await selectFieldOption(lonLatSec, /^坐标类型$/, /^经纬度坐标$/);
      await panel.getByRole("button", { name: "组件自有数据", exact: true }).click();
      const ownJsonBox = panel.getByLabel("组件自有数据");
      await expect(ownJsonBox).toBeVisible();
      await ownJsonBox.fill(
        JSON.stringify([
          { pos: "120.0001,30.2801,2", name: "点Geo", key: "k-geo", visible: "true" },
        ]),
      );
      await waitForAnimationFrames(page, 6);
      await ensure3DTreeExpanded(page);
      await expect(
        page
          .locator('div[role="tree"][aria-label="3D模型图层"] [role="treeitem"]')
          .filter({ hasText: /^点Geo(?:\s*数据粒子)?$/ }),
      ).toBeVisible();
      await exitTwin3DEditMode(page);

      const pub = await publishCurrentProject(page);
      const pubRes = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        await assertCanvasAnimating(pubRes.page, 500, 0.001, "canvas.scene[data-engine]");
        pubRes.errorGate?.assertClean();
      } finally {
        await pubRes.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });

  test("Runtime /publish/ click -> 重置粒子动画 re-bursts expired OnlyOnce emitter + rectangular spriteCell + billboardMode stretch/vertical", async ({
    page,
    context,
    request,
  }) => {
    test.setTimeout(120_000);
    const errorGate = attachErrorGate(page);
    try {
      await create3DProject(page, request, "blank-3d", "particle-reset-click", {
        trackIds: createdIds,
      });
      await enterTwin3DEditMode(page, "menu");
      await frame3DCamera(page, [0, 3.5, 11], [0, 0.8, 0]);

      // Place a large box target at [0,0.75,0] so (0.5, 0.54) hits it reliably in /publish/
      await insertTwin3DPreset(page, "模型", "正方体");
      const panel = getRightPanel(page);
      await select3DTreeNode(page, /^正方体$/);
      const boxTransform = await expandInspectorSection(panel, /^位置与尺寸$/);
      await boxTransform.getByRole("spinbutton", { name: "尺寸 W" }).fill("4");
      await boxTransform.getByRole("spinbutton", { name: "尺寸 W" }).press("Enter");
      await boxTransform.getByRole("spinbutton", { name: "尺寸 H" }).fill("4");
      await boxTransform.getByRole("spinbutton", { name: "尺寸 H" }).press("Enter");
      await boxTransform.getByRole("spinbutton", { name: "尺寸 D" }).fill("4");
      await boxTransform.getByRole("spinbutton", { name: "尺寸 D" }).press("Enter");

      // Insert 烟雾, place 自由粒子1 above box, configure short-lived OnlyOnce CPU burst
      await insertTwin3DPreset(page, "动效", "烟雾");
      await clickCanvasPoint(page, 0.5, 0.35);
      await page.keyboard.press("Escape");
      await ensure3DTreeExpanded(page);

      await select3DTreeNode(page, /^自由粒子1(?:\s*自由粒子)?$/);
      const childInsp = panel.getByTestId("particle-child-inspector");
      await setFieldVec3(childInsp, /^位置$/, [0, 3.2, 0]);

      await select3DTreeNode(page, /^烟雾(?:\s*粒子组)?$/);
      const bodiesSec = await expandInspectorSection(panel, /^粒子主体$/);
      await setFieldSwitch(bodiesSec, /^是否使用GPU$/, false);
      await selectFieldOption(bodiesSec, /^面向模式$/, /^垂直转向相机$/);
      await selectFieldOption(bodiesSec, /^面向模式$/, /^拉伸$/);
      await setFieldNumber(bodiesSec, /^预热周期$/, "0");
      await setFieldNumber(bodiesSec, /^预热步进$/, "2");
      await selectFieldOption(bodiesSec, /^发射模式$/, /^发射一次$/);
      await setFieldNumber(bodiesSec, /^单次发射数量$/, "80");
      await setFieldNumber(bodiesSec, /^最小生命周期$/, "0.2");
      await setFieldNumber(bodiesSec, /^最大生命周期$/, "0.25");
      await setFieldNumber(bodiesSec, /^最小尺寸$/, "1.6");
      await setFieldNumber(bodiesSec, /^最大尺寸$/, "2.2");
      await setFieldSwitch(bodiesSec, /^使用精灵图动画$/, true);
      await bodiesSec.getByLabel("精灵图宽").fill("64");
      await bodiesSec.getByLabel("精灵图宽").press("Enter");
      await bodiesSec.getByLabel("精灵图高").fill("128");
      await bodiesSec.getByLabel("精灵图高").press("Enter");
      await setFieldSwitch(bodiesSec, /^使用梯度渐变$/, true);

      // Bind 点击 on 正方体 -> 重置粒子动画 targeting 烟雾
      await select3DTreeNode(page, /^正方体$/);
      await selectRightPanelTab(page, "交互");
      await panel.getByRole("button", { name: /添加交互/ }).first().click();
      const interactPopover = page
        .locator("[data-slot='popover-content'], .interact-dialog, [role='dialog']")
        .first();
      await expect(interactPopover).toBeVisible();
      await interactPopover.locator("#interact-trigger-select").first().click();
      await page.getByRole("option", { name: /^点击$/ }).first().click();
      await interactPopover.locator("#interact-action-select").first().click();
      await page.getByRole("option", { name: /^重置粒子动画$/ }).first().click();
      await interactPopover.locator("#interact-twin-fx-target").first().click();
      await page.getByRole("option", { name: /烟雾/ }).first().click();
      await interactPopover.getByRole("button", { name: /确认|确定/ }).first().click();
      await expect(interactPopover).toBeHidden();

      await exitTwin3DEditMode(page);
      await saveProjectViaMenu(page);
      const pub = await publishCurrentProject(page);
      const pubRes = await openPublishedAndWaitReady(context, pub.publishPath);
      try {
        // Wait until initial 0.25s OnlyOnce particles finish and expire
        await pubRes.page.waitForTimeout(850);
        const quiet1 = await captureCanvasPng(pubRes.page, "canvas.scene[data-engine]");
        await pubRes.page.waitForTimeout(220);
        const quiet2 = await captureCanvasPng(pubRes.page, "canvas.scene[data-engine]");
        expect(computePngDiffRatio(quiet1, quiet2)).toBeLessThan(0.002);

        // Click 正方体 at viewport center to fire `reset-particle` burst
        await clickCanvasPoint(pubRes.page, 0.5, 0.55, "left", "canvas.scene[data-engine]");
        await waitForAnimationFrames(pubRes.page, 3);
        const afterClick = await captureCanvasPng(pubRes.page, "canvas.scene[data-engine]");
        expect(
          computePngDiffRatio(quiet2, afterClick),
          "clicking 正方体 in /publish/ must trigger 重置粒子动画 burst",
        ).toBeGreaterThan(0.002);
        pubRes.errorGate?.assertClean();
      } finally {
        await pubRes.page.close();
      }

      errorGate.assertClean();
    } finally {
      errorGate.detach();
    }
  });
});
